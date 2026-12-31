import type { CreatedRoom } from './contracts';
import { jsonBody, request } from './api';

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
