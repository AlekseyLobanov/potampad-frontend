import { request, roomEndpoint } from '../api';
import type { ContextInterval, ReviewNote } from './model';

export function timelineTooltipPosition(
  rect: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>,
) {
  const above = rect.top >= 85;
  return {
    x: rect.left + rect.width / 2,
    y: above ? rect.top - 5 : rect.bottom + 5,
    above,
  };
}

type TimelineNote = Pick<ReviewNote, 'anchor_at'> &
  Partial<Pick<ReviewNote, 'event_seq' | 'recorded_at'>>;

// A historical note on the initial snapshot belongs to the initial document
// state. Its creation-time anchor would otherwise restore the provisioning gap.
export function timelineNoteAt(
  note: TimelineNote,
  start: string | null,
  createdAt?: string,
): number {
  const anchor = Date.parse(note.anchor_at);
  if (note.event_seq !== 1 || !createdAt || anchor !== Date.parse(createdAt))
    return anchor;
  const baseline = start
    ? Date.parse(start)
    : Date.parse(note.recorded_at ?? '');
  return Number.isFinite(baseline) ? Math.max(anchor, baseline) : anchor;
}

export function timelineBounds(
  start: string | null,
  end: string | null,
  notes: readonly TimelineNote[],
  intervals: readonly ContextInterval[] = [],
  liveNow?: number,
  closedAt?: string,
  interviewStartedAt?: string,
  createdAt?: string,
): { first: number; last: number } {
  let first = start ? Date.parse(start) : Infinity;
  let last = end ? Date.parse(end) : -Infinity;
  for (const note of notes) {
    const at = timelineNoteAt(note, start, createdAt);
    if (!Number.isFinite(at)) continue;
    first = Math.min(first, at);
    last = Math.max(last, at);
  }
  for (const interval of intervals) {
    const start = Date.parse(interval.started_at ?? interval.observed_at);
    const end = interval.ended_at ? Date.parse(interval.ended_at) : start;
    if (!Number.isFinite(start + end)) continue;
    first = Math.min(first, start);
    last = Math.max(last, start, end);
    if (!interval.finished && liveNow !== undefined && Number.isFinite(liveNow))
      last = Math.max(last, liveNow);
  }
  if (interviewStartedAt) {
    const started = Date.parse(interviewStartedAt);
    if (Number.isFinite(started)) {
      first = Math.min(first, started);
      last = Math.max(last, started);
      if (liveNow !== undefined && Number.isFinite(liveNow))
        last = Math.max(last, liveNow);
    }
  }
  if (closedAt && Number.isFinite(first))
    last = Math.max(last, Date.parse(closedAt));
  return { first, last };
}

interface TimelineTick {
  at: number;
  bold: boolean;
}

export function timelineAxisTicks(
  ticks: readonly TimelineTick[],
  first: number,
  last: number,
  width: number,
): TimelineTick[] {
  const span = last - first;
  if (span <= 0 || !Number.isFinite(span) || width <= 0) return [];
  const candidates = ticks.filter((tick) => tick.bold);
  const plotWidth = width * 0.96;
  const minimumGap = 60;
  const spacing =
    candidates.length > 1
      ? ((candidates[1].at - candidates[0].at) / span) * plotWidth
      : plotWidth;
  const stride = Math.max(1, Math.ceil(minimumGap / spacing));
  return candidates.filter(
    (tick, index) =>
      index % stride === 0 &&
      ((tick.at - first) / span) * plotWidth >= minimumGap &&
      ((last - tick.at) / span) * plotWidth >= minimumGap,
  );
}

interface ContextSegment {
  interval: ContextInterval;
  start: number;
  end: number;
}

