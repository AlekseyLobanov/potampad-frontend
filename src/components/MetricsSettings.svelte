<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError } from '../lib/api';
  import { getMetrics, formatMetric, type MetricsStatus } from '../lib/metrics';

  let { onExpired }: { onExpired: () => void } = $props();
  let status = $state.raw<MetricsStatus>();
  let failed = $state(false);
  const value = $derived(status);
  function source(key: string) {
    const kind = value?.sources?.[key];
    return kind === 'toml'
      ? 'TOML'
      : kind === 'environment'
        ? 'Environment'
        : kind === 'default'
          ? 'Built-in default'
          : undefined;
  }

  onMount(() => {
    const controller = new AbortController();
    void getMetrics(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) status = response;
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onExpired();
        failed = true;
      });
    return () => controller.abort();
  });
</script>

<section class="configuration" aria-label="Metrics configuration">
  <h3>Metrics</h3>
  <p>Configured on the server. Restart required to apply changes.</p>
  {#if value}
    <dl>
      <div>
        <dt>Collection</dt>
        <dd>{value.enabled ? 'Enabled' : 'Disabled'}</dd>
        {#if source('metrics.enabled')}<small>{source('metrics.enabled')}</small
          >{/if}
      </div>
      {#if value.path}<div>
          <dt>Scrape path</dt>
          <dd><code>{value.path}</code></dd>
          {#if source('metrics.path')}<small>{source('metrics.path')}</small
            >{/if}
        </div>{/if}
      <div>
        <dt>History</dt>
        <dd>
          {(value.history_configured_enabled ?? value.history_enabled)
            ? 'Enabled'
            : 'Disabled'}
          {#if value.history_configured_enabled && !value.history_enabled}<small
              >Inactive while collection is disabled</small
            >{/if}
        </dd>
        {#if source('metrics.history.enabled')}<small
            >{source('metrics.history.enabled')}</small
          >{/if}
      </div>
      <div>
        <dt>Sample interval</dt>
        <dd>{formatMetric(value.sample_interval_ms / 1000, 'duration')}</dd>
        {#if source('metrics.history.sample_interval')}<small
            >{source('metrics.history.sample_interval')}</small
          >{/if}
      </div>
      <div>
        <dt>Retention</dt>
        <dd>{formatMetric(value.retention_ms / 1000, 'duration')}</dd>
        {#if source('metrics.history.retention')}<small
            >{source('metrics.history.retention')}</small
          >{/if}
      </div>
      <div>
        <dt>Memory limit</dt>
        <dd>{formatMetric(value.max_memory_bytes, 'bytes')}</dd>
        {#if source('metrics.history.max_memory')}<small
            >{source('metrics.history.max_memory')}</small
          >{/if}
      </div>
    </dl>
  {:else if failed}<p role="status">Metrics configuration is unavailable.</p>
  {:else}<p role="status">Loading metrics configuration…</p>{/if}
</section>

<style>
  .configuration {
    padding: 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  h3 {
    font-size: 14px;
    margin: 0 0 8px;
  }
  p {
    color: var(--muted);
    margin: 0 0 12px;
    font-size: 12px;
  }
  dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 12px;
    margin: 0;
  }
  dt {
    color: var(--muted);
    font-size: 12px;
    margin-bottom: 4px;
  }
  small {
    font-size: 11px;
    color: var(--muted);
  }
  dd small {
    display: block;
    font-weight: normal;
    margin-top: 2px;
  }
  dd {
    margin: 0;
    font-weight: 600;
  }
</style>
