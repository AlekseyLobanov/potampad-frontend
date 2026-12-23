<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import Dialog from './Dialog.svelte';
  import { ApiError } from '../lib/api';
  import {
    createManagedRoom,
    type ManagedRoom,
    type ManagedRoomInput,
  } from '../lib/classroom';
  import {
    CreationAttempt,
    roomInput,
    type CreationPolicy,
    type RoomDraft,
  } from '../lib/groups';
  let {
    group,
    policy,
    profiles,
    onClose,
    onCreated,
    onExpired,
  }: {
    group?: string;
    policy: CreationPolicy;
    profiles: string[];
    onClose: () => void;
    onCreated: (room: ManagedRoom) => void;
    onExpired: () => void;
  } = $props();
  const lifetime = new AbortController();
  const attempt = new CreationAttempt<ManagedRoomInput, ManagedRoom>(
    createManagedRoom,
    lifetime.signal,
  );
  let draft = $state<RoomDraft>({
    title: '',
    notes: '',
    begin: '',
    end: '',
    minutes: '',
    maxUsers: '',
    language: untrack(() => policy.defaultLanguage),
    content: '',
    runtime: '',
    prelude: '',
    postlude: '',
  });
  let busy = $state(false),
    error = $state('');
  const python = $derived(!!(draft.runtime || draft.prelude || draft.postlude));
  onDestroy(() => lifetime.abort());
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    error = '';
    try {
      const input = roomInput(draft, policy, profiles);
      if (group) input.group_id = group;
      busy = true;
      const result = await attempt.submit(input);
      if (!lifetime.signal.aborted) onCreated(result);
    } catch (failure) {
      if (lifetime.signal.aborted) return;
      if (failure instanceof ApiError) {
        if (failure.status === 401) onExpired();
        error =
          failure.code === 'runtime_unavailable'
            ? 'The selected environment is unavailable. Choose another profile or retry.'
            : failure.code === 'idempotency_conflict'
              ? 'This request conflicts with an earlier creation. Check the room list before trying again.'
              : 'The room could not be created. Your form has been preserved.';
      } else
        error =
          failure instanceof Error
            ? failure.message
            : 'The room could not be created.';
    } finally {
      busy = false;
    }
  }
</script>

<Dialog title="Create classroom room" {onClose} wide>
  <form onsubmit={(event) => void submit(event)}>
    <label>Private title<input class="field" bind:value={draft.title} /></label>
    <label
      >Private notes<textarea class="field" bind:value={draft.notes}
      ></textarea></label
    >
    <label
      >Task content<textarea class="field code" bind:value={draft.content}
      ></textarea></label
    >
    <p class="admin-note">
      The task is visible to participants. Title and notes are private.
    </p>
    <div class="pair">
      <label
        >Window begins<input
          class="field"
          placeholder="2027-01-15T10:00+03:00"
          bind:value={draft.begin}
        /></label
      >
      <label
        >Window ends<input
          class="field"
          placeholder="2027-01-15T11:00+03:00"
          bind:value={draft.end}
        /></label
      >
    </div>
    <p class="admin-note">
      Enter local date and time or include a UTC offset. Both window edges are
      required together. Times are saved in UTC.
    </p>
    <div class="pair">
      <label
        >Time limit (minutes, optional)<input
          class="field"
          type="number"
          min="0.0000166666667"
          max="525600"
          step="any"
          bind:value={
            () => draft.minutes, (v) => (draft.minutes = String(v ?? ''))
          }
        /></label
      >
      <label
        >Seats (optional, at most {policy.maxParticipants})<input
          class="field"
          type="number"
          min="1"
          max={policy.maxParticipants}
          step="1"
          bind:value={
            () => draft.maxUsers, (v) => (draft.maxUsers = String(v ?? ''))
          }
        /></label
      >
    </div>
    {#if python}
      <p class="admin-note">
        Language: Python. A Python profile or private block fixes this room to
        Python.
      </p>
    {:else}
      <label for="classroom-language">Language</label>
      <select id="classroom-language" class="field" bind:value={draft.language}>
        {#each policy.languages as language}<option value={language}
            >{language}</option
          >{/each}
      </select>
    {/if}
    <label for="classroom-profile">Python environment</label>
    <select id="classroom-profile" class="field" bind:value={draft.runtime}>
      <option value="">Use room policy</option
      >{#each profiles as profile}<option value={profile}>{profile}</option
        >{/each}
    </select>
    <label
      >Private Python prelude<textarea
        class="field code"
        bind:value={draft.prelude}
      ></textarea></label
    >
    <label
      >Private Python postlude<textarea
        class="field code"
        bind:value={draft.postlude}
      ></textarea></label
    >
    {#if error}<p role="alert" class="danger">{error}</p>{/if}
    <div class="dialog-actions">
      <button type="button" onclick={onClose}>Cancel</button><button
        type="submit"
        class="primary"
        disabled={busy}>{busy ? 'Creating…' : 'Create room'}</button
      >
    </div>
  </form>
</Dialog>

<style>
  label {
    display: block;
    font-size: 12px;
    margin: 12px 0;
  }
  .field {
    display: block;
    margin-top: 6px;
    width: 100%;
  }
  textarea {
    min-height: 75px;
    resize: vertical;
  }
  .code {
    font-family: var(--mono);
  }
  .pair {
    display: flex;
    gap: 14px;
  }
  .pair label {
    flex: 1;
    min-width: 0;
  }
  .danger {
    color: var(--danger);
  }
</style>
