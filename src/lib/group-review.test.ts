import { afterEach, expect, it, vi } from 'vitest';
import {
  groupReviewAPI,
  ReviewOrderExpiredError,
  ReviewHistoryError,
  reviewRoomPatch,
  newReviewActionState,
  reviewToggleState,
  reviewActionIssues,
  reviewActionReason,
  submitReviewOperation,
  readReviewOperation,
  miniTimeline,
  type GroupReviewRow,
} from './group-review';
import type { ManagedRoom } from './classroom';
import {
  OperationPages,
  type Operation,
  type OperationItem,
} from './group-management';
import { parseRoute } from './route';
import { ApiError } from './api';

afterEach(() => vi.unstubAllGlobals());

it('separates administrator and link routes including direct room loads', () => {
  const id = '019b3f00-0000-7000-8000-000000000001';
  const room = '019b3f00-0000-7000-8000-000000000002';
  expect(parseRoute(`/group-review/${id}/rooms/${room}`)).toEqual({
    kind: 'groupReview',
    id,
    admin: false,
    roomID: room,
  });
  expect(parseRoute(`/admin/groups/${id}/review`)).toEqual({
    kind: 'groupReview',
    id,
    admin: true,
    roomID: undefined,
  });
  expect(parseRoute('/group-review/invalid')).toEqual({ kind: 'notFound' });
});

it('uses scoped credentials and fixed history cuts', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const fetch = vi
    .fn()
    .mockImplementation(async (url: string) =>
      Response.json(
        url.includes('/admissions?') ? { items: [], next_cursor: null } : {},
      ),
    );
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  const reviewer = groupReviewAPI('link', false);
  await reviewer.exchange('synthetic-secret', signal);
  await reviewer.overview('15m', signal);
  await reviewer.detail('room', signal);
  await reviewer.analytics('room', 5, signal);
  await reviewer.review('room', 5, 7, signal);
  await reviewer.revision('room', 5, 2, 4, signal);
  await reviewer.revision('room', 5, 2, undefined, signal);
  await reviewer.atTime('room', 5, '2026-12-27T10:00:00Z', signal);
  await reviewer.patch('room', { expected_version: 1, title: 'New' }, signal);
  await reviewer.close('room', signal);
  await reviewer.admissions('room', signal);
  await reviewer.revokeAdmission('room', 'participant', signal);
  const administrator = groupReviewAPI('group', true);
  await administrator.links(signal);
  await administrator.issue('label', true, null, signal);
  await administrator.revoke('link', signal);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/group-review/link/session',
    '/api/v1/group-review/link/overview?window=15m',
    '/api/v1/group-review/link/rooms/room',
    '/api/v1/group-review/link/rooms/room/history/analytics?max_points=80&through_event_seq=5',
    '/api/v1/group-review/link/rooms/room/history/review?through_event_seq=5&through_review_seq=7',
    '/api/v1/group-review/link/rooms/room/history/revisions/2?through_event_seq=5&at_event_seq=4',
    '/api/v1/group-review/link/rooms/room/history/revisions/2?through_event_seq=5',
    '/api/v1/group-review/link/rooms/room/history/at-time?through_event_seq=5&at=2026-12-27T10%3A00%3A00Z',
    '/api/v1/group-review/link/rooms/room/limits',
    '/api/v1/group-review/link/rooms/room/close',
    '/api/v1/group-review/link/rooms/room/admissions?limit=100',
    '/api/v1/group-review/link/rooms/room/admissions/participant',
    '/api/v1/admin/groups/group/review-links',
    '/api/v1/admin/groups/group/review-links',
    '/api/v1/admin/groups/group/review-links/link',
  ]);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    key: 'synthetic-secret',
  });
  expect(fetch.mock.calls[0][1].headers.get('X-PotamPad-CSRF')).toBe('1');
});

it('preserves both edit series in compact Timeline', () => {
  const row = {
    through_event_seq: 4,
    edits: [
      {
        started_at: '2026-12-27T10:00:00Z',
        ended_at: '2026-12-27T10:01:00Z',
        added: 42,
        deleted: 13,
      },
    ],
  } as GroupReviewRow;
  expect(miniTimeline(row)).toMatchObject({
    through_event_seq: 4,
    edits: row.edits,
    range_start_at: row.edits[0].started_at,
    range_end_at: row.edits[0].ended_at,
  });
  expect(miniTimeline({ ...row, edits: [] })).toMatchObject({
    range_start_at: null,
    range_end_at: null,
  });
});

