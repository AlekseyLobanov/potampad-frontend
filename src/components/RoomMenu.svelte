<script lang="ts">
  import type { Snippet } from 'svelte';
  import Menu from './Menu.svelte';

  let {
    actions,
    canClose,
    onEnd,
  }: { actions: Snippet<[() => void]>; canClose: boolean; onEnd: () => void } =
    $props();
</script>

<Menu label="Room actions">
  {#snippet items(close)}
    {@render actions(close)}
    {#if canClose}
      <button
        type="button"
        class="ghost danger"
        onclick={() => {
          close();
          onEnd();
        }}>End room</button
      >
    {/if}
  {/snippet}
</Menu>

<style>
  .danger {
    color: var(--danger);
  }
</style>
