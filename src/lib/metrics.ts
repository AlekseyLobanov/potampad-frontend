import { request } from './api';

interface MetricDescriptor {
  name: string;
  labels: Record<string, string>;
  type: string;
}

export interface MetricSample extends MetricDescriptor {
  value: number | null;
}

export interface MetricSeries extends MetricDescriptor {
  values: (number | null)[];
}

export interface MetricsStatus {
  enabled: boolean;
  history_enabled: boolean;
  history_configured_enabled?: boolean;
  path?: string;
  sample_interval_ms: number;
  retention_ms: number;
  max_memory_bytes: number;
  used_memory_bytes: number;
  oldest_at: string | null;
  newest_at: string | null;
  collected_at: string | null;
  series: MetricSample[];
  sources?: Record<string, string>;
}

export interface MetricsHistory {
  timestamps: string[];
  series: MetricSeries[];
  step_ms: number;
  oldest_at: string | null;
  newest_at: string | null;
}

export interface TimeRange {
  from: number;
  to: number;
}

export const timePresets = [
  ['5m', 5 * 60_000],
  ['15m', 15 * 60_000],
  ['30m', 30 * 60_000],
  ['1h', 60 * 60_000],
  ['3h', 3 * 60 * 60_000],
  ['6h', 6 * 60 * 60_000],
  ['24h', 24 * 60 * 60_000],
] as const;

export function getMetrics(signal?: AbortSignal): Promise<MetricsStatus> {
  return request('/admin/metrics', { signal });
}

export function getMetricsHistory(
  range: TimeRange,
  interval: number,
  signal?: AbortSignal,
): Promise<MetricsHistory> {
  const sampleInterval = Math.max(1, interval);
  const step =
    Math.max(1, Math.ceil((range.to - range.from) / (sampleInterval * 600))) *
    sampleInterval;
  const query = new URLSearchParams({
    from: new Date(range.from).toISOString(),
    to: new Date(range.to).toISOString(),
    step: `${step}ms`,
  });
  return request(`/admin/metrics/history?${query}`, { signal });
}

export function localDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19);
}

export function parseRange(from: string, to: string): TimeRange | undefined {
  const start = Date.parse(from);
  const end = Date.parse(to);
  return Number.isFinite(start) && Number.isFinite(end) && start < end
    ? { from: start, to: end }
    : undefined;
}

export function shiftRange(range: TimeRange, factor: number): TimeRange {
  const shift = (range.to - range.from) * factor;
  return { from: range.from + shift, to: range.to + shift };
}

export function zoomOut(range: TimeRange): TimeRange {
  const half = (range.to - range.from) / 2;
  return { from: range.from - half, to: range.to + half };
}

export type Unit =
  | 'count'
  | 'rate'
  | 'bytes'
  | 'bytes/s'
  | 'bits/s'
  | 'seconds'
  | 'duration'
  | 'cores';

export function formatMetric(
  value: number | null | undefined,
  unit: Unit,
): string {
  if (value == null || !Number.isFinite(value)) return 'N/A';
  const decimal = (n: number) =>
    Number(n.toPrecision(3)).toLocaleString('en-US', {
      maximumFractionDigits: 3,
    });
  if (unit === 'bytes' || unit === 'bytes/s' || unit === 'bits/s') {
    const scale = unit === 'bits/s' ? 1000 : 1024;
    const labels =
      unit === 'bits/s'
        ? ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s', 'Tbit/s']
        : ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let n = value;
    let index = 0;
    while (Math.abs(n) >= scale && index < labels.length - 1) {
      n /= scale;
      index++;
    }
    return `${decimal(n)} ${labels[index]}${unit === 'bytes/s' ? '/s' : ''}`;
  }
  if (unit === 'seconds')
    return value < 1 ? `${decimal(value * 1000)} ms` : `${decimal(value)} s`;
  if (unit === 'duration') {
    if (value < 60) return `${decimal(value)} s`;
    if (value < 3600) return `${decimal(value / 60)} min`;
    if (value < 86400) return `${decimal(value / 3600)} h`;
    return `${decimal(value / 86400)} d`;
  }
  if (unit === 'cores') return `${decimal(value * 100)}%`;
  return `${decimal(value)}${unit === 'rate' ? '/s' : ''}`;
}

