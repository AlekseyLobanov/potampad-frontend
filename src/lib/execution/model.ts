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
