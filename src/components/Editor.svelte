<script lang="ts">
  import { onMount } from 'svelte';
  import {
    ChangeSet,
    Compartment,
    EditorState,
    type Transaction,
  } from '@codemirror/state';
  import { EditorView } from '@codemirror/view';
  import { getSyncedVersion, sendableUpdates } from '@codemirror/collab';
  import { openSearchPanel } from '@codemirror/search';
  import type { Bootstrap } from '../lib/contracts';
  import { jsonBody, request, roomEndpoint } from '../lib/api';
  import { classify } from '../lib/editor/input';
  import { loadLanguage } from '../lib/editor/languages';
  import {
    PresenceRoster,
    presenceDecorations,
    presenceEffect,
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
    onSyncStatus,
    onDurableEvent,
    onPeers,
    connect,
    canEdit = false,
  }: {
    snapshot: Bootstrap;
    language: string;
    preferences: LocalEditorSettings;
    onSummary: (summary: ReturnType<typeof editorSummary>) => void;
    onLanguageError: () => void;
    onSyncStatus: (status: SyncStatus) => void;
    onDurableEvent: (event: DurableEvent) => void;
    onPeers: (entries: PresenceEntry[], online: number) => void;
    connect: boolean;
    canEdit?: boolean;
  } = $props();

  let host: HTMLDivElement;
  let view = $state.raw<EditorView>();
  const access = new Compartment();
  const editing = (allowed: boolean) => [
    EditorState.readOnly.of(!allowed),
    EditorView.editable.of(allowed),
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
    const boundaryRequests = new WeakMap<
      Transaction,
      'cursor_move' | 'disconnect'
    >();
    const inputTiming = new WeakMap<Transaction, number>();
    let previousTyping: number | undefined;
    let latestEdit: Transaction | undefined;
    let lastBoundary = 0;
    let seq = 0;
    let pendingPresence: ReturnType<typeof setTimeout> | undefined;
    let frame: number | undefined;
    let snapshotPending = false;
    let presenceEpoch = 0;
    let connected = false;

    function renderPeers() {
      if (frame !== undefined || lifetime.signal.aborted) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const now = performance.now();
        const visible = roster.visible(sendableUpdates(editor.state), now);
        const remote = visible.filter(
          ({ client }) => client.client_id !== snapshot.client_id,
        );
        editor.dispatch({
          effects: presenceEffect(remote, editor.state.doc.length),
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
      });
    }

    function updatePresence() {
      if (pendingPresence !== undefined || !connected) return;
      pendingPresence = setTimeout(() => {
        pendingPresence = undefined;
        publishPresence();
      }, policy.update_interval_ms);
    }

    async function readPresence() {
      if (snapshotPending || !connected || lifetime.signal.aborted) return;
      snapshotPending = true;
      const requestEpoch = presenceEpoch;
      try {
        const result = await request<{ clients: PresenceEntry[] }>(
          `${endpoint}/presence`,
          { signal: lifetime.signal },
        );
        if (
          !lifetime.signal.aborted &&
          requestEpoch === presenceEpoch &&
          Array.isArray(result.clients)
        ) {
          roster.replace(result.clients, performance.now());
          renderPeers();
        }
      } catch {
        /* The edit stream remains usable without a presence snapshot. */
      } finally {
        snapshotPending = false;
      }
    }

    function sendBoundary(
      revision: number,
      reason: 'cursor_move' | 'disconnect',
    ) {
      if (revision <= lastBoundary) return;
      lastBoundary = revision;
      void request(`${endpoint}/history-boundary`, {
        method: 'POST',
        keepalive: reason === 'disconnect',
        ...jsonBody({
          client_id: snapshot.client_id,
          through_revision: revision,
          reason,
        }),
      }).catch(() => undefined);
    }

    function boundary(reason: 'cursor_move' | 'disconnect') {
      previousTyping = undefined;
      if (!latestEdit) return;
      const revision = confirmed.get(latestEdit);
      if (revision !== undefined) sendBoundary(revision, reason);
      else boundaryRequests.set(latestEdit, reason);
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
          if (transaction.docChanged) latestEdit = transaction;
          if (kind === 'cursor_move') boundary('cursor_move');
          else if (kind === 'typing' && connected) {
            const now = performance.now();
            if (previousTyping !== undefined)
              inputTiming.set(transaction, Math.round(now - previousTyping));
            previousTyping = now;
          } else if (kind !== 'none') previousTyping = undefined;
          controller.dispatch(transaction);
        }
      },
      state: createLive(snapshot, preferences, [
        access.of(editing(canEdit)),
        presenceDecorations,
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
    onSummary(editorSummary(editor.state));
    if (connect) {
      controller = new SyncController({
        clientID: snapshot.client_id,
        protocolVersion: snapshot.settings.protocol_version,
        initialCursor: snapshot.initial_event_seq,
        policy: snapshot.settings.sync,
        maxDocumentBytes: snapshot.settings.limits.max_document_bytes,
        transport: browserTransport(snapshot.room.alias, snapshot.client_id),
        getState: () => editor.state,
        apply: (transactions) => editor.update(transactions),
        describeUpdate,
        onStatus: (status) => {
          const wasConnected = connected;
          connected = status === 'Synced' || status === 'Saving';
          if (!connected) previousTyping = undefined;
          if (connected && !wasConnected) {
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
          }
          renderPeers();
          onDurableEvent(event);
        },
        onPresence: (notice) => {
          presenceEpoch++;
          if (notice.type === 'presence.left')
            roster.remove(notice.payload.client_id);
          else if (notice.payload?.client)
            roster.receive(notice.payload, performance.now());
          renderPeers();
        },
        onOwnAccepted: (origin, revision) => {
          confirmed.set(origin, revision);
          const reason = boundaryRequests.get(origin);
          if (reason) {
            boundaryRequests.delete(origin);
            sendBoundary(revision, reason);
          }
        },
      });
      if (navigator.onLine) void controller.reconnect();
      else controller.setOnline(false);
    }
    const heartbeat = connect
      ? setInterval(() => {
          publishPresence();
          void readPresence();
          renderPeers();
        }, policy.heartbeat_interval_ms)
      : undefined;
    const online = () => controller?.setOnline(true);
    const offline = () => controller?.setOnline(false);
    const guard = (event: BeforeUnloadEvent) => {
      if (!sendableUpdates(editor.state).length) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('beforeunload', guard);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('beforeunload', guard);
      boundary('disconnect');
      lifetime.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (heartbeat !== undefined) clearInterval(heartbeat);
      if (pendingPresence !== undefined) clearTimeout(pendingPresence);
      controller?.dispose();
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

  export function search() {
    if (view) openSearchPanel(view);
  }
  export function readLocal() {
    return view?.state.doc.toString();
  }
  export function hasPending() {
    return view ? sendableUpdates(view.state).length > 0 : false;
  }
  export function acceptedRevision() {
    return view ? getSyncedVersion(view.state) : undefined;
  }
</script>

<div
  class="editor-host"
  bind:this={host}
  style:--editor-font-size={`${preferences.fontSize}px`}
></div>
