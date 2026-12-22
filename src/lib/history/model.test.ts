import { describe, expect, it, vi } from 'vitest';
import type { RoomDocument } from '../contracts';
import {
  authorLabel,
  contextTimeRange,
  feedAuthor,
  reviewListQuery,
  HistoryModel,
  type ClosedRoom,
  type ContextInterval,
  type HistoryRun,
} from './model';

const revision = (id: number): RoomDocument => ({
  revision: id,
  event_seq: id + 1,
  text: `edit ${id}\n`,
  language: 'python',
});

it('formats context bounds in the requested timezone and preserves unknown bounds', () => {
  const interval: ContextInterval = {
    id: 'interval',
    participant_id: 'p',
    display_name: 'Sam',
    kind: 'window_unfocused',
    source: 'browser',
    observed_at: '2026-12-19T10:00:00Z',
    started_at: '2026-12-19T10:00:00Z',
    ended_at: null,
    finished: false,
    review_seq: 1,
  };
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'Europe/Moscow',
  });
  expect(contextTimeRange(interval, time)).toBe('13:00:00 – Ongoing');
  expect(
    contextTimeRange({ ...interval, started_at: null, finished: true }, time),
  ).toBe('Unknown start – Unknown end');
  expect(
    contextTimeRange(
      { ...interval, ended_at: '2026-12-19T10:00:42Z', finished: true },
      time,
    ),
  ).toBe('13:00:00 – 13:00:42');
});
const closed: ClosedRoom = {
  room_id: 'room',
  status: 'closed',
  closed_at: '2026-12-19T10:00:00Z',
  closed_by: 'reviewer',
  final_revision: 10,
  final_event_seq: 12,
};

const recordedRun = (run_id: string, start_seq: number): HistoryRun => ({
  run_id,
  start_seq,
  revision: 0,
  language: 'python',
  participant_id: 'author',
  started_at: '2026-12-19T10:00:00Z',
  finished_at: null,
  result: null,
});

const reviewCut = (through_event_seq: number) => ({
  through_event_seq,
  through_review_seq: 0,
});

