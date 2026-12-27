import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function fixture(profile = 'python-ml') {
  vi.resetModules();
  const { assets } = await import('./assets');
  const manifest = JSON.parse(
    await readFile(`public/runtime/${profile}.json`, 'utf8'),
  );
  const requests: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => {
    requests.push(String(path));
    if (path === `/runtime/manifests/${manifest.digest}.json`)
      return Response.json(manifest);
    if (path === '/runtime/manifest.json')
      return Response.json({ profiles: { 'python-base': 'python-base.json' } });
    return new Response(await readFile('public' + path));
  });
  return {
    assets,
    manifest,
    requests,
    key: {
      language: 'python' as const,
      digest: manifest.digest,
      generation: 1,
    },
  };
}
it('loads the exact ML digest and all five approved wheels without the mutable index', async () => {
  const f = await fixture();
  const buffers = await f.assets(
    f.key,
    new AbortController().signal,
    () => undefined,
  );
  expect(buffers).toHaveLength(11);
  expect(buffers.packages?.map((p) => p.name).sort()).toEqual([
    'joblib',
    'numpy',
    'scikit-learn',
    'scipy',
    'threadpoolctl',
  ]);
  expect(f.requests[0]).toBe(`/runtime/manifests/${f.manifest.digest}.json`);
  expect(f.requests).not.toContain('/runtime/manifest.json');
});
it('warm fresh workers receive copies without any second public GET', async () => {
  const f = await fixture('python-numpy');
  const first = await f.assets(
    f.key,
    new AbortController().signal,
    () => undefined,
  );
  const count = f.requests.length;
  new Uint8Array(first[0]).fill(0);
  const next = await f.assets(
    f.key,
    new AbortController().signal,
    () => undefined,
  );
  expect(
    createHash('sha256').update(new Uint8Array(next[0])).digest('hex'),
  ).toBe(f.manifest.assets.worker.sha256);
  expect(f.requests).toHaveLength(count);
});
it('rejects unknown wheel composition even when the manifest digest is internally consistent', async () => {
  const f = await fixture();
  f.manifest.packages[0].name = 'unknown';
  const { digest: _, ...body } = f.manifest;
  f.manifest.digest = createHash('sha256')
    .update(JSON.stringify(body))
    .digest('hex');
  f.key.digest = f.manifest.digest;
  await expect(
    f.assets(f.key, new AbortController().signal, () => undefined),
  ).rejects.toThrow('Invalid runtime manifest');
  expect(f.requests).toHaveLength(1);
});
it('rejects corrupt approved wheel bytes before returning any Worker payload', async () => {
  const f = await fixture('python-numpy');
  vi.mocked(fetch).mockImplementation(async (path) => {
    if (path === `/runtime/manifests/${f.manifest.digest}.json`)
      return Response.json(f.manifest);
    if (String(path).endsWith('.whl')) return new Response(new Uint8Array([0]));
    return new Response(await readFile('public' + path));
  });
  await expect(
    f.assets(f.key, new AbortController().signal, () => undefined),
  ).rejects.toThrow('Runtime digest mismatch');
});
it('checks same-size corruption using the HTTP SHA-256 fallback', async () => {
  vi.stubGlobal('crypto', {});
  const f = await fixture('python-numpy');
  const signal = new AbortController().signal;
  const read = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (path) => {
    const response = await read(path);
    if (String(path).endsWith('.whl')) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      bytes[0] ^= 1;
      return new Response(bytes);
    }
    return response;
  });
  await expect(f.assets(f.key, signal, () => undefined)).rejects.toThrow(
    'Runtime digest mismatch',
  );
});
it('unknown digest HTTP 404 fails without index substitution or retry', async () => {
  vi.resetModules();
  const { assets } = await import('./assets');
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('', { status: 404 }));
  await expect(
    assets(
      { language: 'python', digest: 'f'.repeat(64), generation: 1 },
      new AbortController().signal,
      () => undefined,
    ),
  ).rejects.toHaveProperty('status', 404);
  expect(fetcher).toHaveBeenCalledOnce();
});
