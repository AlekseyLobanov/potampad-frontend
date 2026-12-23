import { ApiError } from '../api';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionController, type RunSnapshot } from './controller';
import type { ExecutionAPI } from './api';
import { RuntimePool } from './runtime';
import type { PreparedRun } from './sandbox';
import type { ExecutionPolicy } from './model';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const policy: ExecutionPolicy = {
  enabled_by_default: true,
  reviewer_can_toggle: true,
  allowed_languages: ['python', 'go'],
  execution_timeout_ms: 5000,
  runtime_load_timeout_ms: 60000,
  max_output_bytes: 65536,
  min_run_interval_ms: 1000,
  max_concurrent_runs: 1,
};
const snapshot: RunSnapshot = {
  source: 'print(1)',
  revision: 1,
  eventSeq: 2,
  language: 'python',
};
const permission = {
  run_id: 'accepted',
  revision: 1,
  language: 'python',
  deadline: '',
  finish_token: 'permission',
};

function setup() {
  const loading = deferred<PreparedRun>();
  const execute = vi.fn().mockResolvedValue({
    status: 'completed',
    stdout: '1\n',
    stderr: '',
    durationMs: 1,
  });
  const dispose = vi.fn();
  const mount = vi.fn().mockResolvedValue(undefined);
  const api = {
    start: vi.fn<ExecutionAPI['start']>().mockResolvedValue(permission),
    finish: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    setEnabled: vi.fn().mockResolvedValue(undefined),
    files: vi.fn().mockResolvedValue({ items: [] }),
    file: vi.fn(),
    preparation: vi.fn(),
  };
  let current = snapshot;
  const feedback = vi.fn();
  const controller = new ExecutionController({
    pool: new RuntimePool(() => loading.promise),
    signal: new AbortController().signal,
    api,
    clientID: 'owner-tab',
    context: () => ({ policy, language: current.language }),
    visibleSource: () => snapshot.source,
    flush: () => Promise.resolve(snapshot),
    confirmed: () => current,
    feedback,
  });
  return {
    controller,
    loading,
    api,
    execute,
    dispose,
    mount,
    feedback,
    change: (next: RunSnapshot) => {
      current = next;
    },
  };
}

