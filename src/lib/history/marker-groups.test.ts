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

  it('preserves distributed activity with adjacent gaps below 44px', () => {
    const events = Array.from({ length: 60 }, (_, i) =>
      event(5_000 + i * 90_000, String(i)),
    );
    for (const span of [false, true]) {
      const groups = markerGroups(events, 0, 5_400_000, 1320, span);
      expect(groups.length).toBeGreaterThan(10);
      expect(groups.flatMap((group) => group.items)).toEqual(events);
      expect(groups.every((group) => group.last - group.first < 300_000)).toBe(
        true,
      );
      for (let i = 1; i < groups.length; i++) {
        const previous = groups[i - 1];
        const current = groups[i];
        expect(current.center - current.width / 2).toBeGreaterThanOrEqual(
          previous.center + previous.width / 2 + 4,
        );
      }
    }
  });

  it.each([
    { width: 360, spacing: 90_000, mixed: true, count: 60 },
    { width: 720, spacing: 90_000, mixed: true, count: 60 },
    { width: 1320, spacing: 90_000, mixed: true, count: 60 },
    { width: 800, spacing: 15_000, mixed: false, count: 360 },
  ])(
    'keeps distributed mixed or dense runs local at $width px',
    ({ width, spacing, mixed, count }) => {
      const events = Array.from({ length: count }, (_, i) => {
        const at = 5_000 + i * spacing;
        return [
          event(at, 'run-' + i),
          ...(mixed && i % 2 === 0 ? [event(at, 'note-' + i, 'note')] : []),
        ];
      }).flat();
      for (const span of [false, true]) {
        const groups = markerGroups(events, 0, 5_400_000, width, span);
        expect(groups.length).toBeGreaterThanOrEqual(3);
        expect(groups.flatMap((group) => group.items)).toEqual(events);
        expect(groups.reduce((sum, group) => sum + group.runs, 0)).toBe(count);
        expect(groups.reduce((sum, group) => sum + group.notes, 0)).toBe(
          mixed ? count / 2 : 0,
        );
        for (let i = 0; i < groups.length; i++) {
          const group = groups[i];
          expect(group.last - group.first).toBeLessThan(5_400_000 / 2);
          expect(group.center - group.width / 2).toBeGreaterThanOrEqual(-1e-6);
          expect(group.center + group.width / 2).toBeLessThanOrEqual(
            width + 1e-6,
          );
          if (span) {
            expect(group.width + 1e-6).toBeGreaterThanOrEqual(
              (0.96 * width * (group.last - group.first)) / 5_400_000 - 4,
            );
          }
          if (i > 0) {
            const previous = groups[i - 1];
            expect(
              group.center - group.width / 2 + 1e-6,
            ).toBeGreaterThanOrEqual(previous.center + previous.width / 2 + 4);
          }
        }
      }
    },
  );

  it('fits counts, preserves the midpoint and insets an interval frame', () => {
    const events = Array.from({ length: 11 }, (_, i) =>
      event(200 + i * 2, String(i)),
    );
    const groups = markerGroups(events, 0, 1000, 1000, true);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ runs: 11, width: 45 });
    expect(groups[0].center).toBeCloseTo(221.6);
    const aggregate = markerGroups(
      [{ ...event(200, 'bucket', 'run', 120), end: 400 }],
      0,
      1000,
      1000,
      true,
    )[0];
    expect(aggregate.runs).toBe(120);
    expect(aggregate.center).toBeCloseTo(308);
    expect(aggregate.width).toBeCloseTo(188);
  });

  it('keeps the minimum gap at the exact boundary and merges colliding mixed counters', () => {
    const width = 1000 / 0.96;
    expect(
      markerGroups([event(100, 'a'), event(144, 'b')], 0, 1000, width, false),
    ).toHaveLength(2);
    const mixed = [
      event(100, 'a'),
      event(101, 'b', 'note'),
      event(150, 'c'),
      event(151, 'd', 'note'),
    ];
    expect(markerGroups(mixed, 0, 1000, width, false)).toHaveLength(1);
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
