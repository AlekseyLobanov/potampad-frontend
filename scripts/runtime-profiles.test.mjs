import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// The script is runnable with node --test and participates in the normal Vitest gate.
const { test } = await import(process.env.VITEST ? 'vitest' : 'node:test');

// Synthetic bytes only; removing closure/integrity checks must fail these cases.
const names = ['numpy', 'scipy', 'joblib', 'threadpoolctl', 'scikit-learn'];
const versions = ['2.4.6', '1.18.0', '1.5.3', '3.6.0', '1.8.0'];
const profiles = {
  python_version: '3.14.2',
  pyodide_version: '314.0.8',
  abi_version: '2026_0',
  profiles: {
    'python-base': { approved: true, roots: [], packages: {} },
    'python-numpy': {
      approved: true,
      roots: ['numpy'],
      packages: { numpy: '2.4.6' },
    },
    'python-ml': {
      approved: true,
      roots: ['scikit-learn'],
      packages: Object.fromEntries(names.map((n, i) => [n, versions[i]])),
    },
  },
};
async function fixture(t) {
  const wheelDirectory = await mkdtemp(join(tmpdir(), 'profiles-'));
  (t.after ?? t.onTestFinished).call(t, () =>
    rm(wheelDirectory, { recursive: true, force: true }),
  );
  const lock = {
    info: { python: '3.14.2', abi_version: '2026_0', arch: 'wasm32' },
    packages: {},
  };
  for (const [i, name] of names.entries()) {
    const bytes = Buffer.from(name);
    const file_name = `${name.replaceAll('-', '_')}-${versions[i]}-${i === 2 || i === 3 ? 'py3-none-any' : 'cp314-cp314-pyemscripten_2026_0_wasm32'}.whl`;
    await writeFile(join(wheelDirectory, file_name), bytes);
    lock.packages[name] = {
      name,
      version: versions[i],
      file_name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      depends:
        name === 'scipy'
          ? ['numpy']
          : name === 'scikit-learn'
            ? ['scipy', 'joblib', 'threadpoolctl']
            : [],
    };
  }
  return { lock, options: { wheelDirectory, profiles } };
}
const api = await import('./runtime-profiles.mjs').catch(() => ({}));
test('profile-closure: base is empty and needs no package directory', async () => {
  assert.equal(
    typeof api.resolveProfile,
    'function',
    'resolveProfile behavior is missing',
  );
  assert.deepEqual(
    await api.resolveProfile(
      {
        info: { python: '3.14.2', abi_version: '2026_0', arch: 'wasm32' },
        packages: {},
      },
      'python-base',
      { profiles },
    ),
    [],
  );
});
test('profile-closure: NumPy is pinned and ML resolves complete dependency-first closure', async (t) => {
  const { lock, options } = await fixture(t);
  assert.deepEqual(
    (await api.resolveProfile(lock, 'python-numpy', options)).map((p) => [
      p.name,
      p.version,
      p.bytes,
    ]),
    [['numpy', '2.4.6', 5]],
  );
  const packages = await api.resolveProfile(lock, 'python-ml', options);
  assert.deepEqual(
    packages.map((p) => p.name),
    ['joblib', 'numpy', 'scipy', 'threadpoolctl', 'scikit-learn'],
  );
  assert.deepEqual(Object.keys(packages[0]), [
    'name',
    'version',
    'file',
    'sha256',
    'bytes',
  ]);
});
for (const [scenario, mutate, pattern] of [
  [
    'hash mismatch',
    async (l, o) =>
      writeFile(join(o.wheelDirectory, l.packages.numpy.file_name), 'altered'),
    /hash/i,
  ],
  [
    'missing wheel',
    async (l, o) => rm(join(o.wheelDirectory, l.packages.numpy.file_name)),
    /wheel/i,
  ],
  [
    'ABI mismatch',
    async (l) => {
      l.info.abi_version = 'other';
    },
    /ABI/i,
  ],
  [
    'wheel ABI mismatch',
    async (l) => {
      l.packages.numpy.file_name =
        'numpy-2.4.6-cp313-cp313-pyemscripten_2026_0_wasm32.whl';
    },
    /ABI/i,
  ],
  [
    'version mismatch',
    async (l) => {
      l.packages.numpy.version = '2.4.5';
    },
    /version/i,
  ],
  [
    'missing transitive dependency',
    async (l) => {
      delete l.packages.scipy;
    },
    /missing/i,
  ],
  [
    'unexpected transitive dependency',
    async (l) => {
      l.packages.numpy.depends = ['extra'];
    },
    /dependency/i,
  ],
  [
    'dependency cycle',
    async (l) => {
      l.packages.numpy.depends = ['scipy'];
    },
    /cycle/i,
  ],
  [
    'unsafe wheel path',
    async (l) => {
      l.packages.numpy.file_name = '../numpy.whl';
    },
    /filename/i,
  ],
])
  test(`profile-closure rejects ${scenario}`, async (t) => {
    const { lock, options } = await fixture(t);
    await mutate(lock, options);
    await assert.rejects(
      api.resolveProfile(lock, 'python-ml', options),
      pattern,
    );
  });
