import { randomBrowserUUID } from '../browser-profile';
import { ApiError, jsonBody, request, roomEndpoint } from '../api';
import type { PresenceEntry, PresenceUpdate } from '../editor/presence';
import type { DurableEvent, Push, Receipt, SyncPage } from './consumer';

export interface Connection {
  kind?: 'ws' | 'sse' | 'http';
  admit?(signal: AbortSignal): Promise<void | 'read-only'>;
  push(batch: Push, signal: AbortSignal): Promise<Receipt>;
  presence?(update: PresenceUpdate, signal: AbortSignal): Promise<void>;
  close(): void;
}

export interface StreamOptions {
  cursor: number;
  signal: AbortSignal;
  forceSSE: boolean;
  onEvent(event: DurableEvent): void;
  onClose(error?: unknown): void;
  onPollSuccess?(): void;
  onAccessClosed(): void;
  onExamStateChanged?(): void;
  onPresence?(notice: PresenceNotice): void;
  presenceRenameEpoch?(): number;
  onPresenceSnapshot?(clients: PresenceEntry[]): void;
}

export class SyncProtocolError extends Error {}

export function isRoomFull(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === 'room_full';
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
  'execution.changed',
  'execution.started',
  'execution.finished',
] as const;
const rosterIntervalMs = 1000;
const presenceRetryStartMs = 500;
const presenceRetryMaxMs = 10_000;

const maxTimerDelayMs = 2_147_483_647;

function presenceRetryDelay(error: unknown, delay: number): number {
  return Math.max(
    delay,
    error instanceof ApiError ? (error.retryAfterMs ?? 0) : 0,
  );
}

