<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Participants from './Participants.svelte';
  import { getReviewerTaskBlocks } from '../lib/task-preview';
  import {
    createReviewerWorkspace,
    type ReviewerWorkspace,
    type ReviewerWorkspaceState,
  } from '../lib/classroom';
  import type { Session } from '../lib/contracts';

  let {
    alias,
    role,
    canReview,
  }: { alias: string; role: Session['role']; canReview: boolean } = $props();
  let workspace: ReviewerWorkspace | undefined;
  let view = $state.raw<ReviewerWorkspaceState>();
  let blocks = $state.raw<{ prelude: string; postlude: string }>();
  let editing = $state<'title' | 'notes'>();
  let editorContainer = $state<HTMLDivElement>();
  let titleButton = $state<HTMLButtonElement>();
  let notesButton = $state<HTMLButtonElement>();
  let details = $state<HTMLDetailsElement>();
  let saving = false;
  let privateAccessLost = false;
  let pendingSave: Promise<void> | undefined;
  let saved = $state(false);
  const canWrite = $derived(role === 'reviewer' && canReview);
  const lifetime = new AbortController();

  function refresh() {
    void workspace?.refresh();
    if (canWrite && !privateAccessLost)
      void getReviewerTaskBlocks(alias, lifetime.signal)
        .then((result) => {
          if (!lifetime.signal.aborted && !privateAccessLost) blocks = result;
        })
        .catch(() => {
          blocks = undefined;
        });
  }
  onMount(() => {
    workspace = createReviewerWorkspace(
      alias,
      role,
      canReview,
      lifetime.signal,
      (value) => {
        view = value;
        if (
          !value.metadata &&
          value.error === 'Reviewer access is no longer available.'
        ) {
          privateAccessLost = true;
          blocks = undefined;
          editing = undefined;
        }
      },
    );
    refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 15000);
    const visible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', visible);
    const outside = (event: PointerEvent) => {
      if (
        editing &&
        editorContainer &&
        event.target instanceof Node &&
        !editorContainer.contains(event.target)
      )
        void save(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      document.removeEventListener('pointerdown', outside, true);
      lifetime.abort();
      workspace = undefined;
      blocks = undefined;
    };
  });
  export function refreshAdmissions() {
    refresh();
  }
  async function begin(field: 'title' | 'notes') {
    if (!canWrite || !view?.draft || view.busy || editing === field) return;
    if (editing) {
      await save(false);
      if (editing) return;
    }
    saved = false;
    workspace?.edit({});
    editing = field;
    await tick();
    editorContainer?.querySelector<HTMLElement>('input,textarea')?.focus();
  }
  function focusField(field: 'title' | 'notes') {
    void tick().then(() =>
      (field === 'title' ? titleButton : notesButton)?.focus(),
    );
  }
  function save(focus: boolean): Promise<void> {
    if (pendingSave) return pendingSave;
    if (!editing || saving || view?.busy || view?.conflict)
      return Promise.resolve();
    const field = editing;
    saving = true;
    pendingSave = (async () => {
      await workspace?.save();
      if (!view?.error && !view?.conflict) {
        editing = undefined;
        saved = true;
        if (focus) focusField(field);
      }
    })().finally(() => {
      saving = false;
      pendingSave = undefined;
    });
    return pendingSave;
  }
  function cancel() {
    if (!editing || saving || view?.busy) return;
    const field = editing;
    workspace?.cancel();
    editing = undefined;
    focusField(field);
  }
  async function retry() {
    if (saving || !editing) return;
    if (!view?.conflict) {
      await save(true);
      return;
    }
    saving = true;
    const field = editing;
    await workspace?.retry();
    saving = false;
    if (!view?.error && !view?.conflict) {
      editing = undefined;
      saved = true;
      focusField(field);
    }
  }
  function blur(event: FocusEvent) {
    if (
      event.relatedTarget instanceof Node &&
      editorContainer?.contains(event.relatedTarget)
    )
      return;
    if (!event.relatedTarget) return; // Window focus loss does not implicitly save.
    void save(false);
  }
</script>