it('loads compact run pages at one exact event and review cut', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        items: [{ kind: 'run', run: { run_id: 'one' } }],
        has_more: true,
        next: 1,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        items: [{ kind: 'run', run: { run_id: 'two' } }],
        has_more: false,
        next: 2,
      }),
    );
  vi.stubGlobal('fetch', fetch);
  expect(
    await groupReviewAPI('link', false).runs(
      'room',
      5,
      7,
      new AbortController().signal,
    ),
  ).toEqual([{ run_id: 'one' }, { run_id: 'two' }]);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/group-review/link/rooms/room/history/list?kind=run&compact_runs=true&through_event_seq=5&through_review_seq=7&limit=100',
    '/api/v1/group-review/link/rooms/room/history/list?kind=run&compact_runs=true&through_event_seq=5&through_review_seq=7&limit=100&after_item=1',
  ]);
});

it('loads every scoped admission page', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        items: [{ participant_id: 'one' }],
        next_cursor: 'next=token',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ items: [{ participant_id: 'two' }], next_cursor: null }),
    );
  vi.stubGlobal('fetch', fetch);
  expect(
    await groupReviewAPI('link', false).admissions(
      'room',
      new AbortController().signal,
    ),
  ).toEqual([{ participant_id: 'one' }, { participant_id: 'two' }]);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/group-review/link/rooms/room/admissions?limit=100',
    '/api/v1/group-review/link/rooms/room/admissions?limit=100&cursor=next%3Dtoken',
  ]);
});

it('sends scoped reviewer and admin operations with idempotency keys and cursor', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const fetch = vi
    .fn()
    .mockImplementation(async () => Response.json({ operation_id: 'op' }));
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  for (const [id, admin, base] of [
    ['group', true, '/api/v1/admin/groups/group/review-actions'],
    ['link', false, '/api/v1/group-review/link/actions'],
  ] as const) {
    const api = groupReviewAPI(id, admin);
    const input = {
      action: 'admission',
      enabled: false,
      room_id: 'room',
    } as const;
    await api.startAction(input, 'key', signal);
    const [url, init] = fetch.mock.lastCall!;
    expect(url).toBe(base);
    expect(JSON.parse(init.body)).toEqual(input);
    expect(init.headers.get('Idempotency-Key')).toBe('key');
    await api.readOperation('op', 'a=b', signal);
    expect(fetch.mock.lastCall![0]).toBe(base + '/op?limit=50&cursor=a%3Db');
    await api.readOperation('op', undefined, signal);
    expect(fetch.mock.lastCall![0]).toBe(base + '/op?limit=50');
  }
});

it('preserves independent maximum users and personal limit edits including clearing', () => {
  const room = {
    version: 2,
    title: 'Room',
    notes: 'Note',
    begin_at: null,
    end_at: null,
    time_limit_ms: null,
    max_users: null,
    effective_policy: { max_participants: 32 },
  } as unknown as ManagedRoom;
  const draft = { title: 'Room', notes: 'Note', begin: '', end: '' };
  expect(reviewRoomPatch(room, { ...draft, seats: 12 }, false)).toEqual({
    expected_version: 2,
    max_users: 12,
  });
  expect(reviewRoomPatch(room, { ...draft, limit: 10 }, false)).toEqual({
    expected_version: 2,
    time_limit_ms: 600000,
  });
  expect(
    reviewRoomPatch(
      { ...room, max_users: 12, time_limit_ms: 600000 },
      draft,
      false,
    ),
  ).toEqual({ expected_version: 2, max_users: null, time_limit_ms: null });
  expect(
    reviewRoomPatch(room, { ...draft, title: 'New', notes: 'Changed' }, true),
  ).toEqual({ expected_version: 2, title: 'New', notes: 'Changed' });
  expect(reviewRoomPatch(room, draft, true)).toEqual({ expected_version: 2 });
  expect(
    reviewRoomPatch(
      room,
      { ...draft, begin: '2027-01-01T10:00', end: '2027-01-01T11:00' },
      false,
    ),
  ).toEqual({
    expected_version: 2,
    begin_at: new Date(2027, 0, 1, 10).toISOString(),
    end_at: new Date(2027, 0, 1, 11).toISOString(),
  });
  for (const seats of [0, 33, 1.5])
    expect(() => reviewRoomPatch(room, { ...draft, seats }, false)).toThrow(
      'Maximum users',
    );
  expect(() =>
    reviewRoomPatch(
      { ...room, effective_policy: {} },
      { ...draft, seats: 0 },
      false,
    ),
  ).toThrow('Maximum users');
  for (const limit of [0, -1, 600000, 0.000001])
    expect(() => reviewRoomPatch(room, { ...draft, limit }, false)).toThrow(
      'personal limit',
    );
});

it('represents real uniform, mixed and unavailable room controls', () => {
  expect(reviewToggleState([])).toBe('unavailable');
  expect(reviewToggleState([true, true])).toBe('on');
  expect(reviewToggleState([false, false])).toBe('off');
  expect(reviewToggleState([true, false])).toBe('mixed');
});

