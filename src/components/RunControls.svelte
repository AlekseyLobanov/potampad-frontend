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
{#if canStop}<button type="button" class="ghost" onclick={onStop}>Stop</button
  >{/if}
{#if showRun}
  <button type="button" class="run" {disabled} onclick={onRun}>
    <svg
      class="icon"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        d="M7 4.5a1 1 0 0 1 1.6-.8l11 7.5a1 1 0 0 1 0 1.6l-11 7.5a1 1 0 0 1-1.6-.8Z"
      />
    </svg>
    Run
  </button>
{/if}

<style>
  .run {
    min-height: 28px;
    padding: 4px 10px;
    color: var(--surface);
    background: var(--live);
    border-color: var(--live);
  }
  .run:hover:enabled {
    filter: brightness(0.9);
  }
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
