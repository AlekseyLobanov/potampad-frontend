type Channel = Pick<Worker, 'onmessage' | 'postMessage'>;
type Stream = 'stdout' | 'stderr';
type Python = {
  runPython(source: string, options: { filename: string }): unknown;
  setStdin(options: { stdin: () => null }): void;
  setStdout(options: { write: (data: Uint8Array) => number }): void;
  setStderr(options: { write: (data: Uint8Array) => number }): void;
};
type GoHost = {
  importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
};
type GoInitializer = (
  stdout: (data: Uint8Array) => number,
  stderr: (data: Uint8Array) => number,
) => ((source: string) => string | null) | string;

const worker = self as unknown as Channel & {
  Go: new () => GoHost;
  prepareYaegi?: GoInitializer;
};

function memoryModule(bytes: ArrayBuffer) {
  const url = URL.createObjectURL(
    new Blob([bytes], { type: 'text/javascript' }),
  );
  return import(/* @vite-ignore */ url).finally(() => URL.revokeObjectURL(url));
}

function restrictWorker() {
  for (const name of [
    'Worker',
    'SharedWorker',
    'WebSocket',
    'XMLHttpRequest',
    'EventSource',
    'WebTransport',
    'BroadcastChannel',
    'indexedDB',
    'caches',
  ]) {
    Object.defineProperty(globalThis, name, { value: undefined });
  }
}

async function preparePython(
  files: ArrayBuffer[],
  stdout: (bytes: Uint8Array) => number,
  stderr: (bytes: Uint8Array) => number,
) {
  const [loader, module, wasm, library, lock] = files;
  const indexURL = 'https://runtime.invalid/';
  const wasmURL = indexURL + 'pyodide.asm.wasm';
  const stdLibURL = indexURL + 'python_stdlib.zip';
  const assets = new Map([
    [wasmURL, { bytes: wasm, mime: 'application/wasm' }],
    [stdLibURL, { bytes: library, mime: 'application/zip' }],
  ]);
  Object.defineProperty(globalThis, 'fetch', {
    value: async (target: URL | string) => {
      const resource = assets.get(String(target));
      if (!resource) throw new TypeError('Network access is disabled');
      return new Response(resource.bytes, {
        headers: { 'Content-Type': resource.mime },
      });
    },
  });
  const [{ loadPyodide }, { default: createPyodideModule }] = await Promise.all(
    [memoryModule(loader), memoryModule(module)],
  );
  const runtime: Python = await loadPyodide({
    indexURL,
    stdLibURL,
    createPyodideModule,
    lockFileContents: new TextDecoder().decode(lock),
    jsglobals: Object.freeze(Object.create(null)),
    stdin: () => null,
    stdout: () => undefined,
    stderr: () => undefined,
    enableRunUntilComplete: false,
  });
  assets.clear();
  runtime.setStdin({ stdin: () => null });
  runtime.setStdout({ write: stdout });
  runtime.setStderr({ write: stderr });
  const flush = runtime.runPython(
    "(lambda out, err: lambda: out() or err())(__import__('sys').stdout.flush, __import__('sys').stderr.flush)",
    { filename: '<stdio>' },
  ) as () => void;
  return (source: string) => {
    try {
      runtime.runPython(source, { filename: 'main.py' });
    } finally {
      flush();
    }
  };
}

async function prepareGo(
  [loader, wasm]: ArrayBuffer[],
  stdout: (bytes: Uint8Array) => number,
  stderr: (bytes: Uint8Array) => number,
) {
  await memoryModule(loader);
  const go = new worker.Go();
  const { instance } = await WebAssembly.instantiate(wasm, go.importObject);
  void go.run(instance).catch(() => undefined);
  const init = worker.prepareYaegi;
  if (!init) throw new Error('Go initialization failed');
  const run = init(stdout, stderr);
  delete worker.prepareYaegi;
  if (typeof run !== 'function') throw new Error('Go initialization failed');
  return (source: string) => {
    const error = run(source);
    if (error) throw new Error(error);
  };
}

worker.onmessage = async ({ data }) => {
  worker.onmessage = null;
  const { id, language, files } = data;
  restrictWorker();
  const send = worker.postMessage.bind(worker);
  function output(stream: Stream) {
    const decoder = new TextDecoder();
    return {
      write(bytes: Uint8Array) {
        for (let offset = 0; offset < bytes.length; offset += 4096) {
          const text = decoder.decode(bytes.subarray(offset, offset + 4096), {
            stream: true,
          });
          if (text) send({ type: 'output', id, stream, text });
        }
        return bytes.length;
      },
      finish() {
        const text = decoder.decode();
        if (text) send({ type: 'output', id, stream, text });
      },
    };
  }
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    const run = await (language === 'python' ? preparePython : prepareGo)(
      files,
      stdout.write,
      stderr.write,
    );
    worker.onmessage = ({ data: command }) => {
      worker.onmessage = null;
      if (command?.type !== 'execute' || command.id !== id) {
        send({ type: 'failed', id });
        return;
      }
      const started = performance.now();
      let status = 'completed';
      try {
        run(command.source);
      } catch (error) {
        status = 'error';
        stderr.write(new TextEncoder().encode(String(error) + '\n'));
      }
      stdout.finish();
      stderr.finish();
      send({
        type: 'result',
        id,
        status,
        durationMs: Math.round(performance.now() - started),
      });
    };
    send({ type: 'ready', id });
  } catch {
    send({ type: 'failed', id });
  }
};
