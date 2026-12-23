import { ApiError } from '../api';
import type { ConfirmedDocument } from '../sync/controller';
import type {
  ActiveRun,
  ExecutionPolicy,
  RuntimeKey,
  PreloadPolicy,
  ExecutionPreparation,
  RuntimeReference,
} from './model';
import type { ExecutionAPI } from './api';
import { suppliedPreloadPolicy } from './model';
import { RuntimePool } from './runtime';
import { DatasetCache } from './datasets';
import { startTimer } from './timer';
import type { ExecutionLanguage, PreparedRun, PythonBlocks } from './sandbox';

export interface RunSnapshot extends ConfirmedDocument {
  language: ExecutionLanguage;
  manifest_digest?: string;
}
interface Context {
  canRun?: boolean;
  language: ExecutionLanguage;
  policy: ExecutionPolicy;
}
interface Options {
  api: ExecutionAPI;
  clientID: string;
  pool?: RuntimePool;
  signal: AbortSignal;
  context(): Context | undefined;
  visibleSource(): string | undefined;
  flush(signal: AbortSignal): Promise<ConfirmedDocument>;
  confirmed(): ConfirmedDocument | undefined;
  feedback(preparing: boolean, message: string): void;
  onRoomClosed?(): void;
}

const startWindowMs = 1000;

export function markExecutionTiming(
  phase:
    | 'preparation-start'
    | 'preparation-end'
    | 'sync-start'
    | 'sync-end'
    | 'finish-submit'
    | 'result-event',
): void {
  const name = 'potampad.execution.' + phase;
  performance.clearMarks(name);
  performance.mark(name);
}

export class ExecutionController {
  private readonly pool: RuntimePool;
  private readonly datasets: DatasetCache;
  private roomClosed = false;
  private runtimeRequired = false;
  private runtime?: { key: RuntimeKey; policy: PreloadPolicy };
  private unresolved?: {
    generation: number;
    policy: PreloadPolicy;
    language?: ExecutionLanguage;
  };
  private resolution?: {
    controller: AbortController;
    result: Promise<{ key: RuntimeKey; policy: PreloadPolicy }>;
  };
  private attempt?: AbortController;
  private prepared?: PreparedRun;
  private running?: string;
  private permission?: string;
  private awaitingPermission = false;
  private stopRequested = false;
  private readonly terminals = new Set<string>();

  constructor(private readonly options: Options) {
    this.pool = options.pool ?? new RuntimePool();
    this.datasets = new DatasetCache(options.api);
    options.signal.addEventListener('abort', () => this.cancel(), {
      once: true,
    });
  }

  configureAfterEntry(context: {
    protocolVersion: number;
    hasRuntimeCatalog: boolean;
    reference?: RuntimeReference | null;
    policy?: Partial<PreloadPolicy>;
    generation: number;
    language: ExecutionLanguage;
    resolve?: boolean;
  }): void {
    if (
      context.protocolVersion === 2 &&
      !context.hasRuntimeCatalog &&
      context.reference === undefined
    )
      return;
    this.runtimeRequired = true;
    const policy = suppliedPreloadPolicy(context.policy);
    if (!policy) {
      this.cancel();
      this.runtime = undefined;
      this.unresolved = undefined;
      this.options.feedback(false, 'Runtime preparation is unavailable.');
      return;
    }
    const reference = context.reference;
    if (
      !context.resolve &&
      reference &&
      reference.language === context.language
    ) {
      this.prepareAfterEntry(
        {
          language: reference.language,
          digest: reference.manifest_digest,
          generation: context.generation,
        },
        policy,
      );
    } else
      this.requireRuntimeAfterEntry(
        context.generation,
        policy,
        context.language,
      );
  }

  prepareAfterEntry(key: RuntimeKey, policy: PreloadPolicy): void {
    this.runtimeRequired = true;
    const previous = this.runtime?.key;
    if (
      previous &&
      previous.language === key.language &&
      previous.digest === key.digest &&
      previous.generation === key.generation
    )
      return;
    if (previous || this.unresolved || this.resolution) this.cancel();
    this.unresolved = undefined;
    this.runtime = { key: { ...key }, policy: { ...policy } };
    if (policy.preload_mode === 'parallel')
      this.pool.warm(key, policy, () => undefined);
  }

  requireRuntimeAfterEntry(
    generation: number,
    policy: PreloadPolicy,
    language?: ExecutionLanguage,
  ): void {
    this.runtimeRequired = true;
    this.cancel();
    this.runtime = undefined;
    this.unresolved = { generation, policy: { ...policy }, language };
    if (policy.preload_mode === 'parallel') {
      const resolution = this.resolveRuntime(policy.preload_timeout_ms, true);
      void resolution.catch((error: unknown) => {
        if (this.handleClosed(error)) return;
        if (
          !(error instanceof DOMException && error.name === 'AbortError') &&
          !this.options.signal.aborted &&
          !this.attempt &&
          this.unresolved
        )
          this.options.feedback(false, messageFor(error));
      });
    }
  }

