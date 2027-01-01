<script lang="ts">
  import type { Snippet } from 'svelte';
  import Timeline from './Timeline.svelte';
  import ReviewDeadline from './ReviewDeadline.svelte';
  import {
    miniTimeline,
    type GroupOverview,
    type GroupReviewRow,
  } from '../lib/group-review';
  import {
    reviewDuration as duration,
    reviewShow,
  } from '../lib/group-review-format';
  let {
    overview,
    pageRows,
    matched,
    pageStart,
    hasPrevious,
    hasNext,
    hasPages,
    columns,
    admin,
    search = $bindable(),
    filter = $bindable(),
    windowSize = $bindable(),
    view = $bindable(),
    sort,
    ascending = $bindable(),
    reorder,
    updateOrder,
    nextPage,
    previousPage,
    open,
    actions,
    showLinks,
    copyGroupID,
    copyRoomLinks,
  }: {
    overview: GroupOverview;
    pageRows: GroupReviewRow[];
    matched: number;
    pageStart: number;
    hasPrevious: boolean;
    hasNext: boolean;
    hasPages: boolean;
    columns: string[];
    admin: boolean;
    search: string;
    filter: string;
    windowSize: string;
    view: string;
    sort: string;
    ascending: boolean;
    reorder: (key: string) => void;
    updateOrder: () => void;
    nextPage: () => void;
    previousPage: () => void;
    open: (row: GroupReviewRow) => void;
    actions: Snippet<[GroupReviewRow]>;
    showLinks: () => void;
    copyGroupID: () => void;
    copyRoomLinks: () => void;
  } = $props();
  let toolbarHeight = $state(0);
  let tools = $state<HTMLDivElement>();
  $effect(() => {
    if (!tools) return;
    const element = tools;
    const observer = new ResizeObserver(
      () => (toolbarHeight = element.offsetHeight),
    );
    observer.observe(element);
    return () => observer.disconnect();
  });
  function show(row: GroupReviewRow, key: string) {
    return reviewShow(row, key, overview.as_of);
  }
</script>