describe('explicit execution', () => {
  it('uses the single confirmed source after authenticating the start', async () => {
    const run = setup();
    const action = run.controller.run();
    const duplicate = run.controller.run();
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await Promise.all([action, duplicate]);
    expect(run.api.start).toHaveBeenCalledOnce();
    expect(run.execute).toHaveBeenCalledExactlyOnceWith(snapshot.source, {
      maxOutputBytes: policy.max_output_bytes,
      executionTimeoutMs: policy.execution_timeout_ms,
    });
    expect(run.api.finish).toHaveBeenCalledOnce();
  });

  it('asks for a fresh click after the confirmed text changes during preparation', async () => {
    const run = setup();
    const action = run.controller.run();
    run.change({ ...snapshot, source: 'print(2)', revision: 2 });
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await action;
    expect(run.api.start).not.toHaveBeenCalled();
    expect(run.execute).not.toHaveBeenCalled();
  });

  it('invalidates preparation after a language change even if the original language returns', async () => {
    const run = setup();
    const action = run.controller.run();
    run.change({ ...snapshot, language: 'go' });
    run.controller.languageChanged();
    run.change(snapshot);
    run.controller.languageChanged();
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await action;
    expect(run.api.start).not.toHaveBeenCalled();
    expect(run.execute).not.toHaveBeenCalled();
  });

  it.each([999, 1000, 1300])(
    'applies the start window to permission received after %i ms',
    async (elapsed) => {
      const now = vi.spyOn(performance, 'now').mockReturnValue(2000);
      try {
        const run = setup();
        const reply = deferred<typeof permission>();
        run.api.start.mockReturnValue(reply.promise);
        const action = run.controller.run();
        run.loading.resolve({
          execute: run.execute,
          dispose: run.dispose,
          mount: run.mount,
        });
        await vi.waitFor(() => expect(run.api.start).toHaveBeenCalledOnce());

        now.mockReturnValue(2000 + elapsed);
        reply.resolve(permission);
        await action;

        expect(run.execute).toHaveBeenCalledTimes(elapsed < 1000 ? 1 : 0);
        expect(run.api.finish).toHaveBeenCalledTimes(elapsed < 1000 ? 1 : 0);
        expect(run.api.stop).not.toHaveBeenCalled();
        expect(run.dispose).toHaveBeenCalledOnce();
      } finally {
        now.mockRestore();
      }
    },
  );

  it('honors Stop while the initiating tab is waiting for its permission', async () => {
    const run = setup();
    const reply = deferred<typeof permission>();
    run.api.start.mockReturnValue(reply.promise);
    const action = run.controller.run();
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await vi.waitFor(() => expect(run.api.start).toHaveBeenCalledOnce());
    await run.controller.stop({
      run_id: permission.run_id,
      participant_id: 'owner',
      client_id: 'owner-tab',
      revision: 1,
      language: 'python',
      deadline: '',
    });
    expect(run.api.stop).not.toHaveBeenCalled();
    reply.resolve(permission);
    await action;
    expect(run.api.stop).toHaveBeenCalledExactlyOnceWith(
      permission.run_id,
      expect.any(AbortSignal),
      permission.finish_token,
    );
    expect(run.execute).not.toHaveBeenCalled();
    expect(run.api.finish).not.toHaveBeenCalled();
    expect(run.dispose).toHaveBeenCalledOnce();
  });

  it('cancels the local preparation when Stop is clicked during a peer run', async () => {
    const run = setup();
    const action = run.controller.run();
    await run.controller.stop({
      run_id: 'peer-run',
      participant_id: 'peer',
      client_id: 'peer-tab',
      revision: 1,
      language: 'python',
      deadline: '',
    });
    run.controller.terminal('peer-run');
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await action;
    expect(run.api.stop).not.toHaveBeenCalled();
    expect(run.api.start).not.toHaveBeenCalled();
    expect(run.execute).not.toHaveBeenCalled();
    expect(run.dispose).toHaveBeenCalledOnce();
  });

  it('ignores a start response when the journal already shows the run ended', async () => {
    const run = setup();
    const reply = deferred<typeof permission>();
    run.api.start.mockReturnValue(reply.promise);
    const action = run.controller.run();
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await vi.waitFor(() => expect(run.api.start).toHaveBeenCalledOnce());
    run.controller.terminal(permission.run_id);
    reply.resolve(permission);
    await action;
    expect(run.execute).not.toHaveBeenCalled();
    expect(run.api.finish).not.toHaveBeenCalled();
    expect(run.api.stop).not.toHaveBeenCalled();
    expect(run.dispose).toHaveBeenCalledOnce();
  });

  it('ignores a permission that arrives after the attempt was cancelled', async () => {
    const run = setup();
    const reply = deferred<typeof permission>();
    run.api.start.mockReturnValue(reply.promise);
    const action = run.controller.run();
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await vi.waitFor(() => expect(run.api.start).toHaveBeenCalledOnce());

    run.controller.cancel();
    const signal = run.api.start.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(true);
    expect(run.dispose).toHaveBeenCalled();
    reply.resolve(permission);
    await action;

    expect(run.execute).not.toHaveBeenCalled();
    expect(run.api.finish).not.toHaveBeenCalled();
    expect(run.api.stop).not.toHaveBeenCalled();
  });
});

const runtimeKey = {
  language: 'python' as const,
  digest: 'a'.repeat(64),
  generation: 9,
};
const preload = {
  preload_mode: 'parallel' as const,
  preload_timeout_ms: 10000,
  preload_retries: 2,
};
function preloading(mode: 'lazy' | 'parallel' | 'before_join') {
  const loading = deferred<PreparedRun>();
  const loader = vi.fn<ConstructorParameters<typeof RuntimePool>[0] & {}>(
    () => loading.promise,
  );
  const pool = new RuntimePool(loader);
  const lifetime = new AbortController();
  let document = snapshot;
  let enabled = true;
  let canRun = true;
  const execute = vi.fn().mockResolvedValue({
    status: 'completed',
    stdout: '',
    stderr: '',
    durationMs: 1,
  });
  const dispose = vi.fn();
  const mount = vi.fn().mockResolvedValue(undefined);
  const api = {
    start: vi.fn<ExecutionAPI['start']>().mockImplementation(async (snap) => ({
      ...permission,
      revision: snap.revision,
      manifest_digest: runtimeKey.digest,
    })),
    finish: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    setEnabled: vi.fn().mockResolvedValue(undefined),
    files: vi.fn().mockResolvedValue({ items: [] }),
    file: vi.fn(),
    preparation: vi.fn<ExecutionAPI['preparation']>().mockResolvedValue({
      runtime: {
        language: 'python',
        profile_id: 'python-base',
        manifest_digest: runtimeKey.digest,
        manifest_url: `/runtime/manifests/${runtimeKey.digest}.json`,
        download_bytes: 10,
      },
      prelude: '',
      postlude: '',
    }),
  };
  const flush = vi.fn(async () => document);
  const feedback = vi.fn();
  const controller = new ExecutionController({
    pool,
    signal: lifetime.signal,
    api,
    clientID: 'owner-tab',
    context: () =>
      enabled ? { policy, language: document.language, canRun } : undefined,
    visibleSource: () => document.source,
    flush,
    confirmed: () => document,
    feedback,
  });
  const supplied = { ...preload, preload_mode: mode };
  return {
    controller,
    pool,
    loader,
    loading,
    execute,
    dispose,
    mount,
    api,
    flush,
    feedback,
    lifetime,
    supplied,
    ready: () =>
      loading.resolve({ execute, dispose, mount, supportsPythonBlocks: true }),
    change: (next: RunSnapshot) => {
      document = next;
    },
    disable: () => {
      enabled = false;
    },
    block: () => {
      canRun = false;
    },
  };
}

