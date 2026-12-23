import { describe, expect, it, vi } from 'vitest';
import { captureOutput } from './output';
import { RuntimePool } from './runtime';
import type { PreparedRun } from './sandbox';

describe('runtime output', () => {
  it('keeps a UTF-8 prefix across both streams at the configured byte boundary', () => {
    const output = captureOutput(65536);
    expect(output.write('stdout', 'x'.repeat(65535))).toBe(true);
    expect(output.write('stderr', 'яz')).toBe(false);
    expect(output.text.stdout).toHaveLength(65535);
    expect(output.text.stderr).toBe('');
  });

  it('allows exactly the byte limit', () => {
    const output = captureOutput(3);
    expect(output.write('stdout', 'x')).toBe(true);
    expect(output.write('stderr', 'я')).toBe(true);
    expect(output.write('stdout', 'y')).toBe(false);
    expect(output.text).toEqual({ stdout: 'x', stderr: 'я' });
  });
});

describe('prepared runtimes', () => {
  const worker = (): PreparedRun => ({
    execute: vi.fn(),
    dispose: vi.fn(),
    mount: vi.fn(),
  });

  it('prepares lazily and consumes a clean runtime once', async () => {
    const first = worker();
    const second = worker();
    const loader = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const pool = new RuntimePool(loader);
    expect(loader).not.toHaveBeenCalled();
    const signal = new AbortController().signal;
    expect(await pool.takePrepared('python', signal, 60000)).toBe(first);
    pool.warm('python', 60000);
    expect(await pool.takePrepared('python', signal, 60000)).toBe(second);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('disposes even if cancelled preparation later resolves', async () => {
    const late = worker();
    let accept: (run: PreparedRun) => void = () => undefined;
    const pool = new RuntimePool(
      () =>
        new Promise((resolve) => {
          accept = resolve;
        }),
    );
    const caller = new AbortController();
    const result = pool.takePrepared('go', caller.signal, 60000);
    caller.abort();
    await expect(result).rejects.toHaveProperty('name', 'AbortError');
    accept(late);
    await Promise.resolve();
    expect(late.dispose).toHaveBeenCalledOnce();
  });

  it('times out a load that never resolves', async () => {
    vi.useFakeTimers();
    try {
      const pool = new RuntimePool(() => new Promise(() => undefined));
      const result = pool.takePrepared(
        'go',
        new AbortController().signal,
        60000,
      );
      const rejected = expect(result).rejects.toHaveProperty(
        'name',
        'TimeoutError',
      );
      await vi.advanceTimersByTimeAsync(60000);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('shared preparation', () => {
  const key = { language: 'python' as const, digest: 'base-v1', generation: 1 };
  const policy = {
    preload_mode: 'parallel' as const,
    preload_timeout_ms: 10000,
    preload_retries: 2,
  };
  const run = (): PreparedRun => ({
    execute: vi.fn(),
    dispose: vi.fn(),
    mount: vi.fn(),
  });
  it('single-flight: two warm calls and takePrepared share one load', async () => {
    const prepared = run();
    const loader = vi.fn(async () => prepared);
    const pool = new RuntimePool(loader);
    pool.warm(key, policy, () => undefined);
    pool.warm({ ...key }, policy, () => undefined);
    expect(
      await pool.takePrepared({ ...key }, new AbortController().signal, policy),
    ).toBe(prepared);
    expect(loader).toHaveBeenCalledOnce();
  });
  it('retries two 503 failures after exactly one and three seconds', async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const prepared = run();
      const pool = new RuntimePool(async () => {
        if (++attempts < 3)
          throw Object.assign(new Error('Unavailable'), { status: 503 });
        return prepared;
      });
      const result = pool.takePrepared(
        key,
        new AbortController().signal,
        policy,
      );
      await vi.advanceTimersByTimeAsync(999);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(2);
      await vi.advanceTimersByTimeAsync(2999);
      expect(attempts).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toBe(prepared);
      expect(attempts).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    Object.assign(new Error('Forbidden'), { status: 403 }),
    new Error('Runtime digest mismatch'),
    new DOMException('Aborted', 'AbortError'),
  ])('does not retry permanent failures: %s', async (error) => {
    const loader = vi.fn(async () => {
      throw error;
    });
    const pool = new RuntimePool(loader);
    await expect(
      pool.takePrepared(key, new AbortController().signal, policy),
    ).rejects.toBe(error);
    expect(loader).toHaveBeenCalledOnce();
  });
  it('bounds retries by the shared timeout budget', async () => {
    vi.useFakeTimers();
    try {
      const loader = vi.fn(async () => {
        throw new TypeError('Network failure');
      });
      const pool = new RuntimePool(loader);
      const result = pool.takePrepared(key, new AbortController().signal, {
        ...policy,
        preload_timeout_ms: 1500,
      });
      const rejection = expect(result).rejects.toHaveProperty(
        'name',
        'TimeoutError',
      );
      await vi.advanceTimersByTimeAsync(1500);
      await rejection;
      expect(loader).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    { digest: 'base-v2' },
    { generation: 2 },
    { language: 'go' as const },
  ])('disposes the old runtime when identity changes: %j', async (change) => {
    const previous = run();
    const pool = new RuntimePool(async () => previous);
    pool.warm(key, policy, () => undefined);
    await Promise.resolve();
    pool.warm({ ...key, ...change }, policy, () => undefined);
    expect(previous.dispose).toHaveBeenCalledOnce();
    pool.dispose();
  });
});

describe('public runtime assets', () => {
  it('rejects corrupt bytes before transferring them and reports summed streamed progress', async () => {
    const { assets } = await import('./assets');
    const { readFile } = await import('node:fs/promises');
    const manifest = JSON.parse(
      await readFile('public/runtime/python-base.json', 'utf8'),
    );
    const index = JSON.parse(
      await readFile('public/runtime/manifest.json', 'utf8'),
    );
    const progress: unknown[] = [];
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) => {
        if (url === '/runtime/manifest.json') return Response.json(index);
        if (url === `/runtime/manifests/${manifest.digest}.json`)
          return Response.json(manifest);
        return new Response(new Uint8Array([0]));
      });
    try {
      await expect(
        assets(
          { language: 'python', digest: manifest.digest, generation: 1 },
          new AbortController().signal,
          (value) => progress.push(value),
        ),
      ).rejects.toThrow('Runtime digest mismatch');
      expect(progress).toContainEqual(
        expect.objectContaining({
          phase: 'downloading',
          received: 1,
        }),
      );
    } finally {
      fetcher.mockRestore();
    }
  });
  it('rejects an unavailable profile digest before fetching runtime buffers', async () => {
    const { assets } = await import('./assets');
    const { readFile } = await import('node:fs/promises');
    const index = JSON.parse(
      await readFile('public/runtime/manifest.json', 'utf8'),
    );
    const manifest = JSON.parse(
      await readFile('public/runtime/python-base.json', 'utf8'),
    );
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) =>
        Response.json(url === '/runtime/manifest.json' ? index : manifest),
      );
    try {
      await expect(
        assets(
          { language: 'python', digest: '0'.repeat(64), generation: 1 },
          new AbortController().signal,
          () => undefined,
        ),
      ).rejects.toThrow('Runtime digest mismatch');
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      fetcher.mockRestore();
    }
  });
});

describe('preparation cancellation and policy', () => {
  const key = { language: 'python' as const, digest: 'base-v1', generation: 1 };
  const policy = {
    preload_mode: 'parallel' as const,
    preload_timeout_ms: 10000,
    preload_retries: 5,
  };
  it('caps automatic retries at two even when policy permits five', async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const failure = new TypeError('Network failure');
      const pool = new RuntimePool(async () => {
        attempts++;
        throw failure;
      });
      const result = pool.takePrepared(
        key,
        new AbortController().signal,
        policy,
      );
      const rejection = expect(result).rejects.toBe(failure);
      await vi.advanceTimersByTimeAsync(10000);
      await rejection;
      expect(attempts).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not retry lazy preparation', async () => {
    let attempts = 0;
    const pool = new RuntimePool(async () => {
      attempts++;
      throw new TypeError('Offline');
    });
    await expect(
      pool.takePrepared(key, new AbortController().signal, {
        ...policy,
        preload_mode: 'lazy',
      }),
    ).rejects.toThrow('Offline');
    expect(attempts).toBe(1);
  });
  it('aborts during retry backoff without another network attempt', async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const pool = new RuntimePool(async () => {
        attempts++;
        throw new TypeError('Offline');
      });
      const caller = new AbortController();
      const result = pool.takePrepared(key, caller.signal, policy);
      const rejection = expect(result).rejects.toHaveProperty(
        'name',
        'AbortError',
      );
      await vi.advanceTimersByTimeAsync(500);
      caller.abort();
      await rejection;
      await vi.advanceTimersByTimeAsync(10000);
      expect(attempts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not hand out a runtime invalidated just before consumption', async () => {
    const previous = { execute: vi.fn(), dispose: vi.fn(), mount: vi.fn() };
    const pool = new RuntimePool(async () => previous);
    const result = pool.takePrepared(key, new AbortController().signal, policy);
    await Promise.resolve();
    pool.warm({ ...key, generation: 2 }, policy, () => undefined);
    await expect(result).rejects.toHaveProperty('name', 'AbortError');
    expect(previous.dispose).toHaveBeenCalledOnce();
    pool.dispose();
  });
});

describe('manifest validation and complete downloads', () => {
  it('rejects a malformed profile as a permanent manifest error', async () => {
    const { assets } = await import('./assets');
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) =>
        Response.json(
          url === '/runtime/manifest.json'
            ? { profiles: { 'python-base': 'python-base.json' } }
            : null,
        ),
      );
    try {
      await expect(
        assets(
          { language: 'python', digest: '', generation: 1 },
          new AbortController().signal,
          () => undefined,
        ),
      ).rejects.toThrow('Invalid runtime manifest');
    } finally {
      fetcher.mockRestore();
    }
  });
  it('streams and verifies the entire approved profile before returning ordered buffers', async () => {
    const { assets } = await import('./assets');
    const { readFile } = await import('node:fs/promises');
    const manifest = JSON.parse(
      await readFile('public/runtime/python-base.json', 'utf8'),
    );
    const progress: { received: number; expected: number | null }[] = [];
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) => {
        const file = await readFile('public' + url);
        if (String(url).endsWith('.json')) return new Response(file);
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(file.subarray(0, 100));
              controller.enqueue(file.subarray(100));
              controller.close();
            },
          }),
        );
      });
    try {
      const buffers = await assets(
        { language: 'python', digest: manifest.digest, generation: 1 },
        new AbortController().signal,
        (value) => progress.push(value),
      );
      const source = await Promise.all(
        ['worker', 'loader', 'module', 'wasm', 'library', 'lock'].map((role) =>
          readFile('public/runtime/' + manifest.assets[role].file),
        ),
      );
      expect(buffers).toHaveLength(source.length);
      expect(
        source.every((buffer, index) =>
          buffer.equals(Buffer.from(buffers[index])),
        ),
      ).toBe(true);
      const total = source.reduce((sum, buffer) => sum + buffer.byteLength, 0);
      expect(progress.at(-1)).toEqual({
        phase: 'downloading',
        received: total,
        expected: total,
      });
      expect(progress.some((value) => value.received === 100)).toBe(true);
    } finally {
      fetcher.mockRestore();
    }
  });
});

