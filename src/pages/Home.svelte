<script lang="ts">
  import { createRoom } from '../lib/create-room';
  import { onMount } from 'svelte';
  import { ApiError, getCapabilities, type Capabilities } from '../lib/api';
  import {
    rememberDisplayName,
    savedDisplayName,
  } from '../lib/browser-profile';
  import type { CreatedRoom } from '../lib/contracts';
  import { parseInvite } from '../lib/links';
  import { normalizeAlias, roomPath } from '../lib/route';

  import Dialog from '../components/Dialog.svelte';
  import HistoryIcon from '../components/HistoryIcon.svelte';
  import { copyText } from '../lib/clipboard';
  import { buildInfo } from '../lib/build-info';

  const build = buildInfo(
    import.meta.env.VITE_APP_VERSION,
    import.meta.env.VITE_FRONTEND_BUILD_HASH,
    import.meta.env.VITE_BACKEND_BUILD_HASH,
  );
  let details = $state(false);
  let copyStatus = $state('');
  function openBuildDetails() {
    copyStatus = '';
    details = true;
  }

  async function copyRevisions() {
    try {
      await copyText(`Web ${build.frontend}\nServer ${build.backend}`);
      copyStatus = 'Copied';
    } catch {
      copyStatus = 'Select and copy the revisions manually.';
    }
  }

  let {
    onNavigate,
    onCreated,
  }: {
    onNavigate: (path: string, secret?: string) => void;
    onCreated: (room: CreatedRoom) => void;
  } = $props();
  let caps = $state<Capabilities>();
  let inviteInput = $state('');
  let customAlias = $state('');
  let displayName = $state(savedDisplayName());
  let joinError = $state('');
  let createError = $state('');
  let loading = $state(true);
  let creating = $state(false);
  let verifying = $state(false);
  let createOperation: AbortController | undefined;
  const lifetime = new AbortController();
  const canCreate = $derived(
    caps?.room_operations_available === true &&
      caps.public_creation_enabled === true,
  );
  const roomAlias = $derived(
    caps?.alias.allow_custom ? normalizeAlias(customAlias) : '',
  );
  const canSubmit = $derived(
    canCreate &&
      !creating &&
      Boolean(displayName.trim()) &&
      (!caps?.suggested_room_alias || Boolean(roomAlias)),
  );

  onMount(() => {
    void getCapabilities(lifetime.signal)
      .then((value) => {
        caps = value;
        customAlias = value.suggested_room_alias ?? '';
      })
      .catch(() => {
        if (!lifetime.signal.aborted)
          createError = 'Room creation is unavailable.';
      })
      .finally(() => {
        loading = false;
      });
    return () => lifetime.abort();
  });

  function join(event: SubmitEvent) {
    event.preventDefault();
    if (creating) return;
    joinError = '';
    const entry = inviteInput;
    if (entry.includes('#')) inviteInput = '';
    try {
      const invite = parseInvite(entry, location.origin);
      onNavigate(`/r/${invite.alias}`, invite.secret);
    } catch (error) {
      joinError =
        error instanceof Error
          ? error.message
          : 'The room could not be opened.';
    }
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (!canSubmit || !caps) return;
    if (
      roomAlias &&
      (!roomPath(roomAlias) ||
        roomAlias.length < caps.alias.min_length ||
        roomAlias.length > caps.alias.max_length)
    ) {
      createError = `Use ${caps.alias.min_length}–${caps.alias.max_length} characters: letters, numbers and single hyphens.`;
      return;
    }
    creating = true;
    const operation = new AbortController();
    createOperation = operation;
    const cancel = () => operation.abort();
    lifetime.signal.addEventListener('abort', cancel, { once: true });
    createError = '';
    try {
      const room = await createRoom(
        roomAlias,
        displayName.trim(),
        operation.signal,
        (value) => {
          if (!lifetime.signal.aborted) verifying = value;
        },
      );
      if (!lifetime.signal.aborted) {
        rememberDisplayName(room.session.display_name);
        onCreated(room);
      }
    } catch (error) {
      if (lifetime.signal.aborted || operation.signal.aborted) return;
      if (error instanceof ApiError && error.code === 'alias_taken')
        createError = roomAlias
          ? 'This room alias is already in use. Choose another alias.'
          : 'A room alias could not be generated. Try again.';
      else if (
        error instanceof ApiError &&
        (error.code === 'proof_expired' || error.code === 'invalid_proof')
      )
        createError = error.message;
      else if (error instanceof ApiError && error.status === 429)
        createError = `Please try again in ${Math.max(1, Math.ceil((error.retryAfterMs ?? 1000) / 1000))} seconds.`;
      else if (error instanceof ApiError && error.status === 403) {
        createError = 'Public room creation is disabled.';
        caps = { ...caps, public_creation_enabled: false };
      } else if (error instanceof ApiError && error.status === 400)
        createError = error.message;
      else createError = 'The room could not be created.';
    } finally {
      lifetime.signal.removeEventListener('abort', cancel);
      createOperation = undefined;
      verifying = false;
      creating = false;
    }
  }
