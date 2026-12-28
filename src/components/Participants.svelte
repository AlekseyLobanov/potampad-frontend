<script lang="ts">
  import { tick } from 'svelte';
  import { participantColor, type PresenceEntry } from '../lib/editor/presence';
  import type { Admission } from '../lib/classroom';
  import type { ReviewerExamState } from '../lib/contracts';
  let {
    entries,
    ownClientID,
    onHighlight,
    onLocate,
    admissions,
    quota,
    canReset = false,
    busy = false,
    loading = false,
    admissionError,
    nextCursor,
    onMore,
    onReset,
  }: {
    entries: readonly PresenceEntry[];
    ownClientID?: string;
    onHighlight?: (id: string | undefined) => void;
    onLocate?: (id: string) => void;
    admissions?: readonly Admission[];
    quota?: ReviewerExamState;
    canReset?: boolean;
    busy?: boolean;
    loading?: boolean;
    admissionError?: string;
    nextCursor?: string | null;
    onMore?: () => void;
    onReset?: (id: string) => void;
  } = $props();
  let resetting = $state<string>();
  let confirmation = $state<HTMLDivElement>();
  let cancelButton = $state<HTMLButtonElement>();
  let resetRow: HTMLLIElement | null = null;
  async function askReset(id: string, button: HTMLButtonElement) {
    resetRow = button.closest('li');
    resetting = id;
    await tick();
    confirmation?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    cancelButton?.focus();
  }
  async function cancelReset() {
    resetting = undefined;
    await tick();
    resetRow?.querySelector('button')?.focus();
  }
  let hovered = $state<string>();
  let focused = $state<string>();
  const participants = $derived([
    ...new Map(entries.map((entry) => [entry.participant_id, entry])).values(),
  ]);
  const locatable = $derived(
    new Set(
      entries
        .filter(({ client }) => client.client_id !== ownClientID)
        .map(({ participant_id }) => participant_id),
    ),
  );
  const highlighted = $derived(hovered ?? focused);
  $effect(() => {
    if (hovered && (!onLocate || !locatable.has(hovered))) hovered = undefined;
    if (focused && (!onLocate || !locatable.has(focused))) focused = undefined;
    onHighlight?.(onLocate ? highlighted : undefined);
  });
</script>

{#if admissions !== undefined}
  <section class="admissions" aria-label="Room admissions">
    <h3>Admissions</h3>
    {#if quota}
      <p>
        Occupied seats: {quota.active_seats}{quota.max_users === null
          ? ''
          : ` / ${quota.max_users}`}
      </p>
    {:else}<p>Seat count unavailable</p>{/if}
    {#if admissions.length}<ol>
        {#each admissions as admission (admission.participant_id)}
          <li>
            <strong>{admission.display_name}</strong>
            <small
              >{admission.revoked_at ? 'Revoked' : 'Admitted'} · {admission.admitted_at}</small
            >
            {#if canReset && !admission.revoked_at}
              {#if resetting === admission.participant_id}
                <div role="alert" bind:this={confirmation}>
                  <p>
                    Reset admission for {admission.display_name}? All their
                    sessions will be revoked and the seat freed. Their history
                    and authorship are preserved. The room timer continues;
                    rejoining gives no new start or extra time.
                  </p>
                  <div class="reset-actions">
                    <button
                      type="button"
                      disabled={busy}
                      onclick={() => {
                        onReset?.(admission.participant_id);
                        resetting = undefined;
                      }}>Confirm reset admission</button
                    >
                    <button
                      type="button"
                      bind:this={cancelButton}
                      disabled={busy}
                      onclick={() => void cancelReset()}>Cancel reset</button
                    >
                  </div>
                </div>
              {:else}
                <button
                  type="button"
                  disabled={busy}
                  onclick={(event) =>
                    void askReset(
                      admission.participant_id,
                      event.currentTarget,
                    )}>Reset admission for {admission.display_name}</button
                >
              {/if}
            {/if}
          </li>
        {/each}
      </ol>{:else}<p role="status">
        {admissionError ||
          (loading ? 'Loading admissions…' : 'No admissions yet.')}
      </p>{/if}
    {#if nextCursor}<button type="button" disabled={busy} onclick={onMore}
        >Load more admissions</button
      >{/if}
  </section>
{:else if participants.length}
  <ul class="participants" aria-label="Online participants">
    {#each participants as participant (participant.participant_id)}
      <li
        title={participant.display_name}
        style:--peer-color={participantColor(participant.participant_id)}
      >
        {#if onLocate && locatable.has(participant.participant_id)}
          <button
            type="button"
            aria-label={`Go to cursor of ${participant.display_name}`}
            class:highlighted={highlighted === participant.participant_id}
            onpointerenter={() => (hovered = participant.participant_id)}
            onpointerleave={() => (hovered = undefined)}
            onfocus={(event) => {
              if (event.currentTarget.matches(':focus-visible')) {
                hovered = undefined;
                focused = participant.participant_id;
              }
            }}
            onblur={() => (focused = undefined)}
            onpointerdown={() => {
              focused = undefined;
              hovered = participant.participant_id;
            }}
            onkeydown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                hovered = undefined;
                focused = participant.participant_id;
              }
            }}
            onclick={() => onLocate?.(participant.participant_id)}
            >{(
              Array.from(participant.display_name)[0] ?? '?'
            ).toUpperCase()}</button
          >
        {:else}
          <span aria-hidden="true"
            >{(
              Array.from(participant.display_name)[0] ?? '?'
            ).toUpperCase()}</span
          >
          <span class="visually-hidden">{participant.display_name}</span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .reset-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .admissions h3 {
    font-size: 14px;
  }
  .admissions ol {
    padding-left: 20px;
  }
  .admissions li {
    margin-block: 10px;
    overflow-wrap: anywhere;
  }
  .admissions small {
    display: block;
    color: var(--muted);
  }
  .admissions p {
    font-size: 12px;
  }
  .participants {
    display: flex;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 0;
    margin: 0 3px 0 0;
    list-style: none;
  }
  .participants li {
    flex-shrink: 0;
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--peer-color);
    background: color-mix(in srgb, currentColor 14%, var(--surface));
    border: 1px solid color-mix(in srgb, currentColor 32%, var(--border));
    font-size: 11px;
    font-weight: 700;
  }
  .participants button {
    width: 100%;
    height: 100%;
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    color: inherit;
    background: transparent;
    font: inherit;
  }
  .participants button.highlighted,
  .participants button:focus-visible {
    background: color-mix(in srgb, currentColor 20%, transparent);
    outline: 2px solid currentColor;
    outline-offset: -2px;
  }
  .participants li + li {
    margin-left: -4px;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  @media (max-width: 650px) {
    .participants {
      display: none;
    }
  }
</style>