const runDocument = (run: HistoryRun): RoomDocument => ({
  ...revision(run.revision),
  event_seq: run.start_seq,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('history authors', () => {
  it('prefers the event name and falls back for older servers', () => {
    expect(authorLabel('user-f174', 'Sam <猫>', 'Casey')).toBe('Sam <猫>');
    expect(authorLabel('user-f174', undefined, 'Casey')).toBe('Casey');
    expect(authorLabel('user-f174')).toBe('Participant f174');
  });

  it('keeps different participant IDs with the same name', () => {
    const run = { ...recordedRun('one', 5), author_display_name: 'Sam' };
    const pending_group = {
      first_revision: 1,
      last_revision: 1,
      author: 'another-id',
      author_display_name: 'Sam',
      type: 'Inserted code',
      started_at: run.started_at,
      updated_at: run.started_at,
      added: 1,
      deleted: 0,
      op_count: 1,
    };
    expect(feedAuthor({ kind: 'run', run })).toEqual({
      id: 'author',
      name: 'Sam',
    });
    expect(feedAuthor({ kind: 'edit', pending_group })).toEqual({
      id: 'another-id',
      name: 'Sam',
    });
  });
});

describe('history isolation', () => {
  it('ignores a late revision response after Live while live text keeps changing', async () => {
    const request = deferred<RoomDocument>();
    const show = vi.fn();
    const history = new HistoryModel(
      { read: () => request.promise, close: async () => closed },
      show,
    );
    const selection = history.selectRevision(2);
    const live = revision(11);
    history.returnToLive();
    request.resolve(revision(2));
    await selection;
    expect(show).toHaveBeenLastCalledWith({ kind: 'live' });
    expect(show).not.toHaveBeenCalledWith({
      kind: 'revision',
      document: revision(2),
    });
    expect(live.text).toBe('edit 11\n');
  });

  it('keeps reviewer selections independent', async () => {
    const services = {
      read: async (id: number) => revision(id),
      close: async () => closed,
    };
    const first = vi.fn();
    const second = vi.fn();
    const left = new HistoryModel(services, first);
    const right = new HistoryModel(services, second);
    await Promise.all([left.selectRevision(2), right.selectRevision(5)]);
    expect(first).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: revision(2),
    });
    expect(second).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: revision(5),
    });
  });

  it('preserves the displayed frame when playback cancels a pending selection', async () => {
    const loading = deferred<RoomDocument>();
    const show = vi.fn();
    const history = new HistoryModel(
      {
        read: (id) =>
          id === 1 ? Promise.resolve(revision(1)) : loading.promise,
        close: async () => closed,
      },
      show,
    );
    expect(await history.selectRevision(1)).toBe(true);
    const selected = history.selectRevision(2);
    history.cancelSelection();
    loading.resolve(revision(2));
    expect(await selected).toBe(false);
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: revision(1),
    });
  });

  it('selects runs at revision zero by their distinct start sequences', async () => {
    const first = recordedRun('first', 2);
    const second = recordedRun('second', 5);
    const read = vi.fn(async (id: number, _: AbortSignal, atEvent?: number) =>
      atEvent === undefined
        ? revision(id)
        : { ...revision(id), event_seq: atEvent },
    );
    const show = vi.fn();
    const history = new HistoryModel({ read, close: async () => closed }, show);
    for (const run of [first, second]) {
      expect(await history.selectRun(run)).toBe(true);
      expect(read).toHaveBeenLastCalledWith(
        0,
        expect.any(AbortSignal),
        run.start_seq,
      );
      expect(show).toHaveBeenLastCalledWith({
        kind: 'revision',
        document: runDocument(run),
        run,
      });
    }
    expect(await history.selectRevision(0)).toBe(true);
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: revision(0),
    });
  });

  it('ignores a late run response after selecting Final', async () => {
    const run = recordedRun('late', 2);
    const pending = deferred<RoomDocument>();
    const read = vi.fn((id: number, _: AbortSignal, atEvent?: number) =>
      atEvent === undefined ? Promise.resolve(revision(id)) : pending.promise,
    );
    const show = vi.fn();
    const history = new HistoryModel({ read, close: async () => closed }, show);

    const selected = history.selectRun(run);
    expect(await history.selectRevision(closed.final_revision)).toBe(true);
    expect(read.mock.calls[0]?.[1].aborted).toBe(true);
    pending.resolve(runDocument(run));
    expect(await selected).toBe(false);
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: revision(closed.final_revision),
    });
  });

  it('restores the previous run with its document when selection is cancelled', async () => {
    const run = recordedRun('shown', 2);
    const pending = deferred<RoomDocument>();
    const read = vi
      .fn()
      .mockResolvedValueOnce(runDocument(run))
      .mockReturnValueOnce(pending.promise);
    const show = vi.fn();
    const history = new HistoryModel({ read, close: async () => closed }, show);

    expect(await history.selectRun(run)).toBe(true);
    const selected = history.selectRevision(1);
    history.cancelSelection();
    expect(read.mock.calls[1]?.[1].aborted).toBe(true);
    pending.resolve(revision(1));
    expect(await selected).toBe(false);
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: runDocument(run),
      run,
    });
  });

  it.each(['read error', 'wrong revision', 'wrong start sequence'])(
    'does not show the requested run after %s',
    async (failure) => {
      const first = recordedRun('shown', 2);
      const next = recordedRun('unavailable', 5);
      const read = vi.fn().mockResolvedValueOnce(runDocument(first));
      if (failure === 'read error')
        read.mockRejectedValueOnce(new Error('Unavailable'));
      else if (failure === 'wrong revision')
        read.mockResolvedValueOnce({ ...runDocument(next), revision: 1 });
      else read.mockResolvedValueOnce(runDocument(first));
      const show = vi.fn();
      const history = new HistoryModel(
        { read, close: async () => closed },
        show,
      );

      expect(await history.selectRun(first)).toBe(true);
      expect(await history.selectRun(next)).toBe(false);
      expect(show).toHaveBeenLastCalledWith({
        kind: 'error',
        revision: 0,
        document: runDocument(first),
      });
    },
  );

  it('coalesces repeated close and does not change the local draft', async () => {
    const liveDraft = { text: 'not yet acknowledged' };
    const close = vi.fn().mockResolvedValue(closed);
    const history = new HistoryModel(
      { read: async (id) => revision(id), close },
      vi.fn(),
    );
    const replies = await Promise.all([
      history.closeRoom(),
      history.closeRoom(),
    ]);
    expect(replies).toEqual([closed, closed]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(liveDraft.text).toBe('not yet acknowledged');
  });

  it('hydrates finished summaries once and does not expose their output at an older cut', async () => {
    const pending = recordedRun('summary', 3);
    const summary: HistoryRun = {
      ...pending,
      finished_at: '2026-12-19T10:00:02Z',
      status: 'completed',
    };
    const full: HistoryRun = {
      ...summary,
      result: {
        run_id: summary.run_id,
        status: 'completed',
        stdout: 'output',
        stderr: '',
        duration_ms: 2,
      },
    };
    const readRun = vi.fn().mockResolvedValue(full);
    const show = vi.fn();
    const model = new HistoryModel(
      {
        read: async () => runDocument(summary),
        readRun,
        close: async () => closed,
      },
      show,
    );
    expect(await model.selectRun(summary, 4)).toBe(true);
    expect(await model.selectRun(summary, 5)).toBe(true);
    expect(readRun).toHaveBeenCalledExactlyOnceWith(
      summary,
      4,
      expect.any(AbortSignal),
    );
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: runDocument(summary),
      run: full,
    });
    expect(await model.selectRun(pending, 3)).toBe(true);
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: runDocument(summary),
      run: pending,
    });
  });
});

