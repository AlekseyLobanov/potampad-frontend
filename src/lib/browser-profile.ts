const nameKey = 'potampad.last-display-name';
const idKey = 'potampad.browser-client-id';
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
let temporaryID: string | undefined;

export function randomBrowserUUID(): string {
  const crypto = globalThis.crypto;
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

function newBrowserID(): string | undefined {
  return globalThis.crypto ? randomBrowserUUID() : undefined;
}

export function browserClientID(): string | undefined {
  try {
    const saved = localStorage.getItem(idKey);
    if (saved && idPattern.test(saved)) return saved;
    const id = temporaryID ?? newBrowserID();
    if (id) {
      temporaryID = id;
      localStorage.setItem(idKey, id);
      temporaryID = undefined;
    }
    return id;
  } catch {
    return (temporaryID ??= newBrowserID());
  }
}

export function savedDisplayName(): string {
  try {
    return localStorage.getItem(nameKey) ?? '';
  } catch {
    return '';
  }
}

export function rememberDisplayName(name: string): void {
  if (!name) return;
  try {
    localStorage.setItem(nameKey, name);
  } catch {
    // The current room still uses the name accepted by the server.
  }
}
