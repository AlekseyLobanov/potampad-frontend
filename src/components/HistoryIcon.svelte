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
  {#if kind === 'run'}
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <path d="M9 8v8l7-4z" />
  {:else if kind === 'play'}
    <path d="M7 4v16l13-8z" />
  {:else if kind === 'note' || kind === 'add-note'}
    <path d="M4 3h16v13l-5 5H4z M15 21v-5h5" />
    {#if kind === 'add-note'}<path d="M8 10h8m-4-4v8" />{:else}<path
        d="M8 8h8m-8 4h5"
      />{/if}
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
