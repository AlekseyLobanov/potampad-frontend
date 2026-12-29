type PythonBlocks = { prelude: string; source: string; postlude: string };

type Channel = Pick<Worker, 'onmessage' | 'postMessage'>;
type Stream = 'stdout' | 'stderr';
type Python = {
  loadedPackages: Record<string, string>;
  runPython(source: string, options: { filename: string }): unknown;
  loadPackage(
    names: string[],
    options: { messageCallback: () => void; errorCallback: () => void },
  ): Promise<void>;
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, bytes: Uint8Array): void;
    chdir(path: string): void;
  };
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
  packages: { name: string; version: string; file: string }[],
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
  for (let i = 0; i < packages.length; i++) {
    const pkg = packages[i];
    if (
      !/^[a-f0-9]{64}\/[A-Za-z0-9_.+-]+\.whl$/.test(pkg.file) ||
      assets.has(indexURL + pkg.file.split('/')[1])
    )
      throw new Error('Invalid package');
    assets.set(indexURL + pkg.file.split('/')[1], {
      bytes: files[5 + i],
      mime: 'application/zip',
    });
  }
  const [{ loadPyodide }, { default: createPyodideModule }] = await Promise.all(
    [memoryModule(loader), memoryModule(module)],
  );
  const runtime: Python = await loadPyodide({
    indexURL,
    packageBaseUrl: indexURL,
    stdLibURL,
    createPyodideModule,
    lockFileContents: new TextDecoder().decode(lock),
    jsglobals: Object.freeze(Object.create(null)),
    stdin: () => null,
    stdout: () => undefined,
    stderr: () => undefined,
    enableRunUntilComplete: false,
  });
  if (packages.length) {
    let failed = false;
    await runtime.loadPackage(
      packages.map((pkg) => pkg.name),
      {
        messageCallback: () => undefined,
        errorCallback: () => {
          failed = true;
        },
      },
    );
    if (
      failed ||
      packages.some(
        (pkg) =>
          !Object.prototype.hasOwnProperty.call(
            runtime.loadedPackages,
            pkg.name,
          ),
      )
    )
      throw new Error('Package initialization failed');
  }
  warmPythonImports(runtime, packages);
  assets.clear();
  runtime.setStdin({ stdin: () => null });
  runtime.setStdout({ write: stdout });
  runtime.setStderr({ write: stderr });
  const flush = runtime.runPython(
    "(lambda out, err: lambda: out() or err())(__import__('sys').stdout.flush, __import__('sys').stderr.flush)",
    { filename: '<stdio>' },
  ) as () => void;
  const execute = pythonRunner(runtime);
  const run = (source: string | PythonBlocks) => {
    try {
      execute(source);
    } finally {
      flush();
    }
  };
  return {
    run,
    mount(files: { name: string; bytes: ArrayBuffer }[]) {
      runtime.FS.mkdirTree('/data');
      for (const file of files)
        runtime.FS.writeFile('/data/' + file.name, new Uint8Array(file.bytes));
      runtime.FS.chdir('/data');
    },
  };
}

// Public imports initialize module caches without binding names in student globals.
function warmPythonImports(
  runtime: Pick<Python, 'runPython'>,
  packages: { name: string }[],
) {
  const modules: Record<string, string[]> = {
    numpy: ['numpy'],
    scipy: ['scipy'],
    'scikit-learn': ['sklearn', 'sklearn.linear_model'],
    joblib: ['joblib'],
    threadpoolctl: ['threadpoolctl'],
  };
  if (!packages.length) return;
  const imports = packages
    .flatMap((pkg) => {
      if (!Object.prototype.hasOwnProperty.call(modules, pkg.name))
        throw new Error('Invalid package');
      return modules[pkg.name];
    })
    .map((name) => 'import ' + name)
    .join('\n');
  runtime.runPython('exec(' + JSON.stringify(imports) + ', {})', {
    filename: '<packages>',
  });
}

