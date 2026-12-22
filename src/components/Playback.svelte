<script lang="ts">
  import { onDestroy, tick } from 'svelte';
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
  const current = $derived(
    sequence.points.find(({ revision: value }) => value === revision) ??
      sequence.points[0],
  );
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

  function pausePlayback() {
    if (loading) cancelSelection();
    pause();
  }

  $effect(() => {
    if (resetKey >= 0) pause();
  });
  onDestroy(pause);

  async function next(from: PlaybackPoint, key: number) {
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
    timer = setTimeout(() => {
      timer = undefined;
      void render({ atMs, revision: targetRevision }, key);
    }, gap);
  }

  async function render(point: PlaybackPoint, key: number) {
    loading = true;
    const shown = await select(point.revision);
    await tick();
    if (key !== run) return;
    loading = false;
    if (shown) await next(point, key);
    else pause();
  }

  async function play() {
    if (!current) return;
    playing = true;
    const key = ++run;
    let start =
      revision === 0
        ? sequence.points[0]
        : sequence.points.find((point) => point.revision === revision);
    while (revision !== undefined && !start && loadMore) {
      const count = sequence.points.length;
      await loadMore();
      await tick();
      if (key !== run) return;
      start = sequence.points.find((point) => point.revision === revision);
      if (sequence.points.length === count) break;
    }
    if (revision !== undefined && !start) {
      pause();
      return;
    }
    start ??= current;
    if (!loadMore && sequence.points.at(-1)?.revision === start.revision)
      start = sequence.points[0];
    void render(start, key);
  }

  function seek(event: Event & { currentTarget: HTMLInputElement }) {
    pause();
    void select(sequence.seek(event.currentTarget.valueAsNumber));
  }
</script>

{#if current}
  <div class="playback">
    <div class="play-row">
      <button type="button" onclick={playing ? pausePlayback : play}
        >{playing ? 'Pause' : 'Play'}</button
      >
      <select aria-label="Playback speed" bind:value={speed}>
        {#each [0.5, 1, 2, 4] as rate (rate)}<option value={rate}
            >{rate}×</option
          >{/each}
      </select>
      <label
        ><input type="checkbox" bind:checked={skipPauses} /> Skip long pauses</label
      >
    </div>
    {#if showSeek}<input
        type="range"
        aria-label="Playback time"
        min={sequence.points[0].atMs}
        max={sequence.points.at(-1)?.atMs}
        value={current.atMs}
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
