import { ApiError, request, jsonBody } from './api';
import type {
  ClassroomGroup,
  ClassroomPage,
  ManagedRoom,
  Admission,
} from './classroom';
import type { RoomDocument } from './contracts';
import type { TimelineData } from './history/timeline';
import type { ReviewData, ReviewPage, HistoryRun } from './history/model';
import {
  OperationPages,
  type GroupAction,
  type Operation,
  type OperationItem,
} from './group-management';
import { CreationAttempt, localDateInput, utcInput, utcBefore } from './groups';

/** Only an invalid cursor from an overview request that sent an existing order
 * or cursor may trigger a first-page retry. History cursors are independent. */
export class ReviewOrderExpiredError extends ApiError {
  constructor(error: ApiError) {
    super(
      error.status,
      error.code,
      error.message,
      error.retryAfterMs,
      error.details,
    );
    this.name = 'ReviewOrderExpiredError';
  }
}

/** A failed history request cannot establish that its room has disappeared. */
export class ReviewHistoryError extends ApiError {
  constructor(error: unknown) {
    const apiError = error instanceof ApiError ? error : undefined;
    super(
      apiError?.status ?? 0,
      apiError?.code ?? 'request_failed',
      `Could not load room history: ${error instanceof Error ? error.message : 'Request failed'}`,
      apiError?.retryAfterMs,
      apiError?.details,
    );
    this.name = 'ReviewHistoryError';
  }
}

export interface IntervalSummary {
  count: number;
  duration_ms: number;
  max_ms: number;
  current_ms: number;
  incomplete: boolean;
  rate_per_10m: number | null;
  fraction: number | null;
}
export interface GroupReviewRow {
  room_id: string;
  title: string;
  notes: string;
  admission_locked: boolean;
  execution_enabled: boolean;
  execution_available: boolean;
  reviewer_can_toggle_execution: boolean;
  alias: string;
  status: string;
  first_join_at: string | null;
  deadline_at: string | null;
  closed_at: string | null;
  last_student_edit_at: string | null;
  elapsed_ms: number | null;
  remaining_ms: number | null;
  through_event_seq: number;
  through_review_seq: number;
  facts_through_event_seq?: number;
  facts_through_review_seq?: number;
  run_count_window: number;
  revision_count_window: number;
  context_quality: string;
  hidden: IntervalSummary;
  unfocused: IntervalSummary;
  outside_focus: IntervalSummary;
  disconnected: IntervalSummary;
  edits: (TimelineData['edits'][number] & {
    runs?: number;
    hidden?: boolean;
    unfocused?: boolean;
    disconnected?: boolean;
  })[];
}
export interface ReviewActionState {
  busy: boolean;
  settled: boolean;
  operationId?: string;
  operation?: Operation;
  attempt?: CreationAttempt<GroupAction, { operation_id: string }>;
  pendingInput?: GroupAction;
  error?: string;
  errorPhase?: 'submit' | 'status';
  issues: OperationItem[];
}
export function newReviewActionState(): ReviewActionState {
  return { busy: false, settled: true, issues: [] };
}
export type ToggleState = 'on' | 'off' | 'mixed' | 'unavailable';
export function reviewToggleState(values: boolean[]): ToggleState {
  if (!values.length) return 'unavailable';
  if (values.every(Boolean)) return 'on';
  if (values.every((value) => !value)) return 'off';
  return 'mixed';
}
export function reviewActionIssues(operation: Operation): OperationItem[] {
  return operation.items.filter(
    (item) =>
      item.code === 'capped_by_window' ||
      (item.status !== 'succeeded' &&
        !(item.status === 'skipped' && item.code === 'closed')),
  );
}
export function reviewActionReason(item: OperationItem): string {
  const reasons: Record<string, string> = {
    no_time_limit: 'No existing time limit',
    capped_by_window: 'Existing window caps the deadline',
    execution_unavailable: 'Code execution is unavailable or restricted',
    out_of_scope: 'Room is no longer in this group',
    deleted: 'Room was deleted',
    version_conflict: 'Room changed during the operation',
    begin_locked: 'The room has already started',
    invalid_time: 'The time or deadline is invalid',
    invalid_action: 'This action is invalid for the room',
    authorization_revoked: 'Review access was revoked',
    group_unavailable: 'Group is unavailable',
  };
  return (
    reasons[item.code ?? ''] ??
    (item.status === 'stopped'
      ? 'Operation stopped'
      : item.status === 'skipped'
        ? 'Room was skipped'
        : 'Could not apply the action')
  );
}
export async function submitReviewOperation(
  state: ReviewActionState,
  start: (
    input: GroupAction,
    key: string,
    signal: AbortSignal,
  ) => Promise<{ operation_id: string }>,
  signal: AbortSignal,
  input: GroupAction,
  roomID: string | undefined,
  retry = false,
) {
  if (!retry) {
    state.pendingInput = roomID ? { ...input, room_id: roomID } : input;
    state.operationId = undefined;
    state.operation = undefined;
    state.issues = [];
  }
  state.error = undefined;
  state.errorPhase = undefined;
  state.busy = true;
  state.settled = false;
  try {
    state.attempt ??= new CreationAttempt(start, signal);
    const accepted = await state.attempt.submit(state.pendingInput!);
    state.attempt.reset();
    state.operationId = accepted.operation_id;
  } catch (error) {
    state.settled = true;
    throw error;
  } finally {
    state.busy = false;
  }
}

