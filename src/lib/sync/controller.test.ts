import { collab, sendableUpdates } from '@codemirror/collab';
import { ChangeSet, EditorState } from '@codemirror/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { DatasetCache } from '../execution/datasets';
import { SyncController, type SyncStatus } from './controller';
import type { Connection, SyncTransport } from './transport';
import type { DurableEvent, Push, Receipt } from './consumer';

const policy = {
  batch_interval_ms: 10,
  max_batch_updates: 8,
  max_batch_bytes: 4096,
  pending_warning_ms: 40,
};

function echo(
  batch: Push,
  eventSeq: number,
  base = batch.base_revision,
): DurableEvent {
  return {
    type: 'edit.accepted',
    protocol_version: batch.protocol_version,
    event_seq: eventSeq,
    recorded_at: '2026-12-19T10:00:00Z',
    payload: {
      base_revision: base,
      last_revision: base + batch.updates.length,
      batch_id: batch.batch_id,
      client_id: batch.client_id,
      participant_id: 'p',
      updates: batch.updates,
    },
  };
}

function rig(
  options: {
    onAccessLost?: () => void;
    maxBatchBytes?: number;
    maxDocumentBytes?: number;
    metrics?: boolean;
    protocolVersion?: number;
    batchInterval?: number;
    kind?: Connection['kind'];
  } = {},
) {
  const { kind } = options;
  let state = EditorState.create({
    doc: 'x',
    extensions: collab({ clientID: 'client' }),
  });
  const statuses: SyncStatus[] = [];
  const receivers: Parameters<SyncTransport['connect']>[0][] = [];
  const receipt = vi.fn<SyncTransport['receipt']>().mockResolvedValue(null);
  const push = vi.fn<Connection['push']>();
  const reportMetrics = vi
    .fn<NonNullable<SyncTransport['reportMetrics']>>()
    .mockResolvedValue(undefined);
  const reject = vi.fn();
  const unavailable = vi.fn();
  const boundary = vi
    .fn<(revision: number, signal: AbortSignal) => Promise<void>>()
    .mockResolvedValue(undefined);
  const connect = vi
    .fn<SyncTransport['connect']>()
    .mockImplementation(async (options) => {
      receivers.push(options);
      return {
        push,
        close: vi.fn(),
        kind: kind ?? (options.forceSSE ? 'sse' : 'ws'),
      };
    });
  const catchUp = vi
    .fn<SyncTransport['catchUp']>()
    .mockImplementation(async (cursor) => ({
      events: [],
      next_event_seq: cursor,
      has_more: false,
      head_event_seq: cursor,
      head_revision: 0,
    }));
  let id = 0;
  const controller = new SyncController({
    clientID: 'client',
    protocolVersion: options.protocolVersion ?? 1,
    initialCursor: 1,
    maxDocumentBytes: options.maxDocumentBytes,
    policy: {
      ...policy,
      batch_interval_ms: options.batchInterval ?? policy.batch_interval_ms,
      max_batch_bytes: options.maxBatchBytes ?? policy.max_batch_bytes,
    },
    transport: {
      connect,
      catchUp,
      receipt,
      reportMetrics: options.metrics ? reportMetrics : undefined,
    },
    getState: () => state,
    apply: (transactions) => {
      state = transactions.at(-1)?.state ?? state;
    },
    ...{ onAccessLost: options.onAccessLost },
    onStatus: (status) => statuses.push(status),
    onRejectedEdit: reject,
    sendCursorBoundary: boundary,
    onBoundaryUnavailable: unavailable,
    batchID: () => `batch-${++id}`,
  });
  const edit = (insert: string) => {
    const transaction = state.update({
      changes: { from: state.doc.length, insert },
    });
    controller.dispatch(transaction);
    return transaction;
  };
  return {
    controller,
    edit,
    state: () => state,
    statuses,
    push,
    receipt,
    catchUp,
    connect,
    receivers,
    reportMetrics,
    reject,
    boundary,
    unavailable,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ordered sync delivery', () => {
  it('stops at a terminal access notice without discarding local edits', async () => {
    const test = rig();
    await test.controller.reconnect();
    test.edit('!');
    test.receivers[0].onAccessClosed();
    await vi.advanceTimersByTimeAsync(60);
    expect(test.statuses.at(-1)).toBe('Closed');
    expect(test.push).not.toHaveBeenCalled();
    expect(test.state().doc.toString()).toBe('x!');
    expect(sendableUpdates(test.state())).toHaveLength(1);
  });

  it('waits for the durable event on a new stream without resending an acknowledged batch', async () => {
    const test = rig();
    await test.controller.reconnect();
    test.push.mockImplementation(async (batch) => ({
      batch_id: batch.batch_id,
      client_id: 'client',
      original_base_revision: 0,
      base_revision: 0,
      last_revision: 1,
      event_seq: 2,
    }));
    test.edit('!');
    // Ten milliseconds to send, forty for the missing echo, then 750 of backoff.
    await vi.advanceTimersByTimeAsync(799);
    expect(test.receivers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.receivers).toHaveLength(2);
    expect(test.push).toHaveBeenCalledTimes(1);
    expect(sendableUpdates(test.state())).toHaveLength(1);
    test.receivers[1].onEvent(echo(test.push.mock.calls[0][0], 2));
    expect(sendableUpdates(test.state())).toHaveLength(0);
    test.controller.dispose();
  });

  it('retains the in-flight queue after ACK until its ordered echo', async () => {
    const test = rig();
    await test.controller.reconnect();
    test.push.mockImplementation(async (batch) => ({
      batch_id: batch.batch_id,
      client_id: 'client',
      original_base_revision: 0,
      base_revision: 0,
      last_revision: 1,
      event_seq: 2,
    }));
    test.edit('!');
    await vi.advanceTimersByTimeAsync(10);
    const [batch] = test.push.mock.calls[0];
    expect(sendableUpdates(test.state())).toHaveLength(1);
    expect(test.statuses.at(-1)).toBe('Saving');
    test.controller.consume(echo(batch, 2));
    test.controller.consume(echo(batch, 2));
    expect(sendableUpdates(test.state())).toHaveLength(0);
    expect(test.state().doc.toString()).toBe('x!');
    expect(test.statuses.at(-1)).toBe('Synced');
    test.controller.dispose();
  });

  it('retries the same immutable batch after an ambiguous push and ignores a retired stream', async () => {
    const test = rig();
    await test.controller.reconnect();
    test.push.mockRejectedValueOnce(new Error('lost response'));
    test.push.mockImplementation(async (batch) => ({
      batch_id: batch.batch_id,
      client_id: 'client',
      original_base_revision: 0,
      base_revision: 0,
      last_revision: 1,
      event_seq: 2,
    }));
    test.edit('!');
    await vi.advanceTimersByTimeAsync(759);
    expect(test.receipt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.receipt).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10);
    expect(test.push).toHaveBeenCalledTimes(2);
    const [first] = test.push.mock.calls[0];
    expect(test.push.mock.calls[1][0]).toBe(first);
    test.receivers[0].onEvent(echo(first, 2));
    expect(sendableUpdates(test.state())).toHaveLength(1);
    test.receivers[1].onEvent(echo(first, 2));
    expect(sendableUpdates(test.state())).toHaveLength(0);
    test.controller.dispose();
  });

  it('catches up from the applied cursor when an event arrives across a gap', async () => {
    const test = rig();
    await test.controller.reconnect();
    const remote: Push = {
      protocol_version: 1,
      batch_id: 'remote-1',
      client_id: 'remote',
      base_revision: 0,
      updates: [
        { changes: ChangeSet.of({ from: 0, insert: 'r' }, 1).toJSON() },
      ],
    };
    const first = echo(remote, 2);
    const second = echo(
      {
        ...remote,
        batch_id: 'remote-2',
        base_revision: 1,
        updates: [
          { changes: ChangeSet.of({ from: 0, insert: 's' }, 2).toJSON() },
        ],
      },
      3,
    );
    test.catchUp.mockResolvedValueOnce({
      events: [first, second],
      next_event_seq: 3,
      has_more: false,
      head_event_seq: 3,
      head_revision: 2,
    });
    test.receivers[0].onEvent(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(test.catchUp.mock.calls[1][0]).toBe(1);
    expect(test.state().doc.toString()).toBe('srx');
    test.controller.dispose();
  });

  it('rebuilds a stale batch under a new ID and reports the retry and canonical echo', async () => {
    const test = rig({ metrics: true });
    await test.controller.reconnect();
    test.push.mockRejectedValueOnce(
      new ApiError(409, 'stale_revision', 'Catch up'),
    );
    test.push.mockImplementation(async (batch) => ({
      batch_id: batch.batch_id,
      client_id: 'client',
      original_base_revision: 1,
      base_revision: 1,
      last_revision: 2,
      event_seq: 3,
    }));
    const remote: Push = {
      protocol_version: 1,
      batch_id: 'remote',
      client_id: 'remote',
      base_revision: 0,
      updates: [
        { changes: ChangeSet.of({ from: 0, insert: 'r' }, 1).toJSON() },
      ],
    };
    test.catchUp.mockResolvedValueOnce({
      events: [echo(remote, 2)],
      next_event_seq: 2,
      has_more: false,
      head_event_seq: 2,
      head_revision: 1,
    });
    test.edit('!');
    await vi.advanceTimersByTimeAsync(20);
    const [old, next] = test.push.mock.calls.map(([batch]) => batch);
    expect(next.batch_id).not.toBe(old.batch_id);
    expect(next.base_revision).toBe(1);
    test.controller.consume(echo(next, 3));
    expect(test.state().doc.toString()).toBe('rx!');
    expect(sendableUpdates(test.state())).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(test.reportMetrics).toHaveBeenCalledOnce();
    expect(test.reportMetrics.mock.calls[0][0]).toMatchObject({
      echo_ms: [expect.any(Number)],
      sse_fallback: 0,
      stale_retries: 1,
    });
    test.controller.dispose();
  });

  it('reports the oldest pending edit and counts SSE fallback once', async () => {
    const test = rig({ metrics: true });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
    try {
      await test.controller.reconnect();
      test.edit('!');
      test.push.mockImplementation(() => new Promise(() => {}));
      test.receivers[0].onClose();
      clock.mockReturnValue(5300);
      await vi.advanceTimersByTimeAsync(5000);
      expect(test.reportMetrics.mock.calls[0][0]).toEqual({
        echo_ms: [],
        pending_age_ms: 5200,
        sse_fallback: 1,
        stale_retries: 0,
      });
      clock.mockReturnValue(10300);
      await vi.advanceTimersByTimeAsync(5000);
      expect(test.reportMetrics.mock.calls[1][0]).toMatchObject({
        pending_age_ms: 10200,
        sse_fallback: 0,
      });
    } finally {
      test.controller.dispose();
      clock.mockRestore();
    }
  });

  it('does not count a fallback when HTTP catch-up failed before any WS attempt', async () => {
    const test = rig({ metrics: true });
    try {
      test.catchUp.mockRejectedValueOnce(new Error('Network unavailable'));
      await test.controller.reconnect();
      await vi.advanceTimersByTimeAsync(5000);
      expect(test.receivers).toHaveLength(1);
      expect(test.receivers[0].forceSSE).toBe(true);
      expect(test.reportMetrics).not.toHaveBeenCalled();
    } finally {
      test.controller.dispose();
    }
  });

  it('keeps sync usable after a rejected batch and preserves the attempted code separately', async () => {
    const test = rig({ maxBatchBytes: 200 });
    await test.controller.reconnect();
    test.controller.setOnline(false);
    const input = '!'.repeat(150);
    test.edit(input);
    expect(test.reject).toHaveBeenCalledWith('batch', `x${input}`);
    expect(test.state().doc.toString()).toBe('x');
    expect(sendableUpdates(test.state())).toHaveLength(0);
    test.edit('!');
    expect(test.statuses.at(-1)).toBe('Offline · pending');
    await vi.advanceTimersByTimeAsync(40);
    expect(test.push).not.toHaveBeenCalled();
    test.push.mockImplementation(() => new Promise(() => {}));
    test.controller.setOnline(true);
    await vi.advanceTimersByTimeAsync(20);
    const [batch] = test.push.mock.calls[0];
    test.controller.consume(echo(batch, 2));
    expect(test.statuses.at(-1)).toBe('Synced');
    expect(test.state().doc.toString()).toBe('x!');
    expect(sendableUpdates(test.state())).toHaveLength(0);
    test.controller.dispose();
  });

  it('rejects UTF-8 bytes over the document limit before applying the edit', () => {
    const test = rig({ maxDocumentBytes: 5 });
    test.edit('😀');
    test.edit('a');
    expect(test.state().doc.toString()).toBe('x😀');
    expect(test.reject).toHaveBeenCalledWith('document', 'x😀a');
    expect(sendableUpdates(test.state())).toHaveLength(1);
    test.controller.dispose();
  });

  it('splits a batch at the cursor boundary and waits for the server before pushing the next edit', async () => {
    const test = rig();
    let finishBoundary!: () => void;
    test.boundary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishBoundary = resolve;
        }),
    );
    test.push.mockImplementation(() => new Promise(() => {}));
    await test.controller.reconnect();
    const first = test.edit('a');
    test.controller.markCursorBoundary(first);
    test.edit('b');
    await vi.advanceTimersByTimeAsync(10);
    const [firstBatch] = test.push.mock.calls[0];
    expect(firstBatch.updates).toHaveLength(1);
    test.controller.consume(echo(firstBatch, 2));
    await vi.advanceTimersByTimeAsync(30);
    expect(test.boundary).toHaveBeenCalledWith(1, expect.any(AbortSignal));
    expect(test.push).toHaveBeenCalledTimes(1);
    finishBoundary();
    await vi.advanceTimersByTimeAsync(1);
    const [secondBatch] = test.push.mock.calls[1];
    expect(secondBatch.updates).toHaveLength(1);
    expect(secondBatch.base_revision).toBe(1);
    test.controller.dispose();
  });

  it('resumes saving if both attempts to mark a cursor movement time out', async () => {
    const test = rig();
    test.boundary.mockImplementation(() => new Promise(() => {}));
    test.push.mockImplementation(() => new Promise(() => {}));
    await test.controller.reconnect();
    test.controller.markCursorBoundary(test.edit('a'));
    test.edit('b');
    await vi.advanceTimersByTimeAsync(10);
    test.controller.consume(echo(test.push.mock.calls[0][0], 2));
    await vi.advanceTimersByTimeAsync(99);
    expect(test.boundary).toHaveBeenCalledTimes(2);
    expect(test.push).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.boundary.mock.calls.every(([, signal]) => signal.aborted)).toBe(
      true,
    );
    expect(test.unavailable).toHaveBeenCalledTimes(1);
    expect(test.push).toHaveBeenCalledTimes(2);
    test.controller.consume(echo(test.push.mock.calls[1][0], 3));
    expect(test.statuses.at(-1)).toBe('Synced');
    test.controller.dispose();
  });
});

