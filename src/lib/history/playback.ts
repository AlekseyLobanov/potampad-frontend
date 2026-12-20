export interface PlaybackPoint {
  revision: number;
  atMs: number;
}

export function nextDelayMs(gap: number, speed: number, cap: number): number {
  if (!Number.isFinite(speed) || speed <= 0)
    throw new RangeError('Playback speed must be positive');
  return Math.min(Math.max(0, gap), Math.max(0, cap)) / speed;
}

export class PlaybackSequence {
  readonly points: readonly PlaybackPoint[];

  constructor(points: readonly PlaybackPoint[]) {
    this.points = points
      .filter(({ atMs }) => Number.isFinite(atMs))
      .sort(
        (left, right) =>
          left.atMs - right.atMs || left.revision - right.revision,
      );
  }

  seek(timeMs: number): number {
    for (let index = this.points.length - 1; index >= 0; index--) {
      const { atMs, revision } = this.points[index];
      if (atMs <= timeMs) return revision;
    }
    return this.points[0]?.revision ?? 0;
  }
}
