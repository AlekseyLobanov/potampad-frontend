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

// Snapshots do not contain the author's selection. Use the end of the changed
// span as an approximation and keep the unchanged prefix and suffix intact.
export function historicalChange(previous: string, next: string) {
  if (previous === next) return undefined;
  let from = 0;
  const shared = Math.min(previous.length, next.length);
  while (from < shared && previous.charCodeAt(from) === next.charCodeAt(from))
    from++;
  // Avoid splitting a Unicode surrogate pair at either edge of a change.
  const splitsPair = (text: string, index: number) => {
    const high = text.charCodeAt(index - 1);
    const low = text.charCodeAt(index);
    return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
  };
  if (splitsPair(previous, from) || splitsPair(next, from)) from--;
  let to = previous.length;
  let end = next.length;
  while (
    to > from &&
    end > from &&
    previous.charCodeAt(to - 1) === next.charCodeAt(end - 1)
  ) {
    to--;
    end--;
  }
  if (splitsPair(previous, to) || splitsPair(next, end)) {
    to++;
    end++;
  }
  return { from, to, insert: next.slice(from, end) };
}
