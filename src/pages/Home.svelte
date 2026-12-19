<script lang="ts">
  import { onMount } from 'svelte';
  import { getCapabilities, createRoom, type Capabilities } from '../lib/api';
  import { roomPath, normalizeAlias } from '../lib/route';
  let { onNavigate }: { onNavigate: (path: string) => void } = $props();
  let caps = $state<Capabilities | null>(null);
  let joinAlias = $state('');
  let customAlias = $state('');
  let message = $state('Loading server capabilities…');
  onMount(() => { getCapabilities().then((c) => { caps = c; message = 'Scaffold: room operations are not implemented.'; }).catch(() => { message = 'Backend unavailable. Local UI preview only.'; }); });
  function join() {
    const path = roomPath(joinAlias);
    if (!path) { message = 'Enter a valid room alias.'; return; }
    onNavigate(path);
  }
  async function create() {
    try { await createRoom(normalizeAlias(customAlias)); }
    catch (error) { message = error instanceof Error ? error.message : 'Request failed'; }
  }
</script>

<header><a class="brand" href="/">PotamPad</a><span class="tag">development scaffold</span></header>
<main class="home">
  <section class="card">
    <p class="eyebrow">COLLABORATIVE CODE EDITOR</p>
    <h1>Write. Collaborate. Review.</h1>
    <p class="muted">A room-based editor for interviews and learning. No accounts.</p>
    <form onsubmit={(e) => { e.preventDefault(); join(); }}>
      <label for="join">Room alias</label><input id="join" bind:value={joinAlias} placeholder="quiet-blue-hippo" />
      <button type="submit">Open room UI preview</button>
    </form>
    <div class="divider">or</div>
    <form onsubmit={(e) => { e.preventDefault(); void create(); }}>
      <label for="custom">Custom alias (optional)</label><input id="custom" bind:value={customAlias} disabled={!caps?.alias.allow_custom} placeholder="Automatically generated later" />
      <button class="secondary" type="submit" disabled={!caps}>Create room (API stub)</button>
    </form>
    <p class="notice" role="status">{message}</p>
  </section>
</main>
