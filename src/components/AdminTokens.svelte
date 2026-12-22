<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError } from '../lib/api';
  import {
    createToken,
    deleteToken,
    listTokens,
    setTokenDisabled,
    TokenSecret,
    type ApiToken,
  } from '../lib/admin';
  import Dialog from './Dialog.svelte';

  let {
    onExpired,
    signingOut = false,
  }: { onExpired: () => void; signingOut?: boolean } = $props();
  const lifetime = new AbortController();
  let items = $state.raw<ApiToken[]>([]);
  let nextCursor = $state<string | null>(null);
  let loading = $state(true);
  let busy = $state(false);
  let label = $state('');
  let expiresAt = $state('');
  let error = $state('');
  let secret = $state('');
  let deleting = $state<ApiToken>();
  const issued = new TokenSecret((value) => (secret = value));

  $effect(() => {
    if (signingOut) issued.clear();
  });

  onMount(() => {
    void reload();
    return () => {
      lifetime.abort();
      issued.dispose();
    };
  });

  function fail(failure: unknown) {
    if (lifetime.signal.aborted) return;
    if (failure instanceof ApiError && failure.status === 401) {
      issued.dispose();
      onExpired();
    } else
      error =
        'API tokens could not be updated. Reload to check the current state.';
  }

  async function reload(more = false) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const page = await listTokens(
        more ? (nextCursor ?? undefined) : undefined,
        lifetime.signal,
      );
      if (lifetime.signal.aborted) return;
      items = more ? [...items, ...page.items] : page.items;
      nextCursor = page.next_cursor;
    } catch (failure) {
      fail(failure);
    } finally {
      busy = false;
      loading = false;
    }
  }

  async function issue(event: SubmitEvent) {
    event.preventDefault();
    if (busy || signingOut || !label.trim()) return;
    busy = true;
    error = '';
    issued.clear();
    try {
      const result = await createToken(
        label.trim(),
        expiresAt ? new Date(expiresAt).toISOString() : null,
        lifetime.signal,
      );
      if (lifetime.signal.aborted) return;
      // Do not retain the issuance response in the list model.
      const {
        id,
        label: tokenLabel,
        created_at,
        last_used_at,
        expires_at,
        disabled_at,
      } = result;
      items = [
        {
          id,
          label: tokenLabel,
          created_at,
          last_used_at,
          expires_at,
          disabled_at,
        },
        ...items,
      ];
      if (!signingOut) issued.show(result.secret);
      label = '';
      expiresAt = '';
    } catch (failure) {
      fail(failure);
    } finally {
      busy = false;
    }
  }

  async function toggle(token: ApiToken) {
    if (busy || signingOut) return;
    busy = true;
    error = '';
    try {
      await setTokenDisabled(token.id, !token.disabled_at, lifetime.signal);
    } catch (failure) {
      fail(failure);
      return;
    } finally {
      busy = false;
    }
    if (!lifetime.signal.aborted) await reload();
  }

  async function remove() {
    if (busy || !deleting || signingOut) return;
    busy = true;
    error = '';
    const id = deleting.id;
    try {
      await deleteToken(id, lifetime.signal);
      if (lifetime.signal.aborted) return;
      items = items.filter((token) => token.id !== id);
      deleting = undefined;
    } catch (failure) {
      fail(failure);
    } finally {
      busy = false;
    }
  }

  function date(value: string | null, empty: string) {
    return value ? new Date(value).toLocaleString() : empty;
  }
</script>

<section aria-labelledby="tokens-heading">
  <h2 id="tokens-heading">API Tokens</h2>
  <p>
    Tokens grant management API access. Disabling a token is reversible.
    Deleting it is permanent. Previously issued reviewer links remain valid.
  </p>
  <form onsubmit={(event) => void issue(event)}>
    <fieldset disabled={busy || signingOut}>
      <label for="api-token-label">Label</label>
      <input
        id="api-token-label"
        class="field"
        bind:value={label}
        required
        maxlength="200"
        autocomplete="off"
      />
      <label for="api-token-expiry">Expiry (your local time, optional)</label>
      <input
        id="api-token-expiry"
        class="field"
        type="datetime-local"
        bind:value={expiresAt}
      />
      <button type="submit" class="primary">Create token</button>
    </fieldset>
  </form>
  {#if error}<p role="alert">{error}</p>{/if}
  <button
    type="button"
    disabled={busy || signingOut}
    onclick={() => void reload()}>Reload tokens</button
  >
  {#if loading}<p role="status">Loading tokens…</p>
  {:else if items.length}
    <div class="token-table">
      <table>
        <thead
          ><tr
            ><th>Label</th><th>Last used</th><th>Expiry</th><th>Status</th><th
              >Actions</th
            ></tr
          ></thead
        >
        <tbody>
          {#each items as token (token.id)}
            <tr>
              <th scope="row">{token.label}<small>{token.id}</small></th>
              <td>{date(token.last_used_at, 'Never')}</td>
              <td>{date(token.expires_at, 'No expiry')}</td>
              <td
                >{token.disabled_at
                  ? 'Disabled'
                  : token.expires_at &&
                      Date.parse(token.expires_at) <= Date.now()
                    ? 'Expired'
                    : 'Enabled'}</td
              >
              <td>
                <button
                  type="button"
                  disabled={busy || signingOut}
                  onclick={() => void toggle(token)}
                  >{token.disabled_at ? 'Enable' : 'Disable'}</button
                >
                <button
                  type="button"
                  disabled={busy || signingOut}
                  onclick={() => (deleting = token)}>Delete</button
                >
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}<p>No API tokens.</p>{/if}
  {#if nextCursor}<button
      type="button"
      disabled={busy || signingOut}
      onclick={() => void reload(true)}>Load more tokens</button
    >{/if}
</section>

{#if secret}
  <Dialog title="Copy your API token" onClose={() => issued.clear()}>
    <p>
      This secret is shown once. Copy it now; closing this dialog clears it.
    </p>
    <label for="issued-api-token">Secret</label>
    <input
      id="issued-api-token"
      class="field"
      readonly
      value={secret}
      autocomplete="off"
      spellcheck="false"
    />
    <div class="dialog-actions">
      <button type="button" onclick={() => issued.clear()}>Close</button>
    </div>
  </Dialog>
{/if}

{#if deleting}
  <Dialog title="Delete API token?" onClose={() => (deleting = undefined)}>
    <p>
      Delete “{deleting.label}” permanently? Requests using this token will be
      rejected. Previously issued reviewer links remain valid.
    </p>
    <div class="dialog-actions">
      <button type="button" onclick={() => (deleting = undefined)}
        >Cancel</button
      >
      <button
        type="button"
        disabled={busy || signingOut}
        onclick={() => void remove()}>Delete token</button
      >
    </div>
  </Dialog>
{/if}

<style>
  p,
  small {
    color: var(--muted);
  }
  fieldset {
    display: grid;
    gap: 8px;
    max-width: 460px;
    padding: 0;
    border: 0;
    margin: 20px 0;
  }
  fieldset button {
    justify-self: start;
  }
  .token-table {
    overflow: auto;
    margin-block: 16px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
  }
  th,
  td {
    padding: 12px;
    border-bottom: 1px solid var(--border);
  }
  small {
    display: block;
    font-weight: normal;
  }
  td button {
    margin: 2px;
  }
</style>
