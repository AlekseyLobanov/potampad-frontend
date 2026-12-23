import { afterEach, expect, it, vi } from 'vitest';
import { executionAPI } from './api';

afterEach(() => vi.unstubAllGlobals());

it('sends the prepared digest with typed permission while legacy omits it', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const fetcher = vi.fn().mockImplementation(async () => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const api = executionAPI('room', 'tab');
  const snapshot = {
    source: 'print(1)',
    revision: 1,
    eventSeq: 2,
    language: 'python' as const,
  };
  await api.start(
    { ...snapshot, manifest_digest: 'a'.repeat(64) },
    new AbortController().signal,
  );
  expect(JSON.parse(fetcher.mock.calls[0]?.[1].body)).toMatchObject({
    manifest_digest: 'a'.repeat(64),
    revision: 1,
    event_seq: 2,
  });
  await api.start(snapshot, new AbortController().signal);
  expect(JSON.parse(fetcher.mock.calls[1]?.[1].body)).not.toHaveProperty(
    'manifest_digest',
  );
});

it('reads preparation only through the authorized no-store room endpoint', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const runtime = {
    language: 'python',
    profile_id: 'python-base',
    manifest_digest: 'a'.repeat(64),
    manifest_url: `/runtime/manifests/${'a'.repeat(64)}.json`,
    download_bytes: 10,
  };
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json({ runtime, prelude: '', postlude: '' }));
  vi.stubGlobal('fetch', fetcher);
  expect(
    await executionAPI('room', 'tab').preparation(new AbortController().signal),
  ).toEqual({ runtime, prelude: '', postlude: '' });
  expect(String(fetcher.mock.calls[0]?.[0])).toContain(
    '/rooms/room/execution/preparation',
  );
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
    cache: 'no-store',
    credentials: 'same-origin',
  });
});
it('M4 reads current metadata and original binary through authorized private no-store endpoints', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const fetcher = vi
    .fn()
    .mockImplementation(async (path) =>
      String(path).endsWith('/files')
        ? Response.json({ items: [] })
        : new Response('original'),
    );
  vi.stubGlobal('fetch', fetcher);
  const api = executionAPI('room', 'tab');
  const signal = new AbortController().signal;
  expect(await api.files(signal)).toEqual({ items: [] });
  expect(await (await api.file('train.csv', signal)).text()).toBe('original');
  expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
    '/api/v1/rooms/room/files',
    '/api/v1/rooms/room/files/train.csv',
  ]);
  for (const [, init] of fetcher.mock.calls)
    expect(init).toMatchObject({
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      mode: 'same-origin',
    });
});
it('M4 rejects traversal before issuing any authorized file request', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  await expect(
    executionAPI('room', 'tab').file(
      '../private',
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
it('M4 preserves terminal room error codes without exposing backend details', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        { error: { code: 'room_closed', message: 'private-storage-path' } },
        { status: 410 },
      ),
    ),
  );
  await expect(
    executionAPI('room', 'tab').file('train.csv', new AbortController().signal),
  ).rejects.toMatchObject({
    status: 410,
    code: 'room_closed',
    message: 'Dataset preparation is unavailable.',
  });
});
