<script lang="ts">
  import { countdownText, localDeadline } from '../lib/exam-clock';

  let {
    remaining,
    deadline,
  }: {
    remaining: number | null;
    deadline: string | null;
  } = $props();
  const tooltipID = $props.id();
</script>

{#if deadline && remaining !== null}
  <div class="exam-clock">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard access to the deadline tooltip.) -->
    <span
      role="timer"
      tabindex="0"
      aria-label="Time remaining"
      aria-describedby={tooltipID}
    >
      {countdownText(remaining)}
    </span>
    <span id={tooltipID} role="tooltip" class="deadline-tooltip">
      Deadline <time datetime={deadline}>{localDeadline(deadline)}</time>
      {#if remaining === 0}<span>Checking room state…</span>{/if}
    </span>
  </div>
{/if}

<style>
  .exam-clock {
    position: relative;
    flex: none;
    font-size: 0.9rem;
  }
  [role='timer'] {
    display: inline-block;
    color: var(--text);
    font-variant-numeric: tabular-nums;
    font-weight: 650;
    border-radius: 4px;
    padding: 4px;
  }
  .deadline-tooltip {
    position: absolute;
    z-index: 20;
    top: 100%;
    left: 50%;
    transform: translateX(-50%);
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    font-size: 12px;
    padding: 6px 9px;
    white-space: nowrap;
    visibility: hidden;
  }
  .exam-clock:hover .deadline-tooltip,
  .exam-clock:focus-within .deadline-tooltip {
    visibility: visible;
  }
</style>
