import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExamState } from './contracts';
import {
  ExamClock,
  remainingMs,
  localDeadline,
  openingRemainingMs,
  countdownText,
} from './exam-clock';

const state: ExamState = {
  protocol_version: 3,
  state: 'running',
  server_now: '2027-01-15T07:01:00Z',
  opens_at: '2027-01-15T07:00:00Z',
  end_at: '2027-01-15T08:00:00Z',
  first_join_at: '2027-01-15T07:00:30Z',
  deadline_at: '2027-01-15T07:30:30Z',
  closed_at: null,
  close_reason: null,
  version: 1,
};
afterEach(() => vi.restoreAllMocks());

describe('authoritative-clock', () => {
  it('ignores a local clock shift and advances only elapsed monotonic time', () => {
    vi.spyOn(Date, 'now').mockReturnValue(0);
    expect(remainingMs(state, 1000)).toBe(1769000);
    vi.mocked(Date.now).mockReturnValue(9999999999999);
    expect(remainingMs(state, 2000)).toBe(1768000);
    expect(remainingMs(state, -1000)).toBe(1770000);
    expect(remainingMs(state, 2000000)).toBe(0);
  });
  it('ordinary v2 and an exam without deadline have no timer', () => {
    expect(remainingMs(undefined, 1000)).toBeNull();
    expect(remainingMs({ ...state, deadline_at: null }, 1000)).toBeNull();
  });
  it('accepts an extension and new server clock even with the same version', () => {
    const clock = new ExamClock();
    clock.update(state, 100);
    expect(clock.remaining(1100)).toBe(1769000);
    clock.update(
      {
        ...state,
        server_now: '2027-01-15T07:02:00Z',
        deadline_at: '2027-01-15T07:45:00Z',
      },
      1100,
    );
    expect(clock.remaining(2100)).toBe(2579000);
    clock.update(
      { ...state, version: 2, deadline_at: '2027-01-15T07:50:00Z' },
      2100,
    );
    expect(clock.remaining(3100)).toBe(2939000);
  });
  it('at zero requests one reread per deadline without declaring the room closed', () => {
    const clock = new ExamClock();
    clock.update({ ...state, deadline_at: '2027-01-15T07:01:01Z' }, 100);
    expect(clock.needsRefresh(1099)).toBe(false);
    expect(clock.needsRefresh(1100)).toBe(true);
    expect(clock.needsRefresh(2100)).toBe(false);
    clock.update({ ...state, deadline_at: '2027-01-15T07:01:01Z' }, 2100);
    expect(clock.needsRefresh(4100)).toBe(false);
    clock.update(
      { ...state, version: 2, deadline_at: '2027-01-15T07:01:05Z' },
      4100,
    );
    expect(clock.needsRefresh(9100)).toBe(true);
  });
  it('formats the deadline in the chosen local timezone', () => {
    expect(localDeadline(state.deadline_at!, 'en-GB', 'Asia/Tokyo')).toContain(
      '16:30',
    );
    expect(
      localDeadline(state.deadline_at!, 'en-GB', 'America/New_York'),
    ).toContain('02:30');
  });
});

describe('opening countdown', () => {
  it('uses the server clock, handles zero and absent openings without enabling entry', () => {
    const availability = {
      protocol_version: 3 as const,
      state: 'scheduled' as const,
      server_now: '2027-01-15T06:55:00Z',
      opens_at: '2027-01-15T07:00:00Z',
      runtime: null,
    };
    vi.spyOn(Date, 'now').mockReturnValue(0);
    expect(openingRemainingMs(availability, 1000)).toBe(299000);
    expect(openingRemainingMs(availability, 300001)).toBe(0);
    expect(openingRemainingMs({ ...availability, opens_at: null }, 0)).toBe(0);
    expect(
      openingRemainingMs({ ...availability, state: 'waiting' }, 0),
    ).toBeNull();
    expect(openingRemainingMs(undefined, 0)).toBeNull();
    expect(countdownText(299999)).toBe('05:00');
    expect(countdownText(3601000)).toBe('1:00:01');
  });
  it('formats the local deadline without a timezone suffix', () => {
    expect(
      localDeadline(state.deadline_at!, 'en-GB', 'Asia/Tokyo'),
    ).not.toMatch(/GMT|UTC|JST/);
  });
});