{#snippet fieldEditor(field: 'title' | 'notes')}
  <div
    class="inline-editor"
    role="group"
    aria-label="Edit task information"
    bind:this={editorContainer}
    onfocusout={blur}
  >
    {#if field === 'title'}
      <input
        onkeydown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            cancel();
          } else if (event.key === 'Enter' && field === 'title') {
            event.preventDefault();
            void save(true);
          }
        }}
        aria-label="Title"
        class="field"
        disabled={view?.busy}
        value={view?.draft?.title ?? ''}
        oninput={(event) =>
          workspace?.edit({ title: event.currentTarget.value })}
      />
    {:else}
      <textarea
        onkeydown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            cancel();
          }
        }}
        aria-label="Notes"
        class="field"
        rows="5"
        disabled={view?.busy}
        value={view?.draft?.notes ?? ''}
        oninput={(event) =>
          workspace?.edit({ notes: event.currentTarget.value })}
      ></textarea>
    {/if}
    <div class="inline-actions">
      <button
        type="button"
        aria-label="Save changes"
        title="Save changes"
        disabled={view?.busy || view?.conflict}
        onclick={() => void save(true)}>✓</button
      >
      <button
        type="button"
        aria-label="Cancel changes"
        title="Cancel changes"
        disabled={view?.busy}
        onclick={cancel}>✕</button
      >
    </div>
    {#if view?.conflict}
      <p role="status">
        Current saved {field}: {view.metadata?.[field] || 'Empty'}
      </p>
      <button type="button" onclick={cancel}>Use saved value</button>
      <button type="button" onclick={() => void retry()}>Retry my draft</button>
    {:else if view?.error}
      <p role="alert">{view.error}</p>
      <button type="button" onclick={() => void retry()}>Retry</button>
    {/if}
  </div>
{/snippet}
<div class="reviewer-metadata">
  <span class="private-title" title={view?.metadata?.title}
    >{view?.metadata?.title || 'Untitled task'}</span
  >
  <details
    bind:this={details}
    ontoggle={() => {
      if (details?.open) refresh();
    }}
  >
    <summary aria-label="Task information" title="Private task information"
      >ⓘ</summary
    >
    <div class="metadata-popover">
      <h2>Private task information</h2>
      {#if view?.metadata}
        <section>
          <small>Title</small>
          {#if editing === 'title'}
            {@render fieldEditor('title')}
          {:else if canWrite}
            <button
              type="button"
              bind:this={titleButton}
              class="title-value inline-value"
              aria-label="Edit title"
              onclick={() => void begin('title')}
              >{view.metadata.title || 'Untitled task'}
              <span aria-hidden="true">✎</span></button
            >
          {:else}<h3>{view.metadata.title || 'Untitled task'}</h3>{/if}
        </section>
        <section>
          <small>Notes</small>
          {#if editing === 'notes'}
            {@render fieldEditor('notes')}
          {:else if canWrite}
            <button
              type="button"
              bind:this={notesButton}
              class="notes-value inline-value"
              aria-label="Edit notes"
              onclick={() => void begin('notes')}
              >{view.metadata.notes || 'Add notes'}
              <span aria-hidden="true">✎</span></button
            >
          {:else}<p class="notes-value">
              {view.metadata.notes || 'No notes'}
            </p>{/if}
        </section>
        <small
          >Visible to reviewers only. Changes do not create a document revision.</small
        >
        {#if view.busy}<p role="status">Saving…</p>{:else if saved}<p
            role="status"
          >
            Saved
          </p>{/if}
      {:else}<p role="status">
          {view?.error || 'Loading task information…'}
        </p>{/if}
      {#if view?.error && !editing && view.metadata}<p role="alert">
          {view.error}
        </p>{/if}
      {#if blocks?.prelude}<details>
          <summary>Prelude (private)</summary>
          <pre>{blocks.prelude}</pre>
        </details>{/if}
      {#if blocks?.postlude}<details>
          <summary>Postlude (private)</summary>
          <pre>{blocks.postlude}</pre>
        </details>{/if}
      <Participants
        entries={[]}
        admissions={view?.admissions ?? []}
        quota={view?.quota}
        canReset={canWrite}
        busy={view?.busy ?? true}
        loading={!view?.quota && !!view?.loading}
        admissionError={!view?.quota ? view?.error : undefined}
        nextCursor={view?.nextCursor}
        onMore={() => void workspace?.loadMore()}
        onReset={(id) => void workspace?.revoke(id)}
      />
    </div>
  </details>
</div>

<style>
  .reviewer-metadata {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .private-title {
    max-width: 180px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 13px;
  }
  details {
    position: relative;
  }
  summary {
    cursor: pointer;
    list-style: none;
    padding: 5px;
  }
  .metadata-popover {
    position: absolute;
    z-index: 20;
    right: 0;
    top: 100%;
    width: min(390px, 85vw);
    max-height: 75vh;
    overflow-y: auto;
    padding: 16px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 8px 24px #0003;
  }
  h2 {
    font-size: 16px;
    margin: 0 0 12px;
  }
  section {
    margin: 12px 0;
  }
  .inline-value {
    background: transparent;
    border: 1px solid transparent;
    text-align: left;
    width: 100%;
    padding: 6px 4px;
    justify-content: space-between;
    align-items: start;
    overflow-wrap: anywhere;
  }
  .inline-value:hover,
  .inline-value:focus-visible {
    background: var(--surface);
    border-color: var(--border);
  }
  .title-value {
    font-size: 18px;
    font-weight: 650;
  }
  .notes-value {
    white-space: pre-wrap;
    font-weight: 400;
  }
  .inline-editor input,
  .inline-editor textarea {
    display: block;
    width: 100%;
  }
  .inline-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  small {
    display: block;
    color: var(--muted);
    margin: 8px 0;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