describe('durable protocol v2', () => {
  it('applies a canonical v2 echo and retires the batch', async () => {
    const test = rig({ protocolVersion: 2 });
    await test.controller.reconnect();
    test.push.mockImplementation(() => new Promise(() => {}));
    test.edit('!');
    await vi.advanceTimersByTimeAsync(10);
    const [batch] = test.push.mock.calls[0];
    expect(batch.protocol_version).toBe(2);
    test.receivers[0].onEvent(echo(batch, 2));
    expect(test.controller.confirmedDocument()).toEqual({
      source: 'x!',
      revision: 1,
      eventSeq: 2,
    });
    test.controller.dispose();
  });

  it('stops on an incompatible durable version', async () => {
    const test = rig({ protocolVersion: 2 });
    await test.controller.reconnect();
    test.receivers[0].onEvent({
      type: 'execution.changed',
      protocol_version: 1,
      event_seq: 2,
      recorded_at: '2026-12-19T10:00:00Z',
      payload: {},
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(test.statuses.at(-1)).toBe('Sync error');
    expect(test.catchUp).toHaveBeenCalledOnce();
  });
});

describe('recovery backoff', () => {
  it('limits persistent catch-up 429s independently of the edit interval', async () => {
    const test = rig({ batchInterval: 250 });
    test.catchUp.mockRejectedValue(new ApiError(429, 'rate_limited', 'busy'));
    await test.controller.reconnect();
    await vi.advanceTimersByTimeAsync(749);
    expect(test.catchUp).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.catchUp).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1499);
    expect(test.catchUp).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.catchUp).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(150);
    expect(test.catchUp.mock.calls.map(([cursor]) => cursor)).toEqual([
      1, 1, 1,
    ]);
    test.controller.dispose();
  });

  it('reconnects once when an outstanding push and its stream fail together', async () => {
    const test = rig();
    await test.controller.reconnect();
    let failPush!: (reason: Error) => void;
    test.push.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failPush = reject;
        }),
    );
    test.push.mockImplementation(() => new Promise(() => {}));
    test.edit('!');
    await vi.advanceTimersByTimeAsync(10);
    failPush(new Error('socket disconnected'));
    test.receivers[0].onClose();
    await vi.advanceTimersByTimeAsync(749);
    expect(test.catchUp).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.catchUp).toHaveBeenCalledTimes(2);
    expect(test.connect).toHaveBeenCalledTimes(2);
    expect(test.receipt).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10);
    expect(test.push.mock.calls[1][0]).toBe(test.push.mock.calls[0][0]);
    test.controller.dispose();
  });

  it('caps recovery backoff at the last jittered step', async () => {
    const test = rig();
    test.catchUp.mockRejectedValue(new Error('offline'));
    await test.controller.reconnect();
    for (const [step, delay] of [
      750, 1500, 3000, 6000, 12000, 22500, 22500,
    ].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(test.catchUp).toHaveBeenCalledTimes(step + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(test.catchUp).toHaveBeenCalledTimes(step + 2);
    }
    test.controller.dispose();
  });

  it('keeps the Retry-After deadline across manual reconnect and offline toggles', async () => {
    const test = rig();
    test.catchUp.mockRejectedValueOnce(
      new ApiError(429, 'rate_limited', 'busy', 5000),
    );
    await test.controller.reconnect();
    test.push.mockImplementation(() => new Promise(() => {}));
    test.edit('!');
    await vi.advanceTimersByTimeAsync(1000);
    test.controller.setOnline(false);
    await vi.advanceTimersByTimeAsync(1000);
    test.controller.setOnline(true);
    await test.controller.reconnect();
    await vi.advanceTimersByTimeAsync(2999);
    expect(test.catchUp).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.catchUp).toHaveBeenCalledTimes(2);
    expect(sendableUpdates(test.state())).toHaveLength(1);
    test.controller.dispose();
  });

  it('chunks Retry-After above the maximum browser timer delay', async () => {
    const test = rig();
    const delay = 2 ** 31 + 1000;
    test.catchUp.mockRejectedValueOnce(
      new ApiError(503, 'unavailable', 'busy', delay),
    );
    await test.controller.reconnect();
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(test.catchUp).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.catchUp).toHaveBeenCalledTimes(2);
    test.controller.dispose();
  });

  it('cancels a scheduled reconnect on disposal', async () => {
    const test = rig();
    test.catchUp.mockRejectedValue(new Error('offline'));
    await test.controller.reconnect();
    test.controller.dispose();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(test.catchUp).toHaveBeenCalledOnce();
  });

  it('preserves backoff across short streams and resets after a stable connection', async () => {
    const test = rig({ kind: 'http' });
    await test.controller.reconnect();
    const failure = new ApiError(503, 'unavailable', 'busy');
    test.receivers[0].onClose(failure);
    test.receivers[0].onClose(failure);
    await vi.advanceTimersByTimeAsync(749);
    expect(test.connect).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(test.connect).toHaveBeenCalledTimes(2);
    test.receivers[1].onClose(failure);
    await vi.advanceTimersByTimeAsync(1499);
    expect(test.connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.connect).toHaveBeenCalledTimes(3);
    test.receivers[2].onPollSuccess?.();
    await vi.advanceTimersByTimeAsync(30_000);
    test.receivers[2].onClose(failure);
    await vi.advanceTimersByTimeAsync(2999);
    expect(test.connect).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.connect).toHaveBeenCalledTimes(4);
    test.receivers[3].onPollSuccess?.();
    await vi.advanceTimersByTimeAsync(30_000);
    test.receivers[3].onPollSuccess?.();
    test.receivers[3].onClose(failure);
    await vi.advanceTimersByTimeAsync(749);
    expect(test.connect).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.connect).toHaveBeenCalledTimes(5);
    test.controller.dispose();
  });

  it.each([
    ['invalid_cursor', 400, 'Sync error'],
    ['invalid_request', 400, 'Sync error'],
    ['client_upgrade_required', 426, 'Update required'],
    ['client_upgrade_required', 409, 'Update required'],
    ['room_closed', 410, 'Closed'],
  ])('stops polling recovery on %s', async (code, status, expected) => {
    const test = rig({ kind: 'http' });
    await test.controller.reconnect();
    test.receivers[0].onClose(new ApiError(status, code, code));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(test.statuses.at(-1)).toBe(expected);
    expect(test.catchUp).toHaveBeenCalledOnce();
  });

  it('honors receipt throttling and keeps the original unconfirmed batch', async () => {
    const test = rig({ protocolVersion: 2 });
    await test.controller.reconnect();
    test.push.mockRejectedValueOnce(new Error('lost response'));
    test.push.mockImplementation(() => new Promise(() => {}));
    test.receipt.mockRejectedValueOnce(
      new ApiError(429, 'rate_limited', 'busy', 5000),
    );
    test.edit('!');
    await vi.advanceTimersByTimeAsync(760);
    expect(test.receipt).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4999);
    expect(test.receipt).toHaveBeenCalledOnce();
    expect(test.push).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(11);
    expect(test.receipt).toHaveBeenCalledTimes(2);
    const [first, second] = test.push.mock.calls;
    expect(second[0]).toBe(first[0]);
    test.receivers.at(-1)?.onEvent(echo(first[0], 2));
    expect(sendableUpdates(test.state())).toHaveLength(0);
    test.controller.dispose();
  });

  it('lets the catch-up echo retire a batch whose push failed with 429', async () => {
    const test = rig({ protocolVersion: 2 });
    await test.controller.reconnect();
    test.push.mockRejectedValueOnce(
      new ApiError(429, 'rate_limited', 'busy', 5000),
    );
    test.edit('!');
    await vi.advanceTimersByTimeAsync(10);
    const [batch] = test.push.mock.calls[0];
    test.catchUp.mockResolvedValueOnce({
      events: [echo(batch, 2)],
      next_event_seq: 2,
      has_more: false,
      head_event_seq: 2,
      head_revision: 1,
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(test.catchUp).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(20);
    expect(test.catchUp).toHaveBeenCalledTimes(2);
    expect(test.receipt).not.toHaveBeenCalled();
    expect(test.push).toHaveBeenCalledOnce();
    expect(test.controller.confirmedDocument()?.source).toBe('x!');
    test.controller.dispose();
  });
});