// Use the latest finite value only while the chart cursor has no selected point.
export function legendMetricValue(
  values: ArrayLike<number | null | undefined>,
  cursorIndex: number | null | undefined,
  selectedValue: number | null | undefined,
): number | null {
  if (cursorIndex != null) return selectedValue ?? null;
  for (let index = values.length - 1; index >= 0; index--) {
    const value = values[index];
    if (value != null && Number.isFinite(value)) return value;
  }
  return null;
}

export function currentValue(
  status: MetricsStatus | undefined,
  name: string,
): number | null {
  const series = status?.series?.filter((sample) => sample.name === name) ?? [];
  return series.length && series.every((sample) => sample.value != null)
    ? series.reduce((sum, sample) => sum + (sample.value ?? 0), 0)
    : null;
}

interface Selector {
  name: string;
  label: string;
  by?: string;
  filter?: Readonly<Record<string, string | readonly string[]>>;
  mode?: 'rate' | 'quantile';
  quantiles?: number[];
  multiplier?: number;
}

export interface ChartPanel {
  title: string;
  unit: Unit;
  selectors: Selector[];
  note?: string;
}

export interface PanelGroup {
  title: string;
  panels: ChartPanel[];
  optional?: boolean;
}

const gauge = (name: string, label: string, by?: string): Selector => ({
  name: `potampad_${name}`,
  label,
  by,
});
const rate = (
  name: string,
  label: string,
  by?: string,
  filter?: Selector['filter'],
): Selector => ({ ...gauge(name, label, by), mode: 'rate', filter });
const latency = (name: string, label = '', by?: string): Selector => ({
  ...gauge(name, label, by),
  mode: 'quantile',
  quantiles: [0.5, 0.95, 0.99],
});
const traffic = (name: string, label: string): Selector => ({
  ...rate(name, label, 'transport'),
  multiplier: 8,
});

