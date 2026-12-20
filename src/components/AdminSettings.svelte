<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError } from '../lib/api';
  import {
    getSettings,
    patchSettings,
    type Overrides,
    type Settings,
  } from '../lib/admin';
  import { languageIDs, languageLabel } from '../lib/editor/languages';

  let { onExpired }: { onExpired: () => void } = $props();
  const lifetime = new AbortController();
  let settings = $state.raw<Settings>();
  let draft = $state<Overrides>({});
  let busy = $state(false);
  let error = $state('');
  let saved = $state(false);
  const fields = [
    ['creation.public_creation_enabled', 'Public room creation'],
    ['room_defaults.policy_id', 'Policy ID'],
    ['room_defaults.default_language', 'Default language'],
    ['room_defaults.allowed_languages', 'Allowed languages'],
    ['room_defaults.ttl', 'Room retention (ms)'],
    ['reviewer.secret_length', 'Reviewer secret length'],
    ['room_defaults.max_document_bytes', 'Document limit (bytes)'],
    ['room_defaults.max_participants', 'Participant limit'],
    ['room_defaults.max_selections_per_client', 'Selections per client'],
    ['room_defaults.sync.batch_interval', 'Edit push interval (ms)'],
    ['room_defaults.sync.max_batch_updates', 'Updates per push'],
    ['room_defaults.sync.max_batch_bytes', 'Push limit (bytes)'],
    ['room_defaults.sync.pending_warning', 'Pending warning (ms)'],
    [
      'room_defaults.history.snapshot_every_revisions',
      'Snapshot interval (revisions)',
    ],
    ['room_defaults.history.group_pause', 'History group pause X (ms)'],
    ['room_defaults.history.group_max_age', 'History group maximum Y (ms)'],
    ['room_defaults.presence.update_interval', 'Presence update interval (ms)'],
    ['room_defaults.presence.heartbeat_interval', 'Presence heartbeat (ms)'],
    ['room_defaults.presence.ttl', 'Presence lifetime (ms)'],
    ['room_defaults.analytics.version', 'Analytics version'],
    [
      'room_defaults.analytics.large_addition_chars',
      'Large addition (characters)',
    ],
    ['room_defaults.analytics.large_paste_chars', 'Large paste (characters)'],
    ['room_defaults.analytics.rapid_input_chars', 'Rapid input (characters)'],
    ['room_defaults.analytics.rapid_input_window', 'Rapid input window (ms)'],
    ['room_defaults.analytics.large_deletion_ratio', 'Large deletion ratio'],
    ['room_defaults.analytics.inactivity', 'Inactivity window (ms)'],
  ] as const;
  const sources = {
    admin: 'Admin override',
    toml: 'TOML',
    environment: 'Environment',
    default: 'Built-in default',
  };
  const invalid = $derived(
    Object.values(draft).some(
      (value) => typeof value === 'number' && !Number.isFinite(value),
    ),
  );

  onMount(() => {
    void reload();
    return () => lifetime.abort();
  });

  async function reload() {
    if (busy) return;
    busy = true;
    error = '';
    saved = false;
    try {
      settings = await getSettings(lifetime.signal);
      draft = {};
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        if (failure instanceof ApiError && failure.status === 401) onExpired();
        error = 'Settings could not be loaded.';
      }
    } finally {
      busy = false;
    }
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!settings || busy || invalid || !Object.keys(draft).length) return;
    busy = true;
    error = '';
    saved = false;
    try {
      settings = await patchSettings(
        settings.version,
        { ...draft },
        lifetime.signal,
      );
      draft = {};
      saved = true;
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        if (failure instanceof ApiError && failure.status === 401) onExpired();
        error =
          failure instanceof ApiError && failure.status === 409
            ? 'Settings changed elsewhere. Reload the current values before saving.'
            : 'Settings could not be saved.';
      }
    } finally {
      busy = false;
    }
  }
</script>

