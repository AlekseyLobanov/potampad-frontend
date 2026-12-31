import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseUniqueJSON, verifyHistory } from './verification';

// Generated independently by the Go profile test from a fixed test-only seed.
const kid = '56475aa75463474c0285df5dbf2bcab73da651358839e9b77481b2eab107708c';
const keys: Record<string, string> = {
  [kid]: 'A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=',
};
const value =
  'gyMS8xsCs7clkbO/e5izSyWsw2xD3w3aBikIPZCPviH5yI/4XE+qfE3ecjobUQ1npWJwCMvth1V7NCzMgzSdAg==';
const signed = `{"format":"potampad-history","name":"Maya 😀","signature":{"alg":"Ed25519-SHA256","kid":"${kid}","value":"${value}"}}\n`;
const check = (raw: string, trusted = keys) =>
  verifyHistory(raw, parseUniqueJSON(raw) as Record<string, unknown>, trusted);

beforeEach(() => vi.stubGlobal('isSecureContext', true));
afterEach(() => vi.unstubAllGlobals());
describe('history signature profile', () => {
  it('verifies the independent Go vector including UTF-8 bytes', async () => {
    expect(await check(signed)).toMatchObject({
      status: 'verified',
      digest:
        'fc40e5e8bd7d716efb23e3450c3083c1814e3f265c715b264c972698a4462fe5',
    });
  });
  it('rejects altered names, formatting, key IDs and foreign keys', async () => {
    for (const changed of [
      signed.replace('Maya', 'Miya'),
      signed.replace('😀', '😃'),
      signed.replace('"name"', ' "name"'),
      signed.replace(kid, 'unknown'),
      signed.replace(value, value.replace(/^./, 'A')),
      signed + '\n',
    ])
      expect((await check(changed)).status).toBe('invalid');
    expect((await check(signed, {})).status).toBe('invalid');
  });
  it('distinguishes removing the signature and unavailable secure context', async () => {
    expect((await check('{"format":"potampad-history"}')).status).toBe(
      'unsigned',
    );
    vi.stubGlobal('isSecureContext', false);
    expect((await check(signed)).status).toBe('unavailable');
    expect((await check('{}')).status).toBe('unavailable');
  });
  it('rejects duplicate keys at any level and invalid Unicode', () => {
    for (const raw of [
      '{"x":1,"x":2}',
      '{"x":{"y":1,"\\u0079":2}}',
      '{"x":[{"y":1,"y":2}]}',
      '{"x":"\\ud800"}',
    ])
      expect(() => parseUniqueJSON(raw)).toThrow();
    expect(parseUniqueJSON('{"x":[{"y":1},{"y":2}],"z":"😀"}')).toEqual({
      x: [{ y: 1 }, { y: 2 }],
      z: '😀',
    });
  });
});
