import {
  browserClientID,
  rememberDisplayName,
  savedDisplayName,
} from './browser-profile';
import { ApiError, jsonBody, request, roomEndpoint } from './api';
import type {
  Bootstrap,
  RoomProtocol,
  RoomSession,
  Session,
} from './contracts';
import { parseRoute } from './route';
import { publicBootstrap, publicSession } from './classroom';

interface FragmentPage {
  location: Pick<Location, 'pathname' | 'search' | 'hash'>;
  history: Pick<History, 'state' | 'replaceState'>;
}

export function takeReviewerFragment(
  alias: string,
  page: FragmentPage = window,
): string | undefined {
  const { location, history } = page;
  const route = parseRoute(location.pathname);
  if (route.kind !== 'room' || route.alias !== alias) return;

  const params = new URLSearchParams(location.hash.slice(1));
  const secrets = params.getAll('reviewer');
  if (!secrets.length) return;

  history.replaceState(history.state, '', location.pathname + location.search);
  return secrets.length === 1 ? secrets[0] : '';
}

/** Read a current cookie session without creating or recovering a seat. */
export async function currentRoomSession(
  alias: string,
  signal?: AbortSignal,
): Promise<Session | undefined> {
  try {
    const session = await request<Session | { status: 'closed' }>(
      `${roomEndpoint(alias)}/session`,
      { signal },
    );
    if ('status' in session)
      throw new ApiError(410, 'room_closed', 'This room has ended.');
    return publicSession(session);
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 401 &&
      error.code === 'session_required'
    )
      return;
    throw error;
  }
}

/** Called only by an explicit participant Join action. */
export async function joinRoom(
  alias: string,
  displayName: string,
  protocolVersion?: RoomProtocol,
  signal?: AbortSignal,
): Promise<Session> {
  const name = displayName.trim();
  if (!name)
    throw new ApiError(400, 'display_name_required', 'Enter a display name.');
  const result = await request<RoomSession>(`${roomEndpoint(alias)}/join`, {
    method: 'POST',
    signal,
    ...jsonBody({
      display_name: name,
      ...(protocolVersion ? { protocol_version: protocolVersion } : {}),
    }),
  });
  rememberDisplayName(result.session.display_name);
  return publicSession(result.session);
}

export async function enterRoom(
  alias: string,
  {
    secret,
    displayName,
    protocolVersion,
  }: {
    secret?: string;
    displayName?: string;
    protocolVersion?: RoomProtocol;
  } = {},
  signal?: AbortSignal,
): Promise<Session> {
  const endpoint = roomEndpoint(alias);
  const fragment = takeReviewerFragment(alias);
  const reviewer = secret ?? fragment;
  if (reviewer !== undefined) {
    const name = displayName ?? (savedDisplayName().trim() || undefined);
    const result = await request<RoomSession>(`${endpoint}/reviewer`, {
      method: 'POST',
      signal,
      ...jsonBody({
        secret: reviewer,
        display_name: name,
        ...(protocolVersion ? { protocol_version: protocolVersion } : {}),
      }),
    });
    if (name) rememberDisplayName(result.session.display_name);
    return publicSession(result.session);
  }
  const session = await currentRoomSession(alias, signal);
  if (session) return session;
  if (!displayName?.trim())
    throw new ApiError(400, 'display_name_required', 'Enter a display name.');
  return joinRoom(alias, displayName, protocolVersion, signal);
}

const positive = (value: number | undefined) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function usablePolicy(
  value: Bootstrap['settings'] | undefined,
  language: string,
  protocolVersion: RoomProtocol,
): boolean {
  if (
    !value ||
    value.settings_schema_version !== 1 ||
    value.protocol_version !== protocolVersion ||
    value.changes_format !== 'codemirror.changeset.v1' ||
    !Array.isArray(value.allowed_languages) ||
    !value.allowed_languages.includes(language)
  )
    return false;

  const { sync, limits, presence } = value;
  return [
    sync?.batch_interval_ms,
    sync?.max_batch_updates,
    sync?.max_batch_bytes,
    sync?.pending_warning_ms,
    limits?.max_document_bytes,
    limits?.max_participants,
    limits?.max_selections_per_client,
    presence?.update_interval_ms,
    presence?.heartbeat_interval_ms,
    presence?.ttl_ms,
    presence?.cursor_idle_timeout_ms,
  ].every(positive);
}

export async function bootstrap(
  alias: string,
  signal?: AbortSignal,
  protocolVersion: RoomProtocol = 2,
): Promise<Bootstrap> {
  const result = await request<Bootstrap>(`${roomEndpoint(alias)}/clients`, {
    method: 'POST',
    signal,
    ...jsonBody({
      protocol_version: protocolVersion,
      browser_client_id: browserClientID(),
    }),
  });
  const { document, room, rights, settings } = result ?? {};
  if (
    (protocolVersion === 3 && !result?.exam_state) ||
    typeof result?.client_id !== 'string' ||
    !result.client_id ||
    room?.alias !== alias ||
    (room.status !== 'open' && room.status !== 'closed') ||
    !document ||
    !Number.isSafeInteger(result.initial_revision) ||
    result.initial_revision < 0 ||
    !Number.isSafeInteger(result.initial_event_seq) ||
    result.initial_event_seq < 0 ||
    document.revision !== result.initial_revision ||
    document.event_seq !== result.initial_event_seq ||
    typeof document.text !== 'string' ||
    typeof document.language !== 'string' ||
    typeof rights?.can_edit !== 'boolean' ||
    typeof rights.can_review !== 'boolean' ||
    typeof rights.can_close !== 'boolean' ||
    typeof rights.can_issue_reviewer_link !== 'boolean' ||
    !usablePolicy(settings, document.language, protocolVersion)
  ) {
    throw new ApiError(0, 'invalid_bootstrap', 'Room policy is unavailable.');
  }
  return publicBootstrap(result);
}
