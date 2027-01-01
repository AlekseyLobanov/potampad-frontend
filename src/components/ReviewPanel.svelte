<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { ApiError, jsonBody, request, roomEndpoint } from '../lib/api';
  import { runStatusLabels } from '../lib/execution/model';
  import Diff from './Diff.svelte';
  import HistoryIcon from './HistoryIcon.svelte';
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
    editRange,
    joinReviewPages,
    inheritReviewListVersion,
    rebaseReviewPage,
    reviewItemKey as itemKey,
    ReviewDetailsQueue,
    needsFinalReview,
    noteMutation,
    reviewAuthorOptions,
    reviewExtrasFailures,
    sameReviewCut,
  } from '../lib/history/review-state';
  import { exportHistory } from '../lib/history/download';
  import {
    authorLabel,
    contextColor,
    contextLabel,
    contextTimeRange,
    reviewData,
    type ReviewData,
    type ReviewCut,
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
    refreshIntervalMS,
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
    timelineSelectionCut,
    showClock,
    acceptCut,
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
    refreshIntervalMS: number;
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
      cut?: ReviewCut,
    ) => void;
    timelineSelectionCut?: ReviewCut;
    showClock: (status: ReviewStatus) => void;
    acceptCut: (
      cut: ReviewCut,
      signal: AbortSignal,
      runs: HistoryRun[],
    ) => void;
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
  const historyTimeoutMs = 10_000;
  type LoadMode = 'refresh' | 'filter' | 'more' | 'gap' | 'auto' | 'final';
  let page = $state.raw<ReviewPage>();
  let older = $state.raw<ReviewPage>();
  const items = $derived([...(page?.items ?? []), ...(older?.items ?? [])]);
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
  let loadingExtras = $state(false);
  let playbackFailure = $state(false);
  let playbackRequest: AbortController | undefined;
  let displayedChart: TimelineData | undefined;
  let displayedRuns: HistoryRun[] | undefined;
  let listRequest: AbortController | undefined;
  let selectionGeneration = 0;
  let playback = $state<ReturnType<typeof Playback>>();
  const detailsQueue = new ReviewDetailsQueue(loadExtras);
  let extrasTask: Promise<void> | undefined;
  let selectedDetails = $state.raw<ReviewCut>();
  let settledDetails: ReviewCut | undefined;
  let chartCut: ReviewCut | undefined;
  let playbackCut = $state.raw<ReviewCut>();
  let attemptedFinal: number | undefined;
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
  let verifyingExport = $state(false);
  let exportOperation: AbortController | undefined;
  let exportError = $state('');
  let extra = $state.raw<ReviewData>();
  let writing = $state(false);
  let noteInput = $state<HTMLTextAreaElement>();
  let noteError = $state('');
  let noteConflict = $state(false);
  const authorOptions = $derived(reviewAuthorOptions(authors, items));
  const playbackMatchesSelection = $derived(
    !selectedDetails || sameReviewCut(playbackCut, selectedDetails),
  );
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
    if (finalEvent === undefined) void load('refresh');
    void pollStatus();
    const poll = setInterval(() => void pollStatus(), refreshIntervalMS);
    return () => {
      clearInterval(poll);
      lifetime.abort();
      detailsQueue.cancel();
      showTimeline(undefined, []);
    };
  });

  let polling = false;
  let observedStart: string | null | undefined;
  let arrivalRefreshPending = false;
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
      if (
        current.interview_started_at &&
        current.interview_started_at !== observedStart
      )
        arrivalRefreshPending = true;
      observedStart = current.interview_started_at;
      if (isLive && hasNewReviewCut(current, page)) {
        await load('auto');
      } else if (isLive && arrivalRefreshPending && page) {
        pinDetails(page);
      }
    } catch {
      // Keep the last complete view while the room is reconnecting.
    } finally {
      polling = false;
    }
  }

  $effect(() => {
    if (!writing && needsFinalReview(finalEvent, attemptedFinal))
      untrack(() => void load('final'));
  });

  $effect(() => {
    const liveNow = isLive;
    untrack(() => {
      if (finalEvent !== undefined) return;
      if (liveNow) {
        selectedDetails = undefined;
        if (page) pinDetails(page);
      } else {
        const cut = selectedDetails ?? timelineSelectionCut ?? page;
        if (cut) selectDetails(cut);
      }
    });
  });

  $effect(() => {
    const cut = timelineSelectionCut;
    if (cut) untrack(() => selectDetails(cut));
  });

  function selectDetails(cut: ReviewCut | undefined) {
    if (
      !cut ||
      lifetime.signal.aborted ||
      (finalEvent !== undefined && cut.through_event_seq < finalEvent)
    )
      return;
    selectionGeneration++;
    selectedDetails = cut;
    pinDetails(cut);
  }

  function pinDetails(cut: ReviewCut) {
    // Candidate arrival changes analytics without advancing either journal.
    // Keep an existing historical selection pinned until the reviewer returns live.
    if (isLive && arrivalRefreshPending) {
      arrivalRefreshPending = false;
      settledDetails = undefined;
      detailsQueue.cancel();
    }
    extrasTask = detailsQueue.pin(cut, settledDetails);
    if (!extrasTask) loadingExtras = false;
  }

  function scrollAnchor(mode: LoadMode) {
    if (mode !== 'auto' || !reviewContent?.scrollTop) return;
    const viewport = reviewContent.getBoundingClientRect();
    const rows = [
      ...reviewContent.querySelectorAll<HTMLElement>('[data-history-key]'),
    ];
    const index = rows.findIndex(
      (row) => row.getBoundingClientRect().bottom > viewport.top,
    );
    if (index >= 0)
      return {
        key: rows[index].dataset.historyKey,
        endKey: rows
          .filter((row) => row.getBoundingClientRect().top < viewport.bottom)
          .at(-1)?.dataset.historyKey,
        offset: rows[index].getBoundingClientRect().top - viewport.top,
        index,
        scrollTop: reviewContent.scrollTop,
      };
  }

  async function restoreScroll(
    anchor: ReturnType<typeof scrollAnchor>,
    operation: AbortController,
  ) {
    if (!anchor) return;
    await tick();
    if (operation.signal.aborted || lifetime.signal.aborted || !reviewContent)
      return;
    const rows = [
      ...reviewContent.querySelectorAll<HTMLElement>('[data-history-key]'),
    ];
    const revision = Number(anchor.key);
    const regrouped =
      revision &&
      items.find((item) => {
        const range = editRange(item);
        return (
          range &&
          range.first_revision <= revision &&
          revision <= range.last_revision
        );
      });
    const row =
      rows.find((element) => element.dataset.historyKey === anchor.key) ??
      (regrouped &&
        rows.find(
          (element) => element.dataset.historyKey === itemKey(regrouped),
        )) ??
      rows[Math.min(anchor.index, rows.length - 1)];
    if (row)
      reviewContent.scrollTop +=
        row.getBoundingClientRect().top -
        reviewContent.getBoundingClientRect().top -
        anchor.offset;
  }

  async function load(mode: LoadMode, afterWrite = false) {
    if (
      lifetime.signal.aborted ||
      (busy && mode !== 'final') ||
      (writing && !afterWrite)
    )
      return;
    const startedLive = isLive;
    const generation = selectionGeneration;
    listRequest?.abort();
    const operation = new AbortController();
    listRequest = operation;
    const signal = AbortSignal.any([
      lifetime.signal,
      operation.signal,
      AbortSignal.timeout(historyTimeoutMs),
    ]);
    const current = () => !lifetime.signal.aborted && listRequest === operation;
    if (mode === 'final' || mode === 'refresh') {
      attemptedFinal = finalEvent;
      if (mode === 'final') {
        detailsQueue.cancel();
        loadingExtras = false;
        playbackRequest?.abort();
        playbackFailure = false;
      }
      playback?.stop();
    }
    busy = true;
    failure = '';
    try {
      const append = mode === 'more' || mode === 'gap';
      const cursor = mode === 'more' ? (older ?? page) : page;
      const pinned = mode === 'filter' || append ? cursor : undefined;
      const query = reviewListQuery(detail, filter, pinned, append, author);
      if (!append) query.set('list_version', 'true');
      const first = await reviewList(alias, signal, query);
      if (!current() || (mode === 'auto' && !isLive)) return;
      if (
        pinned
          ? !sameReviewCut(pinned, first)
          : page &&
            (first.through_event_seq < page.through_event_seq ||
              first.through_review_seq < page.through_review_seq)
      )
        throw new Error('Review list cut changed');

      const anchor = scrollAnchor(mode);
      const rebasedOlder =
        mode === 'auto' ? rebaseReviewPage(older, first) : undefined;
      const rebasedHead =
        mode === 'auto' && (!older || rebasedOlder)
          ? rebaseReviewPage(page, first)
          : undefined;
      let window: ReviewPage | undefined;
      if (
        !rebasedHead &&
        first.has_more &&
        anchor?.key &&
        !(
          first.items.some((item) => itemKey(item) === anchor.key) &&
          first.items.some((item) => itemKey(item) === anchor.endKey)
        )
      ) {
        const windowQuery = reviewListQuery(
          detail,
          filter,
          first,
          false,
          author,
        );
        windowQuery.set('anchor_item', anchor.key);
        const result = await reviewList(alias, signal, windowQuery);
        if (!current() || !isLive) return;
        const pinnedWindow = inheritReviewListVersion(first, result);
        if (pinnedWindow.anchor_found) window = pinnedWindow;
        if (reviewContent.scrollTop !== anchor.scrollTop) {
          // The reader moved while the window was loading. Try again on the next poll.
          return;
        }
      }
      if (!current() || (mode === 'auto' && !isLive)) return;
      if (finalEvent !== undefined && first.through_event_seq < finalEvent) {
        if (attemptedFinal === finalEvent)
          failure = 'Final history is unavailable.';
        return;
      }

      const changedCut = !sameReviewCut(page, first);
      if (rebasedHead) {
        page = rebasedHead;
        window = rebasedOlder;
      } else if (append && cursor) {
        const extended = joinReviewPages(cursor, first);
        if (mode === 'more' && older) older = extended;
        else page = extended;
        window = older;
      } else {
        page = first;
      }
      if (window && page && window.next - window.items.length <= page.next) {
        page = joinReviewPages(page, window);
        window = undefined;
      }
      older = window;
      loadedFilter = { detail, filter, author };
      if (changedCut || !pinned) {
        // Explicit Refresh from Live may provide a completion for the run
        // selected while the list was in flight. A later historical choice
        // keeps its previous cut and does not inherit that pending Refresh.
        if (startedLive || generation === selectionGeneration)
          acceptCut(
            first,
            lifetime.signal,
            items.flatMap((item) => (item.kind === 'run' ? [item.run] : [])),
          );
        if (
          mode === 'final' ||
          isLive ||
          (!startedLive && generation === selectionGeneration)
        ) {
          if (!isLive) selectedDetails = first;
          extrasTask =
            mode === 'auto' || mode === 'refresh'
              ? detailsQueue.offer(first, mode === 'auto')
              : detailsQueue.pin(first);
          if (
            mode === 'refresh' &&
            playbackFailure &&
            sameReviewCut(playbackCut, first)
          )
            void playback?.retryOlderRevisions();
        } else if (selectedDetails) {
          pinDetails(selectedDetails);
        }
      }
      await restoreScroll(anchor, operation);
    } catch {
      if (current() && mode !== 'auto') {
        ({ detail, filter, author } = loadedFilter);
        failure =
          finalEvent === undefined
            ? 'History is unavailable.'
            : 'Final history is unavailable.';
      }
    } finally {
      if (current()) busy = false;
    }
  }

  async function loadExtras(cut: ReviewCut, operation: AbortSignal) {
    if (isLive) arrivalRefreshPending = false;
    const signal = AbortSignal.any([
      lifetime.signal,
      operation,
      AbortSignal.timeout(historyTimeoutMs),
    ]);
    const current = () =>
      !operation.aborted &&
      !lifetime.signal.aborted &&
      (finalEvent === undefined || cut.through_event_seq >= finalEvent);
    loadingExtras = true;
    partialFailure = '';

    let chart: TimelineData | undefined;
    let runs: HistoryRun[] | undefined;
    const through = cut.through_event_seq;
    const chartTask = timelineData(alias, signal, through).then(
      async (result) => {
        if (result.through_event_seq !== through)
          throw new Error('Timeline cut changed');
        chart = result;
        runs = await loadTimelineRuns(result, cut, signal);
      },
    );
    const playbackTask = historyRevisions(alias, signal, through).then(
      (result) => {
        if (result.through_event_seq !== through)
          throw new Error('Playback cut changed');
        // When no timeline can be displayed yet, make playback immediately usable.
        if (current() && !signal.aborted && !displayedChart && !playbackPage)
          showPlayback(result, cut);
        return result;
      },
    );
    const reviewTask = reviewData(alias, signal, cut).then((result) => {
      if (!sameReviewCut(result, cut)) throw new Error('Review cut changed');
      return result;
    });
    const [, playbackResult, review] = await Promise.allSettled([
      chartTask,
      playbackTask,
      reviewTask,
    ]);
    if (!current()) return;
    settledDetails = cut;
    if (review.status === 'fulfilled') extra = review.value;
    else if (!sameReviewCut(extra, cut)) extra = undefined;

    // A retry can only replace data from another cut or fill missing data.
    // Keep already loaded playback pages and successful details for this cut.
    if (sameReviewCut(chartCut, cut)) {
      chart ??= displayedChart;
      runs ??= displayedRuns;
    }
    displayedChart = chart;
    displayedRuns = runs;
    chartCut = chart ? cut : undefined;
    markers = chart?.markers ?? [];
    showTimeline(chart, runs ?? [], chart ? extra : undefined, chartCut);
    if (!playbackPage || !sameReviewCut(playbackCut, cut))
      showPlayback(
        playbackResult.status === 'fulfilled'
          ? playbackResult.value
          : undefined,
        cut,
      );
    partialFailure = reviewExtrasFailures(
      chart !== undefined,
      playbackPage !== undefined,
      extra !== undefined,
      runs !== undefined,
    );
    loadingExtras = false;
  }

  function showPlayback(result: RevisionPage | undefined, cut: ReviewCut) {
    if (playbackPage === result && sameReviewCut(playbackCut, cut)) return;
    if (!result) playback?.stop();
    playbackRequest?.abort();
    playbackFailure = false;
    playbackPage = result;
    playbackCut = cut;
    revisions = result?.revisions ?? [];
  }

  async function loadTimelineRuns(
    chart: TimelineData,
    pinned: ReviewCut,
    signal: AbortSignal,
  ): Promise<HistoryRun[]> {
    if (!chart.range_start_at || !chart.range_end_at) return [];
    const result: HistoryRun[] = [];
    let prior: ReviewPage | undefined;
    do {
      const query = reviewListQuery(
        'groups',
        'run',
        prior ?? { ...pinned, next: 0 },
        !!prior,
      );
      query.set('start_at', chart.range_start_at);
      query.set('end_at', chart.range_end_at);
      prior = await reviewList(alias, signal, query);
      if (!sameReviewCut(prior, pinned))
        throw new Error('Run marker cut changed');
      for (const item of prior.items)
        if (item.kind === 'run') result.push(item.run);
    } while (prior.has_more && !signal.aborted);
    return result;
  }

  async function loadPlayback() {
    if (!playbackPage?.has_more) return;
    const cursor = playbackPage;
    const through = cursor.through_event_seq;
    playbackRequest?.abort();
    const request = new AbortController();
    playbackRequest = request;
    const current = () =>
      !lifetime.signal.aborted &&
      !request.signal.aborted &&
      playbackPage === cursor &&
      (finalEvent === undefined || through >= finalEvent);
    try {
      const next = await historyRevisions(
        alias,
        AbortSignal.any([
          lifetime.signal,
          request.signal,
          AbortSignal.timeout(historyTimeoutMs),
        ]),
        through,
        cursor.next_after_revision,
      );
      if (!current()) return;
      if (
        next.through_event_seq !== through ||
        next.next_after_revision <= cursor.next_after_revision
      )
        throw new Error('Invalid playback cursor');
      playbackPage = next;
      revisions = [...revisions, ...next.revisions];
      playbackFailure = false;
    } catch {
      if (current()) playbackFailure = true;
    }
  }

  $effect(() => {
    if (reviewReset >= 0) playbackRequest?.abort();
  });

  function choose(group: { first_revision: number; last_revision: number }) {
    selected = group;
    selectManually(group.last_revision, undefined, page);
  }

  function selectManually(
    revision: number,
    event: number | undefined = undefined,
    cut: ReviewCut | undefined = selectedDetails ?? page,
  ) {
    selectDetails(cut);
    playbackRequest?.abort();
    resetKey++;
    void select(revision, event);
  }

  function chooseRun(run: HistoryRun) {
    selectDetails(page);
    selected = undefined;
    showDiff = false;
    playbackRequest?.abort();
    resetKey++;
    void selectRun(run, page?.through_event_seq);
  }

  function viewLive() {
    selected = undefined;
    showDiff = false;
    playbackRequest?.abort();
    live();
  }

  function authorName(id: string, eventName = '') {
    return authorLabel(id, eventName, authors.get(id));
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
    await extrasTask;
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
    const operation = new AbortController();
    exportOperation = operation;
    const cancel = () => operation.abort();
    lifetime.signal.addEventListener('abort', cancel, { once: true });
    exportError = '';
    try {
      await exportHistory(alias, operation.signal, (value) => {
        if (!lifetime.signal.aborted) verifyingExport = value;
      });
    } catch (failure) {
      if (!lifetime.signal.aborted && !operation.signal.aborted)
        exportError =
          failure instanceof ApiError &&
          ['proof_expired', 'invalid_proof', 'rate_limited'].includes(
            failure.code,
          )
            ? failure.message
            : 'History export is unavailable.';
    } finally {
      lifetime.signal.removeEventListener('abort', cancel);
      exportOperation = undefined;
      verifyingExport = false;
      exporting = false;
    }
  }
