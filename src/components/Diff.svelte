<script lang="ts">
  import { ApiError, request, roomEndpoint } from '../lib/api';

  interface Chunk {
    type: 'equal' | 'insert' | 'delete';
    text: string;
  }
  let {
    alias,
    revision,
    firstRevision,
    through,
  }: {
    alias: string;
    revision: number;
    firstRevision?: number;
    through?: number;
  } = $props();
  let from = $state<number>();
  let to = $state<number>();
  let chunks = $state.raw<Chunk[]>();
  let busy = $state(false);
  let failure = $state('');
  let context:
    | {
        revision: number;
        firstRevision?: number;
        through?: number;
        signal: AbortSignal;
      }
    | undefined;
  $effect(() => {
    const controller = new AbortController();
    context = { revision, firstRevision, through, signal: controller.signal };
    from = undefined;
    to = undefined;
    chunks = undefined;
    busy = false;
    failure = '';
    return () => controller.abort();
  });

  async function compare(event: SubmitEvent) {
    event.preventDefault();
    if (!context) return;
    const { revision, firstRevision, through, signal } = context;
    const first = from ?? Math.max(0, (firstRevision ?? revision) - 1);
    const second = to ?? revision;
    if (
      busy ||
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(second) ||
      first < 0 ||
      second < 0
    )
      return;
    busy = true;
    failure = '';
    chunks = undefined;
    try {
      const query = new URLSearchParams({
        from_revision: String(first),
        to_revision: String(second),
      });
      if (through !== undefined)
        query.set('through_event_seq', String(through));
      const result = await request<{ chunks: Chunk[] }>(
        `${roomEndpoint(alias)}/history/diff?${query}`,
        { signal },
      );
      if (!signal.aborted) chunks = result.chunks;
    } catch (error) {
      if (!signal.aborted)
        failure =
          error instanceof ApiError &&
          error.status === 404 &&
          through !== undefined
            ? 'This revision is outside the current history. Refresh to include recent edits.'
            : 'Diff is unavailable.';
    } finally {
      if (!signal.aborted) busy = false;
    }
  }
</script>

<section class="diff" aria-label="Revision diff">
  <form onsubmit={(event) => void compare(event)}>
    <label
      >From <input
        type="number"
        min="0"
        bind:value={from}
        placeholder={String(Math.max(0, (firstRevision ?? revision) - 1))}
      /></label
    >
    <label
      >To <input
        type="number"
        min="0"
        bind:value={to}
        placeholder={String(revision)}
      /></label
    >
    <button type="submit" disabled={busy}>Compare</button>
  </form>
  {#if failure}<p role="alert">{failure}</p>{/if}
  {#if chunks}<pre>{#each chunks as chunk, index (index)}<span
          class={chunk.type}>{chunk.text}</span
        >{/each}</pre>{/if}
</section>

<style>
  .diff {
    margin-top: 12px;
    font-size: 12px;
  }
  form,
  label {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  form {
    flex-wrap: wrap;
  }
  input {
    width: 60px;
    padding: 5px;
  }
  pre {
    margin: 8px 0;
    padding: 8px;
    max-height: 230px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font: 12px var(--mono);
  }
  .insert {
    background: color-mix(in srgb, var(--live) 18%, transparent);
  }
  .delete {
    background: var(--danger-bg);
    text-decoration: line-through;
  }
</style>