<section class="admin-card" aria-label="Instance settings">
  <div class="admin-card-head"><h2>Settings</h2></div>
  <p class="admin-note">
    Room defaults apply to new rooms. Existing rooms keep their saved settings.
  </p>
  {#if settings}
    <form onsubmit={(event) => void save(event)}>
      <fieldset disabled={busy}>
        {#each fields as [key, label] (key)}
          {@const current = settings.values[key]}
          {@const value = draft[key] ?? current}
          {#if current !== undefined}
            <div class="setting">
              <label for={key}>{label}</label>
              {#if typeof current === 'boolean'}
                <input
                  id={key}
                  type="checkbox"
                  checked={value === true}
                  onchange={(event) => {
                    draft[key] = event.currentTarget.checked;
                  }}
                />
              {:else if typeof current === 'number'}
                <input
                  id={key}
                  class="field"
                  type="number"
                  step={key.endsWith('_ratio') ? 'any' : 1}
                  value={String(value)}
                  oninput={(event) => {
                    draft[key] = event.currentTarget.valueAsNumber;
                  }}
                />
              {:else if key === 'room_defaults.default_language'}
                <select
                  id={key}
                  class="field"
                  value={String(value)}
                  onchange={(event) => {
                    draft[key] = event.currentTarget.value;
                  }}
                >
                  {#each languageIDs as id (id)}<option value={id}
                      >{languageLabel(id)}</option
                    >{/each}
                </select>
              {:else if Array.isArray(current)}
                <select
                  id={key}
                  class="field"
                  multiple
                  size="5"
                  value={Array.isArray(value) ? value : []}
                  onchange={(event) => {
                    draft[key] = Array.from(
                      event.currentTarget.selectedOptions,
                      ({ value }) => value,
                    );
                  }}
                >
                  {#each languageIDs as id (id)}<option value={id}
                      >{languageLabel(id)}</option
                    >{/each}
                </select>
              {:else}
                <input
                  id={key}
                  class="field"
                  value={String(value)}
                  oninput={(event) => {
                    draft[key] = event.currentTarget.value;
                  }}
                />
              {/if}
              <div class="setting-source">
                <small
                  >{draft[key] === null
                    ? 'Inherit on save'
                    : sources[settings.sources[key]]}</small
                >
                <button
                  class="ghost"
                  type="button"
                  disabled={settings.sources[key] !== 'admin' &&
                    !Object.prototype.hasOwnProperty.call(draft, key)}
                  onclick={() => {
                    draft[key] = null;
                  }}>Reset</button
                >
              </div>
            </div>
          {/if}
        {/each}
      </fieldset>
      <div class="settings-actions">
        <button type="button" disabled={busy} onclick={() => void reload()}
          >Reload settings</button
        >
        <button
          type="submit"
          class="primary"
          disabled={busy || invalid || !Object.keys(draft).length}
          >Save settings</button
        >
      </div>
    </form>
  {/if}
  {#if error}<p class="admin-note danger" role="alert">{error}</p>{/if}
  {#if saved}<p class="admin-note" role="status">Settings saved.</p>{/if}
</section>

<style>
  fieldset {
    border: 0;
    margin: 0;
    min-width: 0;
    padding: 0;
  }
  .setting {
    border-block-start: 1px solid var(--border);
    padding: 10px 14px;
  }
  .setting label {
    display: block;
    font-size: 12px;
    font-weight: 650;
    margin-bottom: 5px;
  }
  .setting .field {
    font: 12px var(--font);
    min-height: 31px;
    padding: 6px;
  }
  .setting-source {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--muted);
  }
  .setting-source button {
    font-size: 11px;
    min-height: 23px;
    padding: 3px 6px;
  }
  .settings-actions {
    display: flex;
    flex-wrap: wrap;
    padding: 12px;
    gap: 7px;
  }
  .settings-actions button {
    font-size: 12px;
  }
  .danger {
    color: var(--danger);
  }
</style>
