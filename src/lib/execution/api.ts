import { randomBrowserUUID } from '../browser-profile';
import { ApiError, jsonBody, request, roomEndpoint } from '../api';
import { datasetName, type RoomFileInfo } from './datasets';
import type { RunResult } from './sandbox';
import type { RunSnapshot } from './controller';
import type { ExecutionPreparation } from './model';
import { publicRuntime } from '../classroom';

interface Permission {
  run_id: string;
  revision: number;
  language: string;
  deadline: string;
  finish_token: string;
  manifest_digest?: string;
}
export type ExecutionAPI = ReturnType<typeof executionAPI>;

export function executionAPI(alias: string, clientID: string) {
  const room = roomEndpoint(alias);
  function mutate<T>(
    route: string,
    method: 'PUT' | 'POST',
    payload: object,
    signal: AbortSignal,
  ) {
    return request<T>(room + route, {
      method,
      signal,
      ...jsonBody({
        request_id: randomBrowserUUID(),
        client_id: clientID,
        ...payload,
      }),
    });
  }
  return {
    files(signal: AbortSignal) {
      return request<{ items: RoomFileInfo[] }>(room + '/files', {
        signal,
        cache: 'no-store',
      });
    },
    async file(name: string, signal: AbortSignal): Promise<Response> {
      if (!datasetName(name))
        throw new Error('Dataset preparation is unavailable.');
      const response = await fetch(
        '/api/v1' + room + '/files/' + encodeURIComponent(name),
        {
          signal,
          credentials: 'same-origin',
          mode: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => undefined);
        throw new ApiError(
          response.status,
          typeof body?.error?.code === 'string'
            ? body.error.code
            : 'request_failed',
          'Dataset preparation is unavailable.',
        );
      }
      return response;
    },
    async preparation(signal: AbortSignal): Promise<ExecutionPreparation> {
      const value = await request<ExecutionPreparation>(
        room + '/execution/preparation',
        { signal, cache: 'no-store' },
      );
      if (
        typeof value?.prelude !== 'string' ||
        typeof value?.postlude !== 'string'
      )
        throw new Error('Runtime preparation is unavailable.');
      return {
        runtime: publicRuntime(value.runtime),
        prelude: value.prelude,
        postlude: value.postlude,
      };
    },
    setEnabled(enabled: boolean, signal: AbortSignal) {
      return mutate<{ enabled: boolean; event_seq: number }>(
        '/execution/settings',
        'PUT',
        { enabled },
        signal,
      );
    },
    start(snap: RunSnapshot, signal: AbortSignal) {
      return mutate<Permission>(
        '/runs',
        'POST',
        {
          revision: snap.revision,
          event_seq: snap.eventSeq,
          language: snap.language,
          ...(snap.manifest_digest
            ? { manifest_digest: snap.manifest_digest }
            : {}),
        },
        signal,
      );
    },
    finish(id: string, token: string, result: RunResult, signal: AbortSignal) {
      return mutate(
        '/runs/' + encodeURIComponent(id) + '/finish',
        'POST',
        {
          finish_token: token,
          status: result.status,
          stdout: result.stdout,
          stderr: result.stderr,
          duration_ms: result.durationMs,
        },
        signal,
      );
    },
    stop(id: string, signal: AbortSignal, finishToken?: string) {
      return mutate(
        '/runs/' + encodeURIComponent(id) + '/stop',
        'POST',
        { finish_token: finishToken },
        signal,
      );
    },
  };
}