export async function readReviewOperation(
  pages: OperationPages,
  operationId: string,
  current: () => boolean,
  continuePaging: () => boolean,
  includeCapped = false,
): Promise<{ operation: Operation; issues?: OperationItem[] } | undefined> {
  await pages.refresh(operationId);
  if (!current() || !pages.value) return;
  const operation = pages.value;
  if (!['completed', 'failed'].includes(operation.state)) return { operation };
  const counters = operation.counters;
  if (
    !includeCapped &&
    !counters.skipped &&
    !counters.conflict &&
    !counters.stopped &&
    operation.state !== 'failed'
  )
    return { operation, issues: [] };
  while (pages.value.next_cursor) {
    if (!current() || !continuePaging()) return;
    await pages.more(operationId);
    if (!current() || !pages.value) return;
  }
  return { operation: pages.value, issues: reviewActionIssues(pages.value) };
}
export interface GroupContextAggregate {
  rooms: number;
  measured: number;
  fraction: number | null;
  median_duration_ms: number | null;
}
export type ReviewSort =
  | 'title'
  | 'status'
  | 'last_edit'
  | 'hidden'
  | 'disconnected'
  | 'runs'
  | 'elapsed'
  | 'remaining';
export interface ReviewQuery {
  window: string;
  sort: ReviewSort;
  direction: 'asc' | 'desc';
  search: string;
  filter: string;
  limit: number;
  order?: string;
  cursor?: string;
}
export interface GroupActionSummary {
  open_rooms: number;
  execution: ToggleState;
  admission: ToggleState;
  execution_eligible: number;
}
export interface GroupOverview {
  as_of: string;
  server_now: string;
  order?: string | null;
  new_matches?: number;
  page_start?: number;
  actions: GroupActionSummary;
  group: ClassroomGroup;
  rights: { can_close: boolean; expires_at: string };
  rows: GroupReviewRow[];
  totals: {
    rooms: number;
    started: number;
    active: number;
    disconnected: number;
    closed: number;
    context_measured: number;
    context: Record<
      'hidden' | 'unfocused' | 'outside_focus' | 'disconnected',
      GroupContextAggregate
    >;
  };
  refresh_ms: number;
  matched: number;
  next_cursor: string | null;
}
export interface ReviewLink {
  id: string;
  label: string;
  expires_at: string;
  revoked_at: string | null;
  can_close: boolean;
  created_at: string;
  last_used_at: string | null;
}
export interface RoomDetail {
  room: ManagedRoom;
  document: RoomDocument;
  through_review_seq: number;
  can_close: boolean;
  metrics?: GroupReviewRow;
  as_of?: string;
  server_now?: string;
}