it('keeps pending through room_full, respects Retry-After and retries the same batch', async () => {
  const test = rig();
  await test.controller.reconnect();
  test.push
    .mockRejectedValueOnce(new ApiError(429, 'room_full', 'Full', 3000))
    .mockImplementation(() => new Promise(() => {}));
  test.edit('!');
  await vi.advanceTimersByTimeAsync(10);
  expect(test.statuses.at(-1)).toBe('Room is full');
  expect(test.controller.confirmedDocument()).toBeUndefined();
  test.edit('?');
  expect(test.state().doc.toString()).toBe('x!');
  expect(sendableUpdates(test.state())).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(test.connect).toHaveBeenCalledTimes(1);
  test.controller.retryAdmission();
  await vi.advanceTimersByTimeAsync(1999);
  expect(test.connect).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(test.receipt).toHaveBeenCalledWith(
    test.push.mock.calls[0][0],
    expect.any(AbortSignal),
  );
  expect(test.statuses.at(-1)).toBe('Saving');
  await vi.advanceTimersByTimeAsync(10);
  const batch = test.push.mock.calls[1][0];
  expect(batch).toBe(test.push.mock.calls[0][0]);
  test.receivers[1].onEvent(echo(batch, 2));
  expect(sendableUpdates(test.state())).toHaveLength(0);
  expect(test.state().doc.toString()).toBe('x!');
  expect(test.statuses.at(-1)).toBe('Synced');
  test.controller.dispose();
});

