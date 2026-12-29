<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import {
    putFile,
    managementError,
    validateAttachments,
  } from '../lib/group-management';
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
    groupTitle,
    policy,
    profiles,
    onClose,
    onCreated,
    onExpired,
  }: {
    group?: string;
    groupTitle?: string;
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
  let attachments = $state<File[]>([]),
    preparedRoom = $state<ManagedRoom>(),
    tab = $state<'task' | 'prelude' | 'postlude'>('task');
  const uploaded = new Set<string>();
  let notesOpen = $state(false),
    scheduleOpen = $state(false),
    filesOpen = $state(false);
  let busy = $state(false),
    error = $state('');
  const python = $derived(!!(draft.runtime || draft.prelude || draft.postlude));
  onDestroy(() => lifetime.abort());
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    error = '';
    try {
      validateAttachments(attachments);
      const input = roomInput(draft, policy, profiles);
      if (group) input.group_id = group;
      busy = true;
      if (!preparedRoom) preparedRoom = await attempt.submit(input);
      if (lifetime.signal.aborted) return;
      for (const file of attachments) {
        if (uploaded.has(file.name)) continue;
        await putFile(
          'rooms',
          preparedRoom.id,
          file.name,
          file,
          undefined,
          lifetime.signal,
        );
        uploaded.add(file.name);
      }
      if (!lifetime.signal.aborted) onCreated(preparedRoom);
    } catch (failure) {
      if (lifetime.signal.aborted) return;
      if (preparedRoom) filesOpen = true;
      else if (failure instanceof Error) {
        if (/Notes/.test(failure.message)) notesOpen = true;
        if (/date|time|window|Duration|Seats/i.test(failure.message))
          scheduleOpen = true;
        if (/file/i.test(failure.message)) filesOpen = true;
        if (/Prelude/.test(failure.message)) tab = 'prelude';
        if (/Postlude/.test(failure.message)) tab = 'postlude';
        if (/Task/.test(failure.message)) tab = 'task';
      }
      if (failure instanceof ApiError) {
        if (failure.status === 401) onExpired();
        error = preparedRoom
          ? `Room created; attachments are not ready. ${managementError(failure)} Retry to finish preparation.`
          : failure.code === 'runtime_unavailable'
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

<Dialog
  title={groupTitle ? `Create room in ${groupTitle}` : 'Create room'}
  {onClose}
  wide
>
  <form onsubmit={(event) => void submit(event)}>
    <fieldset disabled={busy || !!preparedRoom}>
      <label
        >Private title<input class="field" bind:value={draft.title} /></label
      >
      {#if python}
        <p class="admin-note">
          Language: Python. A Python profile or private block fixes this room to
          Python.
        </p>
      {:else}
        <label for="classroom-language">Language</label>
        <select
          id="classroom-language"
          class="field"
          bind:value={draft.language}
        >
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
      <nav aria-label="Task and private Python blocks">
        <button
          type="button"
          aria-pressed={tab === 'task'}
          onclick={() => (tab = 'task')}>Task</button
        ><button
          type="button"
          aria-pressed={tab === 'prelude'}
          onclick={() => (tab = 'prelude')}>Prelude</button
        ><button
          type="button"
          aria-pressed={tab === 'postlude'}
          onclick={() => (tab = 'postlude')}>Postlude</button
        >
      </nav>
      <label hidden={tab !== 'task'}
        >Task content<textarea class="field code" bind:value={draft.content}
        ></textarea></label
      >
      <label hidden={tab !== 'prelude'}
        >Private Python prelude<textarea
          class="field code"
          bind:value={draft.prelude}
        ></textarea></label
      >
      <label hidden={tab !== 'postlude'}
        >Private Python postlude<textarea
          class="field code"
          bind:value={draft.postlude}
        ></textarea></label
      >
      <p class="admin-note">
        {tab === 'task'
          ? 'Task is visible to participants.'
          : tab === 'prelude'
            ? 'Private reviewer block, runs before the participant code.'
            : 'Private reviewer block, runs after the participant code.'}
      </p>
      <details bind:open={notesOpen}>
        <summary>Notes · {draft.notes ? 'Added' : 'Optional'}</summary>
        <label
          >Private notes<textarea class="field" bind:value={draft.notes}
          ></textarea></label
        >
      </details>
      <details bind:open={scheduleOpen}>
        <summary
          >Schedule and seats · {draft.begin || draft.end
            ? 'Window set'
            : 'No window'} · {draft.maxUsers || 'Default limit'}</summary
        >
        <div class="pair">
          <label
            >Window begins<input
              class="field"
              type="datetime-local"
              step="1"
              bind:value={draft.begin}
            /></label
          >
          <label
            >Window ends<input
              class="field"
              type="datetime-local"
              step="1"
              bind:value={draft.end}
            /></label
          >
        </div>
        <p class="admin-note">
          Enter either or both boundaries in local time. If both are set, the
          end must be after the beginning.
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
      </details>
      <details bind:open={filesOpen}>
        <summary>Files · {attachments.length} selected</summary>
        <label
          >Personal files (optional)<input
            type="file"
            multiple
            onchange={(event) =>
              (attachments = Array.from(event.currentTarget.files ?? []))}
          /></label
        >
        <p>
          Addresses appear after the room and all selected files are ready. File
          limits and freeze rules apply.
        </p>
      </details>
    </fieldset>
    {#if preparedRoom}<p role="status">
        Room created. Complete attachment preparation to receive its address.
      </p>{/if}
    {#if error}<p role="alert" class="danger">{error}</p>{/if}
    <div class="dialog-actions">
      <button type="button" onclick={onClose}>Cancel</button><button
        type="submit"
        class="primary"
        disabled={busy}
        >{busy
          ? 'Preparing…'
          : preparedRoom
            ? 'Retry attachments'
            : 'Create room'}</button
      >
    </div>
  </form>
</Dialog>

<style>
  nav {
    display: flex;
    gap: 4px;
  }
  nav button[aria-pressed='true'] {
    background: var(--accent);
    color: var(--surface);
    border-color: var(--accent);
  }
  nav button:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }
  details {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 12px;
    margin: 12px 0;
  }
  summary {
    cursor: pointer;
    font-weight: 600;
  }

  label[hidden] {
    display: none;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
  }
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
