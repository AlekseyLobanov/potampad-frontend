<script lang="ts">
  import { onMount } from 'svelte';
  import AdminGroups from '../components/AdminGroups.svelte';
  import AdminRooms from '../components/AdminRooms.svelte';
  import AdminSettings from '../components/AdminSettings.svelte';
  import AdminTokens from '../components/AdminTokens.svelte';
  import { ApiError, getCapabilities } from '../lib/api';
  import { adminSession, login, logout } from '../lib/admin';
  import type { GroupActionState } from '../lib/groups';
  import type { CreatedRoom } from '../lib/contracts';

  let {
    onNavigate,
    onCreated,
  }: {
    onNavigate: (path: string) => void;
    onCreated: (room: CreatedRoom) => void;
  } = $props();
  let authenticated = $state(false);
  let checking = $state(true);
  let submitting = $state(false);
  let token = $state('');
  let error = $state('');
  let section = $state<'info' | 'rooms' | 'settings' | 'tokens' | 'groups'>(
    'info',
  );
  let roomsOpened = $state(false);
  let classroomAvailable = $state(false);
  let settingsOpened = $state(false);
  const lifetime = new AbortController();
  let groupActionLifetime = $state.raw(new AbortController());
  let groupActions = $state<Record<string, GroupActionState>>({});
  function clearGroupActions() {
    groupActionLifetime.abort();
    groupActionLifetime = new AbortController();
    groupActions = {};
  }

  onMount(() => {
    void adminSession(lifetime.signal)
      .then(async () => {
        authenticated = true;
        try {
          const capabilities = await getCapabilities(lifetime.signal);
          if (!lifetime.signal.aborted)
            classroomAvailable = capabilities.classroom_available === true;
        } catch {
          classroomAvailable = false;
        }
      })
      .catch((failure) => {
        if (
          !lifetime.signal.aborted &&
          (!(failure instanceof ApiError) || failure.status !== 401)
        ) {
          error = 'Administration is unavailable.';
        }
      })
      .finally(() => {
        checking = false;
      });
    return () => {
      lifetime.abort();
      groupActionLifetime.abort();
    };
  });

  async function authenticate(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || !token) return;
    const value = token;
    token = '';
    error = '';
    submitting = true;
    try {
      await login(value, lifetime.signal);
      if (!lifetime.signal.aborted) {
        authenticated = true;
        try {
          const capabilities = await getCapabilities(lifetime.signal);
          if (!lifetime.signal.aborted)
            classroomAvailable = capabilities.classroom_available === true;
        } catch {
          classroomAvailable = false;
        }
      }
    } catch (failure) {
      if (!lifetime.signal.aborted)
        error =
          failure instanceof ApiError && failure.status === 401
            ? 'The administration token was rejected.'
            : 'Administration sign-in is unavailable.';
    } finally {
      submitting = false;
    }
  }

  function expire() {
    clearGroupActions();
    authenticated = false;
    classroomAvailable = false;
    section = 'info';
    roomsOpened = false;
    settingsOpened = false;
    error = 'Sign in again to continue.';
  }

  async function signOut() {
    if (submitting) return;
    submitting = true;
    error = '';
    try {
      await logout(lifetime.signal);
      if (!lifetime.signal.aborted) {
        clearGroupActions();
        authenticated = false;
        classroomAvailable = false;
        section = 'info';
        roomsOpened = false;
        settingsOpened = false;
      }
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        if (failure instanceof ApiError && failure.status === 401) expire();
        else error = 'The session could not be signed out.';
      }
    } finally {
      submitting = false;
    }
  }
</script>

