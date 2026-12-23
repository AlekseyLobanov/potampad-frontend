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

function openOptions(forceSSE = false) {
  return {
    cursor: 4,
    signal: lifetime.signal,
    forceSSE,
    onEvent: vi.fn(),
    onClose: vi.fn(),
    onAccessClosed: vi.fn(),
    onPresence: vi.fn(),
  };
}

function open(forceSSE = false) {
  const options = openOptions(forceSSE);
  return {
    options,
    connected: browserTransport('test-room', 'client').connect(options),
  };
}

async function openHTTP(transport = browserTransport('test-room', 'client')) {
  const options = openOptions();
  const test = { options, connected: transport.connect(options) };
  Socket.instances.at(-1)?.onerror?.();
  await Promise.resolve();
  Source.instances.at(-1)?.onerror?.();
  const connection = await test.connected;
  expect(connection.kind).toBe('http');
  return { ...test, connection };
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
  const { options } = await openHTTP();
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
  const { options } = await openHTTP();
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
  const { options } = await openHTTP();
  await vi.advanceTimersByTimeAsync(1000);
  expect(options.onClose).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledOnce();
});

const cursorUpdate = {
  client_id: 'client',
  presence_seq: 1,
  revision: 0,
  selections: [{ anchor: 0, head: 0 }],
  primary: 0,
};

function delayedResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function pollingAPI(
  respond: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  fetchMock.mockImplementation(async (url, init) => {
    if (String(url).includes('/sync?'))
      return Response.json({ events: [], next_event_seq: 4, has_more: false });
    return respond(String(url), init);
  });
}

