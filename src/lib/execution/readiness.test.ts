import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { loadPyodide } from 'pyodide';
const script = ts.transpileModule(
  readFileSync(new URL('./worker.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
function fixture(failImport = false) {
  const messages: { type: string }[] = [];
  let importedAtReady = false;
  const runPython = vi.fn((source: string) => {
    if (source.includes('import ') && failImport) throw Error('import failed');
    return () => undefined;
  });
  const runtime = {
    loadedPackages: { numpy: 'local' },
    loadPackage: async () => undefined,
    runPython,
    setStdin: () => {},
    setStdout: () => {},
    setStderr: () => {},
  };
  const channel = {
    onmessage: null as unknown as (event: unknown) => Promise<void>,
    postMessage: (data: { type: string }) => {
      if (data.type === 'ready')
        importedAtReady = runPython.mock.calls.some(([source]) =>
          source.includes('import numpy'),
        );
      messages.push(data);
    },
  };
  new Function(
    'self',
    'globalThis',
    'fake',
    script +
      '\nmemoryModule = async () => ({loadPyodide: async () => fake, default:()=>{}}); restrictWorker=()=>{};',
  )(channel, {}, runtime);
  return {
    messages,
    importedAtReady: () => importedAtReady,
    runPython,
    start: () =>
      channel.onmessage({
        data: {
          id: 'test',
          language: 'python',
          files: Array.from({ length: 6 }, () => new ArrayBuffer(0)),
          packages: [
            {
              name: 'numpy',
              version: '2.4.6',
              file: 'a'.repeat(64) + '/numpy.whl',
            },
          ],
        },
      }),
  };
}
it('readiness imports declared modules before Ready', async () => {
  const f = fixture();
  await f.start();
  expect(
    f.runPython.mock.calls.some(([source]) => source.includes('import numpy')),
  ).toBe(true);
  expect(f.messages.map((m) => m.type)).toEqual(['ready']);
  expect(f.importedAtReady()).toBe(true);
});
it('import failure cannot publish Ready', async () => {
  const f = fixture(true);
  await f.start();
  expect(f.messages.map((m) => m.type)).toEqual(['failed']);
});
it('imports use a distinct Python namespace and populate sys.modules without student aliases', async () => {
  const warm = new Function(
    'self',
    script +
      '\nreturn typeof warmPythonImports === "function" ? warmPythonImports : () => {};',
  )({});
  const python = await loadPyodide();
  python.runPython("import sys\nsys.modules.pop('fractions', None)");
  const calls: string[] = [];
  warm(
    {
      runPython: (source: string) => {
        calls.push(source);
        return python.runPython(source.replace(/numpy/g, 'fractions'));
      },
    },
    [{ name: 'numpy' }],
  );
  expect(python.runPython("'fractions' in sys.modules")).toBe(true);
  expect(python.runPython("'fractions' in globals()")).toBe(false);
  expect(calls).toHaveLength(1);
}, 30000);
