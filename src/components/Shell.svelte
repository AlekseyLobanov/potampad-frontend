<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    label,
    onHome,
    afterLabel,
    beforeTheme,
    actions,
    children,
  }: {
    label?: string;
    onHome: () => void;
    afterLabel?: Snippet;
    beforeTheme?: Snippet;
    actions?: Snippet;
    children: Snippet;
  } = $props();

  const themeKey = 'potampad-theme';
  function readTheme(): 'light' | 'dark' {
    try {
      const saved = localStorage.getItem(themeKey);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      /* Fall back to the system preference when storage is disabled. */
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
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
    {@render afterLabel?.()}
    <span class="spacer"></span>
    {@render beforeTheme?.()}
    <button
      class="ghost icon-button"
      type="button"
      aria-label="Dark theme"
      title={theme === 'dark'
        ? 'Switch to light theme'
        : 'Switch to dark theme'}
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
    <a
      class="source-link icon-button"
      href="https://github.com/AlekseyLobanov/potampad"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="PotamPad source on GitHub (opens in a new tab)"
    >
      <svg
        class="icon"
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
        />
      </svg>
    </a>
  </header>
  {@render children()}
</div>

<style>
  .source-link {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    min-height: 33px;
    color: var(--text);
    border-radius: var(--radius);
  }
  .source-link .icon {
    width: 18px;
    height: 18px;
  }
  .source-link:hover {
    background: var(--soft);
  }
  @media (max-width: 600px) {
    .top:has(.roomname) .brand-name {
      display: none;
    }
  }
</style>
