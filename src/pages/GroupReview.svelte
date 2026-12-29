<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Shell from '../components/Shell.svelte';
  import RoomReview from '../components/RoomReview.svelte';
  import type { ManagedRoom } from '../lib/classroom';
  import GroupOverviewView from '../components/GroupOverview.svelte';
  import ReviewActions from '../components/ReviewActions.svelte';
  import ReviewLinksDialog from '../components/ReviewLinksDialog.svelte';
  import ReviewRoomSettings from '../components/ReviewRoomSettings.svelte';
  import Dialog from '../components/Dialog.svelte';
  import { copyText } from '../lib/clipboard';
  import { ApiError } from '../lib/api';
  import { reviewRoomIdentity } from '../lib/group-review-format';
  import {
    ReviewPolling,
    type ReviewSnapshot,
  } from '../lib/group-review-polling';
  import {
    groupReviewAPI,
    newReviewActionState,
    ReviewOrderExpiredError,
    ReviewHistoryError,
    type ReviewActionState,
    type GroupOverview,
    type GroupReviewRow,
    type RoomDetail,
    type ReviewSort,
  } from '../lib/group-review';
  import { issueManagedReviewerLink } from '../lib/classroom';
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
  const lifetime = new AbortController();
  let actionStates = $state<Record<string, ReviewActionState>>({
    [untrack(() => id)]: newReviewActionState(),
  });
  let ready = false;
  const pageSize = 50;
  let orderToken: string | undefined;
  let pageCursors = $state<string[]>([]);
  let requestedCursors = $state<string[]>();
  let manualPage = false;
  let searchTimer: ReturnType<typeof setTimeout>;
  let queryKey = '';
  let lastSearch = '';
  let overview = $state<GroupOverview>();
  let roomReview = $state<RoomReview>();
  let roomDetail = $state<ManagedRoom>();
  let roomMetrics = $state<GroupReviewRow>();
  let roomAsOf = $state<string>();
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
    stale = $state(true);
  let selected: string | undefined,
    scroll = 0;
  let reviewContainer: HTMLElement;
  let roomHeading = $state<HTMLHeadingElement>();
  let lastRoomID: string | undefined;
  let lastRoomIndex = 0;
  let focusedRoom: string | undefined;
  let restoreRoomFocus = false;
  let dialogRequest = $state.raw<AbortController>();
  let dialogError = $state('');
  let modal = $state(''),
    target = $state<GroupReviewRow>();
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
  const sortFields: Record<string, ReviewSort> = {
    Room: 'title',
    Status: 'status',
    'Last edit': 'last_edit',
    Hidden: 'hidden',
    Disconnected: 'disconnected',
    Runs: 'runs',
    Elapsed: 'elapsed',
    Remaining: 'remaining',
  };
  const current = $derived(roomID ? roomMetrics : undefined);
  const pageRows = $derived(overview?.rows ?? []);
  const pageStart = $derived(overview?.page_start ?? 0);
  function updateOrder(debounce = false) {
    clearTimeout(searchTimer);
    orderToken = undefined;
    pageCursors = [];
    requestedCursors = [];
    manualPage = false;
    poller.invalidate();
    if (debounce) searchTimer = setTimeout(refresh, 250);
    else refresh();
  }
  function nextPage() {
    if (!overview?.next_cursor || requestedCursors) return;
    manualPage = true;
    requestedCursors = [...pageCursors, overview.next_cursor];
    poller.refresh(true);
  }
  function previousPage() {
    if (!pageCursors.length || requestedCursors) return;
    manualPage = true;
    requestedCursors = pageCursors.slice(0, -1);
    poller.refresh(true);
  }
  $effect(() => {
    const nextSearch = search.trim();
    const key = JSON.stringify([
      nextSearch,
      filter,
      sort,
      ascending,
      windowSize,
    ]);
    if (queryKey && key !== queryKey) {
      const debounce = nextSearch !== lastSearch;
      untrack(() => updateOrder(debounce));
    }
    queryKey = key;
    lastSearch = nextSearch;
  });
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
      roomDetail = undefined;
      roomMetrics = undefined;
      roomAsOf = undefined;
      actionStates = {};
      orderToken = undefined;
      requestedCursors = undefined;
      pageCursors = [];
      notice = '';
      closeDialog();
      cancelHistory();
      clearTimeout(searchTimer);
      poller.stop();
      lifetime.abort();
    }
    error = e instanceof Error ? e.message : 'Request failed';
  }
  function clearRoom() {
    cancelHistory();
    closeDialog();
    roomDetail = undefined;
    roomMetrics = undefined;
    roomAsOf = undefined;
    onNavigate(path);
  }
  interface ReviewRead extends ReviewSnapshot {
    overview: GroupOverview;
    cursors: string[];
    room?: RoomDetail;
    removedRoom?: string;
    removedTarget?: string;
  }
  async function readReview(signal: AbortSignal): Promise<ReviewRead> {
    const cursors = [...(requestedCursors ?? pageCursors)];
    const requestedRoom = roomID;
    const requestedTarget = target?.room_id;
    const next = await api.overview(
      {
        window: windowSize,
        sort: sortFields[sort],
        direction: ascending ? 'asc' : 'desc',
        search: search.trim(),
        filter,
        limit: pageSize,
        order: orderToken,
        cursor: cursors.at(-1),
      },
      signal,
    );
    signal.throwIfAborted();
    const result: ReviewRead = {
      overview: next,
      cursors,
      as_of: next.as_of,
      server_now: next.server_now,
      refresh_ms: next.refresh_ms,
    };
    if (requestedRoom) {
      try {
        result.room = await api.detail(requestedRoom, signal, windowSize);
        const detail = result.room;
        if (detail.as_of && detail.server_now) {
          const detailAge =
            Date.parse(detail.server_now) - Date.parse(detail.as_of);
          const groupAge = Date.parse(next.server_now) - Date.parse(next.as_of);
          if (detailAge > groupAge) {
            result.as_of = detail.as_of;
            result.server_now = detail.server_now;
          }
        }
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
        result.removedRoom = requestedRoom;
      }
    }
    if (
      requestedTarget &&
      requestedTarget !== requestedRoom &&
      !next.rows.some((r) => r.room_id === requestedTarget)
    ) {
      try {
        await api.detail(requestedTarget, signal);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
        result.removedTarget = requestedTarget;
      }
    }
    return result;
  }
  async function applyReview(read: ReviewRead, signal: AbortSignal) {
    const moveToPageStart = manualPage && requestedCursors !== undefined;
    manualPage = false;
    overview = read.overview;
    orderToken = read.overview.order ?? undefined;
    pageCursors = read.cursors;
    requestedCursors = undefined;
    if (read.removedTarget && target?.room_id === read.removedTarget)
      closeDialog();
    if (read.removedRoom && roomID === read.removedRoom) {
      clearRoom();
      return;
    }
    if (!roomID && restoreRoomFocus) {
      restoreRoomFocus = false;
      await tick();
      if (!signal.aborted && !roomID) restoreListPosition();
    } else if (!roomID && moveToPageStart) {
      await tick();
      if (!signal.aborted && !roomID) focusPageStart();
    }
    if (read.room && roomID === read.room.room.id) {
      roomMetrics = read.room.metrics;
      roomAsOf = read.room.as_of;
      await tick();
      if (!signal.aborted) {
        try {
          await roomReview?.loadDetail(signal, read.room);
        } catch (e) {
          throw new ReviewHistoryError(e);
        }
      }
    }
    if (!signal.aborted) error = '';
  }
  function pollFailed(e: unknown) {
    // Expired orders get one fresh request. The cursor is no longer sent, so a
    // subsequent failure follows ordinary retry/backoff instead of looping.
    if (e instanceof ReviewOrderExpiredError) {
      notice = 'Review order expired. Reloading the first page.';
      updateOrder();
      return;
    }
    requestedCursors = undefined;
    fail(e, !(e instanceof ReviewHistoryError));
  }
  const poller = new ReviewPolling<ReviewRead>({
    read: readReview,
    apply: applyReview,
    stale: (value) => (stale = value),
    error: pollFailed,
    jitter: () => Math.random() * 200,
  });
  function canMutate() {
    return !denied && !document.hidden && poller.canMutate();
  }
  function refresh() {
    clearTimeout(searchTimer);
    if (ready && !denied) poller.refresh();
  }
  onMount(() => {
    const visibility = () => poller.setVisible(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    const key = initialKey;
    initialKey = undefined;
    void (async () => {
      try {
        if (key && !admin) await api.exchange(key, lifetime.signal);
        if (lifetime.signal.aborted) return;
        ready = true;
        poller.start(!document.hidden);
      } catch (e) {
        fail(e, true);
      }
    })();
    return () => {
      lifetime.abort();
      poller.stop();
      clearTimeout(searchTimer);
      cancelHistory();
      closeDialog();
      document.removeEventListener('visibilitychange', visibility);
    };
  });
  $effect(() => {
    if (roomID !== selected) {
      selected = roomID;
      if (manualPage) requestedCursors = undefined;
      manualPage = false;
      roomDetail = undefined;
      roomMetrics = undefined;
      roomAsOf = undefined;
      if (roomID && !actionStates[roomID])
        actionStates[roomID] = newReviewActionState();
      cancelHistory();
      closeDialog();
      if (roomID) {
        lastRoomID = roomID;
        restoreRoomFocus = false;
      } else {
        focusedRoom = undefined;
        restoreRoomFocus = true;
      }
      if (ready) untrack(() => poller.refresh(true));
    }
  });
  $effect(() => {
    const r = roomID;
    if (!r || !current || focusedRoom === r) return;
    focusedRoom = r;
    void tick().then(() => {
      if (roomID !== r) return;
      reviewContainer?.scrollTo(0, 0);
      roomHeading?.focus({ preventScroll: true });
    });
  });
  function focusPageStart() {
    if (!reviewContainer) return;
    const toolbar = reviewContainer.querySelector<HTMLElement>(
      '[data-review-toolbar]',
    );
    const first =
      reviewContainer.querySelector<HTMLElement>('[data-review-room]');
    const target =
      first ??
      reviewContainer.querySelector<HTMLElement>('[data-review-page-range]') ??
      toolbar;
    if (!target) return;
    const header = first?.closest('table')?.querySelector('thead th');
    const stickyHeader =
      header && getComputedStyle(header).position === 'sticky';
    const offset =
      reviewContainer.clientTop +
      parseFloat(getComputedStyle(reviewContainer).paddingTop) +
      (toolbar?.getBoundingClientRect().height ?? 0) +
      (stickyHeader ? header.getBoundingClientRect().height : 0);
    if (target === toolbar) {
      toolbar.scrollIntoView({ block: 'start' });
    } else {
      const table = first?.closest<HTMLElement>('.table-scroll');
      if (table) table.scrollLeft = 0;
      reviewContainer.scrollTo({
        top:
          reviewContainer.scrollTop +
          target.getBoundingClientRect().top -
          reviewContainer.getBoundingClientRect().top -
          offset -
          8,
      });
      // Sticky elements can move relative to the scroll container as we scroll.
      // Measure their final bounds so they cannot cover the focused room.
      const safeTop = Math.max(
        reviewContainer.getBoundingClientRect().top,
        toolbar?.getBoundingClientRect().bottom ?? 0,
        stickyHeader ? header.getBoundingClientRect().bottom : 0,
      );
      const overlap = safeTop - target.getBoundingClientRect().top;
      if (overlap > 0) reviewContainer.scrollTop -= overlap + 8;
    }
    target.focus({ preventScroll: true });
  }
  function restoreListPosition() {
    if (!reviewContainer) return;
    reviewContainer.scrollTo(0, scroll);
    const buttons = Array.from(
      reviewContainer.querySelectorAll<HTMLButtonElement>('[data-review-room]'),
    );
    const button =
      buttons.find((item) => item.dataset.reviewRoom === lastRoomID) ??
      buttons[Math.min(lastRoomIndex, buttons.length - 1)] ??
      reviewContainer.querySelector<HTMLElement>(
        '[aria-label="Search title or alias"]',
      );
    button?.focus({ preventScroll: true });
  }
  function open(r: GroupReviewRow) {
    scroll = reviewContainer?.scrollTop ?? 0;
    lastRoomID = r.room_id;
    lastRoomIndex = pageRows.findIndex((row) => row.room_id === r.room_id);
    onNavigate(`${path}/rooms/${r.room_id}`);
  }
  function cancelHistory() {
    roomReview?.cancelHistory();
  }

  function closeDialog(request = dialogRequest) {
    if (request !== dialogRequest) return;
    request?.abort();
    dialogRequest = undefined;
    modal = '';
    target = undefined;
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
          dialogError = e instanceof Error ? e.message : 'Request failed';
          fail(e);
        }
      }
    } finally {
      if (currentDialog(request)) busy = false;
    }
  }
  function manage(r: GroupReviewRow, kind: string) {
    openDialog(kind, r);
  }
  function endRoom() {
    const request = dialogRequest;
    const room = target;
    if (!request || !room || !canMutate()) return;
    return performDialog(request, async (signal) => {
      await api.close(room.room_id, signal);
      if (currentDialog(request)) closeDialog(request);
      refresh();
    });
  }
  async function copy(value: string) {
    try {
      await copyText(value);
      if (!lifetime.signal.aborted) notice = 'Copied';
    } catch (e) {
      fail(e);
    }
  }
  async function copyReview(r: GroupReviewRow) {
    if (denied || (admin && !canMutate())) return;
    try {
      if (admin) {
        const link = await issueManagedReviewerLink(r.room_id, lifetime.signal);
        if (!lifetime.signal.aborted)
          await copy(new URL(link.reviewer_url, location.origin).href);
      } else
        await copy(new URL(`${path}/rooms/${r.room_id}`, location.origin).href);
    } catch (e) {
      fail(e);
    }
  }
  async function copyRoomLinks() {
    if (!admin || denied) return;
    try {
      const result = await api.roomLinks(lifetime.signal);
      if (!lifetime.signal.aborted)
        await copy(
          result.rooms
            .map((r) => new URL(`/r/${r.alias}`, location.origin).href)
            .join('\n'),
        );
    } catch (e) {
      fail(e, true);
    }
  }
  function showLinks() {
    if (admin) openDialog('Review links');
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
  <main class="review" bind:this={reviewContainer}>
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
          <h1 bind:this={roomHeading} tabindex="-1">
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
            groupTitle={overview.group.title}
            groupOpenCount={overview.actions.open_rooms}
            groupActions={roomID ? undefined : overview.actions}
            {roomDetail}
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
            {canMutate}
          />
        {/if}
      {/key}
      {#if roomID}
        {#key roomID}
          <RoomReview
            bind:this={roomReview}
            {roomID}
            row={current}
            asOf={roomAsOf ?? overview.as_of}
            {api}
            {denied}
            {columns}
            {actions}
            onDetail={(value) => (roomDetail = value)}
            onError={fail}
            onRefresh={refresh}
          />
        {/key}
      {:else}
        <GroupOverviewView
          {overview}
          {pageRows}
          matched={overview.matched}
          {pageStart}
          hasPrevious={!requestedCursors && pageCursors.length > 0}
          hasNext={!requestedCursors && !!overview.next_cursor}
          hasPages={!!overview.next_cursor || pageCursors.length > 0}
          {columns}
          {admin}
          bind:search
          bind:filter
          bind:windowSize
          bind:view
          {sort}
          bind:ascending
          {reorder}
          updateOrder={() => updateOrder()}
          {nextPage}
          {previousPage}
          {open}
          {actions}
          {showLinks}
          copyGroupID={() => copy(id)}
          {copyRoomLinks}
        />
      {/if}
    {/if}
    {#if notice}<p role="status">{notice}</p>{/if}
  </main>
</Shell>
{#if modal && dialogRequest}
  {@const request = dialogRequest}
  {#key request}
    {#if modal === 'Review links' && admin && overview}
      <ReviewLinksDialog
        {api}
        {stale}
        {canMutate}
        asOf={overview.server_now}
        onClose={() => closeDialog(request)}
        onError={fail}
        onNotice={(message) => (notice = message)}
      />
    {:else if modal === 'End Room?' && target}
      <Dialog title={modal} onClose={() => closeDialog(request)} wide>
        {#if dialogError}<p role="alert" class="error">{dialogError}</p>{/if}
        <p class="close-confirmation">
          End {reviewRoomIdentity(target)}? This cannot be undone.
        </p>
        <button class="danger" disabled={busy || stale} onclick={endRoom}
          >End Room</button
        >
        <button onclick={() => closeDialog(request)}>Cancel</button>
      </Dialog>
    {:else if target}
      <ReviewRoomSettings
        {api}
        {target}
        metadata={modal === 'Metadata'}
        {stale}
        {canMutate}
        onClose={() => closeDialog(request)}
        onChanged={refresh}
        onError={fail}
      />
    {/if}
  {/key}
{/if}

<style>
  .review {
    max-width: 1600px;
    margin: 0 auto;
    width: 100%;
    align-content: start;
    flex: 1;
    overflow: auto;
    padding: 16px 24px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-auto-rows: max-content;
    gap: 8px;
  }
  .top,
  .actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .top {
    justify-content: space-between;
    height: auto;
    padding: 0;
    background: transparent;
    border: 0;
  }
  .top > div {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  h1 {
    overflow-wrap: anywhere;
    font-size: 23px;
    margin: 0 0 3px;
  }
  small {
    display: block;
    color: var(--muted);
    font-size: 12px;
  }
  .icon {
    width: 15px;
    height: 15px;
    vertical-align: middle;
  }
  .actions button {
    font-size: 11px;
    padding: 4px;
  }
  .close-confirmation {
    overflow-wrap: anywhere;
  }
  .stale,
  .error,
  .danger {
    color: var(--danger, #b32a32);
  }
  @media (max-width: 680px) {
    .review {
      padding: 10px;
    }
    .actions {
      gap: 4px;
    }
    .actions button {
      min-height: 44px;
    }
  }
</style>
