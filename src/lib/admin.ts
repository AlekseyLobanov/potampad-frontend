import { jsonBody, request } from './api';
import type { CreatedRoom, RoomSession } from './contracts';

export interface RoomSummary {
  id: string;
  alias: string;
  status: 'open' | 'closed';
  created_at: string;
  last_activity_at: string;
  revision: number;
  online?: number;
  duration_ms?: number;
}

export interface RoomPage {
  rooms: RoomSummary[];
  next_cursor: string | null;
}
export type RoomSortField = 'alias' | 'created_at' | 'last_activity_at';
export interface RoomSort {
  field: RoomSortField;
  direction: 'asc' | 'desc';
}

export type SettingValue = boolean | number | string | string[];
export type Overrides = Record<string, SettingValue | null>;
export type BaseSource = 'default' | 'environment' | 'toml';

export interface Settings {
  active_version?: number;
  activation_pending?: boolean;
  proof_of_work_unavailable?: string;
  version: number;
  values: Record<string, SettingValue>;
  sources: Record<string, BaseSource | 'admin'>;
  base_values: Record<string, SettingValue>;
  base_sources: Record<string, BaseSource>;
}

export interface AdminSession {
  expires_at: string;
}

const admin = '/admin';

export async function login(
  token: string,
  signal?: AbortSignal,
): Promise<void> {
  await request<AdminSession>(`${admin}/session`, {
    method: 'POST',
    signal,
    ...jsonBody({ token }),
  });
}

export function adminSession(signal?: AbortSignal): Promise<AdminSession> {
  return request(`${admin}/session`, { signal });
}

export function logout(signal?: AbortSignal): Promise<void> {
  return request(`${admin}/session`, { method: 'DELETE', signal });
}

export function getSettings(signal?: AbortSignal): Promise<Settings> {
  return request(`${admin}/settings`, { signal });
}

export function patchSettings(
  expectedVersion: number,
  overrides: Overrides,
  signal?: AbortSignal,
): Promise<Settings> {
  return request(`${admin}/settings`, {
    method: 'PATCH',
    signal,
    ...jsonBody({ expected_version: expectedVersion, overrides }),
  });
}

export function listRooms(
  alias: string,
  cursor?: string,
  signal?: AbortSignal,
  sort?: RoomSort,
): Promise<RoomPage> {
  const query = new URLSearchParams();
  if (alias) query.set('alias', alias);
  if (cursor) query.set('cursor', cursor);
  if (sort) {
    query.set('sort', sort.field);
    query.set('order', sort.direction);
  }
  return request(`${admin}/rooms?${query}`, { signal });
}

export function createAdminRoom(
  alias: string,
  displayName: string,
  signal?: AbortSignal,
): Promise<CreatedRoom> {
  return request(`${admin}/rooms`, {
    method: 'POST',
    signal,
    ...jsonBody({ alias: alias || undefined, display_name: displayName }),
  });
}

export function reviewRoom(
  id: string,
  signal?: AbortSignal,
): Promise<RoomSession> {
  return request(`${admin}/rooms/${encodeURIComponent(id)}/review`, {
    method: 'POST',
    signal,
  });
}

export function deleteRoom(id: string, signal?: AbortSignal): Promise<void> {
  return request(`${admin}/rooms/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}

export class AdminRoomList {
  private readonly removed = new Set<string>();
  private page: RoomPage = { rooms: [], next_cursor: null };
  private query?: string;
  private sort?: RoomSort;
  private refresh?: AbortController;
  private readonly lifetime = new AbortController();

  constructor(
    private readonly fetchPage: typeof listRooms,
    private readonly removeID: typeof deleteRoom,
    private readonly change: (page: RoomPage) => void,
  ) {}

  async load(alias: string, more = false, sort?: RoomSort): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    if (
      more &&
      (alias !== this.query ||
        sort?.field !== this.sort?.field ||
        sort?.direction !== this.sort?.direction ||
        !this.page.next_cursor)
    )
      return;
    this.refresh?.abort();
    const refresh = new AbortController();
    this.refresh = refresh;
    try {
      const page = await this.fetchPage(
        alias,
        more ? (this.page.next_cursor ?? undefined) : undefined,
        refresh.signal,
        sort,
      );
      if (refresh.signal.aborted) return;
      const rooms = more ? [...this.page.rooms, ...page.rooms] : page.rooms;
      const visible = new Map(
        rooms
          .filter(({ id }) => !this.removed.has(id))
          .map((room) => [room.id, room]),
      );
      this.page = { ...page, rooms: [...visible.values()] };
      this.query = alias;
      this.sort = sort;
      this.change(this.page);
    } catch (error) {
      if (!refresh.signal.aborted) throw error;
    }
  }

  async remove(id: string): Promise<void> {
    if (this.lifetime.signal.aborted || this.removed.has(id)) return;
    await this.removeID(id, this.lifetime.signal);
    if (this.lifetime.signal.aborted) return;
    this.removed.add(id);
    this.page = {
      ...this.page,
      rooms: this.page.rooms.filter((room) => room.id !== id),
    };
    this.change(this.page);
  }

  dispose(): void {
    this.refresh?.abort();
    this.lifetime.abort();
  }
}

export interface ApiToken {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  disabled_at: string | null;
}

export interface IssuedToken extends ApiToken {
  secret: string;
}
export interface TokenPage {
  items: ApiToken[];
  next_cursor: string | null;
}

function tokenMetadata(token: ApiToken): ApiToken {
  const { id, label, created_at, last_used_at, expires_at, disabled_at } =
    token;
  return { id, label, created_at, last_used_at, expires_at, disabled_at };
}

export async function listTokens(
  cursor?: string,
  signal?: AbortSignal,
): Promise<TokenPage> {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : '';
  const page = await request<TokenPage>(`${admin}/api-tokens${query}`, {
    signal,
  });
  return {
    items: page.items.map(tokenMetadata),
    next_cursor: page.next_cursor,
  };
}

export function createToken(
  label: string,
  expiresAt: string | null,
  signal?: AbortSignal,
): Promise<IssuedToken> {
  return request(`${admin}/api-tokens`, {
    method: 'POST',
    signal,
    ...jsonBody({ label, expires_at: expiresAt }),
  });
}

export function setTokenDisabled(
  id: string,
  disabled: boolean,
  signal?: AbortSignal,
): Promise<{ id: string; disabled: boolean }> {
  return request(`${admin}/api-tokens/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    signal,
    ...jsonBody({ disabled }),
  });
}

export function deleteToken(id: string, signal?: AbortSignal): Promise<void> {
  return request(`${admin}/api-tokens/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}

/** Owns only the ephemeral dialog value; disposal rejects late issuance. */
export class TokenSecret {
  private disposed = false;
  constructor(private readonly change: (secret: string) => void) {}
  show(secret: string): void {
    if (!this.disposed) this.change(secret);
  }
  clear(): void {
    this.change('');
  }
  dispose(): void {
    this.disposed = true;
    this.clear();
  }
}
