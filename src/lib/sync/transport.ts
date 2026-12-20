import { ApiError, jsonBody, request, roomEndpoint } from '../api';
import type { PresenceEntry, PresenceUpdate } from '../editor/presence';
import type { DurableEvent, Push, Receipt, SyncPage } from './consumer';

export interface Connection {
  kind?: 'ws' | 'sse';
  push(batch: Push, signal: AbortSignal): Promise<Receipt>;
  presence?(update: PresenceUpdate, signal: AbortSignal): Promise<void>;
  close(): void;
}

export interface StreamOptions {
  cursor: number;
  signal: AbortSignal;
  forceSSE: boolean;
  onEvent(event: DurableEvent): void;
  onClose(): void;
  onAccessClosed(): void;
  onPresence?(notice: PresenceNotice): void;
}

export type PresenceNotice =
  | { type: 'presence.updated' | 'presence.joined'; payload: PresenceEntry }
  | { type: 'presence.left'; payload: { client_id: string } };

export interface SyncMetricsReport {
  echo_ms: number[];
  pending_age_ms?: number;
  sse_fallback: number;
  stale_retries: number;
}

export interface SyncTransport {
  reportMetrics?(report: SyncMetricsReport, signal: AbortSignal): Promise<void>;
  connect(options: StreamOptions): Promise<Connection>;
  catchUp(cursor: number, signal: AbortSignal): Promise<SyncPage>;
  receipt(batch: Push, signal: AbortSignal): Promise<Receipt | null>;
}

const durableTypes = [
  'room.created',
  'edit.accepted',
  'document.language_changed',
  'participant.renamed',
  'room.closed',
  'event.redacted',
] as const;
const presenceTypes = [
  'presence.updated',
  'presence.joined',
  'presence.left',
] as const;