function terminalPresenceError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    [401, 403, 404, 410, 501].includes(error.status)
  );
}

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
  let presenceRetryAt = 0;
  let rosterRetryAt = 0;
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
  const httpPresence = (
    update: PresenceUpdate & { polling_id?: string },
    signal: AbortSignal,
  ) =>
    request<void>(`${room}/presence`, {
      method: 'POST',
      signal,
      ...jsonBody(update),
    });

  function streamAdmission() {
    const ready = new AbortController();
    const closed = new AbortController();
    return {
      confirm(entry: PresenceEntry | undefined) {
        if (entry?.client?.client_id === clientID) ready.abort();
      },
      close: () => closed.abort(),
      async admit(signal: AbortSignal) {
        if (ready.signal.aborted) return;
        // An existing client may reconnect without another joined notice.
        // The roster is also supported by backends predating polling admission.
        const check = AbortSignal.any([
          signal,
          closed.signal,
          ready.signal,
          AbortSignal.timeout(5000),
        ]);
        try {
          const result = await request<{ clients: PresenceEntry[] }>(
            `${room}/presence`,
            { signal: check },
          );
          if (
            result.clients.some((entry) => entry.client.client_id === clientID)
          )
            return;
          await new Promise<never>((_, reject) => {
            if (check.aborted) reject(check.reason);
            else
              check.addEventListener('abort', () => reject(check.reason), {
                once: true,
              });
          });
        } catch (error) {
          if (!ready.signal.aborted || signal.aborted) throw error;
        }
      },
    };
  }

  function openSSE(options: StreamOptions): Promise<Connection> {
    const { cursor, signal, onClose, onEvent } = options;
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const source = new EventSource(`/api/v1${cursorPath(cursor, 'events')}`);
      const listeners = new AbortController();
      const admission = streamAdmission();
      let opened = false;
      function finish() {
        if (listeners.signal.aborted) return false;
        listeners.abort();
        admission.close();
        signal.removeEventListener('abort', finish);
        source.onopen = source.onerror = source.onmessage = null;
        source.close();
        if (!opened)
          reject(signal.reason ?? new Error('Event stream is unavailable'));
        return true;
      }
      function failure() {
        if (finish() && opened && !signal.aborted) onClose();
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
          admit: admission.admit,
          push: httpPush,
          close: finish,
          presence: async (update, commandSignal) => {
            try {
              await httpPresence(update, commandSignal);
            } catch (error) {
              if (isRoomFull(error) && finish() && !signal.aborted)
                onClose(error);
              throw error;
            }
          },
        });
      };
      source.onerror = failure;
      source.onmessage = consume;
      for (const type of durableTypes)
        source.addEventListener(type, consume, { signal: listeners.signal });
      source.addEventListener(
        'access.closed',
        (event: MessageEvent<string>) => {
          if (signal.aborted) return;
          try {
            const notice = JSON.parse(event.data);
            if (
              [1, 2, 3].includes(notice?.protocol_version) &&
              notice.type === 'access.closed'
            ) {
              finish();
              options.onAccessClosed();
            }
          } catch {
            /* An incomplete terminal notice is followed by normal recovery. */
          }
        },
        { signal: listeners.signal },
      );
      source.addEventListener(
        'client.upgrade_required',
        (event: MessageEvent<string>) => {
          if (signal.aborted) return;
          try {
            if (
              JSON.parse(event.data)?.type === 'client.upgrade_required' &&
              finish()
            )
              onClose(
                new ApiError(
                  409,
                  'client_upgrade_required',
                  'Reload this page to update PotamPad',
                ),
              );
          } catch {
            /* An incomplete terminal notice is followed by normal recovery. */
          }
        },
        { signal: listeners.signal },
      );
      for (const type of ['exam.state_changed', 'access.revoked'])
        source.addEventListener(
          type,
          (event: MessageEvent<string>) => {
            if (signal.aborted) return;
            try {
              const notice = JSON.parse(event.data);
              if (notice?.protocol_version !== 3 || notice.type !== type)
                return;
              if (type === 'exam.state_changed') options.onExamStateChanged?.();
              else if (finish())
                onClose(
                  new ApiError(
                    401,
                    'session_required',
                    'A valid room session is required',
                  ),
                );
            } catch {
              /* Ephemeral frames do not affect the durable cursor. */
            }
          },
          { signal: listeners.signal },
        );
      for (const type of presenceTypes)
        source.addEventListener(
          type,
          (event: MessageEvent<string>) => {
            if (signal.aborted) return;
            try {
              const parsed = JSON.parse(event.data);
              if (type !== 'presence.left')
                admission.confirm(parsed.payload ?? parsed);
              options.onPresence?.({
                type,
                payload: parsed.payload ?? parsed,
              } as PresenceNotice);
            } catch {
              /* Ephemeral frames do not affect the durable cursor. */
            }
          },
          { signal: listeners.signal },
        );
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
      const admission = streamAdmission();
      let opened = false;
      let closed = false;
      const pending = new Map<
        string,
        {
          resolve: (receipt: Receipt) => void;
          reject: (error: unknown) => void;
        }
      >();

      function finish(
        error = signal.reason ?? new Error('WebSocket disconnected'),
      ) {
        if (closed) return false;
        closed = true;
        signal.removeEventListener('abort', abort);
        socket.onopen =
          socket.onerror =
          socket.onclose =
          socket.onmessage =
            null;
        socket.close();
        admission.close();
        for (const command of pending.values()) command.reject(error);
        pending.clear();
        if (!opened) reject(error);
        return true;
      }

      function failure() {
        if (finish() && opened && !signal.aborted) onClose();
      }

      const push: Connection['push'] = (batch, commandSignal) =>
        new Promise((resolveReceipt, rejectReceipt) => {
          if (
            closed ||
            commandSignal.aborted ||
            socket.readyState !== WebSocket.OPEN
          ) {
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
        if (
          closed ||
          commandSignal.aborted ||
          socket.readyState !== WebSocket.OPEN
        )
          return;
        socket.send(
          JSON.stringify({
            type: 'presence.update',
            request_id: randomBrowserUUID(),
            payload: update,
          }),
        );
      };
      const abort = () => finish();
      signal.addEventListener('abort', abort, { once: true });
      socket.onopen = () => {
        opened = true;
        resolve({
          kind: 'ws',
          admit: admission.admit,
          push,
          close: finish,
          presence,
        });
      };
      socket.onerror = failure;
      socket.onclose = failure;
      socket.onmessage = (frame) => {
        if (signal.aborted) return;
        let message;
        try {
          message = JSON.parse(frame.data);
        } catch {
          failure();
          return;
        }
        if (!message || typeof message !== 'object') {
          failure();
          return;
        }
        if (durableTypes.some((type) => type === message.type)) {
          onEvent(message as DurableEvent);
          return;
        }
        if (message.type === 'client.upgrade_required') {
          const error = new ApiError(
            409,
            'client_upgrade_required',
            'Reload this page to update PotamPad',
          );
          if (finish(error)) onClose(error);
          return;
        }
        if (
          message.protocol_version === 3 &&
          message.type === 'exam.state_changed'
        ) {
          options.onExamStateChanged?.();
          return;
        }
        if (
          message.protocol_version === 3 &&
          message.type === 'access.revoked'
        ) {
          const error = new ApiError(
            401,
            'session_required',
            'A valid room session is required',
          );
          if (finish(error)) onClose(error);
          return;
        }
        if (presenceTypes.some((type) => type === message.type)) {
          if (message.type !== 'presence.left')
            admission.confirm(message.payload);
          options.onPresence?.(message as PresenceNotice);
          return;
        }
        if (
          [1, 2, 3].includes(message.protocol_version) &&
          message.type === 'access.closed'
        ) {
          finish();
          options.onAccessClosed();
          return;
        }
        if (message.error?.code === 'room_full') {
          const error = new ApiError(
            429,
            'room_full',
            'Room participant limit reached',
            typeof message.error.details?.retry_after_ms === 'number'
              ? message.error.details.retry_after_ms
              : undefined,
          );
          if (finish(error) && opened) onClose(error);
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

  function openPolling(options: StreamOptions): Connection {
    const stop = new AbortController();
    const signal = AbortSignal.any([options.signal, stop.signal]);
    let pollingID: string | undefined;
    let pending: { update: PresenceUpdate; signal: AbortSignal } | undefined;
    let sending = false;
    let presenceDisabled = false;
    let retryDelay = presenceRetryStartMs;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let rosterTimer: ReturnType<typeof setTimeout> | undefined;
    let cursor = options.cursor;
    let timer: ReturnType<typeof setTimeout>;
    function close() {
      options.signal.removeEventListener('abort', close);
      stop.abort();
      clearTimeout(timer);
      clearTimeout(retryTimer);
      clearTimeout(rosterTimer);
      pending = undefined;
    }

    async function register(signal: AbortSignal) {
      const result = await request<{ polling_id: string }>(
        `${room}/presence/polling`,
        { method: 'POST', signal, ...jsonBody({ client_id: clientID }) },
      );
      signal.throwIfAborted();
      if (typeof result?.polling_id === 'string' && result.polling_id)
        pollingID = result.polling_id;
    }

    async function admit() {
      try {
        await register(signal);
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status === 404 &&
          error.code === 'not_found'
        ) {
          // Older servers offer durable polling without editor admission.
          presenceDisabled = true;
          return 'read-only' as const;
        }
        throw error;
      }
      if (!pollingID)
        throw new SyncProtocolError('Polling registration has no generation');
    }

    async function sendPresence() {
      if (!pending || sending || retryTimer !== undefined || signal.aborted)
        return;
      if (pending.signal.aborted) {
        pending = undefined;
        return;
      }

      const wait = Math.ceil(presenceRetryAt - performance.now());
      if (wait > 0) {
        retryTimer = setTimeout(
          () => {
            retryTimer = undefined;
            void sendPresence();
          },
          Math.min(wait, maxTimerDelayMs),
        );
        return;
      }

      sending = true;
      const registrationSignal = AbortSignal.any([signal, pending.signal]);
      let sent: typeof pending | undefined;
      try {
        if (!pollingID) {
          await register(registrationSignal);
          if (!pollingID) {
            presenceDisabled = true;
            pending = undefined;
            return;
          }
        }

        sent = pending;
        pending = undefined;
        if (!sent || sent.signal.aborted) return;
        await httpPresence(
          { ...sent.update, polling_id: pollingID },
          AbortSignal.any([signal, sent.signal]),
        );
        retryDelay = presenceRetryStartMs;
      } catch (error) {
        if (signal.aborted || (sent?.signal ?? registrationSignal).aborted)
          return;
        if (isRoomFull(error)) {
          close();
          options.onClose(error);
          return;
        }
        if (terminalPresenceError(error)) {
          presenceDisabled = true;
          pending = undefined;
          return;
        }
        if (error instanceof ApiError) {
          if (error.code === 'stale_connection') pollingID = undefined;
          else if (error.status === 400 && sent) return;
        }
        pending ??= sent;
        presenceRetryAt =
          performance.now() + presenceRetryDelay(error, retryDelay);
        retryDelay = Math.min(retryDelay * 2, presenceRetryMaxMs);
      } finally {
        sending = false;
        if (pending) void sendPresence();
      }
    }

    const presence: NonNullable<Connection['presence']> = async (
      update,
      commandSignal,
    ) => {
      if (presenceDisabled || signal.aborted || commandSignal.aborted) return;
      pending = { update, signal: commandSignal };
      void sendPresence();
    };

    let rosterDelay = rosterIntervalMs;
    async function pollRoster() {
      if (signal.aborted) return;
      const wait = Math.ceil(rosterRetryAt - performance.now());
      if (wait > 0) {
        rosterTimer = setTimeout(pollRoster, Math.min(wait, maxTimerDelayMs));
        return;
      }
      const renameEpoch = options.presenceRenameEpoch?.();
      try {
        const result = await request<{ clients: PresenceEntry[] }>(
          `${room}/presence`,
          { signal },
        );
        if (signal.aborted) return;
        if (
          renameEpoch === options.presenceRenameEpoch?.() &&
          Array.isArray(result.clients)
        )
          options.onPresenceSnapshot?.(result.clients);
        rosterDelay = rosterIntervalMs;
      } catch (error) {
        if (signal.aborted || terminalPresenceError(error)) return;
        const delay = presenceRetryDelay(error, rosterDelay);
        rosterRetryAt = performance.now() + delay;
        rosterDelay = Math.min(rosterDelay * 2, presenceRetryMaxMs);
        rosterTimer = setTimeout(pollRoster, Math.min(delay, maxTimerDelayMs));
        return;
      }
      if (!signal.aborted)
        rosterTimer = setTimeout(pollRoster, rosterIntervalMs);
    }

    async function poll() {
      if (signal.aborted) return;
      try {
        const page = await request<SyncPage>(cursorPath(cursor, 'sync'), {
          signal,
        });
        if (signal.aborted) return;
        const before = cursor;
        for (const event of page.events) {
          if (event.event_seq !== cursor + 1)
            throw new SyncProtocolError(
              'Polling returned an event across a gap',
            );
          options.onEvent(event);
          if (signal.aborted) return;
          cursor = event.event_seq;
        }
        if (
          page.next_event_seq !== cursor ||
          (page.has_more && cursor === before)
        )
          throw new SyncProtocolError(
            'Polling did not advance to its reported cursor',
          );
        options.onPollSuccess?.();
        timer = setTimeout(poll, page.has_more ? 0 : 250);
      } catch (error) {
        if (signal.aborted) return;
        close();
        options.onClose(error);
      }
    }
    options.signal.addEventListener('abort', close, { once: true });
    timer = setTimeout(poll, 0);
    if (options.onPresenceSnapshot) rosterTimer = setTimeout(pollRoster, 0);
    return { kind: 'http', admit, push: httpPush, close, presence };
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
          if (options.signal.aborted || isRoomFull(error)) throw error;
        }
      }
      try {
        return await openSSE(options);
      } catch (error) {
        if (options.signal.aborted) throw error;
        return openPolling(options);
      }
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
