<script lang="ts">
  import { onDestroy } from 'svelte';
  import Dialog from '../components/Dialog.svelte';
  import EditorSettings from '../components/EditorSettings.svelte';
  import HistoryEditor from '../components/HistoryEditor.svelte';
  import HistoryIcon from '../components/HistoryIcon.svelte';
  import Shell from '../components/Shell.svelte';
  import Timeline from '../components/Timeline.svelte';
  import { editorFonts, loadEditorSettings } from '../lib/editor/live';
  import {
    languageIDs,
    languageLabel,
    loadLanguage,
  } from '../lib/editor/languages';
  import { downloadCode } from '../lib/history/code-download';
  import { buildInfo } from '../lib/build-info';
  import {
    openHistory,
    type LocalHistory,
    type LocalRun,
  } from '../lib/history/local';
  import { type ReviewNote, type ContextInterval } from '../lib/history/model';
  import { timelineBounds } from '../lib/history/timeline';
  import {
    LocalPlayback,
    type LocalPlaybackState,
  } from '../lib/history/local-playback';
  import { lastAtOrBefore, pointIndex } from '../lib/history/point-index';
  import { runStatusLabels } from '../lib/execution/model';
  import {
    defaultViewerLayout,
    loadViewerLayout,
    saveViewerLayout,
    mobileHistoryHeight,
    viewerSizeLimits,
    viewerSizes,
    type ViewerLayout,
  } from '../lib/history/viewer-layout';

  let {
    onHome = () => {},
    standalone = false,
  }: { onHome?: () => void; standalone?: boolean } = $props();
  const build = buildInfo(
    import.meta.env.VITE_APP_VERSION,
    import.meta.env.VITE_FRONTEND_BUILD_HASH,
    import.meta.env.VITE_BACKEND_BUILD_HASH,
  );
  let preferences = $state.raw(loadEditorSettings());
  let layout = $state.raw(loadViewerLayout());
  let viewportWidth = $state(innerWidth);
  let viewportHeight = $state(innerHeight);
  let workWidth = $state(0);
  let workHeight = $state(0);
  let mobile = $derived(viewportWidth < 720);
  const sizes = $derived(
    viewerSizes(layout, workWidth, mobile ? viewportHeight : workHeight),
  );
  const limits = $derived(
    viewerSizeLimits(workWidth, mobile ? viewportHeight : workHeight),
  );
  const timelineKind = $derived(
    mobile ? 'mobileTimelineHeight' : 'timelineHeight',
  );
  const timelineHeight = $derived(sizes[timelineKind]);
  let renderedTimelineHeight = $state(0);

  let fileInput: HTMLInputElement;
  let history = $state.raw<LocalHistory>();
  let filename = $state('');
  let error = $state('');
  let busy = $state(false);
  let assetsPending = $state(true);
  // Load all language and font assets before file import so the choice of
  // syntax and characters in an imported document never triggers requests.
  const syntaxes = new Map(
    languageIDs.map((language) => [
      language,
      loadLanguage(language).catch(() => []),
    ]),
  );
  const fontLoads: Promise<unknown>[] = [];
  document.fonts?.forEach((face) => {
    if (editorFonts.some((name) => face.family.replace(/["']/g, '') === name))
      fontLoads.push(face.load());
  });
  const assetsReady = Promise.allSettled([
    ...syntaxes.values(),
    ...fontLoads,
  ]).then(() => {
    assetsPending = false;
  });
  async function localSyntax(id: string) {
    return (await syntaxes.get(id)) ?? [];
  }

  let generation = 0;
  let showSettings = $state(false);
  let showVerification = $state(false);
  let tab = $state<'History' | 'Notes' | 'Summary'>('History');
  const tabs = ['History', 'Notes', 'Summary'] as const;
  let index = $state(0);
  let elapsed = $state(0);
  let lookup = $derived(history ? pointIndex(history.points) : undefined);
  let selectedItem = $state.raw<LocalHistory['items'][number]>();
  let selectedRun = $state.raw<LocalRun>();
  let selectedNote = $state<string>();
  let list = $state<HTMLDivElement>();
  let current = $derived(history?.points[index]);
  let frame = $derived(
    history &&
      (selectedRun
        ? history.documentAt(selectedRun.revision, selectedRun.start_seq)
        : current && history.documentAt(current.revision, current.event_seq)),
  );
  let last = $derived(history?.points.at(-1));
  let playbackOrigin = $state(0);
  let duration = $state(0);
  let currentRun = $derived(
    selectedRun ??
      (current &&
        history?.runs[
          lastAtOrBefore(
            history.runs,
            current.event_seq,
            (run) => run.start_seq,
          )
        ]),
  );
  let visibleResult = $derived(
    currentRun?.result &&
      (selectedRun ||
        (current && (currentRun.finished_seq ?? Infinity) <= current.event_seq))
      ? currentRun.result
      : undefined,
  );
  let noteVersions = $derived.by(() => {
    const versions = new Map<string, ReviewNote[]>();
    for (const note of history?.noteVersions ?? []) {
      const existing = versions.get(note.id);
      if (existing) existing.push(note);
      else versions.set(note.id, [note]);
    }
    return versions;
  });
  const verificationLabels = {
    verified: 'Verified',
    unsigned: 'Unsigned',
    'unknown-key': 'Unknown signing key',
    invalid: 'Invalid signature',
    unavailable: 'Verification unavailable',
  };
  let verificationStatus = $derived(
    history ? verificationLabels[history.verification.status] : '',
  );
  let speed = $state(1);
  let playing = $state(false);
  let skipPauses = $state(false);
  let playback: LocalPlayback | undefined;
  let animation: number | undefined;
  const calendar = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  const dates = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  const times = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
  const summaryLabels: Record<string, string> = {
    event_span_ms: 'Duration',
    duration_ms: 'Duration',
    interview_duration_ms: 'Interview duration',
    participant_count: 'Participants',
    revision_count: 'Revisions',
    event_count: 'Events',
    paste_count: 'Pastes · client reported',
    execution_count: 'Runs',
    completed_execution_count: 'Completed runs',
    note_count: 'Notes',
    context_interval_count: 'Context intervals',
  };

  function durationText(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const parts = [
      Math.floor(seconds / 3600),
      Math.floor(seconds / 60) % 60,
      seconds % 60,
    ];
    return (parts[0] ? parts : parts.slice(1))
      .map((part) => String(part).padStart(2, '0'))
      .join(':');
  }

  function showDate(value: string | null | undefined): string {
    return value ? dates.format(new Date(value)) : 'Unknown';
  }

  function showRange(
    start: string | null | undefined,
    end: string | null | undefined,
  ): string {
    if (!start || !end) return `${showDate(start)} – ${showDate(end)}`;
    if (calendar.format(new Date(start)) !== calendar.format(new Date(end)))
      return `${showDate(start)} – ${showDate(end)}`;
    return `${calendar.format(new Date(start))} · ${times.format(new Date(start))} – ${times.format(new Date(end))}`;
  }

  function changeTab(view: typeof tab) {
    if (tab === view) return;
    if (list) list.scrollTop = 0;
    tab = view;
  }

  function initials(name: string): string {
    return name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => Array.from(part)[0] ?? '')
      .join('')
      .toLocaleUpperCase();
  }

  function clearSelection() {
    selectedItem = undefined;
    selectedRun = undefined;
    selectedNote = undefined;
  }

  function cancelFrame() {
    if (animation !== undefined) cancelAnimationFrame(animation);
    animation = undefined;
  }

  function releasePlayback() {
    cancelFrame();
    playback = undefined;
    playing = false;
    index = 0;
    elapsed = 0;
    clearSelection();
  }

  function applyPlayback(state: LocalPlaybackState, resetSelection = false) {
    // Rendering a document is reactive to its journal index, not clock ticks.
    if (resetSelection || index !== state.index) clearSelection();
    index = state.index;
    elapsed = state.elapsed;
    playing = state.playing;
    if (!playing) cancelFrame();
    else if (animation === undefined) {
      animation = requestAnimationFrame(() => {
        animation = undefined;
        if (playback) applyPlayback(playback.advance(performance.now()));
      });
    }
  }

  function choosePoint(next: number) {
    if (playback) applyPlayback(playback.choose(next), true);
  }

  function play() {
    if (!playback) return;
    const now = performance.now();
    if (playing) applyPlayback(playback.pause(now));
    else applyPlayback(playback.play(now), true);
  }

  function playbackOptionsChanged() {
    if (playback)
      applyPlayback(playback.options(speed, skipPauses, performance.now()));
  }

  function stepRevision(direction: -1 | 1) {
    if (!lookup || !frame) return;
    const next = lookup.firstRevision(frame.revision + direction);
    if (next >= 0) choosePoint(next);
  }

  function seek(event: Event & { currentTarget: HTMLInputElement }) {
    if (playback)
      applyPlayback(playback.seek(event.currentTarget.valueAsNumber), true);
  }

  function selectRevision(
    revision: number,
    atEvent: number | undefined = undefined,
  ) {
    const matching = lookup?.atRevision(revision, atEvent) ?? -1;
    if (matching >= 0) choosePoint(matching);
  }

  function selectRun(run: LocalRun) {
    const matching = lookup?.atEvent(run.start_seq) ?? -1;
    if (matching < 0) return;
    choosePoint(matching);
    selectedRun = run;
  }

  function selectNote(note: ReviewNote) {
    selectRevision(note.revision, note.event_seq);
    selectedNote = note.id;
  }

  function selectContext(interval: ContextInterval) {
    if (!playback) return;
    const time = Date.parse(interval.started_at ?? interval.observed_at);
    applyPlayback(playback.seek(time - playbackOrigin), true);
  }

  function selectItem(item: LocalHistory['items'][number]) {
    if (item.run) {
      const at = lookup?.atEvent(item.event_seq) ?? -1;
      if (at >= 0) choosePoint(at);
      selectedRun = item.run;
    } else if (item.note) selectNote(item.note);
    else if (item.interval) selectContext(item.interval);
    else selectRevision(item.revision, item.event_seq);
    selectedItem = item;
  }

  function selected(item: LocalHistory['items'][number]): boolean {
    if (selectedItem) return item === selectedItem;
    if (selectedRun) return item.run === selectedRun;
    if (selectedNote) return item.note?.id === selectedNote;
    return Boolean(
      current &&
        item.event_seq === current.event_seq &&
        item.revision === current.revision &&
        !item.note &&
        !item.interval,
    );
  }

  $effect(() => {
    if (!history || !current || tab !== 'History') return;
    // Keep the active row visible within the list, without scrolling the page.
    const row = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row && list) {
      const bounds = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
      else if (item.bottom > bounds.bottom)
        list.scrollTop += item.bottom - bounds.bottom;
    }
  });
  onDestroy(() => {
    releasePlayback();
    generation++;
  });

  function resetViewer() {
    generation++;
    releasePlayback();
    history = undefined;
    filename = '';
    error = '';
    busy = false;
    showVerification = false;
  }

  async function load(file: File) {
    const operation = ++generation;
    releasePlayback();
    history = undefined;
    error = '';
    busy = true;
    showVerification = false;
    try {
      await assetsReady;
      if (operation !== generation) return;
      const opened = await openHistory(file);
      if (operation !== generation) return;
      filename = file.name;
      history = opened;
      tab = 'History';
      const bounds = timelineBounds(
        opened.timeline.range_start_at,
        opened.timeline.range_end_at,
        opened.notes,
        opened.intervals,
        undefined,
        undefined,
        undefined,
        opened.room.created_at ?? new Date(opened.points[0].atMs).toISOString(),
      );
      playback = new LocalPlayback(
        opened.points,
        speed,
        skipPauses,
        Number.isFinite(bounds.first + bounds.last)
          ? bounds
          : {
              first: opened.points.at(-1)!.atMs,
              last: opened.points.at(-1)!.atMs,
            },
      );
      playbackOrigin = playback.origin;
      duration = playback.duration;
      applyPlayback(playback.state, true);
    } catch (problem) {
      if (operation !== generation) return;
      error =
        problem instanceof Error
          ? problem.message
          : 'The history file could not be opened.';
    } finally {
      if (operation === generation) busy = false;
    }
  }

  function chooseFile(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void load(file);
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer?.files.length === 1)
      void load(event.dataTransfer.files[0]);
    else if (event.dataTransfer?.files.length)
      error = 'Choose one history JSON file at a time.';
  }

  function saveCode() {
    if (history && frame) downloadCode({ alias: history.alias, ...frame });
  }

  type ResizeKind = keyof ViewerLayout;
  function resize(kind: ResizeKind, value: number) {
    layout = {
      ...layout,
      [kind]: viewerSizes(
        { ...layout, [kind]: value },
        workWidth,
        mobile ? viewportHeight : workHeight,
      )[kind],
    };
    saveViewerLayout(layout);
  }

  let drag:
    | { kind: ResizeKind; origin: number; size: number; pointer: number }
    | undefined;
  function startResize(event: PointerEvent, kind: ResizeKind) {
    if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement))
      return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag = {
      kind,
      origin: kind === 'historyWidth' ? event.clientX : event.clientY,
      size:
        kind === timelineKind
          ? Math.max(renderedTimelineHeight, sizes[kind])
          : sizes[kind],
      pointer: event.pointerId,
    };
  }

  function moveResize(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const coordinate =
      drag.kind === 'historyWidth' ? event.clientX : event.clientY;
    const delta = coordinate - drag.origin;
    resize(
      drag.kind,
      drag.size + (drag.kind === 'mobileCodeHeight' ? delta : -delta),
    );
  }

  function stopResize() {
    drag = undefined;
  }

  function keyResize(event: KeyboardEvent, kind: ResizeKind) {
    let delta = 0;
    if (kind === 'historyWidth')
      delta =
        event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0;
    else
      delta =
        event.key === 'ArrowUp' ? 16 : event.key === 'ArrowDown' ? -16 : 0;
    if (kind === 'mobileCodeHeight') delta = -delta;
    if (delta || event.key === 'Home') {
      event.preventDefault();
      resize(
        kind,
        event.key === 'Home'
          ? defaultViewerLayout[kind]
          : (kind === timelineKind
              ? Math.max(renderedTimelineHeight, sizes[kind])
              : sizes[kind]) + delta,
      );
    }
  }

  function resetLayout() {
    layout = { ...defaultViewerLayout };
    saveViewerLayout(layout);
  }
