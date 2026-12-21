<script lang="ts">
  import { onMount } from 'svelte';
  import Diff from './Diff.svelte';
  import Playback from './Playback.svelte';
  import Timeline from './Timeline.svelte';
  import { timelineData, type TimelineData } from '../lib/history/timeline';
  import { exportHistory } from '../lib/history/download';
  import {
    authorLabel,
    feedAuthor,
    historyFeed,
    type HistoryGroup,
    type HistoryRun,
    type FeedPage,
    type PendingGroup,
  } from '../lib/history/model';

  let {
    alias,
    closed,
    revision,
    selectedRunID,
    reviewReset,
    authors,
    select,
    selectRun,
    cancelSelection,
    live,
    hide,
  }: {
    alias: string;
    closed: boolean;
    revision?: number;
    selectedRunID?: string;
    reviewReset: number;
    authors: ReadonlyMap<string, string>;
    select: (revision: number) => Promise<boolean>;
    selectRun: (run: HistoryRun) => Promise<boolean>;
    cancelSelection: () => void;
    live: () => void;
    hide: () => void;
  } = $props();

  let page = $state.raw<FeedPage>();
  let items = $state.raw<FeedPage['items']>([]);
  let runsOnly = $state(false);
  let selected = $state<{ first_revision: number; last_revision: number }>();
  let busy = $state(false);
  let failure = $state('');
  let chart = $state.raw<TimelineData>();
  let author = $state('');
  let showDiff = $state(false);
  let resetKey = $state(0);
  let exporting = $state(false);
  let exportError = $state('');
  const authorOptions = $derived.by(() => {
    const options = new Map<string, string | undefined>();
    for (const item of items) {
      const entry = feedAuthor(item);
      if (entry) options.set(entry.id, entry.name || options.get(entry.id));
    }
    return options;
  });
  const visible = $derived(
    author && authorOptions.has(author)
      ? items.filter((item) => feedAuthor(item)?.id === author)
      : items,
  );
  const groups = $derived(
    visible.flatMap((item) =>
      item.kind === 'edit' && item.group ? [item.group] : [],
    ),
  );
  const runs = $derived(
    visible.flatMap((item) => (item.kind === 'run' ? [item.run] : [])),
  );
  const points = $derived(
    groups.map((group) => ({
      revision: group.last_revision,
      atMs: Date.parse(group.ended_at),
    })),
  );
  const lifetime = new AbortController();
  const time = new Intl.DateTimeFormat('en', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'UTC',
  });

  onMount(() => {
    void load();
    return () => lifetime.abort();
  });

  async function load(more = false) {
    if (busy) return;
    busy = true;
    failure = '';
    try {
      const result = await historyFeed(
        alias,
        lifetime.signal,
        runsOnly,
        more ? page : undefined,
      );
      if (lifetime.signal.aborted) return;
      page = result;
      items = more ? [...items, ...result.items] : result.items;
      if (!more) {
        chart = undefined;
        void timelineData(alias, lifetime.signal, result.through_event_seq)
          .then((value) => {
            if (
              !lifetime.signal.aborted &&
              page?.through_event_seq === value.through_event_seq
            )
              chart = value;
          })
          .catch(() => undefined);
      }
    } catch {
      if (!lifetime.signal.aborted) failure = 'History is unavailable.';
    } finally {
      busy = false;
    }
  }

  function choose(group: HistoryGroup | PendingGroup) {
    selected = group;
    selectManually(group.last_revision);
  }

  function selectManually(revision: number) {
    resetKey++;
    void select(revision);
  }

  function chooseRun(run: HistoryRun) {
    selected = undefined;
    showDiff = false;
    resetKey++;
    void selectRun(run);
  }

  function viewLive() {
    selected = undefined;
    showDiff = false;
    live();
  }

  function authorName(id: string, eventName = '') {
    return authorLabel(id, eventName, authors.get(id));
  }

  async function download() {
    if (exporting) return;
    exporting = true;
    exportError = '';
    try {
      await exportHistory(alias, lifetime.signal);
    } catch {
      if (!lifetime.signal.aborted)
        exportError = 'History export is unavailable.';
    } finally {
      exporting = false;
    }
  }
</script>

