<script lang="ts">
  import {
    isPasteBucket,
    markerLabel,
    timelineSeries,
    type TimelineData,
    type TimelineMetric,
  } from '../lib/history/timeline';
  import type { HistoryGroup, HistoryRun } from '../lib/history/model';

  let {
    data,
    groups,
    runs = [],
    selectRun,
    select,
  }: {
    data: TimelineData;
    groups: readonly HistoryGroup[];
    runs?: readonly HistoryRun[];
    selectRun?: (run: HistoryRun) => void;
    select: (revision: number) => void;
  } = $props();
  let metric = $state<TimelineMetric>('edits');
  const buckets = $derived(timelineSeries(data.buckets, metric));
  const runTimes = $derived(
    runs.map((run) => ({ run, at: Date.parse(run.started_at) })),
  );
  const bounds = $derived.by(() => {
    const times = [
      ...buckets.map(({ atMs }) => atMs),
      ...runTimes.map(({ at }) => at),
    ].filter(Number.isFinite);
    return times.length
      ? { first: Math.min(...times), last: Math.max(...times) }
      : undefined;
  });
  const locate = (value: number) =>
    bounds
      ? (value - bounds.first) / Math.max(1, bounds.last - bounds.first)
      : 0;
  const series = $derived(
    buckets.map((bucket) => ({ ...bucket, x: locate(bucket.atMs) })),
  );
  const maximum = $derived(Math.max(1, ...series.map(({ value }) => value)));
  const signals = $derived(
    data.markers.filter(
      ({ type }) => type !== 'large_paste' && type !== 'paste',
    ),
  );
  const time = new Intl.DateTimeFormat('en', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'UTC',
  });
  const fillID = $props.id();
  const x = (fraction: number) => 7 + fraction * 286;
  const y = (value: number) => 82 - (value / maximum) * 72;
</script>

{#if bounds}
  <section class="timeline" aria-label="History timeline">
    <div class="timeline-head">
      <span>Server time · UTC</span><span class="spacer"></span>
      <button
        type="button"
        aria-pressed={metric === 'edits'}
        onclick={() => (metric = 'edits')}>Edits</button
      >
      <button
        type="button"
        aria-pressed={metric === 'size'}
        onclick={() => (metric = 'size')}>Size</button
      >
    </div>
    <div class="graph">
      <svg
        viewBox="0 0 300 88"
        role="img"
        aria-label={metric === 'edits'
          ? 'Characters edited by time'
          : 'Document size by time'}
      >
        <defs
          ><pattern
            id={fillID}
            width="4"
            height="4"
            patternUnits="userSpaceOnUse"
            ><path
              d="M0 4 4 0M-1 1 1-1m2 6 2-2"
              stroke="var(--muted)"
            /></pattern
          ></defs
        >
        <path d="M7 82h286" stroke="var(--border)" />
        {#if metric === 'size'}
          <polyline
            fill="none"
            stroke="var(--accent)"
            stroke-width="2"
            points={series
              .map((point) => `${x(point.x)},${y(point.value)}`)
              .join(' ')}
          />
        {/if}
        {#each series as point (point.last_revision)}
          {#if metric === 'edits'}
            <rect
              x={x(point.x) - 2}
              y={y(point.value)}
              width="4"
              height={Math.max(1, 82 - y(point.value))}
              fill={isPasteBucket(point, groups)
                ? `url(#${fillID})`
                : 'var(--accent)'}
            />
          {:else}
            <circle
              cx={x(point.x)}
              cy={y(point.value)}
              r="2"
              fill="var(--accent)"
            />
          {/if}
          {#if signals.some((marker) => marker.last_revision >= point.first_revision && marker.first_revision <= point.last_revision)}
            <path d={`M${x(point.x)} 6l4 4-4 4-4-4z`} fill="var(--warn)" />
          {/if}
        {/each}
        {#each runTimes as point (point.run.run_id)}
          <path
            d={`M${x(locate(point.at)) - 3} 75l6 0-3 5z`}
            fill="var(--accent)"
          />
        {/each}
      </svg>
      {#each series as point (point.last_revision)}
        <button
          type="button"
          class="graph-point"
          style:left={`${x(point.x) / 3}%`}
          onclick={() => select(point.last_revision)}
          aria-label={`Review revision ${point.last_revision}`}
        ></button>
      {/each}
    </div>
    <div class="axis">
      <span>{time.format(bounds.first)}</span><span
        >{time.format(series.at(-1)?.atMs)}</span
      >
    </div>
    {#if signals.length}
      <ul class="signals" aria-label="Review signals">
        {#each signals as marker, index (index)}
          <li>
            <button
              type="button"
              class="ghost"
              onclick={() => select(marker.last_revision)}
              >{markerLabel(marker.type)}</button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

{#if runs.length}
  <div class="run-markers" aria-label="Run timeline markers" role="group">
    {#each runs as run (run.run_id)}
      <button
        type="button"
        class="ghost"
        aria-label={`Review ${run.language} run at ${time.format(new Date(run.started_at))}, revision ${run.revision}`}
        onclick={() => selectRun?.(run)}
        >▷ <time datetime={run.started_at}
          >{time.format(new Date(run.started_at))}</time
        ></button
      >
    {/each}
  </div>
{/if}

<style>
  .run-markers {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
  }
  .run-markers button {
    font-size: 11px;
  }
  .timeline {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 7px;
    margin-bottom: 8px;
  }
  .timeline-head {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    color: var(--muted);
  }
  .timeline-head button {
    font-size: 10px;
    padding: 3px 7px;
    min-height: 21px;
  }
  .timeline-head button[aria-pressed='true'] {
    background: var(--accent-soft);
  }
  .graph {
    position: relative;
    margin-top: 4px;
  }
  svg {
    display: block;
    width: 100%;
  }
  .graph-point {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 10px;
    background: transparent;
    padding: 0;
    border: 0;
    border-radius: 0;
    transform: translateX(-50%);
  }
  .graph-point:hover {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .axis {
    display: flex;
    justify-content: space-between;
    font: 10px var(--mono);
    color: var(--muted);
  }
  .signals {
    margin: 3px 0 0;
    padding: 0;
    list-style: none;
  }
  .signals button {
    color: var(--warn);
    font-size: 11px;
    text-align: left;
    min-height: 0;
  }
</style>