it('coalesces overlapping cursor updates while one registration is pending', async () => {
  const registration = delayedResponse();
  const updates: unknown[] = [];
  pollingAPI((url, init) => {
    if (url.endsWith('/polling')) return registration.promise;
    updates.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  });
  const { connection } = await openHTTP();
  void connection.presence?.(cursorUpdate, lifetime.signal);
  void connection.presence?.(
    { ...cursorUpdate, presence_seq: 2 },
    lifetime.signal,
  );
  await vi.advanceTimersByTimeAsync(0);
  const registrations = fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith('/polling'),
  );
  expect(registrations).toHaveLength(1);
  expect(JSON.parse(String(registrations[0][1]?.body))).toEqual({
    client_id: 'client',
  });
  registration.resolve(Response.json({ polling_id: 'generation-a' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(updates).toEqual([
    { ...cursorUpdate, presence_seq: 2, polling_id: 'generation-a' },
  ]);
});

it.each(['close', 'abort'] as const)(
  'discards a late registration response after %s',
  async (action) => {
    const registration = delayedResponse();
    let requestSignal: AbortSignal | null | undefined;
    pollingAPI((_url, init) => {
      requestSignal = init?.signal;
      return registration.promise;
    });
    const { connection } = await openHTTP();
    void connection.presence?.(cursorUpdate, lifetime.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(requestSignal?.aborted).toBe(false);
    if (action === 'close') connection.close();
    else lifetime.abort();
    expect(requestSignal?.aborted).toBe(true);
    registration.resolve(Response.json({ polling_id: 'retired' }));
    await vi.advanceTimersByTimeAsync(30000);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/presence')),
    ).toHaveLength(0);
  },
);

it('recovers the polling generation after a network error and TTL expiry', async () => {
  let registrations = 0;
  let attempts = 0;
  const ids: string[] = [];
  pollingAPI((url, init) => {
    if (url.endsWith('/polling'))
      return Response.json({
        polling_id: ++registrations === 1 ? 'before' : 'after',
      });
    ids.push(JSON.parse(String(init?.body)).polling_id);
    if (++attempts === 2) throw new TypeError('network disconnected');
    if (attempts === 3)
      return Response.json(
        { error: { code: 'stale_connection' } },
        { status: 409 },
      );
    return new Response(null, { status: 204 });
  });
  const { connection, options } = await openHTTP();
  await connection.presence?.(cursorUpdate, lifetime.signal);
  await vi.advanceTimersByTimeAsync(0);
  await connection.presence?.(
    { ...cursorUpdate, presence_seq: 2 },
    lifetime.signal,
  );
  await vi.advanceTimersByTimeAsync(10000);
  expect(ids).toEqual(['before', 'before', 'before', 'after']);
  expect(registrations).toBe(2);
  expect(options.onClose).not.toHaveBeenCalled();
});

it.each([401, 403, 404, 410, 501])(
  'keeps sync alive and stops polling presence after registration status %s',
  async (status) => {
    pollingAPI(() => Response.json({}, { status }));
    const { connection, options } = await openHTTP();
    await connection.presence?.(cursorUpdate, lifetime.signal);
    await vi.advanceTimersByTimeAsync(10000);
    await connection.presence?.(
      { ...cursorUpdate, presence_seq: 2 },
      lifetime.signal,
    );
    await vi.advanceTimersByTimeAsync(10000);
    expect(
      fetchMock.mock.calls.filter(([url]) => !String(url).includes('/sync?')),
    ).toHaveLength(1);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(2);
    expect(options.onClose).not.toHaveBeenCalled();
  },
);

it.each([429, 503])(
  'honors Retry-After on HTTP presence status %s',
  async (status) => {
    let registrations = 0;
    pollingAPI((url) => {
      if (url.endsWith('/polling')) {
        if (++registrations === 1)
          return Response.json({}, { status, headers: { 'Retry-After': '4' } });
        return Response.json({ polling_id: 'after-backoff' });
      }
      return new Response(null, { status: 204 });
    });
    const { connection } = await openHTTP();
    await connection.presence?.(cursorUpdate, lifetime.signal);
    await vi.advanceTimersByTimeAsync(3999);
    await connection.presence?.(
      { ...cursorUpdate, presence_seq: 2 },
      lifetime.signal,
    );
    expect(registrations).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(registrations).toBe(2);
  },
);

it('preserves the advertised presence retry deadline through HTTP reconnection', async () => {
  const transport = browserTransport('test-room', 'client');
  let registrations = 0;
  pollingAPI((url) => {
    if (url.endsWith('/polling')) {
      if (++registrations === 1)
        return Response.json(
          {},
          { status: 429, headers: { 'Retry-After': '4' } },
        );
      return Response.json({ polling_id: 'after-reconnect' });
    }
    return new Response(null, { status: 204 });
  });
  const first = await openHTTP(transport);
  await first.connection.presence?.(cursorUpdate, lifetime.signal);
  await vi.advanceTimersByTimeAsync(500);
  first.connection.close();
  const second = await openHTTP(transport);
  await second.connection.presence?.(cursorUpdate, lifetime.signal);
  await vi.advanceTimersByTimeAsync(3499);
  expect(registrations).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(registrations).toBe(2);
});

it('reads the polling roster independently of durable pages and stops on close', async () => {
  const onPresenceSnapshot = vi.fn();
  const options = { ...openOptions(), onPresenceSnapshot };
  const joined = {
    participant_id: 'peer',
    display_name: 'Sam',
    client: cursorUpdate,
  };
  let reads = 0;
  pollingAPI(() => {
    reads++;
    return Response.json({ participant_count: 1, clients: [joined] });
  });
  const connected = browserTransport('test-room', 'client').connect(options);
  Socket.instances[0].onerror?.();
  await Promise.resolve();
  Source.instances[0].onerror?.();
  const connection = await connected;
  await vi.advanceTimersByTimeAsync(750);
  expect(onPresenceSnapshot).toHaveBeenLastCalledWith([joined]);
  expect(reads).toBe(1);
  connection.close();
  await vi.advanceTimersByTimeAsync(5000);
  expect(reads).toBe(1);
});

it('waits for WS admission and reports room_full without a request_id', async () => {
  const { connected, options } = open();
  fetchMock.mockResolvedValue(Response.json({ clients: [] }));
  const socket = Socket.instances[0];
  socket.onopen?.();
  const connection = await connected;
  const admitted = vi.fn();
  const admission = connection.admit?.(lifetime.signal).then(admitted);
  await vi.advanceTimersByTimeAsync(1);
  expect(admitted).not.toHaveBeenCalled();
  socket.message(JSON.stringify({ error: { code: 'room_full' } }));
  await admission?.catch(() => undefined);
  expect(options.onClose).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 'room_full', status: 429 }),
  );
  expect(Source.instances).toHaveLength(0);
});

