import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadPyodide } from 'pyodide';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { prepare, type PythonBlocks } from './sandbox';
vi.mock('./assets', () => ({ assets: async () => [new ArrayBuffer(0)] }));

describe('block-order', () => {
  let python: Awaited<ReturnType<typeof loadPyodide>>;
  let runner: (runtime: {
    runPython(source: string, options: { filename: string }): unknown;
  }) => (source: string | PythonBlocks) => void;
  const stdout: string[] = [];
  beforeAll(async () => {
    const script = ts.transpileModule(
      readFileSync(new URL('./worker.ts', import.meta.url), 'utf8'),
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
    ).outputText;
    runner = new Function('self', script + '\nreturn pythonRunner;')({});
    python = await loadPyodide({ stdout: (line) => stdout.push(line) });
  }, 30000);
  afterEach(() => {
    stdout.length = 0;
  });
  it('executes three independent blocks in one globals namespace', () => {
    runner(python)({
      prelude: 'block_value = 20',
      source: 'block_value += 2',
      postlude: 'print(block_value)',
    });
    expect(stdout).toEqual(['22']);
  });
  it('permits future imports in main.py after nonempty prelude', () => {
    runner(python)({
      prelude: 'block_value = 20',
      source:
        'from __future__ import annotations\ndef answer(x: Missing): return block_value + 2',
      postlude: 'print(answer(None))',
    });
    expect(stdout).toEqual(['22']);
  });
  it('does not inherit future compiler flags between blocks', () => {
    expect(() =>
      runner(python)({
        prelude: 'from __future__ import annotations',
        source:
          'def answer(x: UnknownAnnotation): pass\nanswer.__annotations__',
        postlude: 'print("wrong")',
      }),
    ).toThrow('UnknownAnnotation');
    expect(stdout).toEqual([]);
  });
  it.each([
    {
      prelude: 'raise ValueError("failure")',
      source: 'print("main")',
      postlude: 'print("postlude")',
      filename: 'prelude.py',
      line: 1,
      output: [],
    },
    {
      prelude: 'print("prelude")',
      source: '\nraise ValueError("failure")',
      postlude: 'print("postlude")',
      filename: 'main.py',
      line: 2,
      output: ['prelude'],
    },
    {
      prelude: 'print("prelude")',
      source: 'print("main")',
      postlude: '\n\nraise ValueError("failure")',
      filename: 'postlude.py',
      line: 3,
      output: ['prelude', 'main'],
    },
  ])(
    'stops at first error and preserves $filename line $line',
    ({ filename, line, output, ...blocks }) => {
      expect(() => runner(python)(blocks)).toThrow(
        `File "${filename}", line ${line}`,
      );
      expect(stdout).toEqual(output);
    },
  );
  it('captures compiler and executor before globals can replace them', () => {
    runner(python)({
      prelude: 'compile = exec = globals = None',
      source: 'block_value = 42',
      postlude: 'print(block_value)',
    });
    expect(stdout).toEqual(['42']);
    python.runPython('del compile, exec, globals');
  });
  it('preserves ordinary Python source execution', () => {
    runner(python)('print("legacy")');
    expect(stdout).toEqual(['legacy']);
  });
});

function sandbox(protocol = 3, language: 'python' | 'go' = 'python') {
  let load: (() => void) | undefined;
  let execution: Record<string, unknown> | undefined;
  let removed = false;
  const port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    close() {},
    postMessage(data: Record<string, unknown>) {
      if (data.type === 'prepare')
        queueMicrotask(() =>
          port.onmessage?.({
            data: {
              type: 'ready',
              id: data.id,
              protocol: 2,
              pythonBlocks: protocol >= 3,
            },
          }),
        );
      if (data.type === 'execute') execution = data;
    },
  };
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1 = port;
      port2 = {};
    },
  );
  vi.stubGlobal('location', { origin: 'https://app.test' });
  const frame = {
    setAttribute() {},
    addEventListener(_type: string, callback: () => void) {
      load = callback;
    },
    contentWindow: {
      postMessage(data: Record<string, unknown>) {
        queueMicrotask(() =>
          port.onmessage?.({ data: { type: 'connected', id: data.id } }),
        );
      },
    },
    remove() {
      removed = true;
    },
  };
  vi.stubGlobal('document', {
    createElement: () => frame,
    body: { append: () => load?.() },
  });
  return {
    prepare: () => prepare(language, new AbortController().signal),
    command: () => execution,
    removed: () => removed,
    message: (message: Record<string, unknown>) =>
      port.onmessage?.({ data: { ...message, id: execution?.id } }),
  };
}
const blocks: PythonBlocks = {
  prelude: 'print("before")',
  source: 'print("main")',
  postlude: 'print("after")',
};
const limits = { executionTimeoutMs: 100, maxOutputBytes: 10 };
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('blocks sandbox limits', () => {
  it('sends independent blocks in one execute transaction', async () => {
    const host = sandbox();
    const run = await host.prepare();
    const result = run.execute(blocks, limits);
    expect(host.command()?.source).toEqual(blocks);
    host.message({ type: 'result', status: 'completed', durationMs: 1 });
    expect((await result).status).toBe('completed');
  });
  it('shares one output budget across all blocks and both streams', async () => {
    const host = sandbox();
    const run = await host.prepare();
    const result = run.execute(blocks, limits);
    host.message({ type: 'output', stream: 'stdout', text: 'before' });
    host.message({ type: 'output', stream: 'stderr', text: 'main!' });
    expect(await result).toMatchObject({
      status: 'output_limit',
      stdout: 'before',
      stderr: 'main',
    });
    expect(host.removed()).toBe(true);
  });
  it('shares one timeout for the whole transaction', async () => {
    vi.useFakeTimers();
    const host = sandbox();
    const run = await host.prepare();
    const result = run.execute(blocks, limits);
    await vi.advanceTimersByTimeAsync(100);
    expect((await result).status).toBe('timed_out');
    expect(host.removed()).toBe(true);
  });
  it('Stop interrupts all blocks and ignores late output/results', async () => {
    const host = sandbox();
    const run = await host.prepare();
    const result = run.execute(blocks, limits);
    run.dispose();
    host.message({ type: 'output', stream: 'stdout', text: 'late' });
    host.message({ type: 'result', status: 'completed', durationMs: 1 });
    expect(await result).toMatchObject({ status: 'interrupted', stdout: '' });
    expect(host.removed()).toBe(true);
  });
  it('refuses blocks on a retained Worker without blocks capability', async () => {
    const host = sandbox(2);
    const run = await host.prepare();
    await expect(run.execute(blocks, limits)).rejects.toThrow();
    run.dispose();
    expect(host.command()).toBeUndefined();
  });
  it('refuses Python blocks for Go while preserving plain Go source', async () => {
    const host = sandbox(3, 'go');
    const run = await host.prepare();
    await expect(run.execute(blocks, limits)).rejects.toThrow();
    const result = run.execute('package main', limits);
    expect(host.command()?.source).toBe('package main');
    host.message({ type: 'result', status: 'completed', durationMs: 1 });
    expect((await result).status).toBe('completed');
  });
});
