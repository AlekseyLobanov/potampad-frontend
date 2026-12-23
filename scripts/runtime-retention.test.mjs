const { test } = await import(process.env.VITEST ? 'vitest' : 'node:test');
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as producer from './runtime-profiles.mjs';
const hash = (data) => createHash('sha256').update(data).digest('hex');
test('publishes immutable current manifests and retains prior Python bytes at their exact URLs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runtime-retention-'));
  try {
    const prior = join(dir, 'prior'),
      stage = join(dir, 'stage');
    await mkdir(prior);
    await mkdir(stage);
    async function profile(where, code) {
      const file = `worker-${hash(code).slice(0, 16)}.js`;
      await writeFile(join(where, file), code);
      const body = {
        profile_id: 'python-base',
        python_version: '3.14.2',
        pyodide_version: '314.0.8',
        assets: { worker: { file, sha256: hash(code), bytes: code.length } },
        packages: [],
      };
      const manifest = { ...body, digest: hash(JSON.stringify(body)) };
      await writeFile(
        join(where, 'python-base.json'),
        JSON.stringify(manifest) + '\n',
      );
      return manifest;
    }
    const old = await profile(prior, 'old-code'),
      current = await profile(stage, 'new-code');
    await producer.publishRuntimeManifests(stage, prior);
    assert.deepEqual(
      JSON.parse(
        await readFile(join(stage, `manifests/${old.digest}.json`), 'utf8'),
      ),
      old,
    );
    assert.equal(
      await readFile(join(stage, old.assets.worker.file), 'utf8'),
      'old-code',
    );
    assert.deepEqual(
      JSON.parse(
        await readFile(join(stage, `manifests/${current.digest}.json`), 'utf8'),
      ),
      current,
    );
    const next = join(dir, 'next');
    await mkdir(next);
    await profile(next, 'third-code');
    await producer.publishRuntimeManifests(next, stage);
    assert.equal(
      await readFile(join(next, old.assets.worker.file), 'utf8'),
      'old-code',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('corrupt retained bytes fail the build instead of silently substituting a current profile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runtime-corrupt-'));
  try {
    const prior = join(dir, 'prior'),
      stage = join(dir, 'stage');
    await mkdir(prior);
    await mkdir(stage);
    const body = {
      profile_id: 'python-base',
      assets: {
        worker: {
          file: 'worker-0123456789abcdef.js',
          sha256: hash('original'),
          bytes: 8,
        },
      },
      packages: [],
    };
    await writeFile(
      join(prior, 'python-base.json'),
      JSON.stringify({ ...body, digest: hash(JSON.stringify(body)) }),
    );
    await writeFile(join(prior, 'worker-0123456789abcdef.js'), 'corrupt');
    await assert.rejects(() => producer.publishRuntimeManifests(stage, prior));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
