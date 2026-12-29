<script lang="ts">
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import { copyText } from '../lib/clipboard';
  import type { groupReviewAPI, ReviewLink } from '../lib/group-review';

  let {
    api,
    stale,
    canMutate,
    asOf,
    onClose,
    onError,
    onNotice,
  }: {
    api: ReturnType<typeof groupReviewAPI>;
    stale: boolean;
    canMutate: () => boolean;
    asOf: string;
    onClose: () => void;
    onError: (error: unknown) => void;
    onNotice: (message: string) => void;
  } = $props();
  const request = new AbortController();
  let links = $state<ReviewLink[]>([]),
    label = $state(''),
    canClose = $state(false),
    expiry = $state(''),
    issued = $state('');
  let busy = $state(false),
    error = $state('');

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (busy || request.signal.aborted) return;
    busy = true;
    error = '';
    try {
      await action(request.signal);
    } catch (failure) {
      if (!request.signal.aborted) {
        error = failure instanceof Error ? failure.message : 'Request failed';
        onError(failure);
      }
    } finally {
      if (!request.signal.aborted) busy = false;
    }
  }
  async function refresh(signal: AbortSignal) {
    const next = await api.links(signal);
    if (!signal.aborted) links = next;
  }
  onMount(() => {
    void perform(refresh);
    return () => {
      request.abort();
      issued = '';
    };
  });
  function issue() {
    if (!canMutate()) return;
    return perform(async (signal) => {
      issued = '';
      const link = await api.issue(
        label,
        canClose,
        expiry ? new Date(expiry).toISOString() : null,
        signal,
      );
      if (signal.aborted) return;
      issued = new URL(link.url, location.origin).href;
      label = '';
      canClose = false;
      expiry = '';
      await refresh(signal);
    });
  }
  function revoke(link: ReviewLink) {
    if (
      !canMutate() ||
      busy ||
      !confirm(`Revoke ${link.label}?`) ||
      !canMutate()
    )
      return;
    return perform(async (signal) => {
      await api.revoke(link.id, signal);
      await refresh(signal);
    });
  }
  async function copyIssued() {
    try {
      await copyText(issued);
      if (!request.signal.aborted) onNotice('Copied');
    } catch (failure) {
      if (!request.signal.aborted) onError(failure);
    }
  }
</script>

<Dialog title="Review links" {onClose} wide>
  {#if error}<p role="alert" class="error">{error}</p>{/if}
  <p>
    All current and future rooms in this group, including code and notes.
    Reviewers can change admission, deadlines and code execution (where policy
    permits), for individual rooms or the whole group. Use separate links for
    individual reviewers. The secret is shown once.
  </p>
  <div class="form">
    <label>Label<input disabled={busy} bind:value={label} /></label><label
      >Expires at<input
        type="datetime-local"
        disabled={busy}
        bind:value={expiry}
      /></label
    ><label
      ><input type="checkbox" disabled={busy} bind:checked={canClose} /> Can end
      individual rooms and all rooms in this group</label
    ><button disabled={busy || stale || !label.trim()} onclick={issue}
      >Create link</button
    >
  </div>
  {#if issued}<input
      readonly
      value={issued}
      aria-label="Issued review link"
    /><button onclick={copyIssued}>Copy link</button
    >{/if}{#each links as l (l.id)}<div class="link-row">
      <strong>{l.label}</strong><small
        >Created {new Date(l.created_at).toLocaleString()}</small
      >
      <small
        >Expires {new Date(l.expires_at).toLocaleString()} · {l.revoked_at
          ? 'Revoked'
          : Date.parse(l.expires_at) <= Date.parse(asOf)
            ? 'Expired'
            : 'Active'} · {l.can_close
          ? 'Can end rooms and group'
          : 'Review and manage'}</small
      >
      <small
        >Last used {l.last_used_at
          ? new Date(l.last_used_at).toLocaleString()
          : 'Never'}</small
      >
      <button
        disabled={busy || stale || !!l.revoked_at}
        onclick={() => revoke(l)}>Revoke</button
      >
    </div>{/each}

  <button onclick={onClose}>Cancel</button>
</Dialog>

<style>
  .form {
    display: grid;
    gap: 10px;
    padding: 12px;
  }
  .form label {
    display: grid;
    gap: 4px;
  }
  .form input {
    min-height: 33px;
    padding: 7px 10px;
  }
  .link-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border-bottom: 1px solid var(--border);
  }
  small {
    color: var(--muted);
    font-size: 12px;
  }
</style>
