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
