import { afterEach, describe, expect, it, vi } from 'vitest';
import { readTaskPreview } from './task-preview';

afterEach(() => vi.unstubAllGlobals());

describe('local task preview', () => {
  it('sends the grant only in a read-only preview request', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ document: { text: 'initial', revision: 0 } }),
      );
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await readTaskPreview('room-alias', 'grant', signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/v1/rooms/room-alias/task-preview',
    );
    expect(fetch.mock.calls[0][1].body).toBe(
      JSON.stringify({ grant: 'grant' }),
    );
    expect(fetch.mock.calls[0][1].method).toBe('POST');
  });
});
