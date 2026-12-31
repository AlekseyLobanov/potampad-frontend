import { expect, it } from 'vitest';
import {
  effectiveDeadline,
  extendReviewLimits,
  reviewDuration,
  reviewShow,
  reviewValue,
  reviewDeadline,
  reviewPersonalLimit,
  reviewRoomIdentity,
} from './group-review-format';
import type { GroupReviewRow } from './group-review';
import { compactContextBands } from './history/timeline';

it('keeps long durations compact without changing sort values', () => {
  expect(reviewDuration(14394 * 60000 + 37000)).toBe('9d 23h 54m');
  expect(reviewDuration(112 * 60000 + 6000)).toBe('1h 52m');
  expect(reviewDuration(65 * 1000)).toBe('1m 5s');
  expect(reviewDuration(null)).toBe('—');
});

it('forecasts the effective deadline from the earlier personal and window limits', () => {
  const limits = {
    firstJoin: '2027-01-15T11:00:00Z',
    end: '2027-01-15T11:40:00Z',
    personal: 25 * 60000,
  };
  expect(effectiveDeadline(limits)).toBe('2027-01-15T11:25:00.000Z');
  expect(effectiveDeadline(extendReviewLimits(limits, 20 * 60000, false))).toBe(
    '2027-01-15T11:40:00.000Z',
  );
  expect(effectiveDeadline(extendReviewLimits(limits, 20 * 60000, true))).toBe(
    '2027-01-15T11:45:00.000Z',
  );
  expect(effectiveDeadline({ ...limits, firstJoin: null })).toBe(
    '2027-01-15T11:40:00.000Z',
  );
  expect(
    effectiveDeadline({ ...limits, firstJoin: null, end: null }),
  ).toBeNull();
});

it('merges adjacent occupancy buckets without inventing exact intervals or bridging gaps', () => {
  const bucket = (from: number, to: number, disconnected = true) => ({
    started_at: new Date(from * 1000).toISOString(),
    ended_at: new Date(to * 1000).toISOString(),
    added: 0,
    deleted: 0,
    disconnected,
  });
  const result = compactContextBands(
    [bucket(0, 60), bucket(60, 120), bucket(120, 180, false), bucket(180, 240)],
    'disconnected',
  );
  expect(result).toEqual([
    {
      started_at: bucket(0, 60).started_at,
      ended_at: bucket(60, 120).ended_at,
      buckets: 2,
    },
    {
      started_at: bucket(180, 240).started_at,
      ended_at: bucket(180, 240).ended_at,
      buckets: 1,
    },
  ]);
});

it('presents review values without inventing context measurements or changing numeric sort values', () => {
  const summary = {
    count: 2,
    duration_ms: 65000,
    max_ms: 40000,
    current_ms: 0,
    incomplete: true,
    rate_per_10m: null,
    fraction: null,
  };
  const row: GroupReviewRow = {
    room_id: 'room',
    title: 'Interview',
    alias: 'room-alias',
    notes: '',
    admission_locked: false,
    execution_enabled: true,
    execution_available: true,
    reviewer_can_toggle_execution: false,
    status: 'in_progress',
    first_join_at: null,
    deadline_at: null,
    closed_at: null,
    last_student_edit_at: '2027-01-15T11:00:00Z',
    elapsed_ms: 60000,
    remaining_ms: null,
    through_event_seq: 3,
    through_review_seq: 1,
    run_count_window: 4,
    revision_count_window: 2,
    context_quality: 'complete',
    hidden: summary,
    disconnected: summary,
    unfocused: summary,
    outside_focus: summary,
    edits: [],
  };
  const asOf = '2027-01-15T11:01:00Z';
  expect(reviewShow(row, 'Room', asOf)).toBe('Interview');
  expect(reviewShow({ ...row, title: '' }, 'Room', asOf)).toBe('room-alias');
  expect(reviewShow(row, 'Status', asOf)).toBe('in progress');
  expect(reviewShow(row, 'Last edit', asOf)).toBe('1m 0s');
  expect(reviewShow(row, 'Runs', asOf)).toBe('4');
  expect(reviewShow(row, 'Elapsed', asOf)).toBe('1m 0s');
  expect(reviewShow(row, 'Remaining', asOf)).toBe('—');
  expect(
    reviewShow({ ...row, last_student_edit_at: null }, 'Last edit', asOf),
  ).toBe('—');
  for (const column of ['Hidden', 'Disconnected']) {
    expect(reviewValue(row, column)).toBe(65000);
    expect(reviewShow(row, column, asOf)).toBe('2 · 1m 5s · Incomplete');
    expect(
      reviewShow({ ...row, context_quality: 'disabled' }, column, asOf),
    ).toBe('Disabled');
    expect(
      reviewShow({ ...row, context_quality: 'unavailable' }, column, asOf),
    ).toBe('—');
  }
  expect(reviewRoomIdentity(row)).toBe('Interview (room-alias)');
  expect(reviewRoomIdentity({ ...row, title: '' })).toBe('room-alias');
});

it('distinguishes missing and invalid deadlines from a personal limit awaiting admission', () => {
  expect(reviewDeadline(null)).toBe('None');
  expect(reviewDeadline('invalid')).toBe('Unknown');
  expect(
    reviewPersonalLimit({ end: null, firstJoin: null, personal: null }),
  ).toBe('None');
  expect(
    reviewPersonalLimit({ end: null, firstJoin: null, personal: 60000 }),
  ).toBe('1m 0s from first admission');
  expect(
    reviewPersonalLimit({
      end: null,
      firstJoin: '2027-01-15T11:00:00Z',
      personal: 60000,
    }),
  ).toBe(reviewDeadline('2027-01-15T11:01:00Z'));
});
