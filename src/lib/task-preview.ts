import { ApiError, jsonBody, request, roomEndpoint } from './api';
import { getAvailability } from './classroom';
import type { RoomDocument, RoomPolicy } from './contracts';
import type { RoomFileInfo } from './execution/datasets';
import { DatasetCache } from './execution/datasets';
import type { RuntimeReference } from './execution/model';
import { prepare, type PreparedRun, type RunResult } from './execution/sandbox';

export interface TaskPreview {
  document: RoomDocument;
  runtime: RuntimeReference | null;
  policy: RoomPolicy;
  prelude: string;
  postlude: string;
  files: RoomFileInfo[];
  execution_enabled: boolean;
}

export function readTaskPreview(
  alias: string,
  grant: string,
  signal: AbortSignal,
) {
  return request<TaskPreview>(`${roomEndpoint(alias)}/task-preview`, {
    method: 'POST',
    signal,
    ...jsonBody({ grant }),
  });
}

/** Decide entry without retaining the private task snapshot or opening a session. */
export async function reviewerEntryChoice(
  alias: string,
  grant: string,
  existingRoom: boolean,
  signal: AbortSignal,
): Promise<'offer' | 'live'> {
  try {
    await readTaskPreview(alias, grant, signal);
    signal.throwIfAborted();
    return 'offer';
  } catch (failure) {
    signal.throwIfAborted();
    if (failure instanceof ApiError && [404, 410].includes(failure.status)) {
      const availability = await getAvailability(alias, signal);
      signal.throwIfAborted();
      // A deleted group returns no availability. Only the initial opening of an
      // ended managed room falls back to entry without an explicit choice.
      if (
        (failure.status === 404 && availability.protocol_version !== 3) ||
        (!existingRoom &&
          failure.status === 410 &&
          availability.state === 'closed')
      )
        return 'live';
    }
    throw failure;
  }
}

export function previewDenied(error: unknown) {
  return (
    error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
  );
}

export class LocalTaskRun {
  private active?: AbortController;
  private prepared?: PreparedRun;
  constructor(
    private alias: string,
    private grant: string,
  ) {}
  stop() {
    this.active?.abort();
    this.prepared?.dispose();
    this.active = undefined;
    this.prepared = undefined;
  }
  dispose() {
    this.stop();
    this.grant = '';
  }
  async run(source: string, snapshot: TaskPreview): Promise<RunResult> {
    this.stop();
    const controller = new AbortController();
    this.active = controller;
    const signal = controller.signal;
    let prepared: PreparedRun | undefined;
    let cache: DatasetCache | undefined;
    try {
      const current = await readTaskPreview(this.alias, this.grant, signal);
      if (JSON.stringify(current) !== JSON.stringify(snapshot))
        throw new Error(
          'Task or files changed. Reset to load the latest task.',
        );
      const policy = current.policy.code_execution;
      if (!current.runtime || !current.execution_enabled || !policy)
        throw new Error('Code execution is unavailable for this task.');
      if (
        new TextEncoder().encode(source).length >
        current.policy.limits.max_document_bytes
      )
        throw new Error('Code exceeds the room document limit.');
      const runtime = current.runtime;
      cache = new DatasetCache({
        files: async () => ({ items: current.files }),
        file: async (name, fileSignal) => {
          const info = current.files.find((file) => file.name === name);
          if (!info) throw new Error('Task file changed.');
          const response = await fetch(
            '/api/v1' +
              roomEndpoint(this.alias) +
              '/task-preview/files/' +
              encodeURIComponent(name),
            {
              method: 'POST',
              signal: fileSignal,
              credentials: 'same-origin',
              mode: 'same-origin',
              redirect: 'error',
              cache: 'no-store',
              referrerPolicy: 'strict-origin',
              headers: {
                'Content-Type': 'application/json',
                'X-PotamPad-CSRF': '1',
              },
              body: JSON.stringify({
                grant: this.grant,
                version: info.version,
                sha256: info.sha256,
              }),
            },
          );
          if (response.status === 409)
            throw new Error(
              'Task or files changed. Reset to load the latest task.',
            );
          if ([401, 403, 404, 410].includes(response.status))
            throw new ApiError(
              response.status,
              'preview_denied',
              'Task access is no longer available.',
            );
          return response;
        },
      });
      const preparation = AbortSignal.any([
        signal,
        AbortSignal.timeout(policy.runtime_load_timeout_ms),
      ]);
      prepared = await prepare(
        {
          language: runtime.language,
          digest: runtime.manifest_digest,
          generation: 0,
        },
        preparation,
      );
      signal.throwIfAborted();
      this.prepared = prepared;
      if (runtime.language === 'python')
        await prepared.mount(await cache.load(preparation), preparation);
      signal.throwIfAborted();
      await readTaskPreview(this.alias, this.grant, signal).then((latest) => {
        if (JSON.stringify(latest) !== JSON.stringify(current))
          throw new Error(
            'Task or files changed. Reset to load the latest task.',
          );
      });
      if (
        (current.prelude || current.postlude) &&
        !prepared.supportsPythonBlocks
      )
        throw new Error('Private Python blocks are unavailable.');
      return await prepared.execute(
        runtime.language === 'python' && prepared.supportsPythonBlocks
          ? { prelude: current.prelude, source, postlude: current.postlude }
          : source,
        {
          executionTimeoutMs: policy.execution_timeout_ms,
          maxOutputBytes: policy.max_output_bytes,
        },
      );
    } finally {
      prepared?.dispose();
      cache?.clear();
      if (this.active === controller) {
        this.active = undefined;
        this.prepared = undefined;
      }
    }
  }
}