<aside class="review" aria-label="Room history">
  <div class="review-head">
    <h2>History</h2>
    <span class="spacer"></span>
    <button class="ghost" type="button" onclick={viewLive}
      >{closed ? 'Final' : 'Live'}</button
    >
    <button class="ghost" type="button" onclick={hide}>Hide history</button>
  </div>
  {#if selected && revision !== undefined && revision >= selected.first_revision && revision <= selected.last_revision}
    <div class="review-navigation">
      <button
        type="button"
        disabled={revision <= selected.first_revision}
        onclick={() => selectManually(revision! - 1)}>Previous</button
      >
      <span>Revision {revision}</span>
      <button
        type="button"
        disabled={revision >= selected.last_revision}
        onclick={() => selectManually(revision! + 1)}>Next</button
      >
    </div>
  {/if}
  <div class="review-content">
    {#if chart}<Timeline
        data={chart}
        {groups}
        {runs}
        selectRun={chooseRun}
        select={selectManually}
      />{/if}
    <Playback
      {points}
      {revision}
      resetKey={resetKey + reviewReset}
      {select}
      {cancelSelection}
      loadMore={page?.has_more ? () => load(true) : undefined}
    />
    <label class="filter">
      <input
        type="checkbox"
        bind:checked={runsOnly}
        disabled={busy}
        onchange={() => {
          author = '';
          items = [];
          page = undefined;
          resetKey++;
          void load();
        }}
      />
      Runs only
    </label>
    {#if authorOptions.size > 1}
      <label class="filter"
        >Author
        <select bind:value={author} onchange={() => resetKey++}>
          <option value="">All authors</option>
          {#each authorOptions as [id, name] (id)}<option value={id}
              >{authorName(id, name)}</option
            >{/each}
        </select>
      </label>
    {/if}
    {#each visible as item (item.kind === 'run' ? item.run.run_id : (item.group ?? item.pending_group)?.first_revision)}
      {#if item.kind === 'run'}
        <button
          class="history-event"
          type="button"
          aria-pressed={selectedRunID === item.run.run_id}
          onclick={() => chooseRun(item.run)}
        >
          <span
            ><strong
              >Run · {authorName(
                item.run.participant_id,
                item.run.author_display_name,
              )}</strong
            ><small>{item.run.language} · Revision {item.run.revision}</small
            ></span
          >
          <time datetime={item.run.started_at}
            >{time.format(new Date(item.run.started_at))}</time
          >
        </button>
      {:else if item.group}
        {@const group = item.group}
        <button
          type="button"
          class="history-event"
          aria-pressed={!selectedRunID &&
            revision !== undefined &&
            revision >= group.first_revision &&
            revision <= group.last_revision}
          onclick={() => choose(group)}
        >
          <span
            ><strong
              >{authorName(group.author, group.author_display_name)} · {group.type}</strong
            ><small
              >Revisions {group.first_revision}–{group.last_revision} · +{group.added}
              −{group.deleted}</small
            ></span
          >
          <time datetime={group.ended_at}
            >{time.format(new Date(group.ended_at))}</time
          >
        </button>
      {:else if item.pending_group}
        {@const pending = item.pending_group}
        <button
          class="history-event"
          type="button"
          onclick={() => choose(pending)}
        >
          <span
            ><strong
              >In progress · {authorName(
                pending.author,
                pending.author_display_name,
              )}</strong
            ><small
              >Revisions {pending.first_revision}–{pending.last_revision}</small
            ></span
          >
          <span>+{pending.added} −{pending.deleted}</span>
        </button>
      {/if}
    {:else}
      {#if page}<p>{runsOnly ? 'No runs yet.' : 'No activity yet.'}</p>{/if}
    {/each}
    {#if busy}<p role="status">Loading history…</p>{/if}
    {#if failure}<p role="alert">{failure}</p>{/if}
    {#if exportError}<p role="alert">{exportError}</p>{/if}
    {#if page?.has_more}<button
        type="button"
        disabled={busy}
        onclick={() => void load(true)}>Load more</button
      >{/if}
    {#if revision !== undefined && showDiff}<Diff {alias} {revision} />{/if}
  </div>
  <div class="review-foot">
    <button type="button" disabled={exporting} onclick={() => void download()}
      >{exporting ? 'Exporting…' : 'Export JSON'}</button
    >
    <button type="button" disabled={busy} onclick={() => void load()}
      >Refresh</button
    >
    {#if revision !== undefined}<button
        type="button"
        aria-pressed={showDiff}
        onclick={() => (showDiff = !showDiff)}>Diff</button
      >{/if}
  </div>
</aside>

<style>
  .review {
    width: min(var(--sidebar-width), 44vw);
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex-shrink: 0;
    border-left: 1px solid var(--border);
    background: var(--panel);
  }
  .review-head,
  .review-navigation,
  .review-foot {
    padding: 10px 12px;
    display: flex;
    gap: 6px;
    align-items: center;
    border-bottom: 1px solid var(--border);
  }
  .review-head h2 {
    font-size: 14px;
    margin: 0;
  }
  .review-head button,
  .review-navigation button,
  .review-foot button {
    font-size: 12px;
  }
  .review-navigation {
    justify-content: space-between;
    font-size: 12px;
  }
  .review-content {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 10px;
  }
  .review-content p {
    font-size: 12px;
    color: var(--muted);
  }
  .filter {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    padding: 6px 0;
  }
  .filter select {
    color: var(--text);
    padding: 3px 4px;
  }
  .history-event {
    width: 100%;
    padding: 8px;
    border-color: transparent;
    background: transparent;
    justify-content: space-between;
    gap: 8px;
    text-align: left;
    font-size: 12px;
  }
  .history-event[aria-pressed='true'] {
    background: var(--accent-soft);
    border-color: var(--border);
  }
  .history-event small {
    display: block;
    margin-top: 4px;
    color: var(--muted);
  }
  .history-event time {
    font: 10px var(--mono);
    color: var(--muted);
  }
  .review-foot {
    border-bottom: 0;
    border-top: 1px solid var(--border);
    background: var(--surface);
  }
  @media (max-width: 650px) {
    .review {
      width: 100%;
      height: 45%;
      border-left: 0;
      border-top: 1px solid var(--border);
    }
  }
</style>
