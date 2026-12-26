import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalTaskRun,
  readTaskPreview,
  reviewerEntryChoice,
  type TaskPreview,
} from './task-preview';
import { prepare } from './execution/sandbox';
vi.mock('./execution/sandbox', () => ({ prepare: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

describe('local task preview', () => {
  it.each([false, true])(
    'offers a managed task without a session or retained snapshot (existing room %s)',
    async (existing) => {
      vi.stubGlobal('location', { origin: 'https://example.test' });
      const fetch = vi.fn().mockResolvedValue(
        Response.json({
          document: { text: 'private seed' },
          prelude: 'private',
        }),
      );
      vi.stubGlobal('fetch', fetch);
      expect(
        await reviewerEntryChoice(
          'room-alias',
          'grant',
          existing,
          new AbortController().signal,
        ),
      ).toBe('offer');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe(
        '/api/v1/rooms/room-alias/task-preview',
      );
    },
  );
  it.each([
    [404, 2, 'waiting', false, true],
    [404, 2, 'waiting', true, true],
    [410, 3, 'closed', false, true],
    [410, 3, 'closed', true, false],
    [404, 3, 'waiting', true, false],
  ])(
    'only falls back to the allowed live entry (%i, protocol %i, %s, existing %s)',
    async (status, protocol, state, existing, allowed) => {
      vi.stubGlobal('location', { origin: 'https://example.test' });
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json({}, { status: Number(status) }))
        .mockResolvedValueOnce(
          Response.json({
            protocol_version: protocol,
            state,
            server_now: '2026-12-26T14:00:00Z',
            opens_at: null,
            runtime: null,
          }),
        );
      vi.stubGlobal('fetch', fetch);
      const choice = reviewerEntryChoice(
        'room-alias',
        'grant',
        Boolean(existing),
        new AbortController().signal,
      );
      if (allowed) await expect(choice).resolves.toBe('live');
      else await expect(choice).rejects.toMatchObject({ status });
      expect(fetch.mock.calls[1][0]).toBe(
        '/api/v1/rooms/room-alias/availability',
      );
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );
  it.each([401, 403, 404, 410])(
    'fails safely when access is unavailable (%i)',
    async (status) => {
      vi.stubGlobal('location', { origin: 'https://example.test' });
      const fetch = vi
        .fn()
        .mockImplementation(async () => Response.json({}, { status }));
      vi.stubGlobal('fetch', fetch);
      await expect(
        reviewerEntryChoice(
          'room-alias',
          'grant',
          true,
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ status });
      expect(fetch).toHaveBeenCalledTimes([404, 410].includes(status) ? 2 : 1);
    },
  );
  it('discards eligibility returned after leaving the room', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((done) => (finish = done))),
    );
    const controller = new AbortController();
    const choice = reviewerEntryChoice(
      'room-alias',
      'grant',
      false,
      controller.signal,
    );
    controller.abort();
    finish(Response.json({ document: { text: 'private seed' } }));
    await expect(choice).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('discards the worker and asks to reset if a manifest-bound file changes', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    const snapshot = {
      document: {
        text: 'initial',
        revision: 0,
        language: 'python',
        event_seq: 1,
      },
      runtime: { language: 'python', manifest_digest: 'digest' },
      policy: {
        code_execution: {
          runtime_load_timeout_ms: 5000,
          execution_timeout_ms: 5000,
          max_output_bytes: 100,
        },
        limits: { max_document_bytes: 100 },
      },
      prelude: '',
      postlude: '',
      files: [
        {
          name: 'data.csv',
          size_bytes: 1,
          version: '1',
          sha256: 'a'.repeat(64),
        },
      ],
      execution_enabled: true,
    } as TaskPreview;
    const execute = vi.fn(),
      dispose = vi.fn();
    vi.mocked(prepare).mockResolvedValue({ mount: vi.fn(), execute, dispose });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(new Response(null, { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    const runner = new LocalTaskRun('room-alias', 'grant');
    await expect(runner.run('local solution', snapshot)).rejects.toThrow(
      'Reset to load the latest task',
    );
    expect(execute).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
    expect(
      fetch.mock.calls.every(
        (call) => !String(call[1].body).includes('local solution'),
      ),
    ).toBe(true);
    runner.dispose();
  });

  it('sends the grant only in a read-only preview request', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ document: { text: 'initial', revision: 0 } }),
      );
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await readTaskPreview('room-alias', 'grant', signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/v1/rooms/room-alias/task-preview',
    );
    expect(fetch.mock.calls[0][1].body).toBe(
      JSON.stringify({ grant: 'grant' }),
    );
    expect(fetch.mock.calls[0][1].method).toBe('POST');
  });
});
