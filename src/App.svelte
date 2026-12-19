<script lang="ts">
  import { onMount } from 'svelte';
  import Shell from './components/Shell.svelte';
  import Home from './pages/Home.svelte';
  import Room from './pages/Room.svelte';
  import { parseRoute } from './lib/route';

  let route = $state(parseRoute(location.pathname));
  onMount(() => {
    const onPop = () => { route = parseRoute(location.pathname); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });

  function navigate(path: string) {
    if (location.pathname === path && !location.search && !location.hash) return;
    history.pushState(null, '', path);
    route = parseRoute(location.pathname);
  }
</script>

{#if route.kind === 'room'}
  {#key route.alias}<Room alias={route.alias} onHome={() => navigate('/')} />{/key}
{:else}
  <Shell onHome={() => navigate('/')} label={route.kind === 'admin' ? 'admin' : undefined}>
    {#if route.kind === 'home'}
      <Home onNavigate={navigate} />
    {:else}
      <main class="route-message">
        {#if route.kind === 'admin'}
          <h1>Administration</h1>
          <p>Administration is unavailable.</p>
        {:else}
          <h1>Page not found</h1>
        {/if}
        <button type="button" onclick={() => navigate('/')}>Back to home</button>
      </main>
    {/if}
  </Shell>
{/if}
