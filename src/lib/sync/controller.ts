import { getSyncedVersion, sendableUpdates } from '@codemirror/collab';
import type { EditorState, Transaction } from '@codemirror/state';
import { ApiError } from '../api';
import type { RoomPolicy } from '../contracts';
import type { PresenceUpdate } from '../editor/presence';
import {
  canonicalTransactions,
  type DurableEvent,
  type Push,
  type Receipt,
  type WireEdit,
} from './consumer';
import type { Connection, PresenceNotice, SyncTransport } from './transport';

export type SyncStatus =
  | 'Synced'
  | 'Saving'
  | 'Reconnecting'
  | 'Offline · pending'
  | 'Closed'
  | 'Sync error';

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
  onEvent?(event: DurableEvent, transactions: readonly Transaction[]): void;
  onPresence?(notice: PresenceNotice): void;
  onOwnAccepted?(origin: Transaction, revision: number): void;
  describeUpdate?(origin: Transaction): Omit<WireEdit, 'changes'>;
  batchID?(): string;
}

class SyncProtocolError extends Error {}

export class SyncController {
  private cursor: number;
  private connection?: Connection;
  private lifetime?: AbortController;
  private inFlight?: Push;
  private acknowledged?: Receipt;
  private timer?: ReturnType<typeof setTimeout>;
  private recovery?: Promise<void>;
  private stopped = false;
  private offline = false;
  private useSSE = false;
  private staleBase?: number;
  private readonly encoder = new TextEncoder();
  private readonly backlog = new WeakSet<Transaction>();

  constructor(private readonly options: ControllerOptions) {
    this.cursor = options.initialCursor;
  }

  dispatch(transaction: Transaction): void {
    if (this.stopped && transaction.docChanged) return;
    this.options.apply([transaction]);
    if (!transaction.docChanged) return;
    if (!this.connection) this.backlog.add(transaction);
    if (this.offline) {
      this.options.onStatus('Offline · pending');
    } else if (this.connection && !this.inFlight) {
      this.options.onStatus('Saving');
      if (!this.timer)
        this.schedule(this.options.policy.batch_interval_ms, () => this.pump());
    }
  }

  consume(event: DurableEvent): void {
    if (this.stopped) return;
    try {
      if (!this.applyEvent(event)) void this.reconnect();
    } catch {
      this.stop('Sync error');
    }
  }

  reconnect(): Promise<void> {
    if (this.stopped || this.offline) return Promise.resolve();
    if (this.recovery) return this.recovery;
    this.recovery = Promise.resolve()
      .then(() => this.recover())
      .finally(() => {
        this.recovery = undefined;
      });
    return this.recovery;
  }

  setOnline(online: boolean): void {
    if (this.stopped || this.offline === !online) return;
    this.offline = !online;
    if (online) {
      void (this.recovery ?? Promise.resolve()).then(() => this.reconnect());
    } else {
      this.disconnect();
      this.options.onStatus(
        this.pending() ? 'Offline · pending' : 'Reconnecting',
      );
    }
  }

  dispose(): void {
    this.stop();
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
        this.options.onOwnAccepted?.(
          origin,
          event.payload.base_revision + index + 1,
        );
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
      if (this.connection) {
        this.options.onStatus(this.pending() ? 'Saving' : 'Synced');
        if (this.pending())
          this.schedule(this.options.policy.batch_interval_ms, () =>
            this.pump(),
          );
      }
    }
    this.options.onEvent?.(event, transactions);
    if (event.type === 'room.closed') this.stop('Closed');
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
      const connection = await this.options.transport.connect({
        cursor: this.cursor,
        signal,
        forceSSE: this.useSSE,
        onEvent: (event) => {
          if (!signal.aborted) this.consume(event);
        },
        onClose: () => {
          if (!signal.aborted) this.retry();
        },
        onAccessClosed: () => {
          if (!signal.aborted) this.stop('Closed');
        },
        onPresence: (notice) => {
          if (!signal.aborted) this.options.onPresence?.(notice);
        },
      });
      if (signal.aborted) {
        connection.close();
        return;
      }
      this.connection = connection;
      this.options.onStatus(this.pending() ? 'Saving' : 'Synced');
      if (this.pending())
        this.schedule(this.options.policy.batch_interval_ms, () => this.pump());
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof SyncProtocolError) this.stop('Sync error');
      else if (
        error instanceof ApiError &&
        [401, 403, 404, 410, 501].includes(error.status)
      ) {
        this.stop(error.code === 'room_closed' ? 'Closed' : 'Sync error');
      } else this.retry();
    }
  }

  private makeBatch(): Push | undefined {
    const { policy, clientID, protocolVersion, batchID } = this.options;
    const state = this.options.getState();
    const pending = sendableUpdates(state);
    if (!pending.length) return;
    if (
      this.options.maxDocumentBytes !== undefined &&
      this.encoder.encode(state.doc.toString()).length >
        this.options.maxDocumentBytes
    ) {
      this.options.onStatus('Sync error');
      return;
    }
    const updates: WireEdit[] = [];
    const batch = {
      protocol_version: protocolVersion,
      batch_id: batchID?.() ?? crypto.randomUUID(),
      base_revision: getSyncedVersion(state),
      client_id: clientID,
      updates,
      delivery_hint: pending
        .slice(0, policy.max_batch_updates)
        .some(({ origin }) => this.backlog.has(origin))
        ? ('backlog' as const)
        : ('live' as const),
    };
    let bytes = this.encoder.encode(JSON.stringify(batch)).length;
    for (const { changes, origin } of pending.slice(
      0,
      policy.max_batch_updates,
    )) {
      const update = Object.freeze({
        ...this.options.describeUpdate?.(origin),
        changes: changes.toJSON(),
      });
      bytes +=
        this.encoder.encode(JSON.stringify(update)).length +
        (updates.length ? 1 : 0);
      if (bytes > policy.max_batch_bytes) break;
      updates.push(update);
    }
    if (!updates.length) {
      this.options.onStatus('Sync error');
      return;
    }
    Object.freeze(updates);
    return Object.freeze(batch);
  }

  private pump(): void {
    const connection = this.connection;
    const signal = this.lifetime?.signal;
    if (!connection || !signal || signal.aborted) return;
    if (this.acknowledged) {
      this.schedule(this.options.policy.pending_warning_ms, () => this.retry());
      return;
    }
    const batch = this.inFlight ?? this.makeBatch();
    if (!batch) return;
    this.inFlight = batch;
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
        } else if (
          failure instanceof SyncProtocolError ||
          (failure instanceof ApiError &&
            ([401, 403, 404, 410, 413, 501].includes(failure.status) ||
              ['idempotency_conflict', 'invalid_changeset'].includes(
                failure.code,
              )))
        ) {
          this.stop(
            failure instanceof ApiError && failure.code === 'room_closed'
              ? 'Closed'
              : 'Sync error',
          );
        } else {
          this.retry();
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

  private retry(): void {
    this.useSSE = true;
    this.disconnect();
    this.options.onStatus('Reconnecting');
    this.schedule(
      this.options.policy.batch_interval_ms,
      () => void this.reconnect(),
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
    this.lifetime?.abort();
    this.connection?.close();
    this.connection = undefined;
  }

  private stop(status?: SyncStatus): void {
    if (this.stopped) return;
    this.stopped = true;
    this.disconnect();
    if (status) this.options.onStatus(status);
  }
}
