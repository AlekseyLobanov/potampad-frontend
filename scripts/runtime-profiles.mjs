import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaults = JSON.parse(
  await readFile(
    new URL('../runtime/python/profiles.json', import.meta.url),
    'utf8',
  ),
);
const wheels = fileURLToPath(
  new URL('../runtime/python/wheels/', import.meta.url),
);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function resolveProfile(
  lock,
  name,
  { wheelDirectory = wheels, profiles = defaults } = {},
) {
  const profile = profiles.profiles[name];
  if (!profile) throw new Error(`Unknown profile: ${name}`);
  if (profile.approved !== true)
    throw new Error(`Dependency review required: ${name}`);
  if (lock.info?.python !== profiles.python_version)
    throw new Error('Python version mismatch');
  if (
    lock.info?.abi_version !== profiles.abi_version ||
    lock.info?.arch !== 'wasm32'
  )
    throw new Error('Runtime ABI mismatch');
  const result = [];
  const visiting = new Set();
  const visited = new Set();
  async function visit(name) {
    if (visiting.has(name)) throw new Error(`Dependency cycle: ${name}`);
    if (visited.has(name)) return;
    if (!Object.hasOwn(profile.packages, name))
      throw new Error(`Unexpected dependency: ${name}`);
    const pkg = lock.packages?.[name];
    if (!pkg) throw new Error(`Missing dependency: ${name}`);
    if (pkg.name !== name || pkg.version !== profile.packages[name])
      throw new Error(`Package version mismatch: ${name}`);
    const file = pkg.file_name;
    if (typeof file !== 'string' || !/^[a-zA-Z0-9_.+-]+\.whl$/.test(file))
      throw new Error(`Unsafe wheel filename: ${name}`);
    const pythonTag = `cp${profiles.python_version.split('.').slice(0, 2).join('')}`;
    if (
      !file.endsWith('-py3-none-any.whl') &&
      !file.endsWith(
        `-${pythonTag}-${pythonTag}-pyemscripten_${profiles.abi_version}_wasm32.whl`,
      )
    )
      throw new Error(`Wheel ABI mismatch: ${name}`);
    if (!Array.isArray(pkg.depends))
      throw new Error(`Invalid dependency list: ${name}`);
    visiting.add(name);
    for (const dependency of [...pkg.depends].sort()) await visit(dependency);
    visiting.delete(name);
    let bytes;
    try {
      bytes = await readFile(join(wheelDirectory, file));
    } catch (error) {
      throw new Error(`Missing wheel: ${file}`, { cause: error });
    }
    if (!/^[a-f0-9]{64}$/.test(pkg.sha256) || digest(bytes) !== pkg.sha256)
      throw new Error(`Wheel hash mismatch: ${name}`);
    result.push({
      name,
      version: pkg.version,
      file,
      sha256: pkg.sha256,
      bytes: bytes.length,
    });
    visited.add(name);
  }
  for (const root of [...profile.roots].sort()) await visit(root);
  if (visited.size !== Object.keys(profile.packages).length)
    throw new Error('Profile dependency composition mismatch');
  return result;
}

export async function writeProfileManifest(lock, name, options) {
  const {
    stage,
    assets,
    profiles = defaults,
    wheelDirectory = wheels,
  } = options;
  const packages = await resolveProfile(lock, name, options);
  // Recheck the exact bytes being staged, rather than trusting a previous read.
  for (const pkg of packages) {
    const bytes = await readFile(join(wheelDirectory, pkg.file));
    if (digest(bytes) !== pkg.sha256 || bytes.length !== pkg.bytes)
      throw new Error(`Wheel hash mismatch: ${pkg.name}`);
    const file = `${pkg.sha256}/${pkg.file}`;
    await mkdir(join(stage, pkg.sha256), { recursive: true });
    await writeFile(join(stage, file), bytes);
    pkg.file = file;
  }
  const manifest = {
    profile_id: name,
    python_version: profiles.python_version,
    pyodide_version: profiles.pyodide_version,
    assets: Object.fromEntries(
      Object.entries(assets).sort(([a], [b]) => a.localeCompare(b)),
    ),
    packages,
  };
  manifest.digest = digest(JSON.stringify(manifest));
  await writeFile(join(stage, `${name}.json`), JSON.stringify(manifest) + '\n');
  return manifest;
}

