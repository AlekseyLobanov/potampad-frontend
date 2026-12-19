<script lang="ts">
  import Dialog from './Dialog.svelte';
  import { participantURL, reviewerURL } from '../lib/links';

  let {
    alias,
    secret,
    onClose,
  }: { alias: string; secret: string; onClose: () => void } = $props();
  const baseID = $props.id();
  let status = $state('');
  const items = $derived([
    { label: 'Participant link', value: participantURL(alias) },
    { label: 'Reviewer link', value: reviewerURL(alias, secret) },
    { label: 'Reviewer secret', value: secret },
  ]);

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      status = `${label} copied.`;
    } catch {
      status = `Copy the ${label.toLowerCase()} from the field.`;
    }
  }
</script>

<Dialog title="Room created" {onClose}>
  <p>Save the reviewer link or secret to access the room history.</p>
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
  }
</style>
