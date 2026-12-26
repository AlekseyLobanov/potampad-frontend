import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalTaskRun,
  readTaskPreview,
  type TaskPreview,
} from './task-preview';
import { prepare } from './execution/sandbox';
vi.mock('./execution/sandbox', () => ({ prepare: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

describe('local task preview', () => {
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
