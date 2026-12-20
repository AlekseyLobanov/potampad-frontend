import { describe, expect, it } from 'vitest';
import { nextDelayMs, PlaybackSequence } from './playback';
import { isPasteBucket, timelineSeries, type TimelineBucket } from './timeline';

describe('review playback', () => {
  it('uses the paste pattern for B11 paste groups without mislabeling mixed buckets', () => {
    const groups = [
      { type: 'Pasted content', first_revision: 2, last_revision: 4 },
    ];
    expect(isPasteBucket({ first_revision: 3, last_revision: 4 }, groups)).toBe(
      true,
    );
    expect(isPasteBucket({ first_revision: 1, last_revision: 4 }, groups)).toBe(
      false,
    );
  });
  it('handles an empty document and seeks by server time with revision tie-breaking', () => {
    expect(new PlaybackSequence([]).seek(500)).toBe(0);
    const sequence = new PlaybackSequence([
      { revision: 3, atMs: 2000 },
      { revision: 2, atMs: 1000 },
      { revision: 1, atMs: 1000 },
    ]);
    expect(sequence.points.map(({ revision }) => revision)).toEqual([1, 2, 3]);
    expect(sequence.seek(0)).toBe(1);
    expect(sequence.seek(1000)).toBe(2);
    expect(sequence.seek(5000)).toBe(3);
  });

  it('uses the playback speed after capping inactivity and handles simultaneous edits', () => {
    expect(nextDelayMs(20_000, 2, 3000)).toBe(1500);
    expect(nextDelayMs(250, 0.5, 3000)).toBe(500);
    expect(nextDelayMs(0, 1, 3000)).toBe(0);
  });

  it('uses elapsed time for spacing and the selected quantity for height', () => {
    const bucket = (
      ended_at: string,
      last_revision: number,
      added: number,
      char_count: number,
    ): TimelineBucket => ({
      first_revision: last_revision,
      last_revision,
      started_at: ended_at,
      ended_at,
      added,
      deleted: 0,
      char_count,
    });
    const buckets = [
      bucket('2026-12-19T10:00:00Z', 1, 2, 2),
      bucket('2026-12-19T10:00:01Z', 2, 3, 5),
      bucket('2026-12-19T10:00:10Z', 3, 7, 12),
    ];
    expect(
      timelineSeries(buckets, 'edits').map(({ x, value }) => ({ x, value })),
    ).toEqual([
      { x: 0, value: 2 },
      { x: 0.1, value: 3 },
      { x: 1, value: 7 },
    ]);
    expect(timelineSeries(buckets, 'size').map(({ value }) => value)).toEqual([
      2, 5, 12,
    ]);
  });
});
