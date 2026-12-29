import { ApiError, jsonBody, request } from './api';
import {
  utcInput,
  utcBefore,
  type GroupActionState,
  type WindowBoundaryMode,
} from './groups';
import type { RoomMetadata } from './classroom';
export type Scope = 'groups' | 'rooms';
export type GroupAction = { room_id?: string } & (
  | { action: 'close' }
  | { action: 'extend' | 'extend_both'; delta_ms: number }
  | { action: 'window'; begin_at?: string | null; end_at?: string | null }
  | { action: 'deadline'; deadline_at: string }
  | { action: 'execution' | 'admission'; enabled: boolean }
);
export function groupActionInput(
  state: Pick<GroupActionState, 'action' | 'minutes'> & {
    begin?: string;
    end?: string;
  },
  roomID?: string,
  now = Date.now(),
): GroupAction {
  let input: GroupAction;
  switch (state.action) {
    case 'close':
      input = { action: 'close' };
      break;
    case 'extend':
    case 'extend_both': {
      const delta = Number(state.minutes) * 60000;
      if (!Number.isSafeInteger(delta) || delta <= 0 || delta > 31536000000)
        throw new Error('Choose a positive extension of at most 365 days.');
      input = { action: state.action, delta_ms: delta };
      break;
    }
    case 'deadline': {
      const deadline_at = utcInput(state.end ?? '');
      if (!deadline_at || Date.parse(deadline_at) <= now)
        throw new Error('Choose a future deadline.');
      input = { action: 'deadline', deadline_at };
      break;
    }
    case 'execution_enable':
    case 'execution_disable':
      input = {
        action: 'execution',
        enabled: state.action === 'execution_enable',
      };
      break;
    case 'admission_enable':
    case 'admission_disable':
      input = {
        action: 'admission',
        enabled: state.action === 'admission_enable',
      };
      break;
    case 'window': {
      input = windowActionInput(state.begin, state.end);
      break;
    }
  }
  return roomID ? { ...input, room_id: roomID } : input;
}
export function boundaryChange(
  mode: WindowBoundaryMode,
  value: string,
): string | undefined {
  if (mode === 'keep') return undefined;
  if (mode === 'clear') return '';
  if (!value)
    throw new Error('Select a date and time for each changed boundary.');
  return value;
}
export function windowActionInput(
  begin: string | undefined,
  end: string | undefined,
): GroupAction {
  if (begin === undefined && end === undefined)
    throw new Error('Choose a window boundary to change.');
  const begin_at = begin === undefined ? undefined : utcInput(begin);
  const end_at = end === undefined ? undefined : utcInput(end);
  if (begin_at && end_at && !utcBefore(begin_at, end_at))
    throw new Error('The end must be after the beginning.');
  return {
    action: 'window',
    ...(begin_at !== undefined ? { begin_at } : {}),
    ...(end_at !== undefined ? { end_at } : {}),
  };
}
export interface OperationItem {
  room_id: string;
  title?: string;
  alias?: string;
  status: 'pending' | 'succeeded' | 'skipped' | 'conflict' | 'stopped';
  code: string | null;
  version: number | null;
}
export interface Operation {
  operation_id: string;
  state: 'pending' | 'running' | 'completed' | 'failed';
  created_at: string;
  finished_at: string | null;
  counters: {
    total: number;
    pending: number;
    succeeded: number;
    skipped: number;
    conflict: number;
    stopped: number;
  };
  items: OperationItem[];
  next_cursor: string | null;
}
export interface FileInfo {
  name: string;
  size_bytes: number;
  sha256: string;
  version: string;
  scope: 'group' | 'room';
}
export const resource = (scope: Scope, id: string) =>
  `/manage/${scope}/${encodeURIComponent(id)}`;
export function temporalPatch(
  version: number,
  input: { begin?: string; end?: string; minutes?: string },
) {
  const patch: {
    expected_version: number;
    begin_at?: string | null;
    end_at?: string | null;
    time_limit_ms?: number | null;
  } = { expected_version: version };
  if (input.begin !== undefined) patch.begin_at = utcInput(input.begin);
  if (input.end !== undefined) patch.end_at = utcInput(input.end);
  if (
    patch.begin_at &&
    patch.end_at &&
    !utcBefore(patch.begin_at, patch.end_at)
  )
    throw new Error('The end must be after the beginning.');
  if (input.minutes !== undefined) {
    const limit = input.minutes === '' ? null : Number(input.minutes) * 60000;
    if (
      limit !== null &&
      (!Number.isSafeInteger(limit) || limit <= 0 || limit > 31536000000)
    )
      throw new Error('Time limit must be positive and at most365 days.');
    patch.time_limit_ms = limit;
  }
  if (Object.keys(patch).length === 1)
    throw new Error('Choose a time field to change.');
  return patch;
}
export const patchTime = (
  id: string,
  input: ReturnType<typeof temporalPatch>,
  signal: AbortSignal,
) =>
  request<RoomMetadata>(resource('rooms', id), {
    method: 'PATCH',
    signal,
    ...jsonBody(input),
  });
