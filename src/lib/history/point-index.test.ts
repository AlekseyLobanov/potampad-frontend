import { describe, expect, it } from 'vitest';
import {
  lastAtOrBefore,
  pointIndex,
  type IndexedHistoryPoint,
} from './point-index';

describe('portable journal navigation', () => {
  const points: IndexedHistoryPoint[] = [
    { revision: 0, event_seq: 0, atMs: 100 },
    { revision: 0, event_seq: 1, atMs: 100 },
    { revision: 1, event_seq: 2, atMs: 110 },
    { revision: 2, event_seq: 2, atMs: 110 },
    { revision: 2, event_seq: 3, atMs: 110 },
    { revision: 2, event_seq: 4, atMs: 150 },
    { revision: 3, event_seq: 5, atMs: 150 },
  ];
  it('uses last point at or before time, including equal timestamps and clamping', () => {
    const index = pointIndex(points);
    expect([99, 100, 109, 110, 149, 150, 1000].map(index.atTime)).toEqual([
      0, 1, 1, 4, 4, 6, 6,
    ]);
    expect(pointIndex([]).atTime(100)).toBe(-1);
  });
  it('finds exact revisions and event boundaries even within multi-update events', () => {
    const index = pointIndex(points);
    expect(index.firstRevision(0)).toBe(0);
    expect(index.firstRevision(2)).toBe(3);
    expect(index.firstRevision(4)).toBe(-1);
    expect(index.atRevision(2)).toBe(5);
    expect(index.atRevision(2, 2)).toBe(3);
    expect(index.atRevision(2, 3)).toBe(4);
    expect(index.atRevision(2, 1)).toBe(-1);
    expect(index.atRevision(1, 5)).toBe(2);
    expect(index.atRevision(4)).toBe(-1);
    expect(index.atEvent(2)).toBe(3);
    expect(index.atEvent(6)).toBe(-1);
  });
  it('matches reverse linear search on long multi-update journals with many interval lookups', () => {
    const long = Array.from({ length: 60_001 }, (_, revision) => ({
      revision,
      event_seq: Math.ceil(revision / 3),
      atMs: Math.ceil(revision / 6) * 50,
    }));
    const lookup = pointIndex(long);
    const queries = Array.from(
      { length: 1000 },
      (_, i) => (i * 7919) % 500_001,
    );
    for (const time of queries) {
      let linear = long.length - 1;
      while (linear > 0 && long[linear].atMs > time) linear--;
      expect(lookup.atTime(time)).toBe(linear);
    }
    let comparisons = 0;
    for (const time of queries)
      lastAtOrBefore(long, time, (point) => {
        comparisons++;
        return point.atMs;
      });
    expect(comparisons).toBeLessThanOrEqual(
      queries.length * Math.ceil(Math.log2(long.length + 1)),
    );
  });
});
