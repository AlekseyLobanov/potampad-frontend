import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Operation } from './group-management';
import {
  temporalPatch,
  groupActionInput,
  boundaryChange,
  windowActionInput,
  startAction,
  readOperation,
  deleteGroup,
  putFile,
  downloadArtifact,
} from './group-management';
beforeEach(() => vi.stubGlobal('location', new URL('https://fixture.test')));
afterEach(() => vi.unstubAllGlobals());
it('preserves omission, null removal and UTC offsets with one optimistic version', () => {
  expect(
    temporalPatch(3, {
      begin: '2027-01-01T10:00+03:00',
      end: '2027-01-01T11:00+03:00',
    }),
  ).toEqual({
    expected_version: 3,
    begin_at: '2027-01-01T07:00:00.000Z',
    end_at: '2027-01-01T08:00:00.000Z',
  });
  expect(temporalPatch(3, { minutes: '' })).toEqual({
    expected_version: 3,
    time_limit_ms: null,
  });
  expect(() => temporalPatch(3, {})).toThrow();
});
it('group-actions retains key, exposes partial success and bounded outcome paging', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ operation_id: 'op' }, { status: 202 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        state: 'completed',
        counters: { succeeded: 1, conflict: 1 },
        items: [],
        next_cursor: null,
      }),
    );
  vi.stubGlobal('fetch', fetch);
  await startAction(
    'group',
    { action: 'extend', delta_ms: 60000 },
    'same',
    new AbortController().signal,
  );
  const operation = await readOperation(
    'op',
    'opaque',
    new AbortController().signal,
  );
  expect(operation.counters.conflict).toBe(1);
  expect(fetch.mock.calls[0][1].headers.get('Idempotency-Key')).toBe('same');
  expect(fetch.mock.calls[1][0]).toContain('limit=50&cursor=opaque');
});
it('accepts empty202 group deletion without parsing JSON or promising a poll', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', fetch);
  await deleteGroup('id', 'id', 'key', new AbortController().signal);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ confirm_id: 'id' });
});
it('keeps412 file conflicts explicit and sends quoted strong If-Match', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      Response.json({ error: { code: 'version_conflict' } }, { status: 412 }),
    );
  vi.stubGlobal('fetch', fetch);
  await expect(
    putFile(
      'rooms',
      'id',
      'data.csv',
      new Blob(['x']),
      'opaque',
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ status: 412 });
  expect(fetch.mock.calls[0][1].headers.get('If-Match')).toBe('"opaque"');
});
it('treats nonfinal ZIP as valid snapshot and failed JSON as an error rather than a file', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('zip', {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="potampad-group-id.zip"',
          'X-PotamPad-As-Of': '2027-01-01T00:00:00Z',
          'X-PotamPad-Is-Final': 'false',
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'archive_busy' } }, { status: 503 }),
    );
  vi.stubGlobal('fetch', fetch);
  expect(
    (
      await downloadArtifact(
        '/manage/groups/id/artifacts.zip',
        new AbortController().signal,
      )
    ).isFinal,
  ).toBe(false);
  await expect(
    downloadArtifact(
      '/manage/groups/id/artifacts.zip',
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ status: 503 });
});
it('surfaces expired authentication and preserves optimistic time conflict without retry', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'version_conflict' } }, { status: 409 }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'invalid_token' } }, { status: 401 }),
    );
  vi.stubGlobal('fetch', fetch);
  const { patchTime } = await import('./group-management');
  await expect(
    patchTime(
      'id',
      temporalPatch(4, { minutes: '1' }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    readOperation('op', undefined, new AbortController().signal),
  ).rejects.toMatchObject({ status: 401 });
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('keeps loaded outcome pages current and rejects late responses after disposal', async () => {
  const { OperationPages } = await import('./group-management');
  let deliver!: (value: unknown) => void;
  const base = {
    operation_id: 'op',
    state: 'running',
    created_at: 'now',
    finished_at: null,
    counters: {
      total: 2,
      pending: 1,
      succeeded: 1,
      skipped: 0,
      conflict: 0,
      stopped: 0,
    },
    items: [{ room_id: 'a', status: 'succeeded', code: 'applied', version: 2 }],
    next_cursor: 'second',
  };
  const read = vi
    .fn()
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce({
      ...base,
      items: [{ room_id: 'b', status: 'pending', code: null, version: null }],
      next_cursor: null,
    })
    .mockImplementationOnce(
      () => new Promise((resolve) => (deliver = resolve)),
    );
  const pages = new OperationPages(read);
  await pages.refresh('op');
  await pages.more('op');
  expect(pages.value?.items).toHaveLength(2);
  const pending = pages.refresh('op');
  pages.dispose();
  deliver({ ...base, state: 'completed' });
  await pending;
  expect(pages.value?.state).toBe('running');
});
it('rejects file collisions and byte/count overflow before creating a room', async () => {
  const { validateAttachments } = await import('./group-management');
  expect(() =>
    validateAttachments([
      { name: 'data.csv', size: 1 },
      { name: 'DATA.csv', size: 1 },
    ]),
  ).toThrow();
  expect(() =>
    validateAttachments([{ name: 'data.csv', size: 52428801 }]),
  ).toThrow();
  expect(() =>
    validateAttachments(
      Array.from({ length: 33 }, (_, i) => ({ name: `data${i}.csv`, size: 1 })),
    ),
  ).toThrow();
});
it('does not save a successful JSON error body disguised as a ZIP response', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response('{"error":{}}', {
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': 'attachment; filename="potampad-group-id.zip"',
          'X-PotamPad-As-Of': '2027-01-01T00:00:00Z',
          'X-PotamPad-Is-Final': 'false',
        },
      }),
    ),
  );
  await expect(
    downloadArtifact(
      '/manage/groups/id/artifacts.zip',
      new AbortController().signal,
    ),
  ).rejects.toThrow();
});
it('individual purge accepts204 with no body and uses only the selected immutable room ID', async () => {
  const { deleteManagedRoom } = await import('./group-management');
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  await deleteManagedRoom('room-id', new AbortController().signal);
  expect(fetch.mock.calls[0][0]).toBe('/api/v1/manage/rooms/room-id');
  expect(fetch.mock.calls[0][1].body).toBeUndefined();
});
it('poll refresh includes every previously loaded cursor and updates later-page outcomes', async () => {
  const { OperationPages } = await import('./group-management');
  const base = {
    operation_id: 'op',
    state: 'running',
    created_at: 'now',
    finished_at: null,
    counters: {
      total: 2,
      pending: 1,
      succeeded: 1,
      skipped: 0,
      conflict: 0,
      stopped: 0,
    },
    items: [{ room_id: 'a', status: 'succeeded', code: 'applied', version: 2 }],
    next_cursor: 'second',
  };
  const read = vi
    .fn()
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce({
      ...base,
      items: [{ room_id: 'b', status: 'pending', code: null, version: null }],
      next_cursor: null,
    })
    .mockResolvedValueOnce({
      ...base,
      state: 'completed',
      counters: { ...base.counters, pending: 0, succeeded: 2 },
    })
    .mockResolvedValueOnce({
      ...base,
      state: 'completed',
      items: [
        { room_id: 'b', status: 'succeeded', code: 'applied', version: 3 },
      ],
      next_cursor: null,
    });
  const model = new OperationPages(read);
  await model.refresh('op');
  await model.more('op');
  await model.refresh('op');
  expect(read.mock.calls.map((call) => call[1])).toEqual([
    undefined,
    'second',
    undefined,
    'second',
  ]);
  expect(model.value?.items[1]).toMatchObject({
    room_id: 'b',
    status: 'succeeded',
    version: 3,
  });
  model.dispose();
});

