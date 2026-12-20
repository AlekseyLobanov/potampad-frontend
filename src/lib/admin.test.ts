import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdminRoomList,
  deleteRoom,
  login,
  logout,
  patchSettings,
  type RoomPage,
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
});
