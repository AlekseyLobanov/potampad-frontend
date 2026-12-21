import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { DurableEvent, Push, Receipt } from './consumer';
import { browserTransport } from './transport';

class BrowserStream extends EventTarget {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  close = vi.fn();

  constructor(readonly url: string | URL) {
    super();
  }

  message(data: string, type = 'message') {
    const event = new MessageEvent(type, { data });
    if (type === 'message') this.onmessage?.(event);
    this.dispatchEvent(event);
  }
}

class Socket extends BrowserStream {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = Socket.OPEN;
  onclose: (() => void) | null = null;
  send = vi.fn();

  constructor(url: URL) {
    super(url);
    Socket.instances.push(this);
  }
}

class Source extends BrowserStream {
  static instances: Source[] = [];

  constructor(url: string) {
    super(url);
    Source.instances.push(this);
  }
}

const durable: DurableEvent = {
  type: 'execution.changed',
  protocol_version: 2,
  event_seq: 5,
  recorded_at: '2026-12-21T12:00:00Z',
  payload: { generation: 1 },
};
const presence = {
  protocol_version: 1,
  type: 'presence.left',
  payload: { client_id: 'peer' },
};
const accessClosed = {
  protocol_version: 1,
  type: 'access.closed',
  payload: {},
};
const batch: Push = {
  protocol_version: 2,
  client_id: 'client',
  batch_id: 'batch',
  base_revision: 0,
  updates: [{ changes: [[0, 'x']] }],
};
const receipt: Receipt = {
  client_id: 'client',
  batch_id: 'batch',
  original_base_revision: 0,
  base_revision: 0,
  last_revision: 1,
  event_seq: 5,
};

let lifetime: AbortController;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  Socket.instances = [];
  Source.instances = [];
  lifetime = new AbortController();
  fetchMock.mockReset();
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('EventSource', Source);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  lifetime.abort();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(forceSSE = false) {
  const options = {
    cursor: 4,
    signal: lifetime.signal,
    forceSSE,
    onEvent: vi.fn(),
    onClose: vi.fn(),
    onAccessClosed: vi.fn(),
    onPresence: vi.fn(),
  };
  return {
    options,
    connected: browserTransport('test-room', 'client').connect(options),
  };
}

async function polling() {
  const test = open();
  Socket.instances[0].onerror?.();
  await Promise.resolve();
  Source.instances[0].onerror?.();
  expect((await test.connected).kind).toBe('http');
  return test.options;
}

it('matches a WS receipt by request_id and ignores a foreign receipt', async () => {
  const { connected } = open();
  const socket = Socket.instances[0];
  expect(String(socket.url)).toContain(
    'wss://potampad.test/api/v1/rooms/test-room/ws?client_id=client&after_event_seq=4',
  );
  socket.onopen?.();
  const connection = await connected;
  const accepted = vi.fn();
  const pending = connection.push(batch, lifetime.signal).then(accepted);
  expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
    type: 'edit.push',
    request_id: 'batch',
    payload: batch,
  });
  const reply = {
    type: 'edit.receipt',
    request_id: 'foreign',
    payload: receipt,
  };
  socket.message(JSON.stringify(reply));
  await Promise.resolve();
  expect(accepted).not.toHaveBeenCalled();
  socket.message(JSON.stringify({ ...reply, request_id: 'batch' }));
  await pending;
  expect(accepted).toHaveBeenCalledExactlyOnceWith(receipt);
});

