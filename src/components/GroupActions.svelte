<script lang="ts">
  import { onDestroy } from 'svelte';
  import { ApiError } from '../lib/api';
  import { utcInput, utcBefore, CreationAttempt } from '../lib/groups';
  import {
    startAction,
    OperationPages,
    managementError,
    type GroupAction,
    type Operation,
  } from '../lib/group-management';
  let {
    id,
    onExpired,
    onChanged,
  }: { id: string; onExpired: () => void; onChanged: () => void } = $props();
  const lifetime = new AbortController();
  const attempt = new CreationAttempt<GroupAction, { operation_id: string }>(
    (input, key, signal) => startAction(id, input, key, signal),
    lifetime.signal,
  );
  const monitor = new OperationPages();
  let action = $state<'close' | 'extend' | 'window'>('close'),
    minutes = $state(''),
    begin = $state(''),
    end = $state(''),
    busy = $state(false),
    polling = $state(false),
    error = $state(''),
    operationId = $state<string>(),
    operation = $state<Operation>(),
    cursor = $state<string>(),
    pages = $state<Operation['items']>([]);
  const pending = $derived(
    !!operationId &&
      (!operation || !['completed', 'failed'].includes(operation.state)),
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
    error = managementError(failure);
  }
  async function poll(op: string, more = false) {
    if (polling) return;
    polling = true;
    error = '';
    const stamp = ++generation;
    try {
      if (more) await monitor.more(op);
      else await monitor.refresh(op);
      if (lifetime.signal.aborted || stamp !== generation || !monitor.value)
        return;
      const value = monitor.value;
      operation = value;
      pages = value.items;
      cursor = value.next_cursor ?? undefined;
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
    if (busy || polling || pending) return;
    error = '';
    try {
      let input: GroupAction;
      if (action === 'close') input = { action: 'close' };
      else if (action === 'extend') {
        const delta = Number(minutes) * 60000;
        if (!Number.isSafeInteger(delta) || delta <= 0 || delta > 31536000000)
          throw new Error('Choose a positive extension of at most365 days.');
        input = { action: 'extend', delta_ms: delta };
      } else {
        const begin_at = utcInput(begin),
          end_at = utcInput(end);
        if (
          (begin_at === null) !== (end_at === null) ||
          (begin_at && end_at && !utcBefore(begin_at, end_at))
        )
          throw new Error(
            'Provide both window edges in chronological order, or clear both.',
          );
        input = { action: 'window', begin_at, end_at };
      }
      busy = true;
      const accepted = await attempt.submit(input);
      if (lifetime.signal.aborted) return;
      operationId = accepted.operation_id;
      operation = undefined;
      pages = [];
      cursor = undefined;
      attempt.reset();
      monitor.reset();
      clearTimeout(timer);
      await poll(accepted.operation_id);
    } catch (failure) {
      fail(failure);
    } finally {
      busy = false;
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
      bind:value={action}
      ><option value="close">End rooms</option><option value="extend"
        >Extend time limits</option
      ><option value="window">Change window</option></select
    >{#if action === 'extend'}<label
        >Additional minutes<input class="field" bind:value={minutes} /></label
      >
      <p>
        No-limit rooms are skipped. Existing windows still cap deadlines.
      </p>{:else if action === 'window'}<label
        >Window begins<input
          class="field"
          type="datetime-local"
          step="1"
          bind:value={begin}
        /></label
      ><label
        >Window ends<input
          class="field"
          type="datetime-local"
          step="1"
          bind:value={end}
        /></label
      >
      <p>
        Use local time. A started room's beginning cannot change.
      </p>{/if}<button type="submit" disabled={busy || polling || pending}
      >Apply group action</button
    >
  </form>
  {#if operationId}{#if operation}<p role="status">
        {operation.state}: {operation.counters.total} rooms, {operation.counters
          .pending} pending, {operation.counters.succeeded} succeeded, {operation
          .counters.skipped} skipped, {operation.counters.conflict} conflicts, {operation
          .counters.stopped} stopped.
      </p>
      <p>Each poll shows current results; pages may observe later progress.</p>
    {:else}<p role="status">
        Operation accepted. Refresh its status to read the outcome before
        starting another action.
      </p>{/if}
    {#each pages as item (item.room_id)}<p>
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
      </p>{/each}{#if cursor}<button
        disabled={polling}
        onclick={() => {
          clearTimeout(timer);
          void poll(operationId!, true);
        }}>More outcomes</button
      >{/if}<button
      disabled={polling}
      onclick={() => {
        clearTimeout(timer);
        void poll(operationId!);
      }}>Refresh operation</button
    >{/if}{#if error}<p role="alert">{error}</p>{/if}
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
