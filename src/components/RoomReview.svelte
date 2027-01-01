<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte';
  import Timeline from './Timeline.svelte';
  import ReviewDeadline from './ReviewDeadline.svelte';
  import HistoryEditor from './HistoryEditor.svelte';
  import { loadEditorSettings } from '../lib/editor/live';
  import { ApiError } from '../lib/api';
  import {
    type groupReviewAPI,
    type GroupReviewRow,
    type RoomDetail,
  } from '../lib/group-review';
  import type { ManagedRoom } from '../lib/classroom';
  import {
    contextLabel,
    contextTimeRange,
    type HistoryRun,
    type ReviewData,
  } from '../lib/history/model';
  import type { InterviewClock, TimelineData } from '../lib/history/timeline';
  import type { RoomDocument } from '../lib/contracts';
  import {
    reviewDuration as duration,
    reviewShow,
  } from '../lib/group-review-format';
  let {
    roomID,
    row,
    asOf,
    api,
    denied,
    columns,
    actions,
    onDetail,
    onError,
    onRefresh,
  }: {
    roomID: string;
    row?: GroupReviewRow;
    asOf: string;
    api: ReturnType<typeof groupReviewAPI>;
    denied: boolean;
    columns: string[];
    actions: Snippet<[GroupReviewRow]>;
    onDetail: (room: ManagedRoom) => void;
    onError: (error: unknown) => void;
    onRefresh: () => void;
  } = $props();
  const prefs = loadEditorSettings();
  const contextTime = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  let detail = $state<RoomDetail>(),
    chart = $state<TimelineData>(),
    context = $state<ReviewData>(),
    code = $state<RoomDocument>(),
    runs = $state<HistoryRun[]>([]);
  let clock = $state.raw<InterviewClock>();
  let chartStartedAt: string | null | undefined;
  let pinned = $state(false),
    historyBusy = $state(false);
  let historyRequest: AbortController | undefined;
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
    cancelHistory();
  });
  function show(row: GroupReviewRow, key: string) {
    return reviewShow(row, key, asOf);
  }
  export async function loadDetail(signal: AbortSignal, d: RoomDetail) {
    const r = roomID;
    if (!r) return;
    if (signal.aborted || destroyed || roomID !== r) return;
    detail = d;
    onDetail(d.room);
    if (pinned || historyBusy) return;
    clock = {
      status: {
        interview_started_at: d.room.summary.first_join_at,
        closed_at: d.room.summary.closed_at,
        server_now: d.server_now ?? d.as_of ?? asOf,
        through_event_seq: d.document.event_seq,
        through_review_seq: d.through_review_seq,
      },
      receivedAt: performance.now(),
    };
    const changed =
      chartStartedAt !== d.room.summary.first_join_at ||
      chart?.through_event_seq !== d.document.event_seq ||
      context?.through_event_seq !== d.document.event_seq ||
      context?.through_review_seq !== d.through_review_seq;
    if (!changed) {
      code = d.document;
      return;
    }
    const [a, b, runData] = await Promise.all([
      api.analytics(r, d.document.event_seq, signal),
      api.review(r, d.document.event_seq, d.through_review_seq, signal),
      api.runs(r, d.document.event_seq, d.through_review_seq, signal),
    ]);
    if (
      !signal.aborted &&
      !destroyed &&
      roomID === r &&
      !pinned &&
      !historyBusy
    ) {
      chart = a;
      chartStartedAt = d.room.summary.first_join_at;
      context = b;
      runs = runData;
      code = d.document;
    }
  }

  export function cancelHistory() {
    historyRequest?.abort();
    historyRequest = undefined;
    historyBusy = false;
  }
  async function selectHistory(
    load: (
      room: string,
      cut: number,
      signal: AbortSignal,
    ) => Promise<RoomDocument>,
  ) {
    if (!roomID || !chart || denied) return;
    const room = roomID;
    const cut = chart.through_event_seq;
    cancelHistory();
    const request = new AbortController();
    historyRequest = request;
    historyBusy = true;
    try {
      const value = await load(room, cut, request.signal);
      if (!request.signal.aborted && roomID === room && !denied) {
        code = value;
        pinned = true;
      }
    } catch (e) {
      if (!request.signal.aborted) {
        onError(e);
        if (e instanceof ApiError && e.status === 404) onRefresh();
      }
    } finally {
      if (historyRequest === request) {
        historyRequest = undefined;
        historyBusy = false;
      }
    }
  }
  function choose(revision: number, at: number | undefined = undefined) {
    return selectHistory((room, cut, signal) =>
      api.revision(room, cut, revision, at, signal),
    );
  }
  function eventAt(at: string) {
    return selectHistory((room, cut, signal) =>
      api.atTime(room, cut, at, signal),
    );
  }
