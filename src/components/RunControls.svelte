<script lang="ts">
  let {
    go,
    showRun,
    disabled,
    canStop,
    onRun,
    onStop,
  }: {
    go: boolean;
    showRun: boolean;
    disabled: boolean;
    canStop: boolean;
    onRun: () => void;
    onStop: () => void;
  } = $props();

  let wrapper = $state<HTMLDivElement>();
  let show = $state(false);
  const tooltipID = $props.id();

  function outside(event: MouseEvent) {
    if (
      show &&
      event.target instanceof Node &&
      !wrapper?.contains(event.target)
    )
      show = false;
  }
</script>

<svelte:window
  onclick={outside}
  onkeydown={(event) => {
    if (event.key === 'Escape') show = false;
  }}
/>

{#if go}
  <div class="go-notice" bind:this={wrapper}>
    <button
      type="button"
      class="ghost compatibility"
      aria-label="Go compatibility"
      aria-describedby={tooltipID}
      aria-expanded={show}
      onmouseenter={() => (show = true)}
      onmouseleave={() => (show = false)}
      onfocus={() => (show = true)}
      onblur={() => (show = false)}
      onclick={() => (show = true)}>ⓘ</button
    >
    {#if show}
      <span class="go-tooltip" role="tooltip" id={tooltipID}
        >Go runs with Yaegi. Some Go features and packages are unsupported.</span
      >
    {/if}
  </div>
{/if}
{#if showRun}<button type="button" class="ghost" {disabled} onclick={onRun}
    >Run</button
  >{/if}
{#if canStop}<button type="button" class="ghost" onclick={onStop}>Stop</button
  >{/if}

<style>
  .go-notice {
    position: relative;
    display: inline-flex;
  }
  .compatibility {
    color: var(--warn);
  }
  .go-tooltip {
    position: absolute;
    z-index: 4;
    inset-block-start: 100%;
    inset-inline-end: 0;
    width: max-content;
    max-width: min(230px, 70vw);
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px;
    white-space: normal;
  }
</style>