export async function validateProfileBundle(lock, options = {}) {
  const artifactLock =
    options.artifactLock ??
    JSON.parse(
      await readFile(
        new URL('../runtime/python/artifacts.json', import.meta.url),
        'utf8',
      ),
    );
  const noticeDirectory =
    options.noticeDirectory ??
    fileURLToPath(
      new URL('../runtime/licenses/python-profiles/', import.meta.url),
    );
  const noticeIndex =
    options.noticeIndex ??
    JSON.parse(await readFile(join(noticeDirectory, 'index.json'), 'utf8'));
  const artifactDirectory = options.artifactDirectory ?? wheels;
  if (JSON.stringify(lock.info) !== JSON.stringify(artifactLock.abi)) {
    for (const [key, value] of Object.entries(artifactLock.abi))
      if (lock.info?.[key] !== value) throw new Error('Artifact ABI mismatch');
  }
  if (digest(JSON.stringify(noticeIndex)) !== artifactLock.notice_index_sha256)
    throw new Error('Notice index hash mismatch');
  const { readdir } = await import('node:fs/promises');
  const expected = artifactLock.artifacts.map((p) => p.file_name).sort();
  if (
    JSON.stringify((await readdir(artifactDirectory)).sort()) !==
    JSON.stringify(expected)
  )
    throw new Error('Artifact directory composition mismatch');
  for (const artifact of artifactLock.artifacts) {
    const pkg = lock.packages[artifact.name];
    if (
      !pkg ||
      ['version', 'file_name', 'sha256'].some((k) => pkg[k] !== artifact[k]) ||
      JSON.stringify(pkg.depends) !== JSON.stringify(artifact.depends)
    )
      throw new Error('Artifact lock mismatch');
    const bytes = await readFile(join(artifactDirectory, artifact.file_name));
    if (bytes.length !== artifact.bytes || digest(bytes) !== artifact.sha256)
      throw new Error('Artifact hash mismatch');
  }
  for (const notice of noticeIndex.notices) {
    if (
      !notice.file ||
      notice.file.split('/').some((p) => !p || p === '..' || p === '.') ||
      notice.file.includes('\\') ||
      notice.file.startsWith('/')
    )
      throw new Error('Unsafe notice path');
    const bytes = await readFile(join(noticeDirectory, notice.file));
    if (bytes.length !== notice.bytes || digest(bytes) !== notice.sha256)
      throw new Error('Notice hash mismatch');
    if (options.stage) {
      const target = join(
        options.stage,
        'licenses/python-profiles',
        notice.file,
      );
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, bytes);
    }
  }
  if (options.stage)
    await writeFile(
      join(options.stage, 'licenses/python-profiles/index.json'),
      JSON.stringify(noticeIndex) + '\n',
    );
  return { artifacts: artifactLock.artifacts, notices: noticeIndex.notices };
}

// Publish exact generated bytes and retain every prior Python manifest plus its assets.
// A deployment must carry the previous runtime directory into this build step.
export async function publishRuntimeManifests(stage, prior) {
  const { readdir } = await import('node:fs/promises');
  const missing = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  };
  await mkdir(join(stage, 'manifests'), { recursive: true });
  async function publish(directory, file) {
    const source = await missing(() => readFile(join(directory, file)));
    if (!source) return;
    const manifest = JSON.parse(source);
    if (!manifest.profile_id) return; // Prior ordinary Go builds need no retention.
    const { digest: identity, ...body } = manifest;
    if (
      !/^[a-f0-9]{64}$/.test(identity) ||
      digest(JSON.stringify(body)) !== identity ||
      !manifest.assets ||
      !Array.isArray(manifest.packages)
    )
      throw new Error('Invalid retained manifest');
    for (const asset of [
      ...Object.values(manifest.assets),
      ...manifest.packages,
    ]) {
      if (
        !asset ||
        typeof asset.file !== 'string' ||
        !/^(?:[\w.-]+-[a-f0-9]{16}\.[\w]+|[a-f0-9]{64}\/[A-Za-z0-9_.+-]+\.whl)$/.test(
          asset.file,
        ) ||
        !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        !Number.isSafeInteger(asset.bytes) ||
        asset.bytes < 0
      )
        throw new Error('Invalid retained asset');
      const bytes = await readFile(join(directory, asset.file));
      if (bytes.length !== asset.bytes || digest(bytes) !== asset.sha256)
        throw new Error('Corrupt retained asset');
      const target = join(stage, asset.file);
      const staged = await missing(() => readFile(target));
      if (
        staged &&
        (digest(staged) !== asset.sha256 || staged.length !== asset.bytes)
      )
        throw new Error('Retained asset collision');
      if (!staged) {
        await mkdir(join(target, '..'), { recursive: true });
        await writeFile(target, bytes);
      }
    }
    await writeFile(join(stage, 'manifests', identity + '.json'), source);
  }
  if (prior) {
    for (const profile of ['python-base', 'python-numpy', 'python-ml'])
      await publish(prior, profile + '.json');
    for (const file of (await missing(() =>
      readdir(join(prior, 'manifests')),
    )) ?? []) {
      if (!/^[a-f0-9]{64}\.json$/.test(file))
        throw new Error('Invalid retained manifest path');
      await publish(prior, 'manifests/' + file);
    }
  }
  for (const profile of ['python-base', 'python-numpy', 'python-ml'])
    await publish(stage, profile + '.json');
  const index = await missing(() =>
    readFile(join(stage, 'manifest.json'), 'utf8'),
  );
  if (index) {
    const { assets, digest: identity } = JSON.parse(index).go;
    if (digest(JSON.stringify({ assets })) !== identity)
      throw new Error('Invalid Go manifest');
    await writeFile(
      join(stage, 'manifests', identity + '.json'),
      JSON.stringify({ assets, digest: identity }) + '\n',
    );
  }
}