it('pins both cuts when changing detail and uses the next cursor only on load more', () => {
  const page = { through_event_seq: 42, through_review_seq: 7, next: 10 };
  const changed = reviewListQuery('revisions', 'run', page, false);
  expect(Object.fromEntries(changed)).toEqual({
    detail: 'revisions',
    kind: 'run',
    compact_runs: 'true',
    through_event_seq: '42',
    through_review_seq: '7',
  });
  const notes = reviewListQuery('groups', 'notes', page, true);
  expect(notes.get('after_item')).toBe('10');
  expect(notes.get('kind')).toBe('notes');
  expect(reviewListQuery('episodes', '').has('through_event_seq')).toBe(false);
});

it('refreshes only the selected run at the accepted cut and caches the result', async () => {
  const running = recordedRun('running', 3);
  const finished: HistoryRun = {
    ...running,
    finished_at: '2026-12-19T10:00:02Z',
    status: 'completed',
    result: {
      run_id: 'running',
      status: 'completed',
      stdout: 'hello',
      stderr: '',
      duration_ms: 2,
    },
  };
  const readRun = vi.fn().mockResolvedValue(finished);
  const read = vi.fn(async () => runDocument(running));
  const show = vi.fn();
  const model = new HistoryModel(
    { read, readRun, close: async () => closed },
    show,
  );
  const panel = new AbortController();
  await model.selectRun(running, 3);
  await model.refreshSelectedRun(reviewCut(3), panel.signal);
  expect(readRun).not.toHaveBeenCalled();
  await model.refreshSelectedRun(reviewCut(6), panel.signal);
  expect(readRun).toHaveBeenCalledExactlyOnceWith(
    running,
    6,
    expect.any(AbortSignal),
  );
  expect(read).toHaveBeenCalledTimes(1);
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: runDocument(running),
    run: finished,
  });
  await model.selectRun({ ...finished, result: null }, 6);
  expect(readRun).toHaveBeenCalledTimes(1);
  await model.selectRun(running, 3);
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: runDocument(running),
    run: running,
  });
});

it.each(['newer cut', 'other run', 'Live', 'Final', 'hide'] as const)(
  'ignores a late result after %s',
  async (change) => {
    const running = recordedRun('running', 3);
    const finished: HistoryRun = {
      ...running,
      finished_at: '2026-12-19T10:00:02Z',
      result: {
        run_id: 'running',
        status: 'completed',
        stdout: 'hello',
        stderr: '',
        duration_ms: 2,
      },
    };
    const delayed = deferred<HistoryRun>();
    const readRun = vi
      .fn()
      .mockImplementationOnce(() => delayed.promise)
      .mockResolvedValue(running);
    const show = vi.fn();
    const model = new HistoryModel(
      {
        read: async (id, _, event) => ({
          ...revision(id),
          event_seq: event ?? id + 1,
        }),
        readRun,
        close: async () => closed,
      },
      show,
    );
    const panel = new AbortController();
    await model.selectRun(running, 3);
    const refresh = model.refreshSelectedRun(reviewCut(5), panel.signal);
    switch (change) {
      case 'newer cut':
        await model.refreshSelectedRun(reviewCut(6), panel.signal);
        break;
      case 'other run':
        await model.selectRun(recordedRun('other', 7), 7);
        break;
      case 'Live':
        model.returnToLive();
        break;
      case 'Final':
        await model.selectRevision(
          closed.final_revision,
          closed.final_event_seq,
        );
        break;
      case 'hide':
        panel.abort();
        break;
    }
    const before = show.mock.calls.length;
    delayed.resolve(finished);
    await refresh;
    expect(show).toHaveBeenCalledTimes(before);
  },
);

