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

const availability = {
  protocol_version: 3,
  state: 'scheduled',
  server_now: '2027-01-15T06:55:00Z',
  opens_at: '2027-01-15T07:00:00Z',
  runtime: null,
};
const exam = {
  protocol_version: 3,
  state: 'running',
  server_now: '2027-01-15T07:01:00Z',
  opens_at: '2027-01-15T07:00:00Z',
  end_at: '2027-01-15T08:00:00Z',
  first_join_at: '2027-01-15T07:00:30Z',
  deadline_at: '2027-01-15T07:30:30Z',
  closed_at: null,
  close_reason: null,
  version: 1,
};

describe('classroom v3 contract', () => {
  it('negotiates capabilities before availability and entry, preserving v2 ordinary rooms', async () => {
    const { negotiateRoomProtocol } = await import('./classroom');
    const paths: string[] = [];
    response({});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        paths.push(path);
        return Response.json(
          path.endsWith('/capabilities')
            ? {
                protocol_version: 2,
                supported_protocol_versions: [1, 2, 3],
                classroom_available: false,
              }
            : availability,
        );
      }),
    );
    expect(
      await negotiateRoomProtocol(alias, new AbortController().signal),
    ).toBe(3);
    expect(paths).toEqual([
      '/api/v1/capabilities',
      `/api/v1/rooms/${alias}/availability`,
    ]);
    response({ protocol_version: 2 });
    expect(
      await negotiateRoomProtocol(alias, new AbortController().signal),
    ).toBe(2);
  });

  it('projects exact B4 availability and participant exam DTOs, dropping private and reviewer extras', async () => {
    const { getAvailability, getExamState } = await import('./classroom');
    const signal = new AbortController().signal;
    response({
      ...availability,
      title: 'Private',
      active_seats: 1,
      prelude: 'Private',
    });
    expect(await getAvailability(alias, signal)).toEqual(availability);
    response({
      ...exam,
      title: 'Private',
      admission_locked: true,
      active_seats: 1,
      max_users: 3,
    });
    expect(await getExamState(alias, signal)).toEqual(exam);
  });

  it('sends v3 on entry and bootstrap and preserves only public exam state', async () => {
    const location = new URL(`/r/${alias}`, 'https://potampad.test');
    vi.stubGlobal('location', location);
    vi.stubGlobal('window', { location });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: { code: 'session_required' } }, { status: 401 }),
      )
      .mockResolvedValueOnce(Response.json(examples.join_room.response))
      .mockResolvedValueOnce(
        Response.json({
          ...examples.bootstrap,
          settings: { ...examples.bootstrap.settings, protocol_version: 3 },
          exam_state: { ...exam, title: 'Private', active_seats: 1 },
        }),
      );
    vi.stubGlobal('fetch', fetch);
    await enterRoom(alias, {
      displayName: 'Synthetic Student',
      protocolVersion: 3,
    });
    const result = await bootstrap(alias, undefined, 3);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      display_name: 'Synthetic Student',
      protocol_version: 3,
    });
    expect(JSON.parse(fetch.mock.calls[2][1].body).protocol_version).toBe(3);
    expect(result.exam_state).toEqual(exam);
    expect(result.settings.protocol_version).toBe(3);
  });

  it.each([
    [409, 'client_upgrade_required'],
    [410, 'room_closed'],
  ])('never retries terminal %s entry', async (status, code) => {
    const location = new URL(`/r/${alias}`, 'https://potampad.test');
    vi.stubGlobal('location', location);
    vi.stubGlobal('window', { location });
    const fetch = vi.fn().mockResolvedValue(
      Response.json(
        {
          error: { code, message: 'Synthetic error', details: {} },
          request_id: 'fixture',
        },
        { status },
      ),
    );
    vi.stubGlobal('fetch', fetch);
    await expect(
      enterRoom(alias, { protocolVersion: 3 }),
    ).rejects.toMatchObject({ status, code });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('classroom management contract', () => {
  it('uses cookie CSRF management and preserves idempotency and optimistic version', async () => {
    const {
      createGroup,
      patchGroup,
      createManagedRoom,
      getRoomMetadata,
      listAdmissions,
      revokeAdmission,
    } = await import('./classroom');
    const group = {
      title: 'Synthetic exam',
      notes: 'Operator note',
      version: 1,
      id: '019b3f00-0000-7000-8000-000000000001',
      created_at: '2027-01-15T06:00:00Z',
      expires_at: null,
    };
    response(group);
    const fetch = vi.mocked(globalThis.fetch);
    fetch.mockImplementation(async (path) => {
      if (String(path).endsWith('/metadata'))
        return Response.json({
          title: 'Synthetic exam',
          notes: 'Operator note',
          version: 1,
        });
      if (String(path).includes('/admissions'))
        return Response.json({ items: [], next_cursor: null });
      if (String(path).endsWith('/manage/rooms'))
        return Response.json({
          title: 'Synthetic exam',
          notes: '',
          version: 1,
          id: '019b3f00-0000-7000-8000-000000000003',
          alias,
          room_url: `/r/${alias}`,
          group_id: group.id,
          status: 'waiting',
          created_at: '2027-01-15T06:00:00Z',
          begin_at: null,
          end_at: null,
          time_limit_ms: 1800000,
          max_users: null,
          effective_policy: examples.bootstrap.settings,
          summary: {
            first_join_at: null,
            last_edit_at: null,
            deadline_at: null,
            closed_at: null,
            close_reason: null,
            participant_count: 0,
            active_seats: 0,
            revision: 0,
            run_count: 0,
            size_bytes: 19,
          },
        });
      return Response.json(group);
    });
    const signal = new AbortController().signal;
    expect(
      await createGroup(
        { title: 'Synthetic exam', expires_at: null },
        '019b3f00-0000-7000-8000-000000000002',
        signal,
      ),
    ).toEqual(group);
    await patchGroup(
      group.id,
      { expected_version: 1, notes: 'Updated', expires_at: null },
      signal,
    );
    await createManagedRoom(
      {
        group_id: '019b3f00-0000-7000-8000-000000000001',
        content: "print('synthetic')\n",
        time_limit_ms: 1800000,
      },
      '019b3f00-0000-7000-8000-000000000004',
      signal,
    );
    await getRoomMetadata(alias, signal);
    await listAdmissions(alias, signal, 'opaque + cursor');
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await revokeAdmission(alias, 'participant', signal);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/manage/groups',
      `/api/v1/manage/groups/${group.id}`,
      '/api/v1/manage/rooms',
      `/api/v1/rooms/${alias}/metadata`,
      `/api/v1/rooms/${alias}/admissions?limit=50&cursor=opaque+%2B+cursor`,
      `/api/v1/rooms/${alias}/admissions/participant`,
    ]);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      credentials: 'same-origin',
      mode: 'same-origin',
      signal,
    });
    expect(
      new Headers(fetch.mock.calls[0][1]?.headers).get('Idempotency-Key'),
    ).toBe('019b3f00-0000-7000-8000-000000000002');
    expect(
      new Headers(fetch.mock.calls[0][1]?.headers).get('X-PotamPad-CSRF'),
    ).toBe('1');
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
      expected_version: 1,
      notes: 'Updated',
      expires_at: null,
    });
    expect(
      new Headers(fetch.mock.calls[2][1]?.headers).get('Idempotency-Key'),
    ).toBe('019b3f00-0000-7000-8000-000000000004');
  });
});

