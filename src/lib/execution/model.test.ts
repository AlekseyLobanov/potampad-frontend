import { describe, expect, it } from 'vitest';
import type { DurableEvent } from '../sync/consumer';
import {
  initialExecution,
  reduceExecution,
  executionWindowAllows,
  suppliedPreloadPolicy,
} from './model';

function event(
  type: DurableEvent['type'],
  payload: Record<string, unknown>,
  event_seq: number,
): DurableEvent {
  return {
    protocol_version: 2,
    type,
    payload,
    event_seq,
    recorded_at: '2026-12-20T12:00:00Z',
  } as DurableEvent;
}
const active = {
  run_id: 'run',
  participant_id: 'author',
  client_id: 'tab',
  language: 'go' as const,
  revision: 0,
  deadline: '2026-12-20T12:00:07Z',
};
const result = event(
  'execution.finished',
  {
    run_id: 'run',
    status: 'completed',
    stdout: 'ok',
    stderr: '',
    duration_ms: 1,
  },
  4,
);

describe('recorded execution state', () => {
  it('receives the result from a run observed at bootstrap', () => {
    const starting = initialExecution({ enabled: true, active_run: active });
    expect(starting.output).toBeUndefined();
    expect(reduceExecution(starting, result).output?.stdout).toBe('ok');
  });
  it('preserves the start author through a rename and finish', () => {
    const started = { ...active, author_display_name: 'Sam <猫>' };
    let state = reduceExecution(
      initialExecution({ enabled: true, active_run: null }),
      event('execution.started', started, 2),
    );
    state = reduceExecution(
      state,
      event(
        'participant.renamed',
        { participant_id: 'author', display_name: 'Casey' },
        3,
      ),
    );
    expect(reduceExecution(state, result).output?.author_display_name).toBe(
      'Sam <猫>',
    );
    expect(
      reduceExecution(
        initialExecution({ enabled: true, active_run: started }),
        result,
      ).output?.author_display_name,
    ).toBe('Sam <猫>');
  });
  it('does not show a late output after changing language away and back', () => {
    let state = initialExecution({ enabled: true, active_run: active });
    state = reduceExecution(
      state,
      event('document.language_changed', { language: 'python' }, 2),
    );
    state = reduceExecution(
      state,
      event('document.language_changed', { language: 'go' }, 3),
    );
    expect(reduceExecution(state, result).output).toBeUndefined();
  });
  it('keeps an active old-language run out of the live output on late join', () => {
    const state = initialExecution({
      enabled: true,
      active_run: active,
      show_active: false,
    });
    expect(state.active?.run_id).toBe(active.run_id);
    expect(reduceExecution(state, result).output).toBeUndefined();
  });
  it('ignores a result for a run outside the visible journal', () => {
    const state = initialExecution({ enabled: true, active_run: null });
    expect(reduceExecution(state, result)).toBe(state);
  });
});

it('requires complete supplied preload policy without inventing defaults', () => {
  expect(suppliedPreloadPolicy({})).toBeUndefined();
  expect(
    suppliedPreloadPolicy({ preload_mode: 'parallel', preload_timeout_ms: 10 }),
  ).toBeUndefined();
  expect(
    suppliedPreloadPolicy({
      preload_mode: 'lazy',
      preload_timeout_ms: 10,
      preload_retries: 0,
    }),
  ).toEqual({
    preload_mode: 'lazy',
    preload_timeout_ms: 10,
    preload_retries: 0,
  });
});
it('expires execution against the advancing server deadline', () => {
  const exam = {
    state: 'running',
    server_now: '2027-01-01T00:00:00Z',
    deadline_at: '2027-01-01T00:00:01Z',
  };
  expect(executionWindowAllows(exam, false, 100, 1099)).toBe(true);
  expect(executionWindowAllows(exam, false, 100, 1100)).toBe(false);
});
it('preserves reviewer rights before opening while denying scheduled participant execution', () => {
  const exam = {
    state: 'scheduled',
    server_now: '2027-01-01T00:00:00Z',
    deadline_at: null,
  };
  expect(executionWindowAllows(exam, true, 0, 0)).toBe(true);
  expect(executionWindowAllows(exam, false, 0, 0)).toBe(false);
});
it('denies closed or malformed windows and keeps ordinary legacy eligibility', () => {
  expect(executionWindowAllows(undefined, false, 0, 0)).toBe(true);
  expect(
    executionWindowAllows(
      { state: 'closed', server_now: '', deadline_at: null },
      true,
      0,
      0,
    ),
  ).toBe(false);
  expect(
    executionWindowAllows(
      { state: 'running', server_now: 'bad', deadline_at: 'bad' },
      true,
      0,
      0,
    ),
  ).toBe(false);
});