</script>

<main class="home">
  <div class="home-inner">
    <section class="hero">
      <h1>A shared space for code.</h1>
      <p>Share a room link to edit code together in real time.</p>
    </section>
    <section class="entry">
      <h2>Join a room</h2>
      <form onsubmit={join}>
        <label for="join">Room alias or link</label>
        <input
          id="join"
          class="field"
          bind:value={inviteInput}
          placeholder="amber-river"
          autocomplete="off"
          required
        />
        {#if joinError}<p class="error" role="alert">{joinError}</p>{/if}
        <button class="primary wide" type="submit" disabled={creating}
          >Join room
          <span aria-hidden="true">→</span></button
        >
      </form>
      <hr />
      <h2>Create a room</h2>
      {#if caps?.alias.allow_custom === false}
        <p>A room alias will be generated automatically.</p>
      {/if}
      <form onsubmit={(event) => void create(event)}>
        <label for="creator-name">Display name</label>
        <input
          id="creator-name"
          class="field"
          bind:value={displayName}
          disabled={!canCreate}
          autocomplete="nickname"
          required
        />
        {#if caps?.alias.allow_custom}
          <label class="alias-label" for="custom">Room alias</label>
          <div class="alias-field">
            <input
              id="custom"
              class="field"
              bind:value={customAlias}
              class:suggested={customAlias === caps.suggested_room_alias}
              disabled={!canCreate || creating}
              autocomplete="off"
              aria-describedby="alias-hint"
              required={Boolean(caps.suggested_room_alias)}
            />
            <svg
              class="icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linejoin="round"
              aria-hidden="true"
              ><path d="m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z" /></svg
            >
          </div>
          <p class="alias-hint" id="alias-hint">
            The alias is part of the room link.
            {#if caps.suggested_room_alias}We picked a room name for you. You
              can change it.{:else}Leave it blank to generate one.{/if}
          </p>
        {/if}
        <button class="wide" type="submit" disabled={!canSubmit}
          >{verifying ? 'Verifying…' : creating ? 'Creating…' : 'Create room'}
          <span aria-hidden="true">→</span></button
        >
        {#if verifying}<button
            type="button"
            onclick={() => createOperation?.abort()}>Cancel verification</button
          >{/if}
      </form>
      {#if createError}
        <p class="error" role="alert">{createError}</p>
      {:else if loading}
        <p class="notice" role="status">Checking if you can create a room…</p>
      {:else if caps?.public_creation_enabled === false}
        <p class="notice">Public room creation is disabled.</p>
      {:else if !canCreate}
        <p class="notice">Room creation is unavailable.</p>
      {/if}
      <hr />
      <a
        class="history-entry"
        href="/history"
        onclick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          onNavigate('/history');
        }}
      >
        <HistoryIcon kind="history" /> Open history file
        <span aria-hidden="true">→</span>
      </a>
    </section>
  </div>
  <footer class="home-footer">
    <span
      role="button"
      tabindex="0"
      onclick={(event) => {
        if (event.ctrlKey || event.metaKey || event.detail === 0)
          openBuildDetails();
      }}
      onkeydown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openBuildDetails();
        }
      }}>{build.label}</span
    >
    {#if details}
      <Dialog title="Build information" onClose={() => (details = false)}>
        <p>Web <code>{build.frontend}</code></p>
        <p>Server <code>{build.backend}</code></p>
        <button onclick={copyRevisions}>Copy revisions</button>
        <button onclick={() => (details = false)}>Close</button>
        <p role="status">{copyStatus}</p>
      </Dialog>
    {/if}
  </footer>
</main>

<style>
  .history-entry {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--accent);
    font-weight: 650;
    text-decoration: none;
  }
  .history-entry span {
    margin-left: auto;
  }
  .history-entry:hover {
    text-decoration: underline;
  }

  .home-footer code {
    overflow-wrap: anywhere;
  }
  h2 + form {
    margin-top: 16px;
  }
  .alias-label {
    margin-top: 12px;
  }
  .alias-field {
    position: relative;
  }
  .alias-field input {
    padding-inline-end: 36px;
  }
  .alias-field .suggested {
    color: var(--muted);
  }
  .alias-field .icon {
    position: absolute;
    inset-inline-end: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--muted);
    pointer-events: none;
  }
  .entry .alias-hint {
    margin: 5px 0 0;
    font-size: 12px;
  }
</style>