export const metricGroups: PanelGroup[] = [
  {
    title: 'System resources',
    panels: [
      {
        title: 'CPU usage',
        unit: 'cores',
        selectors: [rate('process_cpu_seconds_total', 'Process CPU')],
        note: '100% represents one CPU core.',
      },
      {
        title: 'Process memory',
        unit: 'bytes',
        selectors: [
          gauge('process_resident_memory_bytes', 'RSS'),
          gauge('go_heap_bytes', 'Go heap'),
        ],
      },
      {
        title: 'Go goroutines',
        unit: 'count',
        selectors: [gauge('go_goroutines', 'Goroutines')],
      },
      {
        title: 'GC pause time per second',
        unit: 'seconds',
        selectors: [rate('go_gc_pause_seconds_total', 'GC pause')],
      },
      {
        title: 'GC cycles',
        unit: 'rate',
        selectors: [rate('go_gc_cycles_total', 'Cycles')],
      },
      {
        title: 'Local disk space',
        unit: 'bytes',
        selectors: [
          gauge('disk_free_bytes', 'Free'),
          gauge('disk_total_bytes', 'Total'),
        ],
      },
    ],
  },
  {
    title: 'API & network',
    panels: [
      {
        title: 'HTTP requests',
        unit: 'rate',
        selectors: [
          rate('http_requests_total', '', 'status', {
            group: ['api', 'admin', 'management', 'sync', 'history'],
          }),
        ],
      },
      {
        title: 'Requests in flight',
        unit: 'count',
        selectors: [gauge('http_requests_in_flight', '', 'group')],
      },
      {
        title: 'HTTP latency',
        unit: 'seconds',
        selectors: [
          {
            ...latency('http_request_duration_seconds'),
            filter: {
              group: ['api', 'admin', 'management', 'sync', 'history'],
            },
          },
        ],
        note: 'Ordinary request duration; stream bootstrap is shown below.',
      },
      {
        title: 'HTTP latency by group (p95)',
        unit: 'seconds',
        selectors: [
          {
            ...latency('http_request_duration_seconds', '', 'group'),
            quantiles: [0.95],
          },
        ],
      },
      {
        title: 'HTTP requests by group',
        unit: 'rate',
        selectors: [rate('http_requests_total', '', 'group')],
      },
      {
        title: 'Incoming traffic',
        unit: 'bits/s',
        selectors: [traffic('transport_received_bytes_total', '')],
        note: 'Application payload; excludes TCP/TLS overhead.',
      },
      {
        title: 'Outgoing traffic',
        unit: 'bits/s',
        selectors: [traffic('transport_sent_bytes_total', '')],
      },
    ],
  },
  {
    title: 'Database',
    panels: [
      {
        title: 'Connection pool',
        unit: 'count',
        selectors: [
          gauge('db_pool_open', 'Open'),
          gauge('db_pool_in_use', 'In use'),
          gauge('db_pool_idle', 'Idle'),
          gauge('db_pool_max', 'Limit'),
        ],
      },
      {
        title: 'Pool waits & SQLite busy',
        unit: 'rate',
        selectors: [
          rate('db_pool_wait_total', 'Pool waits'),
          rate('sqlite_busy_total', 'SQLite busy'),
        ],
      },
      {
        title: 'Pool wait time per second',
        unit: 'seconds',
        selectors: [rate('db_pool_wait_seconds_total', 'Wait time')],
      },
      {
        title: 'Database size',
        unit: 'bytes',
        selectors: [
          gauge('database_size_bytes', 'Database'),
          gauge('database_wal_bytes', 'SQLite WAL'),
        ],
      },
      {
        title: 'Storage operations',
        unit: 'rate',
        selectors: [rate('storage_operations_total', '', 'operation')],
      },
      {
        title: 'Storage latency',
        unit: 'seconds',
        selectors: [latency('storage_operation_duration_seconds')],
      },
      {
        title: 'Storage latency by operation (p95)',
        unit: 'seconds',
        selectors: [
          {
            ...latency('storage_operation_duration_seconds', '', 'operation'),
            quantiles: [0.95],
          },
        ],
      },
    ],
  },
  {
    title: 'Users & collaboration',
    panels: [
      {
        title: 'Connected rooms & participants',
        unit: 'count',
        selectors: [
          gauge('connected_rooms', 'Rooms'),
          gauge('presence_participants', 'Participants'),
          gauge('presence_clients', 'Clients'),
        ],
      },
      {
        title: 'Active stream connections',
        unit: 'count',
        selectors: [
          gauge('connections', 'Subscriptions'),
          gauge('active_streams', '', 'transport'),
        ],
      },
      {
        title: 'Stream opens & SSE replay',
        unit: 'rate',
        selectors: [
          rate('streams_total', '', 'transport'),
          rate('sse_replay_total', 'SSE replay'),
        ],
      },
      {
        title: 'Batches by outcome',
        unit: 'rate',
        selectors: [rate('batches_total', '', 'outcome')],
      },
      {
        title: 'Batch commit latency',
        unit: 'seconds',
        selectors: [latency('batch_duration_seconds', '', 'transport')],
      },
      {
        title: 'Stream bootstrap latency',
        unit: 'seconds',
        selectors: [
          latency('stream_bootstrap_duration_seconds', '', 'transport'),
        ],
      },
      {
        title: 'Replay & export latency',
        unit: 'seconds',
        selectors: [
          latency('replay_duration_seconds', 'Replay'),
          latency('export_duration_seconds', 'Export'),
        ],
      },
      {
        title: 'Client sync latency',
        unit: 'seconds',
        selectors: [
          latency('client_echo_duration_seconds', 'Echo'),
          latency('client_pending_age_seconds', 'Pending'),
        ],
      },
      {
        title: 'Client recovery',
        unit: 'rate',
        selectors: [
          rate('client_sse_fallback_total', 'SSE fallback'),
          rate('client_stale_retry_total', 'Stale retries'),
        ],
      },
    ],
  },
  {
    title: 'Errors & operations',
    panels: [
      {
        title: 'HTTP server errors',
        unit: 'rate',
        selectors: [
          rate('http_requests_total', '', 'group', { status: '5xx' }),
        ],
      },
      {
        title: 'HTTP client errors',
        unit: 'rate',
        selectors: [
          rate('http_requests_total', '', 'group', { status: '4xx' }),
        ],
      },
      {
        title: 'Stream I/O errors',
        unit: 'rate',
        selectors: [rate('stream_errors_total', '', 'transport')],
      },
      {
        title: 'Rejected batches',
        unit: 'rate',
        selectors: [
          rate('batches_total', '', 'reason', { outcome: 'rejected' }),
        ],
      },
      {
        title: 'Storage outcomes',
        unit: 'rate',
        selectors: [rate('storage_operations_total', '', 'outcome')],
      },
      {
        title: 'Configuration refreshes',
        unit: 'rate',
        selectors: [rate('config_refresh_runs_total', '', 'result')],
      },
      {
        title: 'Configuration refresh latency',
        unit: 'seconds',
        selectors: [latency('config_refresh_duration_seconds')],
      },
    ],
  },
];