  private resolveRuntime(timeout: number, prefetch = false) {
    if (this.resolution) return this.resolution.result;
    const unresolved = this.unresolved!;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.options.signal]);
    const stopTimer = startTimer(timeout, () =>
      controller.abort(
        new DOMException('Runtime preparation timed out', 'TimeoutError'),
      ),
    );
    const result = abortable(this.options.api.preparation(signal), signal)
      .then((authorized) => {
        signal.throwIfAborted();
        validatePreparation(authorized);
        const { language, manifest_digest: digest } = authorized.runtime;
        if (unresolved.language && language !== unresolved.language)
          throw new Error('Runtime changed. Press Run again.');
        const runtime = {
          key: { language, digest, generation: unresolved.generation },
          policy: unresolved.policy,
        };
        this.runtime = runtime;
        this.unresolved = undefined;
        if (prefetch)
          this.pool.warm(runtime.key, runtime.policy, () => undefined);
        return runtime;
      })
      .finally(stopTimer);
    const pending = { controller, result };
    this.resolution = pending;
    void result
      .finally(() => {
        if (this.resolution === pending) this.resolution = undefined;
      })
      .catch(() => undefined);
    return result;
  }

  async run() {
    if (this.roomClosed) return;
    const context = this.options.context();
    if (
      !context ||
      context.canRun === false ||
      this.options.visibleSource() === undefined ||
      this.attempt ||
      this.options.signal.aborted
    )
      return;

    if (this.runtimeRequired && !this.runtime && !this.unresolved) {
      this.options.feedback(false, 'Runtime preparation is unavailable.');
      return;
    }
    const { policy, language } = context;
    const attempt = new AbortController();
    this.attempt = attempt;
    const signal = AbortSignal.any([attempt.signal, this.options.signal]);
    this.options.feedback(true, '');
    markExecutionTiming('preparation-start');
    let runtime = this.runtime;
    const unresolved = this.unresolved;
    let prepared: PreparedRun | undefined;
    let executed = false;
    let blocks: Omit<PythonBlocks, 'source'> | undefined;
    let failure = '';
    try {
      if (unresolved) {
        runtime = await this.resolveRuntime(policy.runtime_load_timeout_ms);
        signal.throwIfAborted();
      }
      if (runtime && runtime.key.language !== language)
        throw new Error('Runtime changed. Press Run again.');
      prepared = await (runtime
        ? this.pool.takePrepared(runtime.key, signal, {
            ...runtime.policy,
            preload_mode: 'lazy',
            preload_timeout_ms: policy.runtime_load_timeout_ms,
          })
        : this.pool.takePrepared(
            language,
            signal,
            policy.runtime_load_timeout_ms,
          ));
      signal.throwIfAborted();
      this.prepared = prepared;
      if (runtime) {
        // Public Ready does not authorize or acknowledge private dataset mounting.
        const privateController = new AbortController();
        const privateSignal = AbortSignal.any([
          signal,
          privateController.signal,
        ]);
        const stopTimer = startTimer(policy.runtime_load_timeout_ms, () =>
          privateController.abort(
            new DOMException('Runtime preparation timed out', 'TimeoutError'),
          ),
        );
        let authorized: ExecutionPreparation;
        try {
          authorized = await abortable(
            this.options.api.preparation(privateSignal),
            privateSignal,
          );
          privateSignal.throwIfAborted();
          if (
            authorized.runtime.language !== language ||
            authorized.runtime.manifest_digest !== runtime.key.digest
          ) {
            this.runtime = undefined;
            this.unresolved = {
              generation: runtime.key.generation,
              policy: runtime.policy,
              language,
            };
            this.pool.dispose();
            throw new Error('Runtime changed. Press Run again.');
          }
          validatePreparation(authorized);
          if (language === 'python') {
            blocks = {
              prelude: authorized.prelude,
              postlude: authorized.postlude,
            };
            if (
              (blocks.prelude || blocks.postlude) &&
              prepared.supportsPythonBlocks !== true
            )
              throw new Error('Runtime preparation is unavailable.');
            const files = await abortable(
              this.datasets.load(privateSignal),
              privateSignal,
            );
            await abortable(
              prepared.mount(files, privateSignal),
              privateSignal,
            );
          }
        } finally {
          stopTimer();
        }
        signal.throwIfAborted();
      }
      markExecutionTiming('preparation-end');
      if (
        !this.options.context() ||
        this.options.context()?.canRun === false ||
        this.options.context()?.language !== language
      )
        throw new Error('Execution is unavailable. Press Run again.');
      const source = this.options.visibleSource();
      if (source === undefined) throw new Error('The editor is unavailable.');
      markExecutionTiming('sync-start');
      const document = await this.options.flush(signal);
      signal.throwIfAborted();
      const snapshot: RunSnapshot = {
        ...document,
        language,
        ...(runtime?.key.digest ? { manifest_digest: runtime.key.digest } : {}),
      };
      if (document.source !== source || this.options.visibleSource() !== source)
        throw new Error('The document changed. Press Run again.');
      markExecutionTiming('sync-end');
      const current = this.options.confirmed();
      if (
        !current ||
        current.revision !== snapshot.revision ||
        current.source !== snapshot.source ||
        this.options.context()?.canRun === false ||
        this.options.context()?.language !== language
      )
        throw new Error('The document changed. Press Run again.');

      this.awaitingPermission = true;
      const requested = performance.now();
      const permission = await this.options.api.start(snapshot, signal);
      this.awaitingPermission = false;
      signal.throwIfAborted();
      if (this.terminals.has(permission.run_id)) return;
      if (this.stopRequested) {
        await this.options.api.stop(
          permission.run_id,
          signal,
          permission.finish_token,
        );
        return;
      }
      if (
        permission.revision !== snapshot.revision ||
        permission.language !== language ||
        (runtime?.key.digest &&
          permission.manifest_digest !== runtime.key.digest) ||
        performance.now() - requested >= startWindowMs
      )
        throw new Error('Run permission arrived too late. Press Run again.');

      this.running = permission.run_id;
      this.permission = permission.finish_token;
      this.options.feedback(false, '');
      executed = true;
      const result = await prepared.execute(
        blocks && (blocks.prelude || blocks.postlude)
          ? { ...blocks, source: snapshot.source }
          : snapshot.source,
        {
          executionTimeoutMs: policy.execution_timeout_ms,
          maxOutputBytes: policy.max_output_bytes,
        },
      );
      if (!signal.aborted && result.status !== 'interrupted') {
        markExecutionTiming('finish-submit');
        await this.options.api.finish(
          permission.run_id,
          permission.finish_token,
          result,
          signal,
        );
      }
    } catch (error) {
      this.datasets.clear();
      if (!signal.aborted && !this.handleClosed(error)) {
        failure = messageFor(error);
      }
    } finally {
      prepared?.dispose();
      if (this.attempt === attempt) {
        this.options.feedback(false, failure);
        this.prepared = undefined;
        this.running = undefined;
        this.permission = undefined;
        this.awaitingPermission = false;
        this.stopRequested = false;
        this.attempt = undefined;
        this.terminals.clear();
        const mayWarm = !signal.aborted;
        attempt.abort();
        const current = this.options.context();
        if (executed && current && mayWarm) {
          if (runtime && this.runtime === runtime)
            this.pool.warm(runtime.key, runtime.policy, () => undefined);
          else if (!runtime)
            this.pool.warm(
              current.language,
              current.policy.runtime_load_timeout_ms,
            );
        }
      }
    }
  }

  async stop(active?: ActiveRun, canStopPeer = false) {
    this.datasets.clear();
    const ownActive = active?.client_id === this.options.clientID;
    if (this.awaitingPermission && ownActive) {
      this.stopRequested = true;
      return;
    }
    if (
      !this.running &&
      (!active || (!ownActive && (this.attempt || !canStopPeer)))
    ) {
      this.cancel();
      this.options.feedback(false, '');
      return;
    }
    const id = this.running ?? active?.run_id;
    if (!id) return;
    try {
      await this.options.api.stop(
        id,
        this.options.signal,
        this.running === id ? this.permission : undefined,
      );
    } catch (error) {
      if (!this.options.signal.aborted && !this.handleClosed(error))
        this.options.feedback(false, messageFor(error));
    }
  }

  terminal(id: string) {
    if (this.awaitingPermission) this.terminals.add(id);
    if (this.running === id) this.prepared?.dispose();
  }

  languageChanged(language?: ExecutionLanguage) {
    this.datasets.clear();
    if (this.unresolved) this.unresolved = { ...this.unresolved, language };
    if (this.runtime) {
      this.unresolved = {
        generation: this.runtime.key.generation,
        policy: this.runtime.policy,
        language,
      };
      this.runtime = undefined;
    }
    this.pool.dispose();
    if (!this.running && !this.awaitingPermission) {
      this.cancel();
      if (
        this.unresolved?.policy.preload_mode === 'parallel' &&
        this.options.context()
      )
        this.requireRuntimeAfterEntry(
          this.unresolved.generation,
          this.unresolved.policy,
          language,
        );
    }
  }

  private handleClosed(error: unknown): boolean {
    if (
      !(error instanceof ApiError) ||
      (error.status !== 410 && error.code !== 'room_closed')
    )
      return false;
    if (!this.roomClosed) {
      this.roomClosed = true;
      this.cancel();
      this.options.onRoomClosed?.();
    }
    return true;
  }

  cancel() {
    this.datasets.clear();
    this.resolution?.controller.abort();
    this.resolution = undefined;
    this.attempt?.abort();
    this.prepared?.dispose();
    this.pool.dispose();
  }
}

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409)
      return 'Run could not start on this revision. Press Run again.';
    if (error.status === 429) return 'Wait before starting another run.';
    return 'The room could not process the run request.';
  }
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return 'Runtime preparation timed out.';
  return error instanceof Error
    ? error.message
    : 'Code execution is unavailable.';
}

function validatePreparation(authorized: ExecutionPreparation) {
  if (
    authorized.runtime.language !== 'python' &&
    (authorized.prelude !== '' || authorized.postlude !== '')
  )
    throw new Error('Runtime preparation is unavailable.');
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
