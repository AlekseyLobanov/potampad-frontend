import { afterEach, expect, it, vi } from 'vitest';
import {
  getHealth,
  healthDetailsPosition,
  healthReason,
  type InstanceHealth,
} from './health';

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

it('places health details below the status when the report fits', () => {
  expect(
    healthDetailsPosition({ top: 198, bottom: 231, right: 1404 }, 1440, 900),
  ).toBe('top:231px;left:1014px;width:390px;max-height:500px');
});

it('flips health details above the status in a short viewport', () => {
  expect(
    healthDetailsPosition({ top: 286, bottom: 319, right: 90 }, 390, 320),
  ).toBe('bottom:34px;left:12px;width:366px;max-height:274px');
});

it('limits health details to the larger available space and clamps to the viewport', () => {
  expect(
    healthDetailsPosition({ top: 186, bottom: 219, right: 755 }, 761, 500),
  ).toBe('top:219px;left:359px;width:390px;max-height:269px');
  expect(
    healthDetailsPosition({ top: 286, bottom: 319, right: 90 }, 320, 480),
  ).toBe('bottom:194px;left:12px;width:296px;max-height:274px');
});

it('closes the report if the anchor is outside the viewport or no space is available', () => {
  expect(
    healthDetailsPosition({ top: -50, bottom: 0, right: 90 }, 390, 320),
  ).toBeUndefined();
  expect(
    healthDetailsPosition({ top: 320, bottom: 353, right: 90 }, 390, 320),
  ).toBeUndefined();
  expect(
    healthDetailsPosition({ top: 12, bottom: 40, right: 90 }, 20, 320),
  ).toBeUndefined();
  expect(
    healthDetailsPosition({ top: 12, bottom: 40, right: 90 }, 390, 20),
  ).toBeUndefined();
  expect(
    healthDetailsPosition({ top: 10, bottom: 310, right: 90 }, 390, 320),
  ).toBeUndefined();
});
