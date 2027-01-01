import {
  compareDates,
  fractionalMillisecond,
  number,
  object,
  requireValue,
  type ObjectValue,
} from './local-validation';
import type { TimelineData } from './timeline';
import type { HistoryRun } from './model';

export type Fact = {
  at: number;
  stamp: string;
  revision: number;
  added: number;
  deleted: number;
  size: number;
};
export function timelineFor(
  facts: Fact[],
  policy: ObjectValue,
  initialSize: number,
  seq: number,
  startedAt: string | null | undefined,
  runs: readonly Pick<HistoryRun, 'started_at' | 'finished_at'>[],
  lastEventAt: number,
  exportedAt: string,
  closureStamp?: string,
): TimelineData {
  const analytics = object(policy.analytics ?? {});
  const positive = (key: string, fallback: number) => {
    const value =
      analytics[key] === undefined ? fallback : number(analytics[key]);
    requireValue(value > 0 && value <= 9_223_372_036);
    return value;
  };
  const thresholds = {
    edits_bucket_seconds: positive('edits_bucket_seconds', 60),
    timeline_minor_tick_seconds: positive('timeline_minor_tick_seconds', 300),
    timeline_major_tick_seconds: positive('timeline_major_tick_seconds', 600),
  };
  const step = thresholds.edits_bucket_seconds * 1000;
  const iso = (value: number) => new Date(value).toISOString();
  const edits = new Map<number, TimelineData['edits'][number]>();
  // The initial document supplies the baseline size. Activity determines the
  // grid origin, including candidate arrival and runs without any edits.
  let gridStamp = facts.find((fact) => fact.added + fact.deleted > 0)?.stamp;
  if (startedAt && (!gridStamp || compareDates(startedAt, gridStamp) < 0))
    gridStamp = startedAt;
  for (const run of runs)
    if (!gridStamp || compareDates(run.started_at, gridStamp) < 0)
      gridStamp = run.started_at;
  if (seq === 0) gridStamp = undefined;
  let gridEndStamp = gridStamp ?? exportedAt;
  for (const fact of facts)
    if (compareDates(fact.stamp, gridEndStamp) > 0) gridEndStamp = fact.stamp;
  for (const run of runs) {
    if (compareDates(run.started_at, gridEndStamp) > 0)
      gridEndStamp = run.started_at;
    if (run.finished_at && compareDates(run.finished_at, gridEndStamp) > 0)
      gridEndStamp = run.finished_at;
  }
  if (startedAt && compareDates(startedAt, gridEndStamp) > 0)
    gridEndStamp = startedAt;
  // Match the server's clipping when recorded edit clocks run ahead of closure.
  if (closureStamp && compareDates(closureStamp, gridEndStamp) < 0) {
    gridEndStamp = closureStamp;
    if (gridStamp && compareDates(gridStamp, closureStamp) > 0)
      gridStamp = closureStamp;
  }
  const gridFirst = gridStamp === undefined ? undefined : Date.parse(gridStamp);
  const gridFraction =
    gridStamp === undefined ? 0 : fractionalMillisecond(gridStamp);
  const gridLast = Date.parse(gridEndStamp);
  let displayEnd = Math.max(gridLast, lastEventAt);
  if (closureStamp) displayEnd = Math.max(displayEnd, Date.parse(closureStamp));
  else if (startedAt) displayEnd = Math.max(displayEnd, Date.parse(exportedAt));
  const size: TimelineData['size'] = [];
  let lastRevision = 0;
  if (gridStamp !== undefined) {
    // Match the server's contiguous revision window and preceding size, even
    // when the recorded timestamps of consecutive revisions regress.
    let firstRevision = 0,
      through = 0,
      preceding = 0;
    for (const fact of facts) {
      if (compareDates(fact.stamp, gridStamp) < 0) preceding = fact.revision;
      else if (compareDates(fact.stamp, gridEndStamp) <= 0) {
        if (firstRevision === 0) firstRevision = fact.revision;
        through = fact.revision;
      }
    }
    const after = firstRevision > 0 ? firstRevision - 1 : preceding;
    let initial = {
      at: iso(gridFirst!),
      revision: after,
      char_count: facts[after - 1]?.size ?? initialSize,
    };
    for (let r = after + 1; r <= through; r++) {
      const fact = facts[r - 1];
      if (compareDates(fact.stamp, gridStamp) < 0)
        initial = { at: iso(gridFirst!), revision: r, char_count: fact.size };
    }
    lastRevision = initial.revision;
    size.push(initial);
    for (let r = after + 1; r <= through; r++) {
      const fact = facts[r - 1];
      if (
        compareDates(fact.stamp, gridStamp) < 0 ||
        compareDates(fact.stamp, gridEndStamp) > 0
      )
        continue;
      lastRevision = r;
      const remainder = fractionalMillisecond(fact.stamp) - gridFraction;
      const offset = fact.at - gridFirst!;
      const wholeOffset = offset - Number(remainder < 0);
      if (wholeOffset < 0) continue;
      const atGridEnd =
        fact.at === gridLast &&
        fractionalMillisecond(fact.stamp) ===
          fractionalMillisecond(gridEndStamp);
      const index =
        Math.floor(wholeOffset / step) -
        (atGridEnd && offset > 0 && offset % step === 0 && remainder === 0
          ? 1
          : 0);
      const start = gridFirst! + index * step;
      const bucket = edits.get(index) ?? {
        started_at: iso(start),
        ended_at: iso(Math.min(gridLast, start + step)),
        added: 0,
        deleted: 0,
      };
      bucket.added += fact.added;
      bucket.deleted += fact.deleted;
      edits.set(index, bucket);
      if (fact.size !== size.at(-1)?.char_count)
        size.push({
          at: iso(fact.at),
          revision: fact.revision,
          char_count: fact.size,
        });
    }
  }
  const tail = size.at(-1);
  if (tail && (tail.at !== iso(gridLast) || tail.revision !== lastRevision))
    size.push({
      ...tail,
      at: iso(gridLast),
      revision: lastRevision,
    });
  return {
    through_event_seq: seq,
    algorithm_version:
      typeof analytics.version === 'string'
        ? analytics.version
        : 'heuristics.v1',
    time_basis: 'recorded_at',
    range_start_at: gridStamp !== undefined ? iso(gridFirst!) : null,
    range_end_at: gridStamp !== undefined ? iso(displayEnd) : null,
    thresholds,
    edits: [...edits.values()],
    size,
    buckets: [],
    markers: [],
  };
}