describe('run-during-preload', () => {
  it('lazy makes zero loads until Run', async () => {
    const run = preloading('lazy');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    expect(run.loader).not.toHaveBeenCalled();
    const action = run.controller.run();
    expect(run.loader).toHaveBeenCalledOnce();
    expect(run.api.start).not.toHaveBeenCalled();
    run.ready();
    await action;
    run.controller.cancel();
  });
  it('parallel warms once on bootstrap and Run waits on the same preparation', async () => {
    const run = preloading('parallel');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    expect(run.loader).toHaveBeenCalledOnce();
    const action = run.controller.run();
    expect(run.loader).toHaveBeenCalledOnce();
    expect(run.api.start).not.toHaveBeenCalled();
    run.ready();
    await action;
    expect(run.api.start).toHaveBeenCalledOnce();
    expect(run.api.start.mock.calls[0]?.[0]).toMatchObject({
      manifest_digest: runtimeKey.digest,
    });
    run.controller.cancel();
  });
  it('before_join attaches the clicked entry promise using the exact generation', async () => {
    const run = preloading('before_join');
    run.pool.warm(runtimeKey, run.supplied, () => undefined);
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    const action = run.controller.run();
    expect(run.loader).toHaveBeenCalledOnce();
    expect(run.api.start).not.toHaveBeenCalled();
    run.ready();
    await action;
    run.controller.cancel();
  });
  it('before_join without an entry click starts only on Run', async () => {
    const run = preloading('before_join');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    expect(run.loader).not.toHaveBeenCalled();
    const action = run.controller.run();
    expect(run.loader).toHaveBeenCalledOnce();
    run.ready();
    await action;
    run.controller.cancel();
  });
  it('takes the current edited source and synchronizes only after RuntimeReady', async () => {
    const run = preloading('parallel');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    const action = run.controller.run();
    expect(run.flush).not.toHaveBeenCalled();
    run.change({ ...snapshot, source: 'print(42)', revision: 3 });
    run.ready();
    await action;
    expect(run.execute).toHaveBeenCalledExactlyOnceWith(
      'print(42)',
      expect.any(Object),
    );
    run.controller.cancel();
  });
  it.each(['stop', 'close'] as const)(
    '%s cancels pending before permission',
    async (kind) => {
      const run = preloading('parallel');
      run.controller.prepareAfterEntry(runtimeKey, run.supplied);
      const action = run.controller.run();
      if (kind === 'stop') await run.controller.stop();
      else run.lifetime.abort();
      run.ready();
      await action;
      expect(run.api.start).not.toHaveBeenCalled();
      expect(run.execute).not.toHaveBeenCalled();
      expect(run.dispose).toHaveBeenCalledOnce();
    },
  );
  it('rechecks execution eligibility after RuntimeReady', async () => {
    const run = preloading('parallel');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    const action = run.controller.run();
    run.disable();
    run.ready();
    await action;
    expect(run.api.start).not.toHaveBeenCalled();
    run.controller.cancel();
  });
  it('changed digest cancels pending and cannot start its old permission', async () => {
    const run = preloading('parallel');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    const action = run.controller.run();
    run.controller.prepareAfterEntry(
      { ...runtimeKey, digest: 'b'.repeat(64) },
      { ...run.supplied, preload_mode: 'lazy' },
    );
    run.ready();
    await action;
    expect(run.api.start).not.toHaveBeenCalled();
    run.controller.cancel();
  });
});

