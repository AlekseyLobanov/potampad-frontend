<script lang="ts">
  import { onDestroy } from 'svelte';
  import { ApiError } from '../lib/api';
  import {
    downloadArtifact,
    saveDownload,
    managementError,
  } from '../lib/group-management';
  let {
    path,
    label,
    onExpired,
  }: { path: string; label: string; onExpired: () => void } = $props();
  const lifetime = new AbortController();
  let busy = $state(false),
    error = $state(''),
    snapshot = $state('');
  onDestroy(() => lifetime.abort());
  async function download() {
    if (busy) return;
    busy = true;
    error = '';
    snapshot = '';
    try {
      const result = await downloadArtifact(path, lifetime.signal);
      if (lifetime.signal.aborted) return;
      saveDownload(result);
      snapshot = `${result.isFinal ? 'Final snapshot' : 'Current snapshot — work may continue'} · ${result.asOf}`;
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        if (failure instanceof ApiError && failure.status === 401) onExpired();
        error = managementError(failure);
      }
    } finally {
      busy = false;
    }
  }
</script>

<button type="button" disabled={busy} onclick={() => void download()}
  >{busy ? 'Preparing download…' : label}</button
>{#if snapshot}<p role="status">{snapshot}</p>{/if}{#if error}<p role="alert">
    {error}
  </p>{/if}