export function timelineContextTracks(
  intervals: readonly ContextInterval[],
  first: number,
  last: number,
): [string, ContextSegment[]][] {
  if (!Number.isFinite(first + last) || last < first) return [];
  const tracks = new Map<string, ContextSegment[]>();
  for (const interval of intervals) {
    const start = Date.parse(interval.started_at ?? interval.observed_at);
    const end = interval.ended_at
      ? Date.parse(interval.ended_at)
      : interval.finished
        ? start
        : last;
    if (!Number.isFinite(start + end) || start > last || end < first) continue;
    const key = `${interval.participant_id}:${interval.kind}`;
    const segment = {
      interval,
      start: Math.max(first, start),
      end: Math.min(last, end),
    };
    const track = tracks.get(key);
    if (track) track.push(segment);
    else tracks.set(key, [segment]);
  }
  // The graph presents effective participant context. A connection loss takes
  // precedence over the same client’s browser observations; the journal stays intact.
  const losses = new Map<string, ContextSegment[]>();
  const clientKey = (interval: ContextInterval) =>
    `${interval.participant_id}:${interval.client_id ?? 'legacy'}`;
  for (const track of tracks.values()) {
    for (const segment of track) {
      if (segment.interval.kind !== 'room_connection_lost') continue;
      const key = clientKey(segment.interval);
      const gaps = losses.get(key) ?? [];
      gaps.push(segment);
      losses.set(key, gaps);
    }
  }
  return [...tracks].flatMap(([key, track]) => {
    if (track[0].interval.kind === 'room_connection_lost')
      return [[key, track] as [string, ContextSegment[]]];
    const visible = track.flatMap((segment) => {
      const gaps = losses.get(clientKey(segment.interval)) ?? [];
      let fragments = [segment];
      for (const gap of gaps) {
        fragments = fragments.flatMap((part) => {
          if (gap.end <= part.start || gap.start > part.end) return [part];
          const result: ContextSegment[] = [];
          if (part.start < gap.start) result.push({ ...part, end: gap.start });
          if (part.end > gap.end) result.push({ ...part, start: gap.end });
          return result;
        });
      }
      return fragments;
    });
    return visible.length ? [[key, visible] as [string, ContextSegment[]]] : [];
  });
}

export interface ReviewStatus {
  interview_started_at: string | null;
  closed_at: string | null;
  server_now: string;
  through_event_seq: number;
  through_review_seq: number;
}

export interface InterviewClock {
  status: ReviewStatus;
  receivedAt: number;
}

