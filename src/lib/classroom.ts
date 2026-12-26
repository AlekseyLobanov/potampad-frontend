import type { PublicPreload, RuntimeReference } from './execution/model';
import type {
  Availability,
  Bootstrap,
  ExamState,
  Rights,
  RoomPolicy,
  RoomProtocol,
  ReviewerExamState,
  Session,
} from './contracts';
import {
  ApiError,
  getCapabilities,
  jsonBody,
  request,
  roomEndpoint,
} from './api';

// Keep participant state an explicit public projection. Server authorization
// remains responsible for ensuring private data never crosses the wire.
function pick<T, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(
    keys
      .filter((key) => Object.prototype.hasOwnProperty.call(source, key))
      .map((key) => [key, source[key]]),
  ) as Pick<T, K>;
}

function publicRights(rights: Rights): Rights {
  return pick(rights, [
    'can_edit',
    'can_review',
    'can_close',
    'can_issue_reviewer_link',
  ]);
}

export function publicSession(session: Session): Session {
  return {
    ...pick(session, ['participant_id', 'role', 'display_name', 'expires_at']),
    rights: publicRights(session.rights),
  };
}

function publicPolicy(settings: RoomPolicy): RoomPolicy {
  const policy: RoomPolicy = {
    ...pick(settings, [
      'settings_schema_version',
      'settings_revision',
      'policy_id',
      'protocol_version',
      'changes_format',
      'default_language',
      'allowed_languages',
    ]),
    sync: pick(settings.sync, [
      'batch_interval_ms',
      'max_batch_updates',
      'max_batch_bytes',
      'pending_warning_ms',
    ]),
    limits: pick(settings.limits, [
      'max_document_bytes',
      'max_participants',
      'max_selections_per_client',
    ]),
    presence: pick(settings.presence, [
      'update_interval_ms',
      'heartbeat_interval_ms',
      'ttl_ms',
      'cursor_idle_timeout_ms',
    ]),
  };
  if (settings.history)
    policy.history = pick(settings.history, [
      'refresh_interval_ms',
      'snapshot_every_revisions',
      'group_pause_ms',
      'group_max_age_ms',
    ]);
  if (settings.analytics)
    policy.analytics = pick(settings.analytics, [
      'edits_bucket_seconds',
      'timeline_minor_tick_seconds',
      'timeline_major_tick_seconds',
      'version',
      'large_addition_chars',
      'large_paste_chars',
      'rapid_input_chars',
      'rapid_input_window_ms',
      'large_deletion_ratio',
      'inactivity_ms',
    ]);
  if (settings.code_execution)
    policy.code_execution = pick(settings.code_execution, [
      'preload_mode',
      'preload_timeout_ms',
      'preload_retries',
      'enabled_by_default',
      'reviewer_can_toggle',
      'allowed_languages',
      'execution_timeout_ms',
      'runtime_load_timeout_ms',
      'max_output_bytes',
      'min_run_interval_ms',
      'max_concurrent_runs',
    ]);
  return policy;
}

export function publicBootstrap(bootstrap: Bootstrap): Bootstrap {
  const result: Bootstrap = {
    ...pick(bootstrap, [
      'client_id',
      'initial_revision',
      'initial_event_seq',
      'report_context',
      'sync_metrics_enabled',
    ]),
    room: pick(bootstrap.room, [
      'id',
      'alias',
      'status',
      'created_at',
      'admission_locked',
    ]),
    document: pick(bootstrap.document, [
      'text',
      'language',
      'revision',
      'event_seq',
    ]),
    settings: publicPolicy(bootstrap.settings),
    rights: publicRights(bootstrap.rights),
  };
  if (bootstrap.execution) {
    result.execution = {
      ...pick(bootstrap.execution, ['enabled', 'show_active']),
      active_run: bootstrap.execution.active_run
        ? pick(bootstrap.execution.active_run, [
            'run_id',
            'participant_id',
            'author_display_name',
            'client_id',
            'revision',
            'language',
            'deadline',
          ])
        : null,
    };
    if (bootstrap.execution.runtime !== undefined)
      result.execution.runtime =
        bootstrap.execution.runtime === null
          ? null
          : publicRuntime(bootstrap.execution.runtime);
  }
  if (bootstrap.settings.protocol_version === 3 && bootstrap.exam_state)
    result.exam_state = publicExamState(bootstrap.exam_state);
  return result;
}