it('refreshes whole exam state at fifteen seconds even when configuration version is unchanged and stops on abort', async () => {
  const { watchExamState } = await import('./classroom');
  vi.useFakeTimers();
  const lifetime = new AbortController();
  const changed = vi.fn();
  response({});
  let calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        ...exam,
        deadline_at: calls++ === 0 ? null : exam.deadline_at,
      }),
    ),
  );
  try {
    const refresh = watchExamState(alias, lifetime.signal, changed, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(changed).toHaveBeenLastCalledWith({ ...exam, deadline_at: null });
    await vi.advanceTimersByTimeAsync(15000);
    expect(changed).toHaveBeenLastCalledWith(exam);
    await refresh();
    expect(calls).toBe(3);
    lifetime.abort();
    await vi.advanceTimersByTimeAsync(30000);
    expect(calls).toBe(3);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

it('rejects unknown runtime objects instead of retaining unapproved profile data', async () => {
  const { getAvailability } = await import('./classroom');
  response({ ...availability, runtime: { prelude: 'Private' } });
  await expect(
    getAvailability(alias, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'invalid_availability' });
});

it('rejects incomplete v3 exam state', async () => {
  const { getExamState } = await import('./classroom');
  response({ ...exam, deadline_at: undefined });
  await expect(
    getExamState(alias, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'invalid_exam_state' });
});

it('rejects missing v3 bootstrap exam state', async () => {
  response({
    ...examples.bootstrap,
    settings: { ...examples.bootstrap.settings, protocol_version: 3 },
  });
  await expect(bootstrap(alias, undefined, 3)).rejects.toMatchObject({
    code: 'invalid_bootstrap',
  });
});

it('keeps reviewer seat fields in a separate authorized projection', async () => {
  const { getReviewerExamState } = await import('./classroom');
  response({
    ...exam,
    admission_locked: true,
    max_users: 3,
    active_seats: 1,
    title: 'Private',
  });
  expect(
    await getReviewerExamState(alias, new AbortController().signal),
  ).toEqual({ ...exam, admission_locked: true, max_users: 3, active_seats: 1 });
});

it('keeps a legacy bootstrap free of unexpected classroom fields', async () => {
  response({ ...examples.bootstrap, exam_state: exam });
  expect(await bootstrap(alias)).toEqual(examples.bootstrap);
});

it('sends an explicitly negotiated v2 on ordinary reviewer entry', async () => {
  const location = new URL(`/r/${alias}`, 'https://potampad.test');
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', { location });
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json(examples.reviewer_exchange.response));
  vi.stubGlobal('fetch', fetch);
  await enterRoom(alias, { secret: 'Synthetic reviewer', protocolVersion: 2 });
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
    secret: 'Synthetic reviewer',
    protocol_version: 2,
  });
});

