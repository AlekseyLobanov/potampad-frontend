import { collab, sendableUpdates } from '@codemirror/collab';
import { ChangeSet, EditorState } from '@codemirror/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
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
    protocol_version: 1,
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
    maxBatchBytes?: number;
    maxDocumentBytes?: number;
    metrics?: boolean;
  } = {},
) {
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
      return { push, close: vi.fn(), kind: options.forceSSE ? 'sse' : 'ws' };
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
    protocolVersion: 1,
    initialCursor: 1,
    maxDocumentBytes: options.maxDocumentBytes,
    policy: {
      ...policy,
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
    receivers,
    reportMetrics,
    reject,
    boundary,
    unavailable,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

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
    await vi.advanceTimersByTimeAsync(80);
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
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(40);
    expect(test.receipt).toHaveBeenCalled();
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