it('recovers a stream gap that arrives before admission has finished', async () => {
  const test = rig();
  let confirm!: () => void;
  const admission = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  test.connect.mockImplementationOnce(async (options) => {
    test.receivers.push(options);
    return {
      kind: 'ws',
      admit: () => admission,
      close: vi.fn(),
      push: test.push,
    };
  });

  const first = test.controller.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  test.receivers[0].onEvent({
    protocol_version: 1,
    type: 'participant.renamed',
    event_seq: 3,
    recorded_at: '2026-12-19T10:00:00Z',
    payload: { display_name: 'Sam' },
  });
  confirm();
  await first;
  expect(test.statuses).not.toContain('Synced');
  await vi.advanceTimersByTimeAsync(750);
  expect(test.catchUp.mock.calls.map(([cursor]) => cursor)).toEqual([1, 1]);
  expect(test.statuses.at(-1)).toBe('Synced');
  test.controller.dispose();
});

it('continues reading on a legacy HTTP connection without enabling edits or Run', async () => {
  const test = rig();
  test.connect.mockImplementationOnce(async (options) => {
    test.receivers.push(options);
    return {
      kind: 'http',
      admit: async () => 'read-only' as const,
      close: vi.fn(),
      push: test.push,
    };
  });

  await test.controller.reconnect();
  expect(test.statuses.at(-1)).toBe('Read-only');
  expect(test.controller.confirmedDocument()).toBeUndefined();
  await expect(
    test.controller.flushForRun(new AbortController().signal),
  ).rejects.toThrow();
  test.edit('!');
  expect(test.state().doc.toString()).toBe('x');
  expect(test.push).not.toHaveBeenCalled();
  test.controller.dispose();
});

