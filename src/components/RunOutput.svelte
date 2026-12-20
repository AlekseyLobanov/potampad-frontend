<script lang="ts">
  import type { RunOutput } from '../lib/execution/model';

  let {
    preparing = false,
    running = '',
    diagnostic = '',
    result,
    author = '',
    runKey = '',
  }: {
    preparing?: boolean;
    running?: string;
    diagnostic?: string;
    result?: RunOutput;
    author?: string;
    runKey?: string;
  } = $props();

  let expanded = $state(true);
  $effect(() => {
    if (runKey || preparing || diagnostic) expanded = true;
  });
  const control =
    /\u001b(?:\[[0-?]*[ -\/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\)?|[@-_])|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
  const stdout = $derived((result?.stdout ?? '').replace(control, ''));
  const stderr = $derived((result?.stderr ?? '').replace(control, ''));
  const firstLine = $derived((stdout || stderr).split('\n', 1)[0]);
  const labels = {
    completed: 'Completed',
    error: 'Error',
    output_limit: 'Output limit',
    timed_out: 'Timed out',
    interrupted: 'Interrupted',
    stopped: 'Stopped',
  } as const;
  const status = $derived(
    preparing
      ? 'Preparing runtime'
      : running
        ? 'Running'
        : result
          ? labels[result.status]
          : diagnostic
            ? 'Run unavailable'
            : '',
  );
  const metadata = $derived(
    result
      ? `${result.duration_ms === null ? '—' : `${result.duration_ms} ms`} · ${new Date(result.recorded_at).toLocaleTimeString()}`
      : '',
  );
</script>

{#if status}
  <section class="run-output" aria-label="Output">
    <button
      type="button"
      class="run-summary"
      aria-expanded={expanded}
      onclick={() => (expanded = !expanded)}
    >
      <strong>Output</strong>
      <span class:error={result?.status === 'error' || diagnostic} role="status"
        >{status}</span
      >
      {#if running || author}<span>{running || author}</span>{/if}
      {#if !expanded && (diagnostic || firstLine)}<span class="first-line"
          >{diagnostic || firstLine}</span
        >{/if}
      {#if metadata}<span class="run-time">{metadata}</span>{/if}
      <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
    </button>
    {#if expanded}
      {#if diagnostic}<p class="error">{diagnostic}</p>{/if}
      {#if stdout}<pre aria-label="Standard output">{stdout}</pre>{/if}
      {#if stderr}<pre
          class="error"
          aria-label="Standard error">{stderr}</pre>{/if}
    {/if}
  </section>
{/if}

<style>
  .run-output {
    border-top: 1px solid var(--border);
    flex-shrink: 0;
    max-height: 34vh;
    overflow: auto;
  }
  .run-summary {
    color: inherit;
    width: 100%;
    background: transparent;
    border: 0;
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px 12px;
    padding: 8px 12px;
    text-align: left;
    cursor: pointer;
  }
  .first-line {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
  }
  .run-time {
    margin-inline-start: auto;
  }
  .run-output pre,
  .run-output p {
    margin: 0;
    padding: 2px 12px 8px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .error {
    color: var(--danger);
  }
</style>
