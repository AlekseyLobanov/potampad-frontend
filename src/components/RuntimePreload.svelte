<script lang="ts">
  import type { PublicPreload } from '../lib/execution/model';
  import type { EntryPreparation } from '../lib/entry';
  let {
    runtime,
    preparation,
    preload,
  }: {
    runtime: PublicPreload;
    preparation: EntryPreparation;
    preload: () => void;
  } = $props();
</script>

<section aria-label="Optional runtime preparation">
  <p>
    Prepare {runtime.language === 'python' ? 'Python' : 'Go'} before joining (optional).
  </p>
  <p>
    Runtime assets: approximately {Math.ceil(runtime.download_bytes / 1048576)} MiB.
    Cached assets may reduce the download.
  </p>
  <p role="status">
    {#if preparation.status === 'ready'}
      Public runtime ready.
    {:else if preparation.status === 'failed'}
      Preparation failed. You can still join, or retry.
    {:else if preparation.status === 'loading'}
      Preparing runtime…
      {#if preparation.progress?.expected}
        {Math.min(
          100,
          Math.floor(
            (preparation.progress.received / preparation.progress.expected) *
              100,
          ),
        )}%
      {/if}
    {:else}
      You can join without downloading the runtime now.
    {/if}
  </p>
  {#if preparation.status !== 'ready'}
    <button
      type="button"
      onclick={preload}
      disabled={preparation.status === 'loading'}
    >
      {preparation.status === 'failed' ? 'Retry preparation' : 'Preload'}
    </button>
  {/if}
</section>
