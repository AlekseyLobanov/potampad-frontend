<script lang="ts">
  import { onMount } from 'svelte';
  import { getCapabilities, createRoom, type Capabilities } from '../lib/api';
  import { roomPath, normalizeAlias } from '../lib/route';

  let { onNavigate }: {onNavigate: (path: string) => void} = $props();
  let caps = $state<Capabilities | null>(null);
  let joinAlias = $state('');
  let customAlias = $state('');
  let joinError = $state('');
  let message = $state('Loading server capabilities…');

  onMount(() => {
    getCapabilities().then((capabilities) => {
      caps = capabilities;
      message = '';
    }).catch(() => { message = 'Room creation is unavailable.'; });
  });

  function join(event: SubmitEvent) {
    event.preventDefault();
    const path = roomPath(joinAlias);
    if (!path) { joinError = 'Enter a valid room alias.'; return; }
    onNavigate(path);
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    try { await createRoom(normalizeAlias(customAlias)); }
    catch (error) { message = error instanceof Error ? error.message : 'Request failed'; }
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
      <p>Enter an existing alias to open the shared editor.</p>
      <form onsubmit={join}>
        <label for="join">Room alias</label>
        <input id="join" class="field" bind:value={joinAlias} placeholder="amber-river" autocomplete="off" required />
        {#if joinError}<p class="error" role="alert">{joinError}</p>{/if}
        <button class="primary wide" type="submit">Join room <span aria-hidden="true">→</span></button>
      </form>
      <hr />
      <h2>Create a room</h2>
      <p>Use a generated alias or choose your own.</p>
      <form onsubmit={create}>
        <label for="custom">New alias (optional)</label>
        <input id="custom" class="field" bind:value={customAlias} disabled={!caps?.alias.allow_custom} />
        <button class="wide" type="submit" disabled={!caps}>Create room <span aria-hidden="true">→</span></button>
      </form>
      {#if message}<p class="notice" role="status">{message}</p>{/if}
    </section>
  </div>
  <footer class="home-footer">PotamPad · self-hosted</footer>
</main>
