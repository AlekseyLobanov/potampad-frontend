import { randomBrowserUUID } from '../browser-profile';
import { getSyncedVersion, sendableUpdates } from '@codemirror/collab';
import type { EditorState, Text, Transaction } from '@codemirror/state';
import { ApiError } from '../api';
import type { RoomPolicy } from '../contracts';
import type { PresenceEntry, PresenceUpdate } from '../editor/presence';
import {
  canonicalTransactions,
  type DurableEvent,
  type Push,
  type Receipt,
  type WireEdit,
} from './consumer';
import {
  isRoomFull,
  SyncProtocolError,
  type Connection,
  type PresenceNotice,
  type SyncTransport,
} from './transport';
import { SyncMeasurements } from './measurements';

export type SyncStatus =
  | 'Synced'
  | 'Saving'
  | 'Reconnecting'
  | 'Offline · pending'
  | 'Closed'
  | 'Room is full'
  | 'Read-only'
  | 'Sync error'
  | 'Update required';

export interface ConfirmedDocument {
  source: string;
  revision: number;
  eventSeq: number;
}

interface ControllerOptions {
  clientID: string;
  protocolVersion: number;
  initialCursor: number;
  policy: RoomPolicy['sync'];
  maxDocumentBytes?: number;
  transport: SyncTransport;
  getState(): EditorState;
  apply(transactions: readonly Transaction[]): void;
  onStatus(status: SyncStatus): void;
  onAccessLost?(): void;
  onExamStateChanged?(): void;
  onEvent?(event: DurableEvent, transactions: readonly Transaction[]): void;
  onPresence?(notice: PresenceNotice): void;
  presenceRenameEpoch?(): number;
  onPresenceSnapshot?(clients: PresenceEntry[]): void;
  onOwnAccepted?(origin: Transaction, revision: number): void;
  describeUpdate?(origin: Transaction): Omit<WireEdit, 'changes'>;
  onRejectedEdit?(reason: 'document' | 'batch', text: string): void;
  sendCursorBoundary?(revision: number, signal: AbortSignal): Promise<void>;
  onBoundaryUnavailable?(): void;
  batchID?(): string;
}

const retrySteps: readonly number[] = [1000, 2000, 4000, 8000, 16_000, 30_000];
const stableConnectionMs = 30_000;
const maxTimerDelay = 2 ** 31 - 1;

export class SyncController {
  private cursor: number;
  private connection?: Connection;
  private lifetime?: AbortController;
  private inFlight?: Push;
  private acknowledged?: Receipt;
  private timer?: ReturnType<typeof setTimeout>;
  private recovery?: Promise<void>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryAt = 0;
  private retryStep = 0;
  private healthySince?: number;
  private stopped = false;
  private offline = false;
  private editBlocked = false;
  private roomFull = false;
  private useSSE = false;
  private triedWebSocket = false;
  private staleBase?: number;
  private retryingStale = false;
  private readonly measurements?: SyncMeasurements;
  private readonly encoder = new TextEncoder();
  private readonly runWaiters = new Set<() => void>();
  private readonly documentSizes = new WeakMap<Text, number>();
  private readonly backlog = new WeakSet<Transaction>();
  private readonly cursorBoundaries = new WeakSet<Transaction>();
  private boundaryRevision?: number;
  private boundaryRequest?: AbortController;
  private boundaryFailures = 0;

  constructor(private readonly options: ControllerOptions) {
    this.cursor = options.initialCursor;
    const reportMetrics = options.transport.reportMetrics?.bind(
      options.transport,
    );
    if (reportMetrics)
      this.measurements = new SyncMeasurements(
        reportMetrics,
        () => sendableUpdates(options.getState())[0]?.origin,
        () => this.offline,
      );
  }

  dispatch(transaction: Transaction): boolean {
    if (transaction.docChanged) {
      if (this.stopped || this.editBlocked) return false;
      const { maxDocumentBytes, policy } = this.options;
      const oversized =
        maxDocumentBytes !== undefined &&
        this.documentBytes(transaction.newDoc) > maxDocumentBytes;
      const { startState } = transaction;
      const batch = this.batchEnvelope(
        '00000000-0000-0000-0000-000000000000',
        getSyncedVersion(startState) + sendableUpdates(startState).length,
        [this.wireEdit(transaction.changes, transaction)],
        'backlog',
      );
      if (oversized || this.jsonBytes(batch) > policy.max_batch_bytes) {
        this.options.onRejectedEdit?.(
          oversized ? 'document' : 'batch',
          transaction.newDoc.toString(),
        );
        return false;
      }
    }
    if (transaction.docChanged) this.measurements?.startEdit(transaction);
    this.options.apply([transaction]);
    if (!transaction.docChanged) return true;
    if (!this.connection) this.backlog.add(transaction);
    if (this.offline) {
      this.options.onStatus('Offline · pending');
    } else if (this.connection && !this.inFlight) {
      this.options.onStatus('Saving');
      if (!this.timer)
        this.schedule(this.options.policy.batch_interval_ms, () => this.pump());
    }
    return true;
  }