it('cancels panel selections on hide without discarding a Final selection', async () => {
  const panelRead = deferred<RoomDocument>();
  const finalRead = deferred<RoomDocument>();
  const read = vi
    .fn()
    .mockReturnValueOnce(panelRead.promise)
    .mockReturnValueOnce(finalRead.promise);
  const show = vi.fn();
  const model = new HistoryModel({ read, close: async () => closed }, show);
  const panelSelection = model.selectRevision(1, undefined, true);
  model.cancelPanelSelection();
  panelRead.resolve(revision(1));
  await expect(panelSelection).resolves.toBe(false);
  expect(show).toHaveBeenLastCalledWith({ kind: 'live' });
  const finalSelection = model.selectRevision(
    closed.final_revision,
    closed.final_event_seq,
  );
  model.cancelPanelSelection();
  const finalDocument = {
    ...revision(closed.final_revision),
    event_seq: closed.final_event_seq,
  };
  finalRead.resolve(finalDocument);
  await expect(finalSelection).resolves.toBe(true);
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: finalDocument,
  });
});

it('keeps a completed run visible when the feed fails and retries the output', async () => {
  const running = recordedRun('running', 3);
  const completed: HistoryRun = {
    ...running,
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const full: HistoryRun = {
    ...completed,
    result: {
      run_id: 'running',
      status: 'completed',
      stdout: 'hello',
      stderr: '',
      duration_ms: 2,
    },
  };
  const readRun = vi
    .fn()
    .mockRejectedValueOnce(new Error('503'))
    .mockResolvedValue(full);
  const show = vi.fn();
  const model = new HistoryModel(
    {
      read: async () => runDocument(running),
      readRun,
      close: async () => closed,
    },
    show,
  );
  const panel = new AbortController();
  await model.selectRun(running, 3);
  await model.refreshSelectedRun(reviewCut(6), panel.signal, [completed]);
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: runDocument(running),
    run: completed,
  });
  await model.refreshSelectedRun(reviewCut(6), panel.signal, [completed]);
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: runDocument(running),
    run: full,
  });
  await model.selectRun(completed, 6);
  expect(readRun).toHaveBeenCalledTimes(2);
});

it('does not publish the old run completion summary when its feed fails after a switch', async () => {
  const running = recordedRun('running', 3);
  const other = recordedRun('other', 8);
  const completed: HistoryRun = {
    ...running,
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  let fail!: (reason: Error) => void;
  const delayed = new Promise<HistoryRun>((_, reject) => {
    fail = reject;
  });
  const show = vi.fn();
  const model = new HistoryModel(
    {
      read: async (id, _, event) => ({
        ...revision(id),
        event_seq: event ?? id + 1,
      }),
      readRun: async () => delayed,
      close: async () => closed,
    },
    show,
  );
  await model.selectRun(running, 3);
  const refreshing = model.refreshSelectedRun(
    reviewCut(6),
    new AbortController().signal,
    [completed],
  );
  await model.selectRun(other, 8);
  fail(new Error('503'));
  await refreshing;
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: runDocument(other),
    run: other,
  });
});

it('publishes ready output while the targeted summary is pending and never downgrades it', async () => {
  const running = recordedRun('running', 3);
  const completed: HistoryRun = {
    ...running,
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const full: HistoryRun = {
    ...completed,
    result: {
      run_id: 'running',
      status: 'completed',
      stdout: 'hello',
      stderr: '',
      duration_ms: 2,
    },
  };
  const delayed = deferred<HistoryRun>();
  const readRun = vi.fn().mockResolvedValue(full);
  const show = vi.fn();
  const model = new HistoryModel(
    {
      read: async () => runDocument(running),
      readRun,
      readRunSummary: () => delayed.promise,
      close: async () => closed,
    },
    show,
  );
  await model.selectRun(running, 3);
  const pending = model.refreshSelectedRun(
    reviewCut(6),
    new AbortController().signal,
  );
  await vi.waitFor(() => {
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: runDocument(running),
      run: full,
    });
  });
  const updates = show.mock.calls.length;
  delayed.resolve(completed);
  await pending;
  expect(show).toHaveBeenCalledTimes(updates);
  await model.refreshSelectedRun(reviewCut(7), new AbortController().signal);
  expect(readRun).toHaveBeenCalledTimes(1);
});

