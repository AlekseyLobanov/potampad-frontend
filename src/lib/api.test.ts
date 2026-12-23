import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, request } from './api';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  ['5', 5000],
  ['Mon, 21 Dec 2026 12:00:05 GMT', 5000],
  ['Monday, 21-Dec-26 12:00:05 GMT', 5000],
  ['Mon Dec 21 12:00:05 2026', 5000],
  [null, undefined],
  ['Mon, 21 Dec 2026 11:59:55 GMT', undefined],
  ['garbage', undefined],
  ['Mon, 21 Dec 2026 12:00:05 PST', undefined],
  ['-1', undefined],
  ['2.5', undefined],
  ['0', 0],
  ['2147485', 2_147_485_000],
  ['999999999999999999999999', Number.MAX_SAFE_INTEGER],
])('parses Retry-After %s as %s ms', async (value, retryAfterMs) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json(
        { error: { code: 'rate_limited', message: 'busy' } },
        {
          status: 429,
          headers: value === null ? {} : { 'Retry-After': value },
        },
      ),
    ),
  );
  const failure: unknown = await request('/rooms').catch(
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ status: 429, code: 'rate_limited' });
  expect((failure as ApiError).retryAfterMs).toBe(retryAfterMs);
});

it('preserves structured validation issues for forms', async () => {
  const issues = [
    {
      field: 'protection.pow.create_enabled',
      message: 'A secret is required.',
      hint: 'Configure secret_file and restart.',
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Review settings.',
            details: { issues },
          },
        },
        { status: 400 },
      ),
    ),
  );
  await expect(request('/admin/settings')).rejects.toMatchObject({
    details: { issues },
  });
});