const validDate = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
const nullableDate = (value: unknown) => value === null || validDate(value);
const validState = (value: unknown) =>
  ['scheduled', 'waiting', 'running', 'closed'].includes(value as string);

export function publicExamState(state: ExamState): ExamState {
  if (
    !state ||
    state.protocol_version !== 3 ||
    !validState(state.state) ||
    !validDate(state.server_now) ||
    ![
      state.opens_at,
      state.end_at,
      state.first_join_at,
      state.deadline_at,
      state.closed_at,
    ].every(nullableDate) ||
    !(state.close_reason === null || typeof state.close_reason === 'string') ||
    !Number.isSafeInteger(state.version) ||
    state.version < 0
  )
    throw new ApiError(0, 'invalid_exam_state', 'Room state is unavailable.');
  return pick(state, [
    'protocol_version',
    'state',
    'server_now',
    'opens_at',
    'end_at',
    'first_join_at',
    'deadline_at',
    'closed_at',
    'close_reason',
    'version',
  ]);
}

function invalidRuntime(): never {
  throw new ApiError(
    0,
    'invalid_availability',
    'Runtime preparation is unavailable.',
  );
}
export function publicRuntime(value: RuntimeReference): RuntimeReference {
  if (
    !value ||
    !['python', 'go'].includes(value.language) ||
    !(value.language === 'go'
      ? value.profile_id === null
      : ['python-base', 'python-numpy', 'python-ml'].includes(
          value.profile_id as string,
        )) ||
    !/^[a-f0-9]{64}$/.test(value.manifest_digest) ||
    value.manifest_url !== `/runtime/manifests/${value.manifest_digest}.json` ||
    !Number.isSafeInteger(value.download_bytes) ||
    value.download_bytes < 0
  )
    invalidRuntime();
  return pick(value, [
    'language',
    'profile_id',
    'manifest_digest',
    'manifest_url',
    'download_bytes',
  ]);
}
function publicPreload(value: PublicPreload): PublicPreload {
  const runtime = publicRuntime(value);
  const policy = value.preload_policy;
  if (
    !policy ||
    !['lazy', 'parallel', 'before_join'].includes(policy.preload_mode) ||
    !Number.isSafeInteger(policy.preload_timeout_ms) ||
    policy.preload_timeout_ms <= 0 ||
    !Number.isSafeInteger(policy.preload_retries) ||
    policy.preload_retries < 0 ||
    policy.preload_retries > 2
  )
    invalidRuntime();
  return {
    ...runtime,
    preload_policy: pick(policy, [
      'preload_mode',
      'preload_timeout_ms',
      'preload_retries',
    ]),
  };
}

export async function getAvailability(
  alias: string,
  signal: AbortSignal,
): Promise<Availability> {
  const value = await request<Availability>(
    `${roomEndpoint(alias)}/availability`,
    { signal },
  );
  if (
    !value ||
    ![1, 2, 3].includes(value.protocol_version) ||
    !validState(value.state) ||
    !validDate(value.server_now) ||
    !nullableDate(value.opens_at) ||
    value.runtime === undefined
  )
    throw new ApiError(
      0,
      'invalid_availability',
      'Room availability is unavailable.',
    );
  return {
    ...pick(value, ['protocol_version', 'state', 'server_now', 'opens_at']),
    runtime: value.runtime === null ? null : publicPreload(value.runtime),
  };
}

export async function getExamState(
  alias: string,
  signal: AbortSignal,
): Promise<ExamState> {
  return publicExamState(
    await request<ExamState>(`${roomEndpoint(alias)}/exam-state`, { signal }),
  );
}

export async function negotiateRoomProtocol(
  alias: string,
  signal: AbortSignal,
): Promise<RoomProtocol> {
  const capabilities = await getCapabilities(signal);
  if (!capabilities.supported_protocol_versions?.includes(3)) return 2;
  const availability = await getAvailability(alias, signal);
  if (availability.protocol_version > 3)
    throw new ApiError(
      409,
      'client_upgrade_required',
      'Reload this page to update PotamPad',
    );
  return availability.protocol_version === 3 ? 3 : 2;
}

