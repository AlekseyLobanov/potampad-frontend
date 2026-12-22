<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { ApiError, jsonBody, request, roomEndpoint } from '../lib/api';
  import { runStatusLabels } from '../lib/execution/model';
  import Diff from './Diff.svelte';
  import Playback from './Playback.svelte';
  import {
    hasNewReviewCut,
    markerLabel,
    reviewStatus,
    type ReviewStatus,
    timelineData,
    type TimelineData,
  } from '../lib/history/timeline';
  import {
    loadReviewPageDepth,
    noteMutation,
    reviewAuthorOptions,
    reviewExtrasFailures,
  } from '../lib/history/review-state';
  import { exportHistory } from '../lib/history/download';
  import {
    authorLabel,
    contextColor,
    contextLabel,
    contextTimeRange,
    reviewData,
    type ReviewData,
    type ReviewItem,
    type ReviewNote,
    type ReviewNoteDraft,
    historyRevisions,
    reviewList,
    reviewListQuery,
    type HistoryDetail,
    type HistoryRun,
    type ReviewFilter,
    type ReviewPage,
    type RevisionPage,
  } from '../lib/history/model';

  let {
    alias,
    closed,
    revision,
    selectedRunID,
    selectedEvent,
    reviewReset,
    authors,
    select,
    selectRun,
    cancelSelection,
    live,
    hide,
    showTimeline,
    showClock,
    isLive,
    finalEvent,
    atFinal,
    noteDraft = $bindable(),
    noteFocus = 0,
    addLiveNote,
    canWriteNotes,
    canCreateNote,
  }: {
    alias: string;
    closed: boolean;
    revision?: number;
    selectedRunID?: string;
    selectedEvent?: number;
    reviewReset: number;
    authors: ReadonlyMap<string, string>;
    select: (revision: number, atEvent?: number) => Promise<boolean>;
    selectRun: (
      run: HistoryRun,
      through: number | undefined,
    ) => Promise<boolean>;
    cancelSelection: () => void;
    live: () => void;
    hide: () => void;
    showTimeline: (
      data: TimelineData | undefined,
      runs: HistoryRun[],
      extra?: ReviewData,
    ) => void;
    showClock: (status: ReviewStatus) => void;
    isLive: boolean;
    finalEvent?: number;
    atFinal: boolean;
    noteDraft?: ReviewNoteDraft;
    noteFocus?: number;
    addLiveNote?: () => void;
    canWriteNotes: boolean;
    canCreateNote: boolean;
  } = $props();

  const details = ['episodes', 'groups', 'revisions'] as const;
  const detailLabels = ['Episodes', 'Groups', 'Revisions'];
  const filters = [
    { value: '', label: 'All', empty: 'No activity yet.' },
    { value: 'run', label: 'Runs', empty: 'No runs yet.' },
    { value: 'notes', label: 'Notes', empty: 'No review notes yet.' },
    { value: 'context', label: 'Context', empty: 'No context events yet.' },
  ] as const;
  let detail = $state<HistoryDetail>('episodes');
  let page = $state.raw<ReviewPage>();
  let items = $state.raw<ReviewPage['items']>([]);
  let playbackPage = $state.raw<RevisionPage>();
  let revisions = $state.raw<RevisionPage['revisions']>([]);
  let markers = $state.raw<TimelineData['markers']>([]);
  let filter = $state<ReviewFilter>('');
  let selected = $state<{ first_revision: number; last_revision: number }>();
  const currentGroup = $derived(
    selected &&
      revision !== undefined &&
      revision >= selected.first_revision &&
      revision <= selected.last_revision
      ? selected
      : undefined,
  );
  let busy = $state(false);
  let failure = $state('');
  let partialFailure = $state('');
  let reviewContent: HTMLDivElement;
  let author = $state('');
  let loadedFilter = {
    detail: 'episodes' as HistoryDetail,
    filter: '' as ReviewFilter,
    author: '',
  };
  let showDiff = $state(false);
  let resetKey = $state(0);
  let exporting = $state(false);
  let exportError = $state('');
  let extra = $state.raw<ReviewData>();
  let writing = $state(false);
  let noteInput = $state<HTMLTextAreaElement>();
  let noteError = $state('');
  let noteConflict = $state(false);
  const authorOptions = $derived(reviewAuthorOptions(authors, items));
  const points = $derived(
    revisions.map((item) => ({
      revision: item.revision,
      atMs: Date.parse(item.recorded_at),
    })),
  );
  const lifetime = new AbortController();
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  onMount(() => {
    void load('refresh');
    void pollStatus();
    const poll = setInterval(() => void pollStatus(), 1500);
    return () => {
      clearInterval(poll);
      lifetime.abort();
      showTimeline(undefined, []);
    };
  });

  let polling = false;
  async function pollStatus() {
    if (polling || lifetime.signal.aborted) return;
    polling = true;
    try {
      const current = await reviewStatus(
        alias,
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(6000)]),
      );
      if (!current || lifetime.signal.aborted) return;
      showClock(current);
      if (isLive && hasNewReviewCut(current, page)) {
        await load('auto');
      }
    } catch {
      // Keep the last complete view while the room is reconnecting.
    } finally {
      polling = false;
    }
  }

  $effect(() => {
    if (
      finalEvent !== undefined &&
      page &&
      page.through_event_seq < finalEvent &&
      !busy &&
      !writing &&
      !failure
    )
      untrack(() => void load('refresh'));
  });

  function obsolete(mode: string, cut: number) {
    return (
      lifetime.signal.aborted ||
      (mode === 'auto' && !isLive) ||
      (finalEvent !== undefined && cut < finalEvent)
    );
  }

  async function load(
    mode: 'refresh' | 'filter' | 'more' | 'auto',
    afterWrite = false,
  ) {
    if (busy || (writing && !afterWrite)) return;
    busy = true;
    failure = '';
    try {
      const pinned = mode === 'refresh' || mode === 'auto' ? undefined : page;
      let result = await reviewList(
        alias,
        lifetime.signal,
        reviewListQuery(detail, filter, pinned, mode === 'more', author),
      );
      if (lifetime.signal.aborted) return;
      const tail = items.at(-1);
      const tailKey = tail && itemKey(tail);
      const loaded =
        mode === 'auto'
          ? await loadReviewPageDepth(
              result,
              items.length,
              (cursor) =>
                reviewList(
                  alias,
                  lifetime.signal,
                  reviewListQuery(detail, filter, cursor, true, author),
                ),
              tailKey ? (item) => itemKey(item) === tailKey : undefined,
            )
          : { page: result, items: result.items };
      result = loaded.page;
      if (!pinned) {
        const through = result.through_event_seq;
        const [chart, playback, additional] = await Promise.allSettled([
          timelineData(alias, lifetime.signal, through),
          historyRevisions(alias, lifetime.signal, through),
          reviewData(alias, lifetime.signal, result),
        ]);
        if (obsolete(mode, result.through_event_seq)) return;
        const timelineRuns =
          chart.status === 'fulfilled'
            ? await loadTimelineRuns(chart.value, result).catch(() => undefined)
            : undefined;
        if (obsolete(mode, result.through_event_seq)) return;
        resetKey++;
        playbackPage =
          playback.status === 'fulfilled' ? playback.value : undefined;
        revisions = playbackPage?.revisions ?? [];
        markers = chart.status === 'fulfilled' ? chart.value.markers : [];
        extra =
          additional.status === 'fulfilled' ? additional.value : undefined;
        partialFailure = reviewExtrasFailures(
          chart.status === 'fulfilled',
          playback.status === 'fulfilled',
          additional.status === 'fulfilled',
          timelineRuns !== undefined,
        );
        showTimeline(
          chart.status === 'fulfilled' ? chart.value : undefined,
          timelineRuns ?? [],
          extra,
        );
      }
      if (obsolete(mode, result.through_event_seq)) return;
      const anchor =
        mode === 'auto' && reviewContent?.scrollTop > 0
          ? [
              ...reviewContent.querySelectorAll<HTMLElement>(
                '[data-history-key]',
              ),
            ].find(
              (row) =>
                row.getBoundingClientRect().bottom >
                reviewContent.getBoundingClientRect().top,
            )
          : undefined;
      const anchorTop = anchor?.getBoundingClientRect().top;
      loadedFilter = { detail, filter, author };
      page = result;
      items = mode === 'more' ? [...items, ...loaded.items] : loaded.items;
      if (anchor?.dataset.historyKey && anchorTop !== undefined) {
        await tick();
        const key = CSS.escape(anchor.dataset.historyKey);
        const row = reviewContent?.querySelector(`[data-history-key="${key}"]`);
        if (row)
          reviewContent.scrollTop +=
            row.getBoundingClientRect().top - anchorTop;
      }
    } catch {
      if (!lifetime.signal.aborted && mode !== 'auto') {
        ({ detail, filter, author } = loadedFilter);
        failure = 'History is unavailable.';
      }
    } finally {
      busy = false;
    }
  }

  async function loadTimelineRuns(
    chart: TimelineData,
    pinned: ReviewPage,
  ): Promise<HistoryRun[]> {
    if (!chart.range_start_at || !chart.range_end_at) return [];
    const result: HistoryRun[] = [];
    let prior = pinned;
    let more = false;
    do {
      const query = reviewListQuery('groups', 'run', prior, more);
      query.set('start_at', chart.range_start_at);
      query.set('end_at', chart.range_end_at);
      prior = await reviewList(alias, lifetime.signal, query);
      for (const item of prior.items)
        if (item.kind === 'run') result.push(item.run);
      more = prior.has_more;
    } while (more && !lifetime.signal.aborted);
    return result;
  }

  async function loadPlayback() {
    if (!page || !playbackPage?.has_more || busy) return;
    const cursor = playbackPage;
    const cut = page;
    const through = page.through_event_seq;
    try {
      const next = await historyRevisions(
        alias,
        lifetime.signal,
        through,
        cursor.next_after_revision,
      );
      if (lifetime.signal.aborted || page !== cut || playbackPage !== cursor)
        return;
      playbackPage = next;
      revisions = [...revisions, ...next.revisions];
    } catch {
      if (!lifetime.signal.aborted)
        failure = 'Playback history is unavailable.';
    }
  }

  function choose(group: { first_revision: number; last_revision: number }) {
    selected = group;
    selectManually(group.last_revision);
  }

  function selectManually(
    revision: number,
    event: number | undefined = undefined,
  ) {
    resetKey++;
    void select(revision, event);
  }

  function chooseRun(run: HistoryRun) {
    selected = undefined;
    showDiff = false;
    resetKey++;
    void selectRun(run, page?.through_event_seq);
  }

  function viewLive() {
    selected = undefined;
    showDiff = false;
    live();
  }

  function authorName(id: string, eventName = '') {
    return authorLabel(id, eventName, authors.get(id));
  }

  function itemKey(item: ReviewItem): string {
    if (item.kind === 'run') return item.run.run_id;
    if (item.kind === 'context') return item.interval.id;
    if (item.kind === 'note') return `note-${item.note.id}`;
    if (item.kind === 'note_change')
      return `note_change-${item.note.review_seq}`;
    return String(
      (item.episode ?? item.group ?? item.pending_group)?.first_revision ??
        item.revision_detail?.revision,
    );
  }

  function startNote(note: ReviewNote | undefined = undefined) {
    if (busy || writing) return;
    if (noteDraft) {
      noteInput?.focus();
      return;
    }
    noteError = '';
    noteConflict = false;
    if (note) noteDraft = { kind: 'edit', original: note, text: note.text };
    else if (canCreateNote && revision !== undefined)
      noteDraft = {
        kind: 'revision',
        revision,
        event: selectedEvent,
        text: '',
      };
  }

  async function saveNote(event: SubmitEvent) {
    event.preventDefault();
    const draft = noteDraft;
    if (
      writing ||
      busy ||
      noteConflict ||
      !draft?.text.trim() ||
      (draft.kind !== 'edit' && closed)
    )
      return;
    writing = true;
    noteError = '';
    const base = `${roomEndpoint(alias)}/history/notes`;
    const mutation = noteMutation(draft);
    try {
      await request(base + mutation.path, {
        method: mutation.method,
        signal: lifetime.signal,
        ...jsonBody(mutation.body),
      });
      if (lifetime.signal.aborted) return;
      noteDraft = undefined;
      await load('refresh', true);
    } catch (error) {
      if (lifetime.signal.aborted) return;
      noteConflict =
        error instanceof ApiError && error.code === 'note_version_conflict';
      noteError = noteConflict
        ? 'This note changed. Refresh its version before saving your draft.'
        : 'The note could not be saved.';
    } finally {
      writing = false;
    }
  }

  async function updateDraftVersion() {
    const draft = noteDraft;
    if (draft?.kind !== 'edit') return;
    await load('refresh');
    const latest = extra?.notes.find((note) => note.id === draft.original.id);
    if (
      latest &&
      noteDraft === draft &&
      latest.version !== draft.original.version
    ) {
      draft.original = latest;
      noteConflict = false;
      noteError = '';
    }
  }

  function cancelNote() {
    noteDraft = undefined;
    noteConflict = false;
    noteError = '';
  }

  $effect(() => {
    if (noteFocus >= 0) noteInput?.focus();
  });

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

