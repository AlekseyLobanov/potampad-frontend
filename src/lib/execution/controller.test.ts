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
  const api = {
    start: vi.fn<ExecutionAPI['start']>().mockResolvedValue(permission),
    finish: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    setEnabled: vi.fn().mockResolvedValue(undefined),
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
    run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
    run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
    run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
        run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
    run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
    run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
    run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
    run.loading.resolve({ execute: run.execute, dispose: run.dispose });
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
