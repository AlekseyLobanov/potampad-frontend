import { describe, expect, it } from 'vitest';
import {
  elapsedLabel,
  markerGroups,
  showMarkerFilters,
  type TimelineEvent,
} from './marker-groups';

function event(
  at: number,
  key: string,
  symbol: TimelineEvent['symbol'] = 'run',
  count?: number,
): TimelineEvent {
  return { at, key, symbol, count, label: key, select: () => {} };
}

describe('timeline marker grouping', () => {
  it('groups neighboring pixels, preserves tied ordering, and separates at larger widths', () => {
    const events = [
      event(100, 'a'),
      event(100, 'b', 'edit-note'),
      event(150, 'c'),
      event(900, 'd'),
    ];
    const narrow = markerGroups(events, 0, 1000, 400, false);
    expect(narrow.map((group) => group.items.map((item) => item.key))).toEqual([
      ['a', 'b', 'c'],
      ['d'],
    ]);
    expect(narrow[0]).toMatchObject({ key: 'a', runs: 2, notes: 1 });
    expect(
      markerGroups(events, 0, 1000, 2000, false).map((group) => group.key),
    ).toEqual(['a', 'c', 'd']);
  });

  it('fits counts, preserves the midpoint and insets an interval frame', () => {
    const events = Array.from({ length: 11 }, (_, i) =>
      event(200 + i * 20, String(i)),
    );
    const [group] = markerGroups(events, 0, 1000, 1000, true);
    expect(group.center).toBeCloseTo(308);
    expect(group.width).toBeCloseTo(188);
    expect(group.runs).toBe(11);
    const aggregate = markerGroups(
      [{ ...event(0, 'bucket', 'run', 120), end: 100 }],
      0,
      1000,
      500,
      true,
    )[0];
    expect(aggregate.runs).toBe(120);
    expect(aggregate.center - aggregate.width / 2).toBeGreaterThanOrEqual(0);
    expect(aggregate.width).toBeGreaterThan(19);
  });

  it('handles invalid and zero-duration ranges without overlapping markers', () => {
    const events = [event(1, 'a'), event(1, 'b'), event(NaN, 'invalid')];
    expect(markerGroups(events, NaN, 1, 200, false)).toEqual([]);
    expect(markerGroups(events, 1, 1, 0, false)).toEqual([]);
    expect(markerGroups([], 1, 1, 100, false)).toEqual([]);
    expect(markerGroups(events, 1, 1, 100, true)[0]).toMatchObject({
      center: 50,
      runs: 2,
    });
  });

  it.each([
    [23, 7, false],
    [25, 6, false],
    [28, 7, true],
    [30, 8, true],
    [60, 0, false],
  ])(
    'applies exact type thresholds for %i runs and %i notes',
    (runs, notes, expected) =>
      expect(showMarkerFilters(runs, notes)).toBe(expected),
  );

  it('formats time from an independent origin', () => {
    expect(elapsedLabel(5000)).toBe('00:05');
    expect(elapsedLabel(5000, true)).toBe('00:00:05');
    expect(elapsedLabel(3605000)).toBe('01:00:05');
    expect(elapsedLabel(-5000)).toBe('−00:05');
  });
});
