<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { ApiError } from '../lib/api';
  import {
    groupActionInput,
    boundaryChange,
    managementError,
    OperationPages,
    type GroupAction,
  } from '../lib/group-management';
  import {
    readReviewOperation,
    submitReviewOperation,
    reviewActionReason,
    reviewToggleState,
    type GroupReviewRow,
    type ReviewActionState,
  } from '../lib/group-review';
  import Dialog from './Dialog.svelte';
  import WindowBoundary from './WindowBoundary.svelte';
  import type { WindowBoundaryMode } from '../lib/groups';

  let {
    rows,
    roomID,
    admin,
    canClose,
    disabled,
    actionState = $bindable(),
    actionSignal,
    startAction,
    readOperation,
    onChanged,
    onExpired,
  }: {
    rows: GroupReviewRow[];
    roomID?: string;
    admin: boolean;
    canClose: boolean;
    disabled: boolean;
    actionState: ReviewActionState;
    actionSignal: AbortSignal;
    startAction: (
      input: GroupAction,
      key: string,
      signal: AbortSignal,
    ) => Promise<{ operation_id: string }>;
    readOperation: NonNullable<ConstructorParameters<typeof OperationPages>[0]>;
    onChanged: () => void;
    onExpired: () => void;
  } = $props();

  const retained = untrack(() => actionState);
  const scopeRoom = untrack(() => roomID);
  const begin = untrack(() => startAction);
  const sessionSignal = untrack(() => actionSignal);
  const lifetime = new AbortController();
  const monitor = new OperationPages(untrack(() => readOperation));
  let timer: ReturnType<typeof setTimeout>;
  let successTimer: ReturnType<typeof setTimeout>;
  let observedOperation: string | undefined;
  let polling = $state(false);
  let successVisible = $state(false);
  let dialog = $state<
    'extend' | 'window' | 'deadline' | 'close' | 'issues' | ''
  >('');
  let minutes = $state<number | undefined>(5);
  let extendWindow = $state(true);
  let beginMode = $state<WindowBoundaryMode>('keep');
  let endMode = $state<WindowBoundaryMode>('keep');
  let windowBegin = $state('');
  let windowEnd = $state('');
  let deadline = $state('');
  let formError = $state('');

  const active = $derived(rows.filter((row) => row.status !== 'closed'));
  const eligible = $derived(
    active.filter(
      (row) =>
        row.execution_available && (admin || row.reviewer_can_toggle_execution),
    ),
  );
  const execution = $derived(
    reviewToggleState(eligible.map((row) => row.execution_enabled)),
  );
  const admission = $derived(
    reviewToggleState(active.map((row) => !row.admission_locked)),
  );
  const pending = $derived(retained.busy || !retained.settled);
  const blocked = $derived(
    disabled || pending || successVisible || !active.length,
  );
  const completed = $derived(
    retained.operation
      ? retained.operation.counters.total - retained.operation.counters.pending
      : 0,
  );

  function alive() {
    return !lifetime.signal.aborted && !sessionSignal.aborted;
  }

  $effect(() => {
    const operationId = retained.operationId;
    if (operationId !== observedOperation) {
      untrack(() => {
        observedOperation = operationId;
        clearTimeout(timer);
        monitor.reset();
        if (operationId && !retained.settled) void poll(operationId);
      });
    }
  });

  onMount(() => {
    function visibility() {
      clearTimeout(timer);
      if (
        !document.hidden &&
        observedOperation &&
        !retained.settled &&
        !retained.error
      )
        void poll(observedOperation);
    }
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      lifetime.abort();
      monitor.dispose();
      clearTimeout(timer);
      clearTimeout(successTimer);
    };
  });

  function showError(failure: unknown, phase: 'submit' | 'status') {
    if (sessionSignal.aborted) return;
    if (failure instanceof ApiError && failure.status === 401) {
      if (alive()) onExpired();
      return;
    }
    retained.error =
      phase === 'status'
        ? 'Could not load the operation result. Retry to check its outcome.'
        : managementError(failure);
    retained.errorPhase = phase;
    if (alive()) dialog = 'issues';
  }

  async function poll(operationId: string) {
    if (
      polling ||
      !alive() ||
      document.hidden ||
      operationId !== retained.operationId
    )
      return;
    polling = true;
    retained.error = undefined;
    retained.errorPhase = undefined;
    try {
      const result = await readReviewOperation(
        monitor,
        operationId,
        () => alive() && operationId === retained.operationId,
        () => !document.hidden,
        retained.pendingInput?.action === 'extend',
      );
      if (!result) return;
      retained.operation = result.operation;
      if (!result.issues) {
        timer = setTimeout(() => void poll(operationId), 1500);
        return;
      }
      retained.issues = result.issues;
      retained.settled = true;
      onChanged();
      if (retained.issues.length || result.operation.state === 'failed') {
        dialog = 'issues';
        if (!retained.issues.length)
          retained.error = 'The operation did not complete.';
      } else {
        successVisible = true;
        successTimer = setTimeout(() => (successVisible = false), 1400);
      }
    } catch (failure) {
      if (alive() && operationId === retained.operationId)
        showError(failure, 'status');
    } finally {
      polling = false;
    }
  }

  async function submit(input: GroupAction, retry = false) {
    if (
      retained.busy ||
      disabled ||
      (!retry && (!retained.settled || !active.length))
    )
      return;
    dialog = '';
    try {
      await submitReviewOperation(
        retained,
        begin,
        sessionSignal,
        input,
        Object.fromEntries(
          rows.map((row) => [row.room_id, row.title || row.alias]),
        ),
        scopeRoom,
        retry,
      );
    } catch (failure) {
      showError(failure, 'submit');
    }
  }

  function retry() {
    dialog = '';
    if (retained.errorPhase === 'submit' && retained.pendingInput) {
      void submit(retained.pendingInput, true);
    } else if (retained.operationId) {
      void poll(retained.operationId);
    }
  }

  function open(kind: 'extend' | 'window' | 'deadline' | 'close') {
    formError = '';
    if (kind === 'window') {
      beginMode = 'keep';
      endMode = 'keep';
      windowBegin = '';
      windowEnd = '';
    }
    dialog = kind;
  }

  function applyTime(event: SubmitEvent) {
    event.preventDefault();
    try {
      const action =
        dialog === 'extend'
          ? extendWindow
            ? 'extend_both'
            : 'extend'
          : dialog === 'deadline'
            ? 'deadline'
            : 'window';
      const input = groupActionInput({
        action,
        minutes: String(minutes ?? ''),
        begin:
          action === 'window'
            ? boundaryChange(beginMode, windowBegin)
            : undefined,
        end:
          action === 'deadline'
            ? deadline
            : action === 'window'
              ? boundaryChange(endMode, windowEnd)
              : undefined,
      });
      void submit(input);
    } catch (failure) {
      formError = failure instanceof Error ? failure.message : 'Invalid time';
    }
  }