test('unreviewed profiles cannot be published', async (t) => {
  const { lock, options } = await fixture(t);
  const unapproved = structuredClone(profiles);
  unapproved.profiles['python-ml'].approved = false;
  await assert.rejects(
    api.resolveProfile(lock, 'python-ml', { ...options, profiles: unapproved }),
    /review/i,
  );
});
test('manifest binds core assets and package bytes to a deterministic digest', async (t) => {
  const { lock, options } = await fixture(t);
  const stage = options.wheelDirectory;
  const assets = {
    loader: { file: 'loader-abc.mjs', sha256: 'a'.repeat(64), bytes: 10 },
  };
  const manifest = await api.writeProfileManifest(lock, 'python-ml', {
    ...options,
    stage,
    assets,
  });
  assert.equal(manifest.profile_id, 'python-ml');
  assert.equal(manifest.python_version, '3.14.2');
  assert.equal(manifest.pyodide_version, '314.0.8');
  assert.match(manifest.digest, /^[a-f0-9]{64}$/);
  assert.equal(manifest.packages.length, 5);
  assert.deepEqual(manifest.assets.loader, assets.loader);
  const wheel = manifest.packages.find((p) => p.name === 'numpy');
  assert.equal(await readFile(join(stage, wheel.file), 'utf8'), 'numpy');
  assert.ok(wheel.file.includes(wheel.sha256));
  assert.deepEqual(
    JSON.parse(await readFile(join(stage, 'python-ml.json'), 'utf8')),
    manifest,
  );
  assert.equal(
    (
      await api.writeProfileManifest(lock, 'python-ml', {
        ...options,
        stage,
        assets,
      })
    ).digest,
    manifest.digest,
  );
  assert.notEqual(
    (
      await api.writeProfileManifest(lock, 'python-ml', {
        ...options,
        stage,
        assets: {
          ...assets,
          wasm: { file: 'wasm', sha256: 'b'.repeat(64), bytes: 1 },
        },
      })
    ).digest,
    manifest.digest,
  );
});

test('default build publishes approved profiles while base contains no ML payload', async () => {
  const directory = new URL('../public/runtime/', import.meta.url);
  const index = JSON.parse(
    await readFile(new URL('manifest.json', directory), 'utf8'),
  );
  assert.deepEqual(Object.keys(index.profiles), [
    'python-base',
    'python-numpy',
    'python-ml',
  ]);
  const base = JSON.parse(
    await readFile(new URL(index.profiles['python-base'], directory), 'utf8'),
  );
  assert.deepEqual(base.packages, []);
  const notices = JSON.parse(
    await readFile(new URL(index.licenses.PythonProfiles, directory), 'utf8'),
  );
  assert.equal(notices.notices.length, 96);
  for (const notice of notices.notices) {
    const bytes = await readFile(
      new URL(`licenses/python-profiles/${notice.file}`, directory),
    );
    assert.equal(bytes.length, notice.bytes);
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      notice.sha256,
    );
  }
  const numpy = JSON.parse(
    await readFile(new URL(index.profiles['python-numpy'], directory), 'utf8'),
  );
  const ml = JSON.parse(
    await readFile(new URL(index.profiles['python-ml'], directory), 'utf8'),
  );
  assert.deepEqual(
    numpy.packages.map((p) => p.name),
    ['numpy'],
  );
  assert.equal(ml.packages.length, 5);
  for (const pkg of ml.packages) {
    const bytes = await readFile(new URL(pkg.file, directory));
    assert.equal(bytes.length, pkg.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pkg.sha256);
  }

  for (const [key, asset] of Object.entries(base.assets)) {
    assert.equal(
      asset.file,
      key === 'worker' ? index.worker : index.python[key],
    );
    const bytes = await readFile(new URL(asset.file, directory));
    assert.equal(asset.bytes, bytes.length);
    assert.equal(
      asset.sha256,
      createHash('sha256').update(bytes).digest('hex'),
    );
  }
});