</script>

{#if row}{@render actions(row)}
  <section class="totals room-totals panel">
    {#each columns.slice(2) as k}<div>
        <small>{k}</small><strong
          >{#if k === 'Remaining' && row.deadline_at}<ReviewDeadline
              value={show(row, k)}
              deadline={row.deadline_at}
            />{:else}{show(row, k)}{/if}</strong
        >
      </div>{/each}
  </section>
  <details class="panel context-details">
    <summary>Context details</summary>
    <section class="totals context-totals">
      {#each [['Hidden', row.hidden], ['Unfocused', row.unfocused], ['Outside focus', row.outside_focus], ['Connection loss', row.disconnected]] as [kind, stats]}
        {#if typeof stats !== 'string'}
          <div>
            <small>{kind}</small>
            {#if row.context_quality === 'disabled' || row.context_quality === 'unavailable'}
              <strong
                >{row.context_quality === 'disabled'
                  ? 'Disabled'
                  : 'Unavailable'}</strong
              >
            {:else}
              <strong
                >{stats.count} · {duration(stats.duration_ms)}{stats.incomplete
                  ? ' · Incomplete'
                  : ''}</strong
              >
              <small
                >Max {duration(stats.max_ms)} · Current {duration(
                  stats.current_ms,
                )}</small
              >
              {#if stats.rate_per_10m !== null}<small
                  >{stats.rate_per_10m.toFixed(1)} / 10 min</small
                >{/if}
              {#if stats.fraction !== null}<small
                  >{(stats.fraction * 100).toFixed(1)}%</small
                >{/if}
            {/if}
          </div>
        {/if}
      {/each}
    </section>
  </details>{/if}
{#if detail?.room.notes}<p class="panel room-notes">
    {detail.room.notes}
  </p>{/if}
{#if detail && code}<div class="room-layout">
    <section class="panel editor">
      <header>Revision {code.revision} · Read only</header>
      <HistoryEditor document={code} preferences={prefs} busy={historyBusy} />
    </section>
    <section class="panel">
      <header class="top">
        History <button
          onclick={() => {
            cancelHistory();
            pinned = false;
            code = detail?.document;
            chart = undefined;
            onRefresh();
          }}>Latest revision</button
        >
      </header>
      <Timeline
        data={chart}
        createdAt={detail?.room.created_at}
        {clock}
        live={clock?.status.closed_at === null}
        showDuration={false}
        {runs}
        intervals={context?.intervals ?? []}
        notes={context?.notes ?? []}
        changes={context?.note_changes ?? []}
        select={choose}
        selectRun={(run) => choose(run.revision, run.start_seq)}
        selectContext={(interval) =>
          eventAt(interval.started_at ?? interval.observed_at)}
        revision={code.revision}
        showSeek={true}
      />
      <div class="events">
        <h3>Context</h3>
        {#each context?.intervals ?? [] as i}<button
            onclick={() => eventAt(i.started_at ?? i.observed_at)}
            >{contextLabel(i.kind)} · {contextTimeRange(i, contextTime)}
            · {i.display_name} · {i.source}</button
          >{/each}
      </div>
    </section>
  </div>{:else}<p>Loading room…</p>{/if}

<style>
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
  .context-details summary {
    padding: 5px 9px;
    font-size: 12px;
    color: var(--muted);
    cursor: pointer;
  }
  .context-totals {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .totals > div {
    min-width: 0;
    overflow-wrap: anywhere;
    padding: 6px 12px;
    border-right: 1px solid var(--border);
  }
  .totals strong {
    font-size: 17px;
  }
  small {
    display: block;
    color: var(--muted);
    font-size: 12px;
  }
  .room-notes {
    padding: 9px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    margin: 0;
  }
  .room-layout {
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
    gap: 12px;
    min-height: 520px;
  }
  .room-layout > section {
    min-width: 0;
  }
  .editor {
    display: flex;
    flex-direction: column;
  }
  .editor :global(.editor-host) {
    flex: 1;
    min-height: 440px;
    width: 100%;
  }
  .panel > header,
  .events {
    padding: 9px;
  }
  .events {
    display: grid;
    gap: 6px;
    align-content: start;
  }
  .events button {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  @media (max-width: 680px) {
    .totals {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .room-layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .editor :global(.editor-host) {
      min-height: 300px;
    }
  }
</style>