export function formatInterviewElapsed(
  clock: InterviewClock | undefined,
  now: number,
): string {
  const started = clock?.status.interview_started_at;
  if (!clock || !started) return '00:00:00';
  const end = clock.status.closed_at
    ? Date.parse(clock.status.closed_at)
    : Date.parse(clock.status.server_now) + Math.max(0, now - clock.receivedAt);
  const elapsed = end - Date.parse(started);
  if (!Number.isFinite(elapsed) || elapsed <= 0) return '00:00:00';
  return [
    Math.floor(elapsed / 3_600_000),
    Math.floor(elapsed / 60_000) % 60,
    Math.floor(elapsed / 1000) % 60,
  ]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

type ReviewBoundary = Pick<
  ReviewStatus,
  'through_event_seq' | 'through_review_seq'
>;

export function hasNewReviewCut(
  current: ReviewBoundary,
  previous?: ReviewBoundary,
): boolean {
  return (
    !previous ||
    current.through_event_seq > previous.through_event_seq ||
    current.through_review_seq > previous.through_review_seq
  );
}

export async function reviewStatus(
  alias: string,
  signal: AbortSignal,
): Promise<ReviewStatus | undefined> {
  const session = await request<{ review_status?: ReviewStatus }>(
    `${roomEndpoint(alias)}/session`,
    { signal },
  );
  return session.review_status;
}

export interface TimelineBucket {
  first_revision: number;
  last_revision: number;
  started_at: string;
  ended_at: string;
  added: number;
  deleted: number;
  char_count: number;
}

export interface TimelineMarker {
  type: string;
  first_revision: number;
  last_revision: number;
  recorded_at: string;
  details: Record<string, unknown>;
}

export interface TimelineData {
  through_event_seq: number;
  algorithm_version: string;
  time_basis: string;
  buckets: TimelineBucket[];
  range_start_at: string | null;
  range_end_at: string | null;
  thresholds: {
    edits_bucket_seconds: number;
    timeline_minor_tick_seconds: number;
    timeline_major_tick_seconds: number;
  };
  edits: {
    started_at: string;
    ended_at: string;
    added: number;
    deleted: number;
    runs?: number;
    hidden?: boolean;
    unfocused?: boolean;
    disconnected?: boolean;
  }[];
  size: { at: string; revision: number; char_count: number }[];
  markers: TimelineMarker[];
}

/** Merge adjacent marked buckets into an occupancy band without claiming exact interval boundaries. */
export function compactContextBands(
  edits: TimelineData['edits'],
  kind: 'hidden' | 'unfocused' | 'disconnected',
) {
  const bands: { started_at: string; ended_at: string; buckets: number }[] = [];
  for (const bucket of edits) {
    if (!bucket[kind]) continue;
    const previous = bands.at(-1);
    if (
      previous &&
      Date.parse(previous.ended_at) === Date.parse(bucket.started_at)
    ) {
      previous.ended_at = bucket.ended_at;
      previous.buckets++;
    } else
      bands.push({
        started_at: bucket.started_at,
        ended_at: bucket.ended_at,
        buckets: 1,
      });
  }
  return bands;
}

export type TimelineMetric = 'edits' | 'size';

type RevisionRange = Pick<TimelineBucket, 'first_revision' | 'last_revision'>;

export function isPasteBucket(
  bucket: RevisionRange,
  groups: readonly (RevisionRange & { type: string })[],
): boolean {
  return groups.some(
    (group) =>
      group.type === 'Pasted content' &&
      group.first_revision <= bucket.first_revision &&
      group.last_revision >= bucket.last_revision,
  );
}

export function timelineData(
  alias: string,
  signal: AbortSignal,
  through?: number,
): Promise<TimelineData> {
  const query = new URLSearchParams({ max_points: '80' });
  if (through !== undefined) query.set('through_event_seq', String(through));
  return request(`${roomEndpoint(alias)}/history/analytics?${query}`, {
    signal,
  });
}

export function timelineSeries(
  buckets: readonly TimelineBucket[],
  metric: TimelineMetric,
) {
  const parsed = buckets
    .map((bucket) => ({ ...bucket, atMs: Date.parse(bucket.ended_at) }))
    .filter(({ atMs }) => Number.isFinite(atMs))
    .sort(
      (left, right) =>
        left.atMs - right.atMs || left.last_revision - right.last_revision,
    );
  const first = parsed[0]?.atMs ?? 0;
  const span = Math.max(1, (parsed.at(-1)?.atMs ?? first) - first);
  return parsed.map((bucket) => ({
    ...bucket,
    x: (bucket.atMs - first) / span,
    value:
      metric === 'edits' ? bucket.added + bucket.deleted : bucket.char_count,
  }));
}

export function markerLabel(type: string): string {
  switch (type) {
    case 'rapid_input':
      return 'Rapid input: many characters arrived in a short recorded typing interval.';
    case 'large_addition':
      return 'Large addition: one change inserted a substantial amount of text.';
    case 'large_deletion':
      return 'Large deletion: one change removed a substantial part of the document.';
    case 'inactivity':
      return 'Long pause between recorded changes.';
    default:
      return type.replace(/_/g, ' ');
  }
}

type EditCounts = Pick<TimelineBucket, 'added' | 'deleted'>;

export function editActivityLimit(buckets: readonly EditCounts[]): number {
  const values = buckets
    .map(({ added, deleted }) => added + deleted)
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  const max = values.at(-1) ?? 1;
  if (values.length < 10) return max;
  const p90 = values[Math.ceil((9 * values.length) / 10) - 1];
  return 2 * max > 5 * p90 ? Math.ceil((7 * p90) / 5) : max;
}

export function editActivityHeight(bucket: EditCounts, limit: number) {
  const value = bucket.added + bucket.deleted;
  const total = Math.min(value, limit);
  return { total, added: value ? (total * bucket.added) / value : 0 };
}
