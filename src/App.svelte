<script lang="ts">
  import { onMount } from 'svelte';
  import InviteDialog from './components/InviteDialog.svelte';
  import Shell from './components/Shell.svelte';
  import type { CreatedRoom } from './lib/contracts';
  import { parseRoute, roomPath } from './lib/route';
  import Home from './pages/Home.svelte';
  import Admin from './pages/Admin.svelte';
  import Room from './pages/Room.svelte';

  let route = $state(parseRoute(location.pathname));
  function readGroupKey() {
    if (parseRoute(location.pathname).kind !== 'groupReview') return undefined;
    const key =
      new URLSearchParams(location.hash.slice(1)).get('key') ?? undefined;
    if (location.hash)
      history.replaceState(history.state, '', location.pathname);
    return key;
  }
  let groupReviewKey = $state(readGroupKey());
  let roomView = $state<ReturnType<typeof Room>>();
  let reviewerSecret = $state<string>();
  let createdInvite = $state<{ alias: string; secret: string }>();
  const positionKey = 'potampadPosition';
  let position = history.state?.[positionKey] ?? 0;
  let restoring = false;

  function mayLeave(next: ReturnType<typeof parseRoute>) {
    return (
      route.kind !== 'room' ||
      (next.kind === 'room' && next.alias === route.alias) ||
      !roomView?.hasUnconfirmedEdits() ||
      window.confirm('Leave this room? Unconfirmed edits will be lost.')
    );
  }

  onMount(() => {
    history.replaceState({ ...history.state, [positionKey]: position }, '');
    const onPop = (event: PopStateEvent) => {
      if (restoring) {
        restoring = false;
        return;
      }
      const next = parseRoute(location.pathname);
      const target = event.state?.[positionKey];
      if (!mayLeave(next)) {
        if (typeof target === 'number' && target !== position) {
          restoring = true;
          history.go(position - target);
        } else if (route.kind === 'room') {
          history.pushState(
            { [positionKey]: position },
            '',
            roomPath(route.alias),
          );
        }
        return;
      }
      if (typeof target === 'number') position = target;
      else
        history.replaceState(
          { ...history.state, [positionKey]: ++position },
          '',
        );
      createdInvite = undefined;
      reviewerSecret = undefined;
      groupReviewKey = readGroupKey();
      route = next;
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });

  function navigate(path: string, secret: string | undefined = undefined) {
    if (location.pathname === path && !location.search && !location.hash)
      return;
    const next = parseRoute(path);
    if (!mayLeave(next)) return;
    createdInvite = undefined;
    reviewerSecret = secret;
    groupReviewKey = undefined;
    history.pushState({ [positionKey]: ++position }, '', path);
    route = next;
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
      bind:this={roomView}
      alias={route.alias}
      bind:initialReviewerSecret={reviewerSecret}
      onHome={() => navigate('/')}
    />
  {/key}
{:else if route.kind === 'history'}
  {#await import('./pages/History.svelte')}
    <p role="status">Loading history viewer…</p>
  {:then { default: History }}
    <History onHome={() => navigate('/')} />
  {:catch}<p role="alert">History viewer could not be loaded.</p>{/await}
{:else if route.kind === 'groupReview'}
  {#key `${route.admin}:${route.id}`}
    {#await import('./pages/GroupReview.svelte')}
      <p role="status">Loading group review…</p>
    {:then { default: GroupReview }}
      <GroupReview
        id={route.id}
        admin={route.admin}
        roomID={route.roomID}
        bind:initialKey={groupReviewKey}
        onNavigate={navigate}
      />
    {:catch}<p role="alert">Group review could not be loaded.</p>{/await}
  {/key}
{:else}
  <Shell
    onHome={() => navigate('/')}
    label={route.kind === 'admin' ? 'admin' : undefined}
  >
    {#if route.kind === 'home'}
      <Home onNavigate={navigate} onCreated={showCreated} />
    {:else if route.kind === 'admin'}
      <Admin onNavigate={navigate} onCreated={showCreated} />
    {:else}
      <main class="route-message">
        <h1>Page not found</h1>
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
    managementAccess
    onClose={() => (createdInvite = undefined)}
  />
{/if}
