<script lang="ts">
  import HistoryIcon from './HistoryIcon.svelte';
  import { onDestroy, tick, untrack } from 'svelte';
  import {
    nextDelayMs,
    PlaybackSequence,
    type PlaybackPoint,
  } from '../lib/history/playback';

  let {
    points,
    revision,
    resetKey,
    showSeek,
    select,
    cancelSelection,
    loadMore,
  }: {
    points: readonly PlaybackPoint[];
    revision?: number;
    resetKey: number;
    showSeek: boolean;
    select: (revision: number) => Promise<boolean>;
    cancelSelection: () => void;
    loadMore?: () => Promise<void>;
  } = $props();
  const sequence = $derived(new PlaybackSequence(points));
  const selectedPoint = $derived(
    sequence.points.find((point) => point.revision === revision),
  );
  const current = $derived(revision ? selectedPoint : sequence.points[0]);
  let preparing:
    | { revision: number; task: Promise<PlaybackPoint | undefined> }
    | undefined;
  let speed = $state(1);
  let skipPauses = $state(true);
  let playing = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;
  let loading = false;

  function pause() {
    run++;
    playing = false;
    loading = false;
    clearTimeout(timer);
    timer = undefined;
  }

  export function stop() {
    pausePlayback();
  }

  export async function retryOlderRevisions() {
    if (showSeek && revision && !selectedPoint) await prepare(revision);
    else await loadMore?.();
  }

  function pausePlayback() {
    if (loading) cancelSelection();
    pause();
  }

  $effect(() => {
    if (resetKey >= 0) pause();
  });
  onDestroy(pause);

  async function next(from: PlaybackPoint, key: number, started: number) {
    const following = () =>
      sequence.points.find(
        (point) =>
          point.atMs > from.atMs ||
          (point.atMs === from.atMs && point.revision > from.revision),
      );
    let target = following();
    if (!target && loadMore) {
      await loadMore();
      target = following();
    }
    if (key !== run) return;
    if (!target) {
      pause();
      return;
    }
    const { atMs, revision: targetRevision } = target;
    const gap = nextDelayMs(
      atMs - from.atMs,
      speed,
      skipPauses ? 3000 : Infinity,
    );
    // Fetching and rendering a frame consume part of its recorded interval.
    // Account for that work without skipping any intermediate revisions.
    const remaining = Math.max(0, gap - (performance.now() - started));
    timer = setTimeout(() => {
      timer = undefined;
      void render({ atMs, revision: targetRevision }, key);
    }, remaining);
  }

  async function render(point: PlaybackPoint, key: number) {
    const started = performance.now();
    loading = true;
    const shown = await select(point.revision);
    await tick();
    if (key !== run) return;
    loading = false;
    if (shown) await next(point, key, started);
    else pause();
  }

  async function findPoint(target: number): Promise<PlaybackPoint | undefined> {
    let point = sequence.points.find((entry) => entry.revision === target);
    while (!point && loadMore && revision === target) {
      const count = sequence.points.length;
      await loadMore();
      await tick();
      if (revision !== target) return;
      point = sequence.points.find((entry) => entry.revision === target);
      if (sequence.points.length === count) break;
    }
    return point;
  }

  function prepare(target: number): Promise<PlaybackPoint | undefined> {
    if (preparing?.revision === target) return preparing.task;
    const task = findPoint(target).finally(() => {
      if (preparing?.task === task) preparing = undefined;
    });
    preparing = { revision: target, task };
    return task;
  }

  $effect(() => {
    if (showSeek && revision && !selectedPoint)
      untrack(() => void prepare(revision!));
  });

  async function play() {
    if (!sequence.points.length) return;
    playing = true;
    const key = ++run;
    let start = current ?? (revision ? await prepare(revision) : undefined);
    if (key !== run) return;
    if (!start) {
      pause();
      return;
    }
    if (!loadMore && sequence.points.at(-1)?.revision === start.revision)
      start = sequence.points[0];
    void render(start, key);
  }

  function seek(event: Event & { currentTarget: HTMLInputElement }) {
    pause();
    void select(sequence.seek(event.currentTarget.valueAsNumber));
  }
</script>

{#if sequence.points.length}
  <div class="playback">
    <div class="play-row">
      <button type="button" onclick={playing ? pausePlayback : play}
        ><HistoryIcon kind={playing ? 'pause' : 'play'} />
        {playing ? 'Pause' : 'Play'}</button
      >
      <select aria-label="Playback speed" bind:value={speed}>
        {#each [0.5, 1, 2, 4, 8, 16] as rate (rate)}<option value={rate}
            >{rate}×</option
          >{/each}
      </select>
      <label
        ><input type="checkbox" bind:checked={skipPauses} /> Skip long pauses</label
      >
    </div>
    {#if showSeek && current}<input
        type="range"
        aria-label="Playback time"
        min={sequence.points[0].atMs}
        max={sequence.points.at(-1)?.atMs}
        value={current.atMs}
        aria-valuetext={`Revision ${current.revision}`}
        oninput={seek}
      />{/if}
  </div>
{/if}

<style>
  .playback {
    padding: 8px 0;
  }
  .play-row {
    display: flex;
    gap: 7px;
    align-items: center;
    font-size: 11px;
  }
  .play-row button {
    min-height: 28px;
    font-size: 11px;
  }
  .play-row select {
    padding: 4px;
  }
  .play-row label {
    display: inline-flex;
    gap: 3px;
    align-items: center;
  }
  input[type='range'] {
    width: 100%;
    margin-top: 9px;
    accent-color: var(--accent);
  }
</style>
