import { describe, expect, it } from 'vitest';
import { normalizeAlias, readRoom, roomPath } from './route';

describe('room routes', () => {
  it('normalizes alias', () => expect(normalizeAlias(' Blue-Hippo ')).toBe('blue-hippo'));
  it('accepts a room path', () => expect(readRoom('/r/blue-hippo')).toBe('blue-hippo'));
  it('rejects invalid aliases and arbitrary paths', () => {
    expect(roomPath('https://example.test/')).toBeNull();
    expect(roomPath('bad--alias')).toBeNull();
    expect(readRoom('/api/v1/rooms')).toBeNull();
  });
});
