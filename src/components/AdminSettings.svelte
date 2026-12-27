<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ApiError } from '../lib/api';
  import {
    getSettings,
    patchSettings,
    type Overrides,
    type Settings,
    type SettingValue,
  } from '../lib/admin';
  import {
    preloadModes,
    pendingSetting,
    reconcileDraft,
    sameSetting,
    savedSettings,
    invalidSettingNumber as invalidNumber,
    settingFields,
    settingsGroups,
    settingsSections,
    settingsSection,
    requestScopes,
    settingIssues,
    type SettingIssue,
  } from '../lib/admin-settings';
  import { languageIDs, languageLabel } from '../lib/editor/languages';
  import Dialog from './Dialog.svelte';
  import MetricsSettings from './MetricsSettings.svelte';

  let { onExpired }: { onExpired: () => void } = $props();
  const lifetime = new AbortController();
  const sources = {
    admin: 'Database',
    toml: 'TOML',
    environment: 'Environment',
    default: 'Built-in default',
  };
  let settings = $state.raw<Settings>();
  let draft = $state<Overrides>({});
  let group = $state('rooms');
  let advanced = $state(false);
  let issues = $state<SettingIssue[]>([]);
  let busy = $state(false);
  let conflict = $state(false);
  let error = $state('');
  let saved = $state(false);
  let toastTimer: ReturnType<typeof setTimeout>;
  let summary = $state<'saved' | 'pending'>();
  let includeEqual = $state(false);
  const section = $derived(
    settingsSections.find((item) => item.key === group)!,
  );
  function advancedField(key: string, fieldGroup: string) {
    return (
      settingsSection(fieldGroup).advanced.includes(fieldGroup) ||
      (fieldGroup === 'protection.pow' && !key.endsWith('_enabled'))
    );
  }
  function groupFields(fieldGroup: string, extra: boolean) {
    return settingFields.filter(
      (field) =>
        field.group === fieldGroup &&
        advancedField(field.key, field.group) === extra,
    );
  }
  function fieldIssues(key: string) {
    if (draft[key] !== undefined && invalidNumber(key, draft[key]))
      return [
        {
          field: key,
          message: 'Enter a finite number.',
          hint:
            key.endsWith('.per_minute') || key.endsWith('_ratio')
              ? 'Fractions are supported.'
              : 'Use a whole number within the supported range.',
        },
      ];
    return issues.filter((issue) => issue.field === key);
  }
  const pending = $derived(
    settingFields.filter(({ key }) => draft[key] !== undefined),
  );
  const differences = $derived(settings ? savedSettings(settings) : []);
  const overrides = $derived(
    settings && includeEqual ? savedSettings(settings, true) : differences,
  );
  const summaryRows = $derived(summary === 'pending' ? pending : overrides);
  const invalid = $derived(
    pending.some(({ key }) => invalidNumber(key, draft[key])),
  );

  onMount(() => {
    void reload();
    return () => {
      lifetime.abort();
      clearTimeout(toastTimer);
    };
  });

  function formatValue(value: SettingValue) {
    if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
    if (Array.isArray(value)) return value.join(', ') || 'Empty list';
    return String(value);
  }

  function edit(key: string, value: SettingValue | null) {
    if (!settings) return;
    issues = issues.filter((issue) => issue.field !== key);
    if (!issues.length && !conflict) error = '';
    const change = pendingSetting(settings, key, value);
    if (change === undefined) delete draft[key];
    else draft[key] = change;
  }

  function editLanguages(
    key: string,
    current: string[],
    input: HTMLSelectElement,
  ) {
    const selection = new Set(
      Array.from(input.selectedOptions, ({ value }) => value),
    );
    edit(key, [
      ...current.filter((language) => selection.delete(language)),
      ...selection,
    ]);
  }

  async function reload() {
    if (busy) return;
    busy = true;
    error = '';
    issues = [];
    try {
      const current = await getSettings(lifetime.signal);
      if (lifetime.signal.aborted) return;
      settings = current;
      draft = reconcileDraft(current, draft);
      conflict = false;
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        if (failure instanceof ApiError && failure.status === 401) onExpired();
        error =
          'Settings could not be loaded. Check your connection and use Reload settings to try again.';
      }
    } finally {
      busy = false;
    }
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!settings || busy || invalid || conflict || !pending.length) return;
    busy = true;
    error = '';
    saved = false;
    issues = [];
    clearTimeout(toastTimer);
    try {
      const result = await patchSettings(
        settings.version,
        { ...draft },
        lifetime.signal,
      );
      if (lifetime.signal.aborted) return;
      settings = result;
      draft = {};
      saved = true;
      toastTimer = setTimeout(() => (saved = false), 3000);
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        if (failure instanceof ApiError && failure.status === 401) onExpired();
        conflict = failure instanceof ApiError && failure.status === 409;
        error = conflict
          ? 'Settings changed elsewhere. Reload the current values to review your edits.'
          : failure instanceof ApiError && failure.status === 400
            ? failure.message
            : failure instanceof ApiError && failure.status === 429
              ? 'Too many requests. Wait a moment, then save again; your edits have been kept.'
              : 'Settings could not be saved. Check your connection and retry; your edits have been kept.';
        if (failure instanceof ApiError && failure.status === 400) {
          issues = settingIssues(failure.details);
          const first = issues
            .map((issue) =>
              settingFields.find((field) => field.key === issue.field),
            )
            .find(Boolean);
          if (first) {
            busy = false;
            await focusField(first.group, first.key);
          }
        }
      }
    } finally {
      busy = false;
    }
  }

  async function focusField(fieldGroup: string, key: string) {
    summary = undefined;
    group = settingsSection(fieldGroup).key;
    advanced = advancedField(key, fieldGroup);
    await tick();
    document.getElementById(key)?.focus();
  }
