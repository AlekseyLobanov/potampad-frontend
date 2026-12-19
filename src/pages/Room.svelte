<script lang="ts">
  import Dialog from '../components/Dialog.svelte';
  import Editor from '../components/Editor.svelte';
  import Menu from '../components/Menu.svelte';
  import Shell from '../components/Shell.svelte';

  let { alias, onHome }: {alias: string; onHome: () => void} = $props();
  let lines = $state(1);
  let chars = $state(0);
  let showLink = $state(false);
  let status = $state('Local preview');
  const link = $derived(new URL(`/r/${alias}`, location.origin).href);

  async function copyLink(close: () => void) {
    close();
    try {
      await navigator.clipboard.writeText(link);
      status = 'Participant link copied';
    } catch { showLink = true; }
  }
</script>

<Shell label={alias} {onHome}>
  {#snippet actions()}
    <Menu label="Room actions">
      {#snippet items(close)}
        <button class="ghost" type="button" onclick={() => void copyLink(close)}>Copy participant link</button>
        <button class="ghost" type="button" onclick={() => { close(); showLink = true; }}>Show participant link</button>
      {/snippet}
    </Menu>
  {/snippet}
  <main class="work">
    <div class="editor-column">
      <div class="editor-head">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" /></svg>
        <span>main.py</span>
      </div>
      <Editor onChange={(text, count) => { chars = [...text].length; lines = count; }} />
      <footer class="status">
        <span aria-live="polite">{status}</span><span class="spacer"></span>
        <span>{lines} {lines === 1 ? 'line' : 'lines'}</span><span>{chars} chars</span><span>UTF-8</span><span>Python</span>
      </footer>
    </div>
  </main>
  {#if showLink}
    <Dialog title="Participant link" onClose={() => (showLink = false)}>
      <input class="field" aria-label="Participant link" value={link} readonly onfocus={(event) => event.currentTarget.select()} />
      <form class="dialog-actions" method="dialog"><button type="submit">Done</button></form>
    </Dialog>
  {/if}
</Shell>
