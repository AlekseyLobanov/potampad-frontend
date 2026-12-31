export interface IndexedHistoryPoint {
  revision: number;
  event_seq: number;
  // Playback times are nondecreasing, including when recorded clocks regress.
  atMs: number;
}

/** Find the last element whose ordered key is at most the target. */
export function lastAtOrBefore<T>(
  values: readonly T[],
  target: number,
  key: (value: T) => number,
): number {
  let first = 0;
  let end = values.length;
  while (first < end) {
    const middle = first + Math.floor((end - first) / 2);
    if (key(values[middle]) <= target) first = middle + 1;
    else end = middle;
  }
  return first - 1;
}

/** Look up immutable journal points without copying the journal or losing ties. */
export function pointIndex(points: readonly IndexedHistoryPoint[]) {
  const revisionKey = (point: IndexedHistoryPoint) => point.revision;
  const eventKey = (point: IndexedHistoryPoint) => point.event_seq;
  const timeKey = (point: IndexedHistoryPoint) => point.atMs;
  return {
    atTime(time: number) {
      return points.length
        ? Math.max(0, lastAtOrBefore(points, time, timeKey))
        : -1;
    },
    // The last matching document revision at or before an optional event cut.
    // A logical update inside a multi-update event retains its own revision.
    atRevision(revision: number, atEvent?: number) {
      const lastRevision = lastAtOrBefore(points, revision, revisionKey);
      const index =
        atEvent === undefined
          ? lastRevision
          : Math.min(lastRevision, lastAtOrBefore(points, atEvent, eventKey));
      return points[index]?.revision === revision ? index : -1;
    },
    firstRevision(revision: number) {
      // Revisions are nonnegative integers, so the first greater than r-1
      // is the first point of revision r, even when many events share r.
      const index = lastAtOrBefore(points, revision - 1, revisionKey) + 1;
      return points[index]?.revision === revision ? index : -1;
    },
    atEvent(event: number) {
      const index = lastAtOrBefore(points, event, eventKey);
      return points[index]?.event_seq === event ? index : -1;
    },
  };
}
