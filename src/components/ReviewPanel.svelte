<script lang="ts">
  import { onMount } from 'svelte';
  import { ApiError, jsonBody, request, roomEndpoint } from '../lib/api';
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
  import { exportHistory } from '../lib/history/download';
  import {
    authorLabel,
    contextColor,
    contextLabel,
    reviewData,
    type ReviewData,
    type ReviewItem,
    type ReviewNote,
    historyRevisions,
    reviewList,
    reviewListQuery,
    type HistoryDetail,
    type HistoryRun,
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
    selectRun: (run: HistoryRun) => Promise<boolean>;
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
    canWriteNotes: boolean;
    canCreateNote: boolean;
  } = $props();

  const details = ['episodes', 'groups', 'revisions'] as const;
  const detailLabels = ['Episodes', 'Groups', 'Revisions'];
  let detail = $state<HistoryDetail>('episodes');
  let page = $state.raw<ReviewPage>();
  let items = $state.raw<ReviewPage['items']>([]);
  let playbackPage = $state.raw<RevisionPage>();
  let revisions = $state.raw<RevisionPage['revisions']>([]);
  let markers = $state.raw<TimelineData['markers']>([]);
  let runsOnly = $state(false);
  let selected = $state<{ first_revision: number; last_revision: number }>();
  let busy = $state(false);
  let failure = $state('');
  let author = $state('');
  let loadedFilter = {
    detail: 'episodes' as HistoryDetail,
    runsOnly: false,
    author: '',
  };
  let showDiff = $state(false);
  let resetKey = $state(0);
  let exporting = $state(false);
  let exportError = $state('');
  let extra = $state.raw<ReviewData>();
  let draft = $state('');
  let writing = $state(false);
  let creating = $state(false);
  let draftAnchor = $state<{ revision: number; event?: number }>();
  let editing = $state<ReviewNote>();
  let noteError = $state('');
  let noteConflict = $state(false);
  const authorOptions = $derived.by(() => {
    const options = new Map(authors);
    for (const item of items) {
      if (item.kind === 'run') {
        const { participant_id: id, author_display_name: name } = item.run;
        options.set(id, authorLabel(id, name, options.get(id)));
      } else if (item.kind === 'edit') {
        const group =
          item.episode ??
          item.group ??
          item.pending_group ??
          item.revision_detail;
        if (group) {
          options.set(
            group.author,
            authorLabel(
              group.author,
              'author_display_name' in group
                ? group.author_display_name
                : undefined,
              options.get(group.author),
            ),
          );
        }
      }
    }
    return options;
  });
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
    timeZone: 'UTC',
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

  async function load(
    mode: 'refresh' | 'filter' | 'more' | 'auto',
    afterWrite = false,
  ) {
    if (busy || (writing && !afterWrite)) return;
    busy = true;
    failure = '';
    try {
      const pinned = mode === 'refresh' || mode === 'auto' ? undefined : page;
      const result = await reviewList(
        alias,
        lifetime.signal,
        reviewListQuery(detail, runsOnly, pinned, mode === 'more', author),
      );
      if (lifetime.signal.aborted) return;
      if (!pinned) {
        const through = result.through_event_seq;
        const [chart, playback, additional] = await Promise.all([
          timelineData(alias, lifetime.signal, through),
          historyRevisions(alias, lifetime.signal, through),
          reviewData(alias, lifetime.signal, result),
        ]);
        if (lifetime.signal.aborted) return;
        const timelineRuns = await loadTimelineRuns(chart, result);
        if (lifetime.signal.aborted || (mode === 'auto' && !isLive)) return;
        resetKey++;
        playbackPage = playback;
        revisions = playback.revisions;
        markers = chart.markers;
        extra = additional;
        showTimeline(chart, timelineRuns, additional);
      }
      loadedFilter = { detail, runsOnly, author };
      page = result;
      items = mode === 'more' ? [...items, ...result.items] : result.items;
    } catch {
      if (!lifetime.signal.aborted && mode !== 'auto') {
        ({ detail, runsOnly, author } = loadedFilter);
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
      const query = reviewListQuery('groups', true, prior, more);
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

  function itemKey(item: ReviewItem): string {
    if (item.kind === 'run') return item.run.run_id;
    if (item.kind === 'context') return item.interval.id;
    if (item.kind === 'note' || item.kind === 'note_change')
      return `${item.kind}-${item.note.review_seq}`;
    return String(
      (item.episode ?? item.group ?? item.pending_group)?.first_revision ??
        item.revision_detail?.revision,
    );
  }

  function startNote(note: ReviewNote | undefined = undefined) {
    if (busy || writing) return;
    if (!note && (!canCreateNote || revision === undefined)) return;
    draftAnchor =
      revision === undefined ? undefined : { revision, event: selectedEvent };
    noteError = '';
    noteConflict = false;
    creating = !note;
    editing = note;
    draft = note?.text ?? '';
  }

  async function saveNote(event: SubmitEvent) {
    event.preventDefault();
    if (
      writing ||
      busy ||
      !draft.trim() ||
      (creating && (closed || !draftAnchor))
    )
      return;
    writing = true;
    noteError = '';
    const base = `${roomEndpoint(alias)}/history/notes`;
    const note = editing;
    try {
      await request(note ? `${base}/${note.id}` : base, {
        method: note ? 'PATCH' : 'POST',
        signal: lifetime.signal,
        ...jsonBody(
          note
            ? { text: draft, expected_version: note.version }
            : {
                text: draft,
                revision: draftAnchor?.revision,
                event_seq: draftAnchor?.event,
              },
        ),
      });
      if (lifetime.signal.aborted) return;
      creating = false;
      editing = undefined;
      draft = '';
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
    const id = editing?.id;
    await load('refresh');
    const latest = extra?.notes.find((note) => note.id === id);
    if (
      latest &&
      editing &&
      editing.id === id &&
      latest.version !== editing.version
    ) {
      editing = latest;
      noteConflict = false;
      noteError = '';
    }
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
    <label class="detail">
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
      <span>{detailLabels[details.indexOf(detail)]}</span>
    </label>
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
    <Playback
      {points}
      {revision}
      showSeek={!isLive}
      resetKey={resetKey + reviewReset}
      {select}
      {cancelSelection}
      loadMore={playbackPage?.has_more ? loadPlayback : undefined}
    />
    <label class="filter">
      <input
        type="checkbox"
        bind:checked={runsOnly}
        disabled={busy || writing}
        onchange={() => {
          void load('filter');
        }}
      />
      Runs only
    </label>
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
    {#each items as item (itemKey(item))}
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
      {:else if item.kind === 'note'}
        <div class="history-event note">
          <button
            type="button"
            class="ghost"
            onclick={() =>
              selectManually(item.note.revision, item.note.event_seq)}
          >
            <strong>◇ {item.note.author_name}</strong>
            <small>{item.note.text}</small>
          </button>
          {#if canWriteNotes}<button
              type="button"
              class="ghost"
              onclick={() => startNote(item.note)}>Edit note</button
            >{/if}
        </div>
      {:else if item.kind === 'note_change'}
        <div class="history-event note">
          <span
            ><strong>Note edited · {item.note.editor_name}</strong>
            <small>{item.note.before} → {item.note.text}</small></span
          >
          <time datetime={item.note.recorded_at}
            >{time.format(new Date(item.note.recorded_at))}</time
          >
        </div>
      {:else if item.kind === 'context'}
        <div
          class="history-event note"
          style:border-left-color={contextColor(item.interval.participant_id)}
        >
          <span
            ><strong
              >{contextLabel(item.interval.kind)} · {item.interval
                .display_name}</strong
            >
            <small
              >{item.interval.started_at
                ? time.format(new Date(item.interval.started_at))
                : 'Unknown start'}
              – {item.interval.ended_at
                ? time.format(new Date(item.interval.ended_at))
                : 'Unknown end'}</small
            ></span
          >
        </div>
      {:else if item.episode || item.group}
        {@const group = item.episode ?? item.group!}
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
          <time datetime={item.recorded_at}
            >{time.format(new Date(item.recorded_at))}</time
          >
        </button>
      {:else if item.revision_detail}
        {@const entry = item.revision_detail}
        <button
          type="button"
          class="history-event"
          aria-pressed={!selectedRunID && revision === entry.revision}
          onclick={() =>
            choose({
              first_revision: entry.revision,
              last_revision: entry.revision,
            })}
        >
          <span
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
    {#if markers.length}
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
    {#if exportError}<p role="alert">{exportError}</p>{/if}
    {#if page?.has_more}<button
        type="button"
        disabled={busy || writing}
        onclick={() => void load('more')}>Load more</button
      >{/if}
    {#if revision !== undefined && showDiff}
      {#key `${revision}:${selected?.first_revision}:${page?.through_event_seq}`}
        <Diff
          {alias}
          {revision}
          firstRevision={selected?.first_revision}
          through={page?.through_event_seq}
        />
      {/key}
    {/if}
  </div>
  {#if creating || editing}
    <form class="note-form" onsubmit={saveNote}>
      <label
        >{editing
          ? `Edit note · revision ${editing.revision}`
          : `Add note · revision ${draftAnchor?.revision}`}
        <textarea
          bind:value={draft}
          disabled={writing || busy}
          maxlength="4096"
          rows="3"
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
          !draft.trim() ||
          (creating && closed)}>Save note</button
      >
      <button
        type="button"
        disabled={writing || busy}
        onclick={() => {
          creating = false;
          editing = undefined;
        }}>Cancel</button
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
    {#if canWriteNotes && canCreateNote && !closed && revision !== undefined}
      <button
        type="button"
        disabled={writing || busy}
        onclick={() => startNote()}>Add note</button
      >
    {/if}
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
  .note {
    border-left: 3px solid transparent;
    overflow-wrap: anywhere;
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
    justify-items: center;
    font-size: 10px;
    flex: 1;
    min-width: 40px;
  }
  .detail input {
    width: min(100%, 92px);
    margin: 0;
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
