<script lang="ts">
  import { onMount } from 'svelte';
  import InviteDialog from './components/InviteDialog.svelte';
  import Shell from './components/Shell.svelte';
  import type { CreatedRoom } from './lib/contracts';
  import { parseRoute, roomPath } from './lib/route';
  import Home from './pages/Home.svelte';
  import Room from './pages/Room.svelte';

  let route = $state(parseRoute(location.pathname));
  let showRecordingNotice = $state(true);
  let createdInvite = $state<{ alias: string; secret: string }>();

  onMount(() => {
    const onPop = () => {
      createdInvite = undefined;
      showRecordingNotice = true;
      route = parseRoute(location.pathname);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });

  function navigate(path: string) {
    if (location.pathname === path && !location.search && !location.hash)
      return;
    createdInvite = undefined;
    showRecordingNotice = false;
    history.pushState(null, '', path);
    route = parseRoute(location.pathname);
  }

  function showCreated(room: CreatedRoom) {
    const path = roomPath(room.room.alias);
    if (!path) throw new Error('The server returned an invalid room alias.');
    navigate(path);
    createdInvite = { alias: room.room.alias, secret: room.reviewer_secret };
  }
</script>

{#if route.kind === 'room'}
  {#key route.alias}
    <Room
      alias={route.alias}
      {showRecordingNotice}
      onHome={() => navigate('/')}
    />
  {/key}
{:else}
  <Shell
    onHome={() => navigate('/')}
    label={route.kind === 'admin' ? 'admin' : undefined}
  >
    {#if route.kind === 'home'}
      <Home onNavigate={navigate} onCreated={showCreated} />
    {:else}
      <main class="route-message">
        {#if route.kind === 'admin'}
          <h1>Administration</h1>
          <p>Administration is unavailable.</p>
        {:else}
          <h1>Page not found</h1>
        {/if}
        <button type="button" onclick={() => navigate('/')}>Back to home</button
        >
      </main>
    {/if}
  </Shell>
{/if}

{#if createdInvite}
  <InviteDialog
    alias={createdInvite.alias}
    secret={createdInvite.secret}
    onClose={() => (createdInvite = undefined)}
  />
{/if}
