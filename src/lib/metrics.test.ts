import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  currentValue,
  formatMetric,
  getMetrics,
  getMetricsHistory,
  histogramQuantile,
  localDateTime,
  legendMetricValue,
  metricGroups,
  panelData,
  parseRange,
  shiftRange,
  zoomOut,
  type ChartPanel,
  type MetricsHistory,
  type MetricsStatus,
} from './metrics';

const t = Date.parse('2026-12-27T00:00:00Z');
const history = (
  timestamps: number[],
  series: MetricsHistory['series'],
): MetricsHistory => ({
  timestamps: timestamps.map((seconds) =>
    new Date(t + seconds * 1000).toISOString(),
  ),
  series,
  step_ms: 5000,
  oldest_at: null,
  newest_at: null,
});
const series = (
  name: string,
  values: (number | null)[],
  labels: Record<string, string> = {},
  type = 'counter',
) => ({ name, values, labels, type });
const panel: ChartPanel = {
  title: 'Rate',
  unit: 'rate',
  selectors: [{ name: 'events_total', label: 'Events', mode: 'rate' }],
};

afterEach(() => vi.unstubAllGlobals());

describe('metrics range and request contracts', () => {
  it('converts range inputs and zooms without changing relative durations', () => {
    const from = localDateTime(t);
    expect(parseRange(from, localDateTime(t + 60_000))).toEqual({
      from: t,
      to: t + 60_000,
    });
    expect(parseRange(from, from)).toBeUndefined();
    expect(parseRange('invalid', from)).toBeUndefined();
    expect(zoomOut({ from: 1000, to: 2000 })).toEqual({ from: 500, to: 2500 });
    expect(shiftRange({ from: 1000, to: 2000 }, -1)).toEqual({
      from: 0,
      to: 1000,
    });
  });
  it('requests bounded time intervals using the same-origin admin API', async () => {
    vi.stubGlobal('location', { origin: 'https://potampad.test' });
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response('{}'),
    );
    vi.stubGlobal('fetch', fetch);
    await getMetrics();
    const controller = new AbortController();
    await getMetricsHistory(
      { from: t, to: t + 86_400_000 },
      5000,
      controller.signal,
    );
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      '/api/v1/admin/metrics',
      '/api/v1/admin/metrics/history?from=2026-12-27T00%3A00%3A00.000Z&to=2026-12-28T00%3A00%3A00.000Z&step=145000ms',
    ]);
    expect(fetch.mock.calls[1][1]).toMatchObject({
      signal: controller.signal,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  });
  it('uses the last available legend value only without a selected point', () => {
    const values = [10, 0, null, NaN];
    expect(legendMetricValue(values, null, null)).toBe(0);
    expect(legendMetricValue(values, undefined, null)).toBe(0);
    expect(legendMetricValue(values, 0, 10)).toBe(10);
    expect(legendMetricValue(values, 2, null)).toBeNull();
    expect(legendMetricValue([null, NaN], null, null)).toBeNull();
    expect(legendMetricValue([], null, null)).toBeNull();
    expect(legendMetricValue([10, 12], null, null)).toBe(12);
  });
  it('formats available and missing values and raw gauges', () => {
    expect(formatMetric(null, 'bytes')).toBe('N/A');
    expect(formatMetric(1024, 'bytes')).toBe('1 KiB');
    expect(formatMetric(1024, 'bytes/s')).toBe('1 KiB/s');
    expect(formatMetric(1000, 'bits/s')).toBe('1 kbit/s');
    expect(formatMetric(0.002, 'seconds')).toBe('2 ms');
    expect(formatMetric(1.5, 'cores')).toBe('150%');
    expect(formatMetric(86400, 'duration')).toBe('1 d');
    expect(formatMetric(7200, 'duration')).toBe('2 h');
    expect(formatMetric(120, 'duration')).toBe('2 min');
    expect(formatMetric(5, 'duration')).toBe('5 s');
    expect(formatMetric(0, 'rate')).toBe('0/s');
    const status = {
      series: [
        { name: 'm', value: 3 },
        { name: 'm', value: 4 },
        { name: 'unavailable', value: null },
      ],
    } as MetricsStatus;
    expect(currentValue(status, 'm')).toBe(7);
    expect(currentValue(status, 'unavailable')).toBeNull();
    expect(currentValue(status, 'missing')).toBeNull();
  });
});