test('content-addressed wheel URLs preserve Pyodide distribution and version identity', async (t) => {
  const { lock, options } = await fixture(t);
  const manifest = await api.writeProfileManifest(lock, 'python-ml', {
    ...options,
    stage: options.wheelDirectory,
    assets: {},
  });
  // Pyodide 314.0.8 uriToPackageData takes the URL basename, lowercases it,
  // splits on '-' and uses fields zero/one as distribution/version.
  const identities = manifest.packages.map(({ file }) => {
    const basename = new URL(file, 'http://localhost/runtime/').pathname
      .split('/')
      .at(-1);
    return basename.toLowerCase().split('-').slice(0, 2);
  });
  assert.deepEqual(identities, [
    ['joblib', '1.5.3'],
    ['numpy', '2.4.6'],
    ['scipy', '1.18.0'],
    ['threadpoolctl', '3.6.0'],
    ['scikit_learn', '1.8.0'],
  ]);
  for (const pkg of manifest.packages) {
    assert.equal(
      pkg.file,
      `${pkg.sha256}/${lock.packages[pkg.name].file_name}`,
    );
    const bytes = await readFile(join(options.wheelDirectory, pkg.file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pkg.sha256);
  }
});

test('Go build manifest binds its worker and core bytes to a deterministic full digest', async () => {
  const directory = new URL('../public/runtime/', import.meta.url);
  const index = JSON.parse(
    await readFile(new URL('manifest.json', directory), 'utf8'),
  );
  assert.match(index.go.digest ?? '', /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(index.go.assets), ['loader', 'wasm', 'worker']);
  for (const [role, asset] of Object.entries(index.go.assets)) {
    assert.equal(asset.file, role === 'worker' ? index.worker : index.go[role]);
    const bytes = await readFile(new URL(asset.file, directory));
    assert.equal(asset.bytes, bytes.length);
    assert.equal(
      asset.sha256,
      createHash('sha256').update(bytes).digest('hex'),
    );
  }
  assert.equal(
    index.go.digest,
    createHash('sha256')
      .update(JSON.stringify({ assets: index.go.assets }))
      .digest('hex'),
  );
});

test('approved product bundle matches pinned lock and preserves all 96 public notices', async () => {
  const lock = JSON.parse(
    await readFile(
      new URL('../node_modules/pyodide/pyodide-lock.json', import.meta.url),
      'utf8',
    ),
  );
  const bundle = await api.validateProfileBundle(lock);
  assert.equal(bundle.artifacts.length, 5);
  assert.equal(bundle.notices.length, 96);
  const packages = await api.resolveProfile(lock, 'python-ml');
  assert.deepEqual(
    packages.map((p) => p.bytes),
    [180317, 2960568, 14029750, 18638, 4449204],
  );
});
for (const scenario of [
  'missing wheel',
  'corrupt wheel',
  'missing notice',
  'corrupt notice',
  'ABI',
  'lock hash',
]) {
  test(`product bundle fails closed on ${scenario}`, async (t) => {
    const { cp } = await import('node:fs/promises');
    const directory = await mkdtemp(join(tmpdir(), 'product-bundle-'));
    (t.after ?? t.onTestFinished).call(t, () =>
      rm(directory, { recursive: true, force: true }),
    );
    await cp(
      new URL('../runtime/python/', import.meta.url),
      join(directory, 'python'),
      { recursive: true },
    );
    await cp(
      new URL('../runtime/licenses/python-profiles/', import.meta.url),
      join(directory, 'notices'),
      { recursive: true },
    );
    const artifactLock = JSON.parse(
      await readFile(join(directory, 'python/artifacts.json'), 'utf8'),
    );
    const noticeIndex = JSON.parse(
      await readFile(join(directory, 'notices/index.json'), 'utf8'),
    );
    const lock = JSON.parse(
      await readFile(
        new URL('../node_modules/pyodide/pyodide-lock.json', import.meta.url),
        'utf8',
      ),
    );
    if (scenario === 'missing wheel')
      await rm(
        join(directory, 'python/wheels', artifactLock.artifacts[0].file_name),
      );
    if (scenario === 'corrupt wheel')
      await writeFile(
        join(directory, 'python/wheels', artifactLock.artifacts[0].file_name),
        'bad',
      );
    if (scenario === 'missing notice')
      await rm(join(directory, 'notices', noticeIndex.notices[0].file));
    if (scenario === 'corrupt notice')
      await writeFile(
        join(directory, 'notices', noticeIndex.notices[0].file),
        'bad',
      );
    if (scenario === 'ABI') lock.info.abi_version = 'other';
    if (scenario === 'lock hash') lock.packages.numpy.sha256 = '0'.repeat(64);
    await assert.rejects(
      api.validateProfileBundle(lock, {
        artifactDirectory: join(directory, 'python/wheels'),
        noticeDirectory: join(directory, 'notices'),
        artifactLock,
        noticeIndex,
      }),
    );
  });
}

// Only the lifecycle hook publishes the shared runtime used by other tests.
test('isolated rebuild retains prior runtime manifests and assets', async () => {
  const { execFileSync } = await import('node:child_process');
  const shared = fileURLToPath(new URL('../public/runtime/', import.meta.url));
  const temporary = await mkdtemp(join(tmpdir(), 'runtime-rebuild-'));
  try {
    const directory = join(temporary, 'runtime');
    await cp(shared, directory, { recursive: true });
    const index = JSON.parse(
      await readFile(join(directory, 'manifest.json'), 'utf8'),
    );
    const current = JSON.parse(
      await readFile(join(directory, index.profiles['python-base']), 'utf8'),
    );
    const { digest: _, ...body } = current;
    const worker = Buffer.concat([
      await readFile(join(directory, body.assets.worker.file)),
      Buffer.from('\n// prior build\n'),
    ]);
    const sha256 = createHash('sha256').update(worker).digest('hex');
    const file = `worker-${sha256.slice(0, 16)}.js`;
    body.assets.worker = { file, sha256, bytes: worker.length };
    const digest = createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex');
    const manifest = JSON.stringify({ ...body, digest });
    await writeFile(join(directory, file), worker);
    await writeFile(join(directory, 'manifests', `${digest}.json`), manifest);
    execFileSync(
      process.execPath,
      ['scripts/build-runtime.mjs', '--test-output', directory],
      {
        cwd: new URL('../', import.meta.url),
        stdio: 'pipe',
      },
    );
    assert.deepEqual(await readFile(join(directory, file)), worker);
    assert.deepEqual(
      JSON.parse(
        await readFile(join(directory, 'manifests', `${digest}.json`), 'utf8'),
      ),
      JSON.parse(manifest),
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(shared, 'manifest.json'), 'utf8')),
      index,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}, 30000);

test('test output cannot replace an unrelated directory', async () => {
  const { execFileSync } = await import('node:child_process');
  const directory = await mkdtemp(join(tmpdir(), 'other-build-'));
  try {
    await writeFile(join(directory, 'sentinel'), 'preserve');
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          ['scripts/build-runtime.mjs', '--test-output', directory],
          { cwd: new URL('../', import.meta.url), stdio: 'pipe' },
        ),
      /dedicated temporary runtime directory/,
    );
    assert.equal(
      await readFile(join(directory, 'sentinel'), 'utf8'),
      'preserve',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
