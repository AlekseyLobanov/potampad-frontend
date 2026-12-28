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
    commandsDisabled = false,
  }: {
    id: string;
    onExpired: () => void;
    onChanged: () => void;
    actionState: GroupActionState;
    actionSignal: AbortSignal;
    signingOut?: boolean;
    commandsDisabled?: boolean;
  } = $props();
  // Keyed components may be destroyed while a POST still completes. Keep its
  // identity and record independent of the parent's later selection/logout.
  const stateForGroup = untrack(() => actionState);
  const groupId = untrack(() => id);
  const sessionSignal = untrack(() => actionSignal);
  const lifetime = new AbortController();
  const monitor = new OperationPages();
  let polling = $state(false);
  let observedOperation: string | undefined;
  $effect(() => {
    const op = stateForGroup.operationId;
    if (op !== observedOperation) untrack(() => selectOperation(op));
  });
  const pending = $derived(
    !!stateForGroup.operationId &&
      (!stateForGroup.operation ||
        stateForGroup.operation.operation_id !== stateForGroup.operationId ||
        !['completed', 'failed'].includes(stateForGroup.operation.state)),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  onDestroy(() => {
    generation++;
    clearTimeout(timer);
    lifetime.abort();
    monitor.dispose();
  });
  function current(op: string, stamp: number) {
    return (
      !lifetime.signal.aborted &&
      !sessionSignal.aborted &&
      !signingOut &&
      op === stateForGroup.operationId &&
      op === observedOperation &&
      stamp === generation
    );
  }
  function selectOperation(op: string | undefined) {
    generation++;
    clearTimeout(timer);
    monitor.reset();
    polling = false;
    observedOperation = op;
    stateForGroup.operation = undefined;
    stateForGroup.pages = [];
    stateForGroup.cursor = undefined;
    if (op) void poll(op);
  }
  function fail(failure: unknown, reading = false) {
    if (lifetime.signal.aborted || sessionSignal.aborted || signingOut) return;
    if (failure instanceof ApiError && failure.status === 401) {
      onExpired();
      return;
    }
    stateForGroup.error = reading
      ? "Couldn't load the result. Select Refresh operation."
      : managementError(failure);
  }
  async function poll(op: string, more = false) {
    if (polling || !current(op, generation)) return;
    polling = true;
    stateForGroup.error = '';
    const stamp = ++generation;
    try {
      if (more) await monitor.more(op);
      else await monitor.refresh(op);
      if (!current(op, stamp) || !monitor.value) return;
      const value = monitor.value;
      if (value.operation_id !== op) return;
      stateForGroup.operation = value;
      stateForGroup.pages = value.items;
      stateForGroup.cursor = value.next_cursor ?? undefined;
      if (!['completed', 'failed'].includes(value.state))
        timer = setTimeout(() => void poll(op), 1500);
      else onChanged();
    } catch (failure) {
      if (current(op, stamp)) fail(failure, true);
    } finally {
      if (current(op, stamp)) polling = false;
    }
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (
      stateForGroup.busy ||
      polling ||
      pending ||
      signingOut ||
      commandsDisabled
    )
      return;
    stateForGroup.error = '';
    try {
      let input: GroupAction;
      if (stateForGroup.action === 'close') input = { action: 'close' };
      else if (
        stateForGroup.action === 'extend' ||
        stateForGroup.action === 'extend_both'
      ) {
        const delta = Number(stateForGroup.minutes) * 60000;
        if (!Number.isSafeInteger(delta) || delta <= 0 || delta > 31536000000)
          throw new Error('Choose a positive extension of at most365 days.');
        input = { action: stateForGroup.action, delta_ms: delta };
      } else {
        const begin_at = utcInput(stateForGroup.begin),
          end_at = utcInput(stateForGroup.end);
        if (
          (begin_at === null) !== (end_at === null) ||
          (begin_at && end_at && !utcBefore(begin_at, end_at))
        )
          throw new Error(
            'Provide both window edges in chronological order, or clear both.',
          );
        input = { action: 'window', begin_at, end_at };
      }
      stateForGroup.busy = true;
      stateForGroup.attempt ??= new CreationAttempt<
        GroupAction,
        { operation_id: string }
      >(
        (body, key, signal) => startAction(groupId, body, key, signal),
        sessionSignal,
      );
      const accepted = await stateForGroup.attempt.submit(input);
      stateForGroup.operationId = accepted.operation_id;
      stateForGroup.operation = undefined;
      stateForGroup.pages = [];
      stateForGroup.cursor = undefined;
      stateForGroup.attempt.reset();
      // The operation-ID effect owns replacement and polling, including when
      // another keyed component is already displaying this retained state.
    } catch (failure) {
      fail(failure);
    } finally {
      stateForGroup.busy = false;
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
      bind:value={stateForGroup.action}
      ><option value="close">End rooms</option><option value="extend"
        >Extend time limits</option
      ><option value="extend_both">Extend window and personal limits</option
      ><option value="window">Change window</option></select
    >{#if stateForGroup.action === 'extend' || stateForGroup.action === 'extend_both'}<label
        >Additional minutes<input
          class="field"
          bind:value={stateForGroup.minutes}
        /></label
      >
      <p>
        {#if stateForGroup.action === 'extend_both'}Existing windows and
          personal limits are extended. Rooms without either limit are skipped.{:else}No-limit
          rooms are skipped. Existing windows still cap deadlines.{/if}
      </p>{:else if stateForGroup.action === 'window'}<label
        >Window begins<input
          class="field"
          type="datetime-local"
          step="1"
          bind:value={stateForGroup.begin}
        /></label
      ><label
        >Window ends<input
          class="field"
          type="datetime-local"
          step="1"
          bind:value={stateForGroup.end}
        /></label
      >
      <p>
        Use local time. A started room's beginning cannot change.
      </p>{/if}<button
      type="submit"
      disabled={stateForGroup.busy ||
        polling ||
        pending ||
        signingOut ||
        commandsDisabled}>Apply group action</button
    >
  </form>
  {#if stateForGroup.operationId}{#if stateForGroup.operation}<p role="status">
        {stateForGroup.operation.state}: {stateForGroup.operation.counters
          .total} rooms,
        {stateForGroup.operation.counters.pending} pending, {stateForGroup
          .operation.counters.succeeded} succeeded, {stateForGroup.operation
          .counters.skipped} skipped, {stateForGroup.operation.counters
          .conflict} conflicts,
        {stateForGroup.operation.counters.stopped} stopped.
      </p>
      <p>Each poll shows current results; pages may observe later progress.</p>
    {:else}<p role="status">
        Operation accepted. Refresh its status to read the outcome before
        starting another action.
      </p>{/if}
    {#each stateForGroup.pages as item (item.room_id)}<p>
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
      </p>{/each}{#if stateForGroup.cursor}<button
        disabled={polling}
        onclick={() => {
          clearTimeout(timer);
          void poll(stateForGroup.operationId!, true);
        }}>More outcomes</button
      >{/if}<button
      disabled={polling}
      onclick={() => {
        clearTimeout(timer);
        void poll(stateForGroup.operationId!);
      }}>Refresh operation</button
    >{/if}{#if stateForGroup.error}<p role="alert">
      {stateForGroup.error}
    </p>{/if}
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
