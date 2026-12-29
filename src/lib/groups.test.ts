import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  utcInput,
  metadataInput,
  roomInput,
  profileChoices,
  ManagementPages,
  CreationAttempt,
  closeManagedRoom,
  ReviewerAddress,
  managedRooms,
} from './groups';
beforeEach(() => vi.stubGlobal('location', new URL('https://potampad.test')));
afterEach(() => vi.unstubAllGlobals());
const policy = {
  languages: ['python', 'go'],
  defaultLanguage: 'go',
  maxParticipants: 7,
  maxDocumentBytes: 16,
};
const draft = {
  title: 'Variant',
  notes: '',
  begin: '',
  end: '',
  minutes: '',
  maxUsers: '',
  language: 'go',
  content: '',
  runtime: '',
  prelude: '',
  postlude: '',
};
describe('group management available contracts', () => {
  it('generates idempotency keys in an insecure browser context', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: globalThis.crypto.getRandomValues.bind(
        globalThis.crypto,
      ),
    });
    const attempt = new CreationAttempt<{ title: string }, string>(
      async (_input, key) => key,
    );
    const result = await attempt.submit({ title: 'LAN group' });
    expect(await attempt.submit({ title: 'LAN group' })).toBe(result);
    expect(result).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
  });
  it('converts nonzero UTC offsets and local input and rejects invalid calendar dates', () => {
    expect(utcInput('2027-01-15T10:00:00+03:00')).toBe(
      '2027-01-15T07:00:00.000Z',
    );
    expect(utcInput('2027-01-15T10:00')).toBe(
      new Date(2027, 0, 15, 10).toISOString(),
    );
    expect(utcInput('')).toBeNull();
    for (const value of [
      '2027-02-30T10:00',
      '2027-01-01',
      '2027-01-15T25:00Z',
      'junk',
    ])
      expect(() => utcInput(value)).toThrow();
  });
  it('bounds Unicode codepoints and UTF8 bytes, rejects malformed Unicode and NUL', () => {
    expect(metadataInput('😀'.repeat(200), 'я'.repeat(8192))).toEqual({
      title: '😀'.repeat(200),
      notes: 'я'.repeat(8192),
    });
    for (const [title, notes] of [
      ['😀'.repeat(201), ''],
      ['', 'я'.repeat(8193)],
      ['\ud800', ''],
      ['', '\0'],
    ])
      expect(() => metadataInput(title, notes)).toThrow();
  });
  it('validates independent window boundaries, positive bounded duration, seats and content limits', () => {
    expect(
      roomInput(
        {
          ...draft,
          begin: '2027-01-15T10:00+03:00',
          end: '2027-01-15T11:00+03:00',
          minutes: '1',
          maxUsers: '7',
        },
        policy,
      ),
    ).toMatchObject({
      begin_at: '2027-01-15T07:00:00.000Z',
      end_at: '2027-01-15T08:00:00.000Z',
      time_limit_ms: 60000,
      max_users: 7,
    });
    expect(
      roomInput({ ...draft, begin: '2027-01-15T10:00' }, policy),
    ).toMatchObject({ begin_at: new Date(2027, 0, 15, 10).toISOString() });
    expect(
      roomInput({ ...draft, begin: '2027-01-15T10:00' }, policy),
    ).not.toHaveProperty('end_at');
    expect(
      roomInput({ ...draft, end: '2027-01-15T11:00' }, policy),
    ).not.toHaveProperty('begin_at');
    for (const change of [
      { begin: '2027-01-15T10:00', end: '2027-01-15T09:00' },
      { minutes: '0' },
      { minutes: '525601' },
      { maxUsers: '8' },
      { maxUsers: '1.5' },
      { content: 'я'.repeat(9) },
      { language: 'javascript' },
    ])
      expect(() => roomInput({ ...draft, ...change }, policy)).toThrow();
  });
  it('sends profile ID only, pins Python for profile or blocks and bounds each block', () => {
    expect(
      roomInput({ ...draft, runtime: 'python-ml' }, policy, ['python-ml']),
    ).toMatchObject({ runtime: 'python-ml', language: 'python' });
    expect(roomInput({ ...draft, prelude: 'x' }, policy)).toMatchObject({
      language: 'python',
      prelude: 'x',
    });
    expect(() =>
      roomInput({ ...draft, runtime: 'retained-digest' }, policy, [
        'python-ml',
      ]),
    ).toThrow();
    expect(() =>
      roomInput({ ...draft, postlude: 'я'.repeat(32769) }, policy),
    ).toThrow();
    expect(
      profileChoices({
        runtime_profiles: [
          { language: 'python', profile_id: 'python-ml' },
          { language: 'python', profile_id: 'python-ml' },
          { language: 'go', profile_id: null },
          { language: 'python', profile_id: 'unapproved' },
        ],
      }),
    ).toEqual(['python-ml']);
  });
  it('preserves all three code drafts in one Python creation payload', () => {
    expect(
      roomInput(
        {
          ...draft,
          content: 'main()',
          prelude: 'setup()',
          postlude: 'check()',
        },
        policy,
      ),
    ).toMatchObject({
      language: 'python',
      content: 'main()',
      prelude: 'setup()',
      postlude: 'check()',
    });
  });
  it('retains the same idempotency key and payload on retry, creates a new key after editing', async () => {
    const operation = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ id: 'created' });
    const attempt = new CreationAttempt(operation);
    await expect(attempt.submit({ title: 'one' })).rejects.toThrow('offline');
    await attempt.submit({ title: 'one' });
    await attempt.submit({ title: 'two' });
    expect(operation.mock.calls[0][1]).toBe(operation.mock.calls[1][1]);
    expect(operation.mock.calls[2][1]).not.toBe(operation.mock.calls[1][1]);
  });
  it('pages with original query and opaque cursor, deduplicates IDs and resets search', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({
        items: [{ id: 'one' }],
        next_cursor: 'opaque+/=',
      })
      .mockResolvedValueOnce({
        items: [{ id: 'one' }, { id: 'two' }],
        next_cursor: null,
      })
      .mockResolvedValueOnce({ items: [], next_cursor: null });
    const pages = new ManagementPages(load);
    await pages.load('old');
    await pages.load('ignored', true);
    expect(load.mock.calls[1].slice(0, 2)).toEqual(['old', 'opaque+/=']);
    expect(pages.page.items.map((x) => x.id)).toEqual(['one', 'two']);
    await pages.load('new');
    expect(load.mock.calls[2].slice(0, 2)).toEqual(['new', undefined]);
    pages.dispose();
  });
  it('rejects late page responses after disposal', async () => {
    let deliver!: (value: {
      items: { id: string }[];
      next_cursor: null;
    }) => void;
    const pages = new ManagementPages<{ id: string }>(
      () => new Promise((resolve) => (deliver = resolve)),
    );
    const pending = pages.load('');
    pages.dispose();
    deliver({ items: [{ id: 'late' }], next_cursor: null });
    await pending;
    expect(pages.page.items).toEqual([]);
  });
  it('uses actual bounded alias filter and B5 close endpoint', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ items: [], next_cursor: null }))
      .mockResolvedValueOnce(
        Response.json({
          room_id: 'room/id',
          status: 'closed',
          closed_at: '2027-01-01T00:00:00Z',
          closed_by: 'admin',
          close_reason: 'admin_closed',
          final_revision: 0,
          final_event_seq: 1,
        }),
      );
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await managedRooms('alias', 'opaque+/=', signal, 'group-id');
    await closeManagedRoom('room/id', signal);
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/v1/manage/groups/group-id/rooms?limit=50&alias=alias&cursor=opaque%2B%2F%3D',
    );
    expect(fetch.mock.calls[1][0]).toBe('/api/v1/manage/rooms/room%2Fid/close');
    expect(fetch.mock.calls[1][1].method).toBe('POST');
  });
  it('formats local dates with seconds and relative deadlines', async () => {
    const { localDateInput, relativeTime } = await import('./groups');
    const original = '2027-01-15T07:00:12Z';
    expect(Date.parse(utcInput(localDateInput(original))!)).toBe(
      Date.parse(original),
    );
    expect(localDateInput(null)).toBe('');
    expect(
      relativeTime('2027-01-15T07:30:00Z', Date.parse('2027-01-15T07:00:00Z')),
    ).toBe('in 30 minutes');
    expect(
      relativeTime('2027-01-15T06:00:00Z', Date.parse('2027-01-15T07:00:00Z')),
    ).toBe('1 hour ago');
  });
  it('rejects a missing DST hour and preserves seconds in local time', async () => {
    const { localDateInput } = await import('./groups');
    vi.stubEnv('TZ', 'America/New_York');
    try {
      expect(() => utcInput('2027-03-14T02:30:00')).toThrow(
        'This local time does not exist',
      );
      expect(localDateInput('2027-03-14T07:30:12Z')).toBe(
        '2027-03-14T03:30:12',
      );
      expect(utcInput('2027-03-14T03:30:12')).toBe('2027-03-14T07:30:12.000Z');
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('passes the sort mode to each managed room page', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ items: [], next_cursor: null }));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await managedRooms('', 'page', signal, 'group-id', {
      sort: 'activity',
      direction: 'desc',
    });
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/v1/manage/groups/group-id/rooms?limit=50&cursor=page&sort=activity&direction=desc',
    );
  });
  it('drops reviewer addresses on close or disposal and rejects late results', () => {
    const address = new ReviewerAddress();
    const old = address.begin();
    address.show('secret-url', old);
    expect(address.value).toBe('secret-url');
    address.clear();
    expect(address.value).toBe('');
    address.begin();
    address.show('stale-secret', old);
    expect(address.value).toBe('');
    address.dispose();
    address.show('late-secret', old);
    expect(address.value).toBe('');
  });
});