export interface RoomMetadata {
  title: string;
  notes: string;
  version: number;
}
export interface MetadataPatch {
  expected_version: number;
  title?: string;
  notes?: string;
}
export interface GroupInput {
  title: string;
  notes?: string;
  expires_at?: string | null;
}
export interface ClassroomGroup extends RoomMetadata {
  id: string;
  created_at: string;
  expires_at: string | null;
}
export interface GroupPatch extends MetadataPatch {
  expires_at?: string | null;
}
export interface ManagedRoomInput {
  group_id?: string | null;
  title?: string;
  notes?: string;
  begin_at?: string | null;
  end_at?: string | null;
  time_limit_ms?: number | null;
  max_users?: number | null;
  language?: string;
  content?: string;
  runtime?: string;
  prelude?: string;
  postlude?: string;
}
export interface ManagedRoomSummary {
  first_join_at: string | null;
  last_edit_at: string | null;
  deadline_at: string | null;
  closed_at: string | null;
  close_reason: string | null;
  participant_count: number;
  active_seats: number;
  revision: number;
  run_count: number;
  size_bytes: number;
}
export interface ManagedRoom extends RoomMetadata {
  id: string;
  alias: string;
  room_url: string;
  group_id: string | null;
  status: Availability['state'];
  created_at: string;
  begin_at: string | null;
  end_at: string | null;
  time_limit_ms: number | null;
  max_users: number | null;
  effective_policy: Record<string, unknown>;
  summary: ManagedRoomSummary;
}
export interface ClassroomPage<T> {
  items: T[];
  next_cursor: string | null;
}
export interface GroupSummary {
  total: number;
  statuses: Record<string, number>;
  close_reasons: Record<string, number>;
}
export interface Admission {
  participant_id: string;
  display_name: string;
  admitted_at: string;
  revoked_at: string | null;
}

export type ManagedRoomSortField = 'title' | 'status' | 'activity';
export interface ManagedRoomSort {
  sort: ManagedRoomSortField;
  direction: 'asc' | 'desc';
}
const managedRoom = (id: string) => `/manage/rooms/${encodeURIComponent(id)}`;
const managedGroup = (id: string) => `/manage/groups/${encodeURIComponent(id)}`;
const pageQuery = (cursor?: string, sort?: ManagedRoomSort) => {
  const params = new URLSearchParams({
    ...(cursor ? { cursor } : {}),
    ...sort,
  });
  return params.size ? `?${params}` : '';
};

