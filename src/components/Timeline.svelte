<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import {
    formatInterviewElapsed,
    timelineContextTracks,
    type InterviewClock,
    type TimelineData,
    type TimelineMetric,
  } from '../lib/history/timeline';
  import {
    contextColor,
    contextLabel,
    type HistoryRun,
    type ReviewNote,
    type ContextInterval,
  } from '../lib/history/model';

  let {
    data,
    runs = [],
    notes = [],
    changes = [],
    intervals = [],
    selectRun,
    select,
    revision,
    showSeek,
    clock,
  }: {
    data: TimelineData;
    runs?: readonly HistoryRun[];
    notes?: readonly ReviewNote[];
    changes?: readonly ReviewNote[];
    intervals?: readonly ContextInterval[];
    selectRun: (run: HistoryRun) => void;
    select: (revision: number, atEvent?: number) => void;
    revision?: number;
    showSeek: boolean;
    clock?: InterviewClock;
  } = $props();

  let metric = $state<TimelineMetric>('edits');
  let legend = $state(false);
  let timer: ReturnType<typeof setTimeout>;
  const first = $derived(
    data.range_start_at ? Date.parse(data.range_start_at) : NaN,
  );
  const last = $derived(
    data.range_end_at ? Date.parse(data.range_end_at) : NaN,
  );
  const duration = $derived(
    Number.isFinite(first + last) ? Math.max(0, last - first) : 0,
  );
  const maximum = $derived(
    metric === 'edits'
      ? Math.max(
          1,
          ...data.edits.map((bucket) => bucket.added + bucket.deleted),
        )
      : Math.max(1, ...data.size.map((point) => point.char_count)),
  );
  const visibleRuns = $derived(
    runs.filter((run) => {
      const at = Date.parse(run.started_at);
      return at >= first && at <= last;
    }),
  );
  const visibleNotes = $derived(
    notes.filter((note) => {
      const at = Date.parse(note.anchor_at);
      return at >= first && at <= last;
    }),
  );
  const visibleChanges = $derived(
    changes.filter((note) => {
      const at = Date.parse(note.recorded_at);
      return at >= first && at <= last;
    }),
  );
  const laterChanges = $derived(
    changes.filter(
      (note) => !Number.isFinite(last) || Date.parse(note.recorded_at) > last,
    ),
  );
  const contextTracks = $derived(timelineContextTracks(intervals, first, last));
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const tooltipTime = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  let clockTick = $state(0);
  onMount(() => {
    const interval = setInterval(() => (clockTick = performance.now()), 250);
    return () => clearInterval(interval);
  });
  const durationLabel = $derived(formatInterviewElapsed(clock, clockTick));

  const x = (at: number) => 2 + 96 * (duration ? (at - first) / duration : 0.5);
  const y = (value: number) => 40 - (36 * value) / maximum;
  const ticks = $derived.by(() => {
    const minor = data.thresholds.timeline_minor_tick_seconds * 1000;
    const major = data.thresholds.timeline_major_tick_seconds * 1000;
    if (!minor || !major || !Number.isFinite(first)) return [];
    const unit = duration / minor <= 60 ? minor : major;
    const step = unit * Math.max(1, Math.ceil(duration / unit / 60));
    const result: { at: number; bold: boolean }[] = [];
    for (let offset = step; offset < duration; offset += step) {
      result.push({ at: first + offset, bold: offset % major === 0 });
    }
    return result;
  });
  const sizePath = $derived(
    data.size
      .map((point, index) => {
        const at = x(Date.parse(point.at));
        if (!index) return `M${at},${y(point.char_count)}`;
        return `H${at}V${y(point.char_count)}`;
      })
      .join(' '),
  );

  function hideLegend() {
    legend = false;
    clearTimeout(timer);
  }
  function toggleLegend() {
    if (legend) return hideLegend();
    legend = true;
    timer = setTimeout(hideLegend, 5000);
  }
  onDestroy(() => clearTimeout(timer));
</script>

