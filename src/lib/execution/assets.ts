import type { ProgressSink, RuntimeKey } from './model';

// Only public, immutable runtime resources belong here. Room data is never cached.
type Asset = { file: string; sha256: string; bytes: number };
const hex = /^[a-f0-9]{64}$/;
const filename = /^[\w.-]+-[a-f0-9]{16}\.[\w]+$/;
const invalid = () => new Error('Invalid runtime manifest');
async function hash(bytes: ArrayBuffer) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
}
async function response(path: string, signal: AbortSignal) {
  const result = await fetch('/runtime/' + path, { signal, redirect: 'error' });
  if (!result.ok)
    throw Object.assign(new Error('Runtime resources are unavailable'), {
      status: result.status,
    });
  return result;
}
function descriptor(value: unknown): Asset {
  const asset = value as Asset | null;
  if (
    !asset ||
    !filename.test(asset.file) ||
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
): Promise<ArrayBuffer[]> {
  signal.throwIfAborted();
  onProgress({ phase: 'downloading', received: 0, expected: null });
  const index = await (await response('manifest.json', signal)).json();
  let entries: Asset[];
  if (key.language === 'python') {
    // The base profile is the only dependency-reviewed profile currently supported.
    if (index?.profiles?.['python-base'] !== 'python-base.json')
      throw invalid();
    const profile = await (await response('python-base.json', signal)).json();
    if (!profile || typeof profile !== 'object' || Array.isArray(profile))
      throw invalid();
    const { digest, ...body } = profile;
    if (
      !hex.test(digest) ||
      digest !==
        (await hash(new TextEncoder().encode(JSON.stringify(body)).buffer)) ||
      (key.digest && key.digest !== digest)
    )
      throw new Error('Runtime digest mismatch');
    if (
      profile.profile_id !== 'python-base' ||
      profile.python_version !== '3.14.2' ||
      profile.pyodide_version !== '314.0.8' ||
      !Array.isArray(profile.packages) ||
      profile.packages.length !== 0
    )
      throw invalid();
    const roles = ['worker', 'loader', 'module', 'wasm', 'library', 'lock'];
    if (!profile.assets || Object.keys(profile.assets).length !== roles.length)
      throw invalid();
    // This order is the sandbox protocol, while all filenames/hashes/sizes come from the manifest.
    entries = roles.map((role) => descriptor(profile.assets[role]));
  } else {
    const go = index?.go;
    if (!go || !go.assets || Object.keys(go.assets).length !== 3)
      throw invalid();
    if (
      !hex.test(go.digest) ||
      go.digest !==
        (await hash(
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
  const buffers: ArrayBuffer[] = [];
  for (const entry of entries) {
    signal.throwIfAborted();
    const result = await response(entry.file, signal);
    const reader = result.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          chunks.push(value);
          size += value.byteLength;
          received += value.byteLength;
          onProgress({ phase: 'downloading', received, expected });
          if (size > entry.bytes) throw new Error('Runtime digest mismatch');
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
    if (size !== entry.bytes || (await hash(bytes.buffer)) !== entry.sha256)
      throw new Error('Runtime digest mismatch');
    signal.throwIfAborted();
    buffers.push(bytes.buffer);
  }
  return buffers;
}
