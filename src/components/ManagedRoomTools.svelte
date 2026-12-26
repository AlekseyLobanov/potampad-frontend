<script lang="ts">
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import ManagedFiles from './ManagedFiles.svelte';
  import ManagedDownload from './ManagedDownload.svelte';
  import { localDateInput, relativeTime } from '../lib/groups';
  import { ApiError } from '../lib/api';
  import { getManagedRoom, type ManagedRoom } from '../lib/classroom';
  import {
    temporalPatch,
    patchTime,
    deleteManagedRoom,
    managementError,
    resource,
  } from '../lib/group-management';
  let {
    id,
    onExpired,
    onClose,
    onChanged,
  }: {
    id: string;
    onExpired: () => void;
    onClose: () => void;
    onChanged: () => void;
  } = $props();
  const lifetime = new AbortController();
  const stamp = new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  let now = $state(Date.now());
  let room = $state<ManagedRoom>(),
    windowChange = $state(false),
    limitChange = $state(false),
    begin = $state(''),
    end = $state(''),
    minutes = $state(''),
    busy = $state(false),
    error = $state(''),
    confirmation = $state(''),
    conflict = $state(false);
  onMount(() => {
    void load();
    const timer = window.setInterval(() => (now = Date.now()), 60000);
    return () => {
      lifetime.abort();
      window.clearInterval(timer);
    };
  });
  function fail(failure: unknown) {
    if (lifetime.signal.aborted) return;
    if (failure instanceof ApiError && failure.status === 401) onExpired();
    error = managementError(failure);
  }
  async function load() {
    try {
      const value = await getManagedRoom(id, lifetime.signal);
      if (lifetime.signal.aborted) return;
      room = value;
      begin = localDateInput(value.begin_at);
      end = localDateInput(value.end_at);
      minutes =
        value.time_limit_ms === null ? '' : String(value.time_limit_ms / 60000);
      conflict = false;
      windowChange = false;
      limitChange = false;
    } catch (failure) {
      fail(failure);
    }
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!room || busy || conflict) return;
    busy = true;
    error = '';
    try {
      const input = temporalPatch(room.version, {
        ...(windowChange
          ? {
              ...(room.summary.first_join_at
                ? {}
                : {
                    begin:
                      begin === localDateInput(room.begin_at)
                        ? (room.begin_at ?? '')
                        : begin,
                  }),
              end:
                end === localDateInput(room.end_at) ? (room.end_at ?? '') : end,
            }
          : {}),
        ...(limitChange ? { minutes } : {}),
      });
      await patchTime(id, input, lifetime.signal);
      if (lifetime.signal.aborted) return;
      await load();
      onChanged();
    } catch (failure) {
      conflict =
        failure instanceof ApiError && [409, 410].includes(failure.status);
      fail(failure);
    } finally {
      busy = false;
    }
  }
  async function remove() {
    if (confirmation.toLowerCase() !== id.toLowerCase() || busy) return;
    busy = true;
    error = '';
    try {
      await deleteManagedRoom(id, lifetime.signal);
      if (lifetime.signal.aborted) return;
      onChanged();
      onClose();
    } catch (failure) {
      fail(failure);
    } finally {
      busy = false;
    }
  }
</script>

<Dialog title="Manage room" {onClose} wide
  >{#if room}<h3>{room.title || room.alias}</h3>
    <p>
      Status: {room.status} · Deadline: {#if room.summary.deadline_at}<!-- svelte-ignore a11y_no_noninteractive_tabindex (Expose the exact local date on keyboard focus.) -->
        <time
          class="relative-date"
          datetime={room.summary.deadline_at}
          tabindex="0"
          title={stamp.format(new Date(room.summary.deadline_at))}
          >{relativeTime(room.summary.deadline_at, now)}</time
        >{:else}No deadline{/if} · Version: {room.version}
    </p>
    <details>
      <summary>Room policy snapshot</summary>
      <p>
        These are the room's effective settings. Language/profile and preload
        settings are fixed by creation and server policy.
      </p>
      <dl>
        {#each [['default_language', 'Language'], ['allowed_languages', 'Allowed languages'], ['max_participants', 'Participant limit'], ['max_document_bytes', 'Document byte limit']] as [key, label]}{#if room.effective_policy[key] !== undefined}<dt
            >
              {label}
            </dt>
            <dd>
              {Array.isArray(room.effective_policy[key])
                ? (room.effective_policy[key] as string[]).join(', ')
                : String(room.effective_policy[key])}
            </dd>{/if}{/each}
      </dl>
      {#if room.effective_policy.code_execution && typeof room.effective_policy.code_execution === 'object'}{@const execution =
          room.effective_policy.code_execution as Record<string, unknown>}
        <dl>
          {#each [['preload_mode', 'Preparation mode'], ['preload_timeout_ms', 'Preparation timeout (ms)'], ['preload_retries', 'Preparation retries']] as [key, label]}{#if execution[key] !== undefined}<dt
              >
                {label}
              </dt>
              <dd>{String(execution[key])}</dd>{/if}{/each}
        </dl>{/if}
    </details>
    {#if room.status !== 'closed'}<form onsubmit={(event) => void save(event)}>
        <label
          ><input type="checkbox" bind:checked={windowChange} />Change window</label
        >{#if windowChange}<label
            >Window begins<input
              class="field"
              type="datetime-local"
              step="1"
              bind:value={begin}
              disabled={!!room.summary.first_join_at}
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
            Clear both to remove the window. A started room's beginning is
            immutable.
          </p>{/if}<label
          ><input type="checkbox" bind:checked={limitChange} />Change time limit</label
        >{#if limitChange}<label
            >Minutes (empty removes limit)<input
              class="field"
              bind:value={minutes}
            /></label
          >{/if}
        <p>
          Unselected fields stay unchanged. Original admission time still
          anchors the limit. The earlier window or limit deadline applies.
        </p>
        <button disabled={busy || conflict || (!windowChange && !limitChange)}
          >Save time changes</button
        >
      </form>{/if}
    {#if conflict}<p>
        Your draft is preserved. Reload the current room before applying another
        change.
      </p>
      <button disabled={busy} onclick={() => void load()}
        >Reload current room</button
      >{/if}
    <ManagedFiles scope="rooms" {id} {onExpired} />
    <h3>Snapshot downloads</h3>
    {#each ['history', 'metadata', 'environment', 'initial', 'final', 'prelude', 'postlude', 'solution'] as kind}<ManagedDownload
        path={`${resource('rooms', id)}/artifacts/${kind}`}
        label={`Download ${kind}`}
        {onExpired}
      />{/each}
    <p>
      Prelude and postlude are private artifacts. These controls do not write
      document text or history.
    </p>
    <h3>Delete room</h3>
    <p>
      Permanent deletion removes code and history, including active work. Type
      this room ID: <code>{id}</code>
    </p>
    <input
      class="field"
      aria-label="Confirm room ID"
      bind:value={confirmation}
    /><button
      disabled={busy || confirmation.toLowerCase() !== id.toLowerCase()}
      onclick={() => void remove()}>Delete room permanently</button
    >{:else}<p role="status">Loading current room…</p>{/if}{#if error}<p
      role="alert"
    >
      {error}
    </p>{/if}<button onclick={onClose}>Close</button></Dialog
>

<style>
  form > label {
    display: block;
    margin-bottom: 12px;
  }
  .relative-date {
    position: relative;
  }
  .relative-date:hover::after,
  .relative-date:focus-visible::after {
    content: attr(title);
    position: absolute;
    z-index: 5;
    top: 100%;
    left: 0;
    white-space: nowrap;
    padding: 6px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
</style>
