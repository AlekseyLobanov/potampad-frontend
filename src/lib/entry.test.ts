import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as entryModule from './entry';
import { RuntimePool } from './execution/runtime';
import { getAvailability, publicBootstrap } from './classroom';

const examples = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/api-v1.json', import.meta.url),
    'utf8',
  ),
);
const digest = 'a'.repeat(64);
const runtime = {
  language: 'python',
  profile_id: 'python-base',
  manifest_digest: digest,
  manifest_url: `/runtime/manifests/${digest}.json`,
  download_bytes: 123,
  preload_policy: {
    preload_mode: 'before_join',
    preload_timeout_ms: 12345,
    preload_retries: 0,
  },
};
const availability = {
  protocol_version: 3,
  state: 'scheduled',
  server_now: '2027-01-15T06:55:00Z',
  opens_at: '2027-01-15T07:00:00Z',
  runtime,
};
let requests: { url: string; method: string; body: any }[];
function browser(current = false, publicValue: any = availability) {
  vi.stubGlobal('location', new URL('https://potampad.test/r/blue-hippo'));
  vi.stubGlobal('window', {
    location,
    history: { state: null, replaceState: vi.fn() },
  });
  vi.stubGlobal('localStorage', {
    getItem: () => 'Remembered Student',
    setItem: vi.fn(),
  });
  requests = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body && JSON.parse(String(init.body)),
    });
    if (url.endsWith('/capabilities'))
      return Response.json({ supported_protocol_versions: [1, 2, 3] });
    if (url.endsWith('/availability')) return Response.json(publicValue);
    if (url.endsWith('/session'))
      return current
        ? Response.json(examples.join_room.response.session)
        : Response.json(
            { error: { code: 'session_required' } },
            { status: 401 },
          );
    if (url.endsWith('/join') || url.endsWith('/reviewer'))
      return Response.json(examples.join_room.response);
    throw new Error('Unexpected request: ' + url);
  });
}
function start(pool = new RuntimePool()) {
  const controller = new AbortController();
  const entry = entryModule.createEntry('blue-hippo', controller.signal, pool);
  return { entry, controller, pool };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const joins = () => requests.filter((r) => r.url.endsWith('/join'));

describe('preload-before-join', () => {
  it('strips a reviewer fragment before the first network request and never joins', async () => {
    browser();
    const page = {
      location: new URL(
        'https://potampad.test/r/blue-hippo#reviewer=synthetic-secret',
      ),
      history: { state: null, replaceState: vi.fn() },
    };
    vi.stubGlobal('window', page);
    const { entry, controller } = start();
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      expect(page.history.replaceState).toHaveBeenCalled();
      return fetch(url, init);
    });
    await entry.open('synthetic-secret');
    expect(requests.map((r) => r.url)).toEqual([
      '/api/v1/capabilities',
      '/api/v1/rooms/blue-hippo/availability',
      '/api/v1/rooms/blue-hippo/reviewer',
    ]);
    expect(joins()).toHaveLength(0);
    controller.abort();
  });
  it('M4 rich public profiles use the same verified pool without admission or private requests', async () => {
    browser(false, {
      ...availability,
      runtime: { ...runtime, profile_id: 'python-ml' },
    });
    const load = vi.fn(async () => ({
      dispose: vi.fn(),
      mount: vi.fn(),
      execute: vi.fn(),
    }));
    const { entry, controller } = start(new RuntimePool(load));
    await entry.open();
    await entry.preload();
    expect(entry.preparation.status).toBe('ready');
    expect(load).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledWith(
      expect.objectContaining({
        language: 'python',
        digest: runtime.manifest_digest,
      }),
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(joins()).toHaveLength(0);
    controller.abort();
  });
  it('pool cancellation between observation completion and entry publication cannot publish Ready', async () => {
    browser();
    const pool = new RuntimePool(async () => ({
      dispose: vi.fn(),
      mount: vi.fn(),
      execute: vi.fn(),
    }));
    const observe = pool.preload.bind(pool);
    vi.spyOn(pool, 'preload').mockImplementation((...args) =>
      observe(...args).then((value) => {
        queueMicrotask(() => pool.dispose());
        return value;
      }),
    );
    const { entry, controller } = start(pool);
    await entry.open();
    const statuses: string[] = [];
    entry.subscribe(() => statuses.push(entry.preparation.status));
    await entry.preload();
    expect(statuses).not.toContain('ready');
    expect(entry.preparation.status).toBe('failed');
    controller.abort();
  });
  it('requires a refreshed opening before posting a join and preserves a changed schedule', async () => {
    const publicValue = { ...availability };
    browser(false, publicValue);
    const { entry, controller } = start();
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    await entry.open();
    expect(entry.availabilityReceivedAt).toBe(100);
    await expect(entry.join('Student')).rejects.toMatchObject({
      code: 'window_not_started',
    });
    expect(joins()).toHaveLength(0);
    publicValue.server_now = '2027-01-15T07:00:00Z';
    publicValue.opens_at = '2027-01-15T07:10:00Z';
    now.mockReturnValue(300100);
    await Promise.all([
      entry.refreshAvailability(),
      entry.refreshAvailability(),
    ]);
    expect(entry.availability?.opens_at).toBe(publicValue.opens_at);
    expect(entry.availabilityReceivedAt).toBe(300100);
    expect(
      requests.filter((r) => r.url.endsWith('/availability')),
    ).toHaveLength(2);
    await expect(entry.join('Student')).rejects.toMatchObject({
      code: 'window_not_started',
    });
    publicValue.server_now = publicValue.opens_at;
    publicValue.state = 'waiting';
    await entry.refreshAvailability();
    expect(joins()).toHaveLength(0);
    publicValue.state = 'scheduled';
    publicValue.opens_at = '2027-01-15T07:20:00Z';
    await expect(entry.join('Student')).rejects.toMatchObject({
      code: 'window_not_started',
    });
    expect(joins()).toHaveLength(0);
    publicValue.state = 'waiting';
    publicValue.server_now = publicValue.opens_at;
    await entry.refreshAvailability();
    await entry.join('Student');
    expect(joins()).toHaveLength(1);
    controller.abort();
  });
  it('viewing with a remembered name only checks the current session', async () => {
    browser();
    const { entry, controller } = start();
    await expect(entry.open()).resolves.toBeUndefined();
    expect(joins()).toHaveLength(0);
    expect(entry.availability?.opens_at).toBe('2027-01-15T07:00:00Z');
    controller.abort();
  });
  it('Preload network failure and Retry allocate no seat and still allow explicit Join', async () => {
    browser(false, { ...availability, state: 'waiting' });
    const pool = new RuntimePool(async () => {
      throw new TypeError('offline');
    });
    const { entry, controller } = start(pool);
    await entry.open();
    await entry.preload();
    expect(entry.preparation.status).toBe('failed');
    await entry.preload();
    expect(entry.preparation.status).toBe('failed');
    expect(joins()).toHaveLength(0);
    await entry.join('Student');
    expect(joins()).toHaveLength(1);
    expect(joins()[0].body).toEqual({
      display_name: 'Student',
      protocol_version: 3,
    });
    controller.abort();
  });
  it('skipping optional preparation permits explicit Join without runtime work', async () => {
    browser(false, { ...availability, state: 'waiting' });
    const load = vi.fn();
    const { entry, controller } = start(new RuntimePool(load));
    await entry.open();
    await entry.join('Student');
    expect(load).not.toHaveBeenCalled();
    expect(joins()).toHaveLength(1);
    controller.abort();
  });
  it('Ready preparation stays available across Join with its exact key', async () => {
    browser(false, { ...availability, state: 'waiting' });
    const prepared = { dispose: vi.fn(), mount: vi.fn(), execute: vi.fn() };
    const load = vi.fn(async () => prepared);
    const { entry, pool, controller } = start(new RuntimePool(load));
    await entry.open();
    await entry.preload();
    expect(entry.preparation.status).toBe('ready');
    expect(joins()).toHaveLength(0);
    const key = entry.runtimeKey!;
    await entry.join('Student');
    expect(entry.runtimeKey).toEqual(key);
    expect(
      await pool.takePrepared(
        key,
        controller.signal,
        runtime.preload_policy as any,
      ),
    ).toBe(prepared);
    expect(load).toHaveBeenCalledTimes(1);
    controller.abort();
  });
  it('joining during preparation shares the started promise without a second fetch', async () => {
    browser(false, { ...availability, state: 'waiting' });
    let resolve!: (value: any) => void;
    const prepared = { dispose: vi.fn(), mount: vi.fn(), execute: vi.fn() };
    const load = vi.fn(() => new Promise<any>((r) => (resolve = r)));
    const { entry, pool, controller } = start(new RuntimePool(load));
    await entry.open();
    const preload = entry.preload();
    await entry.join('Student');
    const taken = pool.takePrepared(
      entry.runtimeKey!,
      controller.signal,
      runtime.preload_policy as any,
    );
    resolve(prepared);
    await preload;
    expect(await taken).toBe(prepared);
    expect(load).toHaveBeenCalledTimes(1);
    controller.abort();
  });
  it('a valid cookie reload checks session without allocating another seat', async () => {
    browser(true);
    const { entry, controller } = start();
    await expect(entry.open()).resolves.toMatchObject({
      participant_id: examples.join_room.response.session.participant_id,
    });
    expect(joins()).toHaveLength(0);
    controller.abort();
  });
  it('blank explicit names cannot allocate and browser identity never recovers a missing cookie', async () => {
    browser();
    const { entry, controller } = start();
    await entry.open();
    await expect(entry.join('  ')).rejects.toMatchObject({
      code: 'display_name_required',
    });
    expect(joins()).toHaveLength(0);
    expect(requests.some((r) => r.body?.browser_client_id)).toBe(false);
    controller.abort();
  });
  it('route cancellation disposes preparation and suppresses late Ready', async () => {
    browser();
    let resolve!: (value: any) => void;
    const dispose = vi.fn();
    const { entry, controller } = start(
      new RuntimePool(() => new Promise<any>((r) => (resolve = r))),
    );
    await entry.open();
    const preload = entry.preload();
    controller.abort();
    resolve({ dispose, execute: vi.fn() });
    await preload;
    await Promise.resolve();
    expect(dispose).toHaveBeenCalled();
    expect(entry.preparation.status).not.toBe('ready');
  });
  it.each(['lazy', 'parallel'])(
    '%s does not warm from the entry screen',
    async (mode) => {
      browser(false, {
        ...availability,
        runtime: {
          ...runtime,
          preload_policy: { ...runtime.preload_policy, preload_mode: mode },
        },
      });
      const load = vi.fn();
      const { entry, controller } = start(new RuntimePool(load));
      await entry.open();
      await entry.preload();
      expect(load).not.toHaveBeenCalled();
      expect(joins()).toHaveLength(0);
      controller.abort();
    },
  );
});

