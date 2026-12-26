<script lang="ts">
  import { onMount } from 'svelte';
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
  const canWrite = $derived(role === 'reviewer' && canReview);
  onMount(() => {
    const controller = new AbortController();
    workspace = createReviewerWorkspace(
      alias,
      role,
      canReview,
      controller.signal,
      (value) => (view = value),
    );
    void workspace?.refresh();
    if (role === 'reviewer' && canReview)
      void getReviewerTaskBlocks(alias, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) blocks = result;
        })
        .catch(() => {
          blocks = undefined;
        });
    const timer = setInterval(() => void workspace?.refreshQuota(), 15000);
    return () => {
      clearInterval(timer);
      controller.abort();
      workspace = undefined;
      blocks = undefined;
    };
  });
  export function refreshAdmissions() {
    return workspace?.refreshAdmissions();
  }
</script>

<div class="reviewer-metadata">
  <span class="private-title" title={view?.metadata?.title}
    >{view?.metadata?.title || 'Untitled task'}</span
  >
  <details>
    <summary aria-label="Task information" title="Private task information"
      >ⓘ</summary
    >
    <div class="metadata-popover">
      <h2>Private task information</h2>
      {#if view?.draft}
        <form
          onsubmit={(event) => {
            event.preventDefault();
            void workspace?.save();
          }}
        >
          <label
            >Title
            <input
              value={view.draft.title}
              readonly={!canWrite}
              disabled={view.busy}
              oninput={(event) =>
                workspace?.edit({ title: event.currentTarget.value })}
            />
          </label>
          <label
            >Notes
            <textarea
              rows="5"
              value={view.draft.notes}
              readonly={!canWrite}
              disabled={view.busy}
              oninput={(event) =>
                workspace?.edit({ notes: event.currentTarget.value })}
            ></textarea>
          </label>
          <small
            >Visible to reviewers only. Changes do not create a document
            revision.</small
          >
          {#if canWrite}
            {#if view.conflict}
              <p role="status">
                Your draft is preserved. Retrying applies it over the latest
                metadata version.
              </p>
              <button
                type="button"
                disabled={view.busy}
                onclick={() => void workspace?.retry()}>Retry my draft</button
              >
            {:else}
              <button type="submit" disabled={view.busy}
                >Save task information</button
              >
            {/if}
          {:else}<p>Review only</p>{/if}
        </form>
      {:else}<p role="status">Task information has not loaded.</p>{/if}
      {#if view?.error}<p role="alert">{view.error}</p>{/if}
      <button
        type="button"
        disabled={view?.busy}
        onclick={() => void workspace?.refresh()}>Refresh information</button
      >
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
        nextCursor={view?.nextCursor}
        onMore={() => void workspace?.loadMore()}
        onReset={(id) => void workspace?.revoke(id)}
      />
      <button
        type="button"
        disabled={view?.busy}
        onclick={() => void workspace?.refreshAdmissions()}
        >Refresh admissions</button
      >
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
  label {
    display: block;
    margin-block: 8px;
  }
  input,
  textarea {
    display: block;
    width: 100%;
  }
  small {
    display: block;
    color: var(--muted);
    margin-block: 8px;
  }
  button {
    margin-block: 4px;
  }
</style>
