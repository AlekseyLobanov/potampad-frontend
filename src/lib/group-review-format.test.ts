import { expect, it } from 'vitest';
import {
  effectiveDeadline,
  extendReviewLimits,
  reviewDuration,
} from './group-review-format';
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