it('collects failures across operation pages and excludes successful or already closed rooms', async () => {
  const item = (
    room_id: string,
    status: OperationItem['status'],
    code: string,
  ): OperationItem => ({ room_id, status, code, version: 1 });
  const base: Operation = {
    operation_id: 'op',
    state: 'completed',
    created_at: '',
    finished_at: '',
    counters: {
      total: 4,
      pending: 0,
      succeeded: 1,
      skipped: 2,
      conflict: 1,
      stopped: 0,
    },
    items: [
      item('ok', 'succeeded', 'applied'),
      item('closed', 'skipped', 'closed'),
    ],
    next_cursor: 'page2',
  };
  const page2 = {
    ...base,
    items: [
      item('no-limit', 'skipped', 'no_time_limit'),
      item('conflict', 'conflict', 'version_conflict'),
    ],
    next_cursor: null,
  };
  const read = vi.fn().mockResolvedValueOnce(base).mockResolvedValueOnce(page2);
  const pages = new OperationPages(read);
  const result = await readReviewOperation(
    pages,
    'op',
    () => true,
    () => true,
  );
  expect(result?.issues?.map((x) => x.room_id)).toEqual([
    'no-limit',
    'conflict',
  ]);
  expect(reviewActionIssues(result!.operation)).toEqual(result!.issues);
  expect(reviewActionReason(result!.issues![0])).toBe('No existing time limit');
  expect(reviewActionReason(result!.issues![1])).toBe(
    'Room changed during the operation',
  );
  const capped: Operation = {
    ...base,
    counters: {
      total: 2,
      pending: 0,
      succeeded: 2,
      skipped: 0,
      conflict: 0,
      stopped: 0,
    },
    items: [item('ok', 'succeeded', 'applied')],
    next_cursor: 'page2',
  };
  const cappedPages = new OperationPages(
    vi
      .fn()
      .mockResolvedValueOnce(capped)
      .mockResolvedValueOnce({
        ...capped,
        items: [item('capped', 'succeeded', 'capped_by_window')],
        next_cursor: null,
      }),
  );
  expect(
    (
      await readReviewOperation(
        cappedPages,
        'op',
        () => true,
        () => true,
        true,
      )
    )?.issues,
  ).toEqual([item('capped', 'succeeded', 'capped_by_window')]);

  expect(read.mock.calls[1][1]).toBe('page2');
  const stopped = item('stopped', 'stopped', 'unknown');
  expect(reviewActionReason(stopped)).toBe('Operation stopped');
  expect(reviewActionReason(item('skip', 'skipped', 'unknown'))).toBe(
    'Room was skipped',
  );
  expect(reviewActionReason(item('bad', 'conflict', 'unknown'))).toBe(
    'Could not apply the action',
  );
  for (const code of [
    'capped_by_window',
    'execution_unavailable',
    'out_of_scope',
    'deleted',
    'begin_locked',
    'invalid_time',
    'invalid_action',
    'authorization_revoked',
    'group_unavailable',
  ])
    expect(reviewActionReason(item('issue', 'conflict', code))).not.toBe(
      'Could not apply the action',
    );
  const pending = new OperationPages(
    vi.fn().mockResolvedValue({ ...base, state: 'running', next_cursor: null }),
  );
  expect(
    (
      await readReviewOperation(
        pending,
        'op',
        () => true,
        () => true,
      )
    )?.issues,
  ).toBeUndefined();
  const success = new OperationPages(
    vi.fn().mockResolvedValue({
      ...base,
      counters: {
        total: 1,
        pending: 0,
        succeeded: 1,
        skipped: 0,
        conflict: 0,
        stopped: 0,
      },
      next_cursor: null,
    }),
  );
  expect(
    (
      await readReviewOperation(
        success,
        'op',
        () => true,
        () => true,
      )
    )?.issues,
  ).toEqual([]);
  expect(
    await readReviewOperation(
      new OperationPages(vi.fn().mockResolvedValue(base)),
      'op',
      () => false,
      () => true,
    ),
  ).toBeUndefined();
  expect(
    await readReviewOperation(
      new OperationPages(vi.fn().mockResolvedValue(base)),
      'op',
      () => true,
      () => false,
    ),
  ).toBeUndefined();
});

