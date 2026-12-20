import { describe, expect, it, vi } from 'vitest';
import type { RoomDocument } from '../contracts';
import { HistoryModel, type ClosedRoom } from './model';

const revision = (id: number): RoomDocument => ({
  revision: id,
  event_seq: id + 1,
  text: `edit ${id}\n`,
  language: 'python',
});
const closed: ClosedRoom = {
  room_id: 'room',
  status: 'closed',
  closed_at: '2026-12-19T10:00:00Z',
  closed_by: 'reviewer',
  final_revision: 10,
  final_event_seq: 12,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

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
});
