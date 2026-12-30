import { afterEach, expect, it, vi } from 'vitest';
import { getHealth, healthReason, type InstanceHealth } from './health';

afterEach(() => vi.unstubAllGlobals());

it('requests authenticated diagnosis independently of metrics', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const result: InstanceHealth = {
    status: 'unavailable',
    live: true,
    ready: false,
    checked_at: '2026-12-30T12:00:00Z',
    checks: { database: { status: 'failed', reason: 'timeout' } },
  };
  const fetch = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify(result)),
  );
  vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  expect(await getHealth(controller.signal)).toEqual(result);
  expect(fetch.mock.calls[0]).toMatchObject([
    '/api/v1/admin/health',
    {
      signal: controller.signal,
      credentials: 'same-origin',
      cache: 'no-store',
    },
  ]);
  expect(healthReason('timeout')).toBe('Check timed out');
  expect(healthReason('stale')).toBe(
    'Scheduled operation has not completed recently',
  );
  expect(healthReason('unrecognized')).toBe('Unknown reason');
});