export function reviewRoomPatch(
  old: ManagedRoom,
  draft: {
    title: string;
    notes: string;
    begin: string;
    end: string;
    limit?: number;
    seats?: number;
  },
  metadata: boolean,
): Record<string, unknown> {
  const patch: Record<string, unknown> = { expected_version: old.version };
  if (metadata) {
    if (draft.title !== old.title) patch.title = draft.title;
    if (draft.notes !== old.notes) patch.notes = draft.notes;
    return patch;
  }
  if (draft.begin !== localDateInput(old.begin_at))
    patch.begin_at = utcInput(draft.begin);
  if (draft.end !== localDateInput(old.end_at))
    patch.end_at = utcInput(draft.end);
  const nextBegin =
    'begin_at' in patch ? (patch.begin_at as string | null) : old.begin_at;
  const nextEnd =
    'end_at' in patch ? (patch.end_at as string | null) : old.end_at;
  if (nextBegin && nextEnd && !utcBefore(nextBegin, nextEnd))
    throw new Error('The end must be after the beginning.');

  const ms = draft.limit === undefined ? null : draft.limit * 60000;
  if (ms !== null && (!Number.isSafeInteger(ms) || ms <= 0 || ms > 31536000000))
    throw new Error('Enter a positive personal limit of at most 365 days.');
  if (ms !== old.time_limit_ms) patch.time_limit_ms = ms;
  const max = draft.seats ?? null;
  const allowed = Number(old.effective_policy.max_participants);
  if (
    max !== null &&
    (!Number.isSafeInteger(max) ||
      max < 1 ||
      (Number.isFinite(allowed) && max > allowed))
  )
    throw new Error(
      Number.isFinite(allowed)
        ? `Maximum users must be an integer from 1 to ${allowed}.`
        : 'Maximum users must be a positive integer.',
    );
  if (max !== old.max_users) patch.max_users = max;
  return patch;
}