describe('authorized runtime preparation', () => {
  it('refuses changed authorized digest with no permission or fallback', async () => {
    const run = preloading('lazy');
    const dto = await run.api.preparation(new AbortController().signal);
    run.api.preparation.mockResolvedValue({
      ...dto,
      runtime: { ...dto.runtime, manifest_digest: 'b'.repeat(64) },
    });
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    const action = run.controller.run();
    run.ready();
    await action;
    expect(run.api.start).not.toHaveBeenCalled();
    expect(run.execute).not.toHaveBeenCalled();
    run.controller.cancel();
  });
  it.each(['prelude', 'postlude'] as const)(
    'passes private %s only to the authorized execution and keeps the editor snapshot clean',
    async (block) => {
      const run = preloading('lazy');
      const dto = await run.api.preparation(new AbortController().signal);
      run.api.preparation.mockResolvedValue({
        ...dto,
        [block]: 'print("private")',
      });
      run.controller.prepareAfterEntry(runtimeKey, run.supplied);
      const action = run.controller.run();
      run.ready();
      await action;
      expect(run.api.start).toHaveBeenCalledExactlyOnceWith(
        { ...snapshot, manifest_digest: runtimeKey.digest },
        expect.any(AbortSignal),
      );
      expect(run.execute).toHaveBeenCalledExactlyOnceWith(
        {
          prelude: '',
          postlude: '',
          [block]: 'print("private")',
          source: snapshot.source,
        },
        {
          maxOutputBytes: policy.max_output_bytes,
          executionTimeoutMs: policy.execution_timeout_ms,
        },
      );
      expect(JSON.stringify(run.api.finish.mock.calls)).not.toContain(
        'private',
      );
      expect(JSON.stringify(run.feedback.mock.calls)).not.toContain('private');
      run.controller.cancel();
    },
  );
  it('refuses private blocks on a retained Worker before requesting Run permission', async () => {
    const run = preloading('lazy');
    const dto = await run.api.preparation(new AbortController().signal);
    run.api.preparation.mockResolvedValue({
      ...dto,
      prelude: 'print("private")',
    });
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    const action = run.controller.run();
    run.loading.resolve({
      execute: run.execute,
      dispose: run.dispose,
      mount: run.mount,
    });
    await action;
    expect(run.api.start).not.toHaveBeenCalled();
    expect(run.execute).not.toHaveBeenCalled();
    run.controller.cancel();
  });
  it('does not request private preparation during public parallel warming', () => {
    const run = preloading('parallel');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    expect(run.api.preparation).not.toHaveBeenCalled();
    run.controller.cancel();
    run.ready();
  });
  it('rejects permission for a different prepared digest', async () => {
    const run = preloading('lazy');
    run.api.start.mockResolvedValue({
      ...permission,
      manifest_digest: 'b'.repeat(64),
    });
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    const action = run.controller.run();
    run.ready();
    await action;
    expect(run.execute).not.toHaveBeenCalled();
    run.controller.cancel();
  });
  it('lazy loads only on first Run then warms and consumes a clean Worker', async () => {
    const run = preloading('lazy');
    const fresh = deferred<PreparedRun>();
    const freshExecute = vi.fn().mockResolvedValue({
      status: 'completed',
      stdout: '',
      stderr: '',
      durationMs: 1,
    });
    run.loader
      .mockReturnValueOnce(run.loading.promise)
      .mockReturnValueOnce(fresh.promise);
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    expect(run.loader).not.toHaveBeenCalled();
    const action = run.controller.run();
    expect(run.loader).toHaveBeenCalledOnce();
    run.ready();
    await action;
    expect(run.loader).toHaveBeenCalledTimes(2);
    fresh.resolve({
      execute: freshExecute,
      dispose: vi.fn(),
      mount: vi.fn().mockResolvedValue(undefined),
    });
    const permissionReply =
      deferred<Awaited<ReturnType<ExecutionAPI['start']>>>();
    run.api.start.mockReturnValueOnce(permissionReply.promise);
    const next = run.controller.run();
    await vi.waitFor(() => expect(run.api.start).toHaveBeenCalledTimes(2));
    expect(run.loader).toHaveBeenCalledTimes(2);
    permissionReply.resolve({
      ...permission,
      manifest_digest: runtimeKey.digest,
    });
    await next;
    expect(run.execute).toHaveBeenCalledOnce();
    expect(freshExecute).toHaveBeenCalledOnce();
    expect(run.loader).toHaveBeenCalledTimes(3);
    run.controller.cancel();
  });
  it.each(['parallel', 'before_join'] as const)(
    '%s warms a fresh Worker after Run',
    async (mode) => {
      const run = preloading(mode);
      run.controller.prepareAfterEntry(runtimeKey, run.supplied);
      const action = run.controller.run();
      run.ready();
      await action;
      expect(run.loader).toHaveBeenCalledTimes(2);
      run.controller.cancel();
    },
  );
});

