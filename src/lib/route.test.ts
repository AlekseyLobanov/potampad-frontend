import { describe, expect, it } from 'vitest';
import { normalizeAlias, parseRoute, readRoom, roomPath } from './route';

describe('room routes', () => {
  it('normalizes alias', () =>
    expect(normalizeAlias(' Blue-Hippo ')).toBe('blue-hippo'));
  it('accepts a room path', () =>
    expect(readRoom('/r/blue-hippo')).toBe('blue-hippo'));
  it('rejects invalid aliases and arbitrary paths', () => {
    expect(roomPath('https://example.test/')).toBeNull();
    expect(roomPath('bad--alias')).toBeNull();
    expect(readRoom('/api/v1/rooms')).toBeNull();
  });

  it('parses direct loads and round-trips the canonical room path', () => {
    expect(parseRoute('/')).toEqual({ kind: 'home' });
    expect(parseRoute('/history')).toEqual({ kind: 'history' });
    expect(parseRoute('/history/')).toEqual({ kind: 'history' });
    expect(parseRoute('/admin')).toEqual({ kind: 'admin' });
    expect(parseRoute('/room/Blue-Hippo')).toEqual({
      kind: 'room',
      alias: 'blue-hippo',
    });
    const path = roomPath(' Blue-Hippo ');
    expect(path).toBe('/r/blue-hippo');
    expect(parseRoute(path!)).toEqual(parseRoute('/room/Blue-Hippo'));
  });

  it.each([
    '/room/../admin',
    '/r/a%2Fb',
    '/r/a%20',
    '/r/a--b',
    '/r/K',
    '/other',
  ])('rejects %s', (path) => {
    expect(parseRoute(path)).toEqual({ kind: 'notFound' });
  });
});
