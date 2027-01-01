<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import HistoryIcon from './HistoryIcon.svelte';
  import {
    markerGroups,
    showMarkerFilters,
    elapsedLabel,
    type TimelineEvent,
    type MarkerGroup,
  } from '../lib/history/marker-groups';

  let {
    events,
    first,
    last,
    separate,
    span,
    format,
    preview,
  }: {
    events: TimelineEvent[];
    first: number;
    last: number;
    separate: boolean;
    span: boolean;
    format: (at: number) => string;
    preview: (at?: number) => void;
  } = $props();

  let width = $state(0);
  const rows = $derived(
    (separate
      ? [
          events.filter((event) => event.symbol === 'run'),
          events.filter((event) => event.symbol !== 'run'),
        ]
      : [events]
    )
      .map((row) => markerGroups(row, first, last, width, span))
      .filter((row) => row.length),
  );
  let activeKey = $state<string>();
  const active = $derived(rows.flat().find((group) => group.key === activeKey));
  let pinned = $state(false);
  let anchor = $state<HTMLButtonElement>();
  let popup = $state<HTMLDivElement>();
  type Filter = 'All' | 'Runs' | 'Notes' | 'Errors';
  let filter = $state<Filter>('All');
  let over = false;
  let openTimer: ReturnType<typeof setTimeout>;
  let closeTimer: ReturnType<typeof setTimeout>;
  const filters = $derived<Filter[]>(
    active && showMarkerFilters(active.runs, active.notes)
      ? [
          'All',
          'Runs',
          'Notes',
          ...(active.items.some((item) => item.error)
            ? ['Errors' as const]
            : []),
        ]
      : ['All'],
  );
  const counts = $derived({
    All: (active?.runs ?? 0) + (active?.notes ?? 0),
    Runs: active?.runs ?? 0,
    Notes: active?.notes ?? 0,
    Errors: active?.items.filter((item) => item.error).length ?? 0,
  });
  const visible = $derived(
    active?.items.filter(
      (item) =>
        filter === 'All' ||
        (filter === 'Runs' && item.symbol === 'run') ||
        (filter === 'Notes' && item.symbol !== 'run') ||
        (filter === 'Errors' && item.error),
    ) ?? [],
  );

  function close(restoreFocus = false) {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    if (restoreFocus) anchor?.focus({ preventScroll: true });
    activeKey = undefined;
    pinned = false;
    over = false;
    preview();
  }

  function position() {
    if (!popup || !anchor?.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) {
      close();
      return;
    }
    const before = Math.max(0, rect.top - 14);
    const after = Math.max(0, innerHeight - rect.bottom - 14);
    // Measure the natural height before constraining the scrollable list.
    const list = popup.querySelector('.event-list');
    const scrollTop = list?.scrollTop ?? 0;
    popup.style.maxHeight = 'none';
    const desired = popup.getBoundingClientRect().height;
    const above = before >= desired || before >= after;
    popup.style.maxHeight = Math.max(0, above ? before : after) + 'px';
    const box = popup.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(
        innerWidth - box.width - 8,
        rect.left + rect.width / 2 - box.width / 2,
      ),
    );
    const top = above
      ? Math.max(8, rect.top - box.height - 6)
      : rect.bottom + 6;
    popup.style.left = left + 'px';
    popup.style.top = top + 'px';
    if (list) list.scrollTop = scrollTop;
  }

  async function open(
    group: MarkerGroup,
    target: HTMLButtonElement,
    pin: boolean,
  ) {
    clearTimeout(closeTimer);
    if (activeKey !== group.key) filter = 'All';
    activeKey = group.key;
    anchor = target;
    pinned = pin;
    await tick();
    if (popup && !popup.matches(':popover-open')) popup.showPopover();
    position();
    if (pin && target.matches(':focus-visible'))
      popup?.querySelector<HTMLButtonElement>('button')?.focus();
  }

  function enter(group: MarkerGroup, event: Event) {
    if (pinned || over) return;
    clearTimeout(closeTimer);
    clearTimeout(openTimer);
    const target = event.currentTarget as HTMLButtonElement;
    openTimer = setTimeout(() => void open(group, target, false), 200);
  }

  function leave() {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    if (!pinned)
      closeTimer = setTimeout(() => {
        if (!over && !popup?.contains(document.activeElement)) close();
      }, 350);
  }

  function click(group: MarkerGroup, event: MouseEvent) {
    clearTimeout(openTimer);
    if (group.items.length === 1 && group.runs + group.notes === 1) {
      close();
      group.items[0].select();
    } else if (activeKey === group.key && pinned) close();
    else void open(group, event.currentTarget as HTMLButtonElement, true);
  }

  function outside(event: PointerEvent) {
    if (!active || !(event.target instanceof Node)) return;
    if (popup?.contains(event.target) || anchor?.contains(event.target)) return;
    if (
      event.target instanceof Element &&
      event.target.closest('.timeline-time')
    )
      return;
    close();
  }

  $effect(() => {
    if (
      activeKey &&
      (!active || active.runs + active.notes === 1 || !anchor?.isConnected)
    )
      close();
    if (!filters.includes(filter)) filter = 'All';
    if (active) {
      // Changing the time format can change the wrapped content height.
      format(active.first);
      format(active.last);
      void tick().then(position);
    }
  });
  $effect(() => {
    if (!active) return;
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'Escape') close(true);
    }
    function scroll(event: Event) {
      if (event.target instanceof Node && popup?.contains(event.target)) return;
      position();
    }
    window.addEventListener('resize', position);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', keyboard);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', keyboard);
    };
  });
  onDestroy(() => {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    preview();
  });
</script>

