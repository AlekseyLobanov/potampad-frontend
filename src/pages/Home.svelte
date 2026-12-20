<script lang="ts">
  import { onMount } from 'svelte';
  import {
    ApiError,
    createRoom,
    getCapabilities,
    type Capabilities,
  } from '../lib/api';
  import type { CreatedRoom } from '../lib/contracts';
  import { parseInvite } from '../lib/links';
  import { normalizeAlias, roomPath } from '../lib/route';
  import { enterRoom } from '../lib/session';

  const frontendHash = import.meta.env.VITE_FRONTEND_BUILD_HASH || 'unknown';
  const backendHash = import.meta.env.VITE_BACKEND_BUILD_HASH || 'unknown';

  let {
    onNavigate,
    onCreated,
  }: {
    onNavigate: (path: string) => void;
    onCreated: (room: CreatedRoom) => void;
  } = $props();
  let caps = $state<Capabilities>();
  let inviteInput = $state('');
  let customAlias = $state('');
  let joinError = $state('');
  let createError = $state('');
  let loading = $state(true);
  let joining = $state(false);
  let creating = $state(false);
  const lifetime = new AbortController();
  const canCreate = $derived(
    caps?.room_operations_available === true &&
      caps.public_creation_enabled === true,
  );

  onMount(() => {
    void getCapabilities(lifetime.signal)
      .then((value) => {
        caps = value;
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

  async function join(event: SubmitEvent) {
    event.preventDefault();
    if (joining || creating) return;
    joining = true;
    joinError = '';
    const entry = inviteInput;
    if (entry.includes('#')) inviteInput = '';
    try {
      const invite = parseInvite(entry, location.origin);
      if (invite.secret !== undefined)
        await enterRoom(invite.alias, invite.secret, lifetime.signal);
      if (!lifetime.signal.aborted) onNavigate(`/r/${invite.alias}`);
    } catch (error) {
      if (lifetime.signal.aborted) return;
      if (error instanceof ApiError) {
        joinError =
          error.code === 'invalid_reviewer_secret'
            ? 'The reviewer link is invalid.'
            : 'The room could not be opened.';
      } else {
        joinError =
          error instanceof Error
            ? error.message
            : 'The room could not be opened.';
      }
    } finally {
      joining = false;
    }
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (!canCreate || !caps || joining || creating) return;
    const alias = caps.alias.allow_custom ? normalizeAlias(customAlias) : '';
    if (
      alias &&
      (!roomPath(alias) ||
        alias.length < caps.alias.min_length ||
        alias.length > caps.alias.max_length)
    ) {
      createError = `Use ${caps.alias.min_length}–${caps.alias.max_length} characters: letters, numbers and single hyphens.`;
      return;
    }
    creating = true;
    createError = '';
    try {
      const room = await createRoom(alias, lifetime.signal);
      if (!lifetime.signal.aborted) onCreated(room);
    } catch (error) {
      if (lifetime.signal.aborted) return;
      if (error instanceof ApiError && error.code === 'alias_taken')
        createError = 'This room alias is already in use.';
      else if (error instanceof ApiError && error.status === 403) {
        createError = 'Public room creation is disabled.';
        caps = { ...caps, public_creation_enabled: false };
      } else createError = 'The room could not be created.';
    } finally {
      creating = false;
    }
  }
</script>

<main class="home">
  <div class="home-inner">
    <section class="hero">
      <h1>A shared space for code.</h1>
      <p>Open a room, send a link, and write together.</p>
    </section>
    <section class="entry">
      <h2>Join a room</h2>
      <p>Enter a room alias or a link to open the shared editor.</p>
      <form onsubmit={(event) => void join(event)}>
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
        <button
          class="primary wide"
          type="submit"
          disabled={joining || creating}
          >{joining ? 'Joining…' : 'Join room'}
          <span aria-hidden="true">→</span></button
        >
      </form>
      <hr />
      <h2>Create a room</h2>
      <p>Use a generated alias or choose your own.</p>
      <form onsubmit={(event) => void create(event)}>
        {#if caps?.alias.allow_custom}
          <label for="custom">New alias (optional)</label>
          <input
            id="custom"
            class="field"
            bind:value={customAlias}
            disabled={!canCreate}
            autocomplete="off"
          />
        {/if}
        <button
          class="wide"
          type="submit"
          disabled={!canCreate || creating || joining}
          >{creating ? 'Creating…' : 'Create room'}
          <span aria-hidden="true">→</span></button
        >
      </form>
      {#if createError}
        <p class="error" role="alert">{createError}</p>
      {:else if loading}
        <p class="notice" role="status">Loading server capabilities…</p>
      {:else if caps?.public_creation_enabled === false}
        <p class="notice">Public room creation is disabled.</p>
      {:else if !canCreate}
        <p class="notice">Room creation is unavailable.</p>
      {/if}
      <p class="notice">
        Changes are recorded. Reviewers can replay and export the room history.
      </p>
    </section>
  </div>
  <footer class="home-footer">PotamPad · {frontendHash}-{backendHash}</footer>
</main>