</script>

{#snippet clockIcon()}
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    aria-hidden="true"
    ><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg
  >
{/snippet}
{#snippet toggle(
  label: string,
  kind: 'execution' | 'admission',
  current: 'on' | 'off' | 'mixed' | 'unavailable',
)}
  <div class="toggle">
    <span
      >{label}{#if current === 'mixed'}
        <small>Mixed</small>{:else if current === 'unavailable'}
        <small>Unavailable</small>{/if}</span
    >
    <div class="segments" role="group" aria-label={label}>
      <button
        aria-pressed={current === 'on'}
        aria-label={label + ' on'}
        disabled={blocked || current === 'unavailable' || current === 'on'}
        onclick={() => submit({ action: kind, enabled: true })}>On</button
      >
      <button
        aria-pressed={current === 'off'}
        aria-label={label + ' off'}
        disabled={blocked || current === 'unavailable' || current === 'off'}
        onclick={() => submit({ action: kind, enabled: false })}>Off</button
      >
    </div>
  </div>
{/snippet}

<section
  class="review-actions"
  aria-label={roomID ? 'Room actions' : 'Group actions'}
>
  <div class="actionbar">
    <button class="tool" disabled={blocked} onclick={() => open('extend')}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
        ><circle cx="10" cy="12" r="8" /><path
          d="M10 7v5l3 2M19 3v6m-3-3h6"
        /></svg
      >
      Add time
    </button>
    {#if !roomID}<button
        class="tool"
        disabled={blocked}
        onclick={() => open('window')}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          aria-hidden="true"
          ><rect x="3" y="5" width="18" height="16" rx="2" /><path
            d="M7 3v4m10-4v4M3 10h18"
          /></svg
        >
        Window
      </button>{/if}
    <button class="tool" disabled={blocked} onclick={() => open('deadline')}
      >{@render clockIcon()} Deadline</button
    >
    {@render toggle('Code execution', 'execution', execution)}
    {@render toggle('New participants', 'admission', admission)}
    {#if canClose}<button
        class="tool danger"
        disabled={blocked}
        onclick={() => open('close')}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          aria-hidden="true"
          ><rect x="5" y="5" width="14" height="14" rx="2" /></svg
        >
        {roomID ? 'End room' : 'End rooms'}
      </button>{/if}
  </div>
  {#if (pending && !retained.error) || successVisible}
    <div class="progress" role="status" aria-live="polite">
      <span
        >{successVisible ? 'Applied' : 'Applying…'}{#if retained.operation}
          {completed}/{retained.operation.counters.total}{/if}</span
      >
      {#if retained.operation && retained.operation.counters.total > 0}
        <progress
          aria-label="Operation progress"
          value={completed}
          max={retained.operation.counters.total}
        ></progress>
      {:else}<progress aria-label="Operation progress"></progress>{/if}
    </div>
  {/if}
  {#if retained.issues.length || retained.error}
    <button class="issues" onclick={() => (dialog = 'issues')}
      >{retained.issues.length
        ? `${retained.issues.length} issue${retained.issues.length === 1 ? '' : 's'}`
        : 'Action issue'} · Details</button
    >
  {/if}
</section>

{#if dialog === 'extend' || dialog === 'window' || dialog === 'deadline'}
  <Dialog
    title={dialog === 'extend'
      ? 'Add time'
      : dialog === 'window'
        ? 'Change window'
        : 'Set hard deadline'}
    onClose={() => (dialog = '')}
  >
    <form class="time-form" onsubmit={applyTime}>
      {#if dialog === 'extend'}
        <label
          >Minutes<input
            type="number"
            min="1"
            step="1"
            required
            bind:value={minutes}
          /></label
        >
        <label class="check"
          ><input type="checkbox" bind:checked={extendWindow} /> Extend hard deadlines
          too</label
        >
      {:else if dialog === 'window'}
        <WindowBoundary
          label="Opening time"
          bind:mode={beginMode}
          bind:value={windowBegin}
        />
        <WindowBoundary
          label="End time"
          bind:mode={endMode}
          bind:value={windowEnd}
        />
      {:else}
        <label
          >Deadline<input
            type="datetime-local"
            required
            bind:value={deadline}
          /></label
        >
        <small>Clears individual time limits.</small>
      {/if}
      {#if formError}<p role="alert" class="danger">{formError}</p>{/if}
      <div class="dialog-actions">
        <button
          type="submit"
          disabled={blocked ||
            (dialog === 'window' && beginMode === 'keep' && endMode === 'keep')}
          >Apply</button
        ><button type="button" onclick={() => (dialog = '')}>Cancel</button>
      </div>
    </form>
  </Dialog>
{:else if dialog === 'close'}
  <Dialog
    title={roomID ? 'End room?' : 'End rooms?'}
    onClose={() => (dialog = '')}
  >
    <p>
      {roomID
        ? rows[0]?.title || rows[0]?.alias || 'This room'
        : `End ${active.length} open rooms in this group`}. This cannot be
      undone.
    </p>
    <div class="dialog-actions">
      <button
        class="danger"
        disabled={blocked}
        onclick={() => submit({ action: 'close' })}
        >{roomID ? 'End room' : 'End rooms'}</button
      ><button onclick={() => (dialog = '')}>Cancel</button>
    </div>
  </Dialog>
{:else if dialog === 'issues'}
  <Dialog
    title={retained.issues.length
      ? `${retained.issues.length} room${retained.issues.length === 1 ? '' : 's'} need${retained.issues.length === 1 ? 's' : ''} attention`
      : 'Action issue'}
    onClose={() => (dialog = '')}
    wide
  >
    {#if retained.error}<p role="alert">{retained.error}</p>{/if}
    {#if retained.issues.length}
      <ul class="issue-list">
        {#each retained.issues as item (item.room_id)}
          <li>
            <strong
              >{retained.labels[item.room_id] ||
                rows.find((row) => row.room_id === item.room_id)?.title ||
                item.room_id}</strong
            ><span>{reviewActionReason(item)}</span>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="dialog-actions">
      {#if retained.errorPhase}<button
          disabled={disabled || retained.busy || polling}
          onclick={retry}
          >{retained.errorPhase === 'status'
            ? 'Retry status'
            : 'Retry action'}</button
        >{/if}
      <button onclick={() => (dialog = '')}>Close</button>
    </div>
  </Dialog>
{/if}

<style>
  .review-actions {
    display: grid;
    gap: 8px;
    padding: 10px 12px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .actionbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px 16px;
  }
  .tool {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
    min-height: 36px;
  }
  .tool svg {
    width: 18px;
    height: 18px;
    flex: none;
  }
  .toggle {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    white-space: nowrap;
  }
  .toggle small {
    color: var(--muted);
    font-size: 11px;
  }
  .segments {
    display: inline-flex;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .segments button {
    border: 0;
    border-radius: 0;
    min-height: 34px;
    min-width: 39px;
    padding: 5px 8px;
  }
  .segments button + button {
    border-left: 1px solid var(--border);
  }
  .segments button[aria-pressed='true'] {
    background: var(--soft);
    color: var(--accent);
    opacity: 1;
    cursor: default;
  }
  .danger {
    color: var(--danger, #b32a32);
  }
  .progress {
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--muted);
    font-size: 12px;
  }
  progress {
    flex: 1;
    max-width: 240px;
    height: 7px;
    accent-color: var(--accent);
  }
  .issues {
    justify-self: start;
    color: var(--danger, #b32a32);
  }
  .time-form {
    display: grid;
    gap: 12px;
  }
  .time-form label {
    display: grid;
    gap: 5px;
  }
  .time-form label.check {
    display: flex;
    align-items: center;
  }
  .dialog-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 12px;
  }
  .issue-list {
    list-style: none;
    padding: 0;
    max-height: 55vh;
    overflow: auto;
  }
  .issue-list li {
    display: grid;
    gap: 3px;
    border-bottom: 1px solid var(--border);
    padding: 8px 0;
    overflow-wrap: anywhere;
  }
  .issue-list span {
    color: var(--muted);
  }
  @media (max-width: 680px) {
    .actionbar {
      gap: 8px;
    }
    .tool,
    .segments button {
      min-height: 44px;
    }
    .toggle {
      flex-basis: 100%;
      justify-content: space-between;
    }
  }
</style>
