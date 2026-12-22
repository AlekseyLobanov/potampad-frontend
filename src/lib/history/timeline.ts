import { request, roomEndpoint } from '../api';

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
  }[];
  size: { at: string; revision: number; char_count: number }[];
  markers: TimelineMarker[];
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
