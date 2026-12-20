import { ApiError } from '../api';
import type { ConfirmedDocument } from '../sync/controller';
import type { ActiveRun, ExecutionPolicy } from './model';
import type { ExecutionAPI } from './api';
import { RuntimePool } from './runtime';
import type { ExecutionLanguage, PreparedRun } from './sandbox';

export interface RunSnapshot extends ConfirmedDocument {
  language: ExecutionLanguage;
}
interface Context {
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
  private attempt?: AbortController;
  private prepared?: PreparedRun;
  private running?: string;
  private permission?: string;
  private awaitingPermission = false;
  private stopRequested = false;
  private readonly terminals = new Set<string>();

  constructor(private readonly options: Options) {
    this.pool = options.pool ?? new RuntimePool();
  }

  async run() {
    const context = this.options.context();
    const source = this.options.visibleSource();
    if (!context || source === undefined || this.attempt) return;

    const { policy, language } = context;
    const attempt = new AbortController();
    this.attempt = attempt;
    const signal = AbortSignal.any([attempt.signal, this.options.signal]);
    this.options.feedback(true, '');
    markExecutionTiming('preparation-start');
    markExecutionTiming('sync-start');
    const checkpoint = this.options.flush(signal).then((document) => {
      if (
        document.source !== source ||
        this.options.context()?.language !== language
      )
        throw new Error('The document changed. Press Run again.');
      markExecutionTiming('sync-end');
      return { ...document, language };
    });
    let prepared: PreparedRun | undefined;
    let executed = false;
    let failure = '';
    try {
      const [snapshot] = await Promise.all([
        checkpoint,
        this.pool
          .takePrepared(language, signal, policy.runtime_load_timeout_ms)
          .then((runtime) => {
            if (signal.aborted) runtime.dispose();
            else {
              this.prepared = prepared = runtime;
              markExecutionTiming('preparation-end');
            }
          }),
      ]);
      signal.throwIfAborted();
      if (!prepared) throw new Error('Runtime preparation failed.');
      const current = this.options.confirmed();
      if (
        !current ||
        current.revision !== snapshot.revision ||
        current.source !== snapshot.source ||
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
        performance.now() - requested >= startWindowMs
      )
        throw new Error('Run permission arrived too late. Press Run again.');

      this.running = permission.run_id;
      this.permission = permission.finish_token;
      this.options.feedback(false, '');
      executed = true;
      const result = await prepared.execute(snapshot.source, {
        executionTimeoutMs: policy.execution_timeout_ms,
        maxOutputBytes: policy.max_output_bytes,
      });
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
      if (!signal.aborted) {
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
        if (executed && current && mayWarm)
          this.pool.warm(
            current.language,
            current.policy.runtime_load_timeout_ms,
          );
      }
    }
  }

  async stop(active?: ActiveRun, canStopPeer = false) {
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
      if (!this.options.signal.aborted)
        this.options.feedback(false, messageFor(error));
    }
  }

  terminal(id: string) {
    if (this.awaitingPermission) this.terminals.add(id);
    if (this.running === id) this.prepared?.dispose();
  }

  languageChanged() {
    this.pool.dispose();
    if (!this.running && !this.awaitingPermission) this.cancel();
  }

  cancel() {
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
