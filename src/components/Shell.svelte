<script lang="ts">
  import type { Snippet } from 'svelte';
  import SourceLink from './SourceLink.svelte';

  let {
    label,
    showSource = true,
    homeHref = '/',
    onHome,
    afterLabel,
    beforeTheme,
    actions,
    children,
  }: {
    label?: string;
    showSource?: boolean;
    homeHref?: string;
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
    <a
      class="brand"
      href={homeHref}
      onclick={goHome}
      aria-label="PotamPad home"
    >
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
    {#if showSource}<SourceLink />{/if}
  </header>
  {@render children()}
</div>

<style>
  @media (max-width: 600px) {
    .top:has(.roomname) .brand-name {
      display: none;
    }
  }
</style>
