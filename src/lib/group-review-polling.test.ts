import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ReviewFreshness,
  ReviewPolling,
  type ReviewSnapshot,
} from './group-review-polling';

const stamp = (cut = 100000, server = cut): ReviewSnapshot => ({
  as_of: new Date(cut).toISOString(),
  server_now: new Date(server).toISOString(),
  refresh_ms: 5000,
});

let monotonic = 0;
beforeEach(() => {
  monotonic = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());
async function advance(ms: number) {
  monotonic += ms;
  await vi.advanceTimersByTimeAsync(ms);
}

it('uses server age and monotonic elapsed time despite wall clock shifts', () => {
  const freshness = new ReviewFreshness(() => monotonic);
  monotonic = 200;
  freshness.observe(stamp(100000, 104000), 0);
  expect(freshness.age()).toBe(4200);
  vi.setSystemTime(new Date(10_000_000));
  monotonic += 10800;
  expect(freshness.remaining()).toBe(0);
  vi.setSystemTime(new Date(0));
  expect(freshness.age()).toBe(15000);
});

it('does not renew the time budget on repeated or older facts across nodes', () => {
  const freshness = new ReviewFreshness(() => monotonic);
  freshness.observe(stamp(100000, 100000), 0);
  monotonic = 11000;
  freshness.observe(stamp(100000, 101000), 10900);
  expect(freshness.age()).toBe(11000);
  freshness.observe(stamp(99000, 101000), 10900);
  expect(freshness.age()).toBe(11000);
  freshness.observe(stamp(111000, 111000), 10900);
  expect(freshness.age()).toBe(100);
});

it('stales while a request hangs, aborts timed out reads and resumes', async () => {
  const calls: AbortSignal[] = [];
  const read = vi.fn((signal: AbortSignal) => {
    calls.push(signal);
    return calls.length === 2
      ? new Promise<ReviewSnapshot>(() => {})
      : Promise.resolve(stamp(100000 + monotonic));
  });
  const stale = vi.fn();
  const error = vi.fn();
  const apply = vi.fn();
  const polling = new ReviewPolling({
    read,
    stale,
    error,
    apply,
    now: () => monotonic,
  });
  polling.start();
  await advance(0);
  expect(stale).toHaveBeenLastCalledWith(false);
  await advance(5000);
  expect(calls).toHaveLength(2);
  await advance(10000);
  expect(stale).toHaveBeenLastCalledWith(true);
  await advance(5000);
  expect(calls[1].aborted).toBe(true);
  expect(error).toHaveBeenCalledOnce();
  await advance(10000);
  expect(calls).toHaveLength(3);
  expect(stale).toHaveBeenLastCalledWith(false);
  polling.stop();
});

it('discards late generations and suspends actions until visible refresh', async () => {
  let complete!: (snapshot: ReviewSnapshot) => void;
  const read = vi
    .fn<(signal: AbortSignal) => Promise<ReviewSnapshot>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    )
    .mockResolvedValue(stamp(110000));
  const stale = vi.fn();
  const apply = vi.fn();
  const polling = new ReviewPolling({
    read,
    stale,
    apply,
    error: vi.fn(),
    now: () => monotonic,
  });
  polling.start();
  polling.refresh(true);
  complete(stamp());
  await advance(0);
  expect(apply).toHaveBeenCalledOnce();
  expect(apply.mock.calls[0][0]).toEqual(stamp(110000));
  polling.setVisible(false);
  expect(stale).toHaveBeenLastCalledWith(true);
  await advance(20000);
  expect(read).toHaveBeenCalledTimes(2);
  polling.setVisible(true);
  expect(stale).toHaveBeenLastCalledWith(true);
  await advance(0);
  expect(read).toHaveBeenCalledTimes(3);
  polling.stop();
  await advance(20000);
  expect(read).toHaveBeenCalledTimes(3);
});

it('marks network errors stale immediately and coalesces a refresh while reading', async () => {
  let complete!: (snapshot: ReviewSnapshot) => void;
  const read = vi
    .fn<(signal: AbortSignal) => Promise<ReviewSnapshot>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    )
    .mockRejectedValueOnce(new Error('offline'));
  const stale = vi.fn();
  const error = vi.fn();
  const polling = new ReviewPolling({
    read,
    stale,
    error,
    apply: vi.fn(),
    now: () => monotonic,
  });
  polling.start();
  polling.refresh();
  polling.refresh();
  expect(read).toHaveBeenCalledOnce();
  complete(stamp());
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(stale).toHaveBeenLastCalledWith(true);
  expect(error).toHaveBeenCalledOnce();
  polling.stop();
});

it('blocks commands immediately when a newly received cut is stale, before async detail application', async () => {
  const read = vi
    .fn<(signal: AbortSignal) => Promise<ReviewSnapshot>>()
    .mockResolvedValueOnce(stamp())
    .mockResolvedValueOnce(stamp(100100, 116100));
  const apply = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => new Promise(() => {}));
  const stale = vi.fn();
  const polling = new ReviewPolling({
    read,
    apply,
    stale,
    error: vi.fn(),
    now: () => monotonic,
  });
  polling.start();
  await advance(0);
  expect(polling.canMutate()).toBe(true);
  await advance(5000);
  expect(stale).toHaveBeenLastCalledWith(true);
  expect(polling.canMutate()).toBe(false);
  polling.stop();
});

it('checks current age synchronously even while a blocking confirm prevents timers from firing', async () => {
  const polling = new ReviewPolling({
    read: async () => stamp(),
    apply: vi.fn(),
    stale: vi.fn(),
    error: vi.fn(),
    now: () => monotonic,
  });
  polling.start();
  await advance(0);
  expect(polling.canMutate()).toBe(true);
  monotonic = 15000;
  expect(polling.canMutate()).toBe(false);
  polling.stop();
});
