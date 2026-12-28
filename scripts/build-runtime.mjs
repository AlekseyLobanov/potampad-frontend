import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  validateProfileBundle,
  publishRuntimeManifests,
  writeProfileManifest,
} from './runtime-profiles.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = join(root, 'runtime/yaegi');
let destination = join(root, 'public/runtime');
if (process.argv.length > 2) {
  if (process.argv.length !== 4 || process.argv[2] !== '--test-output')
    throw new Error(
      'Expected --test-output with a dedicated runtime test directory',
    );
  const requested = resolve(process.argv[3]);
  const parent = dirname(requested);
  if (
    basename(requested) !== 'runtime' ||
    !basename(parent).startsWith('runtime-rebuild-') ||
    (await realpath(dirname(parent))) !== (await realpath(tmpdir())) ||
    !(await lstat(parent)).isDirectory() ||
    !(await lstat(requested)).isDirectory()
  )
    throw new Error(
      'Test output must be a dedicated temporary runtime directory',
    );
  // The test only rebuilds a copied runtime bundle. Never accept arbitrary
  // existing directories as a destination for the recursive replacement.
  await readFile(join(requested, 'manifest.json'));
  destination = requested;
}
const pyodide = join(root, 'node_modules/pyodide');
const go = (args, options = {}) =>
  execFileSync('go', args, {
    cwd: runtime,
    encoding: 'utf8',
    ...options,
  }).trim();

await mkdir(dirname(destination), { recursive: true });
const stage = await mkdtemp(join(dirname(destination), '.runtime-'));

try {
  await build(stage);
  await publishRuntimeManifests(stage, destination);
  await rm(destination, { recursive: true, force: true });
  await rename(stage, destination);
} finally {
  await rm(stage, { recursive: true, force: true });
}

async function build(stage) {
  const wasm = join(stage, 'yaegi.wasm');
  const worker = join(stage, 'worker.js');
  const workerSource = await readFile(
    join(root, 'src/lib/execution/worker.ts'),
    'utf8',
  );
  await writeFile(
    worker,
    ts.transpileModule(workerSource, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
  );
  go(
    ['build', '-mod=readonly', '-trimpath', '-ldflags=-s -w', '-o', wasm, '.'],
    {
      env: { ...process.env, GOOS: 'js', GOARCH: 'wasm' },
    },
  );
  const goroot = go(['env', 'GOROOT']);
  const yaegiModule = go([
    'list',
    '-m',
    '-f',
    '{{.Dir}}',
    'github.com/traefik/yaegi',
  ]);

  async function asset(path) {
    const bytes = await readFile(path);
    const digest = createHash('sha256')
      .update(bytes)
      .digest('hex')
      .slice(0, 16);
    const ext = extname(path);
    const filename = `${basename(path, ext)}-${digest}${ext}`;
    if (dirname(path) === stage) {
      await rename(path, join(stage, filename));
    } else {
      await writeFile(join(stage, filename), bytes);
    }
    return filename;
  }

  const manifest = {
    worker: await asset(worker),
    python: {
      loader: await asset(join(pyodide, 'pyodide.mjs')),
      module: await asset(join(pyodide, 'pyodide.asm.mjs')),
      wasm: await asset(join(pyodide, 'pyodide.asm.wasm')),
      library: await asset(join(pyodide, 'python_stdlib.zip')),
      lock: await asset(join(pyodide, 'pyodide-lock.json')),
    },
    go: {
      loader: await asset(join(goroot, 'lib/wasm/wasm_exec.js')),
      wasm: await asset(wasm),
    },
    licenses: {
      Pyodide: await asset(join(root, 'runtime/licenses/Pyodide.txt')),
      CPython: await asset(join(root, 'runtime/licenses/CPython.txt')),
      Emscripten: await asset(join(root, 'runtime/licenses/Emscripten.txt')),
      Go: await asset(join(goroot, 'LICENSE')),
      Yaegi: await asset(join(yaegiModule, 'LICENSE')),
    },
  };
  const lock = JSON.parse(
    await readFile(join(pyodide, 'pyodide-lock.json'), 'utf8'),
  );
  const profiles = JSON.parse(
    await readFile(join(root, 'runtime/python/profiles.json'), 'utf8'),
  );
  const installed = JSON.parse(
    await readFile(join(pyodide, 'package.json'), 'utf8'),
  );
  if (installed.version !== profiles.pyodide_version)
    throw new Error('Pyodide version mismatch');
  const assets = {};
  for (const [key, file] of Object.entries({
    worker: manifest.worker,
    ...manifest.python,
  })) {
    const bytes = await readFile(join(stage, file));
    assets[key] = {
      file,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    };
  }
  const goAssets = {};
  for (const [key, file] of Object.entries({
    ...manifest.go,
    worker: manifest.worker,
  }).sort(([a], [b]) => a.localeCompare(b))) {
    const bytes = await readFile(join(stage, file));
    goAssets[key] = {
      file,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    };
  }
  manifest.go.assets = goAssets;
  manifest.go.digest = createHash('sha256')
    .update(JSON.stringify({ assets: goAssets }))
    .digest('hex');
  await validateProfileBundle(lock, { stage });
  manifest.licenses.PythonProfiles = 'licenses/python-profiles/index.json';
  manifest.profiles = {};
  for (const [name, profile] of Object.entries(profiles.profiles)) {
    if (!profile.approved) continue;
    await writeProfileManifest(lock, name, { stage, assets, profiles });
    manifest.profiles[name] = `${name}.json`;
  }
  await writeFile(
    join(stage, 'manifest.json'),
    JSON.stringify(manifest) + '\n',
  );
}