describe('attempt policy', () => {
  it.each(['lazy', 'before_join'] as const)(
    '%s Run uses runtime load timeout without mutating supplied preload policy',
    async (mode) => {
      vi.useFakeTimers();
      const run = preloading(mode);
      try {
        run.controller.prepareAfterEntry(runtimeKey, run.supplied);
        const action = run.controller.run();
        await vi.advanceTimersByTimeAsync(10000);
        expect(run.feedback).not.toHaveBeenLastCalledWith(
          false,
          expect.any(String),
        );
        await vi.advanceTimersByTimeAsync(50000);
        await action;
        expect(run.api.start).not.toHaveBeenCalled();
        expect(run.feedback).toHaveBeenLastCalledWith(
          false,
          expect.stringContaining('timed out'),
        );
        expect(run.supplied).toEqual({
          preload_mode: mode,
          preload_timeout_ms: 10000,
          preload_retries: 2,
        });
      } finally {
        run.controller.cancel();
        vi.useRealTimers();
      }
    },
  );
  it('parallel pending keeps preload timeout when Run attaches', async () => {
    vi.useFakeTimers();
    const run = preloading('parallel');
    try {
      run.controller.prepareAfterEntry(runtimeKey, run.supplied);
      const action = run.controller.run();
      await vi.advanceTimersByTimeAsync(10000);
      await action;
      expect(run.feedback).toHaveBeenLastCalledWith(
        false,
        expect.stringContaining('timed out'),
      );
      expect(run.api.start).not.toHaveBeenCalled();
    } finally {
      run.controller.cancel();
      vi.useRealTimers();
    }
  });
  it.each(['lazy', 'before_join'] as const)(
    '%s Run does not automatically retry transient errors',
    async (mode) => {
      vi.useFakeTimers();
      const run = preloading(mode);
      try {
        run.loader.mockRejectedValueOnce(new TypeError('Network unavailable'));
        run.controller.prepareAfterEntry(runtimeKey, run.supplied);
        await run.controller.run();
        await vi.advanceTimersByTimeAsync(5000);
        expect(run.loader).toHaveBeenCalledOnce();
        expect(run.api.start).not.toHaveBeenCalled();
      } finally {
        run.controller.cancel();
        vi.useRealTimers();
      }
    },
  );
  it('parallel retries transient errors then Run shares recovery', async () => {
    vi.useFakeTimers();
    const run = preloading('parallel');
    try {
      run.loader.mockRejectedValueOnce(new TypeError('Network unavailable'));
      run.controller.prepareAfterEntry(runtimeKey, run.supplied);
      const action = run.controller.run();
      await vi.advanceTimersByTimeAsync(1000);
      expect(run.loader).toHaveBeenCalledTimes(2);
      run.ready();
      await action;
      expect(run.api.start).toHaveBeenCalledOnce();
    } finally {
      run.controller.cancel();
      vi.useRealTimers();
    }
  });
  it.each([
    new Error('Integrity mismatch'),
    Object.assign(new Error('Missing asset'), { status: 404 }),
    new DOMException('Aborted', 'AbortError'),
  ])(
    'parallel does not automatically retry permanent failure: %s',
    async (failure) => {
      vi.useFakeTimers();
      const run = preloading('parallel');
      try {
        run.loader.mockRejectedValueOnce(failure);
        run.controller.prepareAfterEntry(runtimeKey, run.supplied);
        await run.controller.run();
        await vi.advanceTimersByTimeAsync(5000);
        expect(run.loader).toHaveBeenCalledOnce();
        expect(run.api.start).not.toHaveBeenCalled();
      } finally {
        run.controller.cancel();
        vi.useRealTimers();
      }
    },
  );
  it('explicit Retry can prepare after a failed attempt', async () => {
    const run = preloading('lazy');
    run.loader.mockRejectedValueOnce(new Error('Unavailable'));
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    await run.controller.run();
    expect(run.api.start).not.toHaveBeenCalled();
    const retry = run.controller.run();
    run.ready();
    await retry;
    expect(run.api.start).toHaveBeenCalledOnce();
    run.controller.cancel();
  });
});