<div class="marker-rows" bind:clientWidth={width}>
  {#each rows as row}
    <div class="marker-rail">
      {#each row as group (group.key)}
        {@const single =
          group.items.length === 1 && group.runs + group.notes === 1}
        {@const label = single
          ? group.items[0].label
          : [
              group.runs && group.runs + (group.runs === 1 ? ' run' : ' runs'),
              group.notes &&
                group.notes + (group.notes === 1 ? ' note' : ' notes'),
            ]
              .filter(Boolean)
              .join(' · ')}
        <button
          type="button"
          class="marker"
          class:group={!single}
          style:left={group.center + 'px'}
          style:width={group.width + 'px'}
          aria-label={label}
          title={single ? format(group.first) + ' · ' + label : undefined}
          aria-expanded={single ? undefined : activeKey === group.key}
          onclick={(event) => click(group, event)}
          onpointerenter={(event) => {
            if (!single && event.pointerType !== 'touch') enter(group, event);
          }}
          onpointerleave={leave}
          onblur={leave}
        >
          {#if single}<HistoryIcon kind={group.items[0].symbol} />
          {:else}
            {#if group.runs}<span><HistoryIcon kind="run" />{group.runs}</span
              >{/if}
            {#if group.notes}<span
                ><HistoryIcon kind="note" />{group.notes}</span
              >{/if}
          {/if}
        </button>
      {/each}
    </div>
  {/each}
</div>

{#if active}
  <!-- svelte-ignore a11y_no_static_element_interactions (Pointer grace is also supported by focus and explicit pinning.) -->
  <div
    class="group-popover"
    popover="manual"
    bind:this={popup}
    role="dialog"
    tabindex="-1"
    aria-label="Timeline events"
    onpointerenter={() => {
      over = true;
      clearTimeout(closeTimer);
      clearTimeout(openTimer);
    }}
    onpointerleave={() => {
      over = false;
      leave();
      preview();
    }}
    onfocusin={() => clearTimeout(closeTimer)}
    onfocusout={leave}
  >
    <header>
      <strong
        >{[
          active.runs && active.runs + (active.runs === 1 ? ' run' : ' runs'),
          active.notes &&
            active.notes + (active.notes === 1 ? ' note' : ' notes'),
        ]
          .filter(Boolean)
          .join(' · ')}</strong
      >
      <button
        type="button"
        aria-label="Close event group"
        onclick={() => close(true)}>×</button
      >
    </header>
    <div class="interval">
      {format(active.first)} – {format(active.last)} · {elapsedLabel(
        active.last - active.first,
      )}
    </div>
    {#if filters.length > 1}
      <div class="filters">
        {#each filters as option}
          <button
            type="button"
            aria-pressed={filter === option}
            onclick={() => {
              filter = option;
              popup?.querySelector('.event-list')?.scrollTo(0, 0);
              preview();
            }}>{option} {counts[option]}</button
          >
        {/each}
      </div>
    {/if}
    <div class="event-list">
      {#each visible as item (item.key)}
        <button
          type="button"
          class="event"
          onpointerenter={() => preview(item.at)}
          onpointerleave={() => preview()}
          onfocus={() => preview(item.at)}
          onblur={() => preview()}
          onclick={() => {
            pinned = true;
            preview();
            item.select();
          }}
        >
          <time
            >{format(item.at)}{#if item.end !== undefined}<br />– {format(
                item.end,
              )}{/if}</time
          >
          <HistoryIcon kind={item.symbol} />
          <span class="copy"
            ><strong>{item.displayLabel ?? item.label}</strong
            >{#if item.detail}<small>{item.detail}</small>{/if}</span
          >
          {#if item.status}<span class:error={item.error}>{item.status}</span
            >{/if}
        </button>
      {/each}
    </div>
  </div>
{/if}

<style>
  .marker-rows {
    flex: none;
  }
  .marker-rail {
    position: relative;
    height: 23px;
  }
  .marker {
    position: absolute;
    top: 1px;
    transform: translateX(-50%);
    height: 21px;
    min-height: 0;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    background: var(--surface);
    font: 11px var(--mono);
  }
  .marker:not(.group) {
    height: 19px;
    border-color: transparent;
  }
  .marker span {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .marker :global(svg),
  .event :global(svg) {
    width: 15px;
    height: 15px;
    flex: none;
  }
  .group-popover {
    position: fixed;
    inset: auto;
    margin: 0;
    box-sizing: border-box;
    width: min(380px, calc(100vw - 16px));
    max-height: calc(100dvh - 16px);
    overflow: auto;
    flex-direction: column;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow);
    font-size: 12px;
  }
  .group-popover:popover-open {
    display: flex;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  header button {
    min-height: 22px;
    padding: 0 7px;
  }
  .interval,
  small {
    color: var(--muted);
    font-size: 11px;
  }
  .filters {
    display: flex;
    gap: 4px;
    margin-block: 4px;
  }
  .filters button {
    font-size: 11px;
    min-height: 22px;
    padding: 2px 6px;
  }
  .filters button[aria-pressed='true'] {
    color: var(--accent);
    border-color: var(--accent);
  }
  .group-popover > :not(.event-list) {
    flex: none;
  }
  .event-list {
    min-height: 0;
    max-height: 180px;
    overflow: auto;
    margin-top: 6px;
  }
  .event {
    display: flex;
    width: 100%;
    gap: 6px;
    text-align: left;
    align-items: start;
    font-size: 11px;
    padding: 5px 3px;
    border: 0;
    border-top: 1px solid var(--border);
    border-radius: 0;
    background: var(--surface);
  }
  .event:hover,
  .event:focus-visible {
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
  }
  .event time {
    white-space: nowrap;
    font-family: var(--mono);
    color: var(--muted);
  }
  .copy {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .copy small {
    display: block;
  }
  .error {
    color: var(--danger);
  }
</style>
