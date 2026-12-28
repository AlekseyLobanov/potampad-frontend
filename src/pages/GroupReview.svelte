<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Shell from '../components/Shell.svelte';
  import GroupActions from '../components/GroupActions.svelte';
  import { newGroupActionState } from '../lib/groups';
  import Dialog from '../components/Dialog.svelte';
  import Timeline from '../components/Timeline.svelte';
  import HistoryEditor from '../components/HistoryEditor.svelte';
  import { loadEditorSettings } from '../lib/editor/live';
  import { copyText } from '../lib/clipboard';
  import { ApiError } from '../lib/api';
  import {
    groupReviewAPI,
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
  let groupActionState = $state(newGroupActionState());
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
    pinned = $state(false);
  let timer: ReturnType<typeof setTimeout>,
    polling = false,
    requestController: AbortController | undefined,
    selected: string | undefined,
    scroll = 0;
  let modal = $state(''),
    target = $state<GroupReviewRow>(),
    draft = $state<RoomDetail>(),
    conflict = $state<RoomDetail>(),
    title = $state(''),
    notes = $state(''),
    begin = $state(''),
    end = $state(''),
    limit = $state(''),
    seats = $state('');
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
    return `${count ? count + ' · ' : ''}${duration(Number(v))}`;
  }
  function reorder(k: string) {
    ascending =
      sort === k
        ? !ascending
        : k === 'Room' || k === 'Status' || k === 'Remaining';
    sort = k;
  }
  function fail(e: unknown) {
    if (lifetime.signal.aborted) return;
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      denied = true;
      overview = undefined;
      detail = undefined;
      chart = undefined;
      context = undefined;
      runs = [];
      code = undefined;
      modal = '';
      target = undefined;
      draft = undefined;
      conflict = undefined;
      admissions = [];
      links = [];
      issued = '';
      requestController?.abort();
      lifetime.abort();
    }
    error = e instanceof Error ? e.message : 'Request failed';
  }
  async function loadDetail(signal: AbortSignal) {
    const r = roomID;
    if (!r) return;
    const d = await api.detail(r, signal);
    if (signal.aborted || roomID !== r) return;
    const changed =
      detail?.document.event_seq !== d.document.event_seq ||
      detail?.through_review_seq !== d.through_review_seq;
    detail = d;
    if (!pinned) code = d.document;
    if (changed || !chart) {
      const [a, b, runData] = await Promise.all([
        api.analytics(r, d.document.event_seq, signal),
        api.review(r, d.document.event_seq, d.through_review_seq, signal),
        api.runs(r, d.document.event_seq, d.through_review_seq, signal),
      ]);
      if (!signal.aborted && roomID === r && !pinned) {
        chart = a;
        context = b;
        runs = runData;
      }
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
    requestController = new AbortController();
    const signal = requestController.signal;
    let delay = 5000;
    try {
      const next = await api.overview(windowSize, signal);
      if (signal.aborted) return;
      if (!overview || Date.parse(next.as_of) >= Date.parse(overview.as_of))
        overview = next;
      else {
        const allowed = new Set(next.rows.map((r) => r.room_id));
        overview = {
          ...overview,
          rights: next.rights,
          rows: overview.rows.filter((r) => allowed.has(r.room_id)),
        };
        delay = 0;
      }
      if (!order.length) updateOrder();
      else {
        const known = new Set(order);
        order = [
          ...order,
          ...ranked.filter((r) => !known.has(r.room_id)).map((r) => r.room_id),
        ];
      }
      if (roomID && !next.rows.some((r) => r.room_id === roomID)) {
        detail = undefined;
        chart = undefined;
        context = undefined;
        code = undefined;
        onNavigate(path);
      }
      if (roomID && next.rows.some((r) => r.room_id === roomID))
        await loadDetail(signal);
      stale = Date.now() - Date.parse(next.as_of) > 15000;
      error = '';
      if (delay !== 0) delay = next.refresh_ms;
    } catch (e) {
      if (!signal.aborted) {
        fail(e);
        stale = true;
        delay = e instanceof ApiError ? (e.retryAfterMs ?? 10000) : 10000;
      }
    } finally {
      polling = false;
      if (!denied && !lifetime.signal.aborted && !document.hidden)
        timer = setTimeout(poll, delay + Math.random() * 200);
    }
  }
  function refresh() {
    clearTimeout(timer);
    if (!polling) void poll();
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
      clearTimeout(timer);
      clearInterval(ageTimer);
      document.removeEventListener('visibilitychange', visibility);
    };
  });
  $effect(() => {
    if (roomID !== selected) {
      selected = roomID;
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
  async function choose(revision: number, at: number | undefined = undefined) {
    if (!roomID || !chart) return;
    try {
      const r = roomID;
      const value = await api.revision(
        r,
        chart.through_event_seq,
        revision,
        at,
        lifetime.signal,
      );
      if (roomID === r && !denied) {
        code = value;
        pinned = true;
      }
    } catch (e) {
      fail(e);
    }
  }
  async function eventAt(at: string) {
    if (!roomID || !chart) return;
    try {
      const id = roomID;
      const document = await api.atTime(
        id,
        chart.through_event_seq,
        at,
        lifetime.signal,
      );
      if (roomID === id && !denied) {
        code = document;
        pinned = true;
      }
    } catch (e) {
      fail(e);
    }
  }

  async function manage(r: GroupReviewRow, kind: string) {
    target = r;
    modal = kind;
    conflict = undefined;
    busy = true;
    try {
      draft = await api.detail(r.room_id, lifetime.signal);
      title = draft.room.title;
      notes = draft.room.notes;
      begin = localDateInput(draft.room.begin_at);
      end = localDateInput(draft.room.end_at);
      limit =
        draft.room.time_limit_ms === null
          ? ''
          : String(draft.room.time_limit_ms / 60000);
      seats = draft.room.max_users === null ? '' : String(draft.room.max_users);
      if (kind === 'Manage room')
        admissions = await api.admissions(r.room_id, lifetime.signal);
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
    }
  }
  async function save() {
    if (!target || !draft || stale || denied) return;
    busy = true;
    try {
      const d = draft.room;
      const patch: Record<string, unknown> = { expected_version: d.version };
      if (modal === 'Metadata') {
        if (title !== d.title) patch.title = title;
        if (notes !== d.notes) patch.notes = notes;
      } else {
        if (begin !== localDateInput(d.begin_at))
          patch.begin_at = begin ? new Date(begin).toISOString() : null;
        if (end !== localDateInput(d.end_at))
          patch.end_at = end ? new Date(end).toISOString() : null;
        const ms = limit ? Number(limit) * 60000 : null;
        if (ms !== d.time_limit_ms) patch.time_limit_ms = ms;
        const max = seats ? Number(seats) : null;
        if (max !== d.max_users) patch.max_users = max;
      }
      if (Object.keys(patch).length > 1)
        await api.patch(target.room_id, patch, lifetime.signal);
      modal = '';
      refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && target && draft) {
        try {
          const old = draft.room;
          const fresh = await api.detail(target.room_id, lifetime.signal);
          if (lifetime.signal.aborted) return;
          // Refresh untouched fields while preserving only the user's edits.
          if (title === old.title) title = fresh.room.title;
          if (notes === old.notes) notes = fresh.room.notes;
          if (begin === localDateInput(old.begin_at))
            begin = localDateInput(fresh.room.begin_at);
          if (end === localDateInput(old.end_at))
            end = localDateInput(fresh.room.end_at);
          if ((limit ? Number(limit) * 60000 : null) === old.time_limit_ms)
            limit =
              fresh.room.time_limit_ms === null
                ? ''
                : String(fresh.room.time_limit_ms / 60000);
          if ((seats ? Number(seats) : null) === old.max_users)
            seats =
              fresh.room.max_users === null ? '' : String(fresh.room.max_users);
          draft = fresh;
          conflict = fresh;
        } catch (refreshError) {
          fail(refreshError);
        }
      } else fail(e);
    } finally {
      busy = false;
    }
  }
  async function endRoom() {
    if (!target || stale || denied) return;
    busy = true;
    try {
      await api.close(target.room_id, lifetime.signal);
      modal = '';
      refresh();
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
    }
  }
  async function revokeAdmission(a: Admission) {
    if (
      !target ||
      stale ||
      denied ||
      !confirm(`Revoke admission for ${a.display_name}?`)
    )
      return;
    try {
      await api.revokeAdmission(
        target.room_id,
        a.participant_id,
        lifetime.signal,
      );
      admissions = await api.admissions(target.room_id, lifetime.signal);
      refresh();
    } catch (e) {
      fail(e);
    }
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
  async function showLinks() {
    modal = 'Review links';
    issued = '';
    try {
      links = await api.links(lifetime.signal);
    } catch (e) {
      fail(e);
    }
  }
  async function issue() {
    if (stale || denied) return;
    try {
      const l = await api.issue(
        label,
        canClose,
        expiry ? new Date(expiry).toISOString() : null,
        lifetime.signal,
      );
      issued = new URL(l.url, location.origin).href;
      links = await api.links(lifetime.signal);
      label = '';
    } catch (e) {
      fail(e);
    }
  }
  async function revoke(l: ReviewLink) {
    if (stale || denied || !confirm(`Revoke ${l.label}?`)) return;
    try {
      await api.revoke(l.id, lifetime.signal);
      links = await api.links(lifetime.signal);
    } catch (e) {
      fail(e);
    }
  }
</script>

{#snippet actions(r: GroupReviewRow)}
  <div class="actions">
    <button
      disabled={stale || r.status === 'closed'}
      onclick={() => manage(r, 'Manage room')}>⚙ Manage</button
    ><button
      disabled={stale || r.status === 'closed'}
      onclick={() => manage(r, 'Metadata')}>Metadata</button
    ><button
      onclick={() => copy(new URL(`/r/${r.alias}`, location.origin).href)}
      >Copy link</button
    ><button disabled={admin && stale} onclick={() => copyReview(r)}
      >{admin ? 'Copy reviewer link' : 'Copy review URL'}</button
    >{#if overview?.rights.can_close}<button
        class="danger"
        disabled={stale || r.status === 'closed'}
        onclick={() => {
          target = r;
          modal = 'End Room?';
        }}>End Room</button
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
      {#if roomID}
        {#if current}{@render actions(current)}
          <section class="totals room-totals panel">
            {#each columns.slice(2) as k}<div>
                <small>{k}</small><strong>{show(current, k)}</strong>
              </div>{/each}
          </section>{/if}
        {#if detail?.room.notes}<p class="panel room-notes">
            {detail.room.notes}
          </p>{/if}
        {#if detail && code}<div class="room-layout">
            <section class="panel editor">
              <header>Revision {code.revision} · Read only</header>
              {#key `${roomID}:${code.revision}:${code.event_seq}`}<HistoryEditor
                  document={code}
                  preferences={prefs}
                />{/key}
            </section>
            <section class="panel">
              <header class="top">
                History <button
                  onclick={() => {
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
                revision={code.revision}
                showSeek={true}
              />
              <div class="events">
                <h3>Context</h3>
                {#each context?.intervals ?? [] as i}<button
                    onclick={() => eventAt(i.started_at ?? i.observed_at)}
                    >{contextLabel(i.kind)} · {contextTimeRange(i, contextTime)}
                    · {i.display_name}</button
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
                )}>Copy URLs</button
            >
          </section>
          <GroupActions
            {id}
            bind:actionState={groupActionState}
            actionSignal={lifetime.signal}
            onExpired={() =>
              fail(
                new ApiError(
                  401,
                  'session_required',
                  'Administrator session expired',
                ),
              )}
            onChanged={refresh}
            commandsDisabled={stale}
          />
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
                )}</small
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
              onchange={refresh}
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
                        ><small>{r.alias}</small></td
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
                  ><small>{r.alias} · {show(r, 'Status')}</small>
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
{#if modal}<Dialog
    title={modal}
    onClose={() => {
      modal = '';
      issued = '';
      conflict = undefined;
    }}
    wide
  >
    {#if modal === 'Review links'}<p>
        All current and future rooms in this group, including code and notes.
        Reviewers can change admission and deadlines. Use separate links for
        individual reviewers. The secret is shown once.
      </p>
      <div class="form">
        <label>Label<input bind:value={label} /></label><label
          >Expires at<input type="datetime-local" bind:value={expiry} /></label
        ><label
          ><input type="checkbox" bind:checked={canClose} /> Can end individual rooms</label
        ><button disabled={stale || !label.trim()} onclick={issue}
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
          <button disabled={stale || !!l.revoked_at} onclick={() => revoke(l)}
            >Revoke</button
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
                Current window: {localDateInput(conflict.room.begin_at) || '—'} –
                {localDateInput(conflict.room.end_at) || '—'}
              </p>
              <p>
                Current personal limit: {duration(conflict.room.time_limit_ms)} ·
                Maximum users: {conflict.room.max_users ?? '—'}
              </p>{/if}
          </div>{/if}
        {#if modal === 'Metadata'}<label
            >Title<input bind:value={title} /></label
          ><label>Notes<textarea bind:value={notes}></textarea></label
          >{:else}<label
            >Begin<input type="datetime-local" bind:value={begin} /></label
          ><label>End<input type="datetime-local" bind:value={end} /></label
          ><label
            >Personal limit (minutes)<input
              type="number"
              min="1"
              bind:value={limit}
            /></label
          ><label
            >Maximum users<input
              type="number"
              min="1"
              bind:value={seats}
            /></label
          >
          <h3>Admissions</h3>
          {#each admissions as a}<div>
              {a.display_name}
              <button
                disabled={stale || !!a.revoked_at}
                onclick={() => revokeAdmission(a)}>Revoke</button
              >
            </div>{/each}{/if}<button disabled={busy || stale} onclick={save}
          >{conflict ? 'Apply reviewed changes' : 'Save'}</button
        >
      </div>{:else}<p>Loading room…</p>{/if}
    <button onclick={() => (modal = '')}>Cancel</button>
  </Dialog>{/if}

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
  .room-totals {
    grid-template-columns: repeat(6, 1fr);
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
