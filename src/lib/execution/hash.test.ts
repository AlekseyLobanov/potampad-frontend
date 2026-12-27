import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { httpStreamingSHA256, sha256 } from './hash';

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])(
  'matches SHA-256 with native Web Crypto available: %s',
  async (native) => {
    if (!native)
      vi.stubGlobal('crypto', {
        getRandomValues: crypto.getRandomValues.bind(crypto),
      });
    const inputs = [
      new ArrayBuffer(0),
      new TextEncoder().encode('abc').buffer,
      new Uint8Array(1024 * 1024).map((_, i) => i % 251).buffer,
    ];
    const digests = await Promise.all(inputs.map(sha256));
    expect(digests).toEqual(
      inputs.map((data) =>
        createHash('sha256').update(new Uint8Array(data)).digest('hex'),
      ),
    );
  },
);

it('hashes ordered HTTP chunks and leaves native streaming disabled', async () => {
  expect(await httpStreamingSHA256()).toBeUndefined();
  vi.stubGlobal('crypto', {});
  const chunks = [
    new Uint8Array([0, 1, 2]),
    new Uint8Array(0),
    new Uint8Array([3, 4, 5]),
  ];
  const hasher = await httpStreamingSHA256();
  expect(hasher).toBeDefined();
  for (const chunk of chunks) hasher!.update(chunk);
  expect(hasher!.digest()).toBe(
    createHash('sha256')
      .update(new Uint8Array([0, 1, 2, 3, 4, 5]))
      .digest('hex'),
  );
});
