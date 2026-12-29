import type { GroupReviewRow } from './group-review';

export function reviewValue(
  r: GroupReviewRow,
  k: string,
): string | number | null {
  switch (k) {
    case 'Room':
      return r.title || r.alias;
    case 'Status':
      return r.status;
    case 'Last edit':
      return r.last_student_edit_at ? Date.parse(r.last_student_edit_at) : null;
    case 'Hidden':
      return r.context_quality === 'disabled' ||
        r.context_quality === 'unavailable'
        ? null
        : r.hidden.duration_ms;
    case 'Disconnected':
      return r.context_quality === 'disabled' ||
        r.context_quality === 'unavailable'
        ? null
        : r.disconnected.duration_ms;
    case 'Runs':
      return r.run_count_window;
    case 'Elapsed':
      return r.elapsed_ms;
    default:
      return r.remaining_ms;
  }
}
export function reviewDuration(n: number | null): string {
  if (n === null) return '—';
  const seconds = Math.max(0, Math.floor(n / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h ${minutes}m`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}
export function reviewShow(r: GroupReviewRow, k: string, asOf: string) {
  const v = reviewValue(r, k);
  if (v === null) {
    if (
      (k === 'Hidden' || k === 'Disconnected') &&
      r.context_quality === 'disabled'
    )
      return 'Disabled';
    return '—';
  }
  if (k === 'Room' || k === 'Status' || k === 'Runs')
    return String(v).replace(/_/g, ' ');
  if (k === 'Last edit') return reviewDuration(Date.parse(asOf) - Number(v));
  const count =
    k === 'Hidden'
      ? r.hidden.count
      : k === 'Disconnected'
        ? r.disconnected.count
        : 0;
  const summary =
    k === 'Hidden'
      ? r.hidden
      : k === 'Disconnected'
        ? r.disconnected
        : undefined;
  return `${count ? count + ' · ' : ''}${reviewDuration(Number(v))}${summary?.incomplete ? ' · Incomplete' : ''}`;
}

export function reviewDeadline(value: string | null): string {
  if (!value) return 'None';
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return 'Unknown';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'long',
  }).format(at);
}

export interface ReviewTimeLimits {
  end: string | null;
  firstJoin: string | null;
  personal: number | null;
}

export function effectiveDeadline(limits: ReviewTimeLimits): string | null {
  const end = limits.end ? Date.parse(limits.end) : Infinity;
  const personal =
    limits.firstJoin && limits.personal !== null
      ? Date.parse(limits.firstJoin) + limits.personal
      : Infinity;
  const at = Math.min(end, personal);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

export function extendReviewLimits(
  limits: ReviewTimeLimits,
  delta: number,
  extendWindow: boolean,
): ReviewTimeLimits {
  return {
    ...limits,
    end:
      extendWindow && limits.end
        ? new Date(Date.parse(limits.end) + delta).toISOString()
        : limits.end,
    personal: limits.personal === null ? null : limits.personal + delta,
  };
}

export function reviewPersonalLimit(limits: ReviewTimeLimits): string {
  if (limits.personal === null) return 'None';
  if (!limits.firstJoin)
    return `${reviewDuration(limits.personal)} from first admission`;
  return reviewDeadline(
    new Date(Date.parse(limits.firstJoin) + limits.personal).toISOString(),
  );
}

export function reviewRoomIdentity(
  room: Pick<GroupReviewRow, 'title' | 'alias'>,
): string {
  return room.title ? `${room.title} (${room.alias})` : room.alias;
}
