export interface TimelineEvent {
  key: string;
  at: number;
  end?: number;
  symbol: 'run' | 'note' | 'edit-note';
  label: string;
  displayLabel?: string;
  detail?: string;
  status?: string;
  error?: boolean;
  count?: number;
  select: () => void;
}

export interface MarkerGroup {
  key: string;
  items: TimelineEvent[];
  runs: number;
  notes: number;
  first: number;
  last: number;
  center: number;
  width: number;
}

export function markerGroups(
  events: readonly TimelineEvent[],
  first: number,
  last: number,
  width: number,
  span: boolean,
): MarkerGroup[] {
  if (!Number.isFinite(first + last + width) || width <= 0 || last < first)
    return [];
  const project = (at: number) =>
    width *
    (0.02 + 0.96 * (last > first ? (at - first) / (last - first) : 0.5));
  function geometry(group: MarkerGroup) {
    const single = group.items.length === 1 && group.runs + group.notes === 1;
    const countWidth = (count: number) =>
      count ? 19 + String(count).length * 7 : 0;
    const minimum = single
      ? 19
      : 12 + countWidth(group.runs) + countWidth(group.notes);
    group.width = Math.min(
      width,
      Math.max(
        minimum,
        span && !single ? project(group.last) - project(group.first) - 4 : 0,
      ),
    );
    const center = (project(group.first) + project(group.last)) / 2;
    group.center = Math.max(
      group.width / 2,
      Math.min(width - group.width / 2, center),
    );
  }
  const sorted = events
    .filter(
      (item) => Number.isFinite(item.at) && item.at >= first && item.at <= last,
    )
    .sort((a, b) => a.at - b.at);
  function merge(previous: MarkerGroup, current: MarkerGroup) {
    for (const event of current.items) previous.items.push(event);
    previous.runs += current.runs;
    previous.notes += current.notes;
    previous.last = Math.max(previous.last, current.last);
    geometry(previous);
  }
  const initial: MarkerGroup[] = [];
  for (const item of sorted) {
    const current: MarkerGroup = {
      key: item.key,
      items: [item],
      runs: item.symbol === 'run' ? (item.count ?? 1) : 0,
      notes: item.symbol === 'run' ? 0 : 1,
      first: item.at,
      last: Number.isFinite(item.end)
        ? Math.max(item.at, Math.min(last, item.end!))
        : item.at,
      center: 0,
      width: 0,
    };
    geometry(current);
    const previous = initial.at(-1);
    // Bound the initial cluster by its first event, so a series of small
    // adjacent gaps cannot erase the distribution of activity over time.
    if (
      previous &&
      project(current.first) - project(previous.first) < 44 - 1e-6
    )
      merge(previous, current);
    else initial.push(current);
  }
  let groups = initial;
  // Resolve neighboring collisions in disjoint pairs, then recheck the
  // resulting geometry. In span mode a merged frame grows with its interval;
  // letting it immediately absorb the next unmerged neighbor can consume an
  // entire distributed series even when several wider local frames fit.
  while (true) {
    const next: MarkerGroup[] = [];
    for (let i = 0; i < groups.length; i++) {
      const current = groups[i];
      const neighbor = groups[i + 1];
      if (
        neighbor &&
        neighbor.center - current.center + 1e-6 <
          Math.max(44, (current.width + neighbor.width) / 2 + 4)
      ) {
        merge(current, neighbor);
        i++;
      }
      next.push(current);
    }
    if (next.length === groups.length) return groups;
    groups = next;
  }
}

export function showMarkerFilters(runs: number, notes: number): boolean {
  return runs + notes > 30 && 5 * Math.min(runs, notes) >= runs + notes;
}

export function elapsedLabel(ms: number, long = ms >= 3600000): string {
  const seconds = Math.floor(Math.abs(ms) / 1000);
  const mm = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  const hh = String(Math.floor(seconds / 3600)).padStart(2, '0');
  return (
    (ms < 0 ? '−' : '') +
    (long || seconds >= 3600 ? hh + ':' : '') +
    mm +
    ':' +
    ss
  );
}
