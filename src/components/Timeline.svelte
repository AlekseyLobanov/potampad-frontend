<script lang="ts">
  import HistoryIcon from './HistoryIcon.svelte';
  import TimelineMarkers from './TimelineMarkers.svelte';
  import {
    elapsedLabel,
    type TimelineEvent,
  } from '../lib/history/marker-groups';
  import { onDestroy, onMount, tick } from 'svelte';
  import { runStatusLabels } from '../lib/execution/model';
  import {
    editActivityLimit,
    editActivityHeight,
    formatInterviewElapsed,
    compactContextBands,
    timelineContextTracks,
    timelineBounds,
    timelineNoteAt,
    timelineAxisTicks,
    timelineTooltipPosition,
    type InterviewClock,
    type TimelineData,
    type TimelineMetric,
  } from '../lib/history/timeline';
  import {
    contextColor,
    contextLabel,
    contextTimeRange,
    type HistoryRun,
    type ReviewNote,
    type ContextInterval,
  } from '../lib/history/model';

  let {
    data,
    createdAt,
    timeOrigin,
    runs = [],
    notes = [],
    changes = [],
    intervals = [],
    selectRun,
    selectContext,
    select,
    revision,
    showSeek,
    clock,
    addNote,
    live = false,
    compact = false,
    fill = false,
    selectedAt,
    showDuration = true,
  }: {
    data?: TimelineData;
    createdAt?: string;
    timeOrigin?: number;
    runs?: readonly HistoryRun[];
    notes?: readonly ReviewNote[];
    changes?: readonly ReviewNote[];
    intervals?: readonly ContextInterval[];
    selectRun: (run: HistoryRun) => void;
    selectContext?: (interval: ContextInterval) => void;
    select: (revision: number, atEvent?: number) => void;
    revision?: number;
    showSeek: boolean;
    clock?: InterviewClock;
    addNote?: () => void;
    live?: boolean;
    compact?: boolean;
    fill?: boolean;
    selectedAt?: number;
    showDuration?: boolean;
  } = $props();

  let metric = $state<TimelineMetric>('edits');
  let separate = $state(false);
  let span = $state(false);
  let relative = $state(false);
  let previewAt = $state<number>();
  const cursorAt = $derived(previewAt ?? selectedAt);
  const modes = [
    { value: 'edits', label: 'Edit activity' },
    { value: 'size', label: 'Code size' },
  ] as const;
  const chartHelpID = $props.id();
  let chart = $state<SVGSVGElement>();
  let activeBucketKey = $state<string>();
  const editBuckets = $derived(
    (data?.edits ?? []).filter((bucket) => bucket.added + bucket.deleted > 0),
  );
  const activeBucket = $derived(
    activeBucketKey === undefined
      ? editBuckets[0]
      : (editBuckets.find((bucket) => bucket.started_at === activeBucketKey) ??
          editBuckets.find(
            (bucket) =>
              Date.parse(bucket.started_at) >= Date.parse(activeBucketKey!),
          ) ??
          editBuckets.at(-1)),
  );
  let legend = $state(false);
  let tip = $state.raw<{
    anchor: Element;
    bucketStartedAt?: string;
    text: string;
    x: number;
    y: number;
    above: boolean;
  }>();
  let timer: ReturnType<typeof setTimeout>;
  let clockTick = $state(0);
  // Current room status must not extend an earlier, pinned review cut.
  const currentClock = $derived(
    data && clock && data.through_event_seq >= clock.status.through_event_seq
      ? clock.status
      : undefined,
  );
  const closedAt = $derived(currentClock?.closed_at ?? undefined);
  const bounds = $derived(
    timelineBounds(
      data?.range_start_at ?? null,
      data?.range_end_at ?? null,
      notes,
      intervals,
      live && currentClock
        ? Date.parse(currentClock.closed_at ?? currentClock.server_now)
        : undefined,
      closedAt,
      live ? (currentClock?.interview_started_at ?? undefined) : undefined,
      createdAt,
    ),
  );
  const first = $derived(bounds.first);
  const last = $derived(bounds.last);
  const duration = $derived(
    Number.isFinite(first + last) ? Math.max(0, last - first) : 0,
  );
  const maximum = $derived(
    metric === 'edits'
      ? editActivityLimit(data?.edits ?? [])
      : (data?.size.reduce(
          (max, point) => Math.max(max, point.char_count),
          1,
        ) ?? 1),
  );
  const peaks = $derived.by(() => {
    if (metric !== 'edits' || !graphWidth) return [];
    const rows: number[] = [];
    return (data?.edits ?? [])
      .filter((bucket) => bucket.added + bucket.deleted > maximum)
      .map((bucket) => {
        const total = bucket.added + bucket.deleted;
        const center =
          (x(Date.parse(bucket.started_at)) + x(Date.parse(bucket.ended_at))) /
          2;
        const half = Math.min(graphWidth / 2, (String(total).length + 2) * 4);
        const left = Math.max(
          half,
          Math.min(graphWidth - half, (center * graphWidth) / 100),
        );
        let row = rows.findIndex((last) => left - half >= last + 4);
        if (row === -1) row = rows.length;
        rows[row] = left + half;
        return { bucket, total, left, row };
      })
      .filter((peak) => peak.row < (compact ? 1 : 2));
  });
  const laterChanges = $derived(
    changes.filter(
      (note) => !Number.isFinite(last) || Date.parse(note.recorded_at) > last,
    ),
  );
  const contextTracks = $derived(timelineContextTracks(intervals, first, last));
  const compactTracks = $derived(
    compact && data
      ? (
          [
            ['hidden', 'Page hidden'],
            ['unfocused', 'Window unfocused'],
            ['disconnected', 'Connection loss'],
          ] as const
        )
          .map(([kind, label]) => ({
            kind,
            label,
            buckets: compactContextBands(data.edits, kind),
          }))
          .filter((track) => track.buckets.length)
      : [],
  );
  const time = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  const tooltipTime = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  // A local playback cursor can move through sub-minute intervals. Keep the
  // axis meaningful there while retaining the live review's existing labels.
  const axisTime = $derived(
    selectedAt !== undefined && duration < 60_000 ? tooltipTime : time,
  );
  let graphWidth = $state(0);
  let plotHeight = $state(0);
  let plotElement = $state<HTMLDivElement>();
  let contextOverlay = $state<HTMLDivElement>();
  const contextScrollable = $derived(
    (contextTracks.length + compactTracks.length) * 15 > plotHeight * 0.85,
  );
  $effect(() => {
    const plot = plotElement;
    const overlay = contextOverlay;
    if (!plot || !overlay || !contextScrollable) return;
    const scrollContext = (event: WheelEvent) => {
      // Forward vertical scrolling anywhere within the context viewport,
      // including its transparent parts, without capturing pointer hover.
      if (event.ctrlKey || !event.deltaY) return;
      const rect = overlay.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        return;
      const before = overlay.scrollTop;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 15
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? overlay.clientHeight
            : 1;
      overlay.scrollTop += event.deltaY * unit;
      if (overlay.scrollTop !== before) event.preventDefault();
    };
    plot.addEventListener('wheel', scrollContext, { passive: false });
    return () => plot.removeEventListener('wheel', scrollContext);
  });
  onMount(() => {
    if (compact) return;
    const interval = setInterval(() => (clockTick = performance.now()), 250);
    return () => clearInterval(interval);
  });
  const durationLabel = $derived(formatInterviewElapsed(clock, clockTick));

  const x = (at: number) => 2 + 96 * (duration ? (at - first) / duration : 0.5);
  // Compact analytics may only contain bucket bounds. Retain the first
  // available boundary if an authoritative journal origin is unavailable.
  let fallbackOrigin = $state<number>();
  $effect(() => {
    if (fallbackOrigin === undefined && Number.isFinite(first))
      fallbackOrigin = first;
  });
  const origin = $derived(
    Number.isFinite(timeOrigin)
      ? timeOrigin!
      : createdAt && Number.isFinite(Date.parse(createdAt))
        ? Date.parse(createdAt)
        : (fallbackOrigin ?? first),
  );
  function formatTime(at: number, axis = false) {
    if (!Number.isFinite(at)) return '';
    return relative
      ? elapsedLabel(at - origin, last - origin >= 3600000)
      : (axis ? axisTime : tooltipTime).format(at);
  }
  const events = $derived<TimelineEvent[]>(
    [
      ...runs.map((run) => {
        const status = run.status ?? run.result?.status;
        return {
          key: `run-${run.run_id}`,
          at: Date.parse(run.started_at),
          symbol: 'run' as const,
          label:
            'Run · ' +
            (run.author_display_name ?? 'Participant') +
            ' · ' +
            (status ? runStatusLabels[status] : 'Running'),
          detail: `r${run.revision} · ${run.language}${run.result?.duration_ms != null ? ' · ' + run.result.duration_ms + ' ms' : ''}`,
          displayLabel: 'Run · ' + (run.author_display_name ?? 'Participant'),
          status: status ? runStatusLabels[status] : 'Running',
          error: status === 'error',
          select: () => selectRun(run),
        };
      }),
      ...(compact
        ? (data?.edits ?? [])
            .filter((bucket) => bucket.runs)
            .map((bucket) => ({
              key: `run-bucket-${bucket.started_at}`,
              at: Date.parse(bucket.started_at),
              end: Date.parse(bucket.ended_at),
              count: bucket.runs,
              symbol: 'run' as const,
              label: `${bucket.runs} runs in bucket`,
              select: () => select(0),
            }))
        : []),
      ...notes.map((note) => ({
        key: `note-${note.id}`,
        at: timelineNoteAt(note, data?.range_start_at ?? null, createdAt),
        symbol: 'note' as const,
        label: `Review note · ${note.text}`,
        detail: `r${note.revision} · ${note.author_name}`,
        select: () => select(note.revision, note.event_seq),
      })),
      ...changes.map((note) => ({
        key: `change-${note.review_seq}`,
        at: Date.parse(note.recorded_at),
        symbol: 'edit-note' as const,
        label: `Note edited · ${note.editor_name} · ${note.before} → ${note.text}`,
        detail: `r${note.revision}`,
        select: () => select(note.revision, note.event_seq),
      })),
    ].filter((event) => event.at >= first && event.at <= last),
  );
  const y = (value: number) => 40 - (36 * value) / maximum;
  const ticks = $derived.by(() => {
    if (!data) return [];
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
  const axisTicks = $derived(
    timelineAxisTicks(
      ticks,
      first,
      last,
      graphWidth,
      Math.max(60, formatTime(first, true).length * 6 + 8),
    ),
  );
  const sizePath = $derived(
    data?.size
      .map((point, index) => {
        const at = x(Date.parse(point.at));
        const position = index
          ? `H${at}V${y(point.char_count)}`
          : `M${at},${y(point.char_count)}`;
        return index === data?.size.length - 1
          ? `${position}H${x(last)}`
          : position;
      })
      .join(' '),
  );

  function hideLegend() {
    legend = false;
    clearTimeout(timer);
  }
  function toggleLegend() {
    tip = undefined;
    if (legend) return hideLegend();
    legend = true;
    timer = setTimeout(hideLegend, 5000);
  }

  function editDescription(bucket: TimelineData['edits'][number]) {
    return `${tooltipTime.format(new Date(bucket.started_at))} · Total: ${bucket.added + bucket.deleted} · Added: ${bucket.added} · Removed: ${bucket.deleted}`;
  }

  function showTip(
    event: Event,
    text: string,
    bucketStartedAt: string | undefined = undefined,
  ) {
    if (legend) return;
    const anchor = event.currentTarget as Element;
    tip = {
      anchor,
      bucketStartedAt,
      text,
      ...timelineTooltipPosition(anchor.getBoundingClientRect()),
    };
  }

  $effect(() => {
    const current = tip;
    if (!current?.bucketStartedAt) return;
    const bucket =
      metric === 'edits'
        ? data?.edits.find(
            (item) => item.started_at === current.bucketStartedAt,
          )
        : undefined;
    if (
      !bucket ||
      !(bucket.added + bucket.deleted) ||
      !current.anchor.isConnected ||
      !Number.isFinite(first + last) ||
      !graphWidth
    ) {
      tip = undefined;
      return;
    }
    const text = editDescription(bucket);
    const position = timelineTooltipPosition(
      current.anchor.getBoundingClientRect(),
    );
    if (
      text !== current.text ||
      position.x !== current.x ||
      position.y !== current.y ||
      position.above !== current.above
    ) {
      tip = { ...current, text, ...position };
    }
  });

  function focusBucket(key: string) {
    const target = Array.from(
      chart?.querySelectorAll<SVGGElement>('[data-bucket]') ?? [],
    ).find((element) => element.dataset.bucket === key);
    target?.focus({ preventScroll: true });
  }

  // A keyed bucket keeps its DOM focus on data refresh. When the current
  // bucket disappears, restore it at the nearest surviving interval.
  $effect.pre(() => {
    const key = activeBucket?.started_at;
    const element = chart;
    if (metric !== 'edits' || !element) return;
    const focused = element.ownerDocument.activeElement;
    if (
      !focused ||
      !element.contains(focused) ||
      (focused === element ? !key : focused.getAttribute('data-bucket') === key)
    )
      return;
    void tick().then(() => {
      const current = element.ownerDocument.activeElement;
      if (
        !element.isConnected ||
        metric !== 'edits' ||
        (current !== focused && current !== element.ownerDocument.body)
      )
        return;
      if (activeBucket) focusBucket(activeBucket.started_at);
      else element.focus({ preventScroll: true });
    });
  });

  function bucketKey(event: KeyboardEvent, key: string) {
    const index = editBuckets.findIndex((bucket) => bucket.started_at === key);
    let next = index;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp':
        next = Math.max(0, index - 1);
        break;
      case 'ArrowRight':
      case 'ArrowDown':
        next = Math.min(editBuckets.length - 1, index + 1);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = editBuckets.length - 1;
        break;
      case 'Escape':
        hideTip(event);
        return;
      default:
        return;
    }
    event.preventDefault();
    const bucket = editBuckets[next];
    if (bucket) focusBucket(bucket.started_at);
  }

  function hideTip(event: Event) {
    if (tip?.anchor === event.currentTarget) tip = undefined;
  }

  function tipKey(event: KeyboardEvent) {
    if (event.key === 'Escape') hideTip(event);
  }
  onDestroy(() => clearTimeout(timer));
</script>

<svelte:window onresize={() => (tip = undefined)} />

<section
  class="timeline"
  class:fill
  class:compact
  aria-label="History timeline"
  data-last-revision={data?.size.at(-1)?.revision}
>
  <div class="timeline-head">
    <div class="metric-group" role="group" aria-label="Timeline metric">
      {#each modes as mode (mode.value)}
        <button
          type="button"
          class="metric"
          aria-label={mode.label}
          aria-pressed={metric === mode.value}
          onpointerenter={(event) => showTip(event, mode.label)}
          onpointerleave={hideTip}
          onfocus={(event) => showTip(event, mode.label)}
          onblur={hideTip}
          onkeydown={tipKey}
          onclick={(event) => {
            metric = mode.value;
            showTip(event, mode.label);
          }}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            {#if mode.value === 'edits'}
              <path d="M3 20h18M5 17v-6h3v6m3 0V4h3v13m3 0V8h3v9" />
            {:else}
              <path d="M3 19h6v-6h6V6h6" />
            {/if}
          </svg>
          <span>{mode.label}</span>
        </button>
      {/each}
    </div>
    <div class="legend">
      <button
        type="button"
        class="legend-button"
        aria-label="Timeline legend"
        aria-expanded={legend}
        onclick={toggleLegend}
        onblur={hideLegend}
        onkeydown={(event) => {
          if (event.key === 'Escape') hideLegend();
        }}
      >
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="8" />
          <path d="M10 9v5M10 6v.2" />
        </svg>
      </button>
      {#if legend}
        <div class="legend-popup" role="status">
          <strong>Timeline legend</strong>
          <dl>
            <dt>Edit activity</dt>
            <dd>
              <i class="added"></i> Added · <i class="removed"></i> Removed
            </dd>
            <dt>Code size</dt>
            <dd>Total characters in each revision</dd>
            <dt><HistoryIcon kind="run" /> Run</dt>
            <dd>Code execution</dd>
            <dt><HistoryIcon kind="note" /> Review note</dt>
            <dd>Note attached to a revision</dd>
            <dt>Named bar</dt>
            <dd>Participant context</dd>
            <dt>Dashed outline</dt>
            <dd>
              Room connection lost; overrides browser context for the same tab
            </dd>
          </dl>
        </div>
      {/if}
    </div>
    <div class="metric-key" aria-hidden="true">
      {#if metric === 'edits'}
        <span><i class="added"></i>Added</span>
        <span><i class="removed"></i>Removed</span>
      {:else}
        <span><i class="added"></i>Code size</span>
      {/if}
    </div>
    <span class="spacer"></span>
    {#if events.length}
      <button
        type="button"
        aria-label="Separate run and note tracks"
        title="Separate run and note tracks"
        aria-pressed={separate}
        onclick={() => (separate = !separate)}>≡</button
      >
      <button
        type="button"
        aria-label="Group interval frame"
        title="Group interval frame"
        aria-pressed={span}
        onclick={() => (span = !span)}>↔</button
      >
    {/if}
    {#if addNote}
      <button
        type="button"
        class="ghost add-note"
        aria-label="Add note"
        title="Add note"
        onclick={addNote}
        ><HistoryIcon kind="add-note" /><span>Add note</span></button
      >
    {/if}
    {#if showDuration}<strong
        class="duration"
        aria-label="Room duration"
        title="Elapsed time since the first participant joined"
        ><HistoryIcon kind="clock" /> {durationLabel}</strong
      >{/if}
  </div>
  {#if data && Number.isFinite(first)}
    <div
      class="graph"
      bind:clientWidth={graphWidth}
      style:--context-rows={contextTracks.length + compactTracks.length}
    >
      {#if peaks.length}
        <div
          class="peak-labels"
          style:height={`${(peaks.reduce((max, peak) => Math.max(max, peak.row), 0) + 1) * 15}px`}
        >
          {#each peaks as peak (peak.bucket.started_at)}
            <span style:left={`${peak.left}px`} style:top={`${peak.row * 15}px`}
              >↑{peak.total}</span
            >
          {/each}
        </div>
      {/if}
      <div class="plot" bind:this={plotElement} bind:clientHeight={plotHeight}>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (An empty edit chart retains the single keyboard stop while its data updates.) -->
        <svg
          bind:this={chart}
          tabindex={metric === 'edits' && !activeBucket ? 0 : undefined}
          aria-describedby={metric === 'edits' ? chartHelpID : undefined}
          viewBox="0 0 100 44"
          preserveAspectRatio="none"
          role="group"
          aria-label={metric === 'edits'
            ? 'Characters edited by time'
            : 'Document size by time'}
        >
          {#if metric === 'edits'}<desc id={chartHelpID}
              >Use arrow keys to explore edit intervals.</desc
            >{/if}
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
                {@const width = Math.max(0.5, right - left - 0.3)}
                {@const description = editDescription(bucket)}
                {@const height = editActivityHeight(bucket, maximum)}
                <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (Expose exact values of chart data on keyboard focus.) -->
                <g
                  role="group"
                  aria-label={description}
                  aria-describedby={chartHelpID}
                  data-bucket={bucket.started_at}
                  tabindex={activeBucket?.started_at === bucket.started_at
                    ? 0
                    : -1}
                  onfocus={(event) => {
                    activeBucketKey = bucket.started_at;
                    showTip(event, description, bucket.started_at);
                  }}
                  onblur={hideTip}
                  onkeydown={(event) => bucketKey(event, bucket.started_at)}
                  onpointerdown={(event) =>
                    showTip(event, description, bucket.started_at)}
                  onpointerenter={(event) =>
                    showTip(event, description, bucket.started_at)}
                  onpointerleave={(event) => {
                    if (document.activeElement !== event.currentTarget)
                      hideTip(event);
                  }}
                >
                  {#if bucket.added}
                    <rect
                      class="edit-added"
                      x={left}
                      y={y(height.added)}
                      {width}
                      height={40 - y(height.added)}
                    />
                  {/if}
                  {#if bucket.deleted}
                    <rect
                      class="edit-deleted"
                      x={left}
                      y={y(height.total)}
                      {width}
                      height={y(height.added) - y(height.total)}
                    />
                  {/if}
                  {#if value > maximum}
                    <path
                      d={`M${left} 3L${left + width / 2} 0L${left + width} 3`}
                      fill="none"
                      stroke="var(--text)"
                      stroke-width="1.5"
                      vector-effect="non-scaling-stroke"
                    />
                  {/if}
                </g>
              {/if}
            {/each}
          {/if}
          {#if cursorAt !== undefined && cursorAt >= first && cursorAt <= last}
            <path
              d={`M${x(cursorAt)} 0V44`}
              stroke="var(--text)"
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
              pointer-events="none"
            />
          {/if}
        </svg>
        <div
          class="context-overlay"
          bind:this={contextOverlay}
          class:scrollable={contextScrollable}
          role="group"
          aria-label="Participant context"
          onscroll={() => {
            // Scrolling context does not move the chart's tooltip anchor.
            if (tip && contextOverlay?.contains(tip.anchor))
              tip =
                document.activeElement === tip.anchor
                  ? {
                      ...tip,
                      ...timelineTooltipPosition(
                        tip.anchor.getBoundingClientRect(),
                      ),
                    }
                  : undefined;
          }}
        >
          {#each compactTracks as track (track.kind)}
            <div class="context-row">
              {#each track.buckets as bucket (bucket.started_at)}
                {@const description = `${track.label} · at least one client in each of ${bucket.buckets} marked time bucket${bucket.buckets === 1 ? '' : 's'}; exact interval boundaries unavailable`}
                <button
                  type="button"
                  class="context"
                  class:connection={track.kind === 'disconnected'}
                  aria-label={description}
                  style:--context-color={contextColor(track.kind)}
                  style:left={`${x(Date.parse(bucket.started_at))}%`}
                  style:width={`${Math.max(0.5, x(Date.parse(bucket.ended_at)) - x(Date.parse(bucket.started_at)))}%`}
                  title={description}
                  onclick={() => select(0)}>{track.label}</button
                >
              {/each}
            </div>
          {/each}
          {#each contextTracks as [key, track] (key)}
            <div class="context-row">
              {#each track as { interval, start, end } (`${interval.id}:${start}`)}
                {@const description = `${interval.display_name} · ${contextLabel(interval.kind)} · ${contextTimeRange(interval, tooltipTime)} · ${interval.source}`}
                <button
                  type="button"
                  class="context"
                  class:connection={interval.kind === 'room_connection_lost'}
                  class:uncertain={!interval.started_at ||
                    (interval.finished && !interval.ended_at)}
                  aria-label={description}
                  style:--context-color={contextColor(interval.participant_id)}
                  style:left={`${x(start)}%`}
                  style:width={`${Math.max(0.5, x(end) - x(start))}%`}
                  onpointerenter={(event) => showTip(event, description)}
                  onpointerleave={hideTip}
                  onfocus={(event) => showTip(event, description)}
                  onblur={hideTip}
                  onkeydown={tipKey}
                  onclick={(event) => {
                    showTip(event, description);
                    selectContext?.(interval);
                  }}>{interval.display_name}</button
                >
              {/each}
            </div>
          {/each}
        </div>
      </div>
    </div>
    {#if events.length}
      <TimelineMarkers
        {events}
        {first}
        {last}
        {separate}
        {span}
        format={(at) => formatTime(at)}
        preview={(at) => (previewAt = at)}
      />
    {/if}
    <div class="axis">
      {#each [first, ...axisTicks.map((tick) => tick.at), ...(duration ? [last] : [])] as at, index (at)}
        <button
          type="button"
          class="timeline-time"
          class:internal={index > 0 && at !== last}
          style:left={index > 0 && at !== last ? x(at) + '%' : undefined}
          aria-pressed={relative}
          title={relative
            ? 'Show absolute time'
            : 'Show time since first record'}
          aria-label={formatTime(at, true) +
            ' · ' +
            (relative ? 'Show absolute time' : 'Show time since first record')}
          onclick={() => (relative = !relative)}
          ><time>{formatTime(at, true)}</time></button
        >
      {/each}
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
  {:else if data}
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
  {#if tip}
    <span
      class="timeline-tooltip"
      class:above={tip.above}
      role="tooltip"
      style:--tip-x={`${tip.x}px`}
      style:--tip-y={`${tip.y}px`}>{tip.text}</span
    >
  {/if}
</section>

<style>
  .later-notes {
    font-size: 11px;
    max-height: 42px;
    overflow: auto;
  }
  .timeline {
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 5px 12px;
  }
  .timeline-head {
    position: relative;
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
  }
  .metric-key {
    display: flex;
    gap: 8px;
    color: var(--muted);
    white-space: nowrap;
  }
  .metric-key span {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  i.added,
  i.removed {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 1px;
    background: var(--accent);
  }
  i.removed {
    background: var(--danger);
  }
  @container (max-width: 580px) {
    .metric-key {
      display: none;
    }
  }
  .timeline-head button {
    font-size: 11px;
    min-height: 22px;
    padding: 2px 6px;
  }
  .timeline-head .add-note {
    white-space: nowrap;
    display: flex;
    gap: 4px;
    align-items: center;
    font-weight: 700;
    min-width: 28px;
  }
  .timeline {
    container-type: inline-size;
  }
  .metric-group {
    display: flex;
    gap: 2px;
    min-width: 0;
  }
  .metric {
    display: flex;
    gap: 4px;
    align-items: center;
    white-space: nowrap;
  }
  .metric svg {
    width: 18px;
    height: 18px;
    flex: none;
  }
  .timeline-head button[aria-pressed='true'] {
    color: var(--accent);
    border-color: var(--accent);
  }
  @container (max-width: 410px) {
    .metric span,
    .add-note span {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
  .peak-labels {
    position: relative;
    font: 650 10px/15px var(--mono);
    color: var(--text);
    pointer-events: none;
  }
  .peak-labels span {
    position: absolute;
    transform: translateX(-50%);
    white-space: nowrap;
  }
  g:focus-visible {
    outline: none;
    stroke: var(--text);
    stroke-width: 0.4;
  }
  .duration {
    white-space: nowrap;
    display: flex;
    align-items: center;
    font-family: var(--mono);
    margin-left: 5px;
  }
  .plot,
  .axis {
    position: relative;
  }
  .legend-popup {
    position: absolute;
    z-index: 4;
    left: 0;
    top: calc(100% + 5px);
    width: min(340px, 100%);
    padding: 10px 12px;
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
  }
  .legend-button {
    width: 28px;
  }
  .legend-button svg {
    width: 16px;
    height: 16px;
  }
  .legend-popup dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 5px 10px;
    margin: 8px 0 0;
  }
  .legend-popup dt {
    font-weight: 600;
  }
  .legend-popup dd {
    color: var(--muted);
    margin: 0;
  }
  .edit-added {
    fill: var(--accent);
  }
  .edit-deleted {
    fill: var(--danger);
  }
  .timeline-tooltip {
    --tip-max: min(270px, calc(100vw - 16px));
    z-index: 20;
    position: fixed;
    left: clamp(
      8px,
      calc(var(--tip-x) - 72px),
      calc(100vw - var(--tip-max) - 8px)
    );
    top: var(--tip-y);
    width: max-content;
    max-width: var(--tip-max);
    padding: 5px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow);
    font-size: 12px;
    overflow-wrap: anywhere;
    pointer-events: none;
  }
  .timeline-tooltip.above {
    transform: translateY(-100%);
  }
  .graph {
    display: flex;
    flex-direction: column;
  }
  .fill .graph {
    flex: 1 1 0;
    min-height: min-content;
  }
  .peak-labels {
    flex: none;
  }
  .plot {
    flex: none;
    min-height: 30px;
    height: clamp(66px, calc(18px + 15px * var(--context-rows)), 108px);
  }
  .fill .plot {
    flex: 1 1 30px;
    height: 30px;
  }
  .compact .plot {
    height: max(30px, calc(18px + 15px * var(--context-rows)));
  }
  .plot > svg {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
  }
  .fill > :not(.graph) {
    flex: none;
  }
  .context-overlay {
    position: absolute;
    inset: auto 0 10% 0;
    max-height: 85%;
    overflow-y: auto;
    scrollbar-width: thin;
    pointer-events: none;
  }
  .context-row {
    position: relative;
    height: 15px;
  }
  .context {
    position: absolute;
    display: block;
    height: 13px;
    min-width: 7px;
    min-height: 0;
    padding-block: 0;
    padding-inline: 2px;
    border: 1px solid var(--context-color);
    border-radius: 3px;
    background: color-mix(in srgb, var(--context-color) 22%, var(--surface));
    color: var(--text);
    font-size: 9px;
    font-weight: 650;
    line-height: 11px;
    text-align: left;
    pointer-events: auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .context.connection {
    border-style: dashed;
  }
  .context.uncertain {
    border-inline-style: dotted;
  }
  .axis {
    display: flex;
    justify-content: space-between;
    font: 10px var(--mono);
    color: var(--muted);
  }
  .timeline-time {
    font: inherit;
    color: inherit;
    border: 0;
    min-height: 0;
    padding: 1px 2px;
    background: transparent;
  }
  .timeline-time:hover {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, var(--surface));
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
</style>