describe('authoritative paging metadata', () => {
  it('retains exact-resource reconciliation across a third page and an already pending stale continuation', async () => {
    type Item = { id: string; title: string; version: number };
    let deliver!: (page: { items: Item[]; next_cursor: null }) => void;
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        items: [{ id: 'one', title: 'first', version: 1 }],
        next_cursor: 'second',
      })
      .mockResolvedValueOnce({
        items: [{ id: 'two', title: 'Geometry', version: 1 }],
        next_cursor: 'third',
      })
      .mockImplementationOnce(
        () => new Promise((resolve) => (deliver = resolve)),
      );
    const pages = new ManagementPages<Item>(read);
    await pages.load('');
    await pages.load('', true);
    const continuation = pages.load('', true);
    pages.reconcile({ id: 'two', title: 'Remote rename', version: 3 });
    deliver({
      items: [
        { id: 'two', title: 'stale reply', version: 1 },
        { id: 'three', title: 'third', version: 1 },
      ],
      next_cursor: null,
    });
    await continuation;
    expect(pages.page.items.find((item) => item.id === 'two')).toEqual({
      id: 'two',
      title: 'Remote rename',
      version: 3,
    });
    expect(pages.page.items.map((item) => item.id)).toEqual([
      'one',
      'two',
      'three',
    ]);
    pages.dispose();
  });
});
it('omits untouched optional creation fields so server defaults remain authoritative', () => {
  expect(
    roomInput({ ...draft, language: policy.defaultLanguage }, policy),
  ).not.toHaveProperty('max_users');
  expect(
    roomInput({ ...draft, language: policy.defaultLanguage }, policy),
  ).not.toHaveProperty('time_limit_ms');
  expect(
    roomInput({ ...draft, language: policy.defaultLanguage }, policy),
  ).not.toHaveProperty('begin_at');
  expect(
    roomInput({ ...draft, language: policy.defaultLanguage }, policy),
  ).not.toHaveProperty('language');
});
it('accepts and preserves microseconds in server UTC timestamps and explicit offsets', () => {
  expect(utcInput('2027-01-15T10:00:00.123456+03:00')).toBe(
    '2027-01-15T07:00:00.123456Z',
  );
});
