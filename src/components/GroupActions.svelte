<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { ApiError } from '../lib/api';
  import {
    utcInput,
    utcBefore,
    CreationAttempt,
    type GroupActionState,
  } from '../lib/groups';
  import {
    startAction,
    OperationPages,
    managementError,
    type GroupAction,
  } from '../lib/group-management';
  let {
    id,
    onExpired,
    onChanged,
    actionState = $bindable(),
    actionSignal,
    signingOut = false,
  }: {
    id: string;
    onExpired: () => void;
    onChanged: () => void;
    actionState: GroupActionState;
    actionSignal: AbortSignal;
    signingOut?: boolean;
  } = $props();
  const lifetime = new AbortController();
  const monitor = new OperationPages();
  let polling = $state(false);
  let observedOperation: string | undefined;
  $effect(() => {
    const op = actionState.operationId;
    if (op && op !== observedOperation) untrack(() => void poll(op));
  });
  const pending = $derived(
    !!actionState.operationId &&
      (!actionState.operation ||
        !['completed', 'failed'].includes(actionState.operation.state)),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  onDestroy(() => {
    generation++;
    clearTimeout(timer);
    lifetime.abort();
    monitor.dispose();
  });
  function fail(failure: unknown) {
    if (lifetime.signal.aborted) return;
    if (failure instanceof ApiError && failure.status === 401) onExpired();
    actionState.error = managementError(failure);
  }
  async function poll(op: string, more = false) {
    if (polling) return;
    observedOperation = op;
    polling = true;
    actionState.error = '';
    const stamp = ++generation;
    try {
      if (more) await monitor.more(op);
      else await monitor.refresh(op);
      if (lifetime.signal.aborted || stamp !== generation || !monitor.value)
        return;
      const value = monitor.value;
      actionState.operation = value;
      actionState.pages = value.items;
      actionState.cursor = value.next_cursor ?? undefined;
      if (!['completed', 'failed'].includes(value.state))
        timer = setTimeout(() => void poll(op), 1500);
      else onChanged();
    } catch (failure) {
      fail(failure);
    } finally {
      polling = false;
    }
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (actionState.busy || polling || pending || signingOut) return;
    actionState.error = '';
    try {
      let input: GroupAction;
      if (actionState.action === 'close') input = { action: 'close' };
      else if (actionState.action === 'extend') {
        const delta = Number(actionState.minutes) * 60000;
        if (!Number.isSafeInteger(delta) || delta <= 0 || delta > 31536000000)
          throw new Error('Choose a positive extension of at most365 days.');
        input = { action: 'extend', delta_ms: delta };
      } else {
        const begin_at = utcInput(actionState.begin),
          end_at = utcInput(actionState.end);
        if (
          (begin_at === null) !== (end_at === null) ||
          (begin_at && end_at && !utcBefore(begin_at, end_at))
        )
          throw new Error(
            'Provide both window edges in chronological order, or clear both.',
          );
        input = { action: 'window', begin_at, end_at };
      }
      actionState.busy = true;
      actionState.attempt ??= new CreationAttempt<
        GroupAction,
        { operation_id: string }
      >(
        (body, key, signal) => startAction(id, body, key, signal),
        actionSignal,
      );
      const accepted = await actionState.attempt.submit(input);
      actionState.operationId = accepted.operation_id;
      actionState.operation = undefined;
      actionState.pages = [];
      actionState.cursor = undefined;
      actionState.attempt.reset();
      if (lifetime.signal.aborted) return;
      monitor.reset();
      clearTimeout(timer);
      await poll(accepted.operation_id);
    } catch (failure) {
      fail(failure);
    } finally {
      actionState.busy = false;
    }
  }
</script>

<section aria-label="Group actions">
  <h3>Group actions</h3>
  <p>
    Actions capture room IDs and versions when accepted. Later rooms are
    excluded. Signing out does not cancel accepted work.
  </p>
  <form onsubmit={(event) => void submit(event)}>
    <label for="group-action">Action</label><select
      id="group-action"
      class="field"
      bind:value={actionState.action}
      ><option value="close">End rooms</option><option value="extend"
        >Extend time limits</option
      ><option value="window">Change window</option></select
    >{#if actionState.action === 'extend'}<label
        >Additional minutes<input
          class="field"
          bind:value={actionState.minutes}
        /></label
      >
      <p>
        No-limit rooms are skipped. Existing windows still cap deadlines.
      </p>{:else if actionState.action === 'window'}<label
        >Window begins<input
          class="field"
          type="datetime-local"
          step="1"
          bind:value={actionState.begin}
        /></label
      ><label
        >Window ends<input
          class="field"
          type="datetime-local"
          step="1"
          bind:value={actionState.end}
        /></label
      >
      <p>
        Use local time. A started room's beginning cannot change.
      </p>{/if}<button
      type="submit"
      disabled={actionState.busy || polling || pending || signingOut}
      >Apply group action</button
    >
  </form>
  {#if actionState.operationId}{#if actionState.operation}<p role="status">
        {actionState.operation.state}: {actionState.operation.counters.total} rooms,
        {actionState.operation.counters.pending} pending, {actionState.operation
          .counters.succeeded} succeeded, {actionState.operation.counters
          .skipped} skipped, {actionState.operation.counters.conflict} conflicts,
        {actionState.operation.counters.stopped} stopped.
      </p>
      <p>Each poll shows current results; pages may observe later progress.</p>
    {:else}<p role="status">
        Operation accepted. Refresh its status to read the outcome before
        starting another action.
      </p>{/if}
    {#each actionState.pages as item (item.room_id)}<p>
        <code>{item.room_id}</code>: {item.status}
        {item.code
          ? ((
              {
                applied: 'Applied',
                capped_by_window: 'Window caps the deadline',
                closed: 'Already closed',
                deleted: 'Deleted',
                no_time_limit: 'No time limit',
                version_conflict: 'Changed since acceptance',
                begin_locked: 'Beginning is fixed after admission',
                invalid_time: 'Time change is invalid',
                authorization_revoked: 'Authority revoked',
                group_unavailable: 'Group unavailable',
              } as Record<string, string>
            )[item.code] ?? 'Could not apply')
          : ''} · version {item.version ?? '—'}
      </p>{/each}{#if actionState.cursor}<button
        disabled={polling}
        onclick={() => {
          clearTimeout(timer);
          void poll(actionState.operationId!, true);
        }}>More outcomes</button
      >{/if}<button
      disabled={polling}
      onclick={() => {
        clearTimeout(timer);
        void poll(actionState.operationId!);
      }}>Refresh operation</button
    >{/if}{#if actionState.error}<p role="alert">{actionState.error}</p>{/if}
</section>

<style>
  form {
    display: grid;
    gap: 12px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  section {
    padding: 0;
  }
  label {
    display: block;
  }
  button {
    justify-self: start;
  }
  .field {
    display: block;
    width: 100%;
  }
</style>
