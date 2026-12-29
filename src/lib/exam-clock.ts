import type { Availability, ExamState } from './contracts';

type DeadlineState = Pick<ExamState, 'server_now' | 'deadline_at'>;

/** Elapsed time is measured since receipt using performance.now(), never wall time. */
export function remainingMs(
  state: DeadlineState | undefined,
  elapsedMs: number,
): number | null {
  if (!state || state.deadline_at === null) return null;
  const remaining =
    Date.parse(state.deadline_at) -
    Date.parse(state.server_now) -
    Math.max(0, elapsedMs);
  return Number.isFinite(remaining) ? Math.max(0, remaining) : 0;
}

/** One reread per expired boundary; polling remains responsible for later retries. */
export class ExamClock {
  private state?: ExamState;
  private receivedAt = 0;
  private refreshedDeadline?: string;

  update(state: ExamState | undefined, receivedAt: number): void {
    this.state = state;
    this.receivedAt = receivedAt;
  }

  remaining(now = performance.now()): number | null {
    return remainingMs(this.state, now - this.receivedAt);
  }

  needsRefresh(now = performance.now()): boolean {
    const deadline = this.state?.deadline_at;
    if (
      !deadline ||
      this.state?.state === 'closed' ||
      this.remaining(now) !== 0 ||
      this.refreshedDeadline === deadline
    )
      return false;
    this.refreshedDeadline = deadline;
    return true;
  }
}

/** The opening countdown is only advisory until a fresh availability permits entry. */
export function openingRemainingMs(
  state: Availability | undefined,
  elapsedMs: number,
): number | null {
  if (state?.state !== 'scheduled') return null;
  if (state.opens_at === null) return 0;
  return remainingMs(
    { server_now: state.server_now, deadline_at: state.opens_at },
    elapsedMs,
  );
}

export function countdownText(remaining: number): string {
  const seconds = Math.ceil(Math.max(0, remaining) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function localDeadline(
  deadline: string,
  locale?: string,
  timeZone?: string,
): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(deadline));
}
