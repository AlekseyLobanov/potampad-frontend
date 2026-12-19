<script lang="ts">
  import { onMount } from 'svelte';
  import Home from './pages/Home.svelte';
  import Room from './pages/Room.svelte';
  import { readRoom } from './lib/route';
  let alias = $state(readRoom(window.location.pathname));
  onMount(() => {
    const onPop = () => { alias = readRoom(window.location.pathname); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });
  function navigate(path: string) {
    history.pushState({}, '', path);
    alias = readRoom(path);
  }
</script>

{#if alias}
  {#key alias}<Room {alias} onHome={() => navigate('/')} />{/key}
{:else}
  <Home onNavigate={navigate} />
{/if}
