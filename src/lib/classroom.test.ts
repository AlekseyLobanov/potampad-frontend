import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootstrap, enterRoom } from './session';
import { historyServices } from './history/model';

const examples = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/api-v1.json', import.meta.url),
    'utf8',
  ),
);
const alias = examples.bootstrap.room.alias;
const executionPolicy = {
  enabled_by_default: false,
  reviewer_can_toggle: true,
  allowed_languages: ['go', 'python'],
  execution_timeout_ms: 5000,
  runtime_load_timeout_ms: 60000,
  max_output_bytes: 65536,
  min_run_interval_ms: 1000,
  max_concurrent_runs: 1,
  preload_mode: 'before_join',
  preload_timeout_ms: 12345,
  preload_retries: 0,
};

afterEach(() => vi.unstubAllGlobals());

function response(value: unknown) {
  vi.stubGlobal('location', new URL('https://potampad.test'));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(value)));
}

describe('classroom-contract', () => {
  it('projects participant bootstrap without private room fields or execution blocks', async () => {
    const privateFields = {
      title: 'Private title',
      notes: 'Private notes',
      prelude: 'private setup',
      postlude: 'private check',
      metadata: { title: 'Private title' },
      secret: 'private secret',
    };
    response({
      ...examples.bootstrap,
      ...privateFields,
      room: { ...examples.bootstrap.room, ...privateFields },
      settings: {
        ...examples.bootstrap.settings,
        ...privateFields,
        sync: { ...examples.bootstrap.settings.sync, ...privateFields },
        code_execution: {
          ...executionPolicy,
          ...privateFields,
        },
      },
      document: { ...examples.bootstrap.document, ...privateFields },
      rights: { ...examples.bootstrap.rights, ...privateFields },
      execution: {
        ...examples.bootstrap.execution,
        ...privateFields,
        active_run: {
          run_id: 'run',
          participant_id: 'participant',
          client_id: 'client',
          revision: 0,
          language: 'python',
          deadline: '2026-12-22T13:00:00Z',
          ...privateFields,
        },
      },
    });
    const participant = await bootstrap(alias);
    expect(JSON.stringify(participant)).not.toMatch(
      /Private|private|prelude|postlude|metadata/,
    );
    expect(participant.document).toEqual(examples.bootstrap.document);
    expect(participant.settings.protocol_version).toBe(2);
    expect(participant.settings.sync).toEqual(examples.bootstrap.settings.sync);
    expect(participant.execution).toEqual({
      enabled: false,
      active_run: {
        run_id: 'run',
        participant_id: 'participant',
        client_id: 'client',
        revision: 0,
        language: 'python',
        deadline: '2026-12-22T13:00:00Z',
      },
    });
  });

  it('preserves the B1 public preload policy including zero retries', async () => {
    response({
      ...examples.bootstrap,
      report_context: true,
      sync_metrics_enabled: true,
      settings: {
        ...examples.bootstrap.settings,
        code_execution: {
          ...executionPolicy,
        },
      },
    });
    const result = await bootstrap(alias);
    expect(result.settings.code_execution).toMatchObject({
      preload_mode: 'before_join',
      preload_timeout_ms: 12345,
      preload_retries: 0,
    });
    expect(result.report_context).toBe(true);
    expect(result.sync_metrics_enabled).toBe(true);
  });

  it('preserves public analytics intervals while dropping unknown private fields', async () => {
    const analytics = {
      version: 'heuristics.v1',
      large_addition_chars: 200,
      large_paste_chars: 200,
      rapid_input_chars: 150,
      rapid_input_window_ms: 3000,
      large_deletion_ratio: 0.3,
      inactivity_ms: 120000,
      edits_bucket_seconds: 10,
      timeline_minor_tick_seconds: 30,
      timeline_major_tick_seconds: 120,
    };
    response({
      ...examples.bootstrap,
      settings: {
        ...examples.bootstrap.settings,
        analytics: {
          ...analytics,
          private_metadata: { notes: 'Private notes' },
        },
      },
    });
    const result = await bootstrap(alias);
    expect(result.settings.analytics).toEqual(analytics);
  });

  it('keeps an old ordinary v2 bootstrap free of invented preload defaults', async () => {
    response(examples.bootstrap);
    const result = await bootstrap(alias);
    expect(result).toEqual(examples.bootstrap);
    expect(result.settings.protocol_version).toBe(2);
    expect(result.settings.code_execution).toBeUndefined();
  });

  it('projects returning participant sessions without private metadata', async () => {
    const session = examples.join_room.response.session;
    const location = new URL(`/r/${alias}`, 'https://potampad.test');
    vi.stubGlobal('location', location);
    vi.stubGlobal('window', { location });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          ...session,
          title: 'Private title',
          notes: 'Private notes',
          rights: { ...session.rights, prelude: 'private setup' },
        }),
      ),
    );
    expect(await enterRoom(alias)).toEqual(session);
  });

  it('projects legacy reviewer closure with reviewer_closed when reason is absent', async () => {
    response({
      room_id: 'room',
      status: 'closed',
      closed_at: '2026-12-22T12:00:00Z',
      closed_by: 'reviewer',
      final_revision: 4,
      final_event_seq: 6,
    });
    const closed = await historyServices(alias).close(
      new AbortController().signal,
    );
    expect(closed).toMatchObject({
      closed_by: 'reviewer',
      close_reason: 'reviewer_closed',
    });
  });

  it('discards unknown private fields from the close response', async () => {
    response({
      room_id: 'room',
      status: 'closed',
      closed_at: '2026-12-22T12:00:00Z',
      closed_by: 'reviewer',
      final_revision: 4,
      final_event_seq: 6,
      title: 'Private title',
      notes: 'Private notes',
      prelude: 'private setup',
      secret: 'private secret',
      metadata: { title: 'Private title' },
    });
    expect(
      await historyServices(alias).close(new AbortController().signal),
    ).toEqual({
      room_id: 'room',
      status: 'closed',
      closed_at: '2026-12-22T12:00:00Z',
      closed_by: 'reviewer',
      final_revision: 4,
      final_event_seq: 6,
      close_reason: 'reviewer_closed',
    });
  });

  it('does not fabricate a reviewer reason for a system closure missing its reason', async () => {
    response({
      room_id: 'room',
      status: 'closed',
      closed_at: '2026-12-22T12:00:00Z',
      closed_by: null,
      final_revision: 4,
      final_event_seq: 6,
    });
    const closed = await historyServices(alias).close(
      new AbortController().signal,
    );
    expect(closed.closed_by).toBeNull();
    expect(closed.close_reason).toBeUndefined();
  });

  it('preserves system closure with closed_by null and its explicit reason', async () => {
    response({
      room_id: 'room',
      status: 'closed',
      closed_at: '2026-12-22T12:00:00Z',
      closed_by: null,
      close_reason: 'window_end',
      final_revision: 4,
      final_event_seq: 6,
    });
    const closed = await historyServices(alias).close(
      new AbortController().signal,
    );
    expect(closed).toMatchObject({
      closed_by: null,
      close_reason: 'window_end',
    });
  });
});