it('stops showing pending run output when History is hidden', async () => {
  const running = recordedRun('running', 3);
  const completed: HistoryRun = {
    ...running,
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const delayed = deferred<HistoryRun>();
  const show = vi.fn();
  const model = new HistoryModel(
    {
      read: async () => runDocument(running),
      readRun: () => delayed.promise,
      close: async () => closed,
    },
    show,
  );
  const panel = new AbortController();
  await model.selectRun(running, 3);
  const refreshing = model.refreshSelectedRun(reviewCut(6), panel.signal, [
    completed,
  ]);
  const revision = {
    kind: 'revision',
    document: runDocument(running),
    run: completed,
  };
  await vi.waitFor(() =>
    expect(show).toHaveBeenLastCalledWith({
      ...revision,
      runOutputPending: true,
    }),
  );
  panel.abort();
  expect(show).toHaveBeenLastCalledWith(revision);
  delayed.resolve({
    ...completed,
    result: {
      run_id: 'running',
      status: 'completed',
      stdout: 'late',
      stderr: '',
      duration_ms: 2,
    },
  });
  await refreshing;
  expect(show).toHaveBeenLastCalledWith(revision);
});

it('publishes the selected document while a completed run feed is stalled, then ignores its late failure', async () => {
  const run: HistoryRun = {
    ...recordedRun('running', 3),
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const full: HistoryRun = {
    ...run,
    result: {
      run_id: 'running',
      status: 'completed',
      stdout: 'hello',
      stderr: '',
      duration_ms: 2,
    },
  };
  const document = deferred<RoomDocument>();
  let rejectOld!: (reason: Error) => void;
  const old = new Promise<HistoryRun>((_, reject) => {
    rejectOld = reject;
  });
  const readRun = vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce(full);
  const show = vi.fn();
  const model = new HistoryModel(
    { read: () => document.promise, readRun, close: async () => closed },
    show,
  );
  const selecting = model.selectRun(run, 6, true);
  expect(readRun).toHaveBeenCalledTimes(1);
  document.resolve(runDocument(run));
  await expect(selecting).resolves.toBe(true);
  await vi.waitFor(() =>
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: runDocument(run),
      run,
      runOutputPending: true,
    }),
  );
  await model.refreshSelectedRun(reviewCut(7), new AbortController().signal, [
    run,
  ]);
  expect(readRun.mock.calls[0][2].aborted).toBe(true);
  rejectOld(new Error('late'));
  await Promise.resolve();
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: runDocument(run),
    run: full,
  });
});