describe('runtime reference reconciliation', () => {
  it('resolves authorized reference lazily when runtime metadata is required but absent', async () => {
    const run = preloading('lazy');
    run.controller.requireRuntimeAfterEntry(9, run.supplied);
    expect(run.api.preparation).not.toHaveBeenCalled();
    expect(run.loader).not.toHaveBeenCalled();
    const action = run.controller.run();
    await vi.waitFor(() => expect(run.loader).toHaveBeenCalledOnce());
    run.ready();
    await action;
    expect(run.api.start.mock.calls[0]?.[0]).toMatchObject({
      manifest_digest: runtimeKey.digest,
    });
    run.controller.cancel();
  });
  it('re-resolves a changed typed language instead of silently using legacy runtime', async () => {
    const run = preloading('lazy');
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    run.controller.languageChanged();
    run.change({ ...snapshot, language: 'go' });
    const dto = await run.api.preparation(new AbortController().signal);
    run.api.preparation.mockResolvedValue({
      ...dto,
      runtime: { ...dto.runtime, language: 'go', profile_id: null },
    });
    run.api.start.mockResolvedValue({
      ...permission,
      language: 'go',
      manifest_digest: runtimeKey.digest,
    });
    const action = run.controller.run();
    await vi.waitFor(() => expect(run.loader).toHaveBeenCalledOnce());
    run.ready();
    await action;
    expect(run.execute).toHaveBeenCalledOnce();
    expect(run.loader.mock.calls[0]?.[0]).toMatchObject({
      language: 'go',
      digest: runtimeKey.digest,
      generation: 9,
    });
    run.controller.cancel();
  });
});

it('parallel shares one cancellable authorized resolution with Run after entry', async () => {
  const run = preloading('parallel');
  const dto = await run.api.preparation(new AbortController().signal);
  run.api.preparation.mockClear();
  const resolution = deferred<typeof dto>();
  run.api.preparation.mockReturnValue(resolution.promise);
  run.controller.requireRuntimeAfterEntry(9, run.supplied, 'python');
  expect(run.api.preparation).toHaveBeenCalledOnce();
  const action = run.controller.run();
  expect(run.api.preparation).toHaveBeenCalledOnce();
  expect(run.api.start).not.toHaveBeenCalled();
  resolution.resolve(dto);
  await vi.waitFor(() => expect(run.loader).toHaveBeenCalledOnce());
  run.ready();
  await action;
  expect(run.api.start).toHaveBeenCalledOnce();
  run.controller.cancel();
});

it('language change replaces an unresolved lazy reference before Run', async () => {
  const run = preloading('lazy');
  run.controller.requireRuntimeAfterEntry(9, run.supplied, 'python');
  run.change({ ...snapshot, language: 'go' });
  run.controller.languageChanged('go');
  const dto = await run.api.preparation(new AbortController().signal);
  run.api.preparation.mockResolvedValue({
    ...dto,
    runtime: { ...dto.runtime, language: 'go', profile_id: null },
  });
  run.api.start.mockResolvedValue({
    ...permission,
    language: 'go',
    manifest_digest: runtimeKey.digest,
  });
  const action = run.controller.run();
  await vi.waitFor(() => expect(run.loader).toHaveBeenCalledOnce());
  run.ready();
  await action;
  expect(run.execute).toHaveBeenCalledOnce();
  run.controller.cancel();
});

it('Stop interrupts an unresolved authorized request even if the transport never settles', async () => {
  const run = preloading('parallel');
  run.api.preparation.mockReturnValue(new Promise(() => undefined));
  run.controller.requireRuntimeAfterEntry(9, run.supplied, 'python');
  const action = run.controller.run();
  await run.controller.stop();
  await action;
  expect(run.api.start).not.toHaveBeenCalled();
  expect(run.loader).not.toHaveBeenCalled();
});

it('rechecks canRun after preparation before requesting permission', async () => {
  const run = preloading('parallel');
  run.controller.prepareAfterEntry(runtimeKey, run.supplied);
  const action = run.controller.run();
  run.block();
  run.ready();
  await action;
  expect(run.api.start).not.toHaveBeenCalled();
  run.controller.cancel();
});