it.each(['completed', 'running', 'error'] as const)(
  'operation replacement owns pages and busy state when the old read ends as %s',
  async (ending) => {
    const { OperationPages } = await import('./group-management');
    const value = (
      id: string,
      version: number,
      cursor: string | null = null,
    ): Operation => ({
      operation_id: id,
      state: 'completed' as const,
      created_at: 'now',
      finished_at: 'now',
      counters: {
        total: 1,
        pending: 0,
        succeeded: 1,
        skipped: 0,
        conflict: 0,
        stopped: 0,
      },
      items: [
        {
          room_id: 'room',
          status: 'succeeded' as const,
          code: 'applied',
          version,
        },
      ],
      next_cursor: cursor,
    });
    let hold = false;
    const oldReads: {
      resolve: (value: Operation) => void;
      reject: (error: Error) => void;
      signal?: AbortSignal;
    }[] = [];
    let releaseNew!: (value: Operation) => void;
    const read = vi.fn((id: string, _cursor?: string, signal?: AbortSignal) => {
      if (!hold)
        return Promise.resolve(value(id, 2, _cursor ? null : 'old-page'));
      if (id === 'first')
        return new Promise<Operation>((resolve, reject) =>
          oldReads.push({ resolve, reject, signal }),
        );
      return new Promise<Operation>((resolve) => {
        releaseNew = resolve;
      });
    });
    const model = new OperationPages(read);
    await model.refresh('first');
    await model.more('first');
    hold = true;
    const old = model.refresh('first').catch((error: unknown) => error);
    const fresh = model.refresh('second');
    try {
      expect(read.mock.calls.at(-1)?.slice(0, 2)).toEqual([
        'second',
        undefined,
      ]);
      expect(oldReads).toHaveLength(2);
      expect(oldReads.every((entry) => entry.signal?.aborted)).toBe(true);
      expect(model.value).toBeUndefined();
      for (const entry of oldReads) {
        if (ending === 'error') entry.reject(new Error('old unavailable'));
        else entry.resolve({ ...value('first', 2), state: ending });
      }
      await old;
      const count = read.mock.calls.length;
      await model.refresh('second');
      expect(read).toHaveBeenCalledTimes(count); // An old finally must not release the new read.
      releaseNew(value('second', 3));
      await fresh;
      expect(model.value?.operation_id).toBe('second');
      expect(model.value?.items).toEqual(value('second', 3).items);
      expect(model.value?.next_cursor).toBeNull();
    } finally {
      for (const entry of oldReads) entry.resolve(value('first', 2));
      releaseNew?.(value('second', 3));
      await Promise.allSettled([old, fresh]);
      model.dispose();
    }
  },
);