{#snippet eventIcon(symbol: string, type = '')}
  <span class="event-icon {type}" aria-hidden="true">{symbol}</span>
{/snippet}

<aside class="review" aria-label="Room history">
  <div class="review-head">
    <h2>History</h2>
    <label class="detail">
      <span class="detail-icon" aria-hidden="true"></span>
      <input
        type="range"
        min="0"
        max="2"
        step="1"
        value={details.indexOf(detail)}
        disabled={busy || writing}
        aria-label="History detail"
        aria-valuetext={detailLabels[details.indexOf(detail)]}
        onchange={(event) => {
          detail = details[event.currentTarget.valueAsNumber];
          void load('filter');
        }}
      />
      <span class="detail-name">{detailLabels[details.indexOf(detail)]}</span>
    </label>
    {#if addLiveNote}
      <button type="button" class="primary" onclick={addLiveNote}
        >Add note</button
      >
    {/if}
    {#if canWriteNotes && canCreateNote && !closed && revision !== undefined}
      <button
        type="button"
        class="primary"
        disabled={writing || busy}
        onclick={() => startNote()}>Add note</button
      >
    {/if}
    <button
      type="button"
      class="ghost icon-button close-history"
      aria-label="Hide history"
      title="Hide history"
      disabled={writing}
      onclick={hide}
    >
      <svg
        class="icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="m6 6 12 12M18 6 6 18" />
      </svg>
    </button>
  </div>
  {#if closed ? !atFinal : !isLive}
    <div class="review-actions">
      <button class="ghost" type="button" onclick={viewLive}
        >{closed ? 'Final' : 'Live'}</button
      >
    </div>
  {/if}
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
  <div class="review-content" bind:this={reviewContent}>
    <Playback
      {points}
      {revision}
      showSeek={!isLive}
      resetKey={resetKey + reviewReset}
      {select}
      {cancelSelection}
      loadMore={playbackPage?.has_more ? loadPlayback : undefined}
    />
    <div class="history-filters" role="group" aria-label="History filters">
      {#each filters as { value, label } (value)}
        <button
          type="button"
          aria-pressed={filter === value}
          disabled={busy || writing}
          onclick={() => {
            filter = value;
            void load('filter');
          }}>{label}</button
        >
      {/each}
    </div>
    {#if author || authorOptions.size > 1}
      <label class="filter"
        >Author
        <select
          bind:value={author}
          disabled={busy || writing}
          onchange={() => void load('filter')}
        >
          <option value="">All authors</option>
          {#if author && !authorOptions.has(author)}<option value={author}
              >{authorName(author)}</option
            >{/if}
          {#each authorOptions as [id, name] (id)}<option value={id}
              >{authorName(id, name)}</option
            >{/each}
        </select>
      </label>
    {/if}
    <div class="history-events">
      {#each items as item (itemKey(item))}
        {#if item.kind === 'run'}
          <button
            class="history-event"
            data-history-key={itemKey(item)}
            type="button"
            aria-pressed={selectedRunID === item.run.run_id}
            onclick={() => chooseRun(item.run)}
          >
            {@render eventIcon('▶')}
            <span class="event-info"
              ><strong
                >Run · {authorName(
                  item.run.participant_id,
                  item.run.author_display_name,
                )}</strong
              ><small
                >{(item.run.status ?? item.run.result?.status)
                  ? runStatusLabels[
                      (item.run.status ?? item.run.result?.status)!
                    ]
                  : 'Running'} · Revision {item.run.revision}</small
              ></span
            >
            <time datetime={item.run.started_at}
              >{time.format(new Date(item.run.started_at))}</time
            >
          </button>
        {:else if item.kind === 'note'}
          <div class="history-event note" data-history-key={itemKey(item)}>
            {@render eventIcon('◆', 'note-icon')}
            <button
              type="button"
              class="ghost event-info note-link"
              onclick={() =>
                selectManually(item.note.revision, item.note.event_seq)}
            >
              <strong>{item.note.text}</strong>
              <small
                >{item.note.author_name} · Revision {item.note.revision}</small
              >
            </button>
            <div class="note-actions">
              <time datetime={item.note.anchor_at}
                >{time.format(new Date(item.note.anchor_at))}</time
              >
              {#if canWriteNotes}
                <button
                  type="button"
                  class="ghost"
                  onclick={() => startNote(item.note)}>Edit note</button
                >
              {/if}
            </div>
          </div>
        {:else if item.kind === 'note_change'}
          <div class="history-event note" data-history-key={itemKey(item)}>
            {@render eventIcon('✎', 'note-icon')}
            <span class="event-info">
              <strong>Note edited · {item.note.editor_name}</strong>
              <small>{item.note.before} → {item.note.text}</small>
            </span>
            <time datetime={item.note.recorded_at}
              >{time.format(new Date(item.note.recorded_at))}</time
            >
          </div>
        {:else if item.kind === 'context'}
          {@const interval = item.interval}
          <div
            class="history-event"
            data-history-key={itemKey(item)}
            style:--context-color={contextColor(interval.participant_id)}
          >
            {@render eventIcon(
              interval.kind === 'room_connection_lost'
                ? '↔'
                : interval.kind === 'page_hidden'
                  ? '◐'
                  : '↗',
              'context-icon',
            )}
            <span class="event-info">
              <strong>{contextLabel(interval.kind)}</strong>
              <small
                >{interval.display_name} · {contextTimeRange(
                  interval,
                  time,
                )}</small
              >
            </span>
          </div>
        {:else if item.episode || item.group}
          {@const group = item.episode ?? item.group!}
          <button
            type="button"
            class="history-event"
            data-history-key={itemKey(item)}
            aria-pressed={!selectedRunID &&
              revision !== undefined &&
              revision >= group.first_revision &&
              revision <= group.last_revision}
            onclick={() => choose(group)}
          >
            {@render eventIcon('≋')}
            <span class="event-info"
              ><strong
                >{authorName(group.author, group.author_display_name)} · {group.type}</strong
              ><small
                >Revisions {group.first_revision}–{group.last_revision} · +{group.added}
                −{group.deleted}</small
              ></span
            >
            <time datetime={item.recorded_at}
              >{time.format(new Date(item.recorded_at))}</time
            >
          </button>
        {:else if item.revision_detail}
          {@const entry = item.revision_detail}
          <button
            type="button"
            class="history-event"
            data-history-key={itemKey(item)}
            aria-pressed={!selectedRunID && revision === entry.revision}
            onclick={() =>
              choose({
                first_revision: entry.revision,
                last_revision: entry.revision,
              })}
          >
            {@render eventIcon('≋')}
            <span class="event-info"
              ><strong
                >Revision {entry.revision} · {authorName(entry.author)}</strong
              >
              <small>+{entry.added} −{entry.deleted}</small></span
            >
            <time datetime={entry.recorded_at}
              >{time.format(new Date(entry.recorded_at))}</time
            >
          </button>
        {:else if item.pending_group}
          {@const pending = item.pending_group}
          <button
            class="history-event"
            data-history-key={itemKey(item)}
            type="button"
            onclick={() => choose(pending)}
          >
            {@render eventIcon('≋')}
            <span class="event-info"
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
        {#if page}<p>
            {filters.find((entry) => entry.value === filter)?.empty}
          </p>{/if}
      {/each}
    </div>
    {#if markers.length && !filter}
      <details>
        <summary>Review signals</summary>
        {#each markers as marker, index (index)}
          <button
            type="button"
            class="ghost"
            onclick={() => selectManually(marker.last_revision)}
            >{markerLabel(marker.type)}</button
          >
        {/each}
      </details>
    {/if}
    {#if busy}<p role="status">Loading history…</p>{/if}
    {#if failure}<p role="alert">{failure}</p>{/if}
    {#if partialFailure}<p role="status">
        Unavailable: {partialFailure}. Refresh to retry.
      </p>{/if}
    {#if exportError}<p role="alert">{exportError}</p>{/if}
    {#if page?.has_more}<button
        type="button"
        disabled={busy || writing}
        onclick={() => void load('more')}>Load more</button
      >{/if}
    {#if revision !== undefined && showDiff}
      {#key `${revision}:${currentGroup?.first_revision}:${atFinal ? finalEvent : page?.through_event_seq}`}
        <Diff
          {alias}
          {revision}
          firstRevision={currentGroup?.first_revision}
          through={atFinal ? finalEvent : page?.through_event_seq}
        />
      {/key}
    {/if}
  </div>
  {#if noteDraft}
    <form class="note-form" onsubmit={saveNote}>
      <label>
        {noteDraft.kind === 'edit'
          ? 'Edit note'
          : noteDraft.kind === 'live'
            ? 'Add note · Live'
            : `Add note · revision ${noteDraft.revision}`}
        <textarea
          bind:this={noteInput}
          bind:value={noteDraft.text}
          disabled={writing}
          maxlength="4096"
          rows="1"
          onkeydown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        ></textarea>
      </label>
      {#if noteError}<p role="alert">{noteError}</p>{/if}
      {#if noteConflict}
        <button
          type="button"
          disabled={busy || writing}
          onclick={() => void updateDraftVersion()}>Refresh note version</button
        >
      {/if}
      <button
        type="submit"
        disabled={writing ||
          busy ||
          noteConflict ||
          !noteDraft.text.trim() ||
          (noteDraft.kind !== 'edit' && closed)}>Save note</button
      >
      <button type="button" disabled={writing} onclick={cancelNote}
        >Cancel</button
      >
    </form>
  {/if}
  <div class="review-foot">
    <button type="button" disabled={exporting} onclick={() => void download()}
      >{exporting ? 'Exporting…' : 'Export JSON'}</button
    >
    <button
      type="button"
      disabled={busy || writing}
      onclick={() => void load('refresh')}>Refresh</button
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
  .review-actions,
  .review-navigation,
  .review-foot {
    padding: 10px 12px;
    display: flex;
    gap: 6px;
    align-items: center;
    border-bottom: 1px solid var(--border);
  }
  .review-actions {
    justify-content: space-between;
    padding-block: 4px;
  }
  .close-history {
    flex-shrink: 0;
  }
  .note {
    overflow-wrap: anywhere;
  }
  .note-link {
    display: block;
    text-align: left;
    min-height: 0;
    padding: 0;
    border: 0;
    font: inherit;
  }
  .note-actions {
    display: grid;
    justify-items: end;
    gap: 2px;
  }
  .note-actions button {
    min-height: 0;
    padding: 2px;
    font-size: 10px;
  }
  .note-form {
    padding: 8px 12px;
  }
  .note-form textarea {
    display: block;
    width: 100%;
  }
  .detail {
    display: grid;
    grid-template-columns: auto minmax(0, 76px);
    justify-content: center;
    align-items: center;
    column-gap: 5px;
    font-size: 10px;
    flex: 1;
    min-width: 46px;
  }
  .detail-icon {
    width: 14px;
    height: 12px;
    color: var(--muted);
    background: currentColor;
    clip-path: polygon(
      0 0,
      100% 0,
      100% 17%,
      0 17%,
      0 39%,
      72% 39%,
      72% 56%,
      0 56%,
      0 78%,
      44% 78%,
      44% 100%,
      0 100%
    );
  }
  .detail input {
    width: 100%;
    margin: 0;
  }
  .detail-name {
    grid-column: 2;
    text-align: center;
    color: var(--muted);
  }
  .review-head h2 {
    font-size: 17px;
    margin: 0;
  }
  .review-head button,
  .review-actions button,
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
  .history-filters,
  .history-events {
    display: flex;
    gap: 5px;
  }
  .history-filters {
    flex-wrap: wrap;
    margin-block: 8px;
  }
  .history-filters button {
    min-height: 26px;
    padding: 3px 8px;
    font-size: 11px;
  }
  .history-filters button[aria-pressed='true'] {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .history-events {
    flex-direction: column;
  }
  .history-event {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    width: 100%;
    padding: 7px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    gap: 8px;
    text-align: left;
    font-size: 12px;
  }
  button.history-event:hover {
    background: var(--soft);
  }
  .event-icon {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: var(--radius);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
  }
  .note-icon {
    background: var(--soft);
    color: var(--text);
  }
  .context-icon {
    background: color-mix(in srgb, var(--context-color) 22%, var(--surface));
    color: var(--text);
  }
  .event-info {
    min-width: 0;
    overflow-wrap: anywhere;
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