it.each(['error', 'invalid JSON'])(
  'rejects a pending WS push on %s and notifies once',
  async (cause) => {
    const { connected, options } = open();
    const socket = Socket.instances[0];
    socket.onopen?.();
    const connection = await connected;
    const rejection = expect(
      connection.push(batch, lifetime.signal),
    ).rejects.toThrow();
    const closeEvent = socket.onclose;
    if (cause === 'error') socket.onerror?.();
    else socket.message('{');
    closeEvent?.();
    await rejection;
    expect(options.onClose).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledOnce();
    socket.message(JSON.stringify(durable));
    expect(options.onEvent).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  'aborts before opening (forceSSE=%s)',
  async (forceSSE) => {
    const { connected, options } = open(forceSSE);
    lifetime.abort();
    await expect(connected).rejects.toMatchObject({ name: 'AbortError' });
    expect(options.onClose).not.toHaveBeenCalled();
    expect(Socket.instances).toHaveLength(forceSSE ? 0 : 1);
    expect(Source.instances).toHaveLength(forceSSE ? 1 : 0);
    expect(
      (Socket.instances[0] ?? Source.instances[0]).close,
    ).toHaveBeenCalledOnce();
  },
);

it.each([false, true])(
  'aborts an open stream without reconnecting (forceSSE=%s)',
  async (forceSSE) => {
    const { connected, options } = open(forceSSE);
    const stream = Socket.instances[0] ?? Source.instances[0];
    stream.onopen?.();
    await connected;
    lifetime.abort();
    stream.onerror?.();
    stream.message(
      JSON.stringify(durable),
      forceSSE ? durable.type : 'message',
    );
    expect(stream.close).toHaveBeenCalledOnce();
    expect(options.onClose).not.toHaveBeenCalled();
    expect(options.onEvent).not.toHaveBeenCalled();
  },
);

it('falls back from WS to SSE at the supplied cursor', async () => {
  const { connected } = open();
  Socket.instances[0].onerror?.();
  await Promise.resolve();
  const source = Source.instances[0];
  expect(source.url).toBe(
    '/api/v1/rooms/test-room/events?client_id=client&after_event_seq=4',
  );
  source.onopen?.();
  expect((await connected).kind).toBe('sse');
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([false, true])(
  'delivers durable v2 separately from presence v1 (forceSSE=%s)',
  async (forceSSE) => {
    const { connected, options } = open(forceSSE);
    const stream = Socket.instances[0] ?? Source.instances[0];
    if (forceSSE) expect(Socket.instances).toHaveLength(0);
    stream.onopen?.();
    await connected;
    stream.message(
      JSON.stringify(durable),
      forceSSE ? durable.type : 'message',
    );
    stream.message(
      JSON.stringify(presence),
      forceSSE ? presence.type : 'message',
    );
    expect(options.onEvent).toHaveBeenCalledExactlyOnceWith(durable);
    expect(options.onPresence).toHaveBeenCalledOnce();
    expect(options.onPresence.mock.calls[0][0]).toMatchObject({
      type: presence.type,
      payload: presence.payload,
    });
  },
);

it.each([false, true])(
  'retires the stream after access.closed (forceSSE=%s)',
  async (forceSSE) => {
    const { connected, options } = open(forceSSE);
    const stream = Socket.instances[0] ?? Source.instances[0];
    stream.onopen?.();
    await connected;
    stream.message(
      JSON.stringify(accessClosed),
      forceSSE ? accessClosed.type : 'message',
    );
    stream.onerror?.();
    expect(stream.close).toHaveBeenCalledOnce();
    expect(options.onAccessClosed).toHaveBeenCalledOnce();
    expect(options.onClose).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it('paginates HTTP from the last applied durable event and stops on abort', async () => {
  const next = { ...durable, event_seq: 6 };
  fetchMock
    .mockResolvedValueOnce(
      Response.json({
        events: [durable],
        next_event_seq: 5,
        has_more: true,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        events: [next],
        next_event_seq: 6,
        has_more: false,
      }),
    );
  const options = await polling();
  await vi.advanceTimersByTimeAsync(1);
  expect(options.onEvent.mock.calls).toEqual([[durable], [next]]);
  expect(
    fetchMock.mock.calls.map(([url]) =>
      new URL(String(url), location.origin).searchParams.get('after_event_seq'),
    ),
  ).toEqual(['4', '5']);
  lifetime.abort();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(options.onClose).not.toHaveBeenCalled();
});

it('passes the HTTP polling error with Retry-After to the controller', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: { code: 'rate_limited' } },
      {
        status: 429,
        headers: { 'Retry-After': '5' },
      },
    ),
  );
  const options = await polling();
  await vi.advanceTimersByTimeAsync(0);
  const [[failure]] = options.onClose.mock.calls;
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({
    code: 'rate_limited',
    status: 429,
    retryAfterMs: 5000,
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('stops polling when a page claims a cursor past its last durable event', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({
      events: [durable],
      next_event_seq: 6,
      has_more: true,
    }),
  );
  const options = await polling();
  await vi.advanceTimersByTimeAsync(1000);
  expect(options.onClose).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledOnce();
});