describe('typed Go profiles', () => {
  async function fixture() {
    const { readFile } = await import('node:fs/promises');
    const { createHash } = await import('node:crypto');
    const index = JSON.parse(
      await readFile('public/runtime/manifest.json', 'utf8'),
    );
    const records: Record<
      string,
      { file: string; sha256: string; bytes: number }
    > = {};
    for (const [role, file] of Object.entries({
      loader: index.go.loader,
      wasm: index.go.wasm,
      worker: index.worker,
    })) {
      const bytes = await readFile('public/runtime/' + file);
      records[role] = {
        file: String(file),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
      };
    }
    index.go.assets = records;
    index.go.digest = createHash('sha256')
      .update(JSON.stringify({ assets: records }))
      .digest('hex');
    return { index, readFile };
  }
  it('prepares Go using its typed build digest and verifies every complete asset', async () => {
    const { assets } = await import('./assets');
    const { index, readFile } = await fixture();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) =>
        url === `/runtime/manifests/${index.go.digest}.json`
          ? Response.json({ assets: index.go.assets, digest: index.go.digest })
          : new Response(await readFile('public' + url)),
      );
    try {
      const result = await assets(
        { language: 'go', digest: index.go.digest, generation: 1 },
        new AbortController().signal,
        () => undefined,
      );
      expect(result).toHaveLength(3);
      expect(new Uint8Array(result[0])).toEqual(
        new Uint8Array(await readFile('public/runtime/' + index.worker)),
      );
    } finally {
      fetcher.mockRestore();
    }
  });
  it('rejects a mismatched Go digest before downloading any buffers', async () => {
    const { assets } = await import('./assets');
    const { index } = await fixture();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json({ assets: index.go.assets, digest: index.go.digest }),
      );
    try {
      await expect(
        assets(
          { language: 'go', digest: '0'.repeat(64), generation: 1 },
          new AbortController().signal,
          () => undefined,
        ),
      ).rejects.toThrow('Runtime digest mismatch');
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      fetcher.mockRestore();
    }
  });
});

describe('public preload cancellation', () => {
  it.each(['dispose', 'replace'])(
    'rejects observation of an already Ready Worker after %s',
    async (action) => {
      const pool = new RuntimePool(async () => ({
        dispose: vi.fn(),
        mount: vi.fn(),
        execute: vi.fn(),
      }));
      const key = {
        language: 'python' as const,
        digest: 'ready',
        generation: 1,
      };
      const policy = {
        preload_mode: 'before_join' as const,
        preload_timeout_ms: 10000,
        preload_retries: 0,
      };
      await pool.preload(key, policy, () => undefined);
      const observation = pool.preload(key, policy, () => undefined);
      if (action === 'dispose') pool.dispose();
      else pool.warm({ ...key, generation: 2 }, policy, () => undefined);
      await expect(observation).rejects.toHaveProperty('name', 'AbortError');
      pool.dispose();
    },
  );
});
