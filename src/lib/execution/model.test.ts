import { describe, expect, it } from 'vitest';
import type { DurableEvent } from '../sync/consumer';
import { initialExecution, reduceExecution } from './model';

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