{#if admin}<section class="panel actions">
    <strong>Group actions</strong><button onclick={showLinks}
      >Review links</button
    ><button onclick={() => copyGroupID()}>Copy ID</button><button
      onclick={copyRoomLinks}>Copy room links</button
    >
  </section>
{/if}
<section class="totals panel">
  {#each [['Rooms', overview.totals.rooms], ['Started', overview.totals.started], ['Edited in 2 min', overview.totals.active], ['Connection lost', overview.totals.disconnected], ['Closed', overview.totals.closed]] as item}<div
    >
      <small>{item[0]}</small><strong>{item[1]}</strong>
    </div>{/each}
  <details class="context-summary">
    <summary>Context details</summary><small
      >Context measured in {overview.totals.context_measured} of {overview
        .totals.rooms} rooms</small
    >
    {#each [['Hidden', overview.totals.context.hidden], ['Unfocused', overview.totals.context.unfocused], ['Outside focus', overview.totals.context.outside_focus], ['Connection loss', overview.totals.context.disconnected]] as [kind, stats]}
      {#if typeof stats !== 'string' && stats.measured > 0}<small
          >{kind}: {stats.rooms} of {stats.measured} rooms · median {duration(
            stats.median_duration_ms,
          )}{stats.fraction !== null
            ? ` · ${(stats.fraction * 100).toFixed(1)}%`
            : ''}</small
        >{/if}
    {/each}
  </details>
</section>
<section
  class="panel rooms-panel"
  style:--toolbar-height={`${toolbarHeight}px`}
>
  <div class="toolbar" bind:this={tools} data-review-toolbar tabindex="-1">
    <input
      aria-label="Search title or alias"
      placeholder="Search title or alias"
      bind:value={search}
    /><select aria-label="Filter rooms" bind:value={filter}
      ><option value="all">All rooms</option
      >{#each ['waiting', 'scheduled', 'running', 'editing', 'idle', 'connection_lost', 'page_hidden', 'closed', 'context'] as s}<option
          value={s}>{s.replace(/_/g, ' ')}</option
        >{/each}</select
    ><select aria-label="Observation window" bind:value={windowSize}
      ><option value="15m">Last 15 min</option><option value="60m"
        >Last 60 min</option
      ><option value="all">From start</option></select
    ><small
      >{pageRows.length} of {matched} matching · {overview.totals.rooms} total</small
    >{#if (overview.new_matches ?? 0) > 0}<small role="status"
        >{overview.new_matches} new matches · Refresh order</small
      >{/if}<button onclick={updateOrder}>Refresh order</button><button
      aria-pressed={view === 'List'}
      onclick={() => (view = 'List')}>List</button
    ><button aria-pressed={view === 'Cards'} onclick={() => (view = 'Cards')}
      >Cards</button
    >
  </div>
  {#if view === 'List'}<div class="table-scroll">
      <table>
        <thead
          ><tr
            >{#each columns as k}<th
                ><button onclick={() => reorder(k)}
                  >{k}
                  {sort === k ? (ascending ? '↑' : '↓') : '↕'}</button
                ></th
              >{#if k === 'Status'}<th>Activity</th>{/if}{/each}<th>Actions</th
            ></tr
          ></thead
        ><tbody
          >{#each pageRows as r (r.room_id)}<tr
              ><td
                ><button
                  class="room-name"
                  data-review-room={r.room_id}
                  onclick={() => open(r)}>{r.title || r.alias}</button
                ><small>{r.alias}</small>{#if r.notes}<p class="row-notes">
                    {r.notes}
                  </p>{/if}</td
              ><td>{show(r, 'Status')}</td><td class="mini"
                ><Timeline
                  data={miniTimeline(r)}
                  timeOrigin={r.first_join_at
                    ? Date.parse(r.first_join_at)
                    : undefined}
                  compact={true}
                  select={() => open(r)}
                  selectRun={() => open(r)}
                  showSeek={false}
                />{#if r.closed_at}<small>Before closure</small>{/if}</td
              >{#each columns.slice(2) as k}<td
                  >{#if k === 'Remaining' && r.deadline_at}<ReviewDeadline
                      value={show(r, k)}
                      deadline={r.deadline_at}
                    />{:else}{show(r, k)}{/if}</td
                >{/each}<td>{@render actions(r)}</td></tr
            >{/each}</tbody
        >
      </table>
    </div>{:else}<div class="toolbar">
      <select
        aria-label="Sort rooms"
        value={sort}
        onchange={(e) => reorder(e.currentTarget.value)}
        >{#each columns as k}<option>{k}</option>{/each}</select
      ><button onclick={() => (ascending = !ascending)}
        >{ascending ? 'Ascending' : 'Descending'}</button
      >
    </div>
    <div class="cards">
      {#each pageRows as r (r.room_id)}<article class="panel">
          <button
            class="room-name"
            data-review-room={r.room_id}
            onclick={() => open(r)}>{r.title || r.alias}</button
          ><small>{r.alias} · {show(r, 'Status')}</small>{#if r.notes}<p
              class="row-notes"
            >
              {r.notes}
            </p>{/if}
          <div class="mini">
            <Timeline
              data={miniTimeline(r)}
              timeOrigin={r.first_join_at
                ? Date.parse(r.first_join_at)
                : undefined}
              compact={true}
              select={() => open(r)}
              selectRun={() => open(r)}
              showSeek={false}
            />{#if r.closed_at}<small>Before closure</small>{/if}
          </div>
          <div class="metrics">
            {#each columns.slice(2) as k}<div>
                <small>{k}</small
                >{#if k === 'Remaining' && r.deadline_at}<ReviewDeadline
                    value={show(r, k)}
                    deadline={r.deadline_at}
                  />{:else}{show(r, k)}{/if}
              </div>{/each}
          </div>
          {@render actions(r)}
        </article>{/each}
    </div>{/if}
  {#if !overview.totals.rooms}<p>
      No rooms in this group.
    </p>{:else if !matched}<p>No matching rooms.</p>{/if}
  {#if hasPages}
    <nav class="toolbar" aria-label="Room pages">
      <button disabled={!hasPrevious} onclick={previousPage}>Previous</button>
      <small data-review-page-range tabindex="-1"
        >{pageRows.length
          ? `${pageStart + 1}–${pageStart + pageRows.length} of ${matched}`
          : `No rooms on this page · ${matched} matching`}</small
      >
      <button disabled={!hasNext} onclick={nextPage}>Next</button>
    </nav>
  {/if}
</section>

<style>
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
  }
  .toolbar,
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px;
  }
  .context-summary {
    grid-column: 1/-1;
    padding: 3px 8px;
    font-size: 12px;
    color: var(--muted);
  }
  .context-summary summary {
    cursor: pointer;
  }
  .context-summary small {
    display: inline-block;
    margin: 4px 10px 0 0;
  }
  .rooms-panel {
    overflow: visible;
  }
  .rooms-panel > .toolbar:first-child {
    position: sticky;
    top: 0;
    z-index: 5;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }
  .toolbar input,
  .toolbar select {
    min-height: 33px;
    padding: 7px 10px;
  }
  .toolbar input {
    min-width: min(220px, 100%);
  }
  .toolbar button[aria-pressed='true'] {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--soft);
  }
  small {
    display: block;
    font-size: 12px;
    color: var(--muted);
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
  }
  .totals > div {
    padding: 6px 12px;
    border-right: 1px solid var(--border);
  }
  .totals strong {
    font-size: 19px;
  }
  .table-scroll {
    overflow: auto;
  }
  @media (min-width: 1200px) {
    .table-scroll {
      overflow: visible;
    }
    thead th {
      position: sticky;
      top: var(--toolbar-height);
      z-index: 4;
      background: var(--surface);
    }
  }
  table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
    font-size: 12px;
  }
  th,
  td {
    padding: 5px 6px;
    border-top: 1px solid var(--border);
    white-space: nowrap;
  }
  th button,
  .room-name {
    border: 0;
    background: transparent;
    color: inherit;
    font-weight: 600;
    padding: 0;
    text-align: left;
  }
  .room-name {
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  td .room-name {
    max-width: 16rem;
  }
  .room-name:hover {
    text-decoration: underline;
  }
  .row-notes {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-width: 16rem;
    color: var(--muted);
    margin: 2px 0 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .mini {
    min-width: 145px;
    max-width: 220px;
  }
  .mini :global(.timeline-head) {
    display: none;
  }
  .mini :global(.timeline) {
    padding: 0;
    border: 0;
  }
  .mini :global(.graph) {
    max-height: 42px;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr));
    gap: 8px;
    padding: 8px;
  }
  .cards article {
    min-width: 0;
    overflow-wrap: anywhere;
    padding: 9px;
  }
  .metrics {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    margin: 6px 0;
  }
  @media (max-width: 680px) {
    .totals {
      grid-template-columns: repeat(5, minmax(0, 1fr));
    }
    .totals > div {
      padding: 5px 4px;
    }
    .totals small {
      font-size: 10px;
    }
    .toolbar input {
      width: 100%;
    }
    .cards {
      grid-template-columns: minmax(0, 1fr);
    }
    .room-name {
      min-height: 44px;
    }
  }
</style>
