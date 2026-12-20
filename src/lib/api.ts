import type { Capabilities, CreatedRoom } from './contracts';
import { roomPath } from './route';

export type { Capabilities } from './contracts';

const apiRoot = '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\') ||
    path.includes('#')
  ) {
    throw new TypeError('Expected a relative API path');
  }
  const url = new URL(`${apiRoot}${path}`, location.origin);
  if (!url.pathname.startsWith(`${apiRoot}/`))
    throw new TypeError('API path escapes its base');

  const headers = new Headers(init?.headers);
  const method = init?.method?.toUpperCase() ?? 'GET';
  const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (mutation) headers.set('X-PotamPad-CSRF', '1');

  const response = await fetch(url.pathname + url.search, {
    ...init,
    headers,
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    // The page's no-referrer policy can serialize Origin as null on writes.
    referrerPolicy: mutation ? 'strict-origin' : init?.referrerPolicy,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    const code =
      typeof body?.error?.code === 'string'
        ? body.error.code
        : 'request_failed';
    const message =
      typeof body?.error?.message === 'string'
        ? body.error.message
        : `Request failed (${response.status})`;
    throw new ApiError(response.status, code, message);
  }
  return response.status === 204
    ? (undefined as T)
    : (response.json() as Promise<T>);
}

export function getCapabilities(signal?: AbortSignal): Promise<Capabilities> {
  return request('/capabilities', { signal });
}

export function roomEndpoint(alias: string): string {
  const path = roomPath(alias);
  if (!path) throw new TypeError('Invalid room alias');
  return `/rooms/${path.slice(3)}`;
}

export function jsonBody(body: unknown): Pick<RequestInit, 'headers' | 'body'> {
  return {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export function createRoom(
  alias: string,
  displayName: string,
  signal?: AbortSignal,
): Promise<CreatedRoom> {
  return request('/rooms', {
    method: 'POST',
    signal,
    ...jsonBody({ alias: alias || undefined, display_name: displayName }),
  });
}
