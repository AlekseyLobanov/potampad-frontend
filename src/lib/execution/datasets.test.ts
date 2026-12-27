import { afterEach, expect, it, vi } from 'vitest';
import { DatasetCache } from './datasets';
const bytes = new TextEncoder().encode('original').buffer;
const sha256 =
  '0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5';
const info = { name: 'train.csv', size_bytes: 8, sha256, version: 'v1' };
const signal = () => new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());
function fixture(items = [info], content = bytes) {
  const source = {
    files: vi.fn(async () => ({ items })),
    file: vi.fn(async () => new Response(content.slice(0))),
  };
  return { source, cache: new DatasetCache(source) };
}
it('preserves dataset hashing and rejects same-size tampering on HTTP', async () => {
  vi.stubGlobal('crypto', {});
  const { cache } = fixture();
  expect(await cache.load(signal())).toMatchObject([
    { name: info.name, sha256 },
  ]);
  const invalid = fixture([info], new TextEncoder().encode('tampered').buffer);
  await expect(invalid.cache.load(signal())).rejects.toThrow(
    'Dataset preparation is unavailable.',
  );
});
it('mount-clean: fetches only after admission and retains originals across Worker mutation', async () => {
  const { cache, source } = fixture();
  expect(source.files).not.toHaveBeenCalled();
  expect(source.file).not.toHaveBeenCalled();
  const first = await cache.load(signal());
  new Uint8Array(first[0].bytes).fill(0);
  expect(new TextDecoder().decode((await cache.load(signal()))[0].bytes)).toBe(
    'original',
  );
  expect(source.file).toHaveBeenCalledOnce();
});
it('mount-clean: rejects incorrect raw digest', async () => {
  await expect(
    fixture([info], new TextEncoder().encode('modified').buffer).cache.load(
      signal(),
    ),
  ).rejects.toThrow();
});
it('mount-clean: rejects incorrect raw size', async () => {
  await expect(
    fixture([{ ...info, size_bytes: 7 }]).cache.load(signal()),
  ).rejects.toThrow();
});
it.each(['../train.csv', '/train.csv', 'x/y', '%252e.csv', 'a\\b', '..'])(
  'mount-clean: rejects unsafe name %s before GET',
  async (name) => {
    const { cache, source } = fixture([{ ...info, name }]);
    await expect(cache.load(signal())).rejects.toThrow();
    expect(source.file).not.toHaveBeenCalled();
  },
);
it('private clear refetches original data in the new authorization context', async () => {
  const { cache, source } = fixture();
  await cache.load(signal());
  cache.clear();
  await cache.load(signal());
  expect(source.file).toHaveBeenCalledTimes(2);
});
it('aborted stale context cannot repopulate private originals', async () => {
  const { cache, source } = fixture();
  let done!: (value: Response) => void;
  source.file.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const abort = new AbortController();
  const loading = cache.load(abort.signal);
  await vi.waitFor(() => expect(source.file).toHaveBeenCalledOnce());
  abort.abort();
  cache.clear();
  done(new Response(bytes));
  await expect(loading).rejects.toThrow();
  await cache.load(signal());
  expect(source.file).toHaveBeenCalledTimes(2);
});
it('changed version fetches a newly authorized original', async () => {
  const { cache, source } = fixture();
  await cache.load(signal());
  source.files.mockResolvedValue({ items: [{ ...info, version: 'v2' }] });
  await cache.load(signal());
  expect(source.file).toHaveBeenCalledTimes(2);
});
it.each(
  [
    [{ ...info, sha256: 'not-a-digest' }],
    [{ ...info, size_bytes: -1 }],
    [{ ...info, size_bytes: 50 * 1024 * 1024 + 1 }],
    [{ ...info, version: '' }],
    [info, { ...info, name: 'TRAIN.csv' }],
    Array.from({ length: 33 }, (_, i) => ({ ...info, name: `file${i}` })),
    Array.from({ length: 3 }, (_, i) => ({
      ...info,
      name: `file${i}`,
      size_bytes: 50 * 1024 * 1024,
    })),
  ].map((items) => ({ items })),
)(
  'rejects invalid bounded metadata before any body GET %#',
  async ({ items }) => {
    const { cache, source } = fixture(items);
    await expect(cache.load(signal())).rejects.toThrow();
    expect(source.file).not.toHaveBeenCalled();
  },
);
it('rechecks effective metadata each Run and purges removed originals before later reattachment', async () => {
  const { cache, source } = fixture();
  await cache.load(signal());
  source.files.mockResolvedValueOnce({ items: [] });
  expect(await cache.load(signal())).toEqual([]);
  await cache.load(signal());
  expect(source.files).toHaveBeenCalledTimes(3);
  expect(source.file).toHaveBeenCalledTimes(2);
});
it('metadata/body replacement race fails closed and explicit retry fetches again', async () => {
  const { cache, source } = fixture();
  source.file.mockResolvedValueOnce(new Response('replaced'));
  await expect(cache.load(signal())).rejects.toThrow();
  expect(new TextDecoder().decode((await cache.load(signal()))[0].bytes)).toBe(
    'original',
  );
  expect(source.file).toHaveBeenCalledTimes(2);
});