it('bounds authorized preparation after RuntimeReady and leaves Retry available', async () => {
  vi.useFakeTimers();
  const run = preloading('lazy');
  let action: Promise<void> | undefined;
  try {
    run.api.preparation.mockReturnValue(new Promise(() => undefined));
    run.controller.prepareAfterEntry(runtimeKey, run.supplied);
    action = run.controller.run();
    run.ready();
    await vi.advanceTimersByTimeAsync(60000);
    expect(run.feedback).toHaveBeenLastCalledWith(
      false,
      expect.stringContaining('timed out'),
    );
    expect(run.api.start).not.toHaveBeenCalled();
  } finally {
    run.controller.cancel();
    await action;
    vi.useRealTimers();
  }
});

it('an authoritative key cancels an older unresolved reference before it can warm', async () => {
  const run = preloading('parallel');
  const dto = await run.api.preparation(new AbortController().signal);
  const resolution = deferred<typeof dto>();
  run.api.preparation.mockReturnValue(resolution.promise);
  run.controller.requireRuntimeAfterEntry(9, run.supplied, 'python');
  run.controller.prepareAfterEntry(
    { ...runtimeKey, digest: 'b'.repeat(64) },
    { ...run.supplied, preload_mode: 'lazy' },
  );
  resolution.resolve(dto);
  await Promise.resolve();
  await Promise.resolve();
  expect(run.loader).not.toHaveBeenCalled();
  run.controller.cancel();
});

it.each([undefined, null])(
  'modern ordinary v2 with advertised catalog and runtime %s resolves canonical identity without legacy loading',
  async (reference) => {
    const run = preloading('lazy');
    run.controller.configureAfterEntry({
      protocolVersion: 2,
      hasRuntimeCatalog: true,
      reference,
      policy: run.supplied,
      generation: 9,
      language: 'python',
    });
    const action = run.controller.run();
    await vi.waitFor(() => expect(run.loader).toHaveBeenCalledOnce());
    expect(run.loader.mock.calls[0]?.[0]).toEqual({
      language: 'python',
      digest: 'a'.repeat(64),
      generation: 9,
    });
    run.ready();
    await action;
    expect(run.api.start.mock.calls[0]?.[0]).toHaveProperty(
      'manifest_digest',
      'a'.repeat(64),
    );
    run.controller.cancel();
  },
);

it('missing supplied policy in a modern room cannot fall through to legacy loading', async () => {
  const run = preloading('lazy');
  run.controller.configureAfterEntry({
    protocolVersion: 2,
    hasRuntimeCatalog: true,
    reference: undefined,
    generation: 9,
    language: 'python',
  });
  const action = run.controller.run();
  run.ready();
  await action;
  expect(run.loader).not.toHaveBeenCalled();
  expect(run.api.start).not.toHaveBeenCalled();
  run.controller.cancel();
});

it('410 during pending Run permission cancels runtime, reports terminal access, and prevents another Run', async () => {
  const run = setup();
  const closed = vi.fn();
  // Use the real runtime/controller; only the network permission boundary fails.
  const pool = new RuntimePool(async () => ({
    execute: run.execute,
    dispose: run.dispose,
    mount: run.mount,
  }));
  const controller = new ExecutionController({
    pool,
    signal: new AbortController().signal,
    api: {
      ...run.api,
      start: vi
        .fn()
        .mockRejectedValue(new ApiError(410, 'room_closed', 'Room is closed')),
    },
    clientID: 'owner-tab',
    context: () => ({ policy, language: 'python' }),
    visibleSource: () => snapshot.source,
    flush: async () => snapshot,
    confirmed: () => snapshot,
    feedback: run.feedback,
    onRoomClosed: closed,
  });
  await controller.run();
  expect(closed).toHaveBeenCalledOnce();
  expect(run.dispose).toHaveBeenCalled();
  expect(run.execute).not.toHaveBeenCalled();
  await controller.run();
  expect(closed).toHaveBeenCalledOnce();
});