export function groupReviewAPI(id: string, admin: boolean) {
  const base = admin ? `/admin/groups/${id}` : `/group-review/${id}`;
  const actions = admin ? `${base}/review-actions` : `${base}/actions`;
  const room = (id: string) => `${base}/rooms/${id}`;
  return {
    startAction: (input: GroupAction, key: string, signal: AbortSignal) =>
      request<{ operation_id: string }>(actions, {
        method: 'POST',
        signal,
        ...jsonBody(input),
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      }),
    readOperation: (
      id: string,
      cursor: string | undefined,
      signal: AbortSignal,
    ) =>
      request<Operation>(
        `${actions}/${encodeURIComponent(id)}?${new URLSearchParams({ limit: '50', ...(cursor ? { cursor } : {}) })}`,
        { signal },
      ),
    exchange: (key: string, signal: AbortSignal) =>
      request(`${base}/session`, {
        method: 'POST',
        ...jsonBody({ key }),
        signal,
      }),
    overview: (query: string | ReviewQuery, signal: AbortSignal) => {
      const params = new URLSearchParams(
        typeof query === 'string'
          ? { window: query }
          : {
              window: query.window,
              sort: query.sort,
              direction: query.direction,
              search: query.search,
              filter: query.filter,
              limit: String(query.limit),
              ...(query.order ? { order: query.order } : {}),
              ...(query.cursor ? { cursor: query.cursor } : {}),
            },
      );
      return request<GroupOverview>(`${base}/overview?${params}`, {
        signal,
      }).catch((error: unknown) => {
        if (
          (params.has('order') || params.has('cursor')) &&
          error instanceof ApiError &&
          error.status === 400 &&
          error.code === 'invalid_cursor'
        )
          throw new ReviewOrderExpiredError(error);
        throw error;
      });
    },
    detail: (id: string, signal: AbortSignal, window?: string) =>
      request<RoomDetail>(
        `${room(id)}${window ? `?${new URLSearchParams({ window })}` : ''}`,
        { signal },
      ),
    roomLinks: (signal: AbortSignal) =>
      request<{ rooms: { room_id: string; title: string; alias: string }[] }>(
        `${base}/room-links`,
        { signal },
      ),
    analytics: (id: string, cut: number, signal: AbortSignal) =>
      request<TimelineData>(
        `${room(id)}/history/analytics?max_points=80&through_event_seq=${cut}`,
        { signal },
      ),
    review: (id: string, cut: number, review: number, signal: AbortSignal) =>
      request<ReviewData>(
        `${room(id)}/history/review?through_event_seq=${cut}&through_review_seq=${review}`,
        { signal },
      ),
    revision: (
      id: string,
      cut: number,
      revision: number,
      at: number | undefined,
      signal: AbortSignal,
    ) =>
      request<RoomDocument>(
        `${room(id)}/history/revisions/${revision}?through_event_seq=${cut}${at === undefined ? '' : `&at_event_seq=${at}`}`,
        { signal },
      ),
    runs: async (
      id: string,
      cut: number,
      review: number,
      signal: AbortSignal,
    ): Promise<HistoryRun[]> => {
      const runs: HistoryRun[] = [];
      let after = '';
      do {
        const page = await request<ReviewPage>(
          `${room(id)}/history/list?kind=run&compact_runs=true&through_event_seq=${cut}&through_review_seq=${review}&limit=100${after}`,
          { signal },
        );
        for (const item of page.items)
          if (item.kind === 'run') runs.push(item.run);
        after = page.has_more ? `&after_item=${page.next}` : '';
      } while (after);
      return runs;
    },
    atTime: (id: string, cut: number, at: string, signal: AbortSignal) =>
      request<RoomDocument>(
        `${room(id)}/history/at-time?through_event_seq=${cut}&at=${encodeURIComponent(at)}`,
        { signal },
      ),
    patch: (id: string, patch: unknown, signal: AbortSignal) =>
      request(`${room(id)}/limits`, {
        method: 'PATCH',
        ...jsonBody(patch),
        signal,
      }),
    close: (id: string, signal: AbortSignal) =>
      request(`${room(id)}/close`, { method: 'POST', signal }),
    admissions: async (
      id: string,
      signal: AbortSignal,
    ): Promise<Admission[]> => {
      const admissions: Admission[] = [];
      let cursor: string | null = null;
      do {
        const page: ClassroomPage<Admission> = await request(
          `${room(id)}/admissions?${new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) })}`,
          { signal },
        );
        admissions.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor);
      return admissions;
    },
    revokeAdmission: (id: string, participant: string, signal: AbortSignal) =>
      request(`${room(id)}/admissions/${participant}`, {
        method: 'DELETE',
        signal,
      }),
    links: (signal: AbortSignal) =>
      request<ReviewLink[]>(`${base}/review-links`, { signal }),
    issue: (
      label: string,
      can_close: boolean,
      expires_at: string | null,
      signal: AbortSignal,
    ) =>
      request<ReviewLink & { url: string }>(`${base}/review-links`, {
        method: 'POST',
        ...jsonBody({ label, can_close, expires_at }),
        signal,
      }),
    revoke: (link: string, signal: AbortSignal) =>
      request(`${base}/review-links/${link}`, { method: 'DELETE', signal }),
  };
}

export function miniTimeline(row: GroupReviewRow): TimelineData {
  return {
    through_event_seq: row.facts_through_event_seq ?? row.through_event_seq,
    algorithm_version: 'group-review-1',
    time_basis: 'recorded_at',
    buckets: [],
    markers: [],
    size: [],
    edits: row.edits,
    range_start_at: row.edits[0]?.started_at ?? null,
    range_end_at: row.edits.at(-1)?.ended_at ?? null,
    thresholds: {
      edits_bucket_seconds: 60,
      timeline_minor_tick_seconds: 60,
      timeline_major_tick_seconds: 300,
    },
  };
}