it('validates every review action and encodes the optional room target', () => {
  const state = {
    minutes: '5',
    begin: '2027-01-01T10:00Z',
    end: '2027-01-01T11:00Z',
  };
  const now = Date.parse('2026-12-29T00:00Z');
  expect(groupActionInput({ ...state, action: 'close' })).toEqual({
    action: 'close',
  });
  expect(groupActionInput({ ...state, action: 'extend' }, 'room')).toEqual({
    action: 'extend',
    delta_ms: 300000,
    room_id: 'room',
  });
  expect(groupActionInput({ ...state, action: 'extend_both' })).toEqual({
    action: 'extend_both',
    delta_ms: 300000,
  });
  expect(
    groupActionInput({ ...state, action: 'deadline' }, undefined, now),
  ).toEqual({ action: 'deadline', deadline_at: '2027-01-01T11:00:00.000Z' });
  expect(groupActionInput({ ...state, action: 'window' })).toEqual({
    action: 'window',
    begin_at: '2027-01-01T10:00:00.000Z',
    end_at: '2027-01-01T11:00:00.000Z',
  });
  expect(
    groupActionInput({ ...state, action: 'window', begin: '', end: '' }),
  ).toEqual({ action: 'window', begin_at: null, end_at: null });
  expect(groupActionInput({ ...state, action: 'execution_enable' })).toEqual({
    action: 'execution',
    enabled: true,
  });
  expect(groupActionInput({ ...state, action: 'execution_disable' })).toEqual({
    action: 'execution',
    enabled: false,
  });
  expect(groupActionInput({ ...state, action: 'admission_enable' })).toEqual({
    action: 'admission',
    enabled: true,
  });
  expect(groupActionInput({ ...state, action: 'admission_disable' })).toEqual({
    action: 'admission',
    enabled: false,
  });
  for (const minutes of ['0', '-1', 'abc', '600000'])
    expect(() =>
      groupActionInput({ ...state, action: 'extend', minutes }),
    ).toThrow();
  for (const end of ['', '2026-12-01T00:00Z'])
    expect(() =>
      groupActionInput({ ...state, action: 'deadline', end }, undefined, now),
    ).toThrow();
  expect(groupActionInput({ ...state, action: 'window', end: '' })).toEqual({
    action: 'window',
    begin_at: '2027-01-01T10:00:00.000Z',
    end_at: null,
  });
  expect(() =>
    groupActionInput({ ...state, action: 'window', end: state.begin }),
  ).toThrow();
  expect(
    groupActionInput({ action: 'window', minutes: '', begin: state.begin }),
  ).toEqual({ action: 'window', begin_at: '2027-01-01T10:00:00.000Z' });
  expect(windowActionInput(undefined, '')).toEqual({
    action: 'window',
    end_at: null,
  });
  expect(windowActionInput('', undefined)).toEqual({
    action: 'window',
    begin_at: null,
  });
  expect(() => windowActionInput(undefined, undefined)).toThrow();
  expect(boundaryChange('keep', '')).toBeUndefined();
  expect(boundaryChange('clear', state.begin)).toBe('');
  expect(boundaryChange('set', state.begin)).toBe(state.begin);
  expect(() => boundaryChange('set', '')).toThrow();
  expect(temporalPatch(3, { begin: '' })).toEqual({
    expected_version: 3,
    begin_at: null,
  });
  expect(temporalPatch(3, { begin: state.begin, end: '' })).toEqual({
    expected_version: 3,
    begin_at: '2027-01-01T10:00:00.000Z',
    end_at: null,
  });
});
