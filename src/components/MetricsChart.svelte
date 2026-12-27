<script lang="ts">
  import { onMount } from 'svelte';
  import uPlot from 'uplot';
  import 'uplot/dist/uPlot.min.css';
  import {
    formatMetric,
    legendMetricValue,
    type ChartPanel,
    type PlotData,
    type TimeRange,
  } from '../lib/metrics';

  let {
    panel,
    data,
    range,
    onZoom,
  }: {
    panel: ChartPanel;
    data: PlotData;
    range: TimeRange;
    onZoom: (range: TimeRange) => void;
  } = $props();
  let host: HTMLDivElement;
  let plot: uPlot | undefined;
  let labels: string[] = [];
  let theme = '';
  let width = $state(0);
  let themeVersion = $state(0);
  const colors = [
    '#3675d3',
    '#29a375',
    '#d38c30',
    '#b670cd',
    '#d75162',
    '#38a8ae',
    '#83962d',
    '#a07958',
  ];
  const hasData = $derived(
    data.series.some((series) => series.values.some((value) => value !== null)),
  );

  onMount(() => {
    const resize = new ResizeObserver(() => (width = host.clientWidth));
    const observer = new MutationObserver(() => themeVersion++);
    resize.observe(host);
    observer.observe(document.documentElement, {
      attributeFilter: ['data-theme'],
    });
    width = host.clientWidth;
    return () => {
      resize.disconnect();
      observer.disconnect();
      plot?.destroy();
    };
  });

  function options(nextWidth: number): uPlot.Options {
    const css = getComputedStyle(document.documentElement);
    const text = css.getPropertyValue('--muted').trim();
    const border = css.getPropertyValue('--border').trim();
    const axis: uPlot.Axis = {
      stroke: text,
      grid: { stroke: border, width: 1 },
      ticks: { stroke: border },
      font: '11px sans-serif',
    };
    return {
      width: nextWidth,
      height: 190,
      scales: { x: { time: true }, y: { auto: true } },
      axes: [
        axis,
        {
          ...axis,
          size: 78,
          values: (_, values) =>
            values.map((value) => formatMetric(value, panel.unit)),
        },
      ],
      cursor: {
        y: false,
        drag: { x: true, y: false, setScale: false, dist: 5 },
        sync: {
          key: 'potampad-info',
          setSeries: false,
          scales: ['x', null],
          filters: {
            pub: (type) => type === 'mousemove' || type === 'mouseleave',
          },
        },
      },
      legend: { show: true, live: true },
      series: [
        {
          label: 'Time',
          value: (chart, value) =>
            chart.cursor.idx == null
              ? 'Latest available'
              : value == null
                ? '—'
                : new Date(value * 1000).toLocaleString(),
        },
        ...data.series.map(
          (series, index): uPlot.Series => ({
            label: series.label,
            stroke: colors[index % colors.length],
            width: 1.5,
            points: { show: false },
            spanGaps: false,
            value: (chart, rawValue, seriesIdx) => {
              const value = legendMetricValue(
                chart.data[seriesIdx],
                chart.cursor.idx,
                rawValue,
              );
              return panel.unit === 'bits/s' && value != null
                ? `${formatMetric(value, panel.unit)} (${formatMetric(value / 8, 'bytes/s')})`
                : formatMetric(value, panel.unit);
            },
          }),
        ),
      ],
      hooks: {
        setSelect: [
          (chart) => {
            if (chart.select.width < 5) return;
            const from = Math.round(
              chart.posToVal(chart.select.left, 'x') * 1000,
            );
            const to = Math.round(
              chart.posToVal(chart.select.left + chart.select.width, 'x') *
                1000,
            );
            chart.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            if (Number.isFinite(from) && Number.isFinite(to) && to > from)
              onZoom({ from, to });
          },
        ],
      },
    };
  }

  $effect(() => {
    // Canvas colors come from the current PotamPad theme, including theme changes at runtime.
    const nextTheme = `${themeVersion}`;
    const nextWidth = Math.floor(width);
    if (!host || nextWidth < 1 || !hasData) {
      plot?.destroy();
      plot = undefined;
      return;
    }
    const nextLabels = data.series.map((series) => series.label);
    const aligned: uPlot.AlignedData = [
      data.timestamps,
      ...data.series.map((series) => series.values),
    ];
    if (
      !plot ||
      theme !== nextTheme ||
      labels.length !== nextLabels.length ||
      labels.some((label, index) => label !== nextLabels[index])
    ) {
      plot?.destroy();
      plot = new uPlot(options(nextWidth), aligned, host);
      labels = nextLabels;
      theme = nextTheme;
    } else {
      plot.setData(aligned);
      if (plot.width !== nextWidth)
        plot.setSize({ width: nextWidth, height: 190 });
    }
    plot.setScale('x', { min: range.from / 1000, max: range.to / 1000 });
  });
</script>

<article class="chart" aria-label={panel.title}>
  <h3>{panel.title}</h3>
  {#if panel.note}<small>{panel.note}</small>{/if}
  <div class="plot" bind:this={host}></div>
  {#if !hasData}<div class="empty">No samples in this range</div>{/if}
</article>

<style>
  .chart {
    min-width: 0;
    border: 1px solid var(--border);
    background: var(--surface);
    border-radius: var(--radius);
    padding: 12px;
    overflow: hidden;
  }
  h3 {
    margin: 0 0 8px;
    font-size: 13px;
    font-weight: 650;
  }
  small {
    display: block;
    color: var(--muted);
    margin: -4px 0 8px;
    font-size: 11px;
  }
  .plot {
    min-width: 0;
    width: 100%;
  }
  .empty {
    color: var(--muted);
    min-height: 190px;
    display: grid;
    place-items: center;
    font-size: 12px;
  }
  .plot :global(.u-legend) {
    font: 11px var(--font);
    text-align: left;
    color: var(--text);
    white-space: normal;
  }
  .plot :global(.u-series) {
    display: inline-flex;
    margin: 2px 6px 2px 0;
  }
  .plot :global(.u-label) {
    cursor: pointer;
  }
  .plot :global(.u-value) {
    color: var(--muted);
  }
</style>
