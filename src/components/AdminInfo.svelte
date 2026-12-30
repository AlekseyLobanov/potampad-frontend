<script lang="ts">
  import { onMount } from 'svelte';
  import { getHealth, healthReason, type InstanceHealth } from '../lib/health';
  import { ApiError } from '../lib/api';
  import {
    currentValue,
    formatMetric,
    getMetrics,
    getMetricsHistory,
    localDateTime,
    metricGroups,
    panelData,
    parseRange,
    shiftRange,
    timePresets,
    zoomOut,
    type MetricsHistory,
    type MetricsStatus,
    type TimeRange,
    type Unit,
    type ChartPanel,
  } from '../lib/metrics';
  import MetricsChart from './MetricsChart.svelte';

  let { onExpired }: { onExpired: () => void } = $props();
  const defaultPreset = '15m';
  let preset = $state<string>(defaultPreset);
  let refreshSeconds = $state(5);
  let paused = $state(false);
  let now = $state(Date.now());
  const initialRange = { from: Date.now() - 15 * 60_000, to: Date.now() };
  let range = $state<TimeRange>(initialRange);
  let fromInput = $state(localDateTime(initialRange.from));
  let toInput = $state(localDateTime(initialRange.to));
  let editingDates = false;
  let rangeError = $state('');
  let status = $state.raw<MetricsStatus>();
  let history = $state.raw<MetricsHistory>();
  let diagnosis = $state.raw<InstanceHealth>();
  let healthError = $state('');
  let healthReceivedAt = $state<number>();
  let healthNow = $state(performance.now());
  const healthTimeoutMs = 5000;
  const metricsTimeoutMs = 10000;
  const healthStale = $derived(
    !!healthError ||
      (healthReceivedAt !== undefined &&
        healthNow - healthReceivedAt > refreshSeconds * 1000 + healthTimeoutMs),
  );
  let busy = $state(false);
  let error = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let healthTimer: ReturnType<typeof setTimeout> | undefined;
  let activeHealth: AbortController | undefined;
  let mounted = false;

  const availableFrom = $derived(
    status?.oldest_at ? Date.parse(status.oldest_at) : undefined,
  );
  const availableTo = $derived(
    status?.newest_at ? Date.parse(status.newest_at) : undefined,
  );
  const retained = $derived(
    availableFrom === undefined || availableTo === undefined
      ? null
      : Math.max(0, availableTo - availableFrom),
  );
  const collected = $derived(
    status?.collected_at ? Date.parse(status.collected_at) : undefined,
  );
  const age = $derived(
    collected === undefined ? null : Math.max(0, now - collected),
  );
  const stale = $derived(
    age !== null &&
      status?.history_enabled &&
      age > status.sample_interval_ms * 3,
  );

  const databaseSizeAt = $derived(
    currentValue(
      status,
      'potampad_database_size_last_success_timestamp_seconds',
    ),
  );
  const databaseSizeAge = $derived(
    databaseSizeAt === null || databaseSizeAt <= 0
      ? null
      : Math.max(0, now - databaseSizeAt * 1000),
  );
  const panels = $derived(
    metricGroups.map((group) => ({
      ...group,
      panels: group.panels.map((panel) => ({
        panel,
        data: panelData(panel, history, status?.sample_interval_ms ?? 5000),
      })),
    })),
  );
  const overviewRates = [
    {
      title: 'CPU',
      unit: 'cores',
      selectors: [
        {
          name: 'potampad_process_cpu_seconds_total',
          label: 'CPU',
          mode: 'rate',
        },
      ],
    },
    {
      title: 'API requests',
      unit: 'rate',
      selectors: [
        {
          name: 'potampad_http_requests_total',
          label: 'Requests',
          mode: 'rate',
          filter: { group: ['api', 'admin', 'management', 'sync', 'history'] },
        },
      ],
    },
    {
      title: 'HTTP 5xx',
      unit: 'rate',
      selectors: [
        {
          name: 'potampad_http_requests_total',
          label: 'Errors',
          mode: 'rate',
          filter: { status: '5xx' },
        },
      ],
    },
  ] as const satisfies readonly ChartPanel[];
  const rateValues = $derived(
    overviewRates.map(
      (panel) =>
        panelData(
          panel,
          history,
          status?.sample_interval_ms ?? 5000,
        ).series[0]?.values.at(-1) ?? null,
    ),
  );
  const gauges: { label: string; name: string; unit: Unit }[] = [
    {
      label: 'Uptime',
      name: 'potampad_process_uptime_seconds',
      unit: 'duration',
    },
    {
      label: 'Memory (RSS)',
      name: 'potampad_process_resident_memory_bytes',
      unit: 'bytes',
    },
    { label: 'Active rooms', name: 'potampad_connected_rooms', unit: 'count' },
    {
      label: 'Participants',
      name: 'potampad_presence_participants',
      unit: 'count',
    },
    { label: 'Connections', name: 'potampad_connections', unit: 'count' },
  ];

  function updateInputs() {
    if (editingDates) return;
    fromInput = localDateTime(range.from);
    toInput = localDateTime(range.to);
  }

  function setMovingRange(nextStatus: MetricsStatus) {
    if (preset === 'absolute') return;
    const end = Date.now();
    const span = timePresets.find(([key]) => key === preset)?.[1];
    const oldest = nextStatus.oldest_at
      ? Date.parse(nextStatus.oldest_at)
      : undefined;
    range = {
      from:
        preset === 'all' && oldest !== undefined
          ? Math.min(oldest, end - 1)
          : end - (span ?? 15 * 60_000),
      to: end,
    };
    updateInputs();
  }

  function scheduleMetrics() {
    clearTimeout(timer);
    if (mounted && !paused && !active)
      timer = setTimeout(() => void refreshMetrics(), refreshSeconds * 1000);
  }

  function scheduleHealth() {
    clearTimeout(healthTimer);
    if (mounted && !paused && !activeHealth)
      healthTimer = setTimeout(
        () => void refreshHealth(),
        refreshSeconds * 1000,
      );
  }

  async function refreshHealth() {
    clearTimeout(healthTimer);
    activeHealth?.abort();
    const controller = new AbortController();
    activeHealth = controller;
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(healthTimeoutMs),
    ]);
    try {
      const result = await getHealth(signal);
      if (signal.aborted || activeHealth !== controller) return;
      diagnosis = result;
      healthReceivedAt = performance.now();
      healthNow = healthReceivedAt;
      healthError = '';
    } catch (failure) {
      if (controller.signal.aborted || activeHealth !== controller) return;
      if (failure instanceof ApiError && failure.status === 401) {
        expireSession();
        return;
      }
      if (failure instanceof ApiError && failure.status === 404) {
        diagnosis = undefined;
        healthReceivedAt = undefined;
        healthError = 'Diagnostics unavailable on this server.';
      } else {
        healthError =
          'Health refresh failed. Last available data may be stale.';
      }
    } finally {
      if (activeHealth === controller) {
        activeHealth = undefined;
        scheduleHealth();
      }
    }
  }

  async function refreshMetrics() {
    clearTimeout(timer);
    active?.abort();
    const controller = new AbortController();
    active = controller;
    busy = true;
    error = '';
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(metricsTimeoutMs),
      ]);
      const next = await getMetrics(signal);
      if (signal.aborted || active !== controller) return;
      status = next;
      now = Date.now();
      if (next.enabled && next.history_enabled) {
        setMovingRange(next);
        const historySignal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(metricsTimeoutMs),
        ]);
        const result = await getMetricsHistory(
          range,
          next.sample_interval_ms,
          historySignal,
        );
        if (historySignal.aborted || active !== controller) return;
        history = result;
      } else {
        history = undefined;
      }
    } catch (failure) {
      if (controller.signal.aborted || active !== controller) return;
      if (failure instanceof ApiError && failure.status === 401) {
        expireSession();
        return;
      }
      error =
        'Metrics could not be refreshed. Showing the last available data.';
    } finally {
      if (active === controller) {
        active = undefined;
        busy = false;
        scheduleMetrics();
      }
    }
  }

  function stopPolling() {
    mounted = false;
    clearTimeout(timer);
    clearTimeout(healthTimer);
    active?.abort();
    activeHealth?.abort();
  }

  function expireSession() {
    if (!mounted) return;
    stopPolling();
    diagnosis = undefined;
    healthReceivedAt = undefined;
    onExpired();
  }

  function refresh() {
    void refreshHealth();
    void refreshMetrics();
  }

  onMount(() => {
    mounted = true;
    refresh();
    // Freshness advances even when metrics are blocked or polling is paused.
    const ageTimer = setInterval(() => {
      now = Date.now();
      healthNow = performance.now();
    }, 1000);
    return () => {
      stopPolling();
      clearInterval(ageTimer);
    };
  });

  function selectPreset(next: string) {
    preset = next;
    editingDates = false;
    rangeError = '';
    if (status) setMovingRange(status);
    history = undefined;
    void refresh();
  }

  function setAbsolute(next: TimeRange) {
    preset = 'absolute';
    range = next;
    editingDates = false;
    rangeError = '';
    updateInputs();
    history = undefined;
    void refresh();
  }

  function applyDates(event: SubmitEvent) {
    event.preventDefault();
    const selected = parseRange(fromInput, toInput);
    if (!selected) {
      rangeError = 'Choose a start time before the end time.';
      return;
    }
    setAbsolute(selected);
  }

  function togglePause() {
    paused = !paused;
    if (paused) {
      clearTimeout(timer);
      clearTimeout(healthTimer);
    } else refresh();
  }

  function changeRefresh(event: Event) {
    refreshSeconds = Number((event.currentTarget as HTMLSelectElement).value);
    scheduleMetrics();
    scheduleHealth();
  }

  function timeLabel(timestamp: number | undefined) {
    return timestamp === undefined ? '—' : new Date(timestamp).toLocaleString();
  }
