<script lang="ts">
  import { jsonBody, request, roomEndpoint } from '../lib/api';
  import { onMount } from 'svelte';
  import {
    ChangeSet,
    Compartment,
    EditorState,
    type Transaction,
  } from '@codemirror/state';
  import { EditorView } from '@codemirror/view';
  import { getSyncedVersion, sendableUpdates } from '@codemirror/collab';
  import type { Bootstrap } from '../lib/contracts';
  import { classify } from '../lib/editor/input';
  import { loadLanguage } from '../lib/editor/languages';
  import {
    PresenceRoster,
    presenceDecorations,
    presenceEffect,
    remoteCursorLabels,
    project,
    type PresenceEntry,
  } from '../lib/editor/presence';
  import type { DurableEvent, WireEdit } from '../lib/sync/consumer';
  import { SyncController, type SyncStatus } from '../lib/sync/controller';
  import { browserTransport } from '../lib/sync/transport';
  import {
    createLive,
    editorSummary,
    languageSelector,
    preferencesEffect,
    type LocalEditorSettings,
  } from '../lib/editor/live';

  let {
    snapshot,
    language,
    preferences,
    onSummary,
    onLanguageError,
    onRejectedEdit,
    onBoundaryUnavailable,
    onSyncStatus,
    onAccessLost,
    onExamStateChanged,
    onDurableEvent,
    onPeers,
    onCursorFallback,
    highlightedParticipant,
    connect,
    canEdit = false,
  }: {
    snapshot: Bootstrap;
    language: string;
    preferences: LocalEditorSettings;
    onSummary: (summary: ReturnType<typeof editorSummary>) => void;
    onLanguageError: () => void;
    onRejectedEdit: (reason: 'document' | 'batch', text: string) => void;
    onBoundaryUnavailable: () => void;
    onSyncStatus: (status: SyncStatus) => void;
    onAccessLost?: () => void;
    onExamStateChanged?: () => void;
    onDurableEvent: (event: DurableEvent) => void;
    onPeers: (entries: PresenceEntry[], online: number) => void;
    onCursorFallback: (labels: string[]) => void;
    highlightedParticipant?: string;
    connect: boolean;
    canEdit?: boolean;
  } = $props();

  let host: HTMLDivElement;
  let liveController: SyncController | undefined;
  let closeLive: (() => void) | undefined;
  let refreshPeers = $state.raw<() => void>();
  let locatePeer: ((participantID: string) => void) | undefined;
  let view = $state.raw<EditorView>();
  const access = new Compartment();
  const keyboardHelpID = $props.id();
  const editing = (allowed: boolean) => [
    EditorState.readOnly.of(!allowed),
    EditorView.editable.of(allowed),
    EditorView.contentAttributes.of(
      allowed ? { 'aria-describedby': keyboardHelpID } : {},
    ),
  ];
  const selector = languageSelector(
    (effect) => view?.dispatch({ effects: effect }),
    loadLanguage,
  );

  onMount(() => {
    let controller: SyncController | undefined;
    const lifetime = new AbortController();
    const endpoint = roomEndpoint(snapshot.room.alias);
    const policy = snapshot.settings.presence;
    const roster = new PresenceRoster(
      snapshot.initial_revision,
      policy.ttl_ms,
      512,
    );
    const confirmed = new WeakMap<Transaction, number>();
    const inputTiming = new WeakMap<Transaction, number>();
    let previousTyping: number | undefined;
    let latestEdit: Transaction | undefined;
    let lastCursorOrigin: Transaction | undefined;
    let seq = 0;
    let pendingPresence: ReturnType<typeof setTimeout> | undefined;
    let cursorTimer: ReturnType<typeof setTimeout> | undefined;
    let lastCursorActivity = performance.now();
    let frame: number | undefined;
    let snapshotRequest: Promise<void> | undefined;
    let authorRetry: ReturnType<typeof setTimeout> | undefined;
    let presenceEpoch = 0;
    let renameEpoch = 0;
    let connected = false;
    let contextSequence = 0;
    let lastContext = '';
    let contextEpoch = 0;
    let contextUncertain = false;
    let contextAbort = new AbortController();
    let contextRequest = Promise.resolve();
    function reportContext(initial = false) {
      if (!connected || !snapshot.report_context) return;
      const hidden = document.visibilityState === 'hidden';
      const unfocused = !document.hasFocus();
      const state = `${hidden}:${unfocused}`;
      if (!initial && !contextUncertain && state === lastContext) return;
      lastContext = state;
      const epoch = contextEpoch;
      const outgoing = contextAbort;
      contextRequest = contextRequest.then(async () => {
        if (!connected || epoch !== contextEpoch || lifetime.signal.aborted)
          return;
        try {
          await request(`${roomEndpoint(snapshot.room.alias)}/review-context`, {
            method: 'POST',
            signal: AbortSignal.any([
              lifetime.signal,
              outgoing.signal,
              AbortSignal.timeout(3000),
            ]),
            ...jsonBody({
              client_id: snapshot.client_id,
              sequence: ++contextSequence,
              initial: initial || contextUncertain,
              page_hidden: hidden,
              window_unfocused: unfocused,
            }),
          });
          if (epoch === contextEpoch) contextUncertain = false;
        } catch {
          if (epoch === contextEpoch) contextUncertain = true;
        }
      });
    }
    const contextChanged = () => reportContext();

    function renderPeers() {
      if (frame !== undefined || lifetime.signal.aborted) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const now = performance.now();
        const visible = roster.visible(sendableUpdates(editor.state), now);
        const { remote, delay } = roster.cursors(
          visible,
          snapshot.client_id,
          now,
          policy.cursor_idle_timeout_ms,
          highlightedParticipant,
        );
        clearTimeout(cursorTimer);
        if (Number.isFinite(delay))
          cursorTimer = setTimeout(renderPeers, Math.min(2_147_483_647, delay));
        editor.dispatch({
          effects: presenceEffect(
            remote,
            editor.state.doc.length,
            highlightedParticipant,
          ),
        });
        onPeers(visible, roster.online(now));
      });
    }

    function publishPresence() {
      if (!controller || !connected) return;
      const state = editor.state;
      const selection = project(state.selection, sendableUpdates(state));
      if (
        selection.selections.length >
        snapshot.settings.limits.max_selections_per_client
      ) {
        selection.selections = [selection.selections[selection.primary]];
        selection.primary = 0;
      }
      controller.sendPresence({
        ...selection,
        client_id: snapshot.client_id,
        presence_seq: ++seq,
        revision: getSyncedVersion(state),
        cursor_idle_ms: Math.min(
          Number.MAX_SAFE_INTEGER,
          Math.max(0, Math.floor(performance.now() - lastCursorActivity)),
        ),
      });
    }

    function updatePresence() {
      if (pendingPresence !== undefined || !connected) return;
      pendingPresence = setTimeout(() => {
        pendingPresence = undefined;
        publishPresence();
      }, policy.update_interval_ms);
    }

    function readPresence() {
      if (lifetime.signal.aborted || controller?.isPolling) return;
      return (snapshotRequest ??= fetchPresence().finally(() => {
        snapshotRequest = undefined;
      }));
    }

    async function fetchPresence() {
      const requestEpoch = presenceEpoch;
      try {
        const result = await request<{ clients: PresenceEntry[] }>(
          `${endpoint}/presence`,
          { signal: lifetime.signal },
        );
        if (
          !lifetime.signal.aborted &&
          !controller?.isPolling &&
          requestEpoch === presenceEpoch &&
          Array.isArray(result.clients)
        ) {
          roster.replace(result.clients, performance.now());
          renderPeers();
        }
      } catch {
        /* The edit stream remains usable without a presence snapshot. */
      }
    }

    async function refreshRunAuthor(participantID: string) {
      if (
        controller?.isPolling ||
        authorRetry !== undefined ||
        roster.hasParticipant(participantID, performance.now())
      )
        return;
      await readPresence();
      if (
        lifetime.signal.aborted ||
        authorRetry !== undefined ||
        roster.hasParticipant(participantID, performance.now())
      )
        return;
      // The durable start can arrive before the first ephemeral presence.
      authorRetry = setTimeout(
        () => {
          authorRetry = undefined;
          void readPresence();
        },
        Math.max(250, policy.update_interval_ms),
      );
    }

    async function sendBoundary(
      revision: number,
      reason: 'cursor_move' | 'disconnect',
      signal: AbortSignal | undefined,
    ) {
      await request(`${endpoint}/history-boundary`, {
        method: 'POST',
        keepalive: reason === 'disconnect',
        signal,
        ...jsonBody({
          client_id: snapshot.client_id,
          through_revision: revision,
          reason,
        }),
      });
    }

    function cursorBoundary() {
      previousTyping = undefined;
      if (!latestEdit || lastCursorOrigin === latestEdit) return;
      lastCursorOrigin = latestEdit;
      controller?.markCursorBoundary(latestEdit, confirmed.get(latestEdit));
    }

    function describeUpdate(origin: Transaction): Omit<WireEdit, 'changes'> {
      const kind = classify(origin);
      if (kind === 'none' || kind === 'cursor_move' || kind === 'backlog')
        return {};
      const elapsed = inputTiming.get(origin);
      return elapsed === undefined
        ? { input_kind: kind }
        : { input_kind: kind, client_elapsed_ms: elapsed };
    }

    const editor = new EditorView({
      parent: host,
      dispatchTransactions: (transactions, current) => {
        if (!controller) {
          current.update(transactions);
          return;
        }
        for (const transaction of transactions) {
          const kind = classify(transaction);
          if (kind === 'cursor_move') cursorBoundary();
          const typedAt =
            kind === 'typing' && connected ? performance.now() : undefined;
          if (typedAt !== undefined) {
            if (previousTyping !== undefined)
              inputTiming.set(
                transaction,
                Math.round(typedAt - previousTyping),
              );
          }
          if (!controller.dispatch(transaction)) break;
          if (transaction.docChanged) latestEdit = transaction;
          if (kind !== 'none') {
            previousTyping = typedAt;
            lastCursorActivity = performance.now();
          }
        }
      },
      state: createLive(snapshot, preferences, [
        access.of(editing(canEdit)),
        presenceDecorations,
        remoteCursorLabels(onCursorFallback),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet) {
            onSummary(editorSummary(update.state));
            if (connect) {
              renderPeers();
              updatePresence();
            }
          }
        }),
      ]),
    });
    view = editor;
    refreshPeers = renderPeers;
    locatePeer = (participantID) => {
      if (lifetime.signal.aborted) return;
      const now = performance.now();
      const position = roster.cursorPosition(
        roster.visible(sendableUpdates(editor.state), now),
        participantID,
        snapshot.client_id,
        editor.state.doc.length,
      );
      if (position === undefined) return;
      editor.dispatch({
        effects: EditorView.scrollIntoView(position, { y: 'center' }),
      });
    };
    onSummary(editorSummary(editor.state));
    if (connect) {
      controller = new SyncController({
        clientID: snapshot.client_id,
        protocolVersion: snapshot.settings.protocol_version,
        initialCursor: snapshot.initial_event_seq,
        policy: snapshot.settings.sync,
        maxDocumentBytes: snapshot.settings.limits.max_document_bytes,
        transport: browserTransport(
          snapshot.room.alias,
          snapshot.client_id,
          snapshot.sync_metrics_enabled === true,
        ),
        getState: () => editor.state,
        apply: (transactions) => editor.update(transactions),
        describeUpdate,
        onRejectedEdit,
        onBoundaryUnavailable,
        sendCursorBoundary: (revision, signal) =>
          sendBoundary(revision, 'cursor_move', signal),
        onExamStateChanged,
        onAccessLost,
        onStatus: (status) => {
          const wasConnected = connected;
          connected = status === 'Synced' || status === 'Saving';
          if (connected && !wasConnected) onExamStateChanged?.();
          if (!connected) {
            previousTyping = undefined;
            if (wasConnected) {
              presenceEpoch++;
              contextEpoch++;
              contextAbort.abort();
              contextAbort = new AbortController();
              contextRequest = Promise.resolve();
            }
          }
          if (connected && !wasConnected) {
            reportContext(true);
            updatePresence();
            void readPresence();
          }
          onSyncStatus(status);
        },
        onEvent: (event) => {
          if (event.type === 'edit.accepted') {
            const { base_revision, updates } = event.payload;
            for (const [index, edit] of updates.entries())
              roster.advance(
                base_revision + index + 1,
                ChangeSet.fromJSON(edit.changes),
              );
          } else if (
            event.type === 'participant.renamed' &&
            typeof event.payload.participant_id === 'string' &&
            typeof event.payload.display_name === 'string'
          ) {
            renameEpoch++;
            presenceEpoch++;
            roster.rename(
              event.payload.participant_id,
              event.payload.display_name,
              event.event_seq,
              performance.now(),
            );
          } else if (
            event.type === 'execution.started' &&
            typeof event.payload.participant_id === 'string'
          ) {
            void refreshRunAuthor(event.payload.participant_id);
          }
          renderPeers();
          onDurableEvent(event);
        },
        presenceRenameEpoch: () => renameEpoch,
        onPresenceSnapshot: (clients) => {
          roster.replace(clients, performance.now());
          renderPeers();
        },
        onPresence: (notice) => {
          presenceEpoch++;
          if (notice.type === 'presence.left')
            roster.remove(notice.payload.client_id);
          else if (notice.payload?.client)
            roster.receive(notice.payload, performance.now());
          renderPeers();
        },
        onOwnAccepted: (origin, revision) => confirmed.set(origin, revision),
      });
      liveController = controller;
      if (navigator.onLine) void controller.reconnect();
      else controller.setOnline(false);
    }
    const heartbeat = connect
      ? setInterval(() => {
          publishPresence();
          if (connected) void readPresence();
          renderPeers();
        }, policy.heartbeat_interval_ms)
      : undefined;
    closeLive = () => {
      controller?.close();
      lifetime.abort();
      if (heartbeat !== undefined) clearInterval(heartbeat);
      if (pendingPresence !== undefined) clearTimeout(pendingPresence);
      clearTimeout(cursorTimer);
      clearTimeout(authorRetry);
    };
    const online = () => controller?.setOnline(true);
    const offline = () => controller?.setOnline(false);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    if (snapshot.report_context) {
      document.addEventListener('visibilitychange', contextChanged);
      window.addEventListener('blur', contextChanged);
      window.addEventListener('focus', contextChanged);
    }
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', contextChanged);
      window.removeEventListener('blur', contextChanged);
      window.removeEventListener('focus', contextChanged);
      const lastRevision = latestEdit && confirmed.get(latestEdit);
      if (lastRevision !== undefined && !lifetime.signal.aborted)
        void sendBoundary(lastRevision, 'disconnect', undefined).catch(
          () => undefined,
        );
      lifetime.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (heartbeat !== undefined) clearInterval(heartbeat);
      if (pendingPresence !== undefined) clearTimeout(pendingPresence);
      clearTimeout(cursorTimer);
      if (authorRetry !== undefined) clearTimeout(authorRetry);
      closeLive = undefined;
      refreshPeers = undefined;
      locatePeer = undefined;
      controller?.dispose();
      if (liveController === controller) liveController = undefined;
      selector.dispose();
      editor.destroy();
    };
  });

  $effect(() => {
    const id = language;
    if (view) void selector.select(id).catch(onLanguageError);
  });

  $effect(() => {
    view?.dispatch({
      effects: [
        preferencesEffect(preferences),
        access.reconfigure(editing(canEdit)),
      ],
    });
  });

  $effect(() => {
    highlightedParticipant;
    refreshPeers?.();
  });

  export function goToParticipant(participantID: string) {
    locatePeer?.(participantID);
  }

  export function close() {
    closeLive?.();
  }

  export function retryAdmission() {
    liveController?.retryAdmission();
  }

  export function flushForRun(signal: AbortSignal) {
    const current = liveController;
    if (!current) return Promise.reject(new Error('The editor is unavailable'));
    return current.flushForRun(signal);
  }

  export function confirmedDocument() {
    return liveController?.confirmedDocument();
  }

  export function readLocal() {
    return view?.state.doc.toString();
  }
  export function hasPending() {
    return view ? sendableUpdates(view.state).length > 0 : false;
  }
</script>

<div
  class="editor-host"
  bind:this={host}
  style:--editor-font-size={`${preferences.fontSize}px`}
  style:--editor-font-family={`"${preferences.fontFamily}", var(--mono)`}
></div>
<span id={keyboardHelpID} hidden>
  Tab indents. Shift plus Tab removes an indent. Press Escape, then Tab to move
  focus out of the editor.
</span>