it.each(['closed-state', '410'])(
  'terminal exam refresh %s stops fallback and explicit rereads',
  async (kind) => {
    response({});
    const { watchExamState } = await import('./classroom');
    vi.useFakeTimers();
    const lifetime = new AbortController();
    const changed = vi.fn();
    const failed = vi.fn();
    const fetch = vi.fn(async () =>
      kind === '410'
        ? Response.json(
            {
              error: {
                code: 'room_closed',
                message: 'Room is closed',
                details: {},
              },
              request_id: 'fixture',
            },
            { status: 410 },
          )
        : Response.json({
            ...exam,
            state: 'closed',
            closed_at: exam.server_now,
            close_reason: 'window_end',
          }),
    );
    vi.stubGlobal('fetch', fetch);
    try {
      const refresh = watchExamState(alias, lifetime.signal, changed, failed);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60000);
      await refresh();
      expect(fetch).toHaveBeenCalledOnce();
      if (kind === '410')
        expect(failed).toHaveBeenCalledWith(
          expect.objectContaining({ status: 410 }),
        );
      else
        expect(changed).toHaveBeenCalledWith(
          expect.objectContaining({ state: 'closed' }),
        );
    } finally {
      lifetime.abort();
      vi.useRealTimers();
    }
  },
);

describe('reviewer-metadata', () => {
  const metadata = { title: 'Task', notes: 'Private', version: 1 };
  const exam = {
    protocol_version: 3,
    state: 'closed',
    server_now: '2026-12-22T13:00:00Z',
    opens_at: null,
    end_at: null,
    first_join_at: '2026-12-22T12:00:00Z',
    deadline_at: null,
    closed_at: '2026-12-22T13:00:00Z',
    close_reason: 'reviewer_closed',
    version: 1,
    admission_locked: false,
    max_users: 2,
    active_seats: 1,
  };
  const admission = {
    participant_id: 'author-1',
    display_name: 'Student',
    admitted_at: '2026-12-22T12:00:00Z',
    revoked_at: null,
  };
  function wire(conflict = false, paginated = false) {
    let saved = metadata,
      revoked = false,
      patches = 0;
    const calls: { path: string; method: string; body: any }[] = [];
    vi.stubGlobal('location', new URL('https://potampad.test'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init: RequestInit) => {
        const method = init.method ?? 'GET',
          body = init.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ path, method, body });
        if (path.endsWith('/metadata')) {
          if (method === 'PATCH') {
            patches++;
            if (conflict && patches === 1) {
              saved = { ...metadata, notes: 'Other edit', version: 3 };
              return Response.json(
                { error: { code: 'version_conflict', message: 'Conflict' } },
                { status: 409 },
              );
            }
            saved = {
              title: body.title ?? saved.title,
              notes: body.notes ?? saved.notes,
              version: saved.version + 1,
            };
          }
          return Response.json(saved);
        }
        if (path.endsWith('/exam-state'))
          return Response.json({ ...exam, active_seats: revoked ? 0 : 1 });
        if (path.endsWith('/task-blocks'))
          return Response.json({ prelude: 'private setup', postlude: '' });
        if (method === 'DELETE') {
          revoked = true;
          return new Response(null, { status: 204 });
        }
        const more = path.includes('cursor=');
        return Response.json({
          items: [
            {
              ...admission,
              participant_id: more ? 'author-2' : 'author-1',
              revoked_at: revoked || more ? '2026-12-22T13:00:00Z' : null,
            },
          ],
          next_cursor: paginated && !more ? 'opaque+cursor' : null,
        });
      }),
    );
    return calls;
  }
  async function workspace(
    role: 'reviewer' | 'delegated_reviewer' | 'participant' = 'reviewer',
    canReview = true,
    signal = new AbortController().signal,
  ) {
    const { createReviewerWorkspace } = await import('./classroom');
    return createReviewerWorkspace(alias, role, canReview, signal, () => {});
  }
  it('postclose reviewer edits private Notes without a document revision or history write', async () => {
    const calls = wire(),
      state = (await workspace())!;
    await state.refresh();
    state.edit({ notes: 'After closure' });
    await state.save();
    expect(state.state.metadata).toEqual({
      title: 'Task',
      notes: 'After closure',
      version: 2,
    });
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([
      {
        path: `/api/v1/rooms/${alias}/metadata`,
        method: 'PATCH',
        body: { expected_version: 1, notes: 'After closure' },
      },
    ]);
  });
  it('delegated reviewer can read but cannot mutate', async () => {
    const calls = wire(),
      state = (await workspace('delegated_reviewer'))!;
    await state.refresh();
    state.edit({ notes: 'forbidden' });
    await state.save();
    await state.revoke('author-1');
    expect(state.state.metadata).toEqual(metadata);
    expect(state.state.admissions).toHaveLength(1);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
  it('participant and unverified reviewer never fetch or store private fields', async () => {
    const calls = wire();
    expect(await workspace('participant')).toBeUndefined();
    expect(await workspace('reviewer', false)).toBeUndefined();
    expect(calls).toEqual([]);
  });
  it('409 preserves draft through refresh and requires explicit retry with latest version', async () => {
    const calls = wire(true),
      state = (await workspace())!;
    await state.refresh();
    state.edit({ notes: 'My draft' });
    await state.save();
    await state.refresh();
    await state.save();
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    expect(state.state.draft?.notes).toBe('My draft');
    expect(state.state.conflict).toBe(true);
    await state.retry();
    expect(state.state.conflict).toBe(false);
    expect(state.state.metadata?.version).toBe(4);
    expect(
      calls.filter((call) => call.method === 'PATCH').at(-1)?.body,
    ).toEqual({ expected_version: 3, notes: 'My draft' });
  });
  it('requires a new confirmation after a second concurrent conflict', async () => {
    wire();
    let saved = metadata;
    const patches: any[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init: RequestInit) => {
        if (path.endsWith('/metadata')) {
          if (init.method === 'PATCH') {
            const patch = JSON.parse(String(init.body));
            patches.push(patch);
            if (patch.expected_version !== saved.version)
              return Response.json({}, { status: 409 });
            saved = {
              ...saved,
              title: patch.title ?? saved.title,
              notes: patch.notes ?? saved.notes,
              version: saved.version + 1,
            };
          }
          return Response.json(saved);
        }
        if (path.endsWith('/exam-state')) return Response.json(exam);
        if (path.endsWith('/task-blocks'))
          return Response.json({ prelude: 'private', postlude: '' });
        return Response.json({ items: [admission], next_cursor: null });
      }),
    );
    const state = (await workspace())!;
    await state.refresh();
    state.edit({ title: 'mine' });
    saved = { ...saved, title: 'theirs2', version: 2 };
    await state.save();
    expect(state.state.metadata?.title).toBe('theirs2');
    saved = { ...saved, title: 'theirs3', notes: 'other field', version: 3 };
    await state.retry();
    expect(saved).toEqual({
      title: 'theirs3',
      notes: 'other field',
      version: 3,
    });
    expect(state.state.draft?.title).toBe('mine');
    expect(state.state.metadata?.title).toBe('theirs3');
    expect(state.state.conflict).toBe(true);
    await state.retry();
    expect(saved).toEqual({ title: 'mine', notes: 'other field', version: 4 });
    expect(patches.map((patch) => patch.expected_version)).toEqual([1, 2, 3]);
  });
  it('does not confirm a stale version when conflict refresh fails', async () => {
    wire();
    let saved = metadata;
    let failGet = false;
    let patches = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init: RequestInit) => {
        if (path.endsWith('/metadata')) {
          if (init.method === 'PATCH') {
            patches++;
            const patch = JSON.parse(String(init.body));
            if (patch.expected_version !== saved.version)
              return Response.json({}, { status: 409 });
            saved = {
              ...saved,
              title: patch.title,
              version: saved.version + 1,
            };
          } else if (failGet) return Response.json({}, { status: 503 });
          return Response.json(saved);
        }
        if (path.endsWith('/exam-state')) return Response.json(exam);
        if (path.endsWith('/task-blocks'))
          return Response.json({ prelude: '', postlude: '' });
        return Response.json({ items: [], next_cursor: null });
      }),
    );
    const state = (await workspace())!;
    await state.refresh();
    state.edit({ title: 'mine' });
    saved = { ...saved, title: 'theirs', version: 2 };
    failGet = true;
    await state.save();
    expect(state.state.conflictVersion).toBeUndefined();
    expect(state.state.draft?.title).toBe('mine');
    failGet = false;
    await state.retry();
    expect(patches).toBe(1);
    expect(state.state.conflictVersion).toBe(2);
    expect(state.state.metadata?.title).toBe('theirs');
    await state.retry(2);
    expect(saved.title).toBe('mine');
    expect(patches).toBe(2);
  });
  it.each([401, 403, 404, 410])(
    'clears all private data when task blocks return %i even if metadata succeeds',
    async (status) => {
      wire();
      const state = (await workspace())!;
      await state.refresh();
      expect(state.state.blocks?.prelude).toBe('private setup');
      const previous = fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (path: string, init: RequestInit) => {
          if (path.endsWith('/task-blocks'))
            return Response.json({}, { status });
          return previous(path, init);
        }),
      );
      await state.refresh();
      expect(state.state).toMatchObject({
        accessLost: true,
        admissions: [],
        busy: false,
      });
      expect(state.state.metadata).toBeUndefined();
      expect(state.state.blocks).toBeUndefined();
      expect(state.state.quota).toBeUndefined();
    },
  );
  it('clears private state immediately on a protected read denial despite a stalled read and late success', async () => {
    wire();
    const state = (await workspace())!;
    await state.refresh();
    state.edit({ title: 'private draft' });
    let finish!: (response: Response) => void;
    let readSignal!: AbortSignal;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init: RequestInit) => {
        if (path.endsWith('/metadata')) {
          readSignal = init.signal!;
          return new Promise<Response>((done) => (finish = done));
        }
        if (path.endsWith('/admissions?limit=50'))
          return Response.json({}, { status: 401 });
        if (path.endsWith('/exam-state'))
          return Response.json({}, { status: 503 });
        return Response.json({ prelude: 'late private', postlude: '' });
      }),
    );
    const pending = state.refresh();
    await vi.waitFor(() =>
      expect(state.state).toMatchObject({
        accessLost: true,
        admissions: [],
        busy: false,
      }),
    );
    expect(readSignal.aborted).toBe(true);
    expect(state.state.metadata).toBeUndefined();
    expect(state.state.draft).toBeUndefined();
    expect(state.state.quota).toBeUndefined();
    expect(state.state.blocks).toBeUndefined();
    finish(Response.json({ ...metadata, title: 'late private' }));
    await pending;
    expect(state.state.metadata).toBeUndefined();
  });
  it('clears a transient refresh error after successful protected reads', async () => {
    wire();
    const state = (await workspace())!;
    await state.refresh();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}, { status: 503 })),
    );
    await state.refresh();
    expect(state.state.error).toContain('503');
    wire();
    await state.refresh();
    expect(state.state.error).toBe('');
    expect(state.state.metadata).toEqual(metadata);
  });
  it('paginates lifetime admissions using a bounded page and opaque cursor', async () => {
    const calls = wire(false, true),
      state = (await workspace())!;
    await state.refresh();
    await state.loadMore();
    expect(state.state.admissions.map((row) => row.participant_id)).toEqual([
      'author-1',
      'author-2',
    ]);
    expect(state.state.nextCursor).toBeNull();
    expect(calls.at(-1)?.path).toBe(
      `/api/v1/rooms/${alias}/admissions?limit=50&cursor=opaque%2Bcursor`,
    );
  });
  it('retains the loaded admission pages during refresh', async () => {
    wire(false, true);
    const state = (await workspace())!;
    await state.refresh();
    await state.loadMore();
    await state.refreshAdmissions();
    expect(state.state.admissions.map((row) => row.participant_id)).toEqual([
      'author-1',
      'author-2',
    ]);
  });
  it('cancels a draft without sending PATCH', async () => {
    const calls = wire();
    const state = (await workspace())!;
    await state.refresh();
    state.edit({ title: 'Discard' });
    state.cancel();
    await state.save();
    expect(state.state.draft?.title).toBe('Task');
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
  });
  it('reset frees seat and preserves history author and revoked record; repeated reset is safe', async () => {
    const calls = wire(),
      state = (await workspace())!;
    await state.refresh();
    await state.revoke('author-1');
    await state.revoke('author-1');
    expect(state.state.quota?.active_seats).toBe(0);
    expect(state.state.admissions[0]).toMatchObject({
      participant_id: 'author-1',
      display_name: 'Student',
      revoked_at: '2026-12-22T13:00:00Z',
    });
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(2);
    expect(
      calls.some((call) =>
        /history|participants|clients|document/.test(call.path),
      ),
    ).toBe(false);
  });
  it('keeps refresh loading until all private reads settle when one endpoint fails', async () => {
    wire();
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        if (path.endsWith('/metadata')) return Response.json(metadata);
        if (path.endsWith('/task-blocks'))
          return Response.json({ prelude: '', postlude: '' });
        if (path.endsWith('/exam-state'))
          return Response.json(
            { error: { code: 'unavailable', message: 'Unavailable' } },
            { status: 503 },
          );
        return new Promise<Response>((done) => (finish = done));
      }),
    );
    const state = (await workspace())!;
    let settled = false;
    const pending = state.refresh().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const wasLoading = state.state.loading;
    const wasSettled = settled;
    finish(Response.json({ items: [admission], next_cursor: null }));
    await pending;
    expect(wasLoading).toBe(true);
    expect(wasSettled).toBe(false);
    expect(state.state.busy).toBe(false);
    expect(state.state.loading).toBe(false);
    expect(state.state.error).toBe('Unavailable');
  });
  it('aborted context discards late private responses', async () => {
    wire();
    const resolve: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((done) => resolve.push(done))),
    );
    const controller = new AbortController(),
      state = (await workspace('reviewer', true, controller.signal))!;
    const pending = state.refresh();
    controller.abort();
    resolve.forEach((done) => done(Response.json(metadata)));
    await pending;
    expect(state.state.metadata).toBeUndefined();
    expect(state.state.admissions).toEqual([]);
  });
});
