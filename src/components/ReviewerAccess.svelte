<script lang="ts">
  import Dialog from './Dialog.svelte';

  let {
    onClose,
    onSubmit,
  }: {
    onClose: () => void;
    onSubmit: (secret: string, signal: AbortSignal) => Promise<void>;
  } = $props();
  const secretID = $props.id();
  let secret = $state('');
  let pending = $state(false);
  let failure = $state('');
  const operation = new AbortController();
  $effect(() => () => operation.abort());

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    const value = secret.trim();
    if (!value) return;
    secret = '';
    pending = true;
    failure = '';
    try {
      await onSubmit(value, operation.signal);
      if (!operation.signal.aborted) onClose();
    } catch (error) {
      if (!operation.signal.aborted)
        failure =
          error instanceof Error
            ? error.message
            : 'Reviewer access was denied.';
    } finally {
      pending = false;
    }
  }
</script>

<Dialog title="Reviewer access" {onClose}>
  <form onsubmit={submit}>
    <label for={secretID}>Reviewer secret</label>
    <input
      id={secretID}
      class="field"
      bind:value={secret}
      type="password"
      autocomplete="off"
      required
    />
    {#if failure}<p class="error" role="alert">{failure}</p>{/if}
    <div class="dialog-actions">
      <button type="button" onclick={onClose}>Cancel</button>
      <button type="submit" class="primary" disabled={pending}
        >{pending ? 'Checking…' : 'Unlock'}</button
      >
    </div>
  </form>
</Dialog>

<style>
  label {
    display: block;
    font-size: 12px;
    font-weight: 650;
    margin-bottom: 7px;
  }
  .error {
    color: var(--danger);
  }
</style>