function filterMatches(
  labels: Record<string, string>,
  filter?: Selector['filter'],
): boolean {
  return Object.entries(filter ?? {}).every(([key, value]) =>
    typeof value === 'string'
      ? labels[key] === value
      : value.includes(labels[key]),
  );
}

function groups(
  series: MetricSeries[],
  by?: string,
): Map<string, MetricSeries[]> {
  const result = new Map<string, MetricSeries[]>();
  for (const item of series) {
    const key = by ? (item.labels[by] ?? '') : '';
    const list = result.get(key);
    if (list) list.push(item);
    else result.set(key, [item]);
  }
  return result;
}

function total(series: MetricSeries[], index: number): number | null {
  let value = 0;
  for (const item of series) {
    const n = item.values[index];
    if (n == null || !Number.isFinite(n)) return null;
    value += n;
  }
  return series.length ? value : null;
}

function delta(
  series: MetricSeries[],
  start: number,
  end: number,
): number | null {
  let sum = 0;
  for (const item of series) {
    const first = item.values[start];
    const last = item.values[end];
    if (
      first == null ||
      last == null ||
      !Number.isFinite(first) ||
      !Number.isFinite(last)
    )
      return null;
    let previous = first;
    for (let i = start + 1; i <= end; i++) {
      const next = item.values[i];
      if (next == null || !Number.isFinite(next) || next < previous)
        return null;
      previous = next;
    }
    sum += last - first;
  }
  return series.length ? sum : null;
}

function windowStart(
  times: number[],
  index: number,
  stepSeconds: number,
  sampleSeconds: number,
): number | undefined {
  let previous = index;
  while (previous > 0) {
    if (times[previous] - times[previous - 1] > stepSeconds * 1.5)
      return undefined;
    previous--;
    if (times[index] - times[previous] >= sampleSeconds * 1.8) return previous;
  }
  return undefined;
}

