<script lang="ts">
  import Editor from '../components/Editor.svelte';
  let { alias, onHome }: { alias: string; onHome: () => void } = $props();
  let lines = $state(0);
  let chars = $state(0);
  let showHistory = $state(false);
  let status = $state('Local preview · not saved');
  async function copyLink() {
    try { await navigator.clipboard.writeText(`${window.location.origin}/r/${alias}`); status = 'Preview link copied · not a real room'; }
    catch { status = 'Clipboard unavailable'; }
  }
</script>

<div class="workspace">
  <header><button class="text-button brand" onclick={onHome}>PotamPad</button><span class="muted">/ {alias}</span><span class="spacer"></span><button class="secondary" onclick={copyLink}>Copy link</button><button class="secondary" onclick={() => (showHistory = !showHistory)}>History layout</button></header>
  <div class="warning">Local UI preview. No room, reviewer authentication, synchronization, or persistence is active.</div>
  <div class="work-area">
    <Editor onChange={(text, count) => { chars = [...text].length; lines = count; }} />
    {#if showHistory}
      <aside><div class="panel-title"><h2>History</h2><button class="text-button" onclick={() => (showHistory = false)}>×</button></div><p class="muted">Reviewer-only panel placeholder. No historical data.</p><div class="chart-placeholder">Timeline · code size / activity</div><button disabled>Export JSON</button><button disabled>Close room</button></aside>
    {/if}
  </div>
  <footer><span>Python (preview)</span><span>{lines} lines</span><span>{chars} chars</span><span class="spacer"></span><span>{status}</span><span>Presence unavailable</span></footer>
</div>
