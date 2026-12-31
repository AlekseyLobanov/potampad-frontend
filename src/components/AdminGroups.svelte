<script lang="ts">
  import { copyText } from '../lib/clipboard';
  import { randomBrowserUUID } from '../lib/browser-profile';
  import { onMount } from 'svelte';
  import GroupActions from './GroupActions.svelte';
  import { newGroupActionState, type GroupActionState } from '../lib/groups';
  import ManagedFiles from './ManagedFiles.svelte';
  import ManagedDownload from './ManagedDownload.svelte';
  import ManagedRoomTools from './ManagedRoomTools.svelte';
  import {
    deleteGroup,
    managementError,
    resource,
  } from '../lib/group-management';
  import Dialog from './Dialog.svelte';
  import InviteDialog from './InviteDialog.svelte';
  import RoomPolicyDialog from './RoomPolicyDialog.svelte';
  import { ApiError, getCapabilities } from '../lib/api';
  import { getSettings } from '../lib/admin';
  import {
    createGroup,
    groupSummary,
    type GroupSummary,
    patchGroup,
    getGroup,
    patchManagedRoom,
    issueManagedReviewerLink,
    type ClassroomGroup,
    type ManagedRoom,
    type ManagedRoomSort,
    type ManagedRoomSortField,
    type GroupInput,
  } from '../lib/classroom';
  import {
    CreationAttempt,
    ManagementPages,
    managedGroups,
    managedRooms,
    metadataInput,
    utcInput,
    localDateInput,
    relativeTime,
    profileChoices,
    closeManagedRoom,
    ReviewerAddress,
    type CreationPolicy,
  } from '../lib/groups';
  let {
    onExpired,
    signingOut = false,
    actions = $bindable(),
    actionSignal,
  }: {
    onExpired: () => void;
    signingOut?: boolean;
    actions: Record<string, GroupActionState>;
    actionSignal: AbortSignal;
  } = $props();
  const lifetime = new AbortController();
  const groupPages = new ManagementPages<ClassroomGroup>((_, cursor, signal) =>
    managedGroups(cursor, signal),
  );
  let sort = $state.raw<ManagedRoomSort>();
  let roomPages = new ManagementPages<ManagedRoom>((query, cursor, signal) =>
    managedRooms(query, cursor, signal),
  );
  let pendingSortPages: ManagementPages<ManagedRoom> | undefined;
  const groupAttempt = new CreationAttempt<GroupInput, ClassroomGroup>(
    createGroup,
    lifetime.signal,
  );
  const address = new ReviewerAddress();
  let groups = $state.raw(groupPages.page),
    rooms = $state.raw(roomPages.page);
  let tools = $state<string>();
  let deletionConfirm = $state(''),
    deletionAccepted = $state(false),
    expiryDraft = $state('');
  let deletionKey = '';
  let expanded = $state<ClassroomGroup>();
  let summary = $state.raw<GroupSummary>();
  const stamp = new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  let groupSearch = $state(''),
    roomSearch = $state(''),
    error = $state(''),
    busy = $state(false),
    loadingGroups = $state(false),
    groupsLoaded = $state(false),
    loadingRooms = $state(false);
  let policy = $state.raw<CreationPolicy>(),
    profiles = $state<string[]>([]);
  let createRoom = $state(false),
    createGroupOpen = $state(false),
    groupTitle = $state(''),
    groupNotes = $state(''),
    groupExpiry = $state('');
  let metadata = $state<{
      kind: 'group' | 'room';
      id: string;
      version: number;
    }>(),
    title = $state(''),
    notes = $state(''),
    conflict = $state(false);
  let closing = $state<ManagedRoom>(),
    created = $state<ManagedRoom>(),
    copied = $state(''),
    pendingCopyRoom = $state<string>();
  let copiedTimer: number | undefined;
  function clearCopied() {
    window.clearTimeout(copiedTimer);
    copied = '';
  }
  function showCopied(message: string) {
    if (lifetime.signal.aborted) return;
    clearCopied();
    copied = message;
    copiedTimer = window.setTimeout(clearCopied, 3000);
  }
  let now = $state(Date.now());
  const visibleGroups = $derived(
    groups.items.filter((g) =>
      `${g.title} ${g.id}`
        .toLocaleLowerCase()
        .includes(groupSearch.toLocaleLowerCase()),
    ),
  );
  $effect(() => {
    if (signingOut) {
      address.clear();
      pendingCopyRoom = undefined;
      created = undefined;
    }
  });
  onMount(() => {
    void initialize();
    const timer = window.setInterval(() => (now = Date.now()), 60000);
    return () => {
      lifetime.abort();
      groupPages.dispose();
      roomPages.dispose();
      pendingSortPages?.dispose();
      address.dispose();
      window.clearInterval(timer);
      window.clearTimeout(copiedTimer);
    };
  });
  function failed(failure: unknown) {
    if (lifetime.signal.aborted) return;
    if (failure instanceof ApiError && failure.status === 401) onExpired();
    error =
      failure instanceof ApiError && failure.code === 'version_conflict'
        ? 'The metadata changed. Your draft is preserved. Cancel and reopen to load the latest version.'
        : 'The request could not be completed. Try again.';
  }
  async function initialize() {
    try {
      const [settings, capabilities] = await Promise.all([
        getSettings(lifetime.signal),
        getCapabilities(lifetime.signal),
      ]);
      if (lifetime.signal.aborted) return;
      const v = settings.values;
      const defaultLanguage = v['room_defaults.default_language'];
      const languages = v['room_defaults.allowed_languages'],
        maxParticipants = v['room_defaults.max_participants'],
        maxDocumentBytes = v['room_defaults.max_document_bytes'];
      if (
        Array.isArray(languages) &&
        languages.every((x) => typeof x === 'string') &&
        typeof maxParticipants === 'number' &&
        typeof maxDocumentBytes === 'number' &&
        typeof defaultLanguage === 'string' &&
        languages.includes(defaultLanguage)
      )
        policy = {
          languages,
          defaultLanguage,
          maxParticipants,
          maxDocumentBytes,
        };
      profiles = profileChoices(
        capabilities as typeof capabilities & { runtime_profiles?: unknown },
      );
    } catch (failure) {
      failed(failure);
    }
    await Promise.all([loadGroups(), loadRooms()]);
  }
  async function loadGroups(more = false) {
    if (loadingGroups) return;
    loadingGroups = true;
    groupsLoaded = false;
    try {
      await groupPages.load('', more);
      if (!lifetime.signal.aborted) {
        groups = groupPages.page;
        groupsLoaded = true;
      }
    } catch (failure) {
      failed(failure);
    } finally {
      loadingGroups = false;
    }
  }
  async function loadRooms(more = false) {
    if (loadingRooms) {
      roomsRefreshRequested = true;
      return;
    }
    const current = roomPages;
    loadingRooms = true;
    try {
      await current.load(roomSearch, more);
      if (!lifetime.signal.aborted && current === roomPages)
        rooms = current.page;
    } catch (failure) {
      if (current === roomPages) failed(failure);
    } finally {
      if (current === roomPages) {
        loadingRooms = false;
        flushRoomsRefresh();
      }
    }
  }
  let roomsRefreshRequested = false;
  function flushRoomsRefresh() {
    if (!roomsRefreshRequested) return;
    roomsRefreshRequested = false;
    void loadRooms();
  }
  let summaryGeneration = 0;
  async function refreshSummary() {
    const generation = ++summaryGeneration;
    const id = expanded?.id;
    summary = undefined;
    if (!id) return;
    try {
      const value = await groupSummary(id, lifetime.signal);
      if (!lifetime.signal.aborted && generation === summaryGeneration)
        summary = value;
    } catch (failure) {
      if (generation === summaryGeneration) failed(failure);
    }
  }
  function reconcileGroup(value: ClassroomGroup) {
    const current = groupPages.reconcile(value);
    groups = groupPages.page;
    if (current && expanded?.id === current.id) expanded = current;
  }
  function expand(group: ClassroomGroup | undefined = undefined) {
    roomPages.dispose();
    expanded = group;
    if (group && !actions[group.id]) actions[group.id] = newGroupActionState();
    deletionConfirm = '';
    deletionAccepted = false;
    deletionKey = '';
    expiryDraft = localDateInput(group?.expires_at ?? null);
    address.clear();
    pendingCopyRoom = undefined;
    clearCopied();
    void refreshSummary();
    roomSearch = '';
    resetRoomPages();
  }
  function resetRoomPages() {
    roomsRefreshRequested = false;
    pendingSortPages?.dispose();
    pendingSortPages = undefined;
    roomPages.dispose();
    const group = expanded?.id;
    const mode = sort;
    roomPages = new ManagementPages<ManagedRoom>((query, cursor, signal) =>
      managedRooms(query, cursor, signal, group, mode),
    );
    rooms = roomPages.page;
    loadingRooms = false;
    void loadRooms();
  }
  async function changeSort(field: ManagedRoomSortField) {
    if (busy || loadingRooms) return;
    error = '';
    const mode: ManagedRoomSort = {
      sort: field,
      direction:
        sort?.sort === field && sort.direction === 'asc' ? 'desc' : 'asc',
    };
    const group = expanded?.id;
    const current = roomPages;
    const next = new ManagementPages<ManagedRoom>((query, cursor, signal) =>
      managedRooms(query, cursor, signal, group, mode),
    );
    pendingSortPages = next;
    loadingRooms = true;
    try {
      await next.load(roomSearch);
      if (lifetime.signal.aborted || pendingSortPages !== next) return;
      current.dispose();
      roomPages = next;
      rooms = next.page;
      sort = mode;
    } catch (failure) {
      if (pendingSortPages === next) failed(failure);
    } finally {
      if (pendingSortPages === next) {
        pendingSortPages = undefined;
        loadingRooms = false;
        flushRoomsRefresh();
      }
      if (roomPages !== next) next.dispose();
    }
  }

  async function submitGroup(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    error = '';
    try {
      const input = metadataInput(groupTitle, groupNotes);
      if (!input.title.trim()) throw new Error('Provide a group title.');
      const expires_at = utcInput(groupExpiry);
      if (expires_at && Date.parse(expires_at) <= Date.now())
        throw new Error('Deletion date must be in the future.');
      busy = true;
      await groupAttempt.submit({ ...input, expires_at });
      if (lifetime.signal.aborted) return;
      createGroupOpen = false;
      groupAttempt.reset();
      await loadGroups();
    } catch (failure) {
      if (failure instanceof ApiError) failed(failure);
      else
        error =
          failure instanceof Error
            ? failure.message
            : 'The group could not be created.';
    } finally {
      busy = false;
    }
  }
  function edit(value: ClassroomGroup | ManagedRoom, kind: 'group' | 'room') {
    metadata = { kind, id: value.id, version: value.version };
    title = value.title;
    notes = value.notes;
    conflict = false;
    error = '';
  }
  async function saveMetadata(event: SubmitEvent) {
    event.preventDefault();
    if (!metadata || busy || conflict) return;
    error = '';
    try {
      const input = metadataInput(title, notes);
      if (metadata.kind === 'group' && !input.title.trim())
        throw new Error('Provide a group title.');
      busy = true;
      const patch = { ...input, expected_version: metadata.version };
      if (metadata.kind === 'group') {
        const result = await patchGroup(metadata.id, patch, lifetime.signal);
        if (!lifetime.signal.aborted) reconcileGroup(result);
      } else await patchManagedRoom(metadata.id, patch, lifetime.signal);
      if (lifetime.signal.aborted) return;
      metadata = undefined;
      await Promise.all([loadGroups(), loadRooms()]);
    } catch (failure) {
      if (failure instanceof ApiError) {
        conflict = failure.code === 'version_conflict';
        failed(failure);
        if (conflict && metadata?.kind === 'group') {
          try {
            const latest = await getGroup(metadata.id, lifetime.signal);
            if (!lifetime.signal.aborted) reconcileGroup(latest);
          } catch (refreshFailure) {
            failed(refreshFailure);
          }
        } else if (conflict) await Promise.all([loadGroups(), loadRooms()]);
      } else
        error =
          failure instanceof Error
            ? failure.message
            : 'Metadata could not be saved.';
    } finally {
      busy = false;
    }
  }
  async function endRoom() {
    if (!closing || busy) return;
    busy = true;
    error = '';
    try {
      await closeManagedRoom(closing.id, lifetime.signal);
      if (lifetime.signal.aborted) return;
      closing = undefined;
      await Promise.all([loadRooms(), refreshSummary()]);
    } catch (failure) {
      failed(failure);
    } finally {
      busy = false;
    }
  }
  async function participant(room: ManagedRoom) {
    clearCopied();
    error = '';
    try {
      await copyText(new URL(room.room_url, location.origin).href);
      showCopied('Participant link copied.');
    } catch {
      error = 'Could not copy the participant link. Try again.';
    }
  }
  async function reviewer(room: ManagedRoom) {
    if (busy || signingOut) return;
    busy = true;
    error = '';
    clearCopied();
    const group = expanded?.id;
    try {
      if (pendingCopyRoom !== room.id || !address.value) {
        const generation = address.begin();
        const reply = await issueManagedReviewerLink(room.id, lifetime.signal);
        if (group !== expanded?.id || lifetime.signal.aborted || signingOut)
          return;
        address.show(reply.reviewer_url, generation);
        if (address.value) pendingCopyRoom = room.id;
      }
      if (!address.value) return;
      await copyText(new URL(address.value, location.origin).href);
      if (group !== expanded?.id || lifetime.signal.aborted || signingOut)
        return;
      showCopied('Reviewer link copied.');
      address.clear();
      pendingCopyRoom = undefined;
    } catch (failure) {
      if (failure instanceof ApiError) failed(failure);
      else
        error =
          'Could not copy the reviewer link. Use Copy reviewer link again to retry.';
    } finally {
      busy = false;
    }
  }
  async function saveExpiry() {
    if (!expanded || busy) return;
    busy = true;
    error = '';
    try {
      const value = await patchGroup(
        expanded.id,
        {
          expected_version: expanded.version,
          expires_at:
            expiryDraft === localDateInput(expanded.expires_at)
              ? expanded.expires_at
              : utcInput(expiryDraft),
        },
        lifetime.signal,
      );
      if (!lifetime.signal.aborted) reconcileGroup(value);
    } catch (failure) {
      failed(failure);
      if (expanded && failure instanceof ApiError && failure.status === 409) {
        try {
          reconcileGroup(await getGroup(expanded.id, lifetime.signal));
        } catch (readFailure) {
          failed(readFailure);
        }
      }
    } finally {
      busy = false;
    }
  }
  async function removeGroup() {
    if (
      !expanded ||
      busy ||
      deletionConfirm.toLowerCase() !== expanded.id.toLowerCase()
    )
      return;
    busy = true;
    error = '';
    try {
      deletionKey ||= randomBrowserUUID();
      await deleteGroup(
        expanded.id,
        deletionConfirm,
        deletionKey,
        lifetime.signal,
      );
      if (lifetime.signal.aborted) return;
      expand();
      deletionAccepted = true;
      await loadGroups();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onExpired();
      error = managementError(failure);
    } finally {
      busy = false;
    }
  }