it('keeps the original idempotency key and room scope on retry after a lost response', async () => {
  const state = newReviewActionState();
  const start = vi
    .fn()
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ operation_id: 'op' });
  const signal = new AbortController().signal;
  const input = { action: 'admission', enabled: false } as const;
  await expect(
    submitReviewOperation(state, start, signal, input, 'room'),
  ).rejects.toThrow('lost');
  expect(state.busy).toBe(false);
  expect(state.settled).toBe(true);
  await submitReviewOperation(
    state,
    start,
    signal,
    { action: 'close' },
    undefined,
    true,
  );
  expect(start.mock.calls[0][0]).toEqual({
    action: 'admission',
    enabled: false,
    room_id: 'room',
  });
  expect(start.mock.calls[1]).toEqual(start.mock.calls[0]);
  expect(state.operationId).toBe('op');
  expect(state.settled).toBe(false);
  const group = newReviewActionState();
  await submitReviewOperation(
    group,
    vi.fn().mockResolvedValue({ operation_id: 'all' }),
    signal,
    input,
    undefined,
  );
  expect(group.pendingInput).toEqual(input);
});

it('requests a bounded server page and preserves the stable order token', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  const fetch = vi.fn().mockImplementation(async () => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  const query = {
    window: '15m',
    sort: 'last_edit' as const,
    direction: 'desc' as const,
    search: 'Студент 01',
    filter: 'all',
    limit: 50,
  };
  const signal = new AbortController().signal;
  for (const admin of [true, false]) {
    const api = groupReviewAPI('scope', admin);
    await api.overview(query, signal);
    const first = new URL(fetch.mock.lastCall![0], location.origin);
    expect(first.pathname).toBe(
      `/api/v1/${admin ? 'admin/groups' : 'group-review'}/scope/overview`,
    );
    expect(Object.fromEntries(first.searchParams)).toEqual({
      ...query,
      limit: '50',
    });
    await api.overview(
      { ...query, order: 'order-token', cursor: 'next-page' },
      signal,
    );
    const page = new URL(fetch.mock.lastCall![0], location.origin);
    expect(page.searchParams.get('order')).toBe('order-token');
    expect(page.searchParams.get('cursor')).toBe('next-page');
    await api.detail('room', signal, 'all');
    expect(fetch.mock.lastCall![0]).toContain('/rooms/room?window=all');
    if (admin) {
      await api.roomLinks(signal);
      expect(fetch.mock.lastCall![0]).toBe(
        '/api/v1/admin/groups/scope/room-links',
      );
    }
  }
});

it('only treats invalid cursors from an existing overview order as recoverable order expiry', async () => {
  vi.stubGlobal('location', { origin: 'https://potampad.test' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        { error: { code: 'invalid_cursor', message: 'invalid cut' } },
        { status: 400, headers: { 'Retry-After': '3' } },
      ),
    ),
  );
  const signal = new AbortController().signal;
  const api = groupReviewAPI('link', false);
  const query = {
    window: '15m',
    sort: 'title' as const,
    direction: 'asc' as const,
    search: '',
    filter: 'all',
    limit: 50,
  };
  for (const existing of [{ order: 'order' }, { cursor: 'cursor' }]) {
    await expect(
      api.overview({ ...query, ...existing }, signal),
    ).rejects.toBeInstanceOf(ReviewOrderExpiredError);
  }
  const firstPageError = await api
    .overview(query, signal)
    .catch((error: unknown) => error);
  expect(firstPageError).toBeInstanceOf(ApiError);
  expect(firstPageError).not.toBeInstanceOf(ReviewOrderExpiredError);
  const historyError = await api
    .analytics('room', 5, signal)
    .catch((error: unknown) => error);
  const reported = new ReviewHistoryError(historyError);
  expect(reported).not.toBeInstanceOf(ReviewOrderExpiredError);
  expect(reported).toBeInstanceOf(ReviewHistoryError);
  expect(reported).toMatchObject({
    status: 400,
    code: 'invalid_cursor',
    retryAfterMs: 3000,
    message: 'Could not load room history: invalid cut',
  });
  const revoked = new ReviewHistoryError(
    new ApiError(401, 'session_required', 'revoked'),
  );
  expect(revoked).toMatchObject({ status: 401, code: 'session_required' });
  const missingHistory = new ReviewHistoryError(
    new ApiError(404, 'room_not_found', 'Not found', 2000),
  );
  expect(missingHistory).toBeInstanceOf(ReviewHistoryError);
  expect(missingHistory).toMatchObject({
    status: 404,
    code: 'room_not_found',
    retryAfterMs: 2000,
    message: 'Could not load room history: Not found',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        { error: { code: 'invalid_cursor', message: 'denied' } },
        { status: 401 },
      ),
    ),
  );
  const denied = await api
    .overview({ ...query, order: 'order' }, signal)
    .catch((error: unknown) => error);
  expect(denied).not.toBeInstanceOf(ReviewOrderExpiredError);
  expect(denied).toMatchObject({ status: 401, code: 'invalid_cursor' });
});