{#if checking}
  <main class="route-message">
    <h1>Administration</h1>
    <p role="status">Checking session…</p>
  </main>
{:else if !authenticated}
  <main class="route-message">
    <section class="entry admin-login">
      <h1>Administration</h1>
      <form onsubmit={(event) => void authenticate(event)}>
        <label for="admin-token">Administration token</label>
        <input
          id="admin-token"
          class="field"
          type="password"
          bind:value={token}
          autocomplete="off"
          required
        />
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        <button class="wide primary" type="submit" disabled={submitting}
          >Sign in</button
        >
      </form>
    </section>
  </main>
{:else}
  <main class="admin-layout">
    <div class="admin-title">
      <h1>Administration</h1>
      <span class="spacer"></span><button
        type="button"
        disabled={submitting}
        onclick={() => void signOut()}>Sign out</button
      >
    </div>
    {#if error}<p role="alert">{error}</p>{/if}
    <nav class="admin-tabs" aria-label="Administration">
      <button
        type="button"
        aria-current={section === 'info' ? 'page' : undefined}
        aria-controls="admin-info"
        onclick={() => (section = 'info')}>Info</button
      >
      <button
        type="button"
        aria-current={section === 'rooms' ? 'page' : undefined}
        aria-controls="admin-rooms"
        onclick={() => {
          roomsOpened = true;
          section = 'rooms';
        }}>Rooms</button
      >
      <button
        type="button"
        aria-current={section === 'settings' ? 'page' : undefined}
        aria-controls="admin-settings"
        onclick={() => {
          settingsOpened = true;
          section = 'settings';
        }}>Settings</button
      >
      <button
        type="button"
        aria-current={section === 'tokens' ? 'page' : undefined}
        aria-controls="admin-tokens"
        onclick={() => (section = 'tokens')}>API Tokens</button
      >
      {#if classroomAvailable}<button
          type="button"
          aria-current={section === 'groups' ? 'page' : undefined}
          aria-controls="admin-groups"
          onclick={() => (section = 'groups')}>Room Groups</button
        >{/if}
    </nav>
    {#if section === 'info' && !submitting}<div id="admin-info">
        {#await import('../components/AdminInfo.svelte')}
          <p role="status">Loading dashboard…</p>
        {:then { default: AdminInfo }}
          <AdminInfo onExpired={expire} />
        {:catch}
          <p role="alert">
            The dashboard could not be loaded. Reload the page to retry.
          </p>
        {/await}
      </div>{/if}
    <div id="admin-rooms" hidden={section !== 'rooms'}>
      {#if roomsOpened}<AdminRooms
          {onNavigate}
          {onCreated}
          onExpired={expire}
          {classroomAvailable}
          onManageClassroom={() => (section = 'groups')}
        />{/if}
    </div>
    {#if section === 'groups' && classroomAvailable}<div id="admin-groups">
        <AdminGroups
          onExpired={expire}
          signingOut={submitting}
          bind:actions={groupActions}
          actionSignal={groupActionLifetime.signal}
        />
      </div>{/if}
    <div id="admin-settings" hidden={section !== 'settings'}>
      {#if settingsOpened}
        <AdminSettings onExpired={expire} />
      {/if}
    </div>
    {#if section === 'tokens'}
      <div id="admin-tokens">
        <AdminTokens onExpired={expire} signingOut={submitting} />
      </div>
    {/if}
  </main>
{/if}

<style>
  .admin-login {
    width: min(390px, calc(100vw - 48px));
    text-align: left;
  }
  .admin-login h1 {
    margin-top: 0;
  }
  .admin-layout {
    flex: 1;
    min-height: 0;
    overflow: auto;
    width: 100%;
    box-sizing: border-box;
    padding: 36px;
  }
  #admin-settings,
  #admin-tokens {
    max-width: 1240px;
  }
  .admin-title {
    display: flex;
    gap: 12px;
    align-items: center;
    margin-bottom: 22px;
  }
  .admin-title h1 {
    margin: 0;
    font-size: 29px;
    letter-spacing: -1px;
  }
  .admin-tabs {
    display: flex;
    gap: 20px;
    flex-wrap: wrap;
    margin-bottom: 20px;
    border-bottom: 1px solid var(--border);
  }
  .admin-tabs button {
    padding: 8px 0;
    border: 0;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    background: transparent;
  }
  .admin-tabs button[aria-current] {
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 650;
  }
  @media (max-width: 980px) {
    .admin-layout {
      padding: 24px;
    }
  }
  @media (max-width: 650px) {
    .admin-layout {
      padding: 16px 12px;
    }
  }
</style>
