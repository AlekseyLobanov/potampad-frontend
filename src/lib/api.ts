import type { Capabilities, CreatedRoom } from './contracts';
import { roomPath } from './route';

export type { Capabilities } from './contracts';

const apiRoot = '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterMs?: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function retryAfterMs(header: string | null): number | undefined {
  const value = header?.trim();
  if (!value) return;
  if (/^\d+$/.test(value))
    return Math.min(Number(value) * 1000, Number.MAX_SAFE_INTEGER);

  // The legacy asctime HTTP-date omits the timezone, which is always GMT.
  const asctime =
    /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/.test(value);
  const gmtDate =
    /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      value,
    ) ||
    /^[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT$/.test(
      value,
    );
  if (!asctime && !gmtDate) return;
  const delay = Date.parse(asctime ? `${value} GMT` : value) - Date.now();
  if (delay >= 0) return delay;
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
    throw new ApiError(
      response.status,
      code,
      message,
      retryAfterMs(response.headers.get('Retry-After')),
      body?.error?.details,
    );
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

export async function createRoom(
  alias: string,
  displayName: string,
  signal?: AbortSignal,
  progress?: (verifying: boolean) => void,
): Promise<CreatedRoom> {
  const { proofHeaders } = await import('./protection');
  const proof = await proofHeaders('create', undefined, signal, progress);
  signal?.throwIfAborted();
  const body = jsonBody({
    alias: alias || undefined,
    display_name: displayName,
  });
  return request('/rooms', {
    method: 'POST',
    signal,
    ...body,
    headers: { ...body.headers, ...proof },
  });
}
