<script lang="ts">
  let { kind }: { kind: string } = $props();
</script>

<svg
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.75"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if kind === 'history'}
    <path d="M3 11a9 9 0 1 1 2.6 7M3 4v7h7m2-4v5l4 2" />
  {:else if kind === 'verified' || kind === 'unsigned' || kind === 'unknown-key'}
    <path d="M12 2l9 4v5c0 6-4 9-9 11-5-2-9-5-9-11V6z" />
    {#if kind === 'verified'}
      <path d="m8 12 3 3 5-6" />
    {:else if kind === 'unknown-key'}
      <path d="M9 9a3 3 0 1 1 3.8 2.9c-.5.2-.8.6-.8 1.1v1" />
      <path d="M12 17h.01" />
    {:else}
      <path d="M9 12h6" />
    {/if}
  {:else if kind === 'invalid'}
    <path d="M12 3 2 21h20L12 3z M12 9v5m0 3v1" />
  {:else if kind === 'previous'}
    <path d="M5 5v14m14-14L8 12l11 7z" />
  {:else if kind === 'next'}
    <path d="M19 5v14M5 5l11 7-11 7z" />
  {:else if kind === 'download'}
    <path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" />
  {:else if kind === 'settings'}
    <path
      d="M9 3h6l.5 3 2 .9 2.5-1.6 3 5-2.5 1.7v2l2.5 1.7-3 5-2.5-1.6-2 .9-.5 3H9l-.5-3-2-.9L4 20.7l-3-5L3.5 14v-2L1 10.3l3-5 2.5 1.6 2-.9z"
      transform="translate(1 0) scale(.91)"
    /><circle cx="12" cy="12" r="3" />
  {:else if kind === 'run'}
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <path d="M9 8v8l7-4z" />
  {:else if kind === 'play'}
    <path d="M7 4v16l13-8z" />
  {:else if kind === 'note' || kind === 'add-note'}
    <path d="M4 3h16v13l-5 5H4z M15 21v-5h5" />
    {#if kind === 'add-note'}<path d="M8 10h8m-4-4v8" />{:else}<path
        d="M8 8h8m-8 4h5"
      />{/if}
  {:else if kind === 'paste'}
    <path d="M8 5H5v16h14V5h-3M8 3h8v4H8z M8 11h8m-8 4h8" />
  {:else if kind === 'room'}
    <path d="M3 5h7l2 3h9v12H3z" />
  {:else if kind === 'edit-note'}
    <path d="M4 20l5-1L21 7l-4-4L5 15z M15 5l4 4" />
  {:else if kind === 'pause'}
    <path d="M8 5v14m8-14v14" />
  {:else if kind === 'code'}
    <path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" />
  {:else if kind === 'connection'}
    <path d="M3 8h18m-4-4 4 4-4 4M21 16H3m4-4-4 4 4 4" />
  {:else if kind === 'hidden'}
    <path d="M3 3l18 18M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
  {:else if kind === 'unfocused'}
    <path d="M3 3h18v18H3z M9 15l6-6m-5 0h5v5" />
  {:else if kind === 'clock'}
    <circle cx="12" cy="12" r="9" /><path d="M12 6v6l4 2" />
  {/if}
</svg>

<style>
  svg {
    width: 16px;
    height: 16px;
    flex: none;
    vertical-align: middle;
  }
</style>
