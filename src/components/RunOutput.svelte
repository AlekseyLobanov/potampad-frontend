<script lang="ts">
  import {
    runStatusLabels,
    type OutputMode,
    type RunOutput,
  } from '../lib/execution/model';
  import { participantColor } from '../lib/editor/presence';

  let {
    preparing = false,
    running = false,
    diagnostic = '',
    recordedStatus,
    outputUnavailable = false,
    outputPending = false,
    result,
    author = '',
    participantID = '',
    mode,
    onMode,
  }: {
    preparing?: boolean;
    running?: boolean;
    diagnostic?: string;
    recordedStatus?: RunOutput['status'];
    outputUnavailable?: boolean;
    outputPending?: boolean;
    result?: RunOutput;
    author?: string;
    participantID?: string;
    mode?: OutputMode;
    onMode?: (value: OutputMode) => void;
  } = $props();

  let localMode = $state<OutputMode>('expanded');
  const currentMode = $derived(mode ?? localMode);
  const expanded = $derived(currentMode === 'expanded');
  function setMode(value: OutputMode) {
    if (onMode) onMode(value);
    else localMode = value;
  }
  const control =
    /\u001b(?:\[[0-?]*[ -\/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\)?|[@-_])|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
  const stdout = $derived((result?.stdout ?? '').replace(control, ''));
  const stderr = $derived((result?.stderr ?? '').replace(control, ''));
  const firstLine = $derived((stdout || stderr).split('\n', 1)[0]);
  const sharedRun = $derived(running || Boolean(result));
  const localNotice = $derived(
    preparing
      ? 'Preparing runtime for your run'
      : diagnostic
        ? `Your run: ${diagnostic}`
        : '',
  );
  const preview = $derived(sharedRun ? firstLine : diagnostic || firstLine);
  const status = $derived(
    running
      ? 'Running'
      : recordedStatus
        ? runStatusLabels[recordedStatus]
        : result
          ? runStatusLabels[result.status]
          : outputUnavailable || outputPending
            ? 'Finished'
            : preparing
              ? 'Preparing runtime'
              : diagnostic
                ? 'Run unavailable'
                : '',
  );
  const metadata = $derived(
    result
      ? `${result.duration_ms === null ? '—' : `${result.duration_ms} ms`} · ${new Date(result.recorded_at).toLocaleTimeString()}`
      : '',
  );
  const tone = $derived(
    running
      ? 'warn'
      : (recordedStatus ?? result?.status) === 'completed'
        ? 'live'
        : (recordedStatus ?? result?.status) === 'error' ||
            (!result && !preparing && diagnostic)
          ? 'danger'
          : 'warn',
  );
</script>

{#if status && currentMode === 'hidden'}
  <button
    type="button"
    class="restore ghost"
    onclick={() => setMode('expanded')}>Show output · {status}</button
  >
{:else if status}
  <section class="run-output" aria-label="Output">
    <div class="summary-row">
      <button
        type="button"
        class="run-summary"
        aria-expanded={expanded}
        onclick={() => setMode(expanded ? 'collapsed' : 'expanded')}
      >
        <strong>Output</strong>
        <span
          class="run-status"
          role="status"
          style:--run-color={`var(--${tone})`}
        >
          <span class="status-dot" aria-hidden="true"></span>
          {status}
        </span>
        {#if author}
          <span
            class="run-author"
            style:--peer-color={participantID
              ? participantColor(participantID)
              : undefined}>{author}</span
          >
        {/if}
        {#if !expanded && preview}<span class="first-line">{preview}</span>{/if}
        <span class="run-details">
          {#if metadata}<span class="run-time">{metadata}</span>{/if}
          <span class="run-chevron" class:expanded aria-hidden="true"></span>
        </span>
      </button>
      <button
        type="button"
        class="ghost hide-output"
        onclick={() => setMode('hidden')}>Hide output</button
      >
    </div>
    {#if sharedRun && localNotice}
      <p class="local-notice" class:error={diagnostic} role="status">
        {localNotice}
      </p>
    {/if}
    {#if outputPending}
      <p class="local-notice" role="status">Loading run output…</p>
    {:else if outputUnavailable}
      <p class="local-notice error" role="status">
        Run output is unavailable. Refresh History to retry.
      </p>
    {/if}
    {#if expanded}
      <div class="run-streams">
        {#if !sharedRun && diagnostic}<p class="error">{diagnostic}</p>{/if}
        {#if stdout}<pre aria-label="Standard output">{stdout}</pre>{/if}
        {#if stderr}<pre
            class="error"
            aria-label="Standard error">{stderr}</pre>{/if}
      </div>
    {/if}
  </section>
{/if}

<style>
  .run-output {
    border-top: 1px solid var(--border);
    flex-shrink: 0;
  }
  .summary-row {
    display: flex;
    align-items: center;
  }
  .hide-output {
    flex-shrink: 0;
    font-size: 11px;
  }
  .restore {
    align-self: flex-start;
  }
  .run-streams {
    max-height: 28vh;
    overflow: auto;
    overscroll-behavior: contain;
  }
  .run-summary {
    color: inherit;
    width: 100%;
    background: transparent;
    border: 0;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: 4px 12px;
    padding: 8px 12px;
    text-align: left;
    cursor: pointer;
  }
  .run-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--run-color);
  }
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
  }
  .run-author {
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    border: 1px solid var(--peer-color, var(--border));
    border-radius: 5px;
    padding: 2px 6px;
  }
  .first-line {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
  }
  .run-details {
    margin-inline-start: auto;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
  }
  .run-time {
    font-size: 12px;
  }
  .run-chevron {
    width: 7px;
    height: 7px;
    border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor;
    transform: rotate(-45deg);
  }
  .run-chevron.expanded {
    transform: rotate(45deg);
    margin-top: -3px;
  }
  @media (max-width: 480px) {
    .run-summary {
      column-gap: 6px;
      padding-inline: 10px;
    }
    .run-time {
      font-size: 11px;
    }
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
  .local-notice {
    font-size: 12px;
  }
</style>
