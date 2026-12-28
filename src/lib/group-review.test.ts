import { afterEach, expect, it, vi } from 'vitest';
import {
  groupReviewAPI,
  miniTimeline,
  type GroupReviewRow,
} from './group-review';
import { parseRoute } from './route';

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