  markCursorBoundary(origin: Transaction, revision?: number): void {
    if (!this.options.sendCursorBoundary || this.stopped) return;
    if (revision === undefined) {
      this.cursorBoundaries.add(origin);
      return;
    }
    this.boundaryRevision = revision;
    if (!this.inFlight) this.pump();
  }

  consume(event: DurableEvent): void {
    if (this.stopped) return;
    try {
      if (!this.applyEvent(event)) {
        // A stream can deliver events while its admission check is pending.
        // Retire that recovery so a new one can read the missing events.
        if (this.recovery) this.retry();
        else void this.reconnect();
      }
    } catch {
      this.stop('Sync error');
    }
  }

  reconnect(): Promise<void> {
    if (this.stopped || this.offline || this.roomFull) return Promise.resolve();
    const remaining = this.retryAt - performance.now();
    if (remaining > 0) {
      this.scheduleRecovery(remaining);
      return Promise.resolve();
    }
    if (this.recovery) return this.recovery;
    this.recovery = Promise.resolve()
      .then(() => this.recover())
      .finally(() => {
        this.recovery = undefined;
      });
    return this.recovery;
  }

  retryAdmission(): void {
    if (
      !this.roomFull ||
      this.stopped ||
      this.offline ||
      this.retryTimer !== undefined
    )
      return;
    const remaining = this.retryAt - performance.now();
    if (remaining > 0) {
      this.retryTimer = setTimeout(
        () => {
          this.retryTimer = undefined;
          this.retryAdmission();
        },
        Math.min(Math.ceil(remaining), maxTimerDelay),
      );
      return;
    }
    this.roomFull = false;
    void this.reconnect();
  }

  confirmedDocument(): ConfirmedDocument | undefined {
    if (
      !this.connection ||
      !this.lifetime ||
      this.lifetime.signal.aborted ||
      this.stopped ||
      this.offline ||
      this.editBlocked ||
      this.inFlight ||
      this.pending()
    )
      return;
    const state = this.options.getState();
    return {
      source: state.doc.toString(),
      revision: getSyncedVersion(state),
      eventSeq: this.cursor,
    };
  }

