<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError } from '../lib/api';
  import {
    files,
    putFile,
    removeFile,
    downloadFile,
    saveDownload,
    managementError,
    type Scope,
    type FileInfo,
  } from '../lib/group-management';
  let {
    scope,
    id,
    onExpired,
  }: { scope: Scope; id: string; onExpired: () => void } = $props();
  const lifetime = new AbortController();
  let items = $state<FileInfo[]>([]),
    busy = $state(false),
    frozen = $state(false),
    error = $state(''),
    chosen = $state<File>(),
    name = $state(''),
    replacement = $state<FileInfo>(),
    removing = $state<FileInfo>();
  onMount(() => {
    void load();
    return () => lifetime.abort();
  });
  function fail(failure: unknown) {
    if (lifetime.signal.aborted) return;
    if (failure instanceof ApiError && failure.status === 401) onExpired();
    if (failure instanceof ApiError && failure.code === 'files_frozen')
      frozen = true;
    error = managementError(failure);
  }
  async function load() {
    try {
      const result = await files(scope, id, lifetime.signal);
      if (!lifetime.signal.aborted) items = result.items;
    } catch (failure) {
      fail(failure);
    }
  }
  async function upload(event: SubmitEvent) {
    event.preventDefault();
    if (!chosen || busy || frozen) return;
    busy = true;
    error = '';
    try {
      await putFile(
        scope,
        id,
        replacement?.name ?? name,
        chosen,
        replacement?.version,
        lifetime.signal,
      );
      if (lifetime.signal.aborted) return;
      chosen = undefined;
      replacement = undefined;
      name = '';
      await load();
    } catch (failure) {
      fail(failure);
      if (failure instanceof ApiError && failure.status === 412) await load();
    } finally {
      busy = false;
    }
  }
  async function remove() {
    if (!removing || busy || frozen) return;
    busy = true;
    error = '';
    try {
      await removeFile(scope, id, removing, lifetime.signal);
      removing = undefined;
      await load();
    } catch (failure) {
      fail(failure);
      if (failure instanceof ApiError && failure.status === 412) await load();
    } finally {
      busy = false;
    }
  }
  async function download(item: FileInfo) {
    busy = true;
    error = '';
    try {
      const value = await downloadFile(scope, id, item, lifetime.signal);
      if (!lifetime.signal.aborted) saveDownload(value);
    } catch (failure) {
      fail(failure);
    } finally {
      busy = false;
    }
  }
</script>

<section aria-label={scope === 'groups' ? 'Common files' : 'Personal files'}>
  <h3>{scope === 'groups' ? 'Common files' : 'Personal files'}</h3>
  <p>
    Limits: 50 MiB original/10 MiB stored per file, 32 effective files and 100
    MiB original total per room. Common/personal names must be distinct. Files
    freeze after admission or closure.
  </p>
  {#each items as item (item.name)}<p>
      <code>{item.name}</code> · {item.size_bytes} bytes
      <button disabled={busy} onclick={() => void download(item)}
        >Download</button
      ><button
        disabled={busy || frozen}
        onclick={() => {
          replacement = item;
          chosen = undefined;
        }}>Replace</button
      ><button disabled={busy || frozen} onclick={() => (removing = item)}
        >Delete file</button
      >
    </p>{/each}
  <form onsubmit={(event) => void upload(event)}>
    <label
      >Filename<input
        class="field"
        bind:value={name}
        disabled={!!replacement}
        placeholder={replacement?.name ?? 'data.csv'}
      /></label
    ><label
      >{replacement ? `Replace ${replacement.name}` : 'Upload file'}<input
        type="file"
        onchange={(event) => {
          chosen = event.currentTarget.files?.[0];
          if (chosen && !replacement) name = chosen.name;
        }}
      /></label
    ><button disabled={busy || frozen || !chosen} type="submit"
      >{replacement ? 'Replace file' : 'Upload file'}</button
    >{#if replacement}<button
        type="button"
        onclick={() => (replacement = undefined)}>Cancel replacement</button
      >{/if}
  </form>
  {#if removing}<p>Delete {removing.name}?</p>
    <button disabled={busy || frozen} onclick={() => void remove()}
      >Confirm delete file</button
    ><button onclick={() => (removing = undefined)}>Cancel</button
    >{/if}{#if frozen}<p>
      Files are frozen. Downloads remain available.
    </p>{/if}{#if error}<p role="alert">{error}</p>
    <button
      disabled={busy}
      onclick={() => {
        replacement = undefined;
        void load();
      }}>Reload file versions</button
    >{/if}
</section>