describe('raw Prometheus history transformation', () => {
  it('uses elapsed time over a two-sample interval, sums label series and breaks on counter reset or missing intervals', () => {
    const result = panelData(
      panel,
      history(
        [0, 5, 10, 15, 20, 40, 45, 50],
        [
          series('events_total', [0, 5, 10, 2, 7, 9, 14, 19], { group: 'a' }),
          series('events_total', [0, 5, 10, 15, 20, 40, 45, 50], {
            group: 'b',
          }),
        ],
      ),
      5000,
    );
    expect(result.series[0].values).toEqual([
      null,
      null,
      2,
      null,
      null,
      null,
      null,
      null,
      2,
    ]);
    expect(result.timestamps).toHaveLength(9);
    expect(panelData(panel, undefined, 5000)).toEqual({
      timestamps: [],
      series: [],
    });
  });
  it('does not bridge null observations or combine missing gauges into a false zero', () => {
    const result = panelData(
      panel,
      history(
        [0, 5, 10, 15, 20],
        [series('events_total', [0, null, 10, 15, 20])],
      ),
      5000,
    );
    expect(result.series[0].values).toEqual([null, null, null, null, 1]);
    const gauge: ChartPanel = {
      title: 'Gauge',
      unit: 'count',
      selectors: [{ name: 'gauge', label: '', by: 'transport' }],
    };
    const grouped = panelData(
      gauge,
      history(
        [0, 5],
        [
          series('gauge', [0, null], { transport: 'ws' }, 'gauge'),
          series('gauge', [1, 2], { transport: 'sse' }, 'gauge'),
        ],
      ),
      5000,
    );
    expect(grouped.series).toEqual([
      { label: 'ws', values: [0, null] },
      { label: 'sse', values: [1, 2] },
    ]);
  });
  it('derives latency quantiles from bucket deltas and leaves idle windows blank', () => {
    const latency: ChartPanel = {
      title: 'Latency',
      unit: 'seconds',
      selectors: [
        {
          name: 'duration',
          label: 'API',
          mode: 'quantile',
          quantiles: [0.5, 0.95, 0.99],
        },
      ],
    };
    const raw = history(
      [0, 5, 10, 15, 20],
      [
        series('duration_bucket', [0, 2, 5, 5, 5], { le: '1' }),
        series('duration_bucket', [0, 5, 10, 10, 10], { le: '2' }),
        series('duration_bucket', [0, 5, 10, 10, 10], { le: '+Inf' }),
      ],
    );
    const result = panelData(latency, raw, 5000);
    expect(result.series.map((s) => s.values[2])).toEqual([1, 1.9, 1.98]);
    expect(result.series.every((s) => s.values[4] === null)).toBe(true);
    expect(
      histogramQuantile(
        [
          [1, 2],
          [Infinity, 4],
        ],
        0.95,
      ),
    ).toBe(1);
    expect(
      histogramQuantile(
        [
          [1, 5],
          [Infinity, 4],
        ],
        0.5,
      ),
    ).toBeNull();
    expect(
      histogramQuantile(
        [
          [1, 0],
          [Infinity, 0],
        ],
        0.95,
      ),
    ).toBeNull();
    expect(histogramQuantile([[1, 4]], 0.5)).toBeNull();
  });
  it('excludes unrelated statuses from user API charts and hides unused rejection reasons', () => {
    const api = metricGroups.find((group) => group.title === 'API & network')!
      .panels[0];
    const h = history(
      [0, 5, 10],
      [
        series('potampad_http_requests_total', [0, 5, 10], {
          group: 'api',
          status: '2xx',
        }),
        series('potampad_http_requests_total', [0, 9, 18], {
          group: 'monitoring',
          status: '2xx',
        }),
      ],
    );
    expect(panelData(api, h, 5000).series).toEqual([
      { label: '2xx', values: [null, null, 1] },
    ]);
    const rejects = metricGroups
      .find((group) => group.title === 'Errors & operations')!
      .panels.find((p) => p.title === 'Rejected batches')!;
    expect(
      panelData(
        rejects,
        history(
          [0, 5, 10],
          [
            series('potampad_batches_total', [0, 0, 0], {
              outcome: 'rejected',
              reason: 'unused',
            }),
            series('potampad_batches_total', [0, 1, 2], {
              outcome: 'rejected',
              reason: 'invalid',
            }),
          ],
        ),
        5000,
      ).series,
    ).toEqual([{ label: 'invalid', values: [null, null, 0.2] }]);
  });
});