</script>

<svelte:window
  bind:innerWidth={viewportWidth}
  bind:innerHeight={viewportHeight}
  ondragover={(event) => event.preventDefault()}
  ondrop={drop}
/>

<Shell
  label="History viewer"
  onHome={standalone ? resetViewer : onHome}
  homeHref={standalone ? '#' : '/'}
>
  {#snippet beforeTheme()}
    {#if history && history.verification.status !== 'unavailable'}
      <button
        type="button"
        class="ghost verification"
        class:verified={history.verification.status === 'verified'}
        class:unknown-key={history.verification.status === 'unknown-key'}
        class:invalid={history.verification.status === 'invalid'}
        aria-label={verificationStatus}
        title={history.verification.status === 'unknown-key'
          ? `${verificationStatus}: ${history.verification.reason}`
          : verificationStatus}
        onclick={() => (showVerification = true)}
      >
        <HistoryIcon kind={history.verification.status} />
        {#if history.verification.status === 'invalid'}<span
            >Invalid signature</span
          >{/if}
      </button>
    {/if}
    <button
      class="ghost editor-settings"
      type="button"
      aria-label="Editor settings"
      title="Editor settings"
      onclick={() => (showSettings = true)}
      ><HistoryIcon kind="settings" /><span>Editor</span></button
    >
  {/snippet}

  <input
    type="file"
    accept=".json,application/json"
    hidden
    bind:this={fileInput}
    onchange={chooseFile}
  />
  {#if !history || !frame}
    <main class="open-screen">
      <section class="open-card">
        <h1>Open a history file</h1>
        <p>
          Review a PotamPad session on this device. Your file stays in the
          browser.
        </p>
        <div class="drop-zone">
          <p>Drop a potampad-history JSON here</p>
          <button
            type="button"
            class="primary"
            disabled={assetsPending || busy}
            onclick={() => fileInput?.click()}>Choose JSON file</button
          >
        </div>
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        {#if assetsPending}<p role="status">
            Preparing viewer…
          </p>{:else if busy}<p role="status">Opening history…</p>{/if}
      </section>
      <footer class="viewer-footer open-footer">
        <a
          href="https://github.com/AlekseyLobanov/potampad"
          target="_blank"
          rel="noopener noreferrer">{build.label}</a
        >
      </footer>
    </main>
  {:else}
    <main class="viewer" class:mobile>
      <header class="room-summary">
        <div>
          <h1>{history.alias}</h1>
          {#if history.room.started_at}<p title="Interview dates">
              {showRange(history.room.started_at, history.room.closed_at)}
            </p>
          {:else if history.summary.event_count && last}<p>
              Events · {showRange(
                new Date(history.points[0].atMs).toISOString(),
                new Date(last.atMs).toISOString(),
              )}
            </p>
          {:else}<p>Unknown event dates</p>{/if}
        </div>
        <span class="badge"
          >{history.status === 'closed'
            ? 'Closed'
            : history.status === 'archived'
              ? 'Archived'
              : 'Snapshot'}</span
        >
        <div class="people">
          {#each history.participants as person (person.id)}
            <span
              class="person"
              title={person.initial_display_name === person.display_name_at_cut
                ? undefined
                : `Initially ${person.initial_display_name}`}
              ><span class="avatar">{initials(person.display_name_at_cut)}</span
              >{person.display_name_at_cut}</span
            >
          {/each}
        </div>
      </header>
      <div
        class="workspace"
        bind:clientWidth={workWidth}
        bind:clientHeight={workHeight}
        style:--history-width={`${sizes.historyWidth}px`}
        style:--timeline-height={`${timelineHeight}px`}
        style:--mobile-code-height={`${sizes.mobileCodeHeight}px`}
        style:--mobile-history-height={`${mobileHistoryHeight + defaultViewerLayout.mobileTimelineHeight - sizes.mobileTimelineHeight}px`}
      >
        <div class="panes">
          <section class="card code-card" aria-label="Code">
            <header class="card-head code-head">
              <HistoryIcon kind="code" />
              <strong>{languageLabel(frame.language)}</strong>
              <span class="badge"
                >r{frame.revision} / {last?.revision ?? frame.revision}</span
              >
              <span class="author" title="Revision author">{frame.author}</span>
              <button type="button" class="ghost save-code" onclick={saveCode}
                ><HistoryIcon kind="download" /> Save code</button
              >
            </header>
            <HistoryEditor
              document={frame}
              {preferences}
              busy={false}
              syntaxLoader={localSyntax}
            />
            <div class="output" aria-label="Output">
              <div class="output-head">
                <strong>Output</strong>
                {#if currentRun}
                  <span
                    class:completed={visibleResult?.status === 'completed'}
                    class:error={visibleResult?.status === 'error'}
                    >{visibleResult
                      ? runStatusLabels[visibleResult.status]
                      : 'Running'}</span
                  >
                  <span
                    >r{currentRun.revision}{visibleResult?.duration_ms !==
                      null && visibleResult?.duration_ms !== undefined
                      ? ` · ${visibleResult.duration_ms} ms`
                      : ''}</span
                  >
                {:else}<span>No runs yet</span>{/if}
              </div>
              {#if visibleResult?.stdout}<pre
                  aria-label="Standard output">{visibleResult.stdout}</pre>{/if}
              {#if visibleResult?.stderr}<pre
                  class="error"
                  aria-label="Standard error">{visibleResult.stderr}</pre>{/if}
            </div>
          </section>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (A focusable separator exposes keyboard resizing.) -->
          <div
            class="splitter"
            class:vertical={!mobile}
            role="separator"
            aria-label="Resize code and history panels"
            aria-orientation={mobile ? 'horizontal' : 'vertical'}
            aria-valuenow={mobile ? sizes.mobileCodeHeight : sizes.historyWidth}
            aria-valuemin={mobile
              ? limits.mobileCodeHeight.min
              : limits.historyWidth.min}
            aria-valuemax={mobile
              ? limits.mobileCodeHeight.max
              : limits.historyWidth.max}
            tabindex="0"
            onpointerdown={(event) =>
              startResize(event, mobile ? 'mobileCodeHeight' : 'historyWidth')}
            onpointermove={moveResize}
            onpointerup={stopResize}
            onpointercancel={stopResize}
            onlostpointercapture={stopResize}
            onkeydown={(event) =>
              keyResize(event, mobile ? 'mobileCodeHeight' : 'historyWidth')}
            ondblclick={() =>
              resize(
                mobile ? 'mobileCodeHeight' : 'historyWidth',
                mobile
                  ? defaultViewerLayout.mobileCodeHeight
                  : defaultViewerLayout.historyWidth,
              )}
          ></div>
          <section class="card history-card" aria-label="History details">
            <div class="card-head tabs" role="group" aria-label="History views">
              {#each tabs as view (view)}<button
                  type="button"
                  class="ghost"
                  aria-pressed={tab === view}
                  onclick={() => changeTab(view)}>{view}</button
                >{/each}
            </div>
            <div class="history-list" bind:this={list}>
              {#if tab === 'History'}
                {#each history.items as item}
                  <button
                    type="button"
                    class="history-row"
                    aria-pressed={selected(item)}
                    onclick={() => selectItem(item)}
                  >
                    <span
                      class="event-icon"
                      class:run-icon={item.run}
                      class:run-error={item.run?.status === 'error'}
                      class:paste-icon={item.label === 'Pasted content'}
                      class:note-icon={item.note}
                      ><HistoryIcon
                        kind={item.run
                          ? 'run'
                          : item.note
                            ? 'note'
                            : item.interval
                              ? 'clock'
                              : item.label === 'Pasted content'
                                ? 'paste'
                                : item.label === 'Typing' ||
                                    item.label === 'Edit'
                                  ? 'edit-note'
                                  : item.label.startsWith('Room ')
                                    ? 'room'
                                    : 'code'}
                      /></span
                    >
                    <span class="event-copy"
                      ><strong>{item.label}</strong><small
                        >{item.author}{item.detail
                          ? ` · ${item.detail}`
                          : ''}{item.run?.result?.duration_ms === null ||
                        item.run?.result?.duration_ms === undefined
                          ? ''
                          : ` · ${item.run.result.duration_ms} ms`}</small
                      ></span
                    >
                    <time datetime={new Date(item.atMs).toISOString()}
                      >{times.format(item.atMs)}</time
                    >
                  </button>
                {:else}<p class="empty">No recorded events.</p>{/each}
              {:else if tab === 'Notes'}
                {#each history.notes as note (note.id)}
                  {@const versions = noteVersions.get(note.id) ?? []}
                  <article class="note-card">
                    <button
                      class="note-link"
                      type="button"
                      onclick={() => selectNote(note)}
                      aria-pressed={selectedNote === note.id}
                      ><strong>{note.author_name}</strong><span
                        >r{note.revision} · {showDate(note.anchor_at)}</span
                      >
                      <p>{note.text}</p></button
                    >
                    {#if versions.length}<details>
                        <summary>Versions ({versions.length})</summary>
                        {#each versions as version (version.review_seq)}
                          <button
                            class="version"
                            type="button"
                            onclick={() => selectNote(version)}
                            ><strong
                              >Version {version.version} · {version.editor_name}</strong
                            ><small>{showDate(version.recorded_at)}</small>
                            <p>{version.text}</p></button
                          >
                        {/each}
                      </details>{/if}
                  </article>
                {:else}<p class="empty">No reviewer notes.</p>{/each}
              {:else}
                <dl class="summary">
                  {#each Object.entries(summaryLabels) as [key, label] (key)}
                    {#if Object.prototype.hasOwnProperty.call(history.summary, key)}<div
                      >
                        <dt>{label}</dt>
                        <dd>
                          {history.summary[key] === null
                            ? 'Unknown'
                            : key.endsWith('_ms')
                              ? durationText(history.summary[key]!)
                              : history.summary[key]?.toLocaleString()}
                        </dd>
                      </div>{/if}
                  {/each}
                  <div>
                    <dt>Room created</dt>
                    <dd>{showDate(history.room.created_at)}</dd>
                  </div>
                  <div>
                    <dt>Interview started</dt>
                    <dd>{showDate(history.room.started_at)}</dd>
                  </div>
                  <div>
                    <dt>Room closed</dt>
                    <dd>{showDate(history.room.closed_at)}</dd>
                  </div>
                  <div>
                    <dt>Exported</dt>
                    <dd>{showDate(history.exportedAt)}</dd>
                  </div>
                </dl>
              {/if}
            </div>
          </section>
        </div>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (Keyboard-enabled separator.) -->
        <div
          class="splitter"
          role="separator"
          tabindex="0"
          aria-label="Resize timeline"
          aria-orientation="horizontal"
          aria-valuenow={Math.max(timelineHeight, renderedTimelineHeight)}
          aria-valuemin={limits[timelineKind].min}
          aria-valuemax={Math.max(
            limits[timelineKind].max,
            renderedTimelineHeight,
          )}
          onpointerdown={(event) => startResize(event, timelineKind)}
          onpointermove={moveResize}
          onpointerup={stopResize}
          onpointercancel={stopResize}
          onlostpointercapture={stopResize}
          onkeydown={(event) => keyResize(event, timelineKind)}
          ondblclick={() =>
            resize(timelineKind, defaultViewerLayout[timelineKind])}
        ></div>
        <section
          class="card timeline-card"
          aria-label="Playback"
          bind:offsetHeight={renderedTimelineHeight}
        >
          <Timeline
            data={history.timeline}
            fill={true}
            timeOrigin={history.points[0].atMs}
            createdAt={history.room.created_at ??
              new Date(history.points[0].atMs).toISOString()}
            runs={history.runs}
            notes={history.notes}
            changes={history.changes}
            intervals={history.intervals}
            {selectRun}
            {selectContext}
            select={selectRevision}
            revision={frame.revision}
            showSeek={false}
            selectedAt={playbackOrigin + elapsed}
            showDuration={false}
          />
          <div class="player">
            <input
              type="range"
              aria-label="Playback time"
              min="0"
              max={Math.max(1, duration)}
              value={Math.floor(elapsed)}
              step="1"
              oninput={seek}
              aria-valuetext={`${durationText(elapsed)} / ${durationText(duration)}`}
              disabled={!duration}
            />
            <div class="player-controls">
              <button
                type="button"
                class="ghost icon-button"
                aria-label="Previous revision"
                title="Previous revision"
                disabled={frame.revision === 0}
                onclick={() => stepRevision(-1)}
                ><HistoryIcon kind="previous" /></button
              >
              <button
                type="button"
                class="primary play-button"
                aria-label={playing ? 'Pause' : 'Play'}
                title={playing ? 'Pause' : 'Play'}
                onclick={play}
                ><HistoryIcon kind={playing ? 'pause' : 'play'} /></button
              >
              <button
                type="button"
                class="ghost icon-button"
                aria-label="Next revision"
                title="Next revision"
                disabled={frame.revision >= (last?.revision ?? frame.revision)}
                onclick={() => stepRevision(1)}
                ><HistoryIcon kind="next" /></button
              >
              <time>{durationText(elapsed)} / {durationText(duration)}</time>
              <select
                aria-label="Playback speed"
                bind:value={speed}
                onchange={playbackOptionsChanged}
              >
                {#each [1, 2, 5, 10, 30] as rate (rate)}<option value={rate}
                    >{rate}×</option
                  >{/each}
              </select>
              <label class="skip-pauses"
                ><input
                  type="checkbox"
                  bind:checked={skipPauses}
                  onchange={playbackOptionsChanged}
                /> Skip long pauses</label
              >
              <details class="play-options">
                <summary title="Layout settings" aria-label="Layout settings"
                  ><HistoryIcon kind="settings" /></summary
                >
                <div>
                  <button type="button" onclick={resetLayout}
                    >Reset layout</button
                  >
                </div>
              </details>
              <button
                type="button"
                class="ghost"
                onclick={() => choosePoint(history!.points.length - 1)}
                >Final</button
              >
            </div>
          </div>
        </section>
      </div>
      <footer class="viewer-footer">
        <button
          type="button"
          class="filename"
          title={`Open another history file · ${filename}`}
          aria-label="Open another history file"
          disabled={assetsPending || busy}
          onclick={() => fileInput?.click()}>{filename}</button
        >
        <a
          href="https://github.com/AlekseyLobanov/potampad"
          target="_blank"
          rel="noopener noreferrer">{build.label}</a
        >
      </footer>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
    </main>
  {/if}
  {#if showSettings}<EditorSettings
      {preferences}
      onSave={(value) => (preferences = value)}
      onClose={() => (showSettings = false)}
    />{/if}
  {#if showVerification && history}<Dialog
      title="File verification"
      onClose={() => (showVerification = false)}
    >
      <div class="verification-content">
        <strong>{verificationStatus}</strong>
        <p>{history.verification.reason}</p>
        {#if history.verification.algorithm}<strong>Algorithm</strong>
          <p>{history.verification.algorithm}</p>{/if}
        {#if history.verification.digest}<strong>Digest</strong>
          <p><code>{history.verification.digest}</code></p>{/if}
        <div class="dialog-actions">
          <button type="button" onclick={() => (showVerification = false)}
            >Close</button
          >
        </div>
      </div>
    </Dialog>{/if}
</Shell>

<style>
  .verification,
  .editor-settings {
    white-space: nowrap;
  }
  .verification {
    color: var(--muted);
  }
  .verification.verified {
    color: var(--live);
  }
  .verification.unknown-key {
    color: var(--warn);
  }
  .verification.invalid {
    color: var(--danger);
    background: var(--danger-bg);
  }
  .verification :global(svg),
  .editor-settings :global(svg) {
    width: 19px;
    height: 19px;
  }
  .verification-content code {
    overflow-wrap: anywhere;
    font-size: 12px;
  }
  .open-screen {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 9vh 20px 12px;
    display: flex;
    flex-direction: column;
  }
  .open-footer {
    justify-content: flex-end;
    margin-top: auto;
    padding-top: 20px;
  }
  .open-card {
    max-width: 560px;
    width: 100%;
    box-sizing: border-box;
    margin: 0 auto;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 30px;
  }
  .open-card h1 {
    margin: 0 0 14px;
    font-size: 26px;
    letter-spacing: -0.5px;
  }
  .open-card p {
    margin: 0 0 22px;
    color: var(--muted);
    line-height: 1.5;
  }
  .drop-zone {
    border: 1px dashed var(--field-border);
    border-radius: var(--radius);
    background: var(--panel);
    text-align: center;
    padding: 30px 12px 35px;
  }
  .drop-zone p {
    color: var(--text);
    margin-bottom: 10px;
  }
  .open-card .error {
    color: var(--danger);
    margin: 15px 0 0;
  }
  .viewer {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 18px 27px 12px;
    gap: 14px;
    overflow: auto;
  }
  .room-summary {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
    flex-wrap: wrap;
  }
  .room-summary h1 {
    font-size: 20px;
    letter-spacing: -0.4px;
    margin: 0 0 4px;
    overflow-wrap: anywhere;
  }
  .room-summary p {
    color: var(--muted);
    font-size: 12px;
    margin: 0;
  }
  .badge {
    flex: none;
    background: var(--accent-soft);
    color: var(--accent);
    padding: 5px 8px;
    border-radius: 4px;
    font-size: 12px;
    font-weight: 650;
  }
  .people {
    display: flex;
    gap: 12px;
    margin-left: auto;
    align-items: center;
    flex-wrap: wrap;
  }
  .person {
    display: flex;
    gap: 6px;
    align-items: center;
    font-size: 13px;
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .avatar {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    flex: none;
    border-radius: 100%;
    color: var(--accent);
    background: var(--accent-soft);
    font: 650 12px var(--font);
  }
  .person:nth-child(2n) .avatar {
    color: var(--live);
    background: color-mix(in srgb, var(--live) 12%, var(--surface));
  }
  .workspace {
    flex: 1;
    min-height: 430px;
    display: flex;
    flex-direction: column;
  }
  .panes {
    display: flex;
    flex: 1;
    min-height: 220px;
  }
  .card {
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    min-width: 0;
    min-height: 0;
  }
  .code-card {
    display: flex;
    flex: 1;
    flex-direction: column;
    overflow: hidden;
  }
  .history-card {
    display: flex;
    flex-direction: column;
    width: var(--history-width);
    flex: none;
    overflow: hidden;
  }
  .card-head {
    min-height: 46px;
    padding: 5px 15px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    flex: none;
  }
  .code-head .author {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .save-code {
    margin-left: auto;
    white-space: nowrap;
  }
  .output {
    border-top: 1px solid var(--border);
    background: var(--panel);
    max-height: 25%;
    overflow: auto;
    flex: none;
    min-height: 43px;
    padding: 11px 18px;
  }
  .output-head {
    display: flex;
    align-items: baseline;
    gap: 9px;
    color: var(--muted);
    font-size: 12px;
  }
  .output-head strong {
    font-weight: 500;
    color: var(--text);
  }
  .output pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: 13px/1.5 var(--mono);
    margin: 9px 0 0;
  }
  .completed {
    color: var(--live);
  }
  .error {
    color: var(--danger);
  }
  .tabs {
    gap: 0;
    padding: 0 8px;
    justify-content: space-between;
  }
  .tabs button {
    flex: 1;
    align-self: stretch;
    border: 0;
    border-radius: 0;
    color: var(--muted);
    font-size: 13px;
    border-bottom: 2px solid transparent;
  }
  .tabs button[aria-pressed='true'] {
    color: var(--accent);
    border-bottom-color: var(--accent);
    font-weight: 700;
  }
  .history-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 8px 6px;
  }
  .history-row {
    display: flex;
    text-align: left;
    width: 100%;
    border: 0;
    min-height: 53px;
    padding: 8px 9px;
    gap: 10px;
    background: transparent;
    align-items: flex-start;
  }
  .history-row:hover {
    background: var(--panel);
  }
  .history-row[aria-pressed='true'] {
    background: var(--accent-soft);
  }
  .event-icon {
    width: 31px;
    height: 31px;
    display: grid;
    place-items: center;
    border-radius: 8px;
    color: var(--accent);
    background: var(--panel);
    flex: none;
  }
  .event-icon.run-icon {
    color: var(--live);
  }
  .event-icon.run-error {
    color: var(--danger);
  }
  .event-icon.paste-icon {
    color: var(--warn);
  }
  .event-icon.note-icon {
    color: var(--syntax-keyword);
  }
  .event-copy {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: 13px;
  }
  .event-copy small {
    color: var(--muted);
    font-size: 12px;
    font-weight: 400;
    display: block;
    margin-top: 3px;
  }
  .history-row time {
    color: var(--muted);
    font: 10px var(--mono);
    margin-top: 4px;
    flex: none;
  }
  .empty {
    color: var(--muted);
    padding: 12px;
  }
  .note-card {
    padding: 10px;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
  }
  .note-link,
  .version {
    display: block;
    width: 100%;
    text-align: left;
    border: 0;
    background: none;
  }
  .note-link[aria-pressed='true'] {
    background: var(--accent-soft);
  }
  .note-link span,
  .version small {
    display: block;
    color: var(--muted);
    font-size: 12px;
    font-weight: 400;
    margin: 4px 0;
  }
  .note-link p,
  .version p {
    white-space: pre-wrap;
    font-weight: 400;
    margin: 8px 0;
  }
  .note-card summary {
    cursor: pointer;
    color: var(--muted);
    font-size: 12px;
  }
  .summary {
    margin: 0 12px;
    font-size: 13px;
  }
  .summary div {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 0;
    border-bottom: 1px solid var(--border);
  }
  .summary dd {
    margin: 0;
    text-align: right;
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .splitter {
    height: 14px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: row-resize;
    touch-action: none;
  }
  .splitter.vertical {
    width: 14px;
    height: auto;
    cursor: col-resize;
  }
  .splitter::after {
    content: '';
    width: 52px;
    height: 4px;
    border-radius: 4px;
    background: var(--field-border);
    opacity: 0.7;
  }
  .splitter.vertical::after {
    width: 4px;
    height: 52px;
  }
  .splitter:hover::after,
  .splitter:focus-visible::after {
    background: var(--accent);
    opacity: 1;
  }
  .timeline-card {
    height: var(--timeline-height);
    min-height: min-content;
    flex: none;
    display: flex;
    flex-direction: column;
  }
  .timeline-card :global(.timeline) {
    flex: 1;
    border-radius: 12px 12px 0 0;
    border: none;
    min-height: min-content;
  }
  .player {
    padding: 0 15px 6px;
    flex: none;
  }
  .player > input {
    display: block;
    width: calc(100% - 32px);
    margin: 0 16px;
    height: 15px;
    accent-color: var(--accent);
  }
  .player-controls {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .player-controls time {
    font: 12px var(--mono);
    white-space: nowrap;
  }
  .player-controls select {
    padding: 5px 8px;
    font-size: 12px;
  }
  .player-controls button {
    min-height: 31px;
  }
  .play-button {
    width: 35px;
    height: 35px;
    padding: 6px;
    border-radius: 50%;
  }
  .play-options {
    margin-left: auto;
    position: relative;
  }
  .play-options summary {
    list-style: none;
    padding: 7px;
    cursor: pointer;
  }
  .play-options summary::-webkit-details-marker {
    display: none;
  }
  .play-options div {
    position: absolute;
    z-index: 3;
    right: 0;
    bottom: calc(100% + 5px);
    display: grid;
    gap: 8px;
    padding: 12px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    white-space: nowrap;
  }
  .skip-pauses {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    white-space: nowrap;
  }
  .viewer-footer {
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--muted);
    font-size: 12px;
    min-width: 0;
  }
  .filename {
    margin-right: auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: none;
    border: 0;
    padding: 0;
    color: var(--muted);
    font: inherit;
    cursor: pointer;
    text-align: left;
  }
  .filename:hover {
    text-decoration: underline;
  }
  .viewer-footer a {
    color: var(--muted);
    white-space: nowrap;
  }
  @media (max-width: 719px) {
    .viewer {
      padding: 10px;
      gap: 12px;
    }
    .room-summary {
      gap: 6px;
    }
    .people {
      flex-basis: 100%;
      margin-left: 0;
    }
    .workspace {
      flex: none;
    }
    .panes {
      flex-direction: column;
    }
    .code-card {
      height: var(--mobile-code-height);
      flex: none;
    }
    .history-card {
      width: 100%;
      height: var(--mobile-history-height);
    }
    .code-head {
      padding: 5px 8px;
    }
    .code-head .author {
      display: none;
    }
    .player {
      padding-inline: 5px;
    }
    .player-controls {
      gap: 3px;
      flex-wrap: wrap;
    }
    .skip-pauses {
      font-size: 11px;
    }
    .player-controls time {
      font-size: 11px;
    }
    .player-controls .icon-button {
      width: 28px;
    }
    .viewer-footer {
      flex-wrap: wrap;
    }
    .editor-settings span {
      display: none;
    }
    .open-card {
      padding: 20px;
    }
    .verification.invalid span {
      font-size: 11px;
      white-space: normal;
    }
    :global(.top:has(.editor-settings)) {
      padding-inline: 8px;
      gap: 4px;
    }
    :global(.top:has(.editor-settings) .roomname),
    :global(.top:has(.editor-settings) .crumb) {
      display: none;
    }
  }
</style>
