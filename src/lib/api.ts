// Only capabilities is implemented. Do not invent a local fallback room policy.
export type Capabilities = {
  stage: 'scaffold';
  protocol_version: number;
  room_operations_available: boolean;
  alias: { allow_custom: boolean; wordlist_id: string; word_count: number; min_length: number; max_length: number };
  languages: string[];
};

export async function getCapabilities(): Promise<Capabilities> {
  const response = await fetch('/api/v1/capabilities', { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error(`Capabilities unavailable (${response.status})`);
  return response.json() as Promise<Capabilities>;
}

export async function createRoom(alias: string): Promise<void> {
  const response = await fetch('/api/v1/rooms', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(alias ? { alias } : {}),
  });
  if (!response.ok) throw new Error(`Room creation unavailable (${response.status})`);
  // The actual create/join response contract and session handling are M1 work.
  throw new Error('Room creation is not wired in this scaffold');
}