export function browserTransport(
  alias: string,
  clientID: string,
  metricsEnabled = false,
): SyncTransport {
  const room = roomEndpoint(alias);
  function cursorPath(cursor: number, endpoint: string) {
    const query = new URLSearchParams({
      client_id: clientID,
      after_event_seq: String(cursor),
    });
    return `${room}/${endpoint}?${query}`;
  }
  const httpPush: Connection['push'] = (batch, signal) =>
    request(`${room}/updates`, {
      method: 'POST',
      signal,
      ...jsonBody(batch),
    });
  const httpPresence: NonNullable<Connection['presence']> = (update, signal) =>
    request(`${room}/presence`, {
      method: 'POST',
      signal,
      ...jsonBody(update),
    });

  function openSSE(options: StreamOptions): Promise<Connection> {
    const { cursor, signal, onClose, onEvent } = options;
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const source = new EventSource(`/api/v1${cursorPath(cursor, 'events')}`);
      let opened = false;
      function finish() {
        source.close();
        signal.removeEventListener('abort', finish);
        if (!opened)
          reject(signal.reason ?? new Error('Event stream is unavailable'));
      }
      function failure() {
        finish();
        if (opened && !signal.aborted) onClose();
      }
      function consume(message: MessageEvent<string>) {
        if (signal.aborted) return;
        let event: DurableEvent;
        try {
          event = JSON.parse(message.data);
        } catch {
          failure();
          return;
        }
        onEvent(event);
      }
      signal.addEventListener('abort', finish, { once: true });
      source.onopen = () => {
        opened = true;
        resolve({
          kind: 'sse',
          push: httpPush,
          close: finish,
          presence: httpPresence,
        });
      };
      source.onerror = failure;
      source.onmessage = consume;
      for (const type of durableTypes) source.addEventListener(type, consume);
      source.addEventListener(
        'access.closed',
        (event: MessageEvent<string>) => {
          if (signal.aborted) return;
          try {
            const notice = JSON.parse(event.data);
            if (
              notice?.protocol_version === 1 &&
              notice.type === 'access.closed'
            )
              options.onAccessClosed();
          } catch {
            /* An incomplete terminal notice is followed by normal recovery. */
          }
        },
      );
      for (const type of presenceTypes)
        source.addEventListener(type, (event: MessageEvent<string>) => {
          if (signal.aborted) return;
          try {
            const parsed = JSON.parse(event.data);
            options.onPresence?.({
              type,
              payload: parsed.payload ?? parsed,
            } as PresenceNotice);
          } catch {
            /* Ephemeral frames do not affect the durable cursor. */
          }
        });
    });
  }

  function openSocket(options: StreamOptions): Promise<Connection> {
    const { cursor, signal, onClose, onEvent } = options;
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const url = new URL(
        `/api/v1${cursorPath(cursor, 'ws')}`,
        location.origin,
      );
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(url);
      let opened = false;
      let closed = false;
      const pending = new Map<
        string,
        {
          resolve: (receipt: Receipt) => void;
          reject: (error: unknown) => void;
        }
      >();

      function finish() {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', finish);
        socket.close();
        const error = signal.reason ?? new Error('WebSocket disconnected');
        for (const command of pending.values()) command.reject(error);
        pending.clear();
        if (!opened) reject(error);
        else if (!signal.aborted) onClose();
      }

      const push: Connection['push'] = (batch, commandSignal) =>
        new Promise((resolveReceipt, rejectReceipt) => {
          if (commandSignal.aborted || socket.readyState !== WebSocket.OPEN) {
            rejectReceipt(
              commandSignal.reason ?? new Error('WebSocket is not open'),
            );
            return;
          }
          pending.set(batch.batch_id, {
            resolve: resolveReceipt,
            reject: rejectReceipt,
          });
          try {
            socket.send(
              JSON.stringify({
                type: 'edit.push',
                request_id: batch.batch_id,
                payload: batch,
              }),
            );
          } catch (error) {
            pending.delete(batch.batch_id);
            rejectReceipt(error);
          }
        });

      const presence: NonNullable<Connection['presence']> = async (
        update,
        commandSignal,
      ) => {
        if (commandSignal.aborted || socket.readyState !== WebSocket.OPEN)
          return;
        socket.send(
          JSON.stringify({
            type: 'presence.update',
            request_id: crypto.randomUUID(),
            payload: update,
          }),
        );
      };
      signal.addEventListener('abort', finish, { once: true });
      socket.onopen = () => {
        opened = true;
        resolve({ kind: 'ws', push, close: finish, presence });
      };
      socket.onerror = finish;
      socket.onclose = finish;
      socket.onmessage = (frame) => {
        if (signal.aborted) return;
        let message;
        try {
          message = JSON.parse(frame.data);
        } catch {
          finish();
          return;
        }
        if (!message || typeof message !== 'object') {
          finish();
          return;
        }
        if (durableTypes.some((type) => type === message.type)) {
          onEvent(message as DurableEvent);
          return;
        }
        if (presenceTypes.some((type) => type === message.type)) {
          options.onPresence?.(message as PresenceNotice);
          return;
        }
        if (
          message.protocol_version === 1 &&
          message.type === 'access.closed'
        ) {
          options.onAccessClosed();
          return;
        }
        const command = pending.get(message.request_id);
        if (!command) return;
        if (message.type === 'edit.receipt') {
          pending.delete(message.request_id);
          command.resolve(message.payload as Receipt);
        } else if (typeof message.error?.code === 'string') {
          pending.delete(message.request_id);
          const { code } = message.error;
          const terminalStatus: Record<string, number> = {
            session_required: 401,
            client_forbidden: 403,
            room_not_found: 404,
            room_closed: 410,
            batch_too_large: 413,
            document_too_large: 413,
          };
          command.reject(
            new ApiError(
              terminalStatus[code] ?? 0,
              code,
              'WebSocket command failed',
            ),
          );
        }
      };
    });
  }

  return {
    reportMetrics: metricsEnabled
      ? (report, signal) =>
          request<void>(`${room}/sync-metrics`, {
            method: 'POST',
            signal,
            ...jsonBody({ client_id: clientID, ...report }),
          })
      : undefined,
    async connect(options) {
      if (!options.forceSSE) {
        try {
          return await openSocket(options);
        } catch (error) {
          if (options.signal.aborted) throw error;
        }
      }
      return openSSE(options);
    },
    catchUp: (cursor, signal) =>
      request(cursorPath(cursor, 'sync'), { signal }),
    async receipt(batch, signal) {
      const path = `${room}/clients/${encodeURIComponent(clientID)}/batches/${encodeURIComponent(batch.batch_id)}`;
      try {
        return await request<Receipt>(path, { signal });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'batch_not_found')
          return null;
        throw error;
      }
    },
  };
}