export function histogramQuantile(
  buckets: [number, number][],
  quantile: number,
): number | null {
  const last = buckets.at(-1);
  if (
    !last ||
    last[0] !== Infinity ||
    last[1] <= 0 ||
    !Number.isFinite(last[1])
  )
    return null;
  let previousCount = 0;
  let lower = 0;
  for (const [upper, count] of buckets) {
    if (count < previousCount || upper < lower || !Number.isFinite(count))
      return null;
    previousCount = count;
    lower = upper;
  }
  previousCount = 0;
  lower = 0;
  const rank = last[1] * quantile;
  for (const [upper, count] of buckets) {
    if (count < previousCount || upper < lower || !Number.isFinite(count))
      return null;
    if (count >= rank) {
      if (upper === Infinity) return lower;
      return count === previousCount
        ? upper
        : lower +
            ((upper - lower) * (rank - previousCount)) /
              (count - previousCount);
    }
    previousCount = count;
    lower = upper;
  }
  return null;
}

export interface PlotSeries {
  label: string;
  values: (number | null)[];
}

export interface PlotData {
  timestamps: number[];
  series: PlotSeries[];
}

export function panelData(
  panel: ChartPanel,
  history: MetricsHistory | undefined,
  sampleInterval: number,
): PlotData {
  if (!history) return { timestamps: [], series: [] };
  const times = history.timestamps.map(
    (timestamp) => Date.parse(timestamp) / 1000,
  );
  const stepSeconds = Math.max(
    1,
    history.step_ms / 1000 || sampleInterval / 1000,
  );
  const sampleSeconds = Math.max(1, sampleInterval / 1000);
  const starts = times.map((_, index) =>
    windowStart(times, index, stepSeconds, sampleSeconds),
  );
  const output: PlotSeries[] = [];
  for (const selector of panel.selectors) {
    const name =
      selector.mode === 'quantile' ? `${selector.name}_bucket` : selector.name;
    const selected = history.series.filter(
      (series) =>
        series.name === name && filterMatches(series.labels, selector.filter),
    );
    for (const [key, list] of groups(selected, selector.by)) {
      const label = [selector.label, key].filter(Boolean).join(' · ');
      if (selector.mode === 'quantile') {
        const buckets = [...groups(list, 'le')]
          .map(([bound, bucket]) => ({
            upper: bound === '+Inf' ? Infinity : Number(bound),
            bucket,
          }))
          .sort((a, b) => a.upper - b.upper);
        for (const quantile of selector.quantiles ?? []) {
          output.push({
            label: `${label ? `${label} · ` : ''}p${Math.round(quantile * 100)}`,
            values: times.map((_, index) => {
              const start = starts[index];
              if (start === undefined) return null;
              const deltas: [number, number][] = [];
              for (const { upper, bucket } of buckets) {
                const value = delta(bucket, start, index);
                if (value === null || Number.isNaN(upper)) return null;
                deltas.push([upper, value]);
              }
              return histogramQuantile(deltas, quantile);
            }),
          });
        }
      } else {
        output.push({
          label: label || selector.name,
          values: times.map((_, index) => {
            if (selector.mode !== 'rate') return total(list, index);
            const start = starts[index];
            if (start === undefined) return null;
            const change = delta(list, start, index);
            return change === null
              ? null
              : (change * (selector.multiplier ?? 1)) /
                  (times[index] - times[start]);
          }),
        });
      }
    }
  }
  // Insert an explicit gap so canvas paths never join across missed samples.
  const timestamps: number[] = [];
  const series = output.map(({ label }) => ({
    label,
    values: [] as (number | null)[],
  }));
  for (let i = 0; i < times.length; i++) {
    if (i > 0 && times[i] - times[i - 1] > stepSeconds * 1.5) {
      timestamps.push((times[i] + times[i - 1]) / 2);
      for (const item of series) item.values.push(null);
    }
    timestamps.push(times[i]);
    series.forEach((item, index) => item.values.push(output[index].values[i]));
  }
  // Rejection reason labels are bounded but numerous. Hide reasons with no observed events during this range.
  return {
    timestamps,
    series:
      panel.title === 'Rejected batches'
        ? series.filter((item) => item.values.some((n) => n != null && n > 0))
        : series,
  };
}