// Capture dispatch before either teaching code or the solution can rebind globals.
function pythonRunner(runtime: Pick<Python, 'runPython'>) {
  const execute = runtime.runPython(
    "(lambda compile, execute, namespace: lambda source, filename: execute(compile(source, filename, 'exec', dont_inherit=True), namespace))(compile, exec, globals())",
    { filename: '<blocks>' },
  ) as (source: string, filename: string) => void;
  return (source: string | PythonBlocks) => {
    if (typeof source === 'string') execute(source, 'main.py');
    else {
      execute(source.prelude, 'prelude.py');
      execute(source.source, 'main.py');
      execute(source.postlude, 'postlude.py');
    }
  };
}

async function prepareGo(
  [loader, wasm]: ArrayBuffer[],
  stdout: (bytes: Uint8Array) => number,
  stderr: (bytes: Uint8Array) => number,
) {
  await memoryModule(loader);
  // Native standard-library code (for example text/scanner) may write to
  // the WASM host's file descriptors instead of Yaegi's virtual streams.
  const { fs } = globalThis as unknown as {
    fs: { writeSync(fd: number, bytes: Uint8Array): number };
  };
  const writeSync = fs.writeSync.bind(fs);
  fs.writeSync = (fd, bytes) => {
    if (fd === 1) return stdout(bytes);
    if (fd === 2) return stderr(bytes);
    return writeSync(fd, bytes);
  };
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
  const packages = data.packages ?? [];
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
    if (
      !Array.isArray(files) ||
      files.some((file) => !(file instanceof ArrayBuffer)) ||
      !Array.isArray(packages) ||
      packages.length > 5 ||
      (language === 'python'
        ? files.length !== 5 + packages.length
        : language !== 'go' || files.length !== 2 || packages.length)
    )
      throw new Error('Invalid runtime');
    const python =
      language === 'python'
        ? await preparePython(files, stdout.write, stderr.write, packages)
        : undefined;
    const go = python
      ? undefined
      : await prepareGo(files, stdout.write, stderr.write);
    let mounted = false;
    worker.onmessage = ({ data: command }) => {
      if (command?.id !== id) {
        send({ type: 'failed', id });
        worker.onmessage = null;
        return;
      }
      if (command.type === 'mount' && python && !mounted) {
        const datasets = command.files;
        let total = 0;
        const names = new Set<string>();
        if (
          !Array.isArray(datasets) ||
          datasets.length > 32 ||
          datasets.some((file) => {
            if (
              !file ||
              typeof file.name !== 'string' ||
              !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(file.name) ||
              names.has(file.name.toLowerCase()) ||
              !(file.bytes instanceof ArrayBuffer) ||
              file.bytes.byteLength > 50 * 1024 * 1024
            )
              return true;
            names.add(file.name.toLowerCase());
            total += file.bytes.byteLength;
            return total > 100 * 1024 * 1024;
          })
        ) {
          send({ type: 'failed', id });
          worker.onmessage = null;
          return;
        }
        try {
          python.mount(datasets);
          mounted = true;
          send({ type: 'mounted', id, protocol: 2 });
        } catch {
          send({ type: 'failed', id });
          worker.onmessage = null;
        }
        return;
      }
      worker.onmessage = null;
      const source = command.source;
      const validBlocks =
        python &&
        source &&
        typeof source === 'object' &&
        typeof source.prelude === 'string' &&
        typeof source.source === 'string' &&
        typeof source.postlude === 'string';
      if (
        command.type !== 'execute' ||
        (typeof source !== 'string' && !validBlocks)
      ) {
        send({ type: 'failed', id });
        return;
      }
      const started = performance.now();
      let status = 'completed';
      try {
        if (python) python.run(source);
        else go!(source);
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
    send({ type: 'ready', id, protocol: 2, pythonBlocks: !!python });
  } catch {
    send({ type: 'failed', id });
  }
};
