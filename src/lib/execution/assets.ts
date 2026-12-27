import { httpStreamingSHA256, sha256 } from './hash';
import type { ProgressSink, RuntimeKey } from './model';
import approved from '../../../runtime/python/artifacts.json';
import profiles from '../../../runtime/python/profiles.json';
export type PackageAsset = { name: string; version: string; file: string };
export type RuntimeAssets = ArrayBuffer[] & { packages?: PackageAsset[] };
const originals = new Map<string, RuntimeAssets>();
const resourceBytes = new Map<string, ArrayBuffer>();

// Only public, immutable runtime resources belong here. Room data is never cached.
type Asset = { file: string; sha256: string; bytes: number };
const hex = /^[a-f0-9]{64}$/;
const filename = /^[\w.-]+-[a-f0-9]{16}\.[\w]+$/;
const invalid = () => new Error('Invalid runtime manifest');
async function response(path: string, signal: AbortSignal) {
  const result = await fetch('/runtime/' + path, { signal, redirect: 'error' });
  if (!result.ok)
    throw Object.assign(new Error('Runtime resources are unavailable'), {
      status: result.status,
    });
  return result;
}
function descriptor(value: unknown, wheel = false): Asset {
  const asset = value as Asset | null;
  if (
    !asset ||
    !(
      typeof asset.file === 'string' &&
      (wheel
        ? /^[a-f0-9]{64}\/[a-zA-Z0-9_.+-]+\.whl$/.test(asset.file)
        : filename.test(asset.file))
    ) ||
    !hex.test(asset.sha256) ||
    !Number.isSafeInteger(asset.bytes) ||
    asset.bytes < 0
  )
    throw invalid();
  return asset;
}

export async function assets(
  key: RuntimeKey,
  signal: AbortSignal,
  onProgress: ProgressSink,
): Promise<RuntimeAssets> {
  signal.throwIfAborted();
  onProgress({ phase: 'downloading', received: 0, expected: null });
  const cacheKey = key.language + ':' + key.digest;
  const copy = (buffers: RuntimeAssets): RuntimeAssets => {
    const result: RuntimeAssets = buffers.map((bytes) => bytes.slice(0));
    if (buffers.packages)
      result.packages = buffers.packages.map((pkg) => ({ ...pkg }));
    return result;
  };
  const cached = key.digest && originals.get(cacheKey);
  if (cached) return copy(cached);
  if (key.digest && !hex.test(key.digest)) throw invalid();
  const index = key.digest
    ? undefined
    : await (await response('manifest.json', signal)).json();
  let entries: Asset[];
  let packages: PackageAsset[] = [];
  if (key.language === 'python') {
    if (!key.digest && index?.profiles?.['python-base'] !== 'python-base.json')
      throw invalid();
    const profile = await (
      await response(
        key.digest ? `manifests/${key.digest}.json` : 'python-base.json',
        signal,
      )
    ).json();
    if (!profile || typeof profile !== 'object' || Array.isArray(profile))
      throw invalid();
    const { digest, ...body } = profile;
    if (
      !hex.test(digest) ||
      digest !==
        (await sha256(new TextEncoder().encode(JSON.stringify(body)).buffer)) ||
      (key.digest && key.digest !== digest)
    )
      throw new Error('Runtime digest mismatch');
    const config =
      profiles.profiles[profile.profile_id as keyof typeof profiles.profiles];
    if (
      !config ||
      !Object.prototype.hasOwnProperty.call(
        profiles.profiles,
        profile.profile_id,
      ) ||
      profile.python_version !== profiles.python_version ||
      profile.pyodide_version !== profiles.pyodide_version ||
      !Array.isArray(profile.packages) ||
      profile.packages.length !== Object.keys(config.packages).length
    )
      throw invalid();
    const seen = new Set<string>();
    for (const pkg of profile.packages) {
      const artifact = approved.artifacts.find(
        (item) => item.name === pkg?.name,
      );
      if (
        !artifact ||
        seen.has(pkg.name) ||
        !Object.prototype.hasOwnProperty.call(config.packages, pkg.name) ||
        pkg.version !== artifact.version ||
        pkg.sha256 !== artifact.sha256 ||
        pkg.bytes !== artifact.bytes ||
        pkg.file !== `${artifact.sha256}/${artifact.file_name}` ||
        artifact.depends.some(
          (name) =>
            !profile.packages.some((item: PackageAsset) => item.name === name),
        )
      )
        throw invalid();
      seen.add(pkg.name);
    }
    const roles = ['worker', 'loader', 'module', 'wasm', 'library', 'lock'];
    if (!profile.assets || Object.keys(profile.assets).length !== roles.length)
      throw invalid();
    entries = roles.map((role) => descriptor(profile.assets[role]));
    entries.push(
      ...profile.packages.map((pkg: unknown) => descriptor(pkg, true)),
    );
    packages = profile.packages.map(
      ({ name, version, file }: PackageAsset) => ({ name, version, file }),
    );
  } else {
    const go = key.digest
      ? await (await response(`manifests/${key.digest}.json`, signal)).json()
      : index?.go;
    if (!go || !go.assets || Object.keys(go.assets).length !== 3)
      throw invalid();
    if (
      !hex.test(go.digest) ||
      go.digest !==
        (await sha256(
          new TextEncoder().encode(JSON.stringify({ assets: go.assets }))
            .buffer,
        )) ||
      (key.digest && key.digest !== go.digest)
    )
      throw new Error('Runtime digest mismatch');
    entries = ['worker', 'loader', 'wasm'].map((role) =>
      descriptor(go.assets[role]),
    );
  }
  const expected = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  let received = 0;
  onProgress({ phase: 'downloading', received, expected });
  const buffers: RuntimeAssets = [];
  for (const entry of entries) {
    signal.throwIfAborted();
    const identity = entry.file + ':' + entry.sha256 + ':' + entry.bytes;
    const cachedBytes = resourceBytes.get(identity);
    if (cachedBytes) {
      buffers.push(cachedBytes);
      received += entry.bytes;
      onProgress({ phase: 'downloading', received, expected });
      continue;
    }
    const result = await response(entry.file, signal);
    const reader = result.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let hasher: Awaited<ReturnType<typeof httpStreamingSHA256>>;
    try {
      if (reader) {
        hasher = await httpStreamingSHA256();
        signal.throwIfAborted();
        for (;;) {
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          chunks.push(value);
          size += value.byteLength;
          received += value.byteLength;
          onProgress({ phase: 'downloading', received, expected });
          if (size > entry.bytes) throw new Error('Runtime digest mismatch');
          hasher?.update(value);
        }
      } else {
        const bytes = new Uint8Array(await result.arrayBuffer());
        chunks.push(bytes);
        size = bytes.byteLength;
        received += size;
        onProgress({ phase: 'downloading', received, expected });
      }
    } catch (error) {
      await reader?.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader?.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (
      size !== entry.bytes ||
      (hasher ? hasher.digest() : await sha256(bytes.buffer)) !== entry.sha256
    )
      throw new Error('Runtime digest mismatch');
    signal.throwIfAborted();
    resourceBytes.set(identity, bytes.buffer);
    buffers.push(bytes.buffer);
  }
  if (packages.length) buffers.packages = packages;
  signal.throwIfAborted();
  if (key.digest) originals.set(cacheKey, buffers);
  return copy(buffers);
}