it.each([false, true])(
  'requires an HTTP registration after failed streams (forceSSE=%s)',
  async (forceSSE) => {
    const { connected } = open(forceSSE);
    Socket.instances[0]?.onerror?.();
    await Promise.resolve();
    Source.instances[0].onerror?.();
    const connection = await connected;
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: { code: 'room_full' } },
        { status: 429, headers: { 'Retry-After': '4' } },
      ),
    );
    await expect(connection.admit?.(lifetime.signal)).rejects.toMatchObject({
      code: 'room_full',
      retryAfterMs: 4000,
    });
    expect(fetchMock.mock.calls[0][0]).toMatch(/presence\/polling$/);
    connection.close();
  },
);

it('keeps polling durable events when the legacy API has no admission route', async () => {
  const { connection, options } = await openHTTP();
  fetchMock
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'not_found' } }, { status: 404 }),
    )
    .mockResolvedValueOnce(
      Response.json({ events: [durable], next_event_seq: 5, has_more: false }),
    );
  await expect(connection.admit?.(lifetime.signal)).resolves.toBe('read-only');
  await vi.advanceTimersByTimeAsync(0);
  expect(options.onEvent).toHaveBeenCalledExactlyOnceWith(durable);
  expect(options.onClose).not.toHaveBeenCalled();
});

it.each([false, true])(
  'handles v3 service notices outside the durable cursor (SSE=%s)',
  async (sse) => {
    const options = { ...openOptions(sse), onExamStateChanged: vi.fn() };
    const connected = browserTransport('test-room', 'client').connect(options);
    const stream = sse ? Source.instances[0] : Socket.instances[0];
    stream.onopen?.();
    await connected;
    stream.message(
      JSON.stringify({
        protocol_version: 3,
        type: 'exam.state_changed',
        payload: {},
      }),
      sse ? 'exam.state_changed' : 'message',
    );
    expect(options.onExamStateChanged).toHaveBeenCalledOnce();
    expect(options.onEvent).not.toHaveBeenCalled();
    stream.message(
      JSON.stringify({
        protocol_version: 3,
        type: 'access.revoked',
        payload: {},
      }),
      sse ? 'access.revoked' : 'message',
    );
    expect(stream.close).toHaveBeenCalledOnce();
    expect(options.onClose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 401, code: 'session_required' }),
    );
  },
);

it.each([false, true])(
  'surfaces server upgrade controls as terminal 409 (SSE=%s)',
  async (sse) => {
    const { options, connected } = open(sse);
    const stream = sse ? Source.instances[0] : Socket.instances[0];
    stream.onopen?.();
    await connected;
    stream.message(
      JSON.stringify({ type: 'client.upgrade_required' }),
      sse ? 'client.upgrade_required' : 'message',
    );
    expect(stream.close).toHaveBeenCalledOnce();
    expect(options.onClose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 409, code: 'client_upgrade_required' }),
    );
  },
);

it('retains the negotiated v3 batch and events over HTTP fallback', async () => {
  const { connection, options } = await openHTTP();
  const v3batch = { ...batch, protocol_version: 3 };
  fetchMock.mockResolvedValueOnce(Response.json(receipt));
  expect(await connection.push(v3batch, lifetime.signal)).toEqual(receipt);
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual(v3batch);
  fetchMock.mockResolvedValueOnce(
    Response.json({
      events: [{ ...durable, protocol_version: 3 }],
      next_event_seq: 5,
      head_revision: 0,
      head_event_seq: 5,
      has_more: false,
    }),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(options.onEvent).toHaveBeenCalledExactlyOnceWith({
    ...durable,
    protocol_version: 3,
  });
  connection.close();
});

it.each([false, true])(
  'protocol3 access.closed retires stream without retry (SSE=%s)',
  async (forceSSE) => {
    const { connected, options } = open(forceSSE);
    const stream = Socket.instances[0] ?? Source.instances[0];
    stream.onopen?.();
    await connected;
    const notice = { ...accessClosed, protocol_version: 3 };
    stream.message(JSON.stringify(notice), forceSSE ? notice.type : 'message');
    stream.onerror?.();
    expect(options.onAccessClosed).toHaveBeenCalledOnce();
    expect(options.onClose).not.toHaveBeenCalled();
    expect(stream.close).toHaveBeenCalledOnce();
  },
);