</script>

<section aria-labelledby="settings-heading">
  <div class="settings-head">
    <div>
      <h2 id="settings-heading">Settings</h2>
      <p>
        Protection settings apply server-wide without restarting. Room defaults
        apply to new rooms. Existing rooms keep their saved settings.
      </p>
    </div>
    {#if settings}
      <button type="button" disabled={busy} onclick={() => (summary = 'saved')}>
        Differences from configuration <span class="count"
          >{differences.length}</span
        >
      </button>
    {/if}
  </div>
  {#if settings}
    {#snippet fieldErrors(key: string)}
      {#if fieldIssues(key).length}<div
          id={`${key}-errors`}
          class="field-error"
        >
          {#each fieldIssues(key) as issue}<p>
              <strong>{issue.message}</strong>
              {issue.hint}
            </p>{/each}
        </div>{/if}
    {/snippet}
    {#snippet settingField(key: string, label: string)}
      {#if settings}
        {@const current = settings.values[key]}
        {@const baseline = settings.base_values[key]}
        {@const stored = settings.sources[key] === 'admin'}
        {@const dirty = draft[key] !== undefined}
        {@const reset = draft[key] === null}
        {@const value = reset ? baseline : (draft[key] ?? current)}
        {@const verificationUnavailable =
          key.startsWith('protection.pow.') && key.endsWith('_enabled')
            ? settings.proof_of_work_unavailable
            : undefined}
        <div
          class="setting"
          class:dirty
          class:invalid-field={fieldIssues(key).length > 0}
        >
          <div class="setting-head">
            <label for={key}>{label}</label>
            <span class="tag" class:stored
              >{stored
                ? sameSetting(current, baseline)
                  ? 'Set in database · same value'
                  : 'Set in database'
                : 'From configuration'}</span
            >
            {#if dirty}<span class="tag changed">Pending change</span>{/if}
          </div>
          <div class="setting-body">
            <div>
              {#if typeof current === 'boolean'}
                <input
                  id={key}
                  aria-invalid={fieldIssues(key).length ? true : undefined}
                  aria-describedby={fieldIssues(key).length
                    ? `${key}-errors`
                    : verificationUnavailable
                      ? `${key}-unavailable`
                      : undefined}
                  type="checkbox"
                  disabled={!!verificationUnavailable}
                  checked={value === true}
                  onchange={(event) => edit(key, event.currentTarget.checked)}
                />
              {:else if typeof current === 'number'}
                <input
                  id={key}
                  aria-invalid={fieldIssues(key).length ? true : undefined}
                  aria-describedby={fieldIssues(key).length
                    ? `${key}-errors`
                    : undefined}
                  class="field"
                  type="number"
                  min={key === 'code_execution.preload_retries'
                    ? 0
                    : key === 'code_execution.preload_timeout'
                      ? 1
                      : undefined}
                  max={key === 'code_execution.preload_retries'
                    ? 5
                    : key === 'code_execution.preload_timeout'
                      ? 900000
                      : undefined}
                  step={key.endsWith('_ratio') || key.endsWith('.per_minute')
                    ? 'any'
                    : 1}
                  value={typeof value === 'number' && Number.isFinite(value)
                    ? String(value)
                    : ''}
                  oninput={(event) =>
                    edit(key, event.currentTarget.valueAsNumber)}
                />
              {:else if key === 'code_execution.preload_mode'}
                <select
                  id={key}
                  aria-invalid={fieldIssues(key).length ? true : undefined}
                  aria-describedby={fieldIssues(key).length
                    ? `${key}-errors`
                    : undefined}
                  class="field"
                  value={String(value)}
                  onchange={(event) => edit(key, event.currentTarget.value)}
                >
                  {#each preloadModes as mode (mode.value)}
                    <option value={mode.value}>{mode.label}</option>
                  {/each}
                </select>
              {:else if key === 'room_defaults.default_language'}
                <select
                  id={key}
                  aria-invalid={fieldIssues(key).length ? true : undefined}
                  aria-describedby={fieldIssues(key).length
                    ? `${key}-errors`
                    : undefined}
                  class="field"
                  value={String(value)}
                  onchange={(event) => edit(key, event.currentTarget.value)}
                >
                  {#each languageIDs as id (id)}<option value={id}
                      >{languageLabel(id)}</option
                    >{/each}
                </select>
              {:else if Array.isArray(current)}
                <select
                  id={key}
                  aria-invalid={fieldIssues(key).length ? true : undefined}
                  aria-describedby={fieldIssues(key).length
                    ? `${key}-errors`
                    : undefined}
                  class="field"
                  multiple
                  size="5"
                  value={Array.isArray(value) ? value : []}
                  onchange={(event) =>
                    editLanguages(key, current, event.currentTarget)}
                >
                  {#each languageIDs as id (id)}<option value={id}
                      >{languageLabel(id)}</option
                    >{/each}
                </select>
              {:else}
                <input
                  id={key}
                  aria-invalid={fieldIssues(key).length ? true : undefined}
                  aria-describedby={fieldIssues(key).length
                    ? `${key}-errors`
                    : undefined}
                  class="field"
                  value={String(value)}
                  oninput={(event) => edit(key, event.currentTarget.value)}
                />
              {/if}
            </div>
            <div class="comparison">
              <div>
                Configuration <strong>{formatValue(baseline)}</strong>
                <small>· {sources[settings.base_sources[key]]}</small>
              </div>
              {#if stored}<div>
                  Database <strong>{formatValue(current)}</strong>
                </div>{/if}
              {#if dirty}
                <div class="pending-value">
                  {#if invalidNumber(key, value)}Enter a valid number.
                  {:else if reset}Will inherit <strong
                      >{formatValue(baseline)}</strong
                    >
                  {:else}Will save <strong>{formatValue(value)}</strong>{/if}
                </div>
              {/if}
            </div>
          </div>
          {#if key === 'context_tracking_enabled'}<p class="help">
              Applies to new rooms. Records ordinary participants’ tab
              visibility, window focus and connection loss; reviewer activity is
              excluded.
            </p>{/if}
          {#if verificationUnavailable}<p
              class="help"
              id={`${key}-unavailable`}
            >
              {verificationUnavailable} Leave verification disabled or configure
              HTTPS.
            </p>{/if}
          {@render fieldErrors(key)}
          {#if dirty || stored}
            <div class="field-actions">
              {#if !reset}<button
                  class="link"
                  type="button"
                  onclick={() => edit(key, null)}>Use configuration</button
                >{/if}
              {#if dirty}<button
                  class="link"
                  type="button"
                  onclick={() => delete draft[key]}>Undo edit</button
                >{/if}
            </div>
          {/if}
        </div>
      {/if}
    {/snippet}
    {#snippet budgetInput(key: string, label: string)}
      {#if settings}
        {@const value =
          draft[key] === null
            ? settings.base_values[key]
            : (draft[key] ?? settings.values[key])}
        <div class:budget-dirty={draft[key] !== undefined}>
          <input
            id={key}
            type="number"
            class="field"
            aria-label={label}
            aria-invalid={fieldIssues(key).length ? true : undefined}
            aria-describedby={fieldIssues(key).length
              ? `${key}-errors`
              : undefined}
            step={key.endsWith('.per_minute') ? 'any' : 1}
            value={typeof value === 'number' && Number.isFinite(value)
              ? String(value)
              : ''}
            oninput={(event) => edit(key, event.currentTarget.valueAsNumber)}
          />
          <small
            >Configuration: {formatValue(settings.base_values[key])} · {sources[
              settings.base_sources[key]
            ]}</small
          >
          {#if settings.sources[key] === 'admin'}<small
              >Database: {formatValue(settings.values[key])}</small
            >{/if}
          <div class="field-actions">
            {#if draft[key] !== null && (settings.sources[key] === 'admin' || draft[key] !== undefined)}
              <button type="button" class="link" onclick={() => edit(key, null)}
                >Use configuration</button
              >
            {/if}
            {#if draft[key] !== undefined}<button
                type="button"
                class="link"
                onclick={() => delete draft[key]}>Undo edit</button
              >{/if}
          </div>
          {@render fieldErrors(key)}
        </div>
      {/if}
    {/snippet}
    <div class="settings-layout">
      <nav class="groups" aria-label="Settings sections">
        {#each settingsSections as section (section.key)}
          {@const count = pending.filter(
            (field) => settingsSection(field.group).key === section.key,
          ).length}
          <button
            type="button"
            aria-current={section.key === group ? 'true' : undefined}
            onclick={() => {
              group = section.key;
              advanced = false;
            }}
          >
            {section.label}
            {#if count}<span class="draft-count" aria-label={`${count} pending`}
                >{count}</span
              >{/if}
          </button>
        {/each}
      </nav>
      <form novalidate onsubmit={(event) => void save(event)}>
        <div class="admin-card">
          <div class="admin-card-head group-title">
            <h3>{section.label}</h3>
          </div>
          {#if group === 'execution'}
            <p class="setting">
              Environment preparation changes apply to new rooms. Existing rooms
              keep their saved policy.
            </p>
          {/if}
          <fieldset disabled={busy}>
            {#each section.groups as fieldGroup (fieldGroup)}
              <h4>
                {settingsGroups.find((item) => item.key === fieldGroup)?.label}
              </h4>
              {#each groupFields(fieldGroup, false) as field (field.key)}
                {@render settingField(field.key, field.label)}
              {/each}
            {/each}
            {#if [...section.groups, ...section.advanced].some((key) => groupFields(key, true).length)}
              {@const count = pending.filter(
                (field) =>
                  settingsSection(field.group).key === group &&
                  advancedField(field.key, field.group),
              ).length}
              <details class="advanced" bind:open={advanced}>
                <summary
                  >Additional settings
                  {#if count}<span class="draft-count">{count} pending</span
                    >{/if}
                </summary>
                {#each [...section.groups, ...section.advanced] as fieldGroup (fieldGroup)}
                  {#if groupFields(fieldGroup, true).length}
                    <h4>
                      {settingsGroups.find((item) => item.key === fieldGroup)
                        ?.label}
                    </h4>
                    {#if fieldGroup === 'protection.limits'}
                      <div class="budget-scroll">
                        <table class="budgets">
                          <thead
                            ><tr
                              ><th>Operation</th><th>Requests per minute</th><th
                                >Burst requests</th
                              ></tr
                            ></thead
                          >
                          <tbody
                            >{#each requestScopes as scope (scope.key)}
                              <tr
                                ><th scope="row">{scope.label}</th>
                                <td
                                  >{@render budgetInput(
                                    `protection.limits.${scope.key}.per_minute`,
                                    `${scope.label}: requests per minute`,
                                  )}</td
                                >
                                <td
                                  >{@render budgetInput(
                                    `protection.limits.${scope.key}.burst`,
                                    `${scope.label}: burst requests`,
                                  )}</td
                                >
                              </tr>
                            {/each}</tbody
                          >
                        </table>
                      </div>
                    {:else}
                      {#each groupFields(fieldGroup, true) as field (field.key)}
                        {@render settingField(field.key, field.label)}
                      {/each}
                    {/if}
                  {/if}
                {/each}
              </details>
            {/if}
          </fieldset>
        </div>
        {#if settings.activation_pending}<p role="status">
            Settings are saved. Application is pending; the active version is {settings.active_version}.
            Reload to check the current status.
          </p>{/if}
        {#if error}<div class="error-summary" role="alert">
            <p>{error}</p>
            {#each issues as issue}
              {@const field = settingFields.find(
                (item) => item.key === issue.field,
              )}
              <p>
                {#if field}<button
                    type="button"
                    class="link"
                    onclick={() => void focusField(field.group, field.key)}
                    >{field.label}</button
                  >:
                {/if}{issue.message}
                {issue.hint}
              </p>
            {/each}
          </div>{/if}
        <div class="settings-actions">
          {#if pending.length}
            <div class="unsaved">
              Unsaved changes
              <button
                type="button"
                class="info"
                aria-label="Show unsaved changes"
                aria-haspopup="dialog"
                disabled={busy}
                onclick={() => (summary = 'pending')}>i</button
              >
            </div>
          {/if}
          <button type="button" disabled={busy} onclick={() => void reload()}>
            Reload settings
          </button>
          <button
            type="button"
            class="discard"
            disabled={busy || !pending.length}
            onclick={() => {
              draft = {};
              issues = [];
              error = '';
            }}>Discard edits</button
          >
          <button
            type="submit"
            class="primary"
            disabled={busy || invalid || conflict || !pending.length}
          >
            {pending.length
              ? `Save changes (${pending.length})`
              : 'Save settings'}
          </button>
        </div>
      </form>
    </div>
  {:else if error}
    <p class="danger" role="alert">{error}</p>
    <button type="button" disabled={busy} onclick={() => void reload()}
      >Reload settings</button
    >
  {:else}
    <p role="status">Loading settings…</p>
  {/if}
</section>
<div class="metrics-config"><MetricsSettings {onExpired} /></div>

<div role="status" aria-atomic="true" class="toast">
  {#if saved}<span>Changes saved</span>{/if}
</div>

{#if summary && settings}
  <Dialog
    wide
    title={summary === 'saved'
      ? 'Differences from configuration'
      : `Unsaved changes (${pending.length})`}
    onClose={() => (summary = undefined)}
  >
    {#if summary === 'saved'}
      <label class="show-all"
        ><input type="checkbox" bind:checked={includeEqual} /> Show all database
        overrides</label
      >
    {/if}
    {#if summaryRows.length}
      <div class="summary-scroll">
        <table>
          <thead
            ><tr
              ><th>Setting</th><th
                >{summary === 'saved' ? 'Configuration' : 'Current'}</th
              ><th>{summary === 'saved' ? 'Database' : 'After saving'}</th></tr
            ></thead
          >
          <tbody>
            {#each summaryRows as { group: fieldGroup, key, label } (key)}
              {@const current = settings.values[key]}
              {@const baseline = settings.base_values[key]}
              {@const value = draft[key]}
              <tr>
                <th scope="row"
                  ><button
                    type="button"
                    class="link"
                    onclick={() => void focusField(fieldGroup, key)}
                    >{label}</button
                  ><br /><code>{key}</code></th
                >
                {#if summary === 'saved'}
                  <td
                    >{formatValue(baseline)}<br /><small
                      >{sources[settings.base_sources[key]]}</small
                    ></td
                  >
                  <td
                    >{formatValue(
                      current,
                    )}{#if sameSetting(current, baseline)}<br /><small
                        >Same value</small
                      >{/if}</td
                  >
                {:else}
                  <td
                    >{formatValue(current)}<br /><small
                      >{sources[settings.sources[key]]}</small
                    ></td
                  >
                  <td>
                    {#if value === null}{formatValue(baseline)}<br /><small
                        >Inherit configuration · remove database override</small
                      >
                    {:else if invalidNumber(key, value)}Enter a valid number.
                    {:else}{formatValue(value)}<br /><small
                        >Set in database</small
                      >{/if}
                  </td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <p>{includeEqual ? 'No database overrides.' : 'No saved differences.'}</p>
    {/if}
    <div class="dialog-actions">
      <button type="button" onclick={() => (summary = undefined)}>Close</button>
    </div>
  </Dialog>
{/if}

<style>
  .metrics-config {
    margin-top: 20px;
  }
  h4 {
    margin: 0;
    padding: 14px 16px 6px;
  }
  .advanced {
    border-top: 1px solid var(--border);
  }
  .advanced summary {
    cursor: pointer;
    padding: 16px;
    font-weight: 650;
  }
  .help {
    color: var(--muted);
    font-size: 13px;
  }
  .field-error,
  .error-summary {
    color: var(--danger);
  }
  .error-summary {
    padding: 12px;
    border: 1px solid var(--danger);
    border-radius: var(--radius);
    margin-top: 12px;
  }
  .field-error p,
  .error-summary p {
    margin: 6px 0;
  }
  .invalid-field {
    box-shadow: inset 3px 0 var(--danger);
  }
  .budget-scroll {
    overflow-x: auto;
    padding: 12px 16px;
  }
  .budgets {
    width: 100%;
    border-collapse: collapse;
  }
  .budgets td,
  .budgets th {
    padding: 8px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
  }
  .budgets td {
    min-width: 150px;
  }
  .budgets input {
    width: 100%;
  }
  .budgets small {
    display: block;
    font-size: 11px;
  }
  .budget-dirty {
    border-left: 3px solid var(--warn);
    padding-left: 8px;
  }

  .settings-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 12px;
    align-items: center;
    margin-bottom: 20px;
  }
  .settings-head h2,
  .settings-head p,
  .group-title h3 {
    margin: 0;
  }
  .settings-head p {
    margin-top: 5px;
    color: var(--muted);
  }
  .settings-layout {
    display: grid;
    grid-template-columns: 200px minmax(0, 1fr);
    gap: 20px;
    align-items: start;
  }
  .groups {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .groups button {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    text-align: left;
    background: transparent;
    border-color: transparent;
  }
  .groups button[aria-current] {
    color: var(--accent);
    background: var(--accent-soft);
    border-color: var(--border);
    font-weight: 650;
  }
  .group-title {
    display: block;
  }
  small,
  code {
    color: var(--muted);
  }
  .summary-scroll code {
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  fieldset {
    border: 0;
    margin: 0;
    min-width: 0;
    padding: 0;
  }
  .setting {
    border-block-end: 1px solid var(--border);
    padding: 14px 16px;
  }
  .setting:last-child {
    border-block-end: 0;
  }
  .setting.dirty {
    background: var(--warn-soft);
    box-shadow: inset 3px 0 var(--warn);
  }
  .setting-head,
  .field-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    align-items: center;
  }
  .setting-head {
    margin-bottom: 8px;
  }
  .setting label {
    font-weight: 650;
  }
  .tag,
  .count {
    background: var(--soft);
    border-radius: 999px;
    padding: 2px 8px;
    font-size: 12px;
  }
  .tag.stored,
  .count {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tag.changed {
    background: var(--surface);
    color: var(--warn);
  }
  .count {
    font-weight: 700;
  }
  .setting-body {
    display: grid;
    grid-template-columns: minmax(120px, 1fr) minmax(0, 1.4fr);
    align-items: start;
    gap: 8px 18px;
  }
  .setting-body .field {
    font-family: var(--font);
  }
  .comparison {
    font-size: 13px;
    overflow-wrap: anywhere;
    line-height: 1.5;
  }
  .pending-value,
  .draft-count {
    color: var(--warn);
  }
  .field-actions {
    margin-top: 6px;
  }
  .link {
    min-height: 0;
    padding: 1px 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    text-align: left;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .settings-actions {
    position: sticky;
    bottom: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    margin-top: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .discard {
    margin-left: auto;
  }
  .unsaved {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    color: var(--muted);
  }
  .info {
    width: 27px;
    height: 27px;
    min-height: 0;
    padding: 0;
    border-radius: 50%;
    color: var(--accent);
    font-weight: 700;
  }
  .danger {
    color: var(--danger);
  }
  .toast {
    position: fixed;
    z-index: 3;
    bottom: 18px;
    right: 18px;
    pointer-events: none;
  }
  .toast span {
    display: block;
    padding: 10px 15px;
    border: 1px solid var(--live);
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--live) 12%, var(--surface));
    color: var(--live);
    box-shadow: var(--shadow);
    font-weight: 650;
  }
  .show-all {
    display: block;
    margin-bottom: 12px;
  }
  .summary-scroll {
    overflow: auto;
  }
  .summary-scroll table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
  }
  .summary-scroll th,
  .summary-scroll td {
    border-bottom: 1px solid var(--border);
    padding: 8px 10px;
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  .summary-scroll thead {
    background: var(--panel);
  }
  @media (max-width: 700px) {
    .settings-layout {
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
    }
    .groups {
      flex-direction: row;
      flex-wrap: wrap;
    }
  }
  @media (max-width: 440px) {
    .setting-body {
      grid-template-columns: 1fr;
    }
  }
</style>
