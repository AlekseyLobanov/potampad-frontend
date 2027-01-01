import { pointIndex, type IndexedHistoryPoint } from './point-index';

export interface LocalPlaybackState {
  elapsed: number;
  index: number;
  playing: boolean;
}

const pauseCapMs = 3000;

/** Playback clock for the portable journal, independent of UI and rendering. */
export class LocalPlayback {
  readonly duration: number;
  readonly origin: number;
  private readonly lookup: ReturnType<typeof pointIndex>;
  private elapsed = 0;
  private index = 0;
  private playing = false;
  private lastClock = 0;

  constructor(
    private readonly points: readonly IndexedHistoryPoint[],
    private speed = 1,
    private skipPauses = false,
    range?: { first: number; last: number },
  ) {
    if (!points.length) throw new RangeError('Playback needs an initial point');
    this.origin = range?.first ?? points[0].atMs;
    this.duration =
      Math.max(range?.last ?? this.origin, points[points.length - 1].atMs) -
      this.origin;
    this.lookup = pointIndex(points);
  }

  get state(): LocalPlaybackState {
    return { elapsed: this.elapsed, index: this.index, playing: this.playing };
  }

  /** Seek to any millisecond, applying the last point at or before that time. */
  seek(elapsed: number): LocalPlaybackState {
    this.playing = false;
    this.elapsed = Math.max(0, Math.min(this.duration, elapsed));
    this.index = this.lookup.atTime(this.origin + this.elapsed);
    return this.state;
  }

  /** Navigate to a specific update, including one in a tied timestamp. */
  choose(index: number): LocalPlaybackState {
    this.playing = false;
    this.index = Math.max(0, Math.min(this.points.length - 1, index));
    this.elapsed = this.offset(this.index);
    return this.state;
  }

  play(now: number): LocalPlaybackState {
    if (this.playing || this.points.length < 2) return this.state;
    if (this.index === this.points.length - 1 && this.elapsed >= this.duration)
      this.choose(0);
    this.playing = true;
    this.lastClock = now;
    // All updates at the starting instant are due immediately, in journal order.
    return this.advance(now);
  }

  pause(now: number): LocalPlaybackState {
    this.advance(now);
    this.playing = false;
    return this.state;
  }

  options(speed: number, skipPauses: boolean, now: number): LocalPlaybackState {
    // Account for progress under the former speed and gap policy first.
    this.advance(now);
    this.speed = speed;
    this.skipPauses = skipPauses;
    return this.state;
  }

  /** Advance by measured monotonic time, including frames skipped in hidden tabs. */
  advance(now: number): LocalPlaybackState {
    if (!this.playing) return this.state;
    const clock = Math.max(this.lastClock, now);
    let budget = (clock - this.lastClock) * this.speed;
    this.lastClock = clock;
    while (this.index < this.points.length - 1) {
      const next = this.offset(this.index + 1);
      const gap = next - this.offset(this.index);
      // Compress long pauses to three recorded seconds at 1×. The cursor
      // progresses smoothly across the recorded gap, and a speed change or
      // pause/resume preserves exactly the position already reached.
      const rate = this.skipPauses ? Math.max(1, gap / pauseCapMs) : 1;
      const remaining = (next - this.elapsed) / rate;
      if (budget < remaining) {
        this.elapsed += budget * rate;
        return this.state;
      }
      budget -= remaining;
      this.elapsed = next;
      this.index++;
    }
    const tail = this.duration - this.offset(this.points.length - 1);
    const rate = this.skipPauses ? Math.max(1, tail / pauseCapMs) : 1;
    this.elapsed = Math.min(this.duration, this.elapsed + budget * rate);
    this.playing = this.elapsed < this.duration;
    return this.state;
  }

  private offset(index: number): number {
    return Math.max(0, this.points[index].atMs - this.origin);
  }
}
