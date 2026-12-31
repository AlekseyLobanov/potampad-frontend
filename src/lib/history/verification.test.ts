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
  it('rejects altered names, formatting and signatures under a known key', async () => {
    for (const changed of [
      signed.replace('Maya', 'Miya'),
      signed.replace('😀', '😃'),
      signed.replace('"name"', ' "name"'),
      signed.replace(value, value.replace(/^./, 'A')),
      signed + '\n',
    ])
      expect((await check(changed)).status).toBe('invalid');
    expect(
      (await check(signed.replace(kid, 'unknown'), { unknown: keys[kid] }))
        .status,
    ).toBe('invalid');
  });
  it('distinguishes a well-formed signature from an unknown installation key', async () => {
    const result = await check(signed, {});
    expect(result).toMatchObject({
      status: 'unknown-key',
      algorithm: 'Ed25519 over SHA-256',
      digest:
        'fc40e5e8bd7d716efb23e3450c3083c1814e3f265c715b264c972698a4462fe5',
    });
    expect(result.reason).toMatch(/authenticity cannot be confirmed/i);
    expect(result.reason).not.toMatch(/differs|changed|tampered/i);
  });
  it('supports key rotation and independent installation keys', async () => {
    const pair = (await crypto.subtle.generateKey('Ed25519', true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const publicKey = new Uint8Array(
      await crypto.subtle.exportKey('raw', pair.publicKey),
    );
    const hex = (bytes: ArrayBuffer) =>
      Array.from(new Uint8Array(bytes), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
    const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    const nextKid = hex(await crypto.subtle.digest('SHA-256', publicKey));
    const body = '{"format":"potampad-history","format_version":2}';
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`potampad-history/v1/${nextKid}\n${body}`),
    );
    const signature = base64(
      new Uint8Array(
        await crypto.subtle.sign('Ed25519', pair.privateKey, digest),
      ),
    );
    const next = `${body.slice(0, -1)},"signature":{"alg":"Ed25519-SHA256","kid":"${nextKid}","value":"${signature}"}}\n`;
    const nextKeys = { [nextKid]: base64(publicKey) };
    expect((await check(next, keys)).status).toBe('unknown-key');
    expect((await check(signed, nextKeys)).status).toBe('unknown-key');
    expect((await check(next, { ...keys, ...nextKeys })).status).toBe(
      'verified',
    );
    expect((await check(signed, { ...keys, ...nextKeys })).status).toBe(
      'verified',
    );
    expect((await check(next, { [nextKid]: keys[kid] })).status).toBe(
      'invalid',
    );
  });
  it('rejects malformed or unsupported signatures even when the key is unknown', async () => {
    const malformedBase64 = `${value.slice(0, -3)}h==`;
    const v2 = signed.replace('"format":', '"format_version":2,"format":');
    for (const raw of [
      signed.replace(value, malformedBase64),
      signed.replace('Ed25519-SHA256', 'Ed25519'),
      signed.replace('"signature":{', '"signature":null,"other":{'),
      v2.trimEnd(),
      v2.replace(kid, 'unknown'),
    ]) {
      expect((await check(raw, {})).status).toBe('invalid');
      expect((await check(raw, keys)).status).toBe('invalid');
    }
  });
  it('distinguishes removing the signature and unavailable secure context', async () => {
    expect((await check('{"format":"potampad-history"}')).status).toBe(
      'unsigned',
    );
    vi.stubGlobal('isSecureContext', false);
    expect((await check(signed)).status).toBe('unavailable');
    expect((await check('{}')).status).toBe('unavailable');
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('crypto', undefined);
    expect((await check(signed)).status).toBe('unavailable');
    vi.stubGlobal('crypto', {
      subtle: {
        importKey: vi
          .fn()
          .mockRejectedValue(
            new DOMException('Unsupported', 'NotSupportedError'),
          ),
      },
    });
    expect((await check(signed, {})).status).toBe('unavailable');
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