export function createGroup(
  input: GroupInput,
  key: string,
  signal: AbortSignal,
): Promise<ClassroomGroup> {
  return request('/manage/groups', {
    method: 'POST',
    signal,
    ...jsonBody(input),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  });
}
export function listGroups(
  signal: AbortSignal,
  cursor?: string,
): Promise<ClassroomPage<ClassroomGroup>> {
  return request(`/manage/groups${pageQuery(cursor)}`, { signal });
}
export function getGroup(
  id: string,
  signal: AbortSignal,
): Promise<ClassroomGroup> {
  return request(managedGroup(id), { signal });
}
export function patchGroup(
  id: string,
  patch: GroupPatch,
  signal: AbortSignal,
): Promise<ClassroomGroup> {
  return request(managedGroup(id), {
    method: 'PATCH',
    signal,
    ...jsonBody(patch),
  });
}
export function groupRooms(
  id: string,
  signal: AbortSignal,
  cursor?: string,
  sort?: ManagedRoomSort,
): Promise<ClassroomPage<ManagedRoom>> {
  return request(`${managedGroup(id)}/rooms${pageQuery(cursor, sort)}`, {
    signal,
  });
}
export function groupSummary(
  id: string,
  signal: AbortSignal,
): Promise<GroupSummary> {
  return request(`${managedGroup(id)}/summary`, { signal });
}
export function createManagedRoom(
  input: ManagedRoomInput,
  key: string,
  signal: AbortSignal,
): Promise<ManagedRoom> {
  return request('/manage/rooms', {
    method: 'POST',
    signal,
    ...jsonBody(input),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  });
}
export function listManagedRooms(
  signal: AbortSignal,
  cursor?: string,
  sort?: ManagedRoomSort,
): Promise<ClassroomPage<ManagedRoom>> {
  return request(`/manage/rooms${pageQuery(cursor, sort)}`, { signal });
}
export function getManagedRoom(
  id: string,
  signal: AbortSignal,
): Promise<ManagedRoom> {
  return request(managedRoom(id), { signal });
}
export function patchManagedRoom(
  id: string,
  patch: MetadataPatch,
  signal: AbortSignal,
): Promise<ManagedRoom> {
  return request(managedRoom(id), {
    method: 'PATCH',
    signal,
    ...jsonBody(patch),
  });
}
export function getRoomMetadata(
  alias: string,
  signal: AbortSignal,
): Promise<RoomMetadata> {
  return request(`${roomEndpoint(alias)}/metadata`, { signal });
}
export function patchRoomMetadata(
  alias: string,
  patch: MetadataPatch,
  signal: AbortSignal,
): Promise<RoomMetadata> {
  return request(`${roomEndpoint(alias)}/metadata`, {
    method: 'PATCH',
    signal,
    ...jsonBody(patch),
  });
}
export function listAdmissions(
  alias: string,
  signal: AbortSignal,
  cursor?: string,
): Promise<ClassroomPage<Admission>> {
  return request(
    `${roomEndpoint(alias)}/admissions?${new URLSearchParams({ limit: '50', ...(cursor ? { cursor } : {}) })}`,
    {
      signal,
    },
  );
}
export function revokeAdmission(
  alias: string,
  participantID: string,
  signal: AbortSignal,
): Promise<void> {
  return request(
    `${roomEndpoint(alias)}/admissions/${encodeURIComponent(participantID)}`,
    { method: 'DELETE', signal },
  );
}
export function listManagedAdmissions(
  id: string,
  signal: AbortSignal,
  cursor?: string,
): Promise<ClassroomPage<Admission>> {
  return request(`${managedRoom(id)}/admissions${pageQuery(cursor)}`, {
    signal,
  });
}
export function revokeManagedAdmission(
  id: string,
  participantID: string,
  signal: AbortSignal,
): Promise<void> {
  return request(
    `${managedRoom(id)}/admissions/${encodeURIComponent(participantID)}`,
    { method: 'DELETE', signal },
  );
}

/** Refreshes server-clock state; version alone does not identify a fresh deadline. */
export function watchExamState(
  alias: string,
  signal: AbortSignal,
  changed: (state: ExamState) => void,
  failed: (error: unknown) => void,
): () => Promise<void> {
  let pending: AbortController | undefined;
  let terminal = false;
  const timer = setInterval(() => void refresh(), 15000);
  signal.addEventListener(
    'abort',
    () => {
      clearInterval(timer);
      pending?.abort();
    },
    { once: true },
  );
  async function refresh() {
    if (signal.aborted || terminal) {
      clearInterval(timer);
      return;
    }
    pending?.abort();
    const current = new AbortController();
    pending = current;
    const requestSignal = AbortSignal.any([signal, current.signal]);
    try {
      const state = await getExamState(alias, requestSignal);
      if (!requestSignal.aborted) {
        if (state.state === 'closed') {
          terminal = true;
          clearInterval(timer);
        }
        changed(state);
      }
    } catch (error) {
      if (requestSignal.aborted) return;
      if (
        error instanceof ApiError &&
        [401, 403, 404, 409, 410].includes(error.status)
      ) {
        terminal = true;
        clearInterval(timer);
      }
      failed(error);
    }
  }
  void refresh();
  return refresh;
}

export async function getReviewerExamState(
  alias: string,
  signal: AbortSignal,
): Promise<ReviewerExamState> {
  const state = await request<ReviewerExamState>(
    `${roomEndpoint(alias)}/exam-state`,
    { signal },
  );
  const publicState = publicExamState(state);
  if (
    typeof state.admission_locked !== 'boolean' ||
    !(
      state.max_users === null ||
      (Number.isSafeInteger(state.max_users) && state.max_users > 0)
    ) ||
    !Number.isSafeInteger(state.active_seats) ||
    state.active_seats < 0
  )
    throw new ApiError(
      0,
      'invalid_exam_state',
      'Room admission state is unavailable.',
    );
  return {
    ...publicState,
    ...pick(state, ['admission_locked', 'max_users', 'active_seats']),
  };
}