</script>

{#snippet sortHeading(field: ManagedRoomSortField, label: string)}
  {@const direction = sort?.sort === field ? sort.direction : undefined}
  <th
    scope="col"
    aria-sort={direction === 'asc'
      ? 'ascending'
      : direction === 'desc'
        ? 'descending'
        : undefined}
  >
    <button
      class="sort-heading"
      type="button"
      aria-disabled={busy || loadingRooms}
      onclick={() => void changeSort(field)}
    >
      {label}
      <span aria-hidden="true"
        >{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span
      >
    </button>
  </th>
{/snippet}
<section class="admin-card" aria-label="Room Groups">
  <div class="admin-card-head">
    <h2>Groups</h2>
    <span class="spacer"></span><button
      type="button"
      disabled={busy || loadingRooms || loadingGroups}
      onclick={() => {
        groupTitle = '';
        groupNotes = '';
        groupExpiry = '';
        error = '';
        createGroupOpen = true;
      }}>Create group</button
    >
  </div>
  <label class="search"
    ><span>Search loaded groups</span><input
      type="search"
      class="field"
      bind:value={groupSearch}
    /></label
  >
  <p class="admin-note">
    {groups.items.length}
    {groups.items.length === 1 ? 'group' : 'groups'} loaded.{#if groups.next_cursor}
      Load more to search additional groups.{/if}
  </p>
  {#each visibleGroups as group (group.id)}
    <div class="group" class:selected={expanded?.id === group.id}>
      <button
        type="button"
        disabled={busy}
        aria-expanded={expanded?.id === group.id}
        onclick={() => expand(expanded?.id === group.id ? undefined : group)}
        >{group.title}</button
      ><span class="group-deletion"
        >Deletion: {#if group.expires_at}<!-- svelte-ignore a11y_no_noninteractive_tabindex (Expose the exact local date on keyboard focus.) -->
          <time
            class="relative-date"
            tabindex="0"
            datetime={group.expires_at}
            aria-label={stamp.format(new Date(group.expires_at))}
            title={stamp.format(new Date(group.expires_at))}
            >{relativeTime(group.expires_at, now)}</time
          >{:else}No date set{/if}</span
      ><button
        type="button"
        disabled={busy || loadingRooms || loadingGroups}
        aria-label="Edit group metadata"
        title="Edit group metadata"
        onclick={() => edit(group, 'group')}>ⓘ</button
      >
    </div>
  {/each}
  {#if groupsLoaded && !visibleGroups.length}<p class="admin-note">
      {groups.items.length || groups.next_cursor
        ? 'No matching groups in the loaded list.'
        : 'No groups yet.'}
    </p>{/if}
  {#if groups.next_cursor}<button
      class="more"
      disabled={loadingGroups || busy}
      onclick={() => void loadGroups(true)}>Load more groups</button
    >{/if}
</section>
{#if deletionAccepted}<p role="status">
    Group deletion accepted. The group is unavailable while cleanup proceeds.
  </p>{/if}
{#if expanded}{#key expanded.id}<section
      class="admin-card group-controls"
      aria-label="Selected group controls"
    >
      <a class="button" href={`/admin/groups/${expanded.id}/review`}>Review</a>
      <GroupActions
        id={expanded.id}
        bind:actionState={actions[expanded.id]}
        {actionSignal}
        {signingOut}
        {onExpired}
        onChanged={() => void Promise.all([loadRooms(), refreshSummary()])}
      />
      <ManagedFiles scope="groups" id={expanded.id} {onExpired} />
      <ManagedDownload
        path={`${resource('groups', expanded.id)}/artifacts.zip`}
        label="Download ZIP"
        {onExpired}
      />
      <details>
        <summary>Group details and deletion</summary><code>{expanded.id}</code>
        <button
          type="button"
          onclick={() =>
            copyText(expanded!.id)
              .then(() => {
                showCopied('Group ID copied.');
              })
              .catch(() => (error = 'Could not copy group ID.'))}
          >Copy ID</button
        >
        <label
          >Deletion date (empty removes date)<input
            class="field"
            type="datetime-local"
            step="1"
            bind:value={expiryDraft}
          /></label
        ><button disabled={busy} onclick={() => void saveExpiry()}
          >Save deletion date</button
        >
        <p>
          Deletion removes this group and all its rooms, including active work.
          Type group ID: <code>{expanded.id}</code>
        </p>
        <input
          class="field"
          aria-label="Confirm group ID"
          bind:value={deletionConfirm}
        /><button
          disabled={busy ||
            deletionConfirm.toLowerCase() !== expanded.id.toLowerCase()}
          onclick={() => void removeGroup()}>Delete group permanently</button
        >
      </details>
    </section>{/key}{/if}
<section class="admin-card" aria-label="Room group rooms">
  <div class="admin-card-head">
    <h2>{expanded ? `Rooms in ${expanded.title}` : 'All rooms'}</h2>
    <span class="spacer"></span>{#if expanded}<button
        type="button"
        disabled={busy}
        onclick={() => expand()}>All rooms</button
      >{/if}<button
      class="primary"
      type="button"
      disabled={!policy || busy || loadingRooms || loadingGroups}
      onclick={() => (createRoom = true)}>Create room</button
    >
  </div>
  {#if summary}<p class="admin-note group-summary">
      <span>{summary.total} {summary.total === 1 ? 'room' : 'rooms'}</span>
      {#each Object.entries(summary.statuses) as [status, count]}
        <span
          >{(
            {
              waiting: 'Waiting',
              scheduled: 'Scheduled',
              running: 'Running',
              closed: 'Closed',
            } as Record<string, string>
          )[status] ?? status}: {count}</span
        >
      {/each}{#each Object.entries(summary.close_reasons) as [reason, count]}
        <span
          >{(
            {
              admin_closed: 'Ended by administrator',
              reviewer_closed: 'Ended by reviewer',
              time_limit: 'Time limit reached',
              active_window: 'Availability window ended',
            } as Record<string, string>
          )[reason] ?? reason.replace(/_/g, ' ')}: {count}</span
        >
      {/each}
    </p>{/if}
  <form
    class="search"
    onsubmit={(event) => {
      event.preventDefault();
      void loadRooms();
    }}
  >
    <input
      type="search"
      class="field"
      placeholder="Room alias"
      aria-label="Search room alias"
      bind:value={roomSearch}
    /><button type="submit" disabled={loadingRooms || busy}>Search</button>
  </form>
  <p id="room-table-help" class="table-hint">
    Swipe or scroll to see room actions.
  </p>
  <div
    class="table-scroll"
    role="region"
    aria-label="Rooms table"
    aria-describedby="room-table-help"
  >
    <table>
      <thead
        ><tr
          >{@render sortHeading('title', 'Title / alias')}{@render sortHeading(
            'status',
            'Status',
          )}<th>Seats</th><th>Deadline</th>{@render sortHeading(
            'activity',
            'Activity',
          )}<th>Actions</th></tr
        ></thead
      ><tbody>
        {#each rooms.items as room (room.id)}<tr
            ><th scope="row">{room.title}<br /><code>{room.alias}</code></th><td
              >{room.status}</td
            ><td>{room.summary.active_seats} / {room.max_users ?? '—'}</td><td
              >{#if room.summary.deadline_at}<!-- svelte-ignore a11y_no_noninteractive_tabindex (Expose the exact local date on keyboard focus.) -->
                <time
                  class="relative-date"
                  tabindex="0"
                  datetime={room.summary.deadline_at}
                  aria-label={stamp.format(new Date(room.summary.deadline_at))}
                  title={stamp.format(new Date(room.summary.deadline_at))}
                  >{relativeTime(room.summary.deadline_at, now)}</time
                >{:else}—{/if}</td
            ><td
              >{room.summary.revision} revisions · {room.summary.run_count} runs</td
            ><td
              ><div class="actions">
                <button
                  type="button"
                  disabled={busy}
                  aria-label="Manage room"
                  title="Manage room"
                  onclick={() => (tools = room.id)}>⚙</button
                ><button
                  type="button"
                  disabled={busy || loadingRooms || loadingGroups}
                  aria-label="Edit room metadata"
                  title="Edit room metadata"
                  onclick={() => edit(room, 'room')}>ⓘ</button
                ><button
                  type="button"
                  aria-label="Copy link"
                  title="Copy link"
                  onclick={() => void participant(room)}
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
                  ></button
                ><button
                  type="button"
                  disabled={busy || signingOut}
                  aria-label={pendingCopyRoom === room.id && address.value
                    ? 'Retry copy reviewer link'
                    : 'Copy reviewer link'}
                  title={pendingCopyRoom === room.id && address.value
                    ? 'Retry copy reviewer link'
                    : 'Copy reviewer link'}
                  onclick={() => void reviewer(room)}
                  >{#if pendingCopyRoom === room.id && address.value}Retry{:else}<svg
                      class="icon"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      aria-hidden="true"
                      ><circle cx="8" cy="8" r="4" /><path
                        d="m11 11 9 9m-4-4 3-3m-1 5 3-3"
                      /></svg
                    >{/if}</button
                >{#if room.status !== 'closed'}<button
                    type="button"
                    class="danger"
                    disabled={busy || loadingRooms || loadingGroups}
                    onclick={() => {
                      closing = room;
                      error = '';
                    }}>End Room</button
                  >{/if}
              </div></td
            ></tr
          >{/each}
      </tbody>
    </table>
  </div>
  {#if loadingRooms}<p role="status" class="admin-note">
      Loading rooms…
    </p>{/if}{#if !loadingRooms && !rooms.items.length}<p class="admin-note">
      No rooms found.
    </p>{/if}
  {#if rooms.next_cursor}<button
      class="more"
      disabled={loadingRooms || busy}
      onclick={() => void loadRooms(true)}>Load more rooms</button
    >{/if}
</section>
{#if copied}<div class="copy-toast" role="status" aria-atomic="true">
    {copied}
  </div>{/if}
{#if error}<p role="alert" class="danger">{error}</p>{/if}
{#if tools}{#key tools}<ManagedRoomTools
      id={tools}
      {onExpired}
      onClose={() => (tools = undefined)}
      onChanged={() => void Promise.all([loadRooms(), refreshSummary()])}
    />{/key}{/if}
{#if createRoom && policy}<RoomPolicyDialog
    group={expanded?.id}
    groupTitle={expanded?.title}
    {policy}
    {profiles}
    {onExpired}
    onClose={() => (createRoom = false)}
    onCreated={(room) => {
      createRoom = false;
      created = room;
      void Promise.all([loadRooms(), refreshSummary()]);
    }}
  />{/if}
{#if created}{#key created.id}<InviteDialog
      alias={created.alias}
      managementAccess
      requestReviewer={async (signal) => {
        if (!created) throw new Error('Room creation is closed.');
        try {
          const reply = await issueManagedReviewerLink(created.id, signal);
          return reply.reviewer_secret;
        } catch (failure) {
          if (
            !signal.aborted &&
            failure instanceof ApiError &&
            failure.status === 401
          )
            onExpired();
          throw failure;
        }
      }}
      onClose={() => (created = undefined)}
    />{/key}{/if}
{#if createGroupOpen}<Dialog
    title="Create group"
    onClose={() => (createGroupOpen = false)}
    ><form onsubmit={(event) => void submitGroup(event)}>
      <label
        >Private title<input
          class="field"
          bind:value={groupTitle}
          required
        /></label
      ><label
        >Private notes<textarea class="field" bind:value={groupNotes}
        ></textarea></label
      ><label
        >Deletion date (optional, local time or UTC offset)<input
          class="field"
          type="datetime-local"
          step="1"
          bind:value={groupExpiry}
          placeholder="2027-02-01T10:00+03:00"
        /></label
      >
      <p>Deletion removes the group and its rooms, including active rooms.</p>
      {#if error}<p role="alert" class="danger">{error}</p>{/if}
      <div class="dialog-actions">
        <button type="button" onclick={() => (createGroupOpen = false)}
          >Cancel</button
        ><button type="submit" disabled={busy || loadingRooms || loadingGroups}
          >Create group</button
        >
      </div>
    </form></Dialog
  >{/if}
{#if metadata}<Dialog
    title="Edit private metadata"
    onClose={() => (metadata = undefined)}
    ><form onsubmit={(event) => void saveMetadata(event)}>
      <label>Private title<input class="field" bind:value={title} /></label
      ><label
        >Private notes<textarea class="field" bind:value={notes}
        ></textarea></label
      >{#if error}<p role="alert" class="danger">{error}</p>{/if}
      <div class="dialog-actions">
        <button type="button" onclick={() => (metadata = undefined)}
          >Cancel</button
        ><button type="submit" disabled={busy || conflict}>Save metadata</button
        >
      </div>
    </form></Dialog
  >{/if}
{#if closing}<Dialog title="End Room?" onClose={() => (closing = undefined)}
    ><p>
      End {closing.title || closing.alias}? Participants lose editing and
      execution access. Review remains available.
    </p>
    {#if error}<p role="alert" class="danger">{error}</p>{/if}
    <div class="dialog-actions">
      <button type="button" onclick={() => (closing = undefined)}>Cancel</button
      ><button
        class="danger"
        type="button"
        disabled={busy || loadingRooms || loadingGroups}
        onclick={() => void endRoom()}>End Room</button
      >
    </div></Dialog
  >{/if}

<style>
  .copy-toast {
    position: fixed;
    z-index: 5;
    bottom: 18px;
    right: 18px;
    max-width: calc(100vw - 36px);
    padding: 10px 15px;
    border: 1px solid var(--live);
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--live) 12%, var(--surface));
    color: var(--live);
    box-shadow: var(--shadow);
    pointer-events: none;
    overflow-wrap: anywhere;
  }

  .group-summary {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
  }
  .relative-date {
    position: relative;
    font: inherit;
    color: inherit;
    background: transparent;
    border: 0;
    padding: 2px;
    text-align: left;
  }
  .relative-date:hover::after,
  .relative-date:focus-visible::after {
    content: attr(title);
    position: absolute;
    z-index: 5;
    top: 100%;
    left: 0;
    white-space: nowrap;
    padding: 6px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }

  .sort-heading {
    font: inherit;
    color: inherit;
    background: transparent;
    border: 0;
    padding: 0;
    cursor: pointer;
  }

  .admin-card {
    margin-bottom: 20px;
  }
  .search {
    display: flex;
    gap: 8px;
    padding: 12px 15px;
  }
  label {
    display: block;
    font-size: 12px;
    margin: 12px 0;
  }
  label .field {
    display: block;
    margin-top: 6px;
    width: 100%;
  }
  .group {
    display: grid;
    align-items: center;
    gap: 12px;
    grid-template-columns: minmax(12rem, 1fr) minmax(9rem, auto) auto;
    padding: 10px 15px;
    border-bottom: 1px solid var(--border);
  }
  .group.selected {
    background: var(--soft);
  }
  .group button {
    text-align: left;
    overflow-wrap: anywhere;
  }
  @media (max-width: 600px) {
    .group {
      grid-template-columns: 1fr;
    }
  }
  .group button:first-child {
    justify-content: flex-start;
    text-align: left;
  }
  .group-controls {
    padding: 16px;
  }
  .group-controls > :global(section),
  .group-controls > details {
    max-width: 760px;
    margin-bottom: 16px;
  }
  .group-controls > details {
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  label.search {
    align-items: center;
    margin: 0;
  }
  label.search span {
    white-space: nowrap;
  }
  label.search .field {
    margin: 0;
    min-width: 0;
  }
  @media (max-width: 600px) {
    label.search {
      flex-wrap: wrap;
    }
  }
  .table-scroll {
    overflow: auto;
  }
  .table-hint {
    display: none;
    color: var(--muted);
    font-size: 12px;
    margin: 0 0 8px;
  }
  @media (max-width: 800px) {
    .table-hint {
      display: block;
    }
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    text-align: left;
    min-width: 760px;
  }
  th,
  td {
    padding: 10px;
    border-bottom: 1px solid var(--border);
  }
  .actions {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
  }
  .danger {
    color: var(--danger);
  }
  .more {
    margin: 12px 15px;
  }
</style>
