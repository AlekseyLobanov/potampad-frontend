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
