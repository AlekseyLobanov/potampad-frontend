import type { DurableEvent } from '../sync/consumer';
import type { ExecutionLanguage, RunResult } from './sandbox';

export interface ExecutionPolicy {
  enabled_by_default: boolean;
  reviewer_can_toggle: boolean;
  allowed_languages: ExecutionLanguage[];
  execution_timeout_ms: number;
  runtime_load_timeout_ms: number;
  max_output_bytes: number;
  min_run_interval_ms: number;
  max_concurrent_runs: number;
}

export interface ActiveRun {
  run_id: string;
  participant_id: string;
  author_display_name?: string;
  client_id: string;
  revision: number;
  language: ExecutionLanguage;
  deadline: string;
}

export interface ExecutionBootstrap {
  enabled: boolean;
  active_run: ActiveRun | null;
  show_active?: boolean;
  runtime?: RuntimeReference | null;
}

export interface RecordedRun {
  run_id: string;
  status: RunResult['status'] | 'stopped';
  stdout: string;
  stderr: string;
  duration_ms: number | null;
}

export const runStatusLabels: Record<RecordedRun['status'], string> = {
  completed: 'Completed',
  error: 'Error',
  output_limit: 'Output limit',
  timed_out: 'Timed out',
  interrupted: 'Interrupted',
  stopped: 'Stopped',
};
export interface RunOutput extends RecordedRun {
  participant_id: string;
  author_display_name?: string;
  recorded_at: string;
}
export interface ExecutionState {
  enabled: boolean;
  active?: ActiveRun;
  showActive: boolean;
  output?: RunOutput;
}

export function initialExecution(
  bootstrap?: ExecutionBootstrap,
): ExecutionState {
  return {
    enabled: bootstrap?.enabled ?? false,
    active: bootstrap?.active_run ?? undefined,
    showActive: Boolean(
      bootstrap?.active_run && bootstrap.show_active !== false,
    ),
  };
}

export function reduceExecution(
  state: ExecutionState,
  event: DurableEvent,
): ExecutionState {
  switch (event.type) {
    case 'document.language_changed':
      return { ...state, showActive: false, output: undefined };
    case 'execution.changed':
      return {
        ...state,
        enabled: event.payload.enabled === true,
        showActive: false,
        output: undefined,
      };
    case 'execution.started':
      return {
        ...state,
        active: event.payload as unknown as ActiveRun,
        output: undefined,
        showActive: true,
      };
    case 'execution.finished': {
      if (!state.active || state.active.run_id !== event.payload.run_id)
        return state;
      const output =
        state.showActive && state.enabled
          ? {
              ...(event.payload as unknown as RecordedRun),
              participant_id: state.active.participant_id,
              author_display_name: state.active.author_display_name,
              recorded_at: event.recorded_at,
            }
          : undefined;
      return { ...state, active: undefined, showActive: false, output };
    }
    default:
      return state;
  }
}

export type OutputMode = 'expanded' | 'collapsed' | 'hidden';

/** Public runtime identity; generation changes when the room context changes. */
export interface RuntimeKey {
  language: ExecutionLanguage;
  digest: string;
  generation: number;
}

export interface PreloadPolicy {
  preload_mode: 'lazy' | 'parallel' | 'before_join';
  preload_timeout_ms: number;
  preload_retries: number;
}

export interface PreparationProgress {
  phase: 'downloading' | 'initializing' | 'ready';
  received: number;
  expected: number | null;
}
export type ProgressSink = (progress: PreparationProgress) => void;

export interface RuntimeReference {
  language: ExecutionLanguage;
  profile_id: 'python-base' | 'python-numpy' | 'python-ml' | null;
  manifest_digest: string;
  manifest_url: string;
  download_bytes: number;
}
export interface PublicPreload extends RuntimeReference {
  preload_policy: PreloadPolicy;
}

/** Authorized, execution-owned payload; never part of participant/bootstrap state. */
export interface ExecutionPreparation {
  runtime: RuntimeReference;
  prelude: string;
  postlude: string;
}

export function suppliedPreloadPolicy(
  value?: Partial<PreloadPolicy>,
): PreloadPolicy | undefined {
  if (
    !value ||
    !['lazy', 'parallel', 'before_join'].includes(value.preload_mode ?? '') ||
    !Number.isSafeInteger(value.preload_timeout_ms) ||
    value.preload_timeout_ms! <= 0 ||
    !Number.isSafeInteger(value.preload_retries) ||
    value.preload_retries! < 0
  )
    return;
  return {
    preload_mode: value.preload_mode!,
    preload_timeout_ms: value.preload_timeout_ms!,
    preload_retries: value.preload_retries!,
  };
}

/** A local preflight; the server rechecks admission/deadline before granting Run. */
export function executionWindowAllows(
  exam:
    | { state: string; server_now: string; deadline_at: string | null }
    | undefined,
  reviewer: boolean,
  receivedAt: number,
  now: number,
): boolean {
  if (!exam) return true;
  if (exam.state === 'closed' || (exam.state === 'scheduled' && !reviewer))
    return false;
  if (exam.deadline_at === null) return true;
  const deadline = Date.parse(exam.deadline_at);
  const serverNow = Date.parse(exam.server_now) + Math.max(0, now - receivedAt);
  return (
    Number.isFinite(deadline) &&
    Number.isFinite(serverNow) &&
    serverNow < deadline
  );
}
