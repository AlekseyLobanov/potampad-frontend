<script lang="ts">
  import type { Snippet } from 'svelte';
  let { label, items }: { label: string; items: Snippet<[() => void]> } =
    $props();
  const popupID = $props.id();
  let trigger: HTMLButtonElement;
  let popup: HTMLDivElement;

  function close() {
    popup.hidePopover();
    trigger.focus();
  }
</script>

<button
  bind:this={trigger}
  class="ghost icon-button"
  type="button"
  aria-label={label}
  popovertarget={popupID}
>
  <svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
    ><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle
      cx="19"
      cy="12"
      r="1.8"
    /></svg
  >
</button>
<div bind:this={popup} id={popupID} popover="auto" aria-label={label}>
  {@render items(close)}
</div>

<style>
  [popover] {
    inset: calc(var(--header-height) - 2px) 15px auto auto;
    margin: 0;
    width: min(218px, calc(100% - 30px));
    padding: 10px;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 10px 38px #0002;
  }
  [popover] :global(button) {
    width: 100%;
    justify-content: flex-start;
  }
</style>
