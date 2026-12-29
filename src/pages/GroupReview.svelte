<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Shell from '../components/Shell.svelte';
  import ReviewActions from '../components/ReviewActions.svelte';
  import { managementError } from '../lib/group-management';
  import Dialog from '../components/Dialog.svelte';
  import Timeline from '../components/Timeline.svelte';
  import HistoryEditor from '../components/HistoryEditor.svelte';
  import { loadEditorSettings } from '../lib/editor/live';
  import { copyText } from '../lib/clipboard';
  import { ApiError } from '../lib/api';
  import {
    groupReviewAPI,
    reviewRoomPatch,
    newReviewActionState,
    type ReviewActionState,
    miniTimeline,
    type GroupOverview,
    type GroupReviewRow,
    type RoomDetail,
    type ReviewLink,
  } from '../lib/group-review';
  import { issueManagedReviewerLink, type Admission } from '../lib/classroom';
  import { localDateInput } from '../lib/groups';
  import {
    contextLabel,
    type ReviewData,
    type HistoryRun,
    contextTimeRange,
  } from '../lib/history/model';
  import type { TimelineData } from '../lib/history/timeline';
  import type { RoomDocument } from '../lib/contracts';
  let {
    id,
    admin,
    roomID,
    initialKey = $bindable(),
    onNavigate,
  }: {
    id: string;
    admin: boolean;
    roomID?: string;
    initialKey?: string;
    onNavigate: (path: string) => void;
  } = $props();
  const api = $derived(groupReviewAPI(id, admin));
  const path = $derived(
    admin ? `/admin/groups/${id}/review` : `/group-review/${id}`,
  );
  const prefs = loadEditorSettings();
  const lifetime = new AbortController();
  let actionStates = $state<Record<string, ReviewActionState>>({
    [untrack(() => id)]: newReviewActionState(),
  });
  let ready = false;
  let order = $state<string[]>([]);
  const pageSize = 50;
  let pageCursors = $state<string[]>([]);
  let runs = $state<HistoryRun[]>([]);
  const contextTime = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  let overview = $state<GroupOverview>(),
    detail = $state<RoomDetail>(),
    chart = $state<TimelineData>(),
    context = $state<ReviewData>(),
    code = $state<RoomDocument>();
  let windowSize = $state('15m'),
    view = $state(innerWidth < 680 ? 'Cards' : 'List'),
    search = $state(''),
    filter = $state('all'),
    sort = $state('Last edit'),
    ascending = $state(false);
  let error = $state(''),
    notice = $state(''),
    denied = $state(false),
    busy = $state(false),
    stale = $state(false),
    pinned = $state(false),
    historyBusy = $state(false);
  let timer: ReturnType<typeof setTimeout>,
    polling = false,
    pollPending = false,
    overviewWindow: string | undefined,
    requestController: AbortController | undefined,
    historyRequest: AbortController | undefined,
    selected: string | undefined,
    scroll = 0;
  let dialogRequest = $state.raw<AbortController>();
  let dialogError = $state('');
  let modal = $state(''),
    target = $state<GroupReviewRow>(),
    draft = $state<RoomDetail>(),
    conflict = $state<RoomDetail>(),
    title = $state(''),
    notes = $state(''),
    begin = $state(''),
    end = $state(''),
    limit = $state<number | undefined>(),
    seats = $state<number | undefined>();
  let admissions = $state<Admission[]>([]),
    links = $state<ReviewLink[]>([]),
    label = $state(''),
    canClose = $state(false),
    expiry = $state(''),
    issued = $state('');
  const columns = [
    'Room',
    'Status',
    'Last edit',
    'Hidden',
    'Disconnected',
    'Runs',
    'Elapsed',
    'Remaining',
  ];
  const current = $derived(overview?.rows.find((r) => r.room_id === roomID));
  const ranked = $derived(
    (overview?.rows ?? [])
      .filter(
        (r) =>
          `${r.title} ${r.alias}`
            .toLowerCase()
            .includes(search.trim().toLowerCase()) &&
          (filter === 'all' ||
            (filter === 'context'
              ? r.hidden.duration_ms > 0 ||
                r.hidden.count > 0 ||
                r.disconnected.duration_ms > 0 ||
                r.disconnected.count > 0 ||
                r.unfocused.duration_ms > 0 ||
                r.unfocused.count > 0
              : r.status === filter)),
      )
      .sort((a, b) => {
        const x = value(a, sort),
          y = value(b, sort);
        if (x === null || y === null)
          return (
            Number(x === null) - Number(y === null) ||
            a.room_id.localeCompare(b.room_id)
          );
        const cmp =
          typeof x === 'string' && typeof y === 'string'
            ? x.localeCompare(y)
            : Number(x) - Number(y);
        return (ascending ? cmp : -cmp) || a.room_id.localeCompare(b.room_id);
      }),
  );
  const visible = $derived(
    [...ranked].sort((a, b) => {
      const x = order.indexOf(a.room_id),
        y = order.indexOf(b.room_id);
      return (
        (x < 0 ? Number.MAX_SAFE_INTEGER : x) -
        (y < 0 ? Number.MAX_SAFE_INTEGER : y)
      );
    }),
  );
  const pageStart = $derived.by(() => {
    const cursor = pageCursors.at(-1);
    if (!cursor) return 0;
    const index = visible.findIndex((r) => r.room_id === cursor);
    if (index >= 0) return index + 1;
    const next = visible.findIndex(
      (r) => order.indexOf(r.room_id) > order.indexOf(cursor),
    );
    return next < 0 ? visible.length : next;
  });
  const pageRows = $derived(visible.slice(pageStart, pageStart + pageSize));
  function updateOrder() {
    order = ranked.map((r) => r.room_id);
    pageCursors = [];
  }
  function nextPage() {
    if (!order.length) order = ranked.map((r) => r.room_id);
    const last = pageRows.at(-1);
    if (last) pageCursors = [...pageCursors, last.room_id];
  }
  $effect(() => {
    search;
    filter;
    sort;
    ascending;
    order = [];
    pageCursors = [];
  });
  function value(r: GroupReviewRow, k: string): string | number | null {
    switch (k) {
      case 'Room':
        return r.title || r.alias;
      case 'Status':
        return r.status;
      case 'Last edit':
        return r.last_student_edit_at
          ? Date.parse(r.last_student_edit_at)
          : null;
      case 'Hidden':
        return r.context_quality === 'disabled' ||
          r.context_quality === 'unavailable'
          ? null
          : r.hidden.duration_ms;
      case 'Disconnected':
        return r.context_quality === 'disabled' ||
          r.context_quality === 'unavailable'
          ? null
          : r.disconnected.duration_ms;
      case 'Runs':
        return r.run_count_window;
      case 'Elapsed':
        return r.elapsed_ms;
      default:
        return r.remaining_ms;
    }
  }
  function duration(n: number | null) {
    if (n === null) return '—';
    const s = Math.max(0, Math.floor(n / 1000));
    return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
  }
  function show(r: GroupReviewRow, k: string) {
    const v = value(r, k);
    if (v === null) {
      if (
        (k === 'Hidden' || k === 'Disconnected') &&
        r.context_quality === 'disabled'
      )
        return 'Disabled';
      return '—';
    }
    if (k === 'Room' || k === 'Status' || k === 'Runs')
      return String(v).replace(/_/g, ' ');
    if (k === 'Last edit')
      return duration(Date.parse(overview!.as_of) - Number(v));
    const count =
      k === 'Hidden'
        ? r.hidden.count
        : k === 'Disconnected'
          ? r.disconnected.count
          : 0;
    const summary =
      k === 'Hidden'
        ? r.hidden
        : k === 'Disconnected'
          ? r.disconnected
          : undefined;
    return `${count ? count + ' · ' : ''}${duration(Number(v))}${summary?.incomplete ? ' · Incomplete' : ''}`;
  }
  function reorder(k: string) {
    ascending =
      sort === k
        ? !ascending
        : k === 'Room' || k === 'Status' || k === 'Remaining';
    sort = k;
  }
  function fail(e: unknown, groupUnavailable = false) {
    if (lifetime.signal.aborted) return;
    if (
      e instanceof ApiError &&
      (e.status === 401 ||
        e.status === 403 ||
        (groupUnavailable && e.status === 404))
    ) {
      denied = true;
      overview = undefined;
      detail = undefined;
      chart = undefined;
      context = undefined;
      runs = [];
      code = undefined;
      closeDialog();
      requestController?.abort();
      cancelHistory();
      lifetime.abort();
    }
    error = e instanceof Error ? e.message : 'Request failed';
  }
  function clearRoom() {
    cancelHistory();
    closeDialog();
    detail = undefined;
    chart = undefined;
    context = undefined;
    runs = [];
    code = undefined;
    pinned = false;
    onNavigate(path);
  }
  async function loadDetail(signal: AbortSignal) {
    const r = roomID;
    if (!r) return;
    const d = await api.detail(r, signal);
    if (signal.aborted || roomID !== r) return;
    detail = d;
    if (pinned || historyBusy) return;
    const changed =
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
    if (!signal.aborted && roomID === r && !pinned && !historyBusy) {
      chart = a;
      context = b;
      runs = runData;
      code = d.document;
    }
  }

  async function poll() {
    if (
      !ready ||
      polling ||
      document.hidden ||
      denied ||
      lifetime.signal.aborted
    )
      return;
    polling = true;
    pollPending = false;
    const requestedWindow = windowSize;
    requestController = new AbortController();
    const signal = requestController.signal;
    let delay = 5000;
    let overviewLoaded = false;
    try {
      const next = await api.overview(requestedWindow, signal);
      if (signal.aborted || requestedWindow !== windowSize) return;
      overviewLoaded = true;
      if (
        !overview ||
        overviewWindow !== requestedWindow ||
        Date.parse(next.as_of) >= Date.parse(overview.as_of)
      ) {
        overview = next;
        overviewWindow = requestedWindow;
      } else {
        const allowed = new Set(next.rows.map((r) => r.room_id));
        overview = {
          ...overview,
          rights: next.rights,
          rows: overview.rows.filter((r) => allowed.has(r.room_id)),
        };
      }
      if (!order.length) updateOrder();
      else {
        const known = new Set(order);
        order = [
          ...order,
          ...ranked.filter((r) => !known.has(r.room_id)).map((r) => r.room_id),
        ];
      }
      if (target && !next.rows.some((r) => r.room_id === target?.room_id))
        closeDialog();
      if (roomID && !next.rows.some((r) => r.room_id === roomID)) {
        clearRoom();
      }
      if (roomID && next.rows.some((r) => r.room_id === roomID))
        await loadDetail(signal);
      stale = Date.now() - Date.parse(overview!.as_of) > 15000;
      error = '';
      delay = next.refresh_ms;
    } catch (e) {
      if (!signal.aborted) {
        if (
          overviewLoaded &&
          roomID &&
          e instanceof ApiError &&
          e.status === 404
        ) {
          clearRoom();
          pollPending = true;
        } else fail(e, !overviewLoaded);
        stale = true;
        delay = e instanceof ApiError ? (e.retryAfterMs ?? 10000) : 10000;
      }
    } finally {
      polling = false;
      if (!denied && !lifetime.signal.aborted && !document.hidden) {
        const nextDelay = pollPending ? 0 : delay + Math.random() * 200;
        timer = setTimeout(poll, nextDelay);
      }
    }
  }
  function refresh() {
    clearTimeout(timer);
    if (polling) pollPending = true;
    else void poll();
  }
  function changeWindow() {
    stale = true;
    requestController?.abort();
    refresh();
  }
  function checkAge() {
    if (overview && Date.now() - Date.parse(overview.as_of) >= 15000)
      stale = true;
  }
  onMount(() => {
    const ageTimer = setInterval(checkAge, 1000);
    const visibility = () => {
      clearTimeout(timer);
      if (document.hidden) requestController?.abort();
      else {
        checkAge();
        refresh();
      }
    };
    document.addEventListener('visibilitychange', visibility);
    const key = initialKey;
    initialKey = undefined;
    void (async () => {
      try {
        if (key && !admin) await api.exchange(key, lifetime.signal);
        ready = true;
        await poll();
      } catch (e) {
        fail(e);
      }
    })();
    return () => {
      lifetime.abort();
      requestController?.abort();
      cancelHistory();
      closeDialog();
      clearTimeout(timer);
      clearInterval(ageTimer);
      document.removeEventListener('visibilitychange', visibility);
    };
  });
  $effect(() => {
    if (roomID !== selected) {
      selected = roomID;
      if (roomID && !actionStates[roomID])
        actionStates[roomID] = newReviewActionState();
      requestController?.abort();
      cancelHistory();
      closeDialog();
      detail = undefined;
      chart = undefined;
      context = undefined;
      runs = [];
      code = undefined;
      pinned = false;
      if (roomID && ready) refresh();
      else
        void tick().then(() =>
          document.querySelector('.review')?.scrollTo(0, scroll),
        );
    }
  });
  function open(r: GroupReviewRow) {
    scroll = document.querySelector('.review')?.scrollTop ?? 0;
    onNavigate(`${path}/rooms/${r.room_id}`);
  }
  function cancelHistory() {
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
        fail(e);
        if (e instanceof ApiError && e.status === 404) refresh();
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

  function closeDialog(request = dialogRequest) {
    if (request !== dialogRequest) return;
    request?.abort();
    dialogRequest = undefined;
    modal = '';
    target = undefined;
    draft = undefined;
    admissions = [];
    links = [];
    conflict = undefined;
    issued = '';
    dialogError = '';
    busy = false;
  }
  function openDialog(
    kind: string,
    room: GroupReviewRow | undefined = undefined,
  ) {
    closeDialog();
    const request = new AbortController();
    dialogRequest = request;
    target = room;
    modal = kind;
    return request;
  }
  function currentDialog(request: AbortController) {
    return dialogRequest === request && !request.signal.aborted && !denied;
  }
  async function performDialog(
    request: AbortController,
    action: (signal: AbortSignal) => Promise<void>,
  ) {
    if (!currentDialog(request) || busy) return;
    busy = true;
    dialogError = '';
    try {
      await action(request.signal);
    } catch (e) {
      if (currentDialog(request)) {
        if (target && e instanceof ApiError && e.status === 404) {
          closeDialog(request);
          refresh();
        } else {
          dialogError =
            e instanceof ApiError && e.code === 'deadline_in_past'
              ? 'The resulting deadline has already passed. Choose a longer personal limit or a future end time.'
              : e instanceof ApiError && e.code === 'invalid_request'
                ? 'Check the room limits and window. If both boundaries are set, the end must be after the opening time.'
                : e instanceof ApiError && e.code === 'room_closed'
                  ? managementError(e)
                  : e instanceof Error
                    ? e.message
                    : 'Request failed';
          fail(e);
        }
      }
    } finally {
      if (currentDialog(request)) busy = false;
    }
  }
  function manage(r: GroupReviewRow, kind: string) {
    const request = openDialog(kind, r);
    return performDialog(request, async (signal) => {
      const [d, list] = await Promise.all([
        api.detail(r.room_id, signal),
        kind === 'Room settings' ? api.admissions(r.room_id, signal) : [],
      ]);
      if (!currentDialog(request) || d.room.id !== r.room_id) return;
      draft = d;
      admissions = list;
      title = d.room.title;
      notes = d.room.notes;
      begin = localDateInput(d.room.begin_at);
      end = localDateInput(d.room.end_at);
      limit =
        d.room.time_limit_ms === null
          ? undefined
          : d.room.time_limit_ms / 60000;
      seats = d.room.max_users ?? undefined;
    });
  }
  function save() {
    const request = dialogRequest;
    const room = target;
    const old = draft?.room;
    if (!request || !room || !old || old.id !== room.room_id || stale || denied)
      return;
    return performDialog(request, async (signal) => {
      const patch = reviewRoomPatch(
        old,
        { title, notes, begin, end, limit, seats },
        modal === 'Metadata',
      );
      try {
        if (Object.keys(patch).length > 1)
          await api.patch(room.room_id, patch, signal);
        if (currentDialog(request)) closeDialog(request);
        refresh();
      } catch (e) {
        if (
          !(e instanceof ApiError) ||
          e.code !== 'version_conflict' ||
          !currentDialog(request)
        )
          throw e;
        const fresh = await api.detail(room.room_id, signal);
        if (!currentDialog(request)) return;
        // Refresh untouched fields while preserving only the user's edits.
        if (title === old.title) title = fresh.room.title;
        if (notes === old.notes) notes = fresh.room.notes;
        if (begin === localDateInput(old.begin_at))
          begin = localDateInput(fresh.room.begin_at);
        if (end === localDateInput(old.end_at))
          end = localDateInput(fresh.room.end_at);
        if ((limit === undefined ? null : limit * 60000) === old.time_limit_ms)
          limit =
            fresh.room.time_limit_ms === null
              ? undefined
              : fresh.room.time_limit_ms / 60000;
        if ((seats ?? null) === old.max_users)
          seats = fresh.room.max_users ?? undefined;
        draft = fresh;
        conflict = fresh;
      }
    });
  }
  function endRoom() {
    const request = dialogRequest;
    const room = target;
    if (!request || !room || stale || denied) return;
    return performDialog(request, async (signal) => {
      await api.close(room.room_id, signal);
      if (currentDialog(request)) closeDialog(request);
      refresh();
    });
  }
  function revokeAdmission(a: Admission) {
    const request = dialogRequest;
    const room = target;
    if (
      !request ||
      !room ||
      draft?.room.id !== room.room_id ||
      stale ||
      denied ||
      busy ||
      !confirm(`Revoke admission for ${a.display_name}?`)
    )
      return;
    return performDialog(request, async (signal) => {
      await api.revokeAdmission(room.room_id, a.participant_id, signal);
      const next = await api.admissions(room.room_id, signal);
      if (currentDialog(request)) admissions = next;
      refresh();
    });
  }
  async function copy(value: string) {
    try {
      await copyText(value);
      notice = 'Copied';
    } catch (e) {
      fail(e);
    }
  }
  async function copyReview(r: GroupReviewRow) {
    if (denied || (admin && stale)) return;
    try {
      if (admin) {
        const link = await issueManagedReviewerLink(r.room_id, lifetime.signal);
        await copy(new URL(link.reviewer_url, location.origin).href);
      } else
        await copy(new URL(`${path}/rooms/${r.room_id}`, location.origin).href);
    } catch (e) {
      fail(e);
    }
  }
  function showLinks() {
    const request = openDialog('Review links');
    return performDialog(request, async (signal) => {
      const next = await api.links(signal);
      if (currentDialog(request)) links = next;
    });
  }
  function issue() {
    const request = dialogRequest;
    if (!request || stale || denied) return;
    return performDialog(request, async (signal) => {
      const l = await api.issue(
        label,
        canClose,
        expiry ? new Date(expiry).toISOString() : null,
        signal,
      );
      if (!currentDialog(request)) return;
      issued = new URL(l.url, location.origin).href;
      label = '';
      const next = await api.links(signal);
      if (currentDialog(request)) links = next;
    });
  }
  function revoke(l: ReviewLink) {
    const request = dialogRequest;
    if (!request || stale || denied || busy || !confirm(`Revoke ${l.label}?`))
      return;
    return performDialog(request, async (signal) => {
      await api.revoke(l.id, signal);
      const next = await api.links(signal);
      if (currentDialog(request)) links = next;
    });
  }
</script>

{#snippet actions(r: GroupReviewRow)}
  <div class="actions">
    <button
      disabled={stale || r.status === 'closed'}
      aria-label="Room settings"
      title="Room settings"
      onclick={() => manage(r, 'Room settings')}
      ><svg
        class="icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
        ><circle cx="12" cy="12" r="3" /><path
          d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9 7 7m10 10 2.1 2.1M4.9 19.1 7 17m10-10 2.1-2.1"
        /><circle cx="12" cy="12" r="7" /></svg
      > Settings</button
    ><button
      disabled={stale || r.status === 'closed'}
      onclick={() => manage(r, 'Metadata')}>Metadata</button
    ><button
      onclick={() => copy(new URL(`/r/${r.alias}`, location.origin).href)}
      aria-label="Copy room link"
      title="Copy room link"
      ><svg
        class="icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
        ><path
          d="M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-2 2M14 11a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l2-2"
        /></svg
      > Copy room link</button
    ><button
      disabled={admin && stale}
      onclick={() => copyReview(r)}
      aria-label="Copy review link"
      title="Copy review link"
      ><svg
        class="icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
        ><circle cx="8" cy="8" r="4" /><path
          d="m11 11 9 9m-4-4 3-3m-1 5 3-3"
        /></svg
      > Copy review link</button
    >{#if overview?.rights.can_close && !roomID}<button
        class="danger"
        disabled={stale || r.status === 'closed'}
        onclick={() => openDialog('End Room?', r)}>End Room</button
      >{/if}
  </div>
{/snippet}
<Shell
  label={admin ? 'Administration' : 'Group review'}
  onHome={() => onNavigate(admin ? '/admin' : '/')}
>
  <main class="review">
    {#if error}<p role="alert" class="error">{error}</p>{/if}
    {#if denied}<h1>Review access unavailable</h1>{:else if !overview}<p
        role="status"
      >
        Loading group review…
      </p>{:else}
      <header class="top">
        <div>
          {#if roomID}<button onclick={() => onNavigate(path)}>← Group</button
            >{/if}
          <h1>
            {roomID
              ? current?.title || current?.alias || 'Room'
              : overview.group.title}
          </h1>
          {#if current}<small
              >{current.alias} · {current.status.replace(/_/g, ' ')}</small
            >{:else if !admin}<small
              >Access until {new Date(
                overview.rights.expires_at,
              ).toLocaleString()}</small
            >{:else if overview.group.expires_at}<small
              >Group expires {new Date(
                overview.group.expires_at,
              ).toLocaleString()}</small
            >{/if}
        </div>
        <span class:stale role="status"
          >{stale ? 'Data is stale · ' : ''}{new Date(
            overview.as_of,
          ).toLocaleTimeString()}</span
        >
      </header>
      {#key roomID ?? id}
        {#if actionStates[roomID ?? id]}
          <ReviewActions
            rows={roomID ? (current ? [current] : []) : overview.rows}
            {roomID}
            {admin}
            bind:actionState={actionStates[roomID ?? id]}
            actionSignal={lifetime.signal}
            startAction={api.startAction}
            readOperation={api.readOperation}
            canClose={overview.rights.can_close}
            onExpired={() =>
              fail(
                new ApiError(401, 'session_required', 'Review session expired'),
              )}
            onChanged={refresh}
            disabled={stale}
          />
        {/if}
      {/key}
      {#if roomID}
        {#if current}{@render actions(current)}
          <section class="totals room-totals panel">
            {#each columns.slice(2) as k}<div>
                <small>{k}</small><strong>{show(current, k)}</strong>
              </div>{/each}
          </section>
          <section class="totals context-totals panel">
            {#each [['Hidden', current.hidden], ['Unfocused', current.unfocused], ['Outside focus', current.outside_focus], ['Connection loss', current.disconnected]] as [kind, stats]}
              {#if typeof stats !== 'string'}
                <div>
                  <small>{kind}</small>
                  {#if current.context_quality === 'disabled' || current.context_quality === 'unavailable'}
                    <strong
                      >{current.context_quality === 'disabled'
                        ? 'Disabled'
                        : 'Unavailable'}</strong
                    >
                  {:else}
                    <strong
                      >{stats.count} · {duration(
                        stats.duration_ms,
                      )}{stats.incomplete ? ' · Incomplete' : ''}</strong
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
          </section>{/if}
        {#if detail?.room.notes}<p class="panel room-notes">
            {detail.room.notes}
          </p>{/if}
        {#if detail && code}<div class="room-layout">
            <section class="panel editor">
              <header>Revision {code.revision} · Read only</header>
              <HistoryEditor
                document={code}
                preferences={prefs}
                busy={historyBusy}
              />
            </section>
            <section class="panel">
              <header class="top">
                History <button
                  onclick={() => {
                    cancelHistory();
                    pinned = false;
                    code = detail?.document;
                    chart = undefined;
                    refresh();
                  }}>Latest revision</button
                >
              </header>
              <Timeline
                data={chart}
                {runs}
                intervals={context?.intervals ?? []}
                notes={context?.notes ?? []}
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
      {:else}
        {#if admin}<section class="panel actions">
            <strong>Group actions</strong><button onclick={showLinks}
              >Review links</button
            ><button onclick={() => copy(id)}>Copy ID</button><button
              onclick={() =>
                copy(
                  overview!.rows
                    .map((r) => new URL(`/r/${r.alias}`, location.origin).href)
                    .join('\n'),
                )}>Copy room links</button
            >
          </section>
        {/if}
        <section class="totals panel">
          {#each [['Rooms', overview.totals.rooms], ['Started', overview.totals.started], ['Edited in 2 min', overview.totals.active], ['Connection lost', overview.totals.disconnected], ['Closed', overview.totals.closed]] as item}<div
            >
              <small>{item[0]}</small><strong>{item[1]}</strong>
            </div>{/each}
          <small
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
        </section>
        <section class="panel">
          <div class="toolbar">
            <input
              aria-label="Search title or alias"
              placeholder="Search title or alias"
              bind:value={search}
            /><select aria-label="Filter rooms" bind:value={filter}
              ><option value="all">All rooms</option
              >{#each ['waiting', 'scheduled', 'running', 'editing', 'idle', 'connection_lost', 'page_hidden', 'closed', 'context'] as s}<option
                  value={s}>{s.replace(/_/g, ' ')}</option
                >{/each}</select
            ><select
              aria-label="Observation window"
              bind:value={windowSize}
              onchange={changeWindow}
              ><option value="15m">Last 15 min</option><option value="60m"
                >Last 60 min</option
              ><option value="all">From start</option></select
            ><small
              >{pageRows.length} of {visible.length} matching · {overview.rows
                .length} total</small
            ><button onclick={updateOrder}>Refresh order</button><button
              aria-pressed={view === 'List'}
              onclick={() => (view = 'List')}>List</button
            ><button
              aria-pressed={view === 'Cards'}
              onclick={() => (view = 'Cards')}>Cards</button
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
                      >{#if k === 'Status'}<th>Activity</th>{/if}{/each}<th
                      >Actions</th
                    ></tr
                  ></thead
                ><tbody
                  >{#each pageRows as r (r.room_id)}<tr
                      ><td
                        ><button class="room-name" onclick={() => open(r)}
                          >{r.title || r.alias}</button
                        ><small>{r.alias}</small>{#if r.notes}<p
                            class="row-notes"
                          >
                            {r.notes}
                          </p>{/if}</td
                      ><td>{show(r, 'Status')}</td><td class="mini"
                        ><Timeline
                          data={miniTimeline(r)}
                          compact={true}
                          select={() => open(r)}
                          selectRun={() => open(r)}
                          showSeek={false}
                        /></td
                      >{#each columns.slice(2) as k}<td>{show(r, k)}</td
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
                  <button class="room-name" onclick={() => open(r)}
                    >{r.title || r.alias}</button
                  ><small>{r.alias} · {show(r, 'Status')}</small>{#if r.notes}<p
                      class="row-notes"
                    >
                      {r.notes}
                    </p>{/if}
                  <div class="mini">
                    <Timeline
                      data={miniTimeline(r)}
                      compact={true}
                      select={() => open(r)}
                      selectRun={() => open(r)}
                      showSeek={false}
                    />
                  </div>
                  <div class="metrics">
                    {#each columns.slice(2) as k}<div>
                        <small>{k}</small>{show(r, k)}
                      </div>{/each}
                  </div>
                  {@render actions(r)}
                </article>{/each}
            </div>{/if}
          {#if !overview.rows.length}<p>
              No rooms in this group.
            </p>{:else if !visible.length}<p>No matching rooms.</p>{/if}
          {#if visible.length > pageSize || pageCursors.length}
            <nav class="toolbar" aria-label="Room pages">
              <button
                disabled={!pageCursors.length}
                onclick={() => (pageCursors = pageCursors.slice(0, -1))}
                >Previous</button
              >
              <small
                >{pageRows.length ? pageStart + 1 : 0}–{pageStart +
                  pageRows.length} of {visible.length}</small
              >
              <button
                disabled={pageStart + pageSize >= visible.length}
                onclick={nextPage}>Next</button
              >
            </nav>
          {/if}
        </section>
      {/if}
    {/if}
    {#if notice}<p role="status">{notice}</p>{/if}
  </main>
</Shell>
{#if modal && dialogRequest}
  {@const request = dialogRequest}
  {#key request}<Dialog title={modal} onClose={() => closeDialog(request)} wide>
      {#if dialogError}<p role="alert" class="error">{dialogError}</p>{/if}
      {#if modal === 'Review links'}<p>
          All current and future rooms in this group, including code and notes.
          Reviewers can change admission and deadlines. Use separate links for
          individual reviewers. The secret is shown once.
        </p>
        <div class="form">
          <label>Label<input disabled={busy} bind:value={label} /></label><label
            >Expires at<input
              type="datetime-local"
              disabled={busy}
              bind:value={expiry}
            /></label
          ><label
            ><input type="checkbox" disabled={busy} bind:checked={canClose} /> Can
            end individual rooms</label
          ><button disabled={busy || stale || !label.trim()} onclick={issue}
            >Create link</button
          >
        </div>
        {#if issued}<input
            readonly
            value={issued}
            aria-label="Issued review link"
          /><button onclick={() => copy(issued)}>Copy link</button
          >{/if}{#each links as l (l.id)}<div class="link-row">
            <strong>{l.label}</strong><small
              >Created {new Date(l.created_at).toLocaleString()}</small
            >
            <small
              >Expires {new Date(l.expires_at).toLocaleString()} · {l.revoked_at
                ? 'Revoked'
                : Date.parse(l.expires_at) <=
                    Date.parse(overview?.as_of ?? new Date().toISOString())
                  ? 'Expired'
                  : 'Active'} · {l.can_close
                ? 'Can end rooms'
                : 'Review and manage'}</small
            >
            <small
              >Last used {l.last_used_at
                ? new Date(l.last_used_at).toLocaleString()
                : 'Never'}</small
            >
            <button
              disabled={busy || stale || !!l.revoked_at}
              onclick={() => revoke(l)}>Revoke</button
            >
          </div>{/each}
      {:else if modal === 'End Room?'}<p>
          End {target?.title || target?.alias} ({target?.alias})? This cannot be
          undone.
        </p>
        <button class="danger" disabled={busy || stale} onclick={endRoom}
          >End Room</button
        >
      {:else if draft}<div class="form">
          {#if conflict}<div role="alert" class="panel">
              <strong
                >Room changed while you were editing. Review the current values
                before applying your changes.</strong
              >
              {#if modal === 'Metadata'}<p>
                  Current title: {conflict.room.title}
                </p>
                <p>Current notes: {conflict.room.notes || '—'}</p>
              {:else}<p>
                  Current window: {localDateInput(conflict.room.begin_at) ||
                    '—'} –
                  {localDateInput(conflict.room.end_at) || '—'}
                </p>
                <p>
                  Current personal limit: {duration(
                    conflict.room.time_limit_ms,
                  )} · Maximum users: {conflict.room.max_users ?? '—'}
                </p>{/if}
            </div>{/if}
          {#if modal === 'Metadata'}<label
              >Title<input disabled={busy} bind:value={title} /></label
            ><label
              >Notes<textarea disabled={busy} bind:value={notes}
              ></textarea></label
            >{:else}<label
              >Begin<input
                type="datetime-local"
                disabled={busy}
                bind:value={begin}
              /></label
            ><label
              >End<input
                type="datetime-local"
                disabled={busy}
                bind:value={end}
              /></label
            ><label
              >Personal limit (minutes)<input
                type="number"
                min="1"
                disabled={busy}
                bind:value={limit}
              /><small
                >Measured from first admission. A blank limit removes the
                personal time limit.</small
              ></label
            ><label
              >Maximum users<input
                type="number"
                min="1"
                disabled={busy}
                bind:value={seats}
                max={Number(draft.room.effective_policy.max_participants) ||
                  undefined}
              /><small>Leave blank to use the room policy limit.</small></label
            >
            <h3>Admissions</h3>
            {#each admissions as a}<div>
                {a.display_name}
                <button
                  disabled={busy || stale || !!a.revoked_at}
                  onclick={() => revokeAdmission(a)}>Revoke</button
                >
              </div>{/each}{/if}<button disabled={busy || stale} onclick={save}
            >{conflict ? 'Apply reviewed changes' : 'Save'}</button
          >
        </div>{:else if busy}<p>Loading room…</p>{/if}
      <button onclick={() => closeDialog(request)}>Cancel</button>
    </Dialog>{/key}{/if}

<style>
  .review {
    max-width: 1600px;
    margin: 0 auto;
    width: 100%;
    align-content: start;
    flex: 1;
    overflow: auto;
    padding: 32px 36px;
    display: grid;
    grid-auto-rows: max-content;
    gap: 14px;
  }
  .top,
  .toolbar,
  .actions,
  .link-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .top {
    justify-content: space-between;
    height: auto;
    padding: 0;
    background: transparent;
    border: 0;
  }
  .toolbar input,
  .toolbar select,
  .form input,
  .form textarea {
    min-height: 33px;
    padding: 7px 10px;
  }
  .toolbar input {
    min-width: min(320px, 100%);
  }
  .toolbar button[aria-pressed='true'] {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--soft);
  }
  .totals > div {
    border-bottom: 1px solid var(--border);
  }

  h1 {
    font-size: 28px;
    margin: 0 0 5px;
  }
  small {
    display: block;
    color: var(--muted);
    font-size: 12px;
  }
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
  }
  .panel.actions,
  .toolbar,
  .panel > header,
  .events,
  .form {
    padding: 12px;
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
  }
  .totals > div {
    padding: 14px;
    border-right: 1px solid var(--border);
  }
  .row-notes {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-width: 24rem;
    color: var(--muted);
    margin: 6px 0 0;
  }
  .room-notes {
    padding: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .icon {
    width: 15px;
    height: 15px;
    vertical-align: middle;
  }
  .context-totals {
    grid-template-columns: repeat(4, 1fr);
  }
  .room-totals {
    grid-template-columns: repeat(6, 1fr);
  }
  .totals > small {
    padding: 10px 14px;
  }
  .totals strong {
    font-size: 24px;
  }
  .table-scroll {
    overflow: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
    font-size: 12px;
  }
  th,
  td {
    padding: 8px;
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
  .room-name:hover {
    text-decoration: underline;
  }
  .actions button {
    font-size: 11px;
    padding: 5px;
  }
  .mini {
    min-width: 190px;
    max-width: 300px;
  }
  .mini :global(.timeline-head) {
    display: none;
  }
  .mini :global(.timeline) {
    padding: 0;
    border: 0;
  }
  .mini :global(.graph) {
    max-height: 58px;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 12px;
    padding: 12px;
  }
  .cards article {
    padding: 12px;
  }
  .metrics {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin: 12px 0;
  }
  .room-layout {
    display: grid;
    grid-template-columns: 1.3fr 1fr;
    gap: 16px;
    min-height: 520px;
  }
  .editor {
    display: flex;
    flex-direction: column;
  }
  .editor :global(.editor-host) {
    flex: 1;
    min-height: 440px;
  }
  .events {
    display: grid;
    gap: 6px;
    align-content: start;
  }
  .form {
    display: grid;
    gap: 10px;
  }
  .form label {
    display: grid;
    gap: 4px;
  }
  .link-row {
    padding: 8px;
    border-bottom: 1px solid var(--border);
  }
  .stale,
  .error,
  .danger {
    color: var(--danger, #b32a32);
  }
  @media (max-width: 680px) {
    .review {
      padding: 16px;
    }
    .totals {
      grid-template-columns: repeat(2, 1fr);
    }
    .room-layout {
      grid-template-columns: 1fr;
    }
    .actions {
      gap: 4px;
    }
    .toolbar input {
      width: 100%;
    }
    .editor :global(.editor-host) {
      min-height: 300px;
    }
  }
</style>
