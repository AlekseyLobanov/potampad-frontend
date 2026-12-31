import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadCode, exportHistory } from './download';
vi.mock('../protection', () => ({
  proofHeaders: vi.fn().mockResolvedValue({}),
}));

let artifacts: Blob[];
let labels: string[];

beforeEach(() => {
  artifacts = [];
  labels = [];
  vi.stubGlobal('location', new URL('https://potampad.test'));
  vi.stubGlobal('document', {
    createElement() {
      return {
        download: '',
        href: '',
        click() {
          labels.push(this.download);
        },
        remove() {},
      };
    },
    body: { append() {} },
  });
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    artifacts.push(blob as Blob);
    return 'blob:fixture';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sample = {
  format: 'potampad-history',
  format_version: 1,
  position_encoding: 'utf-16',
  line_ending: 'LF',
  initial_document: { revision: 0, text: 'a😀\n', language: 'python' },
  events: [
    {
      seq: 2,
      type: 'edit.accepted',
      updates: [{ revision: 1, changes: [{ from: 1, to: 3, insert: 'я' }] }],
    },
  ],
  final_document: { revision: 1, text: 'aя\n', language: 'python' },
};

describe('River downloads', () => {
  it('uses the visible contents and names live, historical and final code', async () => {
    downloadCode({ alias: 'blue-hippo', language: 'python', text: 'draft\n' });
    downloadCode({
      alias: 'blue-hippo',
      language: 'go',
      revision: 1,
      text: 'history\n',
    });
    downloadCode({
      alias: 'blue-hippo',
      language: 'markdown',
      revision: 4,
      text: 'Final\n',
    });
    expect(labels).toEqual([
      'blue-hippo.py',
      'blue-hippo-r1.go',
      'blue-hippo-r4.md',
    ]);
    expect(await Promise.all(artifacts.map((blob) => blob.text()))).toEqual([
      'draft\n',
      'history\n',
      'Final\n',
    ]);
  });

  it('downloads the server projection as JSON and replays its UTF-16 changes independently', async () => {
    const raw = JSON.stringify(sample) + '\n';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(raw, {
          headers: {
            'Content-Type': 'application/json',
            'X-PotamPad-History-Version': '2',
            'X-PotamPad-History-Format': 'potampad-history',
            'X-PotamPad-History-Position-Encoding': 'utf-16',
            'X-PotamPad-History-Line-Ending': 'LF',
            'Content-Disposition':
              'attachment; filename="blue-hippo-2026-12-20-r1-live-history.json"',
          },
        }),
      ),
    );
    await exportHistory('blue-hippo');
    expect(labels).toEqual(['blue-hippo-2026-12-20-r1-live-history.json']);
    const text = await artifacts[0].text();
    expect(text).toBe(raw);
    expect(text).not.toMatch(/secret|session_token|cookie/);
    const archive: typeof sample = JSON.parse(text);
    let document = archive.initial_document.text;
    for (const event of archive.events)
      for (const update of event.updates) {
        for (const { from, to, insert } of [...update.changes].reverse()) {
          document = document.slice(0, from) + insert + document.slice(to);
        }
      }
    expect(document).toBe(archive.final_document.text);
  });

  it('produces no file after a denial or cancellation', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: 'reviewer_required' } },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(Response.json(sample));
    vi.stubGlobal('fetch', fetch);
    await expect(exportHistory('blue-hippo')).rejects.toMatchObject({
      status: 403,
    });
    const abort = new AbortController();
    abort.abort();
    await expect(
      exportHistory('blue-hippo', abort.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(artifacts).toHaveLength(0);
  });
});