export const startAction = (
  id: string,
  input: GroupAction,
  key: string,
  signal: AbortSignal,
) =>
  request<{ operation_id: string }>(`${resource('groups', id)}/actions`, {
    method: 'POST',
    signal,
    ...jsonBody(input),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  });
export const readOperation = (
  id: string,
  cursor: string | undefined,
  signal: AbortSignal,
) =>
  request<Operation>(
    `/manage/operations/${encodeURIComponent(id)}?${new URLSearchParams({ limit: '50', ...(cursor ? { cursor } : {}) })}`,
    { signal },
  );
// Binary and empty202 endpoints deliberately bypass the JSON-success request helper.
async function raw(path: string, signal: AbortSignal, init: RequestInit = {}) {
  if (!/^\/manage\//.test(path) || path.includes('\\') || path.includes('#'))
    throw new Error('Invalid management path.');
  const normalized = new URL(`/api/v1${path}`, location.origin);
  if (!normalized.pathname.startsWith('/api/v1/manage/'))
    throw new Error('Invalid management path.');
  const headers = new Headers(init.headers);
  const method = init.method ?? 'GET';
  if (method !== 'GET') headers.set('X-PotamPad-CSRF', '1');
  const response = await fetch(`/api/v1${path}`, {
    ...init,
    method,
    headers,
    signal,
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'strict-origin',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new ApiError(
      response.status,
      body?.error?.code ?? 'request_failed',
      'The request could not be completed.',
      Number(response.headers.get('Retry-After')) * 1000 || undefined,
    );
  }
  return response;
}
export async function deleteGroup(
  id: string,
  confirm: string,
  key: string,
  signal: AbortSignal,
) {
  const response = await raw(resource('groups', id), signal, {
    method: 'DELETE',
    ...jsonBody({ confirm_id: confirm.toLowerCase() }),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  });
  if (response.status !== 202) throw new Error('Deletion was not accepted.');
}
export const deleteManagedRoom = (id: string, signal: AbortSignal) =>
  request<void>(resource('rooms', id), { method: 'DELETE', signal });
export const files = (scope: Scope, id: string, signal: AbortSignal) =>
  request<{ items: FileInfo[] }>(`${resource(scope, id)}/files`, { signal });
function filePath(scope: Scope, id: string, name: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name))
    throw new Error('Use a flat ASCII filename of at most128 characters.');
  return `${resource(scope, id)}/files/${encodeURIComponent(name)}`;
}
function match(version: string) {
  if (!version || /["\r\n]/.test(version))
    throw new Error('Reload the file version.');
  return `"${version}"`;
}
export async function putFile(
  scope: Scope,
  id: string,
  name: string,
  body: Blob,
  version: string | undefined,
  signal: AbortSignal,
): Promise<FileInfo> {
  if (body.size > 50 * 1024 * 1024) throw new Error('File exceeds50 MiB.');
  const response = await raw(filePath(scope, id, name), signal, {
    method: 'PUT',
    body,
    headers: {
      'Content-Type': 'application/octet-stream',
      ...(version ? { 'If-Match': match(version) } : {}),
    },
  });
  return response.json();
}
export const removeFile = (
  scope: Scope,
  id: string,
  item: FileInfo,
  signal: AbortSignal,
) =>
  raw(filePath(scope, id, item.name), signal, {
    method: 'DELETE',
    headers: { 'If-Match': match(item.version) },
  });
export async function downloadArtifact(path: string, signal: AbortSignal) {
  const response = await raw(path, signal);
  if (
    path.endsWith('/artifacts.zip') &&
    response.headers.get('Content-Type')?.split(';')[0] !== 'application/zip'
  )
    throw new Error('The server did not return a ZIP archive.');
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const filename = /^attachment;\s*filename="([A-Za-z0-9._-]+)"$/.exec(
    disposition,
  )?.[1];
  const asOf = response.headers.get('X-PotamPad-As-Of');
  const final = response.headers.get('X-PotamPad-Is-Final');
  if (
    !filename ||
    !asOf ||
    !Number.isFinite(Date.parse(asOf)) ||
    !['true', 'false'].includes(final ?? '')
  )
    throw new Error('The download response is incomplete.');
  const blob = await response.blob();
  return {
    filename,
    asOf,
    isFinal: final === 'true',
    blob,
    revision: response.headers.get('X-PotamPad-Revision'),
    eventSeq: response.headers.get('X-PotamPad-Event-Seq'),
    reviewSeq: response.headers.get('X-PotamPad-Review-Seq'),
    metadataVersion: response.headers.get('X-PotamPad-Metadata-Version'),
  };
}
export async function downloadFile(
  scope: Scope,
  id: string,
  item: FileInfo,
  signal: AbortSignal,
) {
  const response = await raw(filePath(scope, id, item.name), signal);
  return { filename: item.name, blob: await response.blob() };
}
export function saveDownload(value: { filename: string; blob: Blob }) {
  const url = URL.createObjectURL(value.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = value.filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
export function managementError(failure: unknown) {
  if (failure instanceof ApiError) {
    const messages: Record<string, string> = {
      version_conflict:
        'This item changed. Reload it before applying your draft.',
      files_frozen: 'Files are frozen after admission or closure.',
      file_name_conflict: 'A common or personal file already uses this name.',
      file_limit_exceeded:
        'The effective file count or total size limit would be exceeded.',
      file_too_large: 'The raw or stored file size exceeds the limit.',
      deadline_in_past: 'That deadline has already passed.',
      room_closed: 'The room has ended. Its time cannot be changed.',
      archive_busy: 'Another download is being prepared. Try again shortly.',
      archive_too_large: 'This archive exceeds the download size limit.',
      archive_storage_unavailable:
        'Download storage is temporarily unavailable.',
      artifact_not_found: 'This artifact is unavailable.',
      artifact_unavailable: 'This artifact is unavailable for this language.',
      group_not_found: 'This group is unavailable or has been deleted.',
    };
    return failure.status === 401
      ? 'Sign in again to continue.'
      : (messages[failure.code] ??
          'The request could not be completed. Try again.');
  }
  return failure instanceof Error
    ? failure.message
    : 'The request could not be completed.';
}

/** Refresh every user-loaded outcome page; cancellation never publishes late state. */
export class OperationPages {
  value: Operation | undefined;
  private cursors: (string | undefined)[] = [undefined];
  private generation = 0;
  private lifetime = new AbortController();
  private reading = new AbortController();
  private operationId: string | undefined;
  private busy = false;
  constructor(private read = readOperation) {}
  reset() {
    this.generation++;
    this.reading.abort();
    this.reading = new AbortController();
    this.busy = false;
    this.operationId = undefined;
    this.cursors = [undefined];
    this.value = undefined;
  }
  async refresh(id: string) {
    if (this.lifetime.signal.aborted) return;
    if (id !== this.operationId) {
      this.reset();
      this.operationId = id;
    }
    if (this.busy) return;
    this.busy = true;
    const generation = ++this.generation;
    const signal = AbortSignal.any([this.lifetime.signal, this.reading.signal]);
    try {
      const pages = await Promise.all(
        this.cursors.map((cursor) => this.read(id, cursor, signal)),
      );
      if (signal.aborted || generation !== this.generation) return;
      if (pages.some((page) => page.operation_id !== id))
        throw new Error('The operation response did not match the request.');
      this.value = {
        ...pages[0],
        items: [
          ...new Map(
            pages
              .flatMap((page) => page.items)
              .map((item) => [item.room_id, item]),
          ).values(),
        ],
        next_cursor: pages.at(-1)!.next_cursor,
      };
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }
  async more(id: string) {
    if (id !== this.operationId) return this.refresh(id);
    const cursor = this.value?.next_cursor;
    if (!cursor || this.busy || this.lifetime.signal.aborted) return;
    this.busy = true;
    const generation = ++this.generation;
    const signal = AbortSignal.any([this.lifetime.signal, this.reading.signal]);
    try {
      const page = await this.read(id, cursor, signal);
      if (signal.aborted || generation !== this.generation) return;
      if (page.operation_id !== id)
        throw new Error('The operation response did not match the request.');
      this.cursors.push(cursor);
      this.value = {
        ...page,
        items: [
          ...new Map(
            [...(this.value?.items ?? []), ...page.items].map((item) => [
              item.room_id,
              item,
            ]),
          ).values(),
        ],
      };
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }
  dispose() {
    this.generation++;
    this.lifetime.abort();
    this.reading.abort();
  }
}

export function validateAttachments(
  items: ReadonlyArray<{ name: string; size: number }>,
) {
  if (items.length > 32) throw new Error('Choose at most32 personal files.');
  const names = new Set<string>();
  let total = 0;
  for (const item of items) {
    filePath('rooms', 'validation', item.name);
    const name = item.name.toLowerCase();
    if (names.has(name))
      throw new Error('Choose distinct filenames, ignoring case.');
    names.add(name);
    if (item.size > 50 * 1024 * 1024) throw new Error('A file exceeds50 MiB.');
    total += item.size;
  }
  if (total > 100 * 1024 * 1024)
    throw new Error('Personal files exceed100 MiB.');
}
