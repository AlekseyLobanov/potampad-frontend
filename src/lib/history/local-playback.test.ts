import { describe, expect, it } from 'vitest';
import { LocalPlayback } from './local-playback';
import type { IndexedHistoryPoint } from './point-index';

const origin = 1_767_312_000_000;
function point(
  at: number,
  event_seq: number,
  revision: number,
): IndexedHistoryPoint {
  return { atMs: origin + at, event_seq, revision };
}
const journal = [
  point(0, 0, 0),
  point(0, 1, 0),
  point(10_000, 2, 1),
  point(30_000, 3, 1),
];

function state(elapsed: number, index: number, playing: boolean) {
  return { elapsed, index, playing };
}

describe('portable history playback clock', () => {
  it('seeks within a gap and advances to the next event at the recorded time', () => {
    const playback = new LocalPlayback(journal);
    expect(playback.seek(19_000)).toEqual(state(19_000, 2, false));
    expect(playback.play(100)).toEqual(state(19_000, 2, true));
    expect(playback.advance(1_100)).toEqual(state(20_000, 2, true));
    expect(playback.advance(11_099)).toEqual(state(29_999, 2, true));
    expect(playback.advance(11_100)).toEqual(state(30_000, 3, false));
  });

  it('preserves fractional progress on pause, resume and speed change', () => {
    const playback = new LocalPlayback(journal);
    playback.seek(19_000);
    playback.play(100);
    // Changing speed between animation frames accounts for time under the old speed.
    expect(playback.options(2, false, 1_100)).toEqual(state(20_000, 2, true));
    expect(playback.pause(1_350.25)).toEqual(state(20_500.5, 2, false));
    expect(playback.advance(90_000)).toEqual(state(20_500.5, 2, false));
    expect(playback.play(100_000)).toEqual(state(20_500.5, 2, true));
    expect(playback.options(5, false, 100_249.75)).toEqual(
      state(21_000, 2, true),
    );
    expect(playback.advance(100_449.75)).toEqual(state(22_000, 2, true));
  });

  it('uses elapsed monotonic time through paused rendering and long intervals', () => {
    const far = 7_000_000_000;
    const playback = new LocalPlayback([
      point(0, 0, 0),
      point(0, 1, 0),
      point(far, 2, 0),
    ]);
    expect(playback.play(100)).toEqual(state(0, 1, true));
    // A renderer may stop producing frames while its tab is hidden.
    expect(playback.advance(3_000_000_100)).toEqual(
      state(3_000_000_000, 1, true),
    );
    expect(playback.advance(3_000_000_000)).toEqual(
      state(3_000_000_000, 1, true),
    );
    expect(playback.advance(far + 100)).toEqual(state(far, 2, false));
    expect(playback.play(far + 200)).toEqual(state(0, 1, true));
  });

  it('does not accumulate scheduling error across animation frames', () => {
    const points = [
      point(0, 0, 0),
      point(0, 1, 0),
      point(10_000, 2, 1),
      point(30_000, 3, 1),
      point(200_000, 4, 1),
    ];
    const stepped = new LocalPlayback(points, 1, true);
    const uninterrupted = new LocalPlayback(points, 1, true);
    stepped.play(100);
    uninterrupted.play(100);
    for (let frame = 1; frame <= 300; frame++)
      stepped.advance(100 + (frame * 1000) / 60);
    const expected = uninterrupted.advance(5100);
    expect(stepped.state.index).toBe(expected.index);
    expect(stepped.state.elapsed).toBeCloseTo(expected.elapsed, 6);
    expect(stepped.state.playing).toBe(expected.playing);
  });

  it('compresses long pauses without losing progress when options change', () => {
    const playback = new LocalPlayback(journal, 1, true);
    // The full 20-second gap takes three seconds with skipping enabled.
    playback.choose(2);
    playback.play(0);
    expect(playback.advance(1500)).toEqual(state(20_000, 2, true));
    expect(playback.options(2, true, 1500)).toEqual(state(20_000, 2, true));
    expect(playback.advance(2250)).toEqual(state(30_000, 3, false));
    playback.seek(20_000);
    playback.play(3000);
    expect(playback.options(1, false, 3375)).toEqual(state(25_000, 2, true));
    expect(playback.advance(8375)).toEqual(state(30_000, 3, false));
  });

  it('keeps exact logical revisions with equal timestamps and advances due points together', () => {
    // The reader has normalized a nonmonotone recorded clock to playback ties.
    const points = [
      point(0, 0, 0),
      point(0, 1, 0),
      point(10, 2, 1),
      point(10, 2, 2),
      point(10, 3, 2),
      point(30, 4, 2),
    ];
    const playback = new LocalPlayback(points);
    expect(playback.seek(10)).toEqual(state(10, 4, false));
    expect(playback.choose(2)).toEqual(state(10, 2, false));
    expect(playback.play(500)).toEqual(state(10, 4, true));
    expect(playback.advance(520)).toEqual(state(30, 5, false));
  });

  it('stops on zero-duration histories while preserving manual navigation', () => {
    const empty = new LocalPlayback([point(0, 0, 0)]);
    expect(empty.play(1)).toEqual(state(0, 0, false));
    const atOnce = new LocalPlayback([
      point(0, 0, 0),
      point(0, 1, 0),
      point(0, 2, 1),
      point(0, 2, 2),
    ]);
    expect(atOnce.play(1)).toEqual(state(0, 3, false));
    expect(atOnce.choose(2)).toEqual(state(0, 2, false));
    expect(atOnce.seek(99999)).toEqual(state(0, 3, false));
    expect(atOnce.play(2)).toEqual(state(0, 3, false));
  });

  it('pauses on a manual seek during playback and clamps the boundaries', () => {
    const playback = new LocalPlayback(journal);
    playback.play(10);
    expect(playback.advance(210)).toEqual(state(200, 1, true));
    expect(playback.seek(23_000)).toEqual(state(23_000, 2, false));
    expect(playback.advance(10_000)).toEqual(state(23_000, 2, false));
    expect(playback.seek(-1)).toEqual(state(0, 1, false));
    expect(playback.seek(90_000)).toEqual(state(30_000, 3, false));
    expect(playback.play(10_100)).toEqual(state(0, 1, true));
  });
});

it('skips room provisioning while keeping the candidate wait and export tail', () => {
  const points = [point(0, 0, 0), point(0, 1, 0), point(15_000, 2, 1)];
  const playback = new LocalPlayback(points, 1, false, {
    first: origin + 5_000,
    last: origin + 25_000,
  });
  expect(playback.duration).toBe(20_000);
  expect(playback.choose(0)).toEqual(state(0, 0, false));
  expect(playback.play(100)).toEqual(state(0, 1, true));
  expect(playback.advance(10_100)).toEqual(state(10_000, 2, true));
  expect(playback.advance(15_100)).toEqual(state(15_000, 2, true));
  expect(playback.advance(20_100)).toEqual(state(20_000, 2, false));
  expect(playback.seek(5_000)).toEqual(state(5_000, 1, false));
});
