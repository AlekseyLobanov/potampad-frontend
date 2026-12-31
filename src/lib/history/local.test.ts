import { describe, expect, it } from 'vitest';
import { openHistory } from './local';
import type { ReviewNote } from './model';

const time = (seconds: number) =>
  new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const sample = () => ({
  format: 'potampad-history',
  format_version: 1,
  position_encoding: 'utf-16',
  line_ending: 'LF',
  exported_at: time(25),
  cut: {
    through_event_seq: 4,
    through_revision: 2,
    room_status_at_cut: 'closed',
  },
  room: { alias: 'blue-hippo' },
  policy: {
    analytics: {
      edits_bucket_seconds: 10,
      timeline_minor_tick_seconds: 30,
      timeline_major_tick_seconds: 60,
    },
  },
  initial_document: { revision: 0, language: 'python', text: 'a😀\n' },
  final_document: { revision: 2, language: 'go', text: 'aя!\n' },
  participants: [
    { id: 'p', initial_display_name: 'Alex', display_name_at_cut: 'Maya' },
  ],
  groups: [],
  pending_group: null,
  events: [
    { seq: 1, type: 'room.created', recorded_at: time(0) },
    {
      seq: 2,
      type: 'edit.accepted',
      recorded_at: time(10),
      participant_id: 'p',
      updates: [
        {
          revision: 1,
          input_kind: 'paste',
          input_kind_source: 'client',
          changes: [{ from: 1, to: 3, insert: 'я' }],
        },
        {
          revision: 2,
          input_kind: 'typing',
          input_kind_source: 'client',
          changes: [{ from: 2, to: 2, insert: '!' }],
        },
      ],
    },
    {
      seq: 3,
      type: 'participant.renamed',
      recorded_at: time(12),
      participant_id: 'p',
      payload: { participant_id: 'p', display_name: 'Maya' },
    },
    {
      seq: 4,
      type: 'document.language_changed',
      recorded_at: time(20),
      participant_id: 'p',
      payload: { language: 'go' },
    },
  ],
});
const open = (value: unknown) =>
  openHistory(new Blob([JSON.stringify(value)]), {});
describe('portable history reader', () => {
  it('replays all logical revisions, language changes and Unicode analytics', async () => {
    const history = await open(sample());
    expect(history.documentAt(0)).toMatchObject({
      text: 'a😀\n',
      language: 'python',
    });
    expect(history.documentAt(1, 2)).toMatchObject({
      text: 'aя\n',
      language: 'python',
    });
    expect(history.documentAt(2, 2)).toMatchObject({
      text: 'aя!\n',
      language: 'python',
    });
    expect(history.documentAt(2, 4)).toMatchObject({
      text: 'aя!\n',
      language: 'go',
      author: 'Alex',
    });
    expect(history.timeline.edits).toEqual([
      { started_at: time(0), ended_at: time(10), added: 2, deleted: 1 },
    ]);
    expect(history.timeline.size.at(-1)?.char_count).toBe(4);
    expect(history.summary).toMatchObject({
      participant_count: 1,
      revision_count: 2,
      paste_count: 1,
      event_count: 4,
      event_span_ms: 20000,
      interview_duration_ms: null,
    });
    expect(history.items.at(-1)?.author).toBe('Maya');
  });
  it('rejects broken cuts, replay and surrogate splits', async () => {
    const cut = sample();
    cut.cut.through_revision = 3;
    await expect(open(cut)).rejects.toThrow();
    const final = sample();
    final.final_document.text = 'wrong';
    await expect(open(final)).rejects.toThrow('replay');
    const split = sample();
    split.events[1].updates![0].changes[0].to = 2;
    await expect(open(split)).rejects.toThrow('UTF-16');
    const revision = sample();
    revision.events[1].updates![1].revision = 4;
    await expect(open(revision)).rejects.toThrow('revision');
    const seq = sample();
    seq.events[3].seq = 5;
    await expect(open(seq)).rejects.toThrow('sequence');
  });
});

it('checks v2 review metadata and summary without losing original note versions', async () => {
  const base = sample();
  const note: ReviewNote = {
    id: 'note',
    version: 1,
    review_seq: 1,
    revision: 1,
    event_seq: 2,
    anchor_at: time(10),
    recorded_at: time(11),
    author_id: 'p',
    author_name: 'Alex',
    editor_id: 'p',
    editor_name: 'Alex',
    text: 'Original',
  };
  const revised = {
    ...note,
    version: 2,
    review_seq: 2,
    recorded_at: time(21),
    editor_name: 'Maya',
    text: 'Edited',
    before: 'Original',
  };
  const history = {
    ...base,
    format_version: 2,
    cut: { ...base.cut, through_review_seq: 2 },
    room: {
      ...base.room,
      created_at: time(0),
      started_at: time(10),
      closed_at: time(20),
    },
    review: {
      through_event_seq: 4,
      through_review_seq: 2,
      notes: [revised],
      note_changes: [revised],
      note_versions: [note, revised],
      intervals: [],
    },
    summary: {
      participant_count: 1,
      revision_count: 2,
      event_count: 4,
      execution_count: 0,
      completed_execution_count: 0,
      paste_count: 1,
      note_count: 1,
      event_span_ms: 20_000,
      interview_duration_ms: 10_000,
    },
  };
  expect((await open(history)).noteVersions.map((note) => note.text)).toEqual([
    'Original',
    'Edited',
  ]);
  const corrupt = structuredClone(history);
  corrupt.summary.paste_count = 2;
  await expect(open(corrupt)).rejects.toThrow('summary');
  const badVersion = structuredClone(history);
  badVersion.review.note_versions[1].before = 'fake';
  await expect(open(badVersion)).rejects.toThrow('version metadata');
  const badDate = structuredClone(history);
  badDate.room.created_at = '2026-02-30T00:00:00Z';
  await expect(open(badDate)).rejects.toThrow('date');
});

it('opens an empty initial document without any edits and does not invent an interview start', async () => {
  const empty = sample();
  empty.initial_document.text = '';
  empty.final_document = { revision: 0, language: 'python', text: '' };
  empty.events = empty.events.slice(0, 1);
  empty.cut.through_event_seq = 1;
  empty.cut.through_revision = 0;
  empty.participants[0].display_name_at_cut = 'Alex';
  const history = await open(empty);
  expect(history.timeline.size).toEqual([]);
  expect(history.documentAt(0, 1).text).toBe('');
  expect(history.summary.interview_duration_ms).toBeNull();
});

it('keeps edits on the backend bucket grid across sub-millisecond timestamps', async () => {
  const value = sample();
  value.events[0].recorded_at = '2026-01-01T00:00:00.000900Z';
  value.events[1].recorded_at = '2026-01-01T00:00:10.000100Z';
  const history = await open(value);
  expect(history.timeline.edits[0].started_at).toBe(time(0));
  expect(history.summary.event_span_ms).toBe(19999);
});

it('leaves event dates unknown for an empty journal', async () => {
  const value = sample();
  value.events = [];
  value.cut.through_event_seq = 0;
  value.cut.through_revision = 0;
  value.final_document = { ...value.initial_document };
  value.participants = [];
  const history = await open(value);
  expect(history.timeline.range_start_at).toBeNull();
  expect(history.timeline.range_end_at).toBeNull();
  expect(history.timeline.size).toEqual([]);
  expect(history.summary.event_span_ms).toBe(0);
});
