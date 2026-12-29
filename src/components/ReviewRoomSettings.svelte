<script lang="ts">
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import { ApiError } from '../lib/api';
  import { managementError } from '../lib/group-management';
  import {
    reviewRoomPatch,
    type groupReviewAPI,
    type RoomDetail,
    type GroupReviewRow,
  } from '../lib/group-review';
  import type { Admission } from '../lib/classroom';
  import { localDateInput } from '../lib/groups';
  import {
    reviewDuration as duration,
    reviewDeadline,
    reviewPersonalLimit,
    effectiveDeadline,
  } from '../lib/group-review-format';
  let {
    api,
    target,
    metadata,
    stale,
    canMutate,
    onClose,
    onChanged,
    onError,
  }: {
    api: ReturnType<typeof groupReviewAPI>;
    target: GroupReviewRow;
    metadata: boolean;
    stale: boolean;
    canMutate: () => boolean;
    onClose: () => void;
    onChanged: () => void;
    onError: (error: unknown) => void;
  } = $props();
  const request = new AbortController();
  let busy = $state(false),
    error = $state('');
  let draft = $state<RoomDetail>(),
    conflict = $state<RoomDetail>();
  let admissions = $state<Admission[]>([]);
  let title = $state(''),
    notes = $state(''),
    begin = $state(''),
    end = $state('');
  let limit = $state<number | undefined>(),
    seats = $state<number | undefined>();

  const currentLimits = $derived(
    draft
      ? {
          end: draft.room.end_at,
          firstJoin: draft.room.summary.first_join_at,
          personal: draft.room.time_limit_ms,
        }
      : undefined,
  );
  const forecast = $derived.by(() => {
    if (
      !currentLimits ||
      (limit !== undefined &&
        (!Number.isFinite(limit) || limit <= 0 || limit > 525600))
    )
      return undefined;
    const date = end ? Date.parse(end) : null;
    if (date !== null && !Number.isFinite(date)) return undefined;
    return {
      ...currentLimits,
      end: date === null ? null : new Date(date).toISOString(),
      personal: limit === undefined ? null : limit * 60000,
    };
  });

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (busy || request.signal.aborted) return;
    busy = true;
    error = '';
    try {
      await action(request.signal);
    } catch (failure) {
      if (request.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 404) {
        onClose();
        onChanged();
        return;
      }
      error =
        failure instanceof ApiError && failure.code === 'deadline_in_past'
          ? 'The resulting deadline has already passed. Choose a longer personal limit or a future end time.'
          : failure instanceof ApiError && failure.code === 'invalid_request'
            ? 'Check the room limits and window. If both boundaries are set, the end must be after the opening time.'
            : failure instanceof ApiError && failure.code === 'room_closed'
              ? managementError(failure)
              : failure instanceof Error
                ? failure.message
                : 'Request failed';
      onError(failure);
    } finally {
      if (!request.signal.aborted) busy = false;
    }
  }
  onMount(() => {
    void perform(async (signal) => {
      const [d, list] = await Promise.all([
        api.detail(target.room_id, signal),
        metadata ? [] : api.admissions(target.room_id, signal),
      ]);
      if (signal.aborted || d.room.id !== target.room_id) return;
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
    return () => request.abort();
  });
  function save() {
    const old = draft?.room;
    if (!old || old.id !== target.room_id || !canMutate()) return;
    return perform(async (signal) => {
      const patch = reviewRoomPatch(
        old,
        { title, notes, begin, end, limit, seats },
        metadata,
      );
      try {
        if (Object.keys(patch).length > 1)
          await api.patch(target.room_id, patch, signal);
        if (!signal.aborted) {
          onClose();
          onChanged();
        }
      } catch (failure) {
        if (
          !(failure instanceof ApiError) ||
          failure.code !== 'version_conflict' ||
          signal.aborted
        )
          throw failure;
        const fresh = await api.detail(target.room_id, signal);
        if (signal.aborted) return;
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
  function revokeAdmission(a: Admission) {
    if (
      !canMutate() ||
      busy ||
      !draft ||
      !confirm(`Revoke admission for ${a.display_name}?`) ||
      !canMutate()
    )
      return;
    return perform(async (signal) => {
      await api.revokeAdmission(target.room_id, a.participant_id, signal);
      const next = await api.admissions(target.room_id, signal);
      if (!signal.aborted) {
        admissions = next;
        onChanged();
      }
    });
  }
</script>

<Dialog title={metadata ? 'Metadata' : 'Room settings'} {onClose} wide>
  {#if error}<p role="alert" class="error">{error}</p>{/if}
  {#if draft}<div class="form">
      {#if conflict}<div role="alert" class="panel">
          <strong
            >Room changed while you were editing. Review the current values
            before applying your changes.</strong
          >
          {#if metadata}<p>
              Current title: {conflict.room.title}
            </p>
            <p>Current notes: {conflict.room.notes || '—'}</p>
          {:else}<p>
              Current window: {localDateInput(conflict.room.begin_at) || '—'} –
              {localDateInput(conflict.room.end_at) || '—'}
            </p>
            <p>
              Current personal limit: {duration(conflict.room.time_limit_ms)} · Maximum
              users: {conflict.room.max_users ?? '—'}
            </p>{/if}
        </div>{/if}
      {#if metadata}<label
          >Title<input disabled={busy} bind:value={title} /></label
        ><label
          >Notes<textarea disabled={busy} bind:value={notes}></textarea></label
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
            >Measured from first admission. A blank limit removes the personal
            time limit.</small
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
        {#if currentLimits && forecast}<div class="panel forecast">
            Current window ends: {reviewDeadline(currentLimits.end)}<br
            />Current personal limit: {reviewPersonalLimit(currentLimits)}<br
            />Effective deadline: {reviewDeadline(
              draft.room.summary.deadline_at,
            )}
            <hr />
            Forecast window ends: {reviewDeadline(forecast.end)}<br />Personal
            limit: {reviewPersonalLimit(forecast)}<br /><strong
              >Effective deadline: {reviewDeadline(
                effectiveDeadline(forecast),
              )}</strong
            >
            {#if !forecast.firstJoin && forecast.personal !== null}<br
              />Personal deadline is determined on first admission.{/if}
          </div>{/if}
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

  <button onclick={onClose}>Cancel</button>
</Dialog>

<style>
  .forecast {
    font-size: 13px;
    line-height: 1.5;
  }
  .form {
    display: grid;
    gap: 10px;
    padding: 12px;
  }
  .form label {
    display: grid;
    gap: 4px;
  }
  .form input,
  .form textarea {
    min-height: 33px;
    padding: 7px 10px;
  }
  .panel {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px;
  }
  small {
    display: block;
    font-size: 12px;
    color: var(--muted);
  }
</style>
