<script lang="ts">
  import { copyText } from '../lib/clipboard';
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import { participantURL, reviewerURL } from '../lib/links';

  let {
    alias,
    secret,
    requestReviewer,
    managementAccess = false,
    onClose,
  }: {
    alias: string;
    secret?: string;
    managementAccess?: boolean;
    requestReviewer?: (signal: AbortSignal) => Promise<string>;
    onClose: () => void;
  } = $props();
  const baseID = $props.id();
  let status = $state('');
  let issuedSecret = $state<string>();
  let loading = $state(false);
  let issueError = $state(false);
  const lifetime = new AbortController();
  const reviewerSecret = $derived(secret ?? issuedSecret);
  const items = $derived([
    { label: 'Participant link', value: participantURL(alias) },
    ...(reviewerSecret
      ? [{ label: 'Reviewer link', value: reviewerURL(alias, reviewerSecret) }]
      : []),
    ...(secret ? [{ label: 'Reviewer secret', value: secret }] : []),
  ]);
  async function loadReviewer() {
    if (!requestReviewer || loading || reviewerSecret) return;
    loading = true;
    issueError = false;
    try {
      const grant = await requestReviewer(lifetime.signal);
      if (!lifetime.signal.aborted) {
        if (!grant) throw new Error('Reviewer link unavailable');
        issuedSecret = grant;
      }
    } catch {
      if (!lifetime.signal.aborted) issueError = true;
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void loadReviewer();
    return () => {
      lifetime.abort();
      issuedSecret = undefined;
    };
  });

  async function copy(label: string, value: string) {
    try {
      await copyText(value);
      status = `${label} copied.`;
    } catch {
      status = `Copy the ${label.toLowerCase()} from the field.`;
    }
  }
</script>

<Dialog title="Room created" {onClose}>
  {#if reviewerSecret}
    <p>
      {managementAccess
        ? 'Keep your reviewer link private. It gives access to room history and management.'
        : 'Keep your reviewer link private. Save it to access room history.'}
    </p>
    {#if secret}<p>Save the reviewer link or secret for later.</p>{/if}
  {/if}
  {#each items as item, index (item.label)}
    <label for={`${baseID}-${index}`}>{item.label}</label>
    <div class="copy-field">
      <input
        id={`${baseID}-${index}`}
        class="field"
        value={item.value}
        readonly
        onfocus={(event) => event.currentTarget.select()}
      />
      <button
        type="button"
        aria-label={`Copy ${item.label.toLowerCase()}`}
        onclick={() => void copy(item.label, item.value)}>Copy</button
      >
    </div>
  {/each}
  {#if loading}<p role="status">Preparing reviewer link…</p>
  {:else if issueError}<p role="alert">Reviewer link unavailable.</p>
    <button type="button" onclick={() => void loadReviewer()}
      >Retry reviewer link</button
    >{/if}
  {#if status}<p role="status">{status}</p>{/if}
  <form class="dialog-actions" method="dialog">
    <button type="submit" class="primary">Done</button>
  </form>
</Dialog>

<style>
  p {
    color: var(--muted);
    line-height: 1.5;
  }
  label {
    display: block;
    font-size: 12px;
    font-weight: 650;
    margin: 14px 0 7px;
  }
  .copy-field {
    display: flex;
    gap: 8px;
  }
  .copy-field input {
    min-width: 0;
    flex: 1;
  }
</style>
