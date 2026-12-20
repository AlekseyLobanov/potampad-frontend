<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    label,
    onHome,
    beforeTheme,
    actions,
    children,
  }: {
    label?: string;
    onHome: () => void;
    beforeTheme?: Snippet;
    actions?: Snippet;
    children: Snippet;
  } = $props();

  const themeKey = 'potampad-theme';
  function readTheme(): 'light' | 'dark' {
    try {
      return localStorage.getItem(themeKey) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  }
  let theme = $state(readTheme());

  $effect(() => {
    document.documentElement.dataset.theme = theme;
  });

  function toggleTheme() {
    theme = theme === 'light' ? 'dark' : 'light';
    try {
      localStorage.setItem(themeKey, theme);
    } catch {
      /* The current theme still works when storage is disabled. */
    }
  }

  function goHome(event: MouseEvent) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    onHome();
  }
</script>

<div class="app-shell">
  <header class="top">
    <a class="brand" href="/" onclick={goHome} aria-label="PotamPad home">
      <svg
        class="mark"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        aria-hidden="true"
        ><path d="M4 8c5-5 8 5 16 0M4 13c5-5 8 5 16 0M4 18c5-5 8 5 16 0" /></svg
      >
      <span class="brand-name">potampad</span>
    </a>
    {#if label}
      <span class="crumb" aria-hidden="true">/</span>
      <span class="roomname" title={label}>{label}</span>
    {/if}
    <span class="spacer"></span>
    <a
      class="source-link"
      href="https://github.com/AlekseyLobanov/potampad"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="PotamPad source on GitHub (opens in a new tab)"
      >GitHub<span aria-hidden="true"> ↗</span></a
    >
    {@render beforeTheme?.()}
    <button
      class="ghost icon-button"
      type="button"
      aria-label="Dark theme"
      aria-pressed={theme === 'dark'}
      onclick={toggleTheme}
    >
      <svg
        class="icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        aria-hidden="true"
      >
        {#if theme === 'dark'}
          <circle cx="12" cy="12" r="4" /><path
            d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42"
          />
        {:else}
          <path d="M20.9 13.35A9 9 0 0 1 10.65 3.1a9 9 0 1 0 10.25 10.25Z" />
        {/if}
      </svg>
    </button>
    {@render actions?.()}
  </header>
  {@render children()}
</div>

<style>
  .source-link {
    color: var(--muted);
    padding: 8px 0;
    font-size: 13px;
    white-space: nowrap;
    text-decoration: none;
  }
  .source-link:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  @media (max-width: 600px) {
    .top:has(.roomname) .brand-name,
    .source-link span {
      display: none;
    }
  }
</style>
