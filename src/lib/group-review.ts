import { request, jsonBody } from './api';
import type {
  ClassroomGroup,
  ClassroomPage,
  ManagedRoom,
  Admission,
} from './classroom';
import type { RoomDocument } from './contracts';
import type { TimelineData } from './history/timeline';
import type { ReviewData, ReviewPage, HistoryRun } from './history/model';

export interface IntervalSummary {
  count: number;
  duration_ms: number;
  max_ms: number;
  current_ms: number;
  incomplete: boolean;
}
export interface GroupReviewRow {
  room_id: string;
  title: string;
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
  disconnected: IntervalSummary;
  edits: (TimelineData['edits'][number] & {
    runs?: number;
    hidden?: boolean;
    unfocused?: boolean;
    disconnected?: boolean;
  })[];
}
export interface GroupContextAggregate {
  rooms: number;
  measured: number;
  fraction: number | null;
  median_duration_ms: number | null;
}
export interface GroupOverview {
  as_of: string;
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
}

export function groupReviewAPI(id: string, admin: boolean) {
  const base = admin ? `/admin/groups/${id}` : `/group-review/${id}`;
  const room = (id: string) => `${base}/rooms/${id}`;
  return {
    exchange: (key: string, signal: AbortSignal) =>
      request(`${base}/session`, {
        method: 'POST',
        ...jsonBody({ key }),
        signal,
      }),
    overview: (window: string, signal: AbortSignal) =>
      request<GroupOverview>(`${base}/overview?window=${window}`, { signal }),
    detail: (id: string, signal: AbortSignal) =>
      request<RoomDetail>(room(id), { signal }),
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
