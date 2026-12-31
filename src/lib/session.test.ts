import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserClientID,
  rememberDisplayName,
  savedDisplayName,
} from './browser-profile';
import { ApiError, request } from './api';
import { createRoom } from './create-room';
import { bootstrap, enterRoom, takeReviewerFragment } from './session';

const origin = 'https://potampad.test';
const examples = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/api-v1.json', import.meta.url),
    'utf8',
  ),
);
const alias = examples.create_room.response.room.alias as string;

function browser(path: string) {
  const location = new URL(path, origin);
  const history = { state: { room: true }, replaceState: vi.fn() };
  const page = { location, history };
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', page);
  return page;
}

afterEach(() => vi.unstubAllGlobals());

describe('same-origin room requests', () => {
  it('uses the saved personal name for an explicit reviewer grant', async () => {
    browser('/r/' + alias + '#reviewer=synthetic-secret');
    vi.stubGlobal('localStorage', { getItem: () => 'Mira' });
    let body: Record<string, unknown> = {};
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return Response.json(examples.join_room.response);
    });
    await enterRoom(alias);
    expect(body.display_name).toBe('Mira');
  });

  it('pins credentials and redirects for a POST with a reviewer secret', async () => {
    browser('/');
    const fetch = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await request('/rooms/blue-hippo/reviewer', {
      method: 'POST',
      credentials: 'include',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ secret: 'synthetic' }),
    });
    expect(fetch).toHaveBeenCalledWith(
      '/api/v1/rooms/blue-hippo/reviewer',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        mode: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'strict-origin',
      }),
    );
    expect(fetch.mock.calls[0][1].headers.get('X-PotamPad-CSRF')).toBe('1');
  });

  it.each([
    'https://outside.test/rooms',
    '//outside.test/rooms',
    '/../../outside',
    '/rooms#secret',
  ])('rejects %s before fetch', async (path) => {
    browser('/');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(request(path)).rejects.toBeInstanceOf(TypeError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'session_required'],
    [403, 'reviewer_required'],
    [409, 'alias_taken'],
    [410, 'room_closed'],
  ])('surfaces status %i and stable code %s', async (status, code) => {
    browser('/');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: { code, message: 'Server detail' } },
            { status },
          ),
        ),
    );
    const failure = request('/rooms/blue-hippo');
    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await expect(failure).rejects.toMatchObject({ status, code });
  });
});

describe('versioned room session flow', () => {
  it('creates a room and joins after session_required', async () => {
    browser(`/r/${alias}`);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ required: false }))
      .mockResolvedValueOnce(
        Response.json(examples.create_room.response, { status: 201 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: 'session_required' } }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json(examples.join_room.response));
    vi.stubGlobal('fetch', fetch);
    await expect(createRoom(alias, 'Alex')).resolves.toEqual(
      examples.create_room.response,
    );
    await expect(enterRoom(alias, { displayName: 'Sam' })).resolves.toEqual(
      examples.join_room.response.session,
    );
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/protection/challenge',
      '/api/v1/rooms',
      `/api/v1/rooms/${alias}/session`,
      `/api/v1/rooms/${alias}/join`,
    ]);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      alias,
      display_name: 'Alex',
    });
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({
      display_name: 'Sam',
    });
  });

  it('removes the link secret before starting a rejected exchange', async () => {
    const data = examples.reviewer_exchange.request;
    const page = browser(`/room/${alias}#reviewer=${data.secret}`);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init: RequestInit) => {
        expect(page.history.replaceState).toHaveBeenCalledWith(
          { room: true },
          '',
          `/room/${alias}`,
        );
        expect(path).toBe(`/api/v1/rooms/${alias}/reviewer`);
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual(data);
        return Response.json(
          { error: { code: 'invalid_reviewer_secret' } },
          { status: 401 },
        );
      }),
    );
    await expect(enterRoom(alias)).rejects.toMatchObject({
      code: 'invalid_reviewer_secret',
    });
  });

  it('upgrades a session with a supplied secret', async () => {
    browser(`/r/${alias}`);
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json(examples.reviewer_exchange.response));
    vi.stubGlobal('fetch', fetch);
    await expect(
      enterRoom(alias, { secret: examples.reviewer_exchange.request.secret }),
    ).resolves.toEqual(examples.reviewer_exchange.response.session);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/rooms/${alias}/reviewer`,
      expect.any(Object),
    );
  });

  it('keeps a closed guest from attempting a second join', async () => {
    browser(`/r/${alias}`);
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ status: 'closed' }));
    vi.stubGlobal('fetch', fetch);
    await expect(enterRoom(alias)).rejects.toMatchObject({
      status: 410,
      code: 'room_closed',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('accepts a complete bootstrap and rejects an absent or incomplete policy', async () => {
    browser(`/r/${alias}`);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(examples.bootstrap))
      .mockResolvedValueOnce(
        Response.json({ ...examples.bootstrap, settings: undefined }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ...examples.bootstrap,
          settings: { ...examples.bootstrap.settings, sync: {} },
        }),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(bootstrap(alias)).resolves.toEqual(examples.bootstrap);
    await expect(bootstrap(alias)).rejects.toMatchObject({
      code: 'invalid_bootstrap',
    });
    await expect(bootstrap(alias)).rejects.toMatchObject({
      code: 'invalid_bootstrap',
    });
  });
});

describe('reviewer fragments', () => {
  it('consumes and removes a reviewer fragment on the matching compatible route', () => {
    const page = browser('/room/Blue-Hippo#reviewer=synthetic');
    expect(takeReviewerFragment('blue-hippo', page)).toBe('synthetic');
    expect(page.history.replaceState).toHaveBeenCalledWith(
      { room: true },
      '',
      '/room/Blue-Hippo',
    );
  });

  it('cannot attach a fragment from one room to another room', () => {
    const page = browser('/r/other#reviewer=synthetic');
    expect(takeReviewerFragment('blue-hippo', page)).toBeUndefined();
    expect(page.history.replaceState).not.toHaveBeenCalled();
  });

  it('removes an empty secret so the rejected link also disappears from the address bar', () => {
    const page = browser('/r/blue-hippo#reviewer=');
    expect(takeReviewerFragment('blue-hippo', page)).toBe('');
    expect(page.history.replaceState).toHaveBeenCalledWith(
      { room: true },
      '',
      '/r/blue-hippo',
    );
  });
});

describe('browser profile', () => {
  function localStore() {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      clear: () => values.clear(),
    });
    return values;
  }

  it('uses the same diagnostic identifier across room navigation and resets it with browser storage', () => {
    localStore();
    browser('/r/first-room');
    const first = browserClientID();
    expect(first).toMatch(/^[a-f0-9-]{36}$/);
    browser('/r/second-room');
    expect(browserClientID()).toBe(first);
    localStorage.clear();
    expect(browserClientID()).not.toBe(first);
  });

  it('prefills the last submitted name while preserving a returning room’s server name', async () => {
    localStore();
    browser(`/r/${alias}`);
    rememberDisplayName('Last accepted in another room');
    const accepted = examples.join_room.response.session;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(accepted));
    vi.stubGlobal('fetch', fetch);
    await expect(enterRoom(alias)).resolves.toEqual(accepted);
    expect(savedDisplayName()).toBe('Last accepted in another room');
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch
      .mockResolvedValueOnce(
        Response.json({ error: { code: 'session_required' } }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json(examples.join_room.response));
    await enterRoom(alias, { displayName: 'Submitted name' });
    expect(savedDisplayName()).toBe(accepted.display_name);
  });
});
