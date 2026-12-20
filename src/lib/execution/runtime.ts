import { startTimer } from './timer';
import { prepare, type ExecutionLanguage, type PreparedRun } from './sandbox';

type Loader = typeof prepare;
type Pending = {
  language: ExecutionLanguage;
  result: Promise<PreparedRun>;
  cancel(reason?: unknown): void;
};

export class RuntimePool {
  private pending?: Pending;

  constructor(private readonly load: Loader = prepare) {}

  warm(language: ExecutionLanguage, timeout: number): void {
    if (this.pending?.language === language) return;
    this.dispose();
    const pending = this.start(language, timeout);
    this.pending = pending;
    void pending.result.catch(() => {
      if (this.pending === pending) this.pending = undefined;
    });
  }

  async takePrepared(
    language: ExecutionLanguage,
    signal: AbortSignal,
    timeout: number,
  ) {
    signal.throwIfAborted();
    if (this.pending?.language !== language) this.dispose();
    const pending = this.pending ?? this.start(language, timeout);
    this.pending = undefined;
    const abort = () => pending.cancel(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      const prepared = await pending.result;
      signal.throwIfAborted();
      return prepared;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  dispose(): void {
    this.pending?.cancel();
    this.pending = undefined;
  }

  private start(language: ExecutionLanguage, timeout: number): Pending {
    const controller = new AbortController();
    const { signal } = controller;
    let prepared: PreparedRun | undefined;
    const stopTimer = startTimer(timeout, () =>
      controller.abort(
        new DOMException('Runtime preparation timed out', 'TimeoutError'),
      ),
    );
    const result = new Promise<PreparedRun>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      void this.load(language, signal)
        .then((run) => {
          if (signal.aborted) run.dispose();
          else {
            prepared = run;
            resolve(run);
          }
        }, reject)
        .finally(() => {
          stopTimer();
          signal.removeEventListener('abort', abort);
        });
    });
    return {
      language,
      result,
      cancel(reason) {
        stopTimer();
        controller.abort(reason);
        prepared?.dispose();
      },
    };
  }
}