it('external terminal exam state stops reconnect and rejects a pending Run flush without discarding edits', async () => {
  const test = rig({ protocolVersion: 3 });
  await test.controller.reconnect();
  test.push.mockImplementation(() => new Promise(() => {}));
  test.edit('!');
  const flush = test.controller.flushForRun(new AbortController().signal);
  const rejected = expect(flush).rejects.toThrow('Could not confirm');
  test.controller.close();
  await rejected;
  await test.controller.reconnect();
  test.controller.setOnline(false);
  test.controller.setOnline(true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(test.connect).toHaveBeenCalledOnce();
  expect(test.statuses.at(-1)).toBe('Closed');
  expect(test.state().doc.toString()).toBe('x!');
  expect(sendableUpdates(test.state())).toHaveLength(1);
});

const accessLoss = [
  new ApiError(401, 'session_required', 'reset'),
  new ApiError(403, 'client_forbidden', 'denied'),
  new ApiError(404, 'room_not_found', 'deleted'),
];

it.each(accessLoss)(
  'authoritative access loss $status clears private originals without discarding pending editor text',
  async (error) => {
    const source = {
      files: vi.fn(async () => ({
        items: [
          {
            name: 'train.csv',
            size_bytes: 8,
            sha256:
              '0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5',
            version: 'v1',
          },
        ],
      })),
      file: vi.fn(async () => new Response('original')),
    };
    const cache = new DatasetCache(source);
    const signal = new AbortController().signal;
    await cache.load(signal);
    const lost = vi.fn(() => cache.clear());
    const test = rig({ onAccessLost: lost });
    await test.controller.reconnect();
    test.edit(' pending');
    test.receivers[0].onClose(error);
    expect(test.state().doc.toString()).toBe('x pending');
    expect(sendableUpdates(test.state())).toHaveLength(1);
    expect(lost).toHaveBeenCalledOnce();
    expect(test.statuses.at(-1)).toBe('Sync error');
    await cache.load(signal);
    expect(source.file).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60000);
    expect(test.connect).toHaveBeenCalledOnce();
    test.controller.dispose();
  },
);
it.each([
  new TypeError('network'),
  new ApiError(500, 'internal_error', 'temporary'),
])(
  'transient failure retains pending text without authoritative cleanup %s',
  async (failure) => {
    const lost = vi.fn();
    const test = rig({ onAccessLost: lost });
    await test.controller.reconnect();
    test.edit(' pending');
    test.receivers[0].onClose(failure);
    expect(lost).not.toHaveBeenCalled();
    expect(test.state().doc.toString()).toBe('x pending');
    expect(sendableUpdates(test.state())).toHaveLength(1);
    test.controller.dispose();
  },
);
it.each(accessLoss)('evicts datasets after Run on $status', async (error) => {
  const { ExecutionController } = await import('../execution/controller');
  const { RuntimePool } = await import('../execution/runtime');
  const digest = 'a'.repeat(64),
    signal = new AbortController().signal;
  const doc = {
    source: 'print(1)',
    revision: 1,
    eventSeq: 1,
    language: 'python' as const,
  };
  const policy = {
    enabled_by_default: true,
    reviewer_can_toggle: true,
    allowed_languages: ['python' as const],
    execution_timeout_ms: 5000,
    runtime_load_timeout_ms: 10000,
    max_output_bytes: 1000,
    min_run_interval_ms: 0,
    max_concurrent_runs: 1,
  };
  const api = {
    files: vi.fn(async () => ({
      items: [
        {
          name: 'train.csv',
          size_bytes: 8,
          sha256:
            '0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5',
          version: 'v1',
        },
      ],
    })),
    file: vi.fn(async () => new Response('original')),
    preparation: vi.fn(async () => ({
      runtime: {
        language: 'python' as const,
        profile_id: 'python-base' as const,
        manifest_digest: digest,
        manifest_url: `/runtime/manifests/${digest}.json`,
        download_bytes: 0,
      },
      prelude: '',
      postlude: '',
    })),
    start: vi.fn(async () => ({
      run_id: 'accepted',
      revision: 1,
      language: 'python',
      deadline: '',
      finish_token: 'token',
      manifest_digest: digest,
    })),
    finish: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    setEnabled: vi.fn(async () => ({ enabled: true, event_seq: 1 })),
  };
  const pool = new RuntimePool(async () => ({
    mount: async () => undefined,
    execute: async () => ({
      status: 'completed' as const,
      stdout: '',
      stderr: '',
      durationMs: 1,
    }),
    dispose: vi.fn(),
  }));
  const execution = new ExecutionController({
    api,
    clientID: 'client',
    pool,
    signal,
    context: () => ({ language: 'python', policy }),
    visibleSource: () => doc.source,
    flush: async () => doc,
    confirmed: () => doc,
    feedback: () => {},
  });
  execution.prepareAfterEntry(
    { language: 'python', digest, generation: 1 },
    { preload_mode: 'lazy', preload_timeout_ms: 10000, preload_retries: 0 },
  );
  await execution.run();
  await execution.run();
  expect(api.finish).toHaveBeenCalledTimes(2);
  expect(api.file).toHaveBeenCalledOnce();
  const test = rig({
    protocolVersion: 3,
    onAccessLost: () => execution.cancel(),
  });
  await test.controller.reconnect();
  test.edit(' pending');
  test.catchUp.mockRejectedValueOnce(error);
  await test.controller.reconnect();
  expect(test.statuses.at(-1)).toBe('Sync error');
  expect(test.state().doc.toString()).toBe('x pending');
  expect(sendableUpdates(test.state())).toHaveLength(1);
  await execution.run();
  expect(api.file).toHaveBeenCalledTimes(2);
  expect(api.finish).toHaveBeenCalledTimes(3);
  execution.cancel();
  test.controller.dispose();
});
