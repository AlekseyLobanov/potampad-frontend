<script lang="ts">
  import { copyText } from '../lib/clipboard';
  import { onMount, tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import Dialog from '../components/Dialog.svelte';
  import Editor from '../components/Editor.svelte';
  import HistoryEditor from '../components/HistoryEditor.svelte';
  import Participants from '../components/Participants.svelte';
  import ReviewerMetadata from '../components/ReviewerMetadata.svelte';
  import TaskPreviewPanel from '../components/TaskPreview.svelte';
  import { reviewerEntryChoice } from '../lib/task-preview';
  import Timeline from '../components/Timeline.svelte';
  import type { ReviewStatus, TimelineData } from '../lib/history/timeline';
  import { isFinalReview } from '../lib/history/review-state';
  import ReviewPanel from '../components/ReviewPanel.svelte';
  import ReviewerAccess from '../components/ReviewerAccess.svelte';
  import RoomMenu from '../components/RoomMenu.svelte';
  import RunControls from '../components/RunControls.svelte';
  import RunOutput from '../components/RunOutput.svelte';
  import RuntimePreload from '../components/RuntimePreload.svelte';
  import ExamClock from '../components/ExamClock.svelte';
  import {
    ExamClock as ServerClock,
    openingRemainingMs,
    countdownText,
    localDeadline,
  } from '../lib/exam-clock';
  import { createEntry } from '../lib/entry';
  import type { Availability } from '../lib/contracts';
  import type { EntryPreparation } from '../lib/entry';
  import { executionAPI } from '../lib/execution/api';
  import {
    ExecutionController,
    markExecutionTiming,
  } from '../lib/execution/controller';
  import {
    initialExecution,
    reduceExecution,
    suppliedPreloadPolicy,
    executionWindowAllows,
    type OutputMode,
  } from '../lib/execution/model';
  import Shell from '../components/Shell.svelte';
  import SourceLink from '../components/SourceLink.svelte';
  import {
    rememberDisplayName,
    savedDisplayName,
  } from '../lib/browser-profile';
  import { ApiError, jsonBody, request, roomEndpoint } from '../lib/api';
  import type {
    Bootstrap,
    RoomDocument,
    RoomPolicy,
    RoomProtocol,
    Session,
  } from '../lib/contracts';
  import { languageFilename, languageLabel } from '../lib/editor/languages';
  import {
    editorFonts,
    loadEditorSettings,
    saveEditorSettings,
  } from '../lib/editor/live';
  import {
    authorLabel,
    HistoryModel,
    historyServices,
    historyRunAt,
    historyRunSummaryAt,
    type HistoryView,
    type HistoryRun,
    type ReviewData,
    type ReviewCut,
    type ReviewNoteDraft,
  } from '../lib/history/model';
  import { downloadCode } from '../lib/history/download';
  import { issueReviewerLink, participantURL } from '../lib/links';
  import { bootstrap, enterRoom, takeReviewerFragment } from '../lib/session';
  import { watchExamState } from '../lib/classroom';
  import { participantColor, type PresenceEntry } from '../lib/editor/presence';
  import type { DurableEvent } from '../lib/sync/consumer';
  import type { SyncStatus } from '../lib/sync/controller';

  let cursorFallback = $state<string[]>([]);
  let {
    alias,
    initialReviewerSecret = $bindable(),
    onHome,
  }: {
    alias: string;
    initialReviewerSecret?: string;
    onHome: () => void;
  } = $props();
  let reviewTimeline = $state.raw<TimelineData>();
  let mountedTimeline = $state(false);
  let timelineCut: ReviewCut | undefined;
  let timelineSelectionCut = $state.raw<ReviewCut>();
  let reviewClock = $state.raw<{ status: ReviewStatus; receivedAt: number }>();
  let timelineExtra = $state.raw<ReviewData>();
  let timelineRuns = $state.raw<HistoryRun[]>([]);
  let summary = $state({ lines: 1, line: 1, column: 1, chars: 0 });
  let editor = $state<ReturnType<typeof Editor>>();
  const initialPreferences = loadEditorSettings();
  let preferences = $state.raw(initialPreferences);
  let draftPreferences = $state({ ...initialPreferences });
  let displayName = $state('');
  let participantID = $state('');
  let draftName = $state('');
  let showSettings = $state(false);
  let showRename = $state(false);
  let renameError = $state('');
  let savingName = $state(false);
  let room = $state.raw<Bootstrap>();
  let protocolVersion: RoomProtocol = 2;
  let examReceivedAt = $state(performance.now());
  const serverClock = new ServerClock();
  let examRemaining = $state<number | null>(null);
  $effect(() => {
    const exam = room?.exam_state;
    serverClock.update(exam, examReceivedAt);
    if (!exam || exam.deadline_at === null || room?.room.status === 'closed') {
      examRemaining = null;
      return;
    }
    function updateClock() {
      examRemaining = serverClock.remaining();
      if (serverClock.needsRefresh()) {
        executionController?.cancel();
        void refreshExamState?.();
      }
    }
    updateClock();
    const timer = setInterval(updateClock, 250);
    return () => clearInterval(timer);
  });
  let refreshExamState: (() => Promise<void>) | undefined;
  const examClient = $derived(
    room?.settings.protocol_version === 3 && room.room.status === 'open'
      ? room.client_id
      : undefined,
  );
  $effect(() => {
    const client = examClient;
    if (!client) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, controller.signal]);
    refreshExamState = watchExamState(
      alias,
      signal,
      (state) => {
        if (room?.client_id === client) {
          examReceivedAt = performance.now();
          room = { ...room, exam_state: state };
          if (state.state === 'closed') {
            showClosed(undefined);
            return;
          }
          if (
            !executionWindowAllows(
              state,
              role === 'reviewer',
              examReceivedAt,
              performance.now(),
            )
          )
            executionController?.cancel();
        }
      },
      (failure) => {
        if (
          failure instanceof ApiError &&
          (failure.status === 410 || failure.code === 'room_closed')
        )
          showClosed(undefined);
        roomFeedback = roomError(failure);
      },
    );
    return () => {
      controller.abort();
      refreshExamState = undefined;
    };
  });
  let role = $state<Session['role']>();
  let reviewerMetadata = $state<ReturnType<typeof ReviewerMetadata>>();
  const reviewerContext = $derived(
    room &&
      room.rights.can_review &&
      (role === 'reviewer' || role === 'delegated_reviewer')
      ? `${alias}:${room.client_id}:${role}`
      : undefined,
  );
  let languagePending = $state(false);
  let execution = $state.raw(initialExecution());
  let executionController: ExecutionController | undefined;
  let executionReceipt = $state.raw<{ enabled: boolean; event_seq: number }>();
  let executionEventSeq = $state(0);
  let executionError = $state('');
  let savingExecution = $state(false);
  let preparingRun = $state(false);
  let runDiagnostic = $state('');
  let liveOutputMode = $state<OutputMode>();
  const visibleRun = $derived(
    execution.showActive ? execution.active : undefined,
  );
  const runParticipantID = $derived(
    visibleRun?.participant_id ??
      execution.output?.participant_id ??
      (preparingRun || runDiagnostic ? participantID : undefined),
  );
  const runtimeLanguage = $derived.by(() => {
    const language = room?.document.language;
    return (language === 'go' || language === 'python') &&
      room?.settings.code_execution?.allowed_languages.includes(language)
      ? language
      : undefined;
  });
  const canStopRun = $derived(
    Boolean(
      execution.active &&
        (role === 'reviewer' || execution.active.client_id === room?.client_id),
    ) || preparingRun,
  );
  const canSetExecution = $derived(
    Boolean(
      room?.room.status === 'open' &&
        role === 'reviewer' &&
        room.settings.code_execution?.reviewer_can_toggle &&
        room.settings.code_execution.allowed_languages.length,
    ),
  );

  let share = $state<{ title: string; value: string; multiline?: boolean }>();
  let showAccess = $state(false);
  let issuing = $state(false);
  let syncStatus = $state<SyncStatus>('Reconnecting');
  let syncStarted = $state(false);
  let eventCursor = $state(0);
  // A settings response may arrive before the matching event on the room stream.
  const executionSwitchOn = $derived(
    executionReceipt && executionReceipt.event_seq > executionEventSeq
      ? executionReceipt.enabled
      : execution.enabled,
  );
  let peers = $state.raw<PresenceEntry[]>([]);
  let highlightedParticipant = $state<string>();
  let online = $state(0);
  let reviewOpen = $state(matchMedia('(min-width: 651px)').matches);
  let noteDraft = $state<ReviewNoteDraft>();
  let noteFocus = $state(0);
  let historyButton = $state<HTMLButtonElement>();
  let compactFinal = $state(false);
  let reviewReset = $state(0);
  let review = $state.raw<HistoryView>({ kind: 'live' });
  // Keep the entire displayed frame stable while the next snapshot is fetched.
  let displayedReview = $state.raw<HistoryView>({ kind: 'live' });
  const canLocatePeer = $derived(
    review.kind === 'live' && room?.room.status === 'open',
  );
  let finalVersion = $state<{ revision: number; event: number }>();
  const atFinal = $derived(
    room?.room.status === 'closed' &&
      isFinalReview(displayedReview, finalVersion?.event),
  );
  let loadingLastVersion = $state(false);
  let showClose = $state(false);
  let pendingBeforeClose = $state(false);
  let closeError = $state('');
  let closingRoom = $state(false);
  let reloading = $state(false);
  let recoveryDrafts = $state.raw<{ text: string; message: string }[]>([]);
  const guestClosed = $derived(
    role === 'participant' && room?.room.status === 'closed',
  );
  const finalUnavailable = $derived(
    room?.room.status === 'closed' &&
      room.rights.can_review &&
      finalVersion === undefined,
  );
  let error = $state('');
  let entry = $state<{ secret?: string }>();
  let previewGrant = $state<string>();
  let testingTask = $state(false);
  let entryName = $state(savedDisplayName());
  let savingAdmission = $state(false);
  let admissionError = $state('');
  let entering = $state(false);
  let pendingEntry = Promise.resolve();
  let canTryReviewer = $state(false);
  let roomFeedback = $state('');
  let noticeStatus = $state('');
  let noticeTimer: number | undefined;
  const lifetime = new AbortController();
  // App keys this page by alias; its entry and editor share one route lifetime.
  const entryState = (() => createEntry(alias, lifetime.signal))();
  let entryAvailability = $state.raw<Availability>();
  let openingRemaining = $state<number | null>(null);
  let openingError = $state('');
  let openingReceivedAt = $state(0);
  const waitingForOpening = $derived(
    !entry?.secret && entryAvailability?.state === 'scheduled',
  );
  const entryClosed = $derived(
    !entry?.secret && entryAvailability?.state === 'closed',
  );
  let entryPreparation = $state.raw<EntryPreparation>({ status: 'idle' });
  const stopEntrySubscription = entryState.subscribe(() => {
    if (entryAvailability !== entryState.availability) openingError = '';
    entryAvailability = entryState.availability;
    openingReceivedAt = entryState.availabilityReceivedAt;
    entryPreparation = entryState.preparation;
  });
  $effect(() => {
    const availability = entryAvailability;
    const received = openingReceivedAt;
    if (!entry || room || !waitingForOpening || !availability) return;
    let nextRefreshAt = received + 5000;
    let checking = false;
    let stopped = false;
    let boundaryChecked = openingRemainingMs(availability, 0) === 0;
    function updateOpening() {
      const now = performance.now();
      const remaining = openingRemainingMs(availability, now - received);
      openingRemaining = remaining;
      const boundary = remaining === 0 && !boundaryChecked;
      if (checking || document.hidden || (!boundary && now < nextRefreshAt))
        return;
      if (remaining === 0) boundaryChecked = true;
      checking = true;
      nextRefreshAt = now + 5000;
      void entryState
        .refreshAvailability()
        .then(
          () => {
            if (!stopped) openingError = '';
          },
          () => {
            if (!stopped)
              openingError = 'Could not check the opening time. Retrying…';
          },
        )
        .finally(() => {
          checking = false;
        });
    }
    updateOpening();
    const timer = setInterval(updateOpening, 250);
    document.addEventListener('visibilitychange', updateOpening);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', updateOpening);
    };
  });
  const selectedReviewRun = $derived(
    displayedReview.kind === 'revision' ? displayedReview.run : undefined,
  );
  const historyView = new HistoryModel(
    {
      read: (revision, signal, atEvent) =>
        historyServices(alias).read(revision, signal, atEvent),
      close: (signal) => historyServices(alias).close(signal),
      readRun: (run, through, signal) =>
        historyRunAt(alias, signal, through, run),
      readRunSummary: (run, cut, signal) =>
        historyRunSummaryAt(alias, signal, cut, run),
    },
    (value) => {
      review = value;
      if (value.kind !== 'loading' || displayedReview.kind !== 'revision')
        displayedReview = value;
    },
  );

  async function toggleAdmission() {
    if (!room || savingAdmission || room.room.status !== 'open') return;
    savingAdmission = true;
    admissionError = '';
    try {
      const result = await request<{ locked: boolean }>(
        `${roomEndpoint(alias)}/admission`,
        {
          method: 'PUT',
          signal: lifetime.signal,
          ...jsonBody({ locked: !room.room.admission_locked }),
        },
      );
      if (room && !lifetime.signal.aborted) {
        room = {
          ...room,
          room: { ...room.room, admission_locked: result.locked },
        };
      }
    } catch (failure) {
      if (!lifetime.signal.aborted)
        admissionError =
          failure instanceof ApiError
            ? failure.message
            : 'Room admission could not be changed.';
    } finally {
      savingAdmission = false;
    }
  }

  function roomError(failure: unknown) {
    if (failure instanceof ApiError) {
      switch (failure.code) {
        case 'client_upgrade_required':
          return 'Reload this page to update PotamPad.';
        case 'admission_full':
          return 'All admission places are in use. Ask your teacher to reset a lost session before joining again.';
        case 'window_not_started':
          return 'This room has not opened yet. Join when the opening time arrives.';
        case 'room_admission_locked':
          return 'This room is closed to new participants.';
        case 'room_closed':
          return 'This room has ended.';
        case 'invalid_reviewer_secret':
          return 'The reviewer secret is invalid.';
        case 'room_not_found':
          return 'This room could not be found.';
      }
    }
    return 'The room could not be opened.';
  }

  export function hasUnconfirmedEdits() {
    return !!(editor?.hasPending() || recoveryDrafts.length);
  }

  function installSnapshot(snapshot: Bootstrap) {
    executionController?.cancel();
    room = snapshot;
    examReceivedAt = performance.now();
    if (snapshot.room.status === 'closed') entryState.dispose();
    execution = initialExecution(snapshot.execution);
    executionEventSeq = snapshot.initial_event_seq;
    executionReceipt = undefined;
    executionError = '';
    preparingRun = false;
    runDiagnostic = '';
    executionController = new ExecutionController({
      api: executionAPI(alias, snapshot.client_id),
      pool: entryState.pool,
      clientID: snapshot.client_id,
      signal: lifetime.signal,
      context() {
        const policy = room?.settings.code_execution;
        if (
          !policy ||
          !execution.enabled ||
          review.kind !== 'live' ||
          !runtimeLanguage ||
          ((room?.settings.protocol_version === 3 ||
            entryState.hasRuntimeCatalog ||
            room?.execution?.runtime !== undefined) &&
            !suppliedPreloadPolicy(policy)) ||
          !executionWindowAllows(
            room?.exam_state,
            role === 'reviewer',
            examReceivedAt,
            performance.now(),
          ) ||
          !room?.rights.can_edit ||
          room.room.status !== 'open' ||
          (syncStatus !== 'Synced' && syncStatus !== 'Saving')
        )
          return;
        return { policy, language: runtimeLanguage, canRun: !execution.active };
      },
      visibleSource: () => editor?.readLocal(),
      flush: (signal) =>
        editor?.flushForRun(signal) ??
        Promise.reject(new Error('The editor is unavailable.')),
      confirmed: () => editor?.confirmedDocument(),
      onRoomClosed: () => showClosed(undefined),
      feedback(preparing, message) {
        preparingRun = preparing;
        runDiagnostic = message;
      },
    });
    const entryKey = entryState.runtimeKey;
    const reference = snapshot.execution?.runtime;
    if (
      entryKey &&
      (!reference ||
        entryKey.language !== reference.language ||
        entryKey.digest !== reference.manifest_digest)
    )
      entryState.pool.dispose();
    prepareRuntimeAfterEntry();
    eventCursor = snapshot.initial_event_seq;
    finalVersion =
      snapshot.room.status === 'closed'
        ? {
            revision: snapshot.initial_revision,
            event: snapshot.initial_event_seq,
          }
        : undefined;
    syncStarted = false;
    syncStatus = snapshot.room.status === 'closed' ? 'Closed' : 'Reconnecting';
    historyView.returnToLive();
    reviewReset++;
  }

  function prepareRuntimeAfterEntry(resolve = false) {
    if (
      !room ||
      !executionController ||
      !execution.enabled ||
      !room.rights.can_edit ||
      room.room.status !== 'open'
    )
      return;
    if (!runtimeLanguage) return;
    executionController.configureAfterEntry({
      protocolVersion: room.settings.protocol_version,
      hasRuntimeCatalog: entryState.hasRuntimeCatalog,
      reference: room.execution?.runtime,
      policy: room.settings.code_execution,
      generation: entryState.generation,
      language: runtimeLanguage,
      resolve,
    });
  }

  function preservePending() {
    const text = editor?.hasPending() ? editor.readLocal() : undefined;
    if (text !== undefined)
      saveDraft(text, 'A local draft still contains unconfirmed edits.');
  }

  function saveDraft(text: string, message: string) {
    if (!recoveryDrafts.some((draft) => draft.text === text))
      recoveryDrafts = [...recoveryDrafts, { text, message }];
  }

  async function reloadSyncedCode(shouldInstall = () => true) {
    if (reloading) return;
    reloading = true;
    try {
      const next = await bootstrap(alias, lifetime.signal, protocolVersion);
      if (lifetime.signal.aborted || !shouldInstall()) return;
      preservePending();
      installSnapshot(next);
    } catch (failure) {
      if (!lifetime.signal.aborted && shouldInstall())
        roomFeedback = roomError(failure);
    } finally {
      reloading = false;
    }
  }

  async function open(
    secret: string | undefined,
    name: string | undefined = undefined,
  ) {
    const { signal } = lifetime;
    if (signal.aborted) return;
    entering = true;
    error = '';
    try {
      const session =
        name !== undefined && secret === undefined
          ? await entryState.join(name)
          : await entryState.open(secret, name);
      protocolVersion = entryState.protocolVersion;
      if (!session) {
        entry = { secret };
        return;
      }
      const result = await bootstrap(alias, signal, protocolVersion);
      if (signal.aborted) return;
      role = session.role;
      participantID = session.participant_id;
      displayName = session.display_name;
      entry = undefined;
      canTryReviewer = false;
      installSnapshot(result);
    } catch (failure) {
      if (signal.aborted) return;
      if (
        failure instanceof ApiError &&
        failure.code === 'display_name_required'
      ) {
        entry = { secret };
        return;
      }
      canTryReviewer =
        failure instanceof ApiError &&
        ['room_closed', 'invalid_reviewer_secret'].includes(failure.code);
      if (
        canTryReviewer ||
        (failure instanceof ApiError && failure.code === 'room_not_found')
      )
        entry = undefined;
      error =
        entry &&
        failure instanceof ApiError &&
        failure.code === 'invalid_request'
          ? failure.message
          : roomError(failure);
    } finally {
      entering = false;
    }
  }

  function submitEntry(event: SubmitEvent) {
    event.preventDefault();
    const name = entryName.trim();
    if (entering || !entry || !name || waitingForOpening || entryClosed) return;
    const attempt = entry;
    pendingEntry = pendingEntry.then(() => {
      if (entry === attempt) return open(attempt.secret, name);
    });
  }

  function clearPreview() {
    previewGrant = undefined;
    testingTask = false;
  }
  async function enterReviewer(secret: string) {
    if (room) {
      try {
        await upgrade(secret, lifetime.signal);
      } catch (failure) {
        if (!lifetime.signal.aborted)
          roomFeedback =
            failure instanceof Error ? failure.message : roomError(failure);
      }
    } else await open(secret);
  }
  async function offerReviewer(secret: string | undefined) {
    if (secret === undefined) return open(undefined);
    clearPreview();
    const { signal } = lifetime;
    try {
      const choice = await reviewerEntryChoice(alias, secret, !!room, signal);
      if (signal.aborted) return;
      if (choice === 'offer') previewGrant = secret;
      else await enterReviewer(secret);
    } catch (failure) {
      if (signal.aborted) return;
      if (room) roomFeedback = roomError(failure);
      else error = roomError(failure);
    }
  }
  function enterPreviewRoom() {
    const grant = previewGrant;
    clearPreview();
    if (grant !== undefined) pendingEntry = enterReviewer(grant);
  }
  function leavePreview() {
    clearPreview();
    if (!room) onHome();
  }
  function previewAccessLost() {
    clearPreview();
    if (room) roomFeedback = 'Task access is no longer available.';
    else error = 'Task access is no longer available.';
  }
  onMount(() => {
    const { signal } = lifetime;
    const fragment = takeReviewerFragment(alias);
    const secret = initialReviewerSecret ?? fragment;
    initialReviewerSecret = undefined;
    pendingEntry = offerReviewer(secret);
    function onHashChange() {
      const secret = takeReviewerFragment(alias);
      if (secret === undefined) return;
      pendingEntry = pendingEntry
        .then(async () => {
          if (signal.aborted) return;
          await offerReviewer(secret);
        })
        .catch((failure) => {
          if (!signal.aborted) roomFeedback = failure.message;
        });
    }
    window.addEventListener('hashchange', onHashChange);
    const guard = (event: BeforeUnloadEvent) => {
      if (!hasUnconfirmedEdits()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', guard);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('beforeunload', guard);
      window.clearTimeout(noticeTimer);
      historyView.dispose();
      executionController?.cancel();
      stopEntrySubscription();
      lifetime.abort();
    };
  });

  async function upgrade(secret: string, signal: AbortSignal) {
    try {
      executionController?.cancel();
      entryState.pool.dispose();
      const session = await enterRoom(
        alias,
        { secret, protocolVersion },
        signal,
      );
      const endpoint = roomEndpoint(alias);
      const settings =
        room?.room.status === 'open' && session.rights.can_edit
          ? await request<RoomPolicy>(`${endpoint}/settings`, { signal })
          : undefined;
      const metadata =
        settings && (await request<Bootstrap['room']>(endpoint, { signal }));
      const current = room;
      const next =
        settings &&
        metadata?.status === 'open' &&
        current?.room.status === 'open'
          ? {
              ...current,
              rights: session.rights,
              settings,
            }
          : await bootstrap(alias, signal, protocolVersion);
      if (signal.aborted || lifetime.signal.aborted) return;
      role = session.role;
      if (participantID !== session.participant_id)
        displayName = session.display_name;
      participantID = session.participant_id;
      if (next.client_id !== current?.client_id) {
        preservePending();
        installSnapshot(next);
      } else {
        room = next;
      }
      prepareRuntimeAfterEntry(true);
      error = '';
      canTryReviewer = false;
    } catch (failure) {
      if (
        !signal.aborted &&
        failure instanceof ApiError &&
        failure.code === 'display_name_required'
      ) {
        entry = { secret };
        error = '';
        canTryReviewer = false;
        return;
      }
      throw new Error(roomError(failure));
    }
  }

  function showNotice(message: string) {
    window.clearTimeout(noticeTimer);
    noticeStatus = message;
    noticeTimer = window.setTimeout(() => (noticeStatus = ''), 2000);
  }

  async function copy(title: string, value: string, multiline = false) {
    try {
      await copyText(value);
      if (!lifetime.signal.aborted)
        showNotice(`${title} copied${multiline ? '' : '.'}`);
    } catch {
      if (!lifetime.signal.aborted) share = { title, value, multiline };
    }
  }

  function copyLocal(close: () => void) {
    close();
    const code = editor?.readLocal();
    if (code !== undefined) return copy('Local code', code, true);
  }

  function downloadVisible(close: () => void) {
    close();
    if (!room) return;
    if (review.kind !== 'live' && review.document) {
      downloadCode({
        alias,
        language: review.document.language,
        revision: review.document.revision,
        text: review.document.text,
      });
      return;
    }
    if (review.kind !== 'live') return;
    if (finalUnavailable) return;
    const text = editor?.readLocal();
    if (review.kind !== 'live' || text === undefined) return;
    const revision =
      room.room.status === 'closed' && role !== 'participant'
        ? room.document.revision
        : undefined;
    downloadCode({ alias, language: room.document.language, revision, text });
  }

  function onSyncStatus(value: SyncStatus) {
    syncStatus = value;
    if (value === 'Synced' || value === 'Saving') syncStarted = true;
    else {
      if (value === 'Room is full' || value === 'Read-only')
        syncStarted = false;
      if (
        preparingRun ||
        value === 'Read-only' ||
        value === 'Room is full' ||
        value === 'Closed'
      )
        executionController?.cancel();
    }
    if (value === 'Closed') showClosed(undefined);
  }

  function showClosed(version: typeof finalVersion) {
    if (!room || room.room.status === 'closed') return;
    preservePending();
    room = {
      ...room,
      room: { ...room.room, status: 'closed' },
      rights: { ...room.rights, can_edit: false, can_close: false },
    };
    finalVersion = version;
    editor?.close();
    executionController?.cancel();
    entryState.dispose();
    preparingRun = false;
    syncStatus = 'Closed';
    reviewReset++;
    if (room.rights.can_review) {
      if (version)
        void historyView.selectRevision(version.revision, version.event);
      else {
        historyView.returnToLive();
        void reloadSyncedCode();
      }
    }
  }

  function openEndDialog() {
    pendingBeforeClose = editor?.hasPending() ?? false;
    closeError = '';
    showClose = true;
  }

  async function endRoom(event: SubmitEvent) {
    event.preventDefault();
    if (closingRoom || !room?.rights.can_close) return;
    closingRoom = true;
    try {
      const result = await historyView.closeRoom();
      if (lifetime.signal.aborted) return;
      showClosed({
        revision: result.final_revision,
        event: result.final_event_seq,
      });
      showClose = false;
    } catch {
      if (!lifetime.signal.aborted) closeError = 'The room could not be ended.';
    } finally {
      closingRoom = false;
    }
  }

  function latest() {
    timelineSelectionCut = undefined;
    reviewReset++;
    if (room?.room.status === 'closed' && finalVersion)
      return historyView.selectRevision(
        finalVersion.revision,
        finalVersion.event,
      );
    else historyView.returnToLive();
  }

  function startLiveNote() {
    noteDraft ??= { kind: 'live', text: '' };
    noteFocus++;
  }

  async function hideHistory() {
    historyView.cancelPanelSelection();
    mountedTimeline = false;
    timelineSelectionCut = undefined;
    reviewOpen = false;
    await tick();
    historyButton?.focus();
  }

  async function showLastVersion(event: MouseEvent) {
    if (loadingLastVersion) return;
    const button = event.currentTarget as HTMLButtonElement;
    const hadFocus = document.activeElement === button;
    loadingLastVersion = true;
    try {
      if (room?.room.status === 'closed' && finalVersion) {
        const loaded = await latest();
        if (loaded && !reviewOpen) compactFinal = true;
      } else if (role === 'delegated_reviewer') {
        const shown = review;
        await reloadSyncedCode(() => !reviewOpen && review === shown);
      } else {
        latest();
      }
    } finally {
      loadingLastVersion = false;
    }
    await tick();
    if (
      hadFocus &&
      !button.isConnected &&
      document.activeElement === document.body
    )
      historyButton?.focus();
  }

  function onDurableEvent(event: DurableEvent) {
    eventCursor = event.event_seq;
    if (!room) return;
    if (
      event.type === 'execution.finished' &&
      execution.active?.client_id === room.client_id &&
      execution.active.run_id === event.payload.run_id
    ) {
      markExecutionTiming('result-event');
    }
    execution = reduceExecution(execution, event);
    switch (event.type) {
      case 'execution.changed':
        executionEventSeq = event.event_seq;
        runDiagnostic = '';
        if (!execution.enabled) executionController?.cancel();
        else prepareRuntimeAfterEntry(true);
        return;
      case 'execution.started':
        runDiagnostic = '';
        return;
      case 'execution.finished':
        if (typeof event.payload.run_id === 'string')
          executionController?.terminal(event.payload.run_id);
        return;
      case 'document.language_changed':
        runDiagnostic = '';
        executionController?.languageChanged(
          event.payload.language === 'python' || event.payload.language === 'go'
            ? event.payload.language
            : undefined,
        );
        if (typeof event.payload.language === 'string') {
          updateDocumentMetadata({
            language: event.payload.language,
            event_seq: event.event_seq,
          });
        }
        break;
      case 'participant.renamed':
        if (
          event.payload.participant_id === participantID &&
          typeof event.payload.display_name === 'string'
        ) {
          displayName = event.payload.display_name;
        }
        break;
      case 'room.closed':
        showClosed(
          typeof event.payload.final_revision === 'number'
            ? { revision: event.payload.final_revision, event: event.event_seq }
            : undefined,
        );
        break;
    }
  }

  async function toggleExecution() {
    if (!room || !canSetExecution || savingExecution) return;
    const clientID = room.client_id;
    const { signal } = lifetime;
    savingExecution = true;
    executionError = '';
    try {
      const result = await executionAPI(alias, clientID).setEnabled(
        !executionSwitchOn,
        signal,
      );
      if (!signal.aborted && room?.client_id === clientID)
        executionReceipt = result;
    } catch (failure) {
      if (!signal.aborted && room?.client_id === clientID)
        executionError =
          failure instanceof ApiError && failure.code === 'room_closed'
            ? roomError(failure)
            : 'Could not change code execution.';
    } finally {
      savingExecution = false;
    }
  }

  function runAuthor(id: string, eventName = '') {
    const currentName =
      id === participantID
        ? displayName
        : peers.find((entry) => entry.participant_id === id)?.display_name;
    return authorLabel(id, eventName, currentName);
  }

  async function copyReviewerLink(close: () => void) {
    close();
    if (issuing || !room?.rights.can_issue_reviewer_link) return;
    issuing = true;
    try {
      const url = await issueReviewerLink(alias, lifetime.signal);
      if (!lifetime.signal.aborted) await copy('Reviewer link', url);
    } catch {
      if (!lifetime.signal.aborted) roomFeedback = 'Reviewer link unavailable';
    } finally {
      issuing = false;
    }
  }

  function openSettings() {
    draftPreferences = { ...preferences };
    showSettings = true;
  }

  function openRename() {
    draftName = displayName;
    renameError = '';
    showRename = true;
  }

  function updateDocumentMetadata(
    document: Pick<RoomDocument, 'language' | 'event_seq'>,
  ) {
    if (!room || document.event_seq < room.document.event_seq) return;
    room = { ...room, document: { ...room.document, ...document } };
  }

  async function changeLanguage(
    event: Event & { currentTarget: HTMLSelectElement },
  ) {
    const control = event.currentTarget;
    const selected = control.value;
    if (
      languagePending ||
      !room?.rights.can_edit ||
      !room.settings.allowed_languages.includes(selected)
    )
      return;
    languagePending = true;
    roomFeedback = '';
    const endpoint = `${roomEndpoint(alias)}/document`;
    const { signal } = lifetime;
    try {
      const { language, event_seq } = await request<RoomDocument>(endpoint, {
        method: 'PATCH',
        signal,
        ...jsonBody({
          language: selected,
          expected_event_seq: eventCursor,
        }),
      });
      if (!signal.aborted && !syncStarted) {
        eventCursor = event_seq;
        updateDocumentMetadata({ language, event_seq });
      }
    } catch (failure) {
      if (signal.aborted) return;
      roomFeedback =
        failure instanceof ApiError && failure.code === 'language_locked'
          ? 'The room’s language is locked by its execution configuration.'
          : 'Language could not be changed.';
      if (
        failure instanceof ApiError &&
        (failure.status === 410 || failure.code === 'room_closed')
      )
        showClosed(undefined);
      if (failure instanceof ApiError && failure.code === 'state_conflict') {
        try {
          const { language, event_seq } = await request<RoomDocument>(
            endpoint,
            { signal },
          );
          if (!signal.aborted && !syncStarted) {
            eventCursor = event_seq;
            updateDocumentMetadata({ language, event_seq });
          }
        } catch {
          /* Leave the last applied language in view. */
        }
      }
      if (room && !signal.aborted) control.value = room.document.language;
    } finally {
      languagePending = false;
    }
  }

  function saveSettings(event: SubmitEvent) {
    event.preventDefault();
    preferences = { ...draftPreferences };
    saveEditorSettings(preferences);
    showSettings = false;
  }

  async function saveName(event: SubmitEvent) {
    event.preventDefault();
    const name = draftName.trim();
    if (savingName || !room?.rights.can_edit || !name || name === displayName)
      return;
    savingName = true;
    renameError = '';
    const { signal } = lifetime;
    try {
      const result = await request<{
        display_name: string;
        event_seq: number;
      }>(`${roomEndpoint(alias)}/participant`, {
        method: 'PATCH',
        signal,
        ...jsonBody({ display_name: name }),
      });
      if (signal.aborted) return;
      rememberDisplayName(result.display_name);
      if (!syncStarted) {
        displayName = result.display_name;
        eventCursor = result.event_seq;
        updateDocumentMetadata({
          language: room.document.language,
          event_seq: result.event_seq,
        });
      }
      showRename = false;
    } catch {
      if (!signal.aborted) renameError = 'Display name could not be changed.';
    } finally {
      savingName = false;
    }
  }
</script>

{#snippet entryForm()}
  <form onsubmit={submitEntry}>
    <label for="entry-name">Display name</label>
    <input
      id="entry-name"
      class="field"
      bind:value={entryName}
      autocomplete="nickname"
      required
      disabled={entering}
    />
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if waitingForOpening}
      <div class="opening-clock">
        <small>Room opens in</small>
        <strong role="timer" aria-label="Time until room opens"
          >{countdownText(openingRemaining ?? 0)}</strong
        >
        {#if openingRemaining === 0}<span role="status"
            >Checking room availability…</span
          >{/if}
        {#if openingError}<span role="status">{openingError}</span>{/if}
      </div>
    {:else if entryClosed}
      <p role="status">This room has ended.</p>
    {:else}
      <button
        type="submit"
        class="primary wide"
        disabled={entering || !entryName.trim()}
      >
        {entering ? 'Joining…' : 'Join room'}
      </button>
    {/if}
  </form>
{/snippet}

{#snippet reviewerChoice(grant: string)}
  {#if testingTask}
    {#key grant}
      <TaskPreviewPanel
        {alias}
        {grant}
        onExit={leavePreview}
        onEnter={enterPreviewRoom}
        onDenied={previewAccessLost}
      />
    {/key}
  {:else}
    <main class="route-message">
      <section class="entry room-entry">
        <h1>Review {alias}</h1>
        <p>Test the original task locally, or enter the live room.</p>
        <button class="primary wide" onclick={() => (testingTask = true)}
          >Test task</button
        >
        <button class="wide" onclick={enterPreviewRoom}>Enter live room</button>
        <button class="wide" onclick={leavePreview}
          >{room ? 'Return to room' : 'Back to home'}</button
        >
      </section>
    </main>
  {/if}
{/snippet}

<Shell label={alias} {onHome} showSource={!room}>
  {#snippet afterLabel()}
    {#if room && displayName}
      {#if room.rights.can_edit}
        <button
          type="button"
          class="display-name"
          style:--peer-color={participantColor(participantID)}
          aria-label={`Change display name: ${displayName}`}
          title={`Change display name: ${displayName}`}
          onclick={openRename}
        >
          <span>{displayName}</span>
          <svg
            class="icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linejoin="round"
            aria-hidden="true"
            ><path d="m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z" /></svg
          >
        </button>
      {:else}
        <span
          class="display-name"
          title={displayName}
          style:--peer-color={participantColor(participantID)}
          ><span>{displayName}</span></span
        >
      {/if}
    {/if}
    {#if room}<ExamClock
        remaining={examRemaining}
        deadline={room.exam_state?.deadline_at ?? null}
      />{/if}
  {/snippet}
  {#snippet beforeTheme()}
    {#if room}
      <button
        type="button"
        class="ghost editor-settings-button"
        aria-label="Editor"
        title="Editor settings"
        onclick={openSettings}
      >
        <svg
          class="icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="M9.5 3h5l.5 2.5 1.5.9 2.4-.8 2.5 4.3-1.9 1.7v1.8l1.9 1.7-2.5 4.3-2.4-.8-1.5.9-.5 2.5h-5L9 19.5l-1.5-.9-2.4.8-2.5-4.3 1.9-1.7v-1.8L2.6 9.9l2.5-4.3 2.4.8L9 5.5Z"
          />
          <circle cx="12" cy="12.5" r="3" />
        </svg>
        <span>Editor</span>
      </button>
    {/if}
    {#if reviewerContext && role}
      {#key reviewerContext}
        <ReviewerMetadata
          bind:this={reviewerMetadata}
          {alias}
          {role}
          canReview={!!room?.rights.can_review}
          onSaved={() => showNotice('Saved')}
          onEditing={() => {
            if (noticeStatus === 'Saved') noticeStatus = '';
          }}
          onAccessLost={() => {
            if (noticeStatus === 'Saved') noticeStatus = '';
          }}
        />
      {/key}
    {/if}
    <Participants
      entries={peers}
      ownClientID={room?.client_id}
      onHighlight={(id) => (highlightedParticipant = id)}
      onLocate={canLocatePeer ? (id) => editor?.goToParticipant(id) : undefined}
    />
    {#if role === 'reviewer' || role === 'delegated_reviewer'}
      <span class="review-role"
        >{role === 'reviewer' ? 'Reviewer' : 'Review only'}</span
      >
    {/if}
    {#if room?.rights.can_review && !reviewOpen}
      <button
        type="button"
        class="ghost"
        bind:this={historyButton}
        onclick={() => {
          compactFinal = false;
          reviewOpen = true;
        }}>History</button
      >
    {/if}
    {#if role === 'participant' || canTryReviewer || entryClosed}
      <button
        class="ghost icon-button"
        type="button"
        aria-label="Reviewer access"
        onclick={() => (showAccess = true)}
      >
        <svg
          class="icon"
          viewBox="0 0 24 24"
          stroke="currentColor"
          stroke-width="1.7"
          fill="none"
          aria-hidden="true"
          ><rect x="5" y="10" width="14" height="11" rx="2" /><path
            d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"
          /></svg
        >
      </button>
    {/if}
  {/snippet}
  {#snippet actions()}
    {#if room}
      <RoomMenu
        canClose={room.rights.can_close && room.room.status === 'open'}
        onEnd={openEndDialog}
      >
        {#snippet actions(close)}
          <button
            class="ghost"
            type="button"
            onclick={() => {
              close();
              void copy('Participant link', participantURL(alias));
            }}>Copy link</button
          >
          <button
            type="button"
            class="ghost"
            disabled={review.kind !== 'live' && !review.document}
            onclick={() => downloadVisible(close)}>Download code</button
          >
          {#if room?.rights.can_issue_reviewer_link || (role === 'reviewer' && room?.room.status === 'open') || canSetExecution || (room?.rights.can_close && room?.room.status === 'open')}
            <hr class="menu-divider" />
          {/if}
          {#if room?.rights.can_issue_reviewer_link}
            <button
              class="ghost"
              type="button"
              disabled={issuing}
              onclick={() => void copyReviewerLink(close)}
              >Copy reviewer link</button
            >
          {/if}
          {#if role === 'reviewer' && room?.room.status === 'open'}
            <button
              type="button"
              class="ghost execution-toggle"
              role="switch"
              aria-label="Allow new participants"
              aria-checked={!room.room.admission_locked}
              disabled={savingAdmission}
              onclick={() => void toggleAdmission()}
            >
              Allow new participants
              <span class="execution-state" aria-hidden="true">
                {room.room.admission_locked ? 'Off' : 'On'}
                <span class="switch-track"></span>
              </span>
            </button>
            {#if admissionError}<p class="error" role="alert">
                {admissionError}
              </p>{/if}
          {/if}
          {#if canSetExecution}
            <button
              type="button"
              class="ghost execution-toggle"
              role="switch"
              aria-label="Code execution"
              aria-checked={executionSwitchOn}
              aria-disabled={savingExecution}
              onclick={() => void toggleExecution()}
            >
              Code execution
              <span class="execution-state" aria-hidden="true">
                {executionSwitchOn ? 'On' : 'Off'}
                <span class="switch-track"></span>
              </span>
            </button>
            {#if executionError}
              <p class="execution-error error" role="alert">{executionError}</p>
            {/if}
          {/if}
          {#if syncStatus === 'Sync error' || syncStatus === 'Update required' || syncStatus === 'Offline · pending' || syncStatus === 'Room is full' || syncStatus === 'Read-only' || room?.room.status === 'closed'}
            <button
              type="button"
              class="ghost"
              onclick={() => void copyLocal(close)}>Copy local code</button
            >
          {/if}
        {/snippet}
      </RoomMenu>
    {/if}
  {/snippet}
  {#if room}
    <main class="work">
      <div class="editor-column">
        {#if reviewOpen && mountedTimeline}
          <Timeline
            data={reviewTimeline}
            clock={reviewClock}
            live={review.kind === 'live' && room.room.status === 'open'}
            addNote={role === 'reviewer' &&
            room.room.status === 'open' &&
            review.kind === 'live'
              ? startLiveNote
              : undefined}
            showSeek={review.kind !== 'live'}
            revision={displayedReview.kind === 'live'
              ? undefined
              : displayedReview.document?.revision}
            runs={timelineRuns}
            notes={timelineExtra?.notes}
            changes={timelineExtra?.note_changes}
            intervals={timelineExtra?.intervals}
            select={(revision, event) => {
              timelineSelectionCut = timelineCut && { ...timelineCut };
              reviewReset++;
              void historyView.selectRevision(revision, event, true);
            }}
            selectRun={(run) => {
              timelineSelectionCut = timelineCut && { ...timelineCut };
              reviewReset++;
              void historyView.selectRun(
                run,
                reviewTimeline?.through_event_seq,
                true,
              );
            }}
          />
        {/if}
        <div class="editor-head">
          <svg
            class="icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            aria-hidden="true"
            ><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" /></svg
          >
          <span
            >{languageFilename(
              review.kind === 'live'
                ? room.document.language
                : (review.document?.language ?? room.document.language),
            )}</span
          >
          <span class="spacer"></span>
          {#if review.kind === 'live' && cursorFallback.length}
            <details class="cursor-fallback">
              <summary
                onkeydown={(event) => {
                  if (event.key === 'Escape')
                    event.currentTarget.closest('details')!.open = false;
                }}
                title={cursorFallback.join(', ')}
                aria-label={`${cursorFallback.length} remote cursor${cursorFallback.length === 1 ? '' : 's'}`}
                >{cursorFallback.length} cursor{cursorFallback.length === 1
                  ? ''
                  : 's'}</summary
              >
              <ul>
                {#each cursorFallback as label}<li>{label}</li>{/each}
              </ul>
            </details>
          {/if}
          {#if !reviewOpen && room.rights.can_review && review.kind !== 'live' && !compactFinal && !finalUnavailable}
            <button
              type="button"
              aria-busy={loadingLastVersion}
              onclick={(event) => void showLastVersion(event)}
              >Last Version</button
            >
          {/if}
          {#if execution.enabled && room.room.status === 'open' && review.kind === 'live' && (runtimeLanguage || canStopRun)}
            <RunControls
              go={runtimeLanguage === 'go'}
              showRun={Boolean(runtimeLanguage)}
              disabled={Boolean(execution.active) ||
                preparingRun ||
                examRemaining === 0 ||
                (syncStatus !== 'Synced' && syncStatus !== 'Saving') ||
                !room.rights.can_edit}
              canStop={canStopRun}
              onRun={() => void executionController?.run()}
              onStop={() =>
                void executionController?.stop(
                  execution.active,
                  role === 'reviewer',
                )}
            />
          {/if}
        </div>
        <div
          class="live-surface"
          hidden={review.kind !== 'live' || guestClosed || finalUnavailable}
        >
          {#key room.client_id}
            <Editor
              bind:this={editor}
              snapshot={room}
              highlightedParticipant={canLocatePeer
                ? highlightedParticipant
                : undefined}
              language={room.document.language}
              {preferences}
              onSummary={(value) => {
                summary = value;
              }}
              onLanguageError={() =>
                (roomFeedback = 'Syntax highlighting unavailable')}
              onRejectedEdit={(reason, text) =>
                saveDraft(
                  text,
                  reason === 'document'
                    ? 'This edit exceeds the room’s document size limit.'
                    : 'This edit is too large to send in one update.',
                )}
              onBoundaryUnavailable={() =>
                (roomFeedback =
                  'A cursor move could not be marked in history.')}
              connect={room.room.status === 'open' &&
                role !== 'delegated_reviewer'}
              canEdit={syncStarted &&
                syncStatus !== 'Sync error' &&
                syncStatus !== 'Update required' &&
                syncStatus !== 'Closed' &&
                room.rights.can_edit}
              onExamStateChanged={() => {
                void refreshExamState?.();
                void reviewerMetadata?.refreshAdmissions();
              }}
              {onSyncStatus}
              onAccessLost={() => executionController?.cancel()}
              {onDurableEvent}
              onCursorFallback={(labels) => (cursorFallback = labels)}
              onPeers={(entries, count) => {
                peers = entries;
                online = count;
              }}
            />
          {/key}
        </div>
        {#if finalUnavailable}
          <div class="route-message" aria-live="polite">
            {#if reloading}
              <p>Loading final code…</p>
            {:else}
              <button type="button" onclick={() => void reloadSyncedCode()}
                >Load final code</button
              >
            {/if}
          </div>
        {:else if guestClosed}
          <div class="route-message">
            <h1>This room has ended.</h1>
            <p>You can copy the text already in this browser.</p>
            <button
              type="button"
              onclick={() => void copyLocal(() => undefined)}
              >Copy local code</button
            >
          </div>
        {:else if displayedReview.kind !== 'live'}
          {#if !compactFinal || displayedReview.kind !== 'revision'}<div
              class="recording-notice"
            >
              <span
                >{displayedReview.kind === 'revision'
                  ? `Revision ${displayedReview.document.revision} · Read-only`
                  : displayedReview.kind === 'error'
                    ? 'Revision is unavailable.'
                    : loadingLastVersion
                      ? 'Loading last version…'
                      : `Loading revision ${displayedReview.revision}…`}</span
              >
              {#if reviewOpen && room.room.status === 'open'}<button
                  type="button"
                  class="ghost"
                  onclick={latest}>Back to live</button
                >{/if}
            </div>{/if}
          {#if displayedReview.document}
            <HistoryEditor
              document={displayedReview.document}
              {preferences}
              busy={review.kind === 'loading'}
            />
          {:else}<span class="spacer"></span>{/if}
        {/if}
        {#if selectedReviewRun}
          <RunOutput
            running={!selectedReviewRun.finished_at}
            recordedStatus={selectedReviewRun.status}
            outputPending={displayedReview.kind === 'revision' &&
              !!displayedReview.runOutputPending}
            outputUnavailable={displayedReview.kind === 'revision' &&
              !displayedReview.runOutputPending &&
              !!selectedReviewRun.finished_at &&
              !selectedReviewRun.result}
            result={selectedReviewRun.result && selectedReviewRun.finished_at
              ? {
                  ...selectedReviewRun.result,
                  participant_id: selectedReviewRun.participant_id,
                  author_display_name: selectedReviewRun.author_display_name,
                  recorded_at: selectedReviewRun.finished_at,
                }
              : undefined}
            author={runAuthor(
              selectedReviewRun.participant_id,
              selectedReviewRun.author_display_name,
            )}
            participantID={selectedReviewRun.participant_id}
          />
        {/if}
        {#if room.room.status === 'open' && execution.enabled && review.kind === 'live'}
          <RunOutput
            preparing={preparingRun}
            running={Boolean(visibleRun)}
            result={execution.output}
            author={runParticipantID
              ? runAuthor(
                  runParticipantID,
                  visibleRun?.author_display_name ??
                    execution.output?.author_display_name,
                )
              : ''}
            participantID={runParticipantID}
            diagnostic={runDiagnostic}
            mode={liveOutputMode ?? 'expanded'}
            onMode={(mode) => (liveOutputMode = mode)}
          />
        {/if}
        <footer class="status">
          <span aria-live="polite"
            >{room.room.status === 'closed'
              ? 'Closed'
              : role === 'delegated_reviewer'
                ? 'Read-only'
                : syncStatus}</span
          >{#if syncStatus === 'Room is full'}
            <button type="button" onclick={() => editor?.retryAdmission()}>
              Retry connection
            </button>
          {/if}{#if online}<span>{online} online</span>{/if}<span class="spacer"
          ></span>
          <SourceLink />
          <span class="document-size"
            >{summary.lines}
            {summary.lines === 1 ? 'line' : 'lines'} · {summary.chars} chars</span
          >
          <span>Ln {summary.line}, Col {summary.column}</span>
          <span>UTF-8</span>
          {#if room.settings.allowed_languages.length > 1}
            <select
              aria-label="Syntax language"
              value={review.kind === 'live'
                ? room.document.language
                : (review.document?.language ?? room.document.language)}
              disabled={review.kind !== 'live' ||
                !room.rights.can_edit ||
                languagePending}
              onchange={(event) => void changeLanguage(event)}
            >
              {#each room.settings.allowed_languages as id (id)}<option
                  value={id}>{languageLabel(id)}</option
                >{/each}
            </select>
          {:else}
            <span
              >{languageLabel(
                review.kind === 'live'
                  ? room.document.language
                  : (review.document?.language ?? room.document.language),
              )}</span
            >
          {/if}
        </footer>
        <div
          class="room-feedback"
          class:notice-active={!!noticeStatus}
          role="status"
        >
          {#if roomFeedback}<span>{roomFeedback}</span>{/if}
          {#if noticeStatus}
            <span
              out:fade={{
                duration: matchMedia('(prefers-reduced-motion: reduce)').matches
                  ? 0
                  : 180,
              }}
            >
              {noticeStatus}
            </span>
          {/if}
        </div>
        {#each recoveryDrafts as draft (draft)}
          <div class="recording-notice">
            <span role="status">{draft.message}</span>
            <button
              type="button"
              class="ghost"
              onclick={() => void copy('Local draft', draft.text, true)}
              >Copy local draft</button
            >
            <button
              type="button"
              class="ghost"
              onclick={() =>
                (recoveryDrafts = recoveryDrafts.filter(
                  (entry) => entry !== draft,
                ))}>Dismiss draft</button
            >
          </div>
        {/each}
        {#if syncStatus === 'Sync error'}
          <div class="recording-notice">
            <button
              type="button"
              class="ghost"
              disabled={reloading}
              onclick={() => void reloadSyncedCode()}>Reload synced code</button
            >
          </div>
        {/if}
      </div>
      {#if room.rights.can_review && reviewOpen}
        <ReviewPanel
          {alias}
          refreshIntervalMS={room.settings.history!.refresh_interval_ms}
          {reviewReset}
          {atFinal}
          {noteFocus}
          addLiveNote={!mountedTimeline &&
          role === 'reviewer' &&
          room.room.status === 'open' &&
          review.kind === 'live'
            ? startLiveNote
            : undefined}
          bind:noteDraft
          finalEvent={finalVersion?.event}
          isLive={review.kind === 'live' && room.room.status === 'open'}
          showClock={(status) =>
            (reviewClock = { status, receivedAt: performance.now() })}
          canWriteNotes={role === 'reviewer'}
          canCreateNote={displayedReview.kind === 'revision'}
          {timelineSelectionCut}
          acceptCut={(cut, signal, runs) =>
            void historyView.refreshSelectedRun(cut, signal, runs)}
          showTimeline={(data, runs, extra, cut) => {
            if (data) mountedTimeline = true;
            timelineCut = cut;
            timelineExtra = extra;
            reviewTimeline = data;
            timelineRuns = runs;
          }}
          closed={room.room.status === 'closed'}
          revision={displayedReview.kind === 'revision'
            ? displayedReview.document.revision
            : displayedReview.kind === 'live'
              ? undefined
              : (displayedReview.document?.revision ??
                displayedReview.revision)}
          authors={new Map(
            peers.map(({ participant_id, display_name }) => [
              participant_id,
              display_name,
            ]),
          )}
          selectedRunID={selectedReviewRun?.run_id}
          selectedEvent={displayedReview.kind === 'revision'
            ? displayedReview.document.event_seq
            : undefined}
          select={(revision, event) =>
            historyView.selectRevision(revision, event, true)}
          selectRun={(run, through) =>
            historyView.selectRun(run, through, true)}
          cancelSelection={() => historyView.cancelSelection()}
          live={latest}
          hide={() => void hideHistory()}
        />
      {/if}
    </main>
  {:else if previewGrant !== undefined}
    {@render reviewerChoice(previewGrant)}
  {:else if entry}
    <main class="route-message">
      <section class="entry room-entry">
        <h1>Join {alias}</h1>
        {#if entryAvailability?.opens_at}
          <p>Opens {localDeadline(entryAvailability.opens_at)}</p>
        {/if}
        {#if !entry.secret && entryAvailability?.state !== 'closed' && entryAvailability?.runtime?.preload_policy.preload_mode === 'before_join'}
          <RuntimePreload
            runtime={entryAvailability.runtime}
            preparation={entryPreparation}
            preload={() => void entryState.preload()}
          />
        {/if}
        {@render entryForm()}
      </section>
    </main>
  {:else}
    <main class="route-message" aria-live="polite">
      <h1>{error || 'Loading room…'}</h1>
      {#if error}<button type="button" onclick={onHome}>Back to home</button
        >{/if}
    </main>
  {/if}
  {#if room && previewGrant !== undefined}
    <Dialog title="Reviewer access" onClose={leavePreview} wide>
      {@render reviewerChoice(previewGrant)}
    </Dialog>
  {/if}
  {#if room && entry}
    <Dialog title="Reviewer name" onClose={() => (entry = undefined)}>
      {@render entryForm()}
    </Dialog>
  {/if}
  {#if share}
    <Dialog title={share.title} onClose={() => (share = undefined)}>
      {#if share.multiline}
        <textarea
          class="field"
          aria-label={share.title}
          value={share.value}
          readonly
          onfocus={(event) => event.currentTarget.select()}
        ></textarea>
      {:else}
        <input
          class="field"
          aria-label={share.title}
          value={share.value}
          readonly
          onfocus={(event) => event.currentTarget.select()}
        />
      {/if}
      <form class="dialog-actions" method="dialog">
        <button type="submit">Done</button>
      </form>
    </Dialog>
  {/if}
  {#if showAccess}
    <ReviewerAccess onClose={() => (showAccess = false)} onSubmit={upgrade} />
  {/if}
  {#if showClose}
    <Dialog title="End room?" onClose={() => (showClose = false)}>
      <p>
        Editing stops immediately. Reviewers can still view and export the
        history until the room is deleted.
      </p>
      {#if pendingBeforeClose}<p>
          Some local edits are awaiting confirmation. You can copy the local
          code after ending the room.
        </p>{/if}
      {#if closeError}<p class="error" role="alert">{closeError}</p>{/if}
      <form class="dialog-actions" onsubmit={(event) => void endRoom(event)}>
        <button type="button" onclick={() => (showClose = false)}>Cancel</button
        >
        <button type="submit" class="danger-action" disabled={closingRoom}
          >End room</button
        >
      </form>
    </Dialog>
  {/if}
  {#if showRename}
    <Dialog title="Change display name" onClose={() => (showRename = false)}>
      <form class="editor-settings" onsubmit={(event) => void saveName(event)}>
        <label for="display-name">Display name</label>
        <input
          class="field"
          id="display-name"
          bind:value={draftName}
          autocomplete="nickname"
          required
        />
        {#if renameError}<p class="error" role="alert">{renameError}</p>{/if}
        <div class="dialog-actions">
          <button type="button" onclick={() => (showRename = false)}
            >Cancel</button
          >
          <button
            type="submit"
            class="primary"
            disabled={savingName ||
              !room?.rights.can_edit ||
              !draftName.trim() ||
              draftName.trim() === displayName}>Save</button
          >
        </div>
      </form>
    </Dialog>
  {/if}
  {#if showSettings}
    <Dialog title="Editor settings" onClose={() => (showSettings = false)}>
      <form class="editor-settings" onsubmit={saveSettings}>
        <label for="font-family">Font</label>
        <select
          id="font-family"
          class="field"
          bind:value={draftPreferences.fontFamily}
        >
          {#each editorFonts as font (font)}
            <option value={font}>{font}</option>
          {/each}
        </select>
        <code
          class="font-preview"
          style:font-family={`"${draftPreferences.fontFamily}", var(--mono)`}
          style:font-size={`${draftPreferences.fontSize}px`}
          >// Aa Яя 0O 1l =&gt;</code
        >
        <label for="font-size">Font size</label>
        <select
          id="font-size"
          class="field"
          bind:value={draftPreferences.fontSize}
        >
          {#each [12, 14, 16, 18, 20] as size (size)}<option value={size}
              >{size} px</option
            >{/each}
        </select>
        <label for="tab-size">Tab size</label>
        <select
          id="tab-size"
          class="field"
          bind:value={draftPreferences.tabSize}
          aria-describedby="tab-hint"
        >
          {#each [2, 4, 8] as size (size)}<option value={size}
              >{size} spaces</option
            >{/each}
        </select>
        <p id="tab-hint" class="tab-hint">
          Press Esc, then Tab to move focus out of the editor.
        </p>
        <label class="wrap-option"
          ><input type="checkbox" bind:checked={draftPreferences.wrap} /> Word wrap</label
        >
        <div class="dialog-actions">
          <button type="button" onclick={() => (showSettings = false)}
            >Cancel</button
          >
          <button type="submit" class="primary">Save</button>
        </div>
      </form>
    </Dialog>
  {/if}
</Shell>

<style>
  .menu-divider {
    width: calc(100% - 16px);
    margin: 4px 8px;
    border: 0;
    border-top: 1px solid var(--border);
  }

  .room-entry {
    width: min(390px, calc(100vw - 50px));
    text-align: left;
  }

  .opening-clock {
    display: grid;
    justify-items: center;
    gap: 5px;
    padding: 18px 0 2px;
    color: var(--muted);
  }
  .opening-clock strong {
    font-size: clamp(32px, 8vw, 46px);
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }
  .opening-clock span {
    font-size: 12px;
  }

  .review-role {
    background: var(--accent-soft);
    color: var(--accent);
    border-radius: 4px;
    padding: 4px 7px;
    font-size: 11px;
    font-weight: 650;
    white-space: nowrap;
  }
  @media (max-width: 650px) {
    .review-role {
      display: none;
    }
  }
  .live-surface {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .live-surface[hidden] {
    display: none;
  }
  .danger-action {
    color: var(--danger);
    background: var(--danger-bg);
  }
  .room-feedback {
    position: fixed;
    bottom: 45px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 4;
    display: grid;
    justify-items: center;
    gap: 5px;
    pointer-events: none;
    width: max-content;
    max-width: 90vw;
  }
  .room-feedback.notice-active {
    z-index: 25;
  }
  .room-feedback span {
    padding: 8px 12px;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .recording-notice {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 4px 13px;
    font-size: 12px;
    color: var(--accent);
    background: var(--accent-soft);
    border-bottom: 1px solid var(--border);
  }
  .editor-settings-button {
    flex-shrink: 0;
  }
  .display-name {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: clamp(70px, 22vw, 180px);
    min-height: 28px;
    padding: 3px 7px;
    border: 1px solid var(--peer-color);
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
  }
  .display-name span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .display-name .icon {
    width: 13px;
    height: 13px;
    color: var(--peer-color);
  }
  @media (max-width: 480px) {
    .display-name {
      flex-shrink: 0;
      max-width: 25vw;
    }
    .editor-settings-button {
      width: 34px;
      padding: 6px;
    }
    .editor-settings-button span {
      display: none;
    }
  }
  .execution-toggle[aria-disabled='true'] {
    cursor: wait;
  }
  .execution-state {
    margin-inline-start: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
    font-size: 11px;
  }
  .switch-track {
    display: inline-flex;
    align-items: center;
    width: 23px;
    height: 13px;
    padding: 2px;
    border-radius: 999px;
    background: var(--muted);
  }
  .switch-track::after {
    content: '';
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--surface);
  }
  [aria-checked='true'] .switch-track {
    justify-content: flex-end;
    background: var(--live);
  }
  .execution-error {
    margin: 4px 11px;
    font-size: 12px;
  }
  .editor-settings label {
    display: block;
    margin: 12px 0 7px;
    font-size: 12px;
    font-weight: 650;
  }
  .font-preview {
    display: block;
    margin-top: 6px;
    padding: 8px 11px;
    border-radius: var(--radius);
    background: var(--panel);
  }
  .tab-hint {
    margin: 6px 0 0;
    color: var(--muted);
    font-size: 12px;
  }
  .editor-settings .wrap-option {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .error {
    color: var(--danger);
  }
</style>