export function issueManagedReviewerLink(
  id: string,
  signal: AbortSignal,
): Promise<{ reviewer_secret: string; reviewer_url: string }> {
  return request(`${managedRoom(id)}/reviewer-links`, {
    method: 'POST',
    signal,
  });
}

export interface ReviewerWorkspaceState {
  metadata?: RoomMetadata;
  draft?: Pick<RoomMetadata, 'title' | 'notes'>;
  quota?: ReviewerExamState;
  blocks?: { prelude: string; postlude: string };
  accessLost: boolean;
  admissions: Admission[];
  nextCursor: string | null;
  busy: boolean;
  loading?: boolean;
  conflict: boolean;
  conflictVersion?: number;
  error: string;
}

/** Private state scoped to a verified reviewer session, never to document revisions. */
export function createReviewerWorkspace(
  alias: string,
  role: Session['role'],
  canReview: boolean,
  lifetime: AbortSignal,
  changed: (state: ReviewerWorkspaceState) => void,
) {
  if (!canReview || !['reviewer', 'delegated_reviewer'].includes(role)) return;
  const canWrite = role === 'reviewer';
  const controller = new AbortController();
  const signal = AbortSignal.any([lifetime, controller.signal]);
  let refreshError = false;
  let editVersion: number | undefined;
  const dirtyFields = new Set<'title' | 'notes'>();
  let reading = false,
    blocked = false;
  let admissionGeneration = 0;
  let quotaGeneration = 0;
  let state: ReviewerWorkspaceState = {
    admissions: [],
    nextCursor: null,
    busy: false,
    conflict: false,
    accessLost: false,
    error: '',
  };
  const empty = () => ({
    admissions: [],
    nextCursor: null,
    busy: false,
    conflict: false,
    accessLost: false,
    error: '',
  });
  lifetime.addEventListener(
    'abort',
    () => {
      dirtyFields.clear();
      editVersion = undefined;
      state = empty();
      changed(state);
    },
    { once: true },
  );
  function update(patch: Partial<ReviewerWorkspaceState>) {
    if (!signal.aborted && !blocked) {
      state = { ...state, ...patch };
      changed(state);
    }
  }
  async function operation(action: () => Promise<void>) {
    if (signal.aborted || blocked || state.busy) return;
    refreshError = false;
    update({ busy: true, error: '' });
    try {
      await action();
    } catch (error) {
      failure(error);
    } finally {
      update({ busy: false });
    }
  }
  function terminal(error: unknown) {
    return (
      error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
    );
  }
  function failure(error: unknown) {
    if (signal.aborted || blocked) return;
    if (terminal(error)) {
      blocked = true;
      state = {
        ...empty(),
        accessLost: true,
        error: 'Reviewer access is no longer available.',
      };
      controller.abort();
      dirtyFields.clear();
      editVersion = undefined;
      changed(state);
      return;
    }
    update({
      error:
        error instanceof ApiError
          ? error.message
          : 'Reviewer information is unavailable. Try again.',
    });
  }
  async function read(action: () => Promise<void>) {
    if (reading || blocked || signal.aborted || state.busy) return;
    reading = true;
    update({ loading: true });
    try {
      await action();
      if (refreshError) {
        refreshError = false;
        update({ error: '' });
      }
    } catch (error) {
      if (terminal(error)) failure(error);
      else if (
        !state.busy &&
        !state.conflict &&
        (!state.error || refreshError)
      ) {
        refreshError = true;
        failure(error);
      }
    } finally {
      reading = false;
      update({ loading: false });
    }
  }
  async function completeReads(reads: Promise<void>[]) {
    const results = await Promise.allSettled(
      reads.map(async (read) => {
        try {
          await read;
        } catch (error) {
          if (terminal(error)) failure(error);
          throw error;
        }
      }),
    );
    const rejected = results.find((result) => result.status === 'rejected');
    if (rejected?.status === 'rejected') throw rejected.reason;
  }
  async function admissions(cursor?: string) {
    const generation = ++admissionGeneration;
    let page = await listAdmissions(alias, signal, cursor);
    let rows = cursor ? [...state.admissions, ...page.items] : [...page.items];
    while (
      !cursor &&
      rows.length < state.admissions.length &&
      page.next_cursor &&
      !signal.aborted
    ) {
      page = await listAdmissions(alias, signal, page.next_cursor);
      rows.push(...page.items);
    }
    if (signal.aborted || generation !== admissionGeneration) return;
    update({
      admissions: [
        ...new Map(rows.map((row) => [row.participant_id, row])).values(),
      ],
      nextCursor: page.next_cursor,
    });
  }
  async function quota() {
    const generation = ++quotaGeneration;
    const value = await getReviewerExamState(alias, signal);
    if (generation === quotaGeneration) update({ quota: value });
  }
  async function blocks() {
    if (!canWrite) return;
    const value = await request<{ prelude: string; postlude: string }>(
      `${roomEndpoint(alias)}/task-blocks`,
      { signal },
    );
    update({ blocks: value });
  }
  async function latestMetadata(force = false) {
    const value = await getRoomMetadata(alias, signal);
    if (state.metadata && value.version < state.metadata.version) return;
    if (force || editVersion === undefined)
      update({
        metadata: value,
        ...(force ? { conflictVersion: value.version } : {}),
        ...(editVersion === undefined
          ? { draft: { title: value.title, notes: value.notes } }
          : {}),
      });
  }
  function cancel() {
    dirtyFields.clear();
    editVersion = undefined;
    const metadata =
      state.conflict && state.conflictVersion === undefined
        ? undefined
        : state.metadata;
    refreshError = false;
    update({
      metadata,
      draft: metadata
        ? { title: metadata.title, notes: metadata.notes }
        : undefined,
      conflict: false,
      conflictVersion: undefined,
      error: '',
    });
  }
  async function write() {
    if (
      !canWrite ||
      !state.metadata ||
      !state.draft ||
      editVersion === undefined
    )
      return;
    if (!dirtyFields.size) {
      cancel();
      return;
    }
    const patch: MetadataPatch = { expected_version: editVersion };
    for (const field of dirtyFields) patch[field] = state.draft[field];
    try {
      const value = await patchRoomMetadata(alias, patch, signal);
      if (signal.aborted || blocked) return;
      dirtyFields.clear();
      editVersion = undefined;
      update({
        metadata: value,
        draft: { title: value.title, notes: value.notes },
        conflict: false,
        conflictVersion: undefined,
        error: '',
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        update({
          conflict: true,
          conflictVersion: undefined,
          error: 'Metadata changed elsewhere. Your draft is preserved.',
        });
        await latestMetadata(true);
      } else throw error;
    }
  }
  return {
    get state() {
      return state;
    },
    canWrite,
    refresh: () =>
      read(async () => {
        await completeReads([
          latestMetadata(),
          admissions(),
          quota(),
          blocks(),
        ]);
      }),
    refreshQuota: () => read(quota),
    refreshAdmissions: () =>
      read(async () => {
        await completeReads([admissions(), quota()]);
      }),
    edit(patch: Partial<Pick<RoomMetadata, 'title' | 'notes'>>) {
      if (
        !canWrite ||
        blocked ||
        state.busy ||
        !state.draft ||
        !state.metadata ||
        signal.aborted
      )
        return;
      editVersion ??= state.metadata.version;
      for (const field of ['title', 'notes'] as const) {
        if (patch[field] !== undefined) {
          if (patch[field] === state.metadata[field]) dirtyFields.delete(field);
          else dirtyFields.add(field);
        }
      }
      update({ draft: { ...state.draft, ...patch } });
    },
    cancel,
    save: () => (!state.conflict ? operation(write) : Promise.resolve()),
    retry: (confirmedVersion = state.conflictVersion) =>
      canWrite && state.conflict
        ? operation(async () => {
            if (
              confirmedVersion === undefined ||
              confirmedVersion !== state.conflictVersion
            ) {
              await latestMetadata(true);
              return;
            }
            editVersion = confirmedVersion;
            await write();
          })
        : Promise.resolve(),
    loadMore: () =>
      operation(async () => {
        if (state.nextCursor) await admissions(state.nextCursor);
      }),
    revoke: (participantID: string) =>
      !canWrite
        ? Promise.resolve()
        : operation(async () => {
            await revokeAdmission(alias, participantID, signal);
            if (!signal.aborted) await completeReads([admissions(), quota()]);
          }),
  };
}
export type ReviewerWorkspace = NonNullable<
  ReturnType<typeof createReviewerWorkspace>
>;
