import { startTimer } from './timer';
import { prepare, type ExecutionLanguage, type PreparedRun } from './sandbox';
import type {
  PreloadPolicy,
  ProgressSink,
  RuntimeKey,
  PreparationProgress,
} from './model';

type Loader = typeof prepare;
type Pending = {
  key: RuntimeKey;
  signal: AbortSignal;
  result: Promise<PreparedRun>;
  sinks: Set<ProgressSink>;
  progress?: PreparationProgress;
  cancel(reason?: unknown): void;
};

// Transitional controller calls retain their existing timeout and no retries.
function argumentsFor(
  key: RuntimeKey | ExecutionLanguage,
  policy: PreloadPolicy | number,
) {
  return {
    key:
      typeof key === 'string'
        ? { language: key, digest: '', generation: 0 }
        : { ...key },
    policy:
      typeof policy === 'number'
        ? {
            preload_mode: 'lazy' as const,
            preload_timeout_ms: policy,
            preload_retries: 0,
          }
        : policy,
  };
}
function same(a: RuntimeKey, b: RuntimeKey) {
  return (
    a.language === b.language &&
    a.digest === b.digest &&
    a.generation === b.generation
  );
}
function retryable(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return status !== undefined
    ? status >= 500 && status <= 599
    : error instanceof TypeError;
}
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export class RuntimePool {
  private pending?: Pending;
  constructor(private readonly load: Loader = prepare) {}

  warm(key: RuntimeKey, policy: PreloadPolicy, onProgress: ProgressSink): void;
  warm(language: ExecutionLanguage, timeout: number): void;
  warm(
    key: RuntimeKey | ExecutionLanguage,
    policy: PreloadPolicy | number,
    onProgress?: ProgressSink,
  ): void {
    const args = argumentsFor(key, policy);
    const pending = this.obtain(args.key, args.policy);
    if (onProgress) {
      pending.sinks.add(onProgress);
      if (pending.progress) onProgress(pending.progress);
    }
  }

  /** Observe public preparation without consuming its warmed Worker. */
  async preload(
    key: RuntimeKey,
    policy: PreloadPolicy,
    progress: ProgressSink,
  ): Promise<AbortSignal> {
    const pending = this.obtain(key, policy);
    pending.sinks.add(progress);
    if (pending.progress) progress(pending.progress);
    try {
      await pending.result;
      pending.signal.throwIfAborted();
      return pending.signal;
    } finally {
      pending.sinks.delete(progress);
    }
  }

  takePrepared(
    key: RuntimeKey,
    signal: AbortSignal,
    policy: PreloadPolicy,
  ): Promise<PreparedRun>;
  takePrepared(
    language: ExecutionLanguage,
    signal: AbortSignal,
    timeout: number,
  ): Promise<PreparedRun>;
  async takePrepared(
    key: RuntimeKey | ExecutionLanguage,
    signal: AbortSignal,
    policy: PreloadPolicy | number,
  ) {
    signal.throwIfAborted();
    const args = argumentsFor(key, policy);
    const pending = this.obtain(args.key, args.policy);
    const abort = () => pending.cancel(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      const prepared = await pending.result;
      signal.throwIfAborted();
      pending.signal.throwIfAborted();
      if (this.pending === pending) this.pending = undefined;
      return prepared;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  dispose(): void {
    this.pending?.cancel();
    this.pending = undefined;
  }

  private obtain(key: RuntimeKey, policy: PreloadPolicy): Pending {
    if (this.pending && same(this.pending.key, key)) return this.pending;
    this.dispose();
    const pending = this.start(key, policy);
    this.pending = pending;
    void pending.result.catch(() => {
      if (this.pending === pending) this.pending = undefined;
    });
    return pending;
  }

  private start(key: RuntimeKey, policy: PreloadPolicy): Pending {
    const controller = new AbortController();
    const { signal } = controller;
    let prepared: PreparedRun | undefined;
    const stopTimer = startTimer(policy.preload_timeout_ms, () =>
      controller.abort(
        new DOMException('Runtime preparation timed out', 'TimeoutError'),
      ),
    );
    const sinks = new Set<ProgressSink>();
    let lastProgress: PreparationProgress | undefined;
    const progress: ProgressSink = (value) => {
      lastProgress = value;
      for (const sink of sinks) sink(value);
    };
    const result = new Promise<PreparedRun>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      const retries =
        policy.preload_mode === 'lazy'
          ? 0
          : Math.min(2, Math.max(0, policy.preload_retries));
      const attempt = (number: number): void => {
        if (signal.aborted) return;
        void this.load(key, signal, progress).then(
          (run) => {
            stopTimer();
            signal.removeEventListener('abort', abort);
            if (signal.aborted) run.dispose();
            else {
              prepared = run;
              resolve(run);
            }
          },
          (error: unknown) => {
            if (signal.aborted || number >= retries || !retryable(error)) {
              stopTimer();
              signal.removeEventListener('abort', abort);
              reject(error);
            } else {
              void delay(number === 0 ? 1000 : 3000, signal).then(
                () => attempt(number + 1),
                reject,
              );
            }
          },
        );
      };
      attempt(0);
    });
    const pending: Pending = {
      key,
      signal,
      result,
      sinks,
      get progress() {
        return lastProgress;
      },
      cancel(reason) {
        stopTimer();
        controller.abort(reason);
        prepared?.dispose();
      },
    };
    return pending;
  }
}