it.each(['hide', 'Live', 'switch'] as const)(
  'ignores a first-selection feed after %s',
  async (operation) => {
    const run: HistoryRun = {
      ...recordedRun('running', 3),
      status: 'completed',
      finished_at: '2026-12-19T10:00:02Z',
    };
    const other = recordedRun('other', 8);
    const delayed = deferred<HistoryRun>();
    const show = vi.fn();
    const model = new HistoryModel(
      {
        read: async (id, _, event) => ({
          ...revision(id),
          event_seq: event ?? id + 1,
        }),
        readRun: () => delayed.promise,
        close: async () => closed,
      },
      show,
    );
    await model.selectRun(run, 6, true);
    if (operation === 'hide') model.cancelPanelSelection();
    if (operation === 'Live') model.returnToLive();
    if (operation === 'switch') await model.selectRun(other, 8, true);
    const count = show.mock.calls.length;
    delayed.resolve({
      ...run,
      result: {
        run_id: 'running',
        status: 'completed',
        stdout: 'late',
        stderr: '',
        duration_ms: 2,
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(show).toHaveBeenCalledTimes(count);
    if (operation === 'hide')
      expect(show).toHaveBeenLastCalledWith({
        kind: 'revision',
        document: runDocument(run),
        run,
      });
  },
);

it('does not replace a failed same-run document selection with its previous document', async () => {
  const run: HistoryRun = {
    ...recordedRun('running', 3),
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const output = deferred<HistoryRun>();
  const read = vi
    .fn()
    .mockResolvedValueOnce(runDocument(run))
    .mockRejectedValueOnce(new Error('document'));
  const readRun = vi
    .fn()
    .mockRejectedValueOnce(new Error('feed'))
    .mockReturnValueOnce(output.promise);
  const show = vi.fn();
  const model = new HistoryModel(
    { read, readRun, close: async () => closed },
    show,
  );
  await model.selectRun(run, 6);
  await expect(model.selectRun(run, 7)).resolves.toBe(false);
  output.resolve({
    ...run,
    result: {
      run_id: 'running',
      status: 'completed',
      stdout: 'late',
      stderr: '',
      duration_ms: 2,
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  await model.refreshSelectedRun(reviewCut(8), new AbortController().signal, [
    run,
  ]);
  expect(readRun).toHaveBeenCalledTimes(2);
  expect(show).toHaveBeenLastCalledWith({
    kind: 'error',
    revision: run.revision,
    document: runDocument(run),
  });
});

it('accepts a refreshed feed that arrives before the selected document', async () => {
  const run: HistoryRun = {
    ...recordedRun('running', 3),
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const full: HistoryRun = {
    ...run,
    result: {
      run_id: 'running',
      status: 'completed',
      stdout: 'new',
      stderr: '',
      duration_ms: 2,
    },
  };
  const document = deferred<RoomDocument>();
  const first = deferred<HistoryRun>();
  const readRun = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(full);
  const show = vi.fn();
  const model = new HistoryModel(
    { read: () => document.promise, readRun, close: async () => closed },
    show,
  );
  const selecting = model.selectRun(run, 6);
  const refreshing = model.refreshSelectedRun(
    reviewCut(7),
    new AbortController().signal,
    [run],
  );
  expect(readRun).toHaveBeenCalledTimes(2);
  expect(show).toHaveBeenLastCalledWith({
    kind: 'loading',
    revision: run.revision,
    document: undefined,
  });
  document.resolve(runDocument(run));
  await selecting;
  await refreshing;
  expect(show).toHaveBeenLastCalledWith({
    kind: 'revision',
    document: runDocument(run),
    run: full,
  });
  const updates = show.mock.calls.length;
  first.resolve({ ...full, result: { ...full.result!, stdout: 'old' } });
  await Promise.resolve();
  await Promise.resolve();
  expect(show).toHaveBeenCalledTimes(updates);
});

it('keeps the initial document and completed status after the output deadline', async () => {
  const run: HistoryRun = {
    ...recordedRun('running', 3),
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const deadline = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, 'timeout')
    .mockReturnValue(deadline.signal);
  try {
    const stalled = deferred<HistoryRun>();
    const show = vi.fn();
    const model = new HistoryModel(
      {
        read: async () => runDocument(run),
        readRun: () => stalled.promise,
        close: async () => closed,
      },
      show,
    );
    const selected = { kind: 'revision', document: runDocument(run), run };
    await model.selectRun(run, 6);
    await vi.waitFor(() =>
      expect(show).toHaveBeenLastCalledWith({
        ...selected,
        runOutputPending: true,
      }),
    );
    expect(timeout).toHaveBeenCalledWith(10_000);
    deadline.abort();
    expect(show).toHaveBeenLastCalledWith(selected);
    stalled.resolve(run);
  } finally {
    timeout.mockRestore();
  }
});

it.each(['initial', 'refresh'] as const)(
  'keeps timely %s output past the feed deadline while waiting for the document',
  async (mode) => {
    const run: HistoryRun = {
      ...recordedRun('run', 3),
      status: 'completed',
      finished_at: '2026-12-19T10:00:02Z',
    };
    const full: HistoryRun = {
      ...run,
      result: {
        run_id: 'run',
        status: 'completed',
        stdout: 'hello',
        stderr: '',
        duration_ms: 2,
      },
    };
    const document = deferred<RoomDocument>();
    const first = deferred<HistoryRun>();
    const feed = mode === 'initial' ? first : deferred<HistoryRun>();
    const readRun = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(feed.promise);
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(deadline.signal);
    try {
      const show = vi.fn();
      const model = new HistoryModel(
        { read: () => document.promise, readRun, close: async () => closed },
        show,
      );
      const selecting = model.selectRun(run, 6);
      const refreshing =
        mode === 'refresh'
          ? model.refreshSelectedRun(
              reviewCut(7),
              new AbortController().signal,
              [run],
            )
          : undefined;
      feed.resolve(full);
      await Promise.resolve();
      deadline.abort();
      document.resolve(runDocument(run));
      await selecting;
      await refreshing;
      await vi.waitFor(() =>
        expect(show).toHaveBeenLastCalledWith({
          kind: 'revision',
          document: runDocument(run),
          run: full,
        }),
      );
      if (mode === 'refresh')
        first.resolve({ ...full, result: { ...full.result!, stdout: 'old' } });
      await model.selectRun(run, 7);
      expect(readRun).toHaveBeenCalledTimes(mode === 'initial' ? 1 : 2);
      expect(show).toHaveBeenLastCalledWith({
        kind: 'revision',
        document: runDocument(run),
        run: full,
      });
    } finally {
      timeout.mockRestore();
    }
  },
);

it('never caches feed data that arrives after its deadline', async () => {
  const run: HistoryRun = {
    ...recordedRun('run', 3),
    status: 'completed',
    finished_at: '2026-12-19T10:00:02Z',
  };
  const full: HistoryRun = {
    ...run,
    result: {
      run_id: 'run',
      status: 'completed',
      stdout: 'hello',
      stderr: '',
      duration_ms: 2,
    },
  };
  const document = deferred<RoomDocument>();
  const feed = deferred<HistoryRun>();
  const readRun = vi
    .fn()
    .mockReturnValueOnce(feed.promise)
    .mockResolvedValueOnce(full);
  const deadline = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, 'timeout')
    .mockReturnValueOnce(deadline.signal);
  try {
    const show = vi.fn();
    const model = new HistoryModel(
      { read: () => document.promise, readRun, close: async () => closed },
      show,
    );
    const selecting = model.selectRun(run, 6);
    deadline.abort();
    feed.resolve({ ...full, result: { ...full.result!, stdout: 'too late' } });
    document.resolve(runDocument(run));
    await selecting;
    await vi.waitFor(() =>
      expect(show).toHaveBeenLastCalledWith({
        kind: 'revision',
        document: runDocument(run),
        run,
      }),
    );
    await model.refreshSelectedRun(reviewCut(7), new AbortController().signal, [
      run,
    ]);
    expect(readRun).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenLastCalledWith({
      kind: 'revision',
      document: runDocument(run),
      run: full,
    });
  } finally {
    timeout.mockRestore();
  }
});

it.each(['switch', 'live', 'failed document'] as const)(
  'discards a timely feed after %s before the original document',
  async (action) => {
    const run: HistoryRun = {
      ...recordedRun('initial', 3),
      status: 'completed',
      finished_at: '2026-12-19T10:00:02Z',
    };
    const other: HistoryRun = { ...run, run_id: 'other', start_seq: 5 };
    const full = (run: HistoryRun, stdout: string): HistoryRun => ({
      ...run,
      result: {
        run_id: run.run_id,
        status: 'completed',
        stdout,
        stderr: '',
        duration_ms: 2,
      },
    });
    const doc = deferred<RoomDocument>();
    const first = deferred<HistoryRun>();
    const read = vi
      .fn()
      .mockReturnValueOnce(doc.promise)
      .mockResolvedValueOnce(runDocument(other));
    const readRun = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(full(other, 'current'));
    const show = vi.fn();
    const model = new HistoryModel(
      { read, readRun, close: async () => closed },
      show,
    );
    const old = model.selectRun(run, 6);
    first.resolve(full(run, 'stale'));
    await Promise.resolve();
    if (action === 'switch') await model.selectRun(other, 7);
    if (action === 'live') model.returnToLive();
    doc.resolve(
      action === 'failed document' ? runDocument(other) : runDocument(run),
    );
    await old;
    const expected =
      action === 'switch'
        ? {
            kind: 'revision',
            document: runDocument(other),
            run: full(other, 'current'),
          }
        : action === 'live'
          ? { kind: 'live' }
          : { kind: 'error', revision: run.revision, document: undefined };
    await vi.waitFor(() => expect(show).toHaveBeenLastCalledWith(expected));
    expect(
      show.mock.calls.some(([view]) => view.run?.result?.stdout === 'stale'),
    ).toBe(false);
  },
);
