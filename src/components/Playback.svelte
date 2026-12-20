<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    nextDelayMs,
    PlaybackSequence,
    type PlaybackPoint,
  } from '../lib/history/playback';

  let {
    points,
    revision,
    resetKey,
    select,
    loadMore,
  }: {
    points: readonly PlaybackPoint[];
    revision?: number;
    resetKey: number;
    select: (revision: number) => void;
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

  function pause() {
    run++;
    playing = false;
    clearTimeout(timer);
    timer = undefined;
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
      select(targetRevision);
      void next({ atMs, revision: targetRevision }, key);
    }, gap);
  }

  function play() {
    if (!current) return;
    const start =
      !loadMore && sequence.points.at(-1)?.revision === current.revision
        ? sequence.points[0]
        : current;
    playing = true;
    if (revision !== start.revision) select(start.revision);
    void next(start, ++run);
  }

  function seek(event: Event & { currentTarget: HTMLInputElement }) {
    pause();
    select(sequence.seek(event.currentTarget.valueAsNumber));
  }
</script>

{#if current}
  <div class="playback">
    <div class="play-row">
      <button type="button" onclick={playing ? pause : play}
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
    <input
      type="range"
      aria-label="Playback time"
      min={sequence.points[0].atMs}
      max={sequence.points.at(-1)?.atMs}
      value={current.atMs}
      oninput={seek}
    />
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