it('M4 mount acknowledgement gates permission even after public Ready', async () => {
  const run = preloading('lazy');
  const mounted = deferred<void>();
  run.mount.mockReturnValue(mounted.promise);
  run.controller.prepareAfterEntry(runtimeKey, run.supplied);
  const action = run.controller.run();
  run.ready();
  await vi.waitFor(() => expect(run.mount).toHaveBeenCalledOnce());
  expect(run.api.start).not.toHaveBeenCalled();
  mounted.resolve();
  await action;
  expect(run.api.start).toHaveBeenCalledOnce();
  run.controller.cancel();
});
it('M4 Stop during mounting rejects late acknowledgement without permission', async () => {
  const run = preloading('lazy');
  const mounted = deferred<void>();
  run.mount.mockReturnValue(mounted.promise);
  run.controller.prepareAfterEntry(runtimeKey, run.supplied);
  const action = run.controller.run();
  run.ready();
  await vi.waitFor(() => expect(run.mount).toHaveBeenCalledOnce());
  await run.controller.stop();
  mounted.resolve();
  await action;
  expect(run.api.start).not.toHaveBeenCalled();
  expect(run.dispose).toHaveBeenCalled();
});
it('M4 corrupt private bytes prevent permission and never enter feedback', async () => {
  const run = preloading('lazy');
  run.api.files.mockResolvedValue({
    items: [
      {
        name: 'secret.csv',
        size_bytes: 1,
        sha256: '0'.repeat(64),
        version: 'v1',
      },
    ],
  });
  run.api.file.mockResolvedValue(new Response('x'));
  run.controller.prepareAfterEntry(runtimeKey, run.supplied);
  const action = run.controller.run();
  run.ready();
  await action;
  expect(run.api.start).not.toHaveBeenCalled();
  expect(JSON.stringify(run.feedback.mock.calls)).not.toContain('secret.csv');
  run.controller.cancel();
});
it('M4 terminal access during private list loading cancels preparation and blocks later Run', async () => {
  const run = preloading('lazy');
  run.api.files.mockRejectedValue(
    new ApiError(410, 'room_closed', 'private-details'),
  );
  run.controller.prepareAfterEntry(runtimeKey, run.supplied);
  const action = run.controller.run();
  run.ready();
  await action;
  await run.controller.run();
  expect(run.api.start).not.toHaveBeenCalled();
  expect(run.execute).not.toHaveBeenCalled();
  expect(run.api.files).toHaveBeenCalledOnce();
  expect(run.dispose).toHaveBeenCalled();
});
it('M4 Stop clears page-owned private originals while the interrupted Worker is disposed', async () => {
  const run = preloading('lazy');
  run.api.files.mockResolvedValue({
    items: [
      {
        name: 'train.csv',
        size_bytes: 8,
        sha256:
          '0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5',
        version: 'v1',
      },
    ],
  });
  run.api.file.mockImplementation(async () => new Response('original'));
  const execution = deferred<{
    status: string;
    stdout: string;
    stderr: string;
    durationMs: number;
  }>();
  run.execute.mockReturnValueOnce(execution.promise);
  run.controller.prepareAfterEntry(runtimeKey, run.supplied);
  const action = run.controller.run();
  run.ready();
  await vi.waitFor(() => expect(run.execute).toHaveBeenCalledOnce());
  await run.controller.stop();
  run.controller.terminal('accepted');
  execution.resolve({
    status: 'interrupted',
    stdout: '',
    stderr: '',
    durationMs: 1,
  });
  await action;
  await run.controller.run();
  expect(run.api.file).toHaveBeenCalledTimes(2);
  run.controller.cancel();
});
it('M4 changed authoritative runtime refuses this Run and resolves its new digest on the next explicit click', async () => {
  const run = preloading('lazy');
  const dto = await run.api.preparation(new AbortController().signal);
  run.api.preparation.mockResolvedValue({
    ...dto,
    runtime: {
      ...dto.runtime,
      manifest_digest: 'b'.repeat(64),
      manifest_url: `/runtime/manifests/${'b'.repeat(64)}.json`,
    },
  });
  run.api.start.mockImplementation(async (snap) => ({
    ...permission,
    revision: snap.revision,
    manifest_digest: snap.manifest_digest,
  }));
  run.controller.prepareAfterEntry(runtimeKey, run.supplied);
  const first = run.controller.run();
  run.ready();
  await first;
  expect(run.api.start).not.toHaveBeenCalled();
  await run.controller.run();
  expect(run.api.start).toHaveBeenCalledOnce();
  expect(run.api.start.mock.calls[0]?.[0].manifest_digest).toBe('b'.repeat(64));
  expect(run.loader.mock.calls[1]?.[0]).toMatchObject({
    ...runtimeKey,
    digest: 'b'.repeat(64),
  });
  run.controller.cancel();
});