</script>

{#snippet eventIcon(symbol: string, type = '')}
  <span class="event-icon {type}" aria-hidden="true"
    ><HistoryIcon kind={symbol} /></span
  >
{/snippet}

<aside
  class="review"
  aria-label="Room history"
  data-through-event-seq={page?.through_event_seq}
  data-through-review-seq={page?.through_review_seq}
>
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
      bind:this={playback}
      points={playbackMatchesSelection ? points : []}
      {revision}
      showSeek={!isLive}
      resetKey={resetKey + reviewReset}
      select={(revision) => {
        selectDetails(playbackCut);
        return select(revision);
      }}
      {cancelSelection}
      loadMore={playbackMatchesSelection && playbackPage?.has_more
        ? loadPlayback
        : undefined}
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
      {#each items as item, index (itemKey(item))}
        {#if older && index === page?.items.length}
          <button
            type="button"
            disabled={busy || writing}
            onclick={() => void load('gap')}>Load events between</button
          >
        {/if}
        {#if item.kind === 'run'}
          <button
            class="history-event"
            data-history-key={itemKey(item)}
            type="button"
            aria-pressed={selectedRunID === item.run.run_id}
            onclick={() => chooseRun(item.run)}
          >
            {@render eventIcon('run')}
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
            {@render eventIcon('note', 'note-icon')}
            <button
              type="button"
              class="ghost event-info note-link"
              onclick={() =>
                selectManually(item.note.revision, item.note.event_seq, page)}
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
            {@render eventIcon('edit-note', 'note-icon')}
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
                ? 'connection'
                : interval.kind === 'page_hidden'
                  ? 'hidden'
                  : 'unfocused',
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
            {@render eventIcon('code')}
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
            {@render eventIcon('code')}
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
            {@render eventIcon('code')}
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
        {#if page && !busy && !failure}<p>
            {author
              ? 'No matching history events.'
              : filter
                ? filters.find((entry) => entry.value === filter)?.empty
                : closed
                  ? 'No activity recorded.'
                  : 'Edits will appear here as people type.'}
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
            onclick={() =>
              selectManually(marker.last_revision, undefined, chartCut)}
            >{markerLabel(marker.type)}</button
          >
        {/each}
      </details>
    {/if}
    {#if busy}<p role="status">Loading history…</p>{/if}
    {#if failure}<p role="alert">{failure}</p>{/if}
    {#if partialFailure || playbackFailure}<p role="status">
        Unavailable: {[
          partialFailure,
          playbackFailure && 'Older playback revisions',
        ]
          .filter(Boolean)
          .join(', ')}. Refresh to retry.
      </p>{/if}
    {#if exportError}<p role="alert">{exportError}</p>{/if}
    {#if (older ?? page)?.has_more}<button
        type="button"
        disabled={busy || writing}
        onclick={() => void load('more')}>Load more</button
      >{/if}
    {#if revision !== undefined && showDiff}
      <Diff
        {alias}
        {revision}
        firstRevision={currentGroup?.first_revision}
        through={atFinal ? finalEvent : page?.through_event_seq}
      />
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
    {#if loadingExtras}<p role="status">
        {playbackPage || markers.length
          ? 'Updating history details…'
          : 'Loading history details…'}
      </p>{/if}
    <div class="review-primary-actions">
      <button type="button" disabled={exporting} onclick={() => void download()}
        >{verifyingExport
          ? 'Verifying…'
          : exporting
            ? 'Exporting…'
            : 'Export JSON'}</button
      >
      <button
        type="button"
        disabled={busy || writing}
        onclick={() => void load('refresh')}>Refresh</button
      >
    </div>
    {#if verifyingExport}<button
        type="button"
        onclick={() => exportOperation?.abort()}>Cancel verification</button
      >{/if}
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
    overflow-anchor: none;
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
    flex-wrap: wrap;
    border-bottom: 0;
    border-top: 1px solid var(--border);
    background: var(--surface);
  }
  .review-primary-actions {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .review-foot p {
    margin: 0;
    color: var(--muted);
    font-size: 11px;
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
