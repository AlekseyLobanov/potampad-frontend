export function readRoom(pathname: string): string | null {
  const match = /^\/r\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/.exec(pathname);
  return match?.[1] ?? null;
}

export function normalizeAlias(value: string): string {
  return value.trim().toLowerCase();
}

export function roomPath(value: string): string | null {
  const alias = normalizeAlias(value);
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) ? `/r/${alias}` : null;
}