  flushForRun(signal: AbortSignal): Promise<ConfirmedDocument> {
    signal.throwIfAborted();
    if (this.editBlocked)
      return Promise.reject(new Error('The editor is read-only'));
    const stable = this.confirmedDocument();
    if (stable) return Promise.resolve(stable);
    const connectionSignal = this.lifetime?.signal;
    if (!this.connection || !connectionSignal || connectionSignal.aborted)
      return Promise.reject(new Error('The editor is reconnecting'));
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.runWaiters.delete(check);
        connectionSignal.removeEventListener('abort', abort);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => {
        cleanup();
        reject(new Error('Could not confirm the document'));
      };
      const check = () => {
        const document = this.confirmedDocument();
        if (document) {
          cleanup();
          resolve(document);
        } else if (!this.inFlight) {
          this.clearTimer();
          this.pump();
        }
      };
      this.runWaiters.add(check);
      connectionSignal.addEventListener('abort', abort, { once: true });
      signal.addEventListener('abort', abort, { once: true });
      check();
    });
  }

  setOnline(online: boolean): void {
    if (this.stopped || this.offline === !online) return;
    this.offline = !online;
    if (online) {
      void (this.recovery ?? Promise.resolve()).then(() => this.reconnect());
    } else {
      this.disconnect();
      if (!this.roomFull)
        this.options.onStatus(
          this.pending() ? 'Offline · pending' : 'Reconnecting',
        );
    }
  }

  /** Terminal server state received outside the sync stream. */
  close(): void {
    this.stop('Closed');
  }

  dispose(): void {
    this.stop();
  }

  get isPolling(): boolean {
    return this.connection?.kind === 'http';
  }

  sendPresence(update: PresenceUpdate): void {
    const signal = this.lifetime?.signal;
    if (signal && !signal.aborted)
      void this.connection?.presence?.(update, signal).catch(() => undefined);
  }

  private pending() {
    return sendableUpdates(this.options.getState()).length > 0;
  }

  private applyEvent(event: DurableEvent): boolean {
    if (
      !Number.isSafeInteger(event.event_seq) ||
      event.protocol_version !== this.options.protocolVersion
    ) {
      throw new TypeError('Invalid event envelope');
    }
    if (event.event_seq <= this.cursor) return true;
    if (event.event_seq !== this.cursor + 1) return false;
    const state = this.options.getState();
    const own =
      event.type === 'edit.accepted' &&
      event.payload.client_id === this.options.clientID
        ? sendableUpdates(state).slice(0, event.payload.updates.length)
        : [];
    const transactions = canonicalTransactions(state, event);
    if (transactions.length) this.options.apply(transactions);
    this.cursor = event.event_seq;
    if (event.type === 'edit.accepted') {
      for (const [index, { origin }] of own.entries()) {
        const revision = event.payload.base_revision + index + 1;
        if (this.cursorBoundaries.delete(origin))
          this.boundaryRevision = revision;
        this.measurements?.confirmEdit(origin);
        this.options.onOwnAccepted?.(origin, revision);
      }
    }
    if (
      event.type === 'edit.accepted' &&
      event.payload.client_id === this.options.clientID &&
      event.payload.batch_id === this.inFlight?.batch_id
    ) {
      this.clearTimer();
      this.inFlight = undefined;
      this.acknowledged = undefined;
      if (this.connection && !this.editBlocked) {
        this.options.onStatus(this.pending() ? 'Saving' : 'Synced');
        if (this.pending() || this.boundaryRevision !== undefined)
          this.schedule(this.options.policy.batch_interval_ms, () =>
            this.pump(),
          );
      }
    }
    if (this.retryingStale && !this.pending()) this.retryingStale = false;
    this.options.onEvent?.(event, transactions);
    if (event.type === 'room.closed') this.stop('Closed');
    else for (const ready of this.runWaiters) ready();
    return true;
  }

  private async catchUp(signal: AbortSignal): Promise<void> {
    let more = true;
    while (more && !signal.aborted) {
      const before = this.cursor;
      const page = await this.options.transport.catchUp(before, signal);
      if (signal.aborted) return;
      for (const event of page.events) {
        try {
          if (!this.applyEvent(event))
            throw new SyncProtocolError(
              'Catch-up returned an event across a gap',
            );
        } catch {
          throw new SyncProtocolError('Catch-up returned an invalid event');
        }
        if (signal.aborted) return;
      }
      if (
        page.next_event_seq !== this.cursor ||
        (page.has_more && this.cursor === before)
      ) {
        throw new SyncProtocolError(
          'Catch-up did not advance to its reported cursor',
        );
      }
      more = page.has_more;
    }
  }

  private async recover(): Promise<void> {
    if (this.stopped || this.offline) return;
    this.disconnect();
    const lifetime = new AbortController();
    this.lifetime = lifetime;
    const { signal } = lifetime;
    this.options.onStatus('Reconnecting');
    try {
      await this.catchUp(signal);
      if (signal.aborted) return;
      if (
        this.staleBase !== undefined &&
        getSyncedVersion(this.options.getState()) <= this.staleBase
      ) {
        this.stop('Sync error');
        return;
      }
      if (this.staleBase !== undefined) this.retryingStale = this.pending();
      this.staleBase = undefined;
      if (this.inFlight) {
        const batch = this.inFlight;
        const receipt =
          this.acknowledged ??
          (await this.options.transport.receipt(batch, signal));
        if (signal.aborted) return;
        if (receipt) {
          this.checkReceipt(batch, receipt);
          this.acknowledged = receipt;
          await this.catchUp(signal);
          if (signal.aborted) return;
          if (this.inFlight && receipt.event_seq <= this.cursor) {
            this.stop('Sync error');
            return;
          }
        }
      }
      this.triedWebSocket ||= !this.useSSE;
      const connection = await this.options.transport.connect({
        cursor: this.cursor,
        signal,
        forceSSE: this.useSSE,
        onEvent: (event) => {
          if (!signal.aborted) this.consume(event);
        },
        onClose: (error) => {
          if (!signal.aborted) this.retry(error);
        },
        onPollSuccess: () => {
          if (signal.aborted) return;
          const now = performance.now();
          this.healthySince ??= now;
          if (now - this.healthySince >= stableConnectionMs) this.retryStep = 0;
        },
        onExamStateChanged: this.options.onExamStateChanged,
        onAccessClosed: () => {
          if (!signal.aborted) this.stop('Closed');
        },
        onPresence: (notice) => {
          if (!signal.aborted) this.options.onPresence?.(notice);
        },
        presenceRenameEpoch: this.options.presenceRenameEpoch,
        onPresenceSnapshot: this.options.onPresenceSnapshot,
      });
      const admission = !signal.aborted && (await connection.admit?.(signal));
      if (signal.aborted) {
        connection.close();
        return;
      }
      this.connection = connection;
      this.editBlocked = admission === 'read-only';
      if (connection.kind !== 'http') this.healthySince = performance.now();
      if (this.triedWebSocket && connection.kind === 'sse')
        this.measurements?.fallback();
      if (this.editBlocked) {
        this.options.onStatus('Read-only');
        return;
      }
      this.options.onStatus(this.pending() ? 'Saving' : 'Synced');
      if (this.pending() || this.boundaryRevision !== undefined)
        this.schedule(this.options.policy.batch_interval_ms, () => this.pump());
    } catch (error) {
      if (!signal.aborted) this.retry(error);
    }
  }

  private makeBatch(): Push | undefined {
    const { policy, batchID } = this.options;
    const state = this.options.getState();
    const pending = sendableUpdates(state);
    if (!pending.length) return;
    if (
      this.options.maxDocumentBytes !== undefined &&
      this.documentBytes(state.doc) > this.options.maxDocumentBytes
    ) {
      this.options.onStatus('Sync error');
      return;
    }
    const updates: WireEdit[] = [];
    const batch = this.batchEnvelope(
      batchID?.() ?? randomBrowserUUID(),
      getSyncedVersion(state),
      updates,
      pending
        .slice(0, policy.max_batch_updates)
        .some(({ origin }) => this.backlog.has(origin))
        ? 'backlog'
        : 'live',
    );
    let bytes = this.jsonBytes(batch);
    for (const { changes, origin } of pending.slice(
      0,
      policy.max_batch_updates,
    )) {
      const update = this.wireEdit(changes, origin);
      bytes += this.jsonBytes(update) + (updates.length ? 1 : 0);
      if (bytes > policy.max_batch_bytes) break;
      updates.push(update);
      if (this.cursorBoundaries.has(origin)) break;
    }
    if (!updates.length) {
      this.options.onStatus('Sync error');
      return;
    }
    Object.freeze(updates);
    return Object.freeze(batch);
  }

  private wireEdit(
    changes: Transaction['changes'],
    origin: Transaction,
  ): WireEdit {
    return Object.freeze({
      ...this.options.describeUpdate?.(origin),
      changes: changes.toJSON(),
    });
  }

  private batchEnvelope(
    id: string,
    base: number,
    updates: WireEdit[],
    delivery: Push['delivery_hint'],
  ): Push {
    return {
      protocol_version: this.options.protocolVersion,
      batch_id: id,
      base_revision: base,
      client_id: this.options.clientID,
      updates,
      delivery_hint: delivery,
    };
  }

  private jsonBytes(value: unknown): number {
    return this.encoder.encode(JSON.stringify(value)).length;
  }

  private documentBytes(doc: Text): number {
    const cached = this.documentSizes.get(doc);
    if (cached !== undefined) return cached;
    const bytes = this.encoder.encode(doc.toString()).length;
    this.documentSizes.set(doc, bytes);
    return bytes;
  }

  private flushBoundary(revision: number, connectionSignal: AbortSignal) {
    if (this.boundaryRequest || !this.options.sendCursorBoundary) return;
    const request = new AbortController();
    this.boundaryRequest = request;
    const finish = (error?: unknown) => {
      if (this.boundaryRequest !== request) return;
      this.boundaryRequest = undefined;
      clearTimeout(timeout);
      connectionSignal.removeEventListener('abort', abort);
      if (connectionSignal.aborted) return;
      if (error instanceof ApiError && error.code === 'room_closed') {
        this.stop('Closed');
        return;
      }
      if (this.boundaryRevision === revision) {
        if (error && ++this.boundaryFailures < 2) {
          this.schedule(this.options.policy.batch_interval_ms, () =>
            this.pump(),
          );
          return;
        }
        this.boundaryRevision = undefined;
        this.boundaryFailures = 0;
        if (error) this.options.onBoundaryUnavailable?.();
      }
      this.pump();
    };
    const abort = () => {
      request.abort();
      finish();
    };
    const timeout = setTimeout(() => {
      request.abort();
      finish(new Error('Cursor boundary timed out'));
    }, this.options.policy.pending_warning_ms);
    connectionSignal.addEventListener('abort', abort, { once: true });
    void this.options.sendCursorBoundary(revision, request.signal).then(
      () => finish(),
      (error) => finish(error),
    );
  }

  private pump(): void {
    const connection = this.connection;
    const signal = this.lifetime?.signal;
    if (!connection || !signal || signal.aborted || this.editBlocked) return;
    if (this.boundaryRevision !== undefined && !this.inFlight) {
      this.flushBoundary(this.boundaryRevision, signal);
      return;
    }
    if (this.acknowledged) {
      this.schedule(this.options.policy.pending_warning_ms, () => this.retry());
      return;
    }
    const batch = this.inFlight ?? this.makeBatch();
    if (!batch) return;
    this.inFlight = batch;
    if (this.retryingStale) {
      this.retryingStale = false;
      this.measurements?.staleRetry();
    }
    this.options.onStatus('Saving');
    this.schedule(this.options.policy.pending_warning_ms, () => this.retry());
    void connection
      .push(batch, signal)
      .then((receipt) => {
        if (!signal.aborted && this.inFlight === batch) {
          this.checkReceipt(batch, receipt);
          this.acknowledged = receipt;
        }
      })
      .catch((failure) => {
        if (signal.aborted || this.inFlight !== batch) return;
        if (failure instanceof ApiError && failure.code === 'stale_revision') {
          this.staleBase = batch.base_revision;
          this.inFlight = undefined;
          void this.reconnect();
        } else {
          this.retry(failure);
        }
      });
  }

  private checkReceipt(batch: Push, receipt: Receipt): void {
    if (
      receipt.batch_id !== batch.batch_id ||
      receipt.client_id !== batch.client_id ||
      receipt.original_base_revision !== batch.base_revision ||
      !Number.isSafeInteger(receipt.event_seq) ||
      receipt.last_revision - receipt.base_revision !== batch.updates.length
    ) {
      throw new SyncProtocolError(
        'Receipt does not match the outstanding batch',
      );
    }
  }

  private retry(error?: unknown): void {
    if (isRoomFull(error)) {
      this.roomFull = true;
      this.editBlocked = true;
      this.retryAt =
        performance.now() + Math.max(1000, error.retryAfterMs ?? 0);
      this.disconnect();
      this.options.onStatus('Room is full');
      return;
    }
    if (error instanceof SyncProtocolError) {
      this.stop('Sync error');
      return;
    }
    let retryAfterMs = 0;
    if (error instanceof ApiError) {
      if ([401, 403, 404].includes(error.status)) this.options.onAccessLost?.();
      if (error.code === 'room_closed') {
        this.stop('Closed');
        return;
      }
      if (error.code === 'client_upgrade_required') {
        this.stop('Update required');
        return;
      }
      if (
        [401, 403, 404, 410, 413, 501].includes(error.status) ||
        [
          'invalid_cursor',
          'invalid_request',
          'idempotency_conflict',
          'invalid_changeset',
        ].includes(error.code)
      ) {
        this.stop('Sync error');
        return;
      }
      retryAfterMs = error.retryAfterMs ?? 0;
    }

    const now = performance.now();
    if (
      this.connection?.kind !== 'http' &&
      this.healthySince !== undefined &&
      now - this.healthySince >= stableConnectionMs
    )
      this.retryStep = 0;
    const delay = Math.max(
      retrySteps[this.retryStep] * (0.5 + Math.random() * 0.5),
      retryAfterMs,
    );
    this.retryStep = Math.min(this.retryStep + 1, retrySteps.length - 1);
    this.retryAt = now + delay;
    this.useSSE = true;
    this.disconnect();
    this.options.onStatus('Reconnecting');
    void this.reconnect();
  }

  private scheduleRecovery(remaining: number): void {
    if (this.retryTimer !== undefined) return;
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined;
        void this.reconnect();
      },
      Math.min(Math.ceil(remaining), maxTimerDelay),
    );
  }

  private schedule(delay: number, run: () => void): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      run();
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private disconnect(): void {
    this.clearTimer();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.healthySince = undefined;
    this.lifetime?.abort();
    this.connection?.close();
    this.connection = undefined;
  }

  private stop(status?: SyncStatus): void {
    if (this.stopped) return;
    this.stopped = true;
    this.measurements?.dispose();
    this.disconnect();
    if (status) this.options.onStatus(status);
  }
}
