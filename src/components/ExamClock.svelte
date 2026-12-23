<script lang="ts">
  import { localDeadline } from '../lib/exam-clock';

  let {
    remaining,
    deadline,
  }: {
    remaining: number | null;
    deadline: string | null;
  } = $props();
  const seconds = $derived(Math.ceil((remaining ?? 0) / 1000));
  const hours = $derived(Math.floor(seconds / 3600));
  const minutes = $derived(Math.floor((seconds % 3600) / 60));
  const display = $derived(
    `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`,
  );
</script>

{#if deadline && remaining !== null}
  <div class="exam-clock">
    <span role="timer" aria-label="Time remaining">{display}</span>
    <span
      >Deadline <time datetime={deadline}>{localDeadline(deadline)}</time></span
    >
    {#if remaining === 0}
      <span role="status">Checking room state…</span>
    {/if}
  </div>
{/if}

<style>
  .exam-clock {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.4rem 1rem;
    padding: 0.5rem 1rem;
    color: var(--muted);
    font-size: 0.8rem;
  }
  [role='timer'] {
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }
</style>
