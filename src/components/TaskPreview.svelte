<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    LocalTaskRun,
    previewDenied,
    readTaskPreview,
    type TaskPreview,
  } from '../lib/task-preview';
  import type { RunResult } from '../lib/execution/sandbox';

  let {
    alias,
    grant,
    initial,
    onExit,
    onEnter,
    onDenied,
  }: {
    alias: string;
    grant: string;
    initial: TaskPreview;
    onExit: () => void;
    onEnter: () => void;
    onDenied: () => void;
  } = $props();
  let snapshot = $state.raw<TaskPreview | undefined>(untrack(() => initial));
  let code = $state(untrack(() => initial.document.text));
  let running = $state(false);
  let error = $state('');
  let result = $state.raw<RunResult>();
  const life = new AbortController();
  const runner = untrack(() => new LocalTaskRun(alias, grant));
  let generation = 0;
  let invalid = $state(false);

  function denied() {
    generation++;
    runner.dispose();
    code = '';
    result = undefined;
    snapshot = undefined;
    invalid = true;
    onDenied();
  }
  function stop() {
    generation++;
    runner.stop();
    running = false;
  }
  async function check(reset = false) {
    try {
      const latest = await readTaskPreview(alias, grant, life.signal);
      if (life.signal.aborted || invalid) return;
      if (reset) {
        stop();
        snapshot = latest;
        code = latest.document.text;
        result = undefined;
        error = '';
      } else if (JSON.stringify(latest) !== JSON.stringify(snapshot)) {
        stop();
        error = 'Task or files changed. Reset to load the latest task.';
      }
    } catch (e) {
      if (life.signal.aborted) return;
      if (previewDenied(e)) denied();
      else error = 'Could not check task access. Try again.';
    }
  }
  async function run() {
    if (running || invalid || !snapshot) return;
    const attempt = ++generation;
    running = true;
    error = '';
    result = undefined;
    try {
      const output = await runner.run(code, snapshot);
      if (attempt === generation) result = output;
    } catch (e) {
      if (attempt !== generation) return;
      if (previewDenied(e)) denied();
      else error = e instanceof Error ? e.message : 'Local run failed.';
    } finally {
      if (attempt === generation) running = false;
    }
  }
  onMount(() => {
    const interval = window.setInterval(() => void check(), 15_000);
    const visible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      generation++;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', visible);
      life.abort();
      runner.dispose();
      code = '';
      result = undefined;
    };
  });
</script>

<main class="preview">
  <header>
    <h1>Test task</h1>
    <p>Local test · changes are discarded</p>
  </header>
  {#if invalid || !snapshot}
    <p role="alert">Task access is no longer available.</p>
    <button onclick={onExit}>Leave test</button>
  {:else}
    <div class="controls">
      <strong>{snapshot.document.language}</strong>
      <span class="spacer"></span>
      <button
        class="primary"
        disabled={running || !snapshot.execution_enabled}
        onclick={() => void run()}>Run</button
      >
      <button disabled={!running} onclick={stop}>Stop</button>
      <button onclick={() => void check(true)}>Reset</button>
      <button onclick={onEnter}>Enter live room</button>
      <button onclick={onExit}>Leave test</button>
    </div>
    {#if !snapshot.execution_enabled}<p>
        Code execution is unavailable for this task.
      </p>{/if}
    <label
      >Solution<textarea spellcheck="false" bind:value={code}></textarea></label
    >
    {#if snapshot.prelude}<details>
        <summary>Prelude (private)</summary>
        <pre>{snapshot.prelude}</pre>
      </details>{/if}
    {#if snapshot.postlude}<details>
        <summary>Postlude (private)</summary>
        <pre>{snapshot.postlude}</pre>
      </details>{/if}
    {#if snapshot.files.length}<p>
        Files: {snapshot.files.map((file) => file.name).join(', ')}
      </p>{/if}
    {#if running}<p role="status">Running locally…</p>{/if}
    {#if error}<p role="alert" class="error">{error}</p>{/if}
    {#if result}
      <section aria-label="Run output">
        <h2>{result.status}</h2>
        <pre>{result.stdout}</pre>
        <pre>{result.stderr}</pre>
      </section>
    {/if}
  {/if}
</main>

<style>
  .preview {
    flex: 1;
    overflow: auto;
    padding: 1.5rem;
    max-width: 100%;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    margin-bottom: 1rem;
  }
  label {
    display: grid;
    gap: 0.5rem;
  }
  textarea {
    min-height: 16rem;
    resize: vertical;
    width: 100%;
    font-family: monospace;
    background: var(--surface);
    color: var(--text);
    padding: 1rem;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