</script>

<section class="info" aria-label="Operational dashboard">
  <div class="dashboard-title">
    <div>
      <h2>System overview</h2>
      <p>
        Current instance · {status?.enabled ? 'Prometheus metrics' : 'Metrics'}
      </p>
    </div>
    <div class="health" aria-live="polite">
      {#if diagnosis}
        <span
          class="health-pill"
          class:good={diagnosis.status === 'ok' && !healthStale}
          class:bad={diagnosis.status !== 'ok' || healthStale}
        >
          <span class="dot"></span>{healthStale
            ? 'Health data stale'
            : diagnosis.status}
        </span>
      {/if}
      {#if collected !== undefined}<small
          >Last sample {timeLabel(collected)}{stale ? ' · stale' : ''} ({formatMetric(
            (age ?? 0) / 1000,
            'duration',
          )} ago)</small
        >{/if}
    </div>
  </div>
  {#if healthError}<p role="status">{healthError}</p>{/if}
  {#if diagnosis}
    <section aria-label="Instance health" class="notice">
      <strong
        >Live: {diagnosis.live ? 'yes' : 'no'} · Ready: {diagnosis.ready
          ? 'yes'
          : 'no'}</strong
      >
      <p>
        Checked {new Date(diagnosis.checked_at).toLocaleString()}{healthStale
          ? ' · stale'
          : ''}
      </p>
      <ul class="health-checks">
        {#each Object.entries(diagnosis.checks) as [name, check] (name)}
          <li>
            <strong>{name.replace(/_/g, ' ')}</strong> · {check.status}
            {#if check.reason}
              · {healthReason(check.reason)}{/if}
            {#if check.last_success_at}<small>
                · Last success {new Date(
                  check.last_success_at,
                ).toLocaleString()}</small
              >{/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if error}<p class="error-banner" role="alert">{error}</p>{/if}
  {#if !status && busy}<p role="status">Loading metrics…</p>
  {:else if !status}<button type="button" onclick={() => void refresh()}
      >Retry</button
    >
  {:else if !status.enabled}
    <div class="notice">
      <strong>Metrics are disabled</strong>
      <p>
        Enable <code>metrics.enabled</code> in the server configuration and restart
        PotamPad.
      </p>
      <button type="button" onclick={() => void refresh()} disabled={busy}
        >Refresh</button
      >
    </div>
  {:else}
    <div class="cards" aria-label="Current values">
      {#each gauges as gauge (gauge.name)}<article class="stat">
          <span>{gauge.label}</span><strong
            >{formatMetric(
              currentValue(status, gauge.name),
              gauge.unit,
            )}</strong
          >
        </article>{/each}
      {#each overviewRates as item, index (item.title)}<article class="stat">
          <span>{item.title} <small>latest in range</small></span><strong
            >{formatMetric(rateValues[index], item.unit)}</strong
          >
        </article>{/each}
    </div>
    {#if !status.history_enabled}
      <div class="notice">
        <strong>History is disabled</strong>
        <p>
          Current measurements are available. Enable <code
            >metrics.history.enabled</code
          > in the server configuration to view charts.
        </p>
        <button type="button" disabled={busy} onclick={() => void refresh()}
          >Refresh</button
        >
      </div>
    {:else}
      <div class="range-bar">
        <div class="range-actions">
          <label
            >Time range <select
              value={preset}
              onchange={(event) => selectPreset(event.currentTarget.value)}
            >
              {#each timePresets as [key] (key)}<option value={key}
                  >Last {key}</option
                >{/each}
              <option value="all">All available</option><option value="absolute"
                >Absolute range</option
              >
            </select></label
          >
          <div class="range-buttons">
            <button
              type="button"
              title="Previous range"
              onclick={() => setAbsolute(shiftRange(range, -1))}
              aria-label="Previous range">‹</button
            >
            <button
              type="button"
              title="Next range"
              onclick={() => setAbsolute(shiftRange(range, 1))}
              aria-label="Next range">›</button
            >
            <button type="button" onclick={() => setAbsolute(zoomOut(range))}
              >Zoom out</button
            >
            <button type="button" onclick={() => selectPreset(defaultPreset)}
              >Reset</button
            >
          </div>
          <span class="spacer"></span>
          <label
            >Auto-refresh <select
              value={refreshSeconds}
              onchange={changeRefresh}
            >
              {#each [5, 15, 30, 60] as seconds (seconds)}<option
                  value={seconds}>{seconds}s</option
                >{/each}
            </select></label
          >
          <button type="button" onclick={togglePause} aria-pressed={paused}
            >{paused ? 'Resume' : 'Pause'}</button
          >
          <button type="button" onclick={() => void refresh()} disabled={busy}
            >Refresh</button
          >
        </div>
        <form class="absolute-range" onsubmit={applyDates}>
          <label
            >From <input
              type="datetime-local"
              step="1"
              bind:value={fromInput}
              oninput={() => (editingDates = true)}
              required
            /></label
          >
          <label
            >To <input
              type="datetime-local"
              step="1"
              bind:value={toInput}
              oninput={() => (editingDates = true)}
              required
            /></label
          >
          <button type="submit">Apply</button>
          <small>{Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
        </form>
        {#if rangeError}<p class="range-error" role="alert">
            {rangeError}
          </p>{/if}
        <div class="range-meta">
          <span
            >Available: {availableFrom === undefined
              ? 'No history yet'
              : `${timeLabel(availableFrom)} – ${timeLabel(availableTo)}`}</span
          >
          <span
            >Retained {formatMetric(
              retained === null ? null : retained / 1000,
              'duration',
            )}</span
          >
          <span
            >Buffer {formatMetric(status.used_memory_bytes, 'bytes')} / {formatMetric(
              status.max_memory_bytes,
              'bytes',
            )}</span
          >
          <span
            >Sample every {formatMetric(
              status.sample_interval_ms / 1000,
              'duration',
            )}</span
          >
        </div>
        {#if availableFrom === undefined}<p class="availability" role="status">
            Waiting for the first retained sample. A very small memory limit may
            prevent history from being retained.
          </p>
        {:else if range.from < availableFrom || (availableTo !== undefined && range.to > availableTo + status.sample_interval_ms * 1.5)}<p
            class="availability"
          >
            Part of the selected range is outside retained history.
          </p>{/if}
        <p class="chart-help">
          Drag over any chart to zoom all charts. Click a legend entry to hide
          or show its series. Rates use consecutive samples over at least two
          collection intervals.
        </p>
      </div>
      {#each panels as group (group.title)}
        <section class="panel-section" aria-label={group.title}>
          <h2>{group.title}</h2>
          {#if group.title === 'Database'}<p
              class="database-freshness"
              class:old={databaseSizeAge !== null && databaseSizeAge > 330_000}
            >
              Database size last measured: {databaseSizeAge === null
                ? 'N/A'
                : `${timeLabel((databaseSizeAt ?? 0) * 1000)} (${formatMetric(databaseSizeAge / 1000, 'duration')} ago)${databaseSizeAge > 330_000 ? ' · stale' : ''}`}
            </p>{/if}
          <div class="charts">
            {#each group.panels as { panel, data } (panel.title)}
              <MetricsChart {panel} {data} {range} onZoom={setAbsolute} />
            {/each}
          </div>
        </section>
      {/each}
    {/if}
  {/if}
</section>

<style>
  .health-checks {
    overflow-wrap: anywhere;
    padding-left: 1.25rem;
  }
  .info {
    display: grid;
    gap: 16px;
    max-width: 1800px;
  }
  .dashboard-title {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  h2 {
    font-size: 15px;
    margin: 0 0 8px;
  }
  .dashboard-title h2 {
    font-size: 21px;
  }
  .dashboard-title p {
    margin: 0;
    color: var(--muted);
    font-size: 12px;
  }
  .health {
    display: grid;
    gap: 6px;
    justify-items: end;
  }
  .health-pill {
    display: inline-flex;
    gap: 7px;
    align-items: center;
    padding: 5px 9px;
    border-radius: 6px;
    background: var(--soft);
    font-weight: 650;
    color: var(--muted);
  }
  .health-pill.good {
    color: var(--live);
  }
  .health-pill.bad {
    color: var(--danger);
    background: var(--danger-bg);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }
  .health small {
    color: var(--muted);
    font-size: 11px;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 10px;
  }
  .stat,
  .range-bar,
  .notice {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    padding: 12px;
  }
  .stat {
    min-height: 78px;
    display: grid;
    align-content: space-between;
    gap: 8px;
  }
  .stat span {
    color: var(--muted);
    font-size: 12px;
  }
  .stat small {
    font-size: 10px;
  }
  .stat strong {
    font-size: 22px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .range-bar {
    display: grid;
    gap: 10px;
  }
  .range-actions,
  .absolute-range,
  .range-buttons {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .range-actions label,
  .absolute-range label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  select,
  input {
    font: inherit;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--field-border);
    border-radius: var(--radius);
    padding: 7px;
  }
  .range-bar button {
    padding: 6px 10px;
    font-size: 12px;
  }
  .absolute-range input {
    max-width: 100%;
  }
  .range-meta {
    display: flex;
    gap: 6px 18px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--muted);
    border-top: 1px solid var(--border);
    padding-top: 10px;
  }
  .range-error,
  .error-banner {
    color: var(--danger);
  }
  .error-banner {
    padding: 10px;
    border-radius: var(--radius);
    background: var(--danger-bg);
    margin: 0;
  }
  .availability,
  .chart-help {
    color: var(--muted);
    margin: 0;
    font-size: 12px;
  }
  .availability {
    color: var(--warn);
  }
  .charts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 400px), 1fr));
    gap: 12px;
  }
  .database-freshness {
    margin: 0 0 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .database-freshness.old {
    color: var(--warn);
  }
  .panel-section {
    min-width: 0;
  }
  .notice p {
    margin: 8px 0;
    color: var(--muted);
  }
  @media (max-width: 640px) {
    .health {
      justify-items: start;
    }
    .absolute-range label {
      flex-wrap: wrap;
    }
  }
</style>
