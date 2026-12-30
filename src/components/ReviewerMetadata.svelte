<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Participants from './Participants.svelte';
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
    onSaved,
    onEditing,
    onAccessLost,
  }: {
    alias: string;
    role: Session['role'];
    canReview: boolean;
    onSaved?: () => void;
    onEditing?: () => void;
    onAccessLost?: () => void;
  } = $props();
  let workspace: ReviewerWorkspace | undefined;
  let view = $state.raw<ReviewerWorkspaceState>();
  let editing = $state<'title' | 'notes'>();
  let editorContainer = $state<HTMLDivElement>();
  let titleButton = $state<HTMLButtonElement>();
  let notesButton = $state<HTMLButtonElement>();
  let details = $state<HTMLDetailsElement>();
  let saving = false;
  let beginGeneration = 0;
  let anchor = $state<HTMLElement>();
  let panelLeft = $state(8);
  let panelTop = $state(8);
  let pendingSave: Promise<void> | undefined;
  let dismissGeneration = 0;
  const canWrite = $derived(role === 'reviewer' && canReview);
  const lifetime = new AbortController();

  function refresh() {
    void workspace?.refresh();
  }
  function positionPanel() {
    if (!details?.open || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(390, window.innerWidth - 16);
    panelLeft = Math.max(
      8,
      Math.min(rect.right - width, window.innerWidth - width - 8),
    );
    panelTop = Math.max(8, Math.min(rect.bottom, window.innerHeight - 80));
  }
  onMount(() => {
    workspace = createReviewerWorkspace(
      alias,
      role,
      canReview,
      lifetime.signal,
      (value) => {
        view = value;
        if (value.accessLost) {
          editing = undefined;
          onAccessLost?.();
        }
        void tick().then(positionPanel);
      },
    );
    refresh();
    const observer = new ResizeObserver(positionPanel);
    if (anchor) observer.observe(anchor);
    if (details?.parentElement?.parentElement)
      observer.observe(details.parentElement.parentElement);
    window.addEventListener('resize', positionPanel);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 15000);
    const visible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', visible);
    const outside = (event: PointerEvent) => {
      if (!details?.open || !(event.target instanceof Node)) return;
      const attempt = ++dismissGeneration;
      const dismiss = !details.contains(event.target);
      if (
        editing &&
        editorContainer &&
        !editorContainer.contains(event.target)
      ) {
        void save(false).then(() => {
          if (dismiss && attempt === dismissGeneration && !editing && details)
            details.open = false;
        });
      } else if (dismiss && !editing) details.open = false;
    };
    document.addEventListener('pointerdown', outside, true);
    return () => {
      window.clearInterval(timer);
      observer.disconnect();
      window.removeEventListener('resize', positionPanel);
      document.removeEventListener('visibilitychange', visible);
      document.removeEventListener('pointerdown', outside, true);
      lifetime.abort();
      workspace = undefined;
    };
  });
  export function refreshAdmissions() {
    refresh();
  }
  async function begin(field: 'title' | 'notes') {
    if (!canWrite || !view?.draft || view.accessLost || editing === field)
      return;
    const attempt = ++beginGeneration;
    if (pendingSave) await pendingSave;
    else if (editing) await save(false);
    if (
      attempt !== beginGeneration ||
      editing ||
      view?.busy ||
      view?.accessLost ||
      !view?.draft
    )
      return;
    workspace?.edit({});
    editing = field;
    onEditing?.();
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
    const version = view?.metadata?.version;
    saving = true;
    pendingSave = (async () => {
      await workspace?.save();
      if (!view?.error && !view?.conflict && !view?.accessLost) {
        editing = undefined;
        if (view?.metadata?.version !== version) onSaved?.();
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
    if (!view?.metadata) refresh();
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
    const version = view.metadata?.version;
    await workspace?.retry(view.conflictVersion);
    saving = false;
    if (!view?.error && !view?.conflict && !view?.accessLost) {
      editing = undefined;
      if (view?.metadata?.version !== version) onSaved?.();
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
  async function toggleInformation(event: MouseEvent) {
    if (!details?.open || (!editing && !pendingSave)) return;
    event.preventDefault();
    const attempt = ++dismissGeneration;
    await save(false);
    if (attempt === dismissGeneration && !editing && details)
      details.open = false;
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
      {#if view.conflictVersion !== undefined}
        <p role="status">
          Current saved {field}: {view.metadata?.[field] || 'Empty'}
        </p>
        <button type="button" disabled={view.busy} onclick={cancel}
          >Use saved value</button
        >
        <button type="button" disabled={view.busy} onclick={() => void retry()}
          >Retry my draft</button
        >
      {:else}
        <p role="alert">Current saved value is unavailable. {view.error}</p>
        <button type="button" disabled={view.busy} onclick={() => void retry()}
          >Load current value</button
        >
      {/if}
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
      if (details?.open) {
        positionPanel();
        refresh();
      }
    }}
  >
    <summary
      bind:this={anchor}
      onclick={(event) => void toggleInformation(event)}
      aria-label="Task information"
      title="Private task information">ⓘ</summary
    >
    <div
      class="metadata-popover"
      style:left={`${panelLeft}px`}
      style:top={`${panelTop}px`}
      style:max-height={`calc(100vh - ${panelTop + 8}px)`}
    >
      {#if view?.metadata}
        {#if view.conflict && view.conflictVersion === undefined}<p
            role="status"
          >
            Last loaded values may be outdated.
          </p>{/if}
        <section>
          <small>Title</small>
          {#if editing === 'title'}
            {@render fieldEditor('title')}
          {:else if canWrite}
            <button
              type="button"
              bind:this={titleButton}
              class="title-value inline-value"
              aria-label={view.metadata.title ? 'Edit title' : 'Add task title'}
              onclick={() => void begin('title')}
              >{view.metadata.title || 'Add task title'}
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
        <small>Visible to reviewers only.</small>
        {#if view.busy}<p role="status">Saving…</p>{/if}
      {:else}<p role="status">
          {view?.error || 'Loading task information…'}
        </p>{/if}
      {#if view?.error && !editing && view.metadata}<p role="alert">
          {view.error}
        </p>{/if}
      {#if view?.blocks?.prelude}<details>
          <summary>Prelude (private)</summary>
          <pre>{view.blocks.prelude}</pre>
        </details>{/if}
      {#if view?.blocks?.postlude}<details>
          <summary>Postlude (private)</summary>
          <pre>{view.blocks.postlude}</pre>
        </details>{/if}
      {#if !view?.accessLost}<Participants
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
        />{/if}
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
    position: fixed;
    z-index: 20;
    width: min(390px, calc(100vw - 16px));
    overflow-wrap: anywhere;
    overflow-y: auto;
    padding: 16px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 8px 24px #0003;
  }
  section {
    margin: 0 0 12px;
  }
  .inline-value {
    background: transparent;
    border: 1px solid transparent;
    text-align: left;
    width: 100%;
    white-space: normal;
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
