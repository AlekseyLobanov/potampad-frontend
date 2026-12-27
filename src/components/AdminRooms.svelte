<script lang="ts">
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import {
    AdminRoomList,
    createAdminRoom,
    deleteRoom,
    listRooms,
    reviewRoom,
    type RoomPage,
    type RoomSort,
    type RoomSortField,
    type RoomSummary,
  } from '../lib/admin';
  import { ApiError } from '../lib/api';
  import type { CreatedRoom } from '../lib/contracts';
  import { normalizeAlias, roomPath } from '../lib/route';

  let {
    onNavigate,
    onCreated,
    onExpired,
    classroomAvailable = false,
    onManageClassroom,
  }: {
    onNavigate: (path: string) => void;
    onCreated: (room: CreatedRoom) => void;
    onExpired: () => void;
    classroomAvailable?: boolean;
    onManageClassroom?: () => void;
  } = $props();
  const lifetime = new AbortController();
  let page = $state.raw<RoomPage>({ rooms: [], next_cursor: null });
  const model = new AdminRoomList(listRooms, deleteRoom, (value) => {
    page = value;
  });
  let filter = $state('');
  let activeFilter = $state('');
  let sort = $state.raw<RoomSort | null>(null);
  let loading = $state(false);
  let error = $state('');
  let create = $state(false);
  let creating = $state(false);
  let newAlias = $state('');
  let displayName = $state('');
  let createError = $state('');
  let selected = $state.raw<RoomSummary>();
  let confirmation = $state('');
  let deleting = $state(false);
  let deleteError = $state('');
  let reviewing = $state<string>();
  const stamp = new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  onMount(() => {
    void load();
    return () => {
      model.dispose();
      lifetime.abort();
    };
  });

  function failed(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) onExpired();
  }

  async function load(
    more = false,
    query = more ? activeFilter : normalizeAlias(filter),
    nextSort = sort,
  ) {
    if (loading) return;
    loading = true;
    error = '';
    try {
      await model.load(query, more, nextSort ?? undefined);
      activeFilter = query;
      sort = nextSort;
    } catch (failure) {
      failed(failure);
      error = 'Rooms could not be loaded.';
    } finally {
      loading = false;
    }
  }

  function changeSort(field: RoomSortField) {
    if (sort?.field !== field)
      void load(false, activeFilter, { field, direction: 'asc' });
    else if (sort.direction === 'asc')
      void load(false, activeFilter, { field, direction: 'desc' });
    else void load(false, activeFilter, null);
  }

  async function review(room: RoomSummary) {
    if (reviewing) return;
    reviewing = room.id;
    error = '';
    try {
      const reviewed = await reviewRoom(room.id, lifetime.signal);
      const path = roomPath(reviewed.room.alias);
      if (path && !lifetime.signal.aborted) onNavigate(path);
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        failed(failure);
        error = 'Review access is unavailable.';
      }
    } finally {
      reviewing = undefined;
    }
  }

  async function submitCreate(event: SubmitEvent) {
    event.preventDefault();
    const name = displayName.trim();
    if (creating || !name) return;
    creating = true;
    createError = '';
    try {
      const room = await createAdminRoom(
        normalizeAlias(newAlias),
        name,
        lifetime.signal,
      );
      if (!lifetime.signal.aborted) onCreated(room);
    } catch (failure) {
      if (!lifetime.signal.aborted) {
        failed(failure);
        createError =
          failure instanceof ApiError && [400, 409].includes(failure.status)
            ? failure.message
            : 'The room could not be created.';
      }
    } finally {
      creating = false;
    }
  }

  async function remove(event: SubmitEvent) {
    event.preventDefault();
    if (!selected || confirmation !== selected.alias || deleting) return;
    deleting = true;
    deleteError = '';
    try {
      await model.remove(selected.id);
      selected = undefined;
    } catch (failure) {
      failed(failure);
      deleteError = 'The room could not be deleted.';
    } finally {
      deleting = false;
    }
  }

  function duration(milliseconds: number | undefined): string {
    if (milliseconds === undefined) return '—';
    const seconds = Math.floor(milliseconds / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    return hours
      ? `${hours}h ${minutes}m`
      : seconds >= 60
        ? `${minutes}m`
        : `${seconds}s`;
  }
</script>

<section class="admin-card" aria-label="Rooms">
  <div class="admin-card-head">
    <h2>Rooms</h2>
    {#if classroomAvailable}<button type="button" onclick={onManageClassroom}
        >Manage room groups</button
      >{/if}
    <span class="spacer"></span>
    <button
      class="primary"
      type="button"
      onclick={() => {
        newAlias = '';
        createError = '';
        create = true;
      }}>Create room</button
    >
  </div>
  <form
    class="rooms-search"
    onsubmit={(event) => {
      event.preventDefault();
      void load();
    }}
  >
    <input
      class="field"
      type="search"
      aria-label="Search by alias"
      placeholder="Search by alias"
      bind:value={filter}
    />
    <button type="submit" disabled={loading}>Search</button>
  </form>
  <div class="table-scroll">
    <table>
      <thead>
        <tr>
          {@render sortHeading('alias', 'Alias')}
          <th>Status</th>
          {@render sortHeading('created_at', 'Created')}
          {@render sortHeading('last_activity_at', 'Last activity')}
          <th>Duration</th><th>Online</th><th>Revisions</th><th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {#each page.rooms as room (room.id)}
          <tr>
            <th scope="row">{room.alias}</th><td
              >{room.status === 'open' ? 'Open' : 'Closed'}</td
            >
            <td
              ><time datetime={room.created_at}
                >{stamp.format(new Date(room.created_at))}</time
              ></td
            >
            <td
              ><time datetime={room.last_activity_at}
                >{stamp.format(new Date(room.last_activity_at))}</time
              ></td
            >
            <td>{duration(room.duration_ms)}</td><td>{room.online ?? '—'}</td
            ><td>{room.revision}</td>
            <td class="actions">
              <button
                type="button"
                disabled={!!reviewing}
                title="Open administrative read-only review"
                onclick={() => void review(room)}>Review only</button
              >
              <button
                class="danger"
                type="button"
                onclick={() => {
                  selected = room;
                  confirmation = '';
                  deleteError = '';
                }}>Delete</button
              >
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if loading}<p class="admin-note" role="status">Loading rooms…</p>{/if}
  {#if error}<p class="admin-note danger" role="alert">{error}</p>{/if}
  {#if !page.rooms.length && !loading && !error}<p class="admin-note">
      No rooms found.
    </p>{/if}
  {#if page.next_cursor}<button
      class="more"
      type="button"
      disabled={loading}
      onclick={() => void load(true)}>Load more</button
    >{/if}
</section>

{#snippet sortHeading(field: RoomSortField, label: string)}
  {@const direction = sort?.field === field ? sort.direction : undefined}
  <th
    scope="col"
    aria-sort={direction === 'asc'
      ? 'ascending'
      : direction === 'desc'
        ? 'descending'
        : undefined}
  >
    <button
      type="button"
      class="sort-heading"
      aria-disabled={loading}
      onclick={() => changeSort(field)}
    >
      {label}
      <span aria-hidden="true"
        >{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span
      >
    </button>
  </th>
{/snippet}

{#if create}
  <Dialog title="Create room" onClose={() => (create = false)}>
    <form onsubmit={(event) => void submitCreate(event)}>
      <label for="admin-create-name">Display name</label>
      <input
        id="admin-create-name"
        class="field"
        bind:value={displayName}
        autocomplete="nickname"
        required
      />
      <label for="admin-create">New alias (optional)</label>
      <input
        id="admin-create"
        class="field"
        bind:value={newAlias}
        autocomplete="off"
      />
      {#if createError}<p class="danger" role="alert">{createError}</p>{/if}
      <div class="dialog-actions">
        <button type="button" onclick={() => (create = false)}>Cancel</button
        ><button
          type="submit"
          class="primary"
          disabled={creating || !displayName.trim()}>Create room</button
        >
      </div>
    </form>
  </Dialog>
{/if}

{#if selected}
  <Dialog title="Delete room?" onClose={() => (selected = undefined)}>
    <p>Deleting a room immediately removes its code and history.</p>
    <form onsubmit={(event) => void remove(event)}>
      <label for="delete-confirmation">Type {selected.alias} to confirm</label>
      <input
        id="delete-confirmation"
        class="field"
        bind:value={confirmation}
        autocomplete="off"
      />
      {#if deleteError}<p class="danger" role="alert">{deleteError}</p>{/if}
      <div class="dialog-actions">
        <button type="button" onclick={() => (selected = undefined)}
          >Cancel</button
        ><button
          type="submit"
          class="danger"
          disabled={deleting || confirmation !== selected.alias}
          >Delete room</button
        >
      </div>
    </form>
  </Dialog>
{/if}

<style>
  .sort-heading {
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    padding: 0;
    min-height: 0;
  }
  th[aria-sort] .sort-heading {
    color: var(--accent);
  }
  .rooms-search {
    padding: 10px 15px;
    display: flex;
    gap: 7px;
  }
  .rooms-search input {
    font-family: var(--font);
  }
  .table-scroll {
    overflow: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
    font-size: 12px;
    white-space: nowrap;
  }
  th,
  td {
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
  }
  thead th {
    background: var(--panel);
    font-size: 11px;
    color: var(--muted);
  }
  td button {
    min-height: 27px;
    padding: 4px 7px;
    font-size: 11px;
  }
  .actions {
    display: flex;
    gap: 5px;
  }
  .danger {
    color: var(--danger);
  }
  .more {
    margin: 10px 15px;
  }
  label {
    display: block;
    font-size: 12px;
    margin-bottom: 7px;
  }
</style>
