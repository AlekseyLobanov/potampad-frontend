import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdminRoomList,
  createToken,
  listTokens,
  setTokenDisabled,
  deleteToken,
  TokenSecret,
  deleteRoom,
  listRooms,
  login,
  logout,
  patchSettings,
  type RoomPage,
  type RoomSort,
  type RoomSummary,
} from './admin';

const sample: RoomSummary = {
  id: 'room-1',
  alias: 'blue-hippo',
  status: 'open',
  created_at: '2026-12-19T10:00:00Z',
  last_activity_at: '2026-12-19T10:00:00Z',
  revision: 1,
};

beforeEach(() => vi.stubGlobal('location', new URL('https://potampad.test')));
afterEach(() => vi.unstubAllGlobals());

describe('administration flow', () => {
  it('sends the token only in the login body, supports refusal, logout and a second login', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: 'invalid_admin_token' } },
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ expires_at: '2026-12-19T11:00:00Z' }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        Response.json({ expires_at: '2026-12-19T11:00:00Z' }),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(login('bad')).rejects.toMatchObject({ status: 401 });
    await login('fixture-token');
    await logout();
    await login('fresh-token');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(
      Array(4).fill('/api/v1/admin/session'),
    );
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      token: 'fixture-token',
    });
    expect(fetch.mock.calls[2][1].method).toBe('DELETE');
  });

  it('preserves false and null overrides and reports a version conflict', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ version: 9, values: {}, sources: {} }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: 'state_conflict' } }, { status: 409 }),
      );
    vi.stubGlobal('fetch', fetch);
    const overrides = {
      'creation.public_creation_enabled': false,
      'room_defaults.ttl': null,
    };
    await patchSettings(8, overrides);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      expected_version: 8,
      overrides,
    });
    await expect(patchSettings(8, overrides)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('deletes by immutable ID and keeps a concurrent stale page from resurrecting the room', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    let deliver!: (page: RoomPage) => void;
    const held = new Promise<RoomPage>((resolve) => {
      deliver = resolve;
    });
    const change = vi.fn();
    const list = new AdminRoomList(() => held, deleteRoom, change);
    const refresh = list.load('');
    await list.remove(sample.id);
    deliver({ rooms: [sample], next_cursor: null });
    await refresh;
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/admin/rooms/room-1');
    expect(change).toHaveBeenLastCalledWith({ rooms: [], next_cursor: null });
    list.dispose();
  });

  it('continues pages using the same filter and sort, then resets the cursor on a new sort', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ rooms: [sample], next_cursor: 'first' }),
      )
      .mockResolvedValueOnce(
        Response.json({
          rooms: [{ ...sample, id: 'room-2' }],
          next_cursor: 'second',
        }),
      )
      .mockResolvedValueOnce(Response.json({ rooms: [], next_cursor: null }));
    vi.stubGlobal('fetch', fetch);
    const change = vi.fn();
    const list = new AdminRoomList(listRooms, deleteRoom, change);
    const ascending: RoomSort = { field: 'alias', direction: 'asc' };
    const descending: RoomSort = { field: 'alias', direction: 'desc' };
    await list.load('blue', false, ascending);
    await list.load('blue', true, descending);
    await list.load('blue', true, ascending);
    expect(
      change.mock.lastCall?.[0].rooms.map(({ id }: RoomSummary) => id),
    ).toEqual(['room-1', 'room-2']);
    await list.load('blue', false, descending);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/admin/rooms?alias=blue&sort=alias&order=asc',
      '/api/v1/admin/rooms?alias=blue&cursor=first&sort=alias&order=asc',
      '/api/v1/admin/rooms?alias=blue&sort=alias&order=desc',
    ]);
    expect(change).toHaveBeenLastCalledWith({ rooms: [], next_cursor: null });
    list.dispose();
  });
});

const tokenMetadata = {
  id: 'token-1',
  label: 'Automation',
  created_at: '2026-12-22T10:00:00Z',
  last_used_at: null,
  expires_at: null,
  disabled_at: null,
};

describe('API tokens', () => {
  it('creates a token with nullable expiry and returns the one-time secret', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { ...tokenMetadata, secret: 'api_fixture' },
          { status: 201 },
        ),
      );
    vi.stubGlobal('fetch', fetch);
    expect(await createToken('Automation', null)).toEqual({
      ...tokenMetadata,
      secret: 'api_fixture',
    });
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/admin/api-tokens');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      label: 'Automation',
      expires_at: null,
    });
    expect(fetch.mock.calls[0][1].headers.get('X-PotamPad-CSRF')).toBe('1');
  });
  it('keeps secrets out of the permanent paginated token model', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          items: [{ ...tokenMetadata, secret: 'must-be-discarded' }],
          next_cursor: 'second',
        }),
      ),
    );
    expect(await listTokens('first')).toEqual({
      items: [tokenMetadata],
      next_cursor: 'second',
    });
  });
  it.each([true, false])(
    'sets disabled=%s by immutable ID',
    async (disabled) => {
      const fetch = vi
        .fn()
        .mockResolvedValue(Response.json({ id: 'token/1', disabled }));
      vi.stubGlobal('fetch', fetch);
      expect(await setTokenDisabled('token/1', disabled)).toEqual({
        id: 'token/1',
        disabled,
      });
      expect(fetch.mock.calls[0][0]).toBe('/api/v1/admin/api-tokens/token%2F1');
      expect(fetch.mock.calls[0][1].method).toBe('PATCH');
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ disabled });
    },
  );
  it('deletes a token', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await deleteToken('token/1');
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/admin/api-tokens/token%2F1');
    expect(fetch.mock.calls[0][1].method).toBe('DELETE');
  });
  it('clears the ephemeral secret on dialog close', () => {
    const change = vi.fn();
    const secret = new TokenSecret(change);
    secret.show('api_fixture');
    expect(change).toHaveBeenLastCalledWith('api_fixture');
    secret.clear();
    expect(change).toHaveBeenLastCalledWith('');
  });
  it('clears on destroy or logout and ignores late issuance', () => {
    const change = vi.fn();
    const secret = new TokenSecret(change);
    secret.show('api_fixture');
    secret.dispose();
    secret.show('api_late');
    expect(change).toHaveBeenLastCalledWith('');
  });
});
