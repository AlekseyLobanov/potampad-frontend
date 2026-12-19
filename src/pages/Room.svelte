<script lang="ts">
  import { onMount } from 'svelte';
  import Dialog from '../components/Dialog.svelte';
  import Editor from '../components/Editor.svelte';
  import Menu from '../components/Menu.svelte';
  import Shell from '../components/Shell.svelte';
  import { ApiError } from '../lib/api';
  import type { Bootstrap } from '../lib/contracts';
  import { bootstrap, enterRoom } from '../lib/session';

  let { alias, onHome }: { alias: string; onHome: () => void } = $props();
  let lines = $state(1);
  let chars = $state(0);
  let showLink = $state(false);
  let room = $state<Bootstrap>();
  let error = $state('');
  let status = $state('Loading room…');
  const link = $derived(new URL(`/r/${alias}`, location.origin).href);

  onMount(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function open() {
      try {
        await enterRoom(alias, undefined, signal);
        const result = await bootstrap(alias, signal);
        if (signal.aborted) return;
        room = result;
        status =
          result.room.status === 'closed'
            ? 'Closed'
            : 'Synchronization unavailable';
      } catch (failure) {
        if (signal.aborted) return;
        error =
          failure instanceof ApiError && failure.code === 'room_closed'
            ? 'This room has ended.'
            : 'The room could not be opened.';
      }
    }
    void open();
    return () => controller.abort();
  });

  async function copyLink(close: () => void) {
    close();
    try {
      await navigator.clipboard.writeText(link);
      status = 'Participant link copied';
    } catch {
      showLink = true;
    }
  }
</script>

<Shell label={alias} {onHome}>
  {#snippet actions()}
    {#if room}
      <Menu label="Room actions">
        {#snippet items(close)}
          <button
            class="ghost"
            type="button"
            onclick={() => void copyLink(close)}>Copy participant link</button
          >
          <button
            class="ghost"
            type="button"
            onclick={() => {
              close();
              showLink = true;
            }}>Show participant link</button
          >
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
        <Editor
          text={room.document.text}
          language={room.document.language}
          onChange={(text, count) => {
            chars = [...text].length;
            lines = count;
          }}
        />
        <footer class="status">
          <span aria-live="polite">{status}</span><span class="spacer"></span>
          <span>{lines} {lines === 1 ? 'line' : 'lines'}</span><span
            >{chars} chars</span
          ><span>UTF-8</span><span>{room.document.language}</span>
        </footer>
      </div>
    </main>
  {:else}
    <main class="route-message" aria-live="polite">
      <h1>{error || status}</h1>
      {#if error}<button type="button" onclick={onHome}>Back to home</button
        >{/if}
    </main>
  {/if}
  {#if showLink}
    <Dialog title="Participant link" onClose={() => (showLink = false)}>
      <input
        class="field"
        aria-label="Participant link"
        value={link}
        readonly
        onfocus={(event) => event.currentTarget.select()}
      />
      <form class="dialog-actions" method="dialog">
        <button type="submit">Done</button>
      </form>
    </Dialog>
  {/if}
</Shell>