<section class="timeline" aria-label="History timeline">
  <div class="timeline-head">
    <strong>Timeline</strong>
    <span class="spacer"></span>
    <div class="legend">
      <button
        type="button"
        class="ghost"
        aria-label="Timeline legend"
        aria-expanded={legend}
        onclick={toggleLegend}
        onblur={hideLegend}
        onkeydown={(event) => {
          if (event.key === 'Escape') hideLegend();
        }}>ⓘ</button
      >
      {#if legend}<span class="legend-popup" role="status"
          >Edits counts inserted and deleted characters. Size shows the total
          characters in each version.</span
        >{/if}
    </div>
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
    <strong
      class="duration"
      aria-label="Interview duration"
      title="Elapsed time since the first candidate joined"
      >{durationLabel}</strong
    >
  </div>
  {#if Number.isFinite(first)}
    <div class="graph">
      <svg
        viewBox="0 0 100 44"
        preserveAspectRatio="none"
        role="img"
        aria-label={metric === 'edits'
          ? 'Characters edited by time'
          : 'Document size by time'}
      >
        <path
          d="M2 40H98"
          stroke="var(--border)"
          vector-effect="non-scaling-stroke"
        />
        {#each ticks as tick (tick.at)}
          <path
            d={`M${x(tick.at)} 0V44`}
            stroke="var(--muted)"
            stroke-opacity={tick.bold ? 0.55 : 0.32}
            stroke-width={tick.bold ? 1.4 : 1}
            stroke-dasharray="2 3"
            vector-effect="non-scaling-stroke"
          />
        {/each}
        {#if metric === 'size'}
          <path
            d={sizePath}
            fill="none"
            stroke="var(--accent)"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
        {:else}
          {#each data.edits as bucket (bucket.started_at)}
            {@const value = bucket.added + bucket.deleted}
            {@const left = x(Date.parse(bucket.started_at))}
            {@const right = x(Date.parse(bucket.ended_at))}
            {#if value}
              <rect
                x={left}
                y={y(value)}
                width={Math.max(0.5, right - left - 0.3)}
                height={40 - y(value)}
                fill="var(--accent)"
              >
                <title
                  >{tooltipTime.format(new Date(bucket.started_at))} · {value} characters</title
                >
              </rect>
            {/if}
          {/each}
        {/if}
      </svg>
      {#each visibleNotes as note (note.id)}
        <button
          type="button"
          class="note-marker ghost"
          style:left={`${x(Date.parse(note.anchor_at))}%`}
          title={`${tooltipTime.format(new Date(note.anchor_at))} · ${note.text}`}
          aria-label={`Review note · ${note.text}`}
          onclick={() => select(note.revision, note.event_seq)}>◇</button
        >
      {/each}
      {#each visibleChanges as note (note.review_seq)}
        <button
          type="button"
          class="note-marker ghost"
          style:left={`${x(Date.parse(note.recorded_at))}%`}
          title={`${tooltipTime.format(new Date(note.recorded_at))} · ${note.editor_name} · ${note.before} → ${note.text}`}
          aria-label={`Note edited · ${note.editor_name}`}
          onclick={() => select(note.revision, note.event_seq)}>✎</button
        >
      {/each}
      {#each visibleRuns as run (run.run_id)}
        {@const label = `Run · ${run.author_display_name ?? 'Participant'} · ${run.result?.status ?? 'Running'} · ${tooltipTime.format(new Date(run.started_at))}`}
        <button
          type="button"
          class="run-marker ghost"
          style:left={`${x(Date.parse(run.started_at))}%`}
          title={label}
          aria-label={label}
          onclick={() => selectRun(run)}>▷</button
        >
      {/each}
    </div>
    {#each contextTracks as [key, track] (key)}
      {@const { interval: sample } = track[0]}
      {@const description = `${sample.display_name} · ${contextLabel(sample.kind)}`}
      <div
        class="context-track"
        role="group"
        aria-label={description}
        style:--context-color={contextColor(sample.participant_id)}
      >
        <span class="context-name">{description}</span>
        <div class="context-line">
          {#each track as { interval, start, end } (interval.id)}
            {@const startLabel = interval.started_at
              ? tooltipTime.format(new Date(interval.started_at))
              : 'Unknown start'}
            {@const endLabel = interval.ended_at
              ? tooltipTime.format(new Date(interval.ended_at))
              : interval.finished
                ? 'Unknown end'
                : 'Ongoing'}
            {@const tooltipID = `context-${interval.id}`}
            <button
              type="button"
              class="context"
              class:unknown={!interval.started_at || !interval.ended_at}
              class:near-end={x(start) > 50}
              style:left={`${x(start)}%`}
              style:width={`${Math.max(0.5, x(end) - x(start))}%`}
              aria-label={description}
              aria-describedby={tooltipID}
            >
              <span class="context-tooltip" role="tooltip" id={tooltipID}>
                <strong>{description}</strong>
                <span>{startLabel} – {endLabel}</span>
              </span>
            </button>
          {/each}
        </div>
      </div>
    {/each}
    <div class="axis">
      <time>{time.format(first)}</time>
      {#each ticks.filter((tick) => tick.bold).slice(0, 9) as tick (tick.at)}
        <time class="internal" style:left={`${x(tick.at)}%`}
          >{time.format(tick.at)}</time
        >
      {/each}
      {#if duration}<time>{time.format(last)}</time>{/if}
    </div>
    {#if showSeek && data.size.length}
      <input
        type="range"
        class="seek"
        aria-label="Timeline revision"
        min={data.size[0].revision}
        max={data.size.at(-1)?.revision}
        value={revision ?? data.size[0].revision}
        onchange={(event) => select(event.currentTarget.valueAsNumber)}
      />
    {/if}
  {:else}
    <p>No recorded edits.</p>
  {/if}
  {#if laterChanges.length}
    <details class="later-notes">
      <summary>Note edits after the recorded edits</summary>
      {#each laterChanges as note (note.review_seq)}
        <button
          class="ghost"
          type="button"
          onclick={() => select(note.revision, note.event_seq)}
        >
          {tooltipTime.format(new Date(note.recorded_at))} · {note.editor_name} ·
          {note.before} → {note.text}
        </button>
      {/each}
    </details>
  {/if}
</section>

<style>
  .later-notes {
    font-size: 11px;
  }
  .timeline {
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 5px 12px;
  }
  .timeline-head {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
  }
  .timeline-head button {
    font-size: 11px;
    min-height: 22px;
    padding: 2px 6px;
  }
  .timeline-head button[aria-pressed='true'] {
    background: var(--accent-soft);
  }
  .duration {
    font-family: var(--mono);
    margin-left: 5px;
  }
  .graph,
  .axis,
  .legend {
    position: relative;
  }
  .legend-popup {
    position: absolute;
    z-index: 4;
    right: 0;
    top: 100%;
    width: min(230px, 60vw);
    padding: 8px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  svg {
    display: block;
    width: 100%;
    height: 45px;
  }
  .context-track {
    margin-top: 2px;
  }
  .context-name {
    display: block;
    margin-inline: 2%;
    color: var(--muted);
    font-size: 10px;
  }
  .context-name::before {
    content: '';
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-inline-end: 4px;
    border-radius: 50%;
    background: var(--context-color);
  }
  .context-line {
    position: relative;
    height: 14px;
  }
  .context {
    position: absolute;
    top: 0;
    height: 14px;
    min-width: 10px;
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 2px;
    background: transparent;
  }
  .context::before {
    content: '';
    position: absolute;
    inset: 5px 0;
    border-radius: inherit;
    background: var(--context-color);
  }
  .context.unknown::before {
    background: repeating-linear-gradient(
      90deg,
      var(--context-color) 0 3px,
      transparent 3px 5px
    );
  }
  .context-tooltip {
    display: none;
    position: absolute;
    z-index: 5;
    bottom: 100%;
    left: 0;
    width: max-content;
    max-width: min(250px, 75vw);
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    font-size: 11px;
    text-align: left;
    white-space: normal;
    pointer-events: none;
  }
  .context.near-end .context-tooltip {
    left: auto;
    right: 0;
  }
  .context:hover .context-tooltip,
  .context:focus .context-tooltip {
    display: grid;
    gap: 2px;
  }
  .note-marker {
    position: absolute;
    top: 0;
    min-height: 0;
    padding: 0 3px;
    transform: translateX(-50%);
  }
  .run-marker {
    position: absolute;
    bottom: 1px;
    min-height: 0;
    padding: 0 3px;
    transform: translateX(-50%);
  }
  .axis {
    display: flex;
    justify-content: space-between;
    font: 10px var(--mono);
    color: var(--muted);
  }
  .internal {
    position: absolute;
    transform: translateX(-50%);
  }
  .seek {
    display: block;
    width: 100%;
    height: 12px;
    margin: 0;
  }
  p {
    color: var(--muted);
    font-size: 11px;
    margin: 3px 0;
  }
  @media (max-width: 550px) {
    .internal {
      display: none;
    }
  }
</style>
