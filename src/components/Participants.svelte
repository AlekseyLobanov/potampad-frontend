<script lang="ts">
  import { participantColor, type PresenceEntry } from '../lib/editor/presence';
  let { entries }: { entries: readonly PresenceEntry[] } = $props();
  const participants = $derived([
    ...new Map(entries.map((entry) => [entry.participant_id, entry])).values(),
  ]);
</script>

{#if participants.length}
  <ul class="participants" aria-label="Online participants">
    {#each participants as participant (participant.participant_id)}
      <li
        title={participant.display_name}
        style:--peer-color={participantColor(participant.participant_id)}
      >
        <span aria-hidden="true"
          >{(
            Array.from(participant.display_name)[0] ?? '?'
          ).toUpperCase()}</span
        >
        <span class="visually-hidden">{participant.display_name}</span>
      </li>
    {/each}
  </ul>
{/if}

<style>
  ul {
    display: flex;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 0;
    margin: 0 3px 0 0;
    list-style: none;
  }
  li {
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
  li + li {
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
    ul {
      display: none;
    }
  }
</style>