describe('public runtime contract', () => {
  it('allowlists exact public preload keys and removes private nested fields', async () => {
    browser(false, {
      ...availability,
      prelude: 'private',
      runtime: {
        ...runtime,
        prelude: 'private',
        preload_policy: { ...runtime.preload_policy, postlude: 'private' },
      },
    });
    expect(
      await getAvailability('blue-hippo', new AbortController().signal),
    ).toEqual(availability);
  });
  it.each([
    { profile_id: null },
    { language: 'go' },
    { manifest_url: '/runtime/python-base.json' },
    { manifest_digest: 'A'.repeat(64) },
    { download_bytes: -1 },
    { preload_policy: { preload_mode: 'before_join' } },
  ])('rejects malformed or contradictory runtime %j', async (patch) => {
    browser(false, { ...availability, runtime: { ...runtime, ...patch } });
    await expect(
      getAvailability('blue-hippo', new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid_availability' });
  });
  it('accepts Go with explicitly null profile id', async () => {
    browser(false, {
      ...availability,
      runtime: { ...runtime, language: 'go', profile_id: null },
    });
    expect(
      (await getAvailability('blue-hippo', new AbortController().signal))
        .runtime?.profile_id,
    ).toBeNull();
  });
  it('preserves additive execution.runtime in ordinary v2 without private blocks', () => {
    const value = publicBootstrap({
      ...examples.bootstrap,
      execution: {
        enabled: true,
        active_run: null,
        runtime: { ...runtime, prelude: 'private' },
      },
    });
    expect(value.execution?.runtime).toEqual(
      Object.fromEntries(
        Object.entries(runtime).filter(([key]) => key !== 'preload_policy'),
      ),
    );
    expect(JSON.stringify(value)).not.toContain('private');
  });
});

it('gives null-runtime entry a stable generation through Join and advances it for a new route context', async () => {
  browser(false, { ...availability, state: 'waiting', runtime: null });
  const first = start();
  await first.entry.open();
  expect(first.entry.runtimeKey).toBeUndefined();
  const generation = first.entry.generation;
  expect(Number.isSafeInteger(generation) && generation > 0).toBe(true);
  await first.entry.join('Student');
  expect(first.entry.generation).toBe(generation);
  first.controller.abort();
  const next = start();
  await next.entry.open();
  expect(next.entry.generation).toBeGreaterThan(generation);
  next.controller.abort();
});

it.each([{ catalog: [] }, { catalog: null }, { catalog: 'malformed' }])(
  'remembers advertised runtime catalog presence without retaining or trusting its contents: %j',
  async ({ catalog }) => {
    browser(false, { ...availability, protocol_version: 2, runtime: null });
    const fetcher = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url.endsWith('/capabilities')
        ? Promise.resolve(
            Response.json({
              supported_protocol_versions: [1, 2],
              runtime_profiles: catalog,
            }),
          )
        : fetcher(url, init),
    );
    const { entry, controller } = start();
    await entry.open();
    expect(entry.hasRuntimeCatalog).toBe(true);
    expect(entry).not.toHaveProperty('runtime_profiles');
    controller.abort();
  },
);
