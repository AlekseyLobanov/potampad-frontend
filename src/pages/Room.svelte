<script lang="ts">
  import { onMount } from 'svelte';
  import Dialog from '../components/Dialog.svelte';
  import Editor from '../components/Editor.svelte';
  import Menu from '../components/Menu.svelte';
  import ReviewerAccess from '../components/ReviewerAccess.svelte';
  import Shell from '../components/Shell.svelte';
  import { ApiError, request, roomEndpoint } from '../lib/api';
  import type { Bootstrap, RoomPolicy, Session } from '../lib/contracts';
  import { issueReviewerLink, participantURL } from '../lib/links';
  import { bootstrap, enterRoom, takeReviewerFragment } from '../lib/session';

  let {
    alias,
    showRecordingNotice,
    onHome,
  }: {
    alias: string;
    showRecordingNotice: boolean;
    onHome: () => void;
  } = $props();
  let lines = $state(1);
  let chars = $state(0);
  let share = $state<{ title: string; url: string }>();
  let showAccess = $state(false);
  let dismissNotice = $state(false);
  let issuing = $state(false);
  let room = $state.raw<Bootstrap>();
  let role = $state<Session['role']>();
  let error = $state('');
  let canTryReviewer = $state(false);
  let copyStatus = $state('');
  const lifetime = new AbortController();

  function roomError(failure: unknown) {
    if (failure instanceof ApiError) {
      switch (failure.code) {
        case 'room_closed':
          return 'This room has ended.';
        case 'invalid_reviewer_secret':
          return 'The reviewer secret is invalid.';
        case 'room_not_found':
          return 'This room could not be found.';
      }
    }
    return 'The room could not be opened.';
  }

  onMount(() => {
    const { signal } = lifetime;
    async function open() {
      try {
        const session = await enterRoom(alias, undefined, signal);
        const result = await bootstrap(alias, signal);
        if (signal.aborted) return;
        role = session.role;
        room = result;
      } catch (failure) {
        if (!signal.aborted) {
          error = roomError(failure);
          canTryReviewer =
            failure instanceof ApiError &&
            ['room_closed', 'invalid_reviewer_secret'].includes(failure.code);
        }
      }
    }
    let pending = open();
    function onHashChange() {
      const secret = takeReviewerFragment(alias);
      if (secret === undefined) return;
      pending = pending
        .then(async () => {
          if (!signal.aborted) await upgrade(secret, signal);
        })
        .catch((failure) => {
          if (signal.aborted) return;
          if (room) copyStatus = failure.message;
          else {
            error = failure.message;
            canTryReviewer = true;
          }
        });
    }
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      lifetime.abort();
    };
  });

  async function upgrade(secret: string, signal: AbortSignal) {
    try {
      const session = await enterRoom(alias, secret, signal);
      const current = room;
      const next = current
        ? {
            ...current,
            rights: session.rights,
            settings: await request<RoomPolicy>(
              `${roomEndpoint(alias)}/settings`,
              { signal },
            ),
          }
        : await bootstrap(alias, signal);
      if (signal.aborted || lifetime.signal.aborted) return;
      role = session.role;
      room = next;
      error = '';
      canTryReviewer = false;
    } catch (failure) {
      throw new Error(roomError(failure));
    }
  }

  async function copy(title: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      if (!lifetime.signal.aborted) copyStatus = `${title} copied`;
    } catch {
      if (!lifetime.signal.aborted) share = { title, url };
    }
  }

  async function copyReviewerLink(close: () => void) {
    close();
    if (issuing || !room?.rights.can_issue_reviewer_link) return;
    issuing = true;
    try {
      const url = await issueReviewerLink(alias, lifetime.signal);
      if (!lifetime.signal.aborted) await copy('Reviewer link', url);
    } catch {
      if (!lifetime.signal.aborted) copyStatus = 'Reviewer link unavailable';
    } finally {
      issuing = false;
    }
  }
</script>

<Shell label={alias} {onHome}>
  {#snippet beforeTheme()}
    {#if role === 'participant' || canTryReviewer}
      <button
        class="ghost icon-button"
        type="button"
        aria-label="Reviewer access"
        onclick={() => (showAccess = true)}
      >
        <svg
          class="icon"
          viewBox="0 0 24 24"
          stroke="currentColor"
          stroke-width="1.7"
          fill="none"
          aria-hidden="true"
          ><rect x="5" y="10" width="14" height="11" rx="2" /><path
            d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"
          /></svg
        >
      </button>
    {/if}
  {/snippet}
  {#snippet actions()}
    {#if room}
      <Menu label="Room actions">
        {#snippet items(close)}
          <button
            class="ghost"
            type="button"
            onclick={() => {
              close();
              void copy('Participant link', participantURL(alias));
            }}>Copy participant link</button
          >
          {#if room?.rights.can_issue_reviewer_link}
            <button
              class="ghost"
              type="button"
              disabled={issuing}
              onclick={() => void copyReviewerLink(close)}
              >Copy reviewer link</button
            >
          {/if}
        {/snippet}
      </Menu>
    {/if}
  {/snippet}
  {#if room}
    <main class="work">
      <div class="editor-column">
        <div class="editor-head">
          <svg
            class="icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            aria-hidden="true"
            ><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" /></svg
          >
          <span
            >{room.document.language === 'python'
              ? 'main.py'
              : 'document'}</span
          >
        </div>
        {#if showRecordingNotice && !dismissNotice && room.room.status === 'open'}
          <div class="recording-notice">
            <span
              >Changes are recorded. Reviewers can replay and export the room
              history.</span
            >
            <button
              class="ghost"
              type="button"
              onclick={() => (dismissNotice = true)}>Dismiss</button
            >
          </div>
        {/if}
        <Editor
          text={room.document.text}
          language={room.document.language}
          onChange={(text, count) => {
            chars = [...text].length;
            lines = count;
          }}
        />
        <footer class="status">
          <span aria-live="polite"
            >{copyStatus ||
              (room.room.status === 'closed'
                ? 'Closed'
                : 'Synchronization unavailable')}</span
          ><span class="spacer"></span>
          <span>{lines} {lines === 1 ? 'line' : 'lines'}</span><span
            >{chars} chars</span
          ><span>UTF-8</span><span>{room.document.language}</span>
        </footer>
      </div>
    </main>
  {:else}
    <main class="route-message" aria-live="polite">
      <h1>{error || 'Loading room…'}</h1>
      {#if error}<button type="button" onclick={onHome}>Back to home</button
        >{/if}
    </main>
  {/if}
  {#if share}
    <Dialog title={share.title} onClose={() => (share = undefined)}>
      <input
        class="field"
        aria-label={share.title}
        value={share.url}
        readonly
        onfocus={(event) => event.currentTarget.select()}
      />
      <form class="dialog-actions" method="dialog">
        <button type="submit">Done</button>
      </form>
    </Dialog>
  {/if}
  {#if showAccess}
    <ReviewerAccess onClose={() => (showAccess = false)} onSubmit={upgrade} />
  {/if}
</Shell>

<style>
  .recording-notice {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 4px 13px;
    font-size: 12px;
    color: var(--accent);
    background: var(--accent-soft);
    border-bottom: 1px solid var(--border);
  }
</style>
