export type Route =
  | { kind: 'home' }
  | { kind: 'history' }
  | { kind: 'room'; alias: string }
  | { kind: 'admin' }
  | { kind: 'groupReview'; id: string; admin: boolean; roomID?: string }
  | { kind: 'notFound' };

export function parseRoute(pathname: string): Route {
  if (pathname === '/') return { kind: 'home' };
  if (pathname === '/history' || pathname === '/history/')
    return { kind: 'history' };
  if (pathname === '/admin') return { kind: 'admin' };
  const group =
    /^\/(group-review|admin\/groups)\/([0-9a-f-]{36})(?:\/review)?(?:\/rooms\/([0-9a-f-]{36}))?\/?$/.exec(
      pathname,
    );
  if (group)
    return {
      kind: 'groupReview',
      admin: group[1] === 'admin/groups',
      id: group[2],
      roomID: group[3],
    };
  const match = /^\/(?:r|room)\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\/?$/.exec(
    pathname,
  );
  return match
    ? { kind: 'room', alias: normalizeAlias(match[1]) }
    : { kind: 'notFound' };
}

export function readRoom(pathname: string): string | null {
  const route = parseRoute(pathname);
  return route.kind === 'room' ? route.alias : null;
}

export function normalizeAlias(value: string): string {
  return value.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function roomPath(value: string): string | null {
  const alias = normalizeAlias(value);
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) ? `/r/${alias}` : null;
}
