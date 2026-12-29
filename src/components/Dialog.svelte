<script lang="ts">
  import { onMount, type Snippet } from 'svelte';

  let {
    title,
    onClose,
    children,
    wide = false,
  }: {
    title: string;
    onClose: () => void;
    children: Snippet;
    wide?: boolean;
  } = $props();
  const titleID = $props.id();
  let element: HTMLDialogElement;

  onMount(() => {
    const trigger = document.activeElement;
    const close = () => onClose();
    element.addEventListener('close', close);
    element.showModal();
    return () => {
      element.removeEventListener('close', close);
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  });
</script>

<dialog bind:this={element} aria-labelledby={titleID} class:wide-dialog={wide}>
  <h2 id={titleID}>{title}</h2>
  {@render children()}
</dialog>

<style>
  dialog {
    width: min(510px, calc(100% - 40px));
    padding: 23px;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: calc(var(--radius) + 3px);
    box-shadow: 0 18px 70px #0003;
  }
  dialog::backdrop {
    background: #10151a75;
  }
  .wide-dialog {
    width: min(760px, calc(100% - 24px));
  }
  h2 {
    margin: 0 0 12px;
    font-size: 19px;
    letter-spacing: -0.4px;
  }
</style>
