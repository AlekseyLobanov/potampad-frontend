import { describe, expect, it } from 'vitest';
import { openHistory } from './local';
import { timelineFor } from './local-timeline';
import type { ReviewNote } from './model';

const time = (seconds: number) =>
  new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const actor = '019b3f00-0000-7000-8000-000000000003';
const sample = () => ({
  format: 'potampad-history',
  format_version: 1,
  position_encoding: 'utf-16',
  line_ending: 'LF',
  exported_at: time(25),
  cut: {
    through_event_seq: 5,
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
    { id: actor, initial_display_name: 'Alex', display_name_at_cut: 'Maya' },
  ],
  groups: [],
  pending_group: null,
  events: [
    { seq: 1, type: 'room.created', recorded_at: time(0) },
    {
      seq: 2,
      type: 'edit.accepted',
      recorded_at: time(10),
      participant_id: actor,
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
      participant_id: actor,
      payload: { participant_id: actor, display_name: 'Maya' },
    },
    {
      seq: 4,
      type: 'document.language_changed',
      recorded_at: time(20),
      participant_id: actor,
      payload: { language: 'go' },
    },
    {
      seq: 5,
      type: 'room.closed',
      recorded_at: time(20),
      participant_id: actor,
      payload: {
        status: 'closed',
        closed_at: time(20),
        closed_by: actor,
        final_event_seq: 5,
        final_revision: 2,
      },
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
      { started_at: time(10), ended_at: time(10), added: 2, deleted: 1 },
    ]);
    expect(history.timeline.size.at(-1)?.char_count).toBe(4);
    expect(history.summary).toMatchObject({
      participant_count: 1,
      revision_count: 2,
      paste_count: 1,
      event_count: 5,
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
    seq.events[3].seq = 6;
    await expect(open(seq)).rejects.toThrow('sequence');
  });
});

function v2Sample() {
  const base = sample();
  const note: ReviewNote = {
    id: 'note',
    version: 1,
    review_seq: 1,
    revision: 1,
    event_seq: 2,
    anchor_at: time(10),
    recorded_at: time(11),
    author_id: actor,
    author_name: 'Alex',
    editor_id: actor,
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
  return {
    ...base,
    format_version: 2,
    cut: { ...base.cut, through_review_seq: 2 },
    room: {
      ...base.room,
      created_at: time(0),
      started_at: time(10),
      closed_at: time(20),
    },
    groups: [
      {
        first_revision: 1,
        last_revision: 1,
        author: actor,
        type: 'Pasted content',
        started_at: time(10),
        ended_at: time(10),
        added: 1,
        deleted: 1,
        op_count: 1,
        end_reason: 'operation',
      },
      {
        first_revision: 2,
        last_revision: 2,
        author: actor,
        type: 'Inserted code',
        started_at: time(10),
        ended_at: time(10),
        added: 1,
        deleted: 0,
        op_count: 1,
        end_reason: 'room_closed',
      },
    ],
    review: {
      through_event_seq: 5,
      through_review_seq: 2,
      notes: [revised],
      note_changes: [revised],
      note_versions: [note, revised],
      intervals: [],
    },
    summary: {
      participant_count: 1,
      revision_count: 2,
      event_count: 5,
      execution_count: 0,
      completed_execution_count: 0,
      paste_count: 1,
      note_count: 1,
      event_span_ms: 20_000,
      interview_duration_ms: 10_000,
    },
  };
}

it('checks v2 review metadata and summary without losing original note versions', async () => {
  const history = v2Sample();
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
  empty.cut.room_status_at_cut = 'open';
  empty.participants[0].display_name_at_cut = 'Alex';
  const history = await open(empty);
  expect(history.timeline.size).toEqual([]);
  expect(history.documentAt(0, 1).text).toBe('');
  expect(history.summary.interview_duration_ms).toBeNull();
});

it('keeps edits on the backend bucket grid across sub-millisecond timestamps', async () => {
  const value = sample();
  value.events[0].recorded_at = '2026-01-01T00:00:00.000900Z';
  Object.assign(value.room, { started_at: value.events[0].recorded_at });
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
  value.cut.room_status_at_cut = 'open';
  value.final_document = { ...value.initial_document };
  value.participants = [];
  const history = await open(value);
  expect(history.timeline.range_start_at).toBeNull();
  expect(history.timeline.range_end_at).toBeNull();
  expect(history.timeline.size).toEqual([]);
  expect(history.summary.event_span_ms).toBe(0);
});

it('rejects closure, group and duration contradictions individually and together', async () => {
  type Archive = ReturnType<typeof v2Sample>;
  const missingReason = (h: Archive) => {
    delete (h.groups[0] as Partial<Archive['groups'][number]>).end_reason;
  };
  const openWithClose = (h: Archive) => {
    h.cut.room_status_at_cut = 'open';
  };
  const reversed = (h: Archive) => {
    h.room.started_at = time(21);
  };
  const zeroDuration = (h: Archive) => {
    h.summary.interview_duration_ms = 0;
  };
  for (const [mutate, error] of [
    [missingReason, 'end_reason'],
    [openWithClose, 'closure date'],
    [reversed, 'before interview start'],
    [zeroDuration, 'summary'],
    [
      (h: Archive) => {
        reversed(h);
        zeroDuration(h);
      },
      'before interview start',
    ],
    [
      (h: Archive) => {
        missingReason(h);
        openWithClose(h);
        reversed(h);
        zeroDuration(h);
      },
      'closure date',
    ],
    [
      (h: Archive) => {
        h.groups[0].op_count = 2;
      },
      'operation count',
    ],
    [
      (h: Archive) => {
        h.groups[0].added++;
      },
      'counters',
    ],
    [
      (h: Archive) => {
        h.groups[0].author = '019b3f00-0000-7000-8000-000000000004';
      },
      'author',
    ],
    [
      (h: Archive) => {
        h.groups.shift();
      },
      'range',
    ],
  ] as const) {
    const h = v2Sample();
    mutate(h);
    await expect(open(h)).rejects.toThrow(error);
  }
  const pending = { ...v2Sample(), pending_group: v2Sample().groups[1] };
  await expect(open(pending)).rejects.toThrow('pending group');
  const invalidDate = v2Sample();
  invalidDate.room.started_at = '2026-01-01T00:00:20.000001Z';
  invalidDate.summary.interview_duration_ms = 0;
  await expect(open(invalidDate)).rejects.toThrow('before interview start');
});

it('rejects v2 group timestamps and types that disagree with the journal', async () => {
  const future = v2Sample();
  future.groups[0].started_at = '2030-01-01T10:00:10Z';
  future.groups[0].ended_at = '2030-01-01T10:00:11Z';
  await expect(open(future)).rejects.toThrow('group start');
  const long = v2Sample();
  long.groups[0].ended_at = time(19);
  await expect(open(long)).rejects.toThrow('group end');
  const wrong = v2Sample();
  wrong.groups[0].type = 'Deleted code';
  await expect(open(wrong)).rejects.toThrow('group type');
});

it('accepts a group clock clamped by the preceding open group', async () => {
  const h = v2Sample();
  const first = h.events[1];
  const second = structuredClone(first);
  first.updates = [
    {
      revision: 1,
      input_kind: 'typing',
      input_kind_source: 'client',
      changes: [{ from: 1, to: 1, insert: 'x' }],
    },
  ];
  second.updates = [
    {
      revision: 2,
      input_kind: 'paste',
      input_kind_source: 'client',
      changes: [{ from: 2, to: 2, insert: '!' }],
    },
  ];
  second.recorded_at = time(9);
  h.events.splice(2, 0, second);
  h.events.forEach((event, i) => {
    event.seq = i + 1;
  });
  h.events[5].payload!.final_event_seq = 6;
  h.initial_document.text = 'a';
  h.final_document.text = 'ax!';
  h.cut.through_event_seq = 6;
  h.review.through_event_seq = 6;
  h.summary.event_count = 6;
  Object.assign(h.groups[0], { type: 'Inserted code', deleted: 0 });
  Object.assign(h.groups[1], {
    type: 'Pasted content',
    end_reason: 'operation',
  });
  expect((await open(h)).documentAt(2, 6).text).toBe('ax!');
  h.groups[1].started_at = time(9);
  h.groups[1].ended_at = time(9);
  await expect(open(h)).rejects.toThrow('group start');
  h.groups[1].started_at = time(10);
  h.groups[1].ended_at = time(10);
  // An independently sealed group does not carry its clock forward.
  h.groups[0].end_reason = 'cursor_move';
  await expect(open(h)).rejects.toThrow('group start');
  h.groups[1].started_at = time(9);
  h.groups[1].ended_at = time(9);
  expect((await open(h)).documentAt(2, 6).text).toBe('ax!');
});

it('preserves legacy v1 note changes without inventing the missing initial version', async () => {
  const { review, room, ...value } = v2Sample();
  const { note_versions: _, ...legacyReview } = review;
  const legacy = {
    ...value,
    format_version: 1,
    room: { alias: room.alias },
    review: legacyReview,
  };
  expect((await open(legacy)).noteVersions.map((note) => note.version)).toEqual(
    [2],
  );
  const bad = { ...legacy, review: { ...legacyReview, note_changes: [] } };
  await expect(open(bad)).rejects.toThrow('version journal');
});

it('accepts nonmonotone event timestamps without changing journal order and anchors contexts to the last matching update', async () => {
  const h = v2Sample();
  h.events[2].recorded_at = time(9); // rename after edits in sequence but earlier wall time
  const review = {
    ...h.review,
    through_review_seq: 5,
    intervals: [
      {
        id: 'first',
        client_id: 'client',
        participant_id: 'context-only',
        display_name: 'Observer',
        kind: 'window_unfocused',
        source: 'browser',
        observed_at: time(10),
        started_at: time(10),
        ended_at: null,
        finished: true,
        review_seq: 3,
      },
      {
        id: 'unknown',
        client_id: 'client',
        participant_id: 'context-only',
        display_name: 'Observer',
        kind: 'room_connection_lost',
        source: 'server',
        observed_at: time(11),
        started_at: null,
        ended_at: time(20),
        finished: true,
        review_seq: 4,
      },
    ],
  };
  const value = { ...h, cut: { ...h.cut, through_review_seq: 5 }, review };
  const opened = await open(value);
  expect(opened.points.map((point) => point.atMs)).toEqual(
    [...opened.points.map((point) => point.atMs)].sort((a, b) => a - b),
  );
  expect(
    opened.items
      .filter((item) => item.interval)
      .map((item) => [item.event_seq, item.revision]),
  ).toEqual([
    [3, 2],
    [3, 2],
  ]);
  expect(opened.documentAt(1, 2).text).toBe('aя\n');
  expect(() => opened.documentAt(1, 3)).toThrow();
  const missingEnd = {
    ...value,
    review: {
      ...review,
      intervals: [{ ...review.intervals[0], ended_at: undefined }],
    },
  };
  await expect(open(missingEnd)).rejects.toThrow();
});

it('indexes context anchors across a long portable journal', async () => {
  const count = 5000,
    intervalCount = 2000;
  const revisions = Array.from({ length: count }, (_, i) => ({
    seq: i + 2,
    type: 'edit.accepted',
    recorded_at: time(i + 1),
    participant_id: actor,
    actor_role: 'reviewer',
    updates: [
      {
        revision: i + 1,
        input_kind: 'typing',
        input_kind_source: 'client',
        changes: [{ from: 0, to: 1, insert: i % 2 === 0 ? 'b' : 'a' }],
      },
    ],
  }));
  const groups = revisions.map((event, i) => ({
    first_revision: i + 1,
    last_revision: i + 1,
    author: actor,
    type: 'Replaced text',
    started_at: event.recorded_at,
    ended_at: event.recorded_at,
    added: 1,
    deleted: 1,
    op_count: 1,
    end_reason: 'operation',
  }));
  const intervals = Array.from({ length: intervalCount }, (_, i) => ({
    id: `interval-${i}`,
    client_id: 'client',
    participant_id: actor,
    display_name: 'Alex',
    kind: 'window_unfocused',
    source: 'browser',
    observed_at: time(2 * i + 1),
    started_at: time(2 * i + 1),
    ended_at: time(2 * i + 2),
    finished: true,
    review_seq: count + i + 1,
  }));
  const initial = {
    revision: 0,
    language: 'python',
    text: 'a' + 'x'.repeat(4095),
  };
  const archive = {
    ...v2Sample(),
    exported_at: time(count + 1),
    room: {
      alias: 'long-room',
      created_at: time(0),
      started_at: null,
      closed_at: null,
    },
    cut: {
      through_event_seq: count + 1,
      through_revision: count,
      through_review_seq: count + intervalCount,
      room_status_at_cut: 'open',
    },
    participants: [
      { id: actor, initial_display_name: 'Alex', display_name_at_cut: 'Alex' },
    ],
    initial_document: initial,
    final_document: { ...initial, revision: count },
    events: [
      {
        seq: 1,
        type: 'room.created',
        recorded_at: time(0),
        payload: { initial_language: 'python' },
      },
      ...revisions,
    ],
    groups,
    review: {
      through_event_seq: count + 1,
      through_review_seq: count + intervalCount,
      notes: [],
      note_changes: [],
      note_versions: [],
      intervals,
    },
    summary: {
      participant_count: 1,
      revision_count: count,
      event_count: count + 1,
      execution_count: 0,
      completed_execution_count: 0,
      paste_count: 0,
      note_count: 0,
      event_span_ms: count * 1000,
      interview_duration_ms: null,
    },
  };
  const history = await open(archive);
  const anchored = history.items.filter((item) => item.interval);
  expect(anchored.length).toBe(intervalCount);
  for (let i = 0; i < intervalCount; i++)
    expect(anchored[i].revision).toBe(i * 2 + 1);
  expect(history.documentAt(count).text).toBe(initial.text);
});

it('opens early v1 context records without client_id while requiring it in v2', async () => {
  const interval = {
    id: 'legacy',
    participant_id: 'observer',
    display_name: 'Observer',
    kind: 'window_unfocused',
    source: 'browser',
    observed_at: time(10),
    started_at: null,
    ended_at: null,
    finished: true,
    review_seq: 3,
  };
  const legacy = {
    ...sample(),
    review: {
      through_event_seq: 5,
      through_review_seq: 3,
      notes: [],
      note_changes: [],
      intervals: [interval],
    },
  };
  expect((await open(legacy)).intervals[0].client_id).toBeUndefined();
  const current = v2Sample();
  const v2 = {
    ...current,
    cut: { ...current.cut, through_review_seq: 3 },
    review: { ...current.review, through_review_seq: 3, intervals: [interval] },
  };
  await expect(open(v2)).rejects.toThrow();
  expect(
    (
      await open({
        ...v2,
        review: {
          ...v2.review,
          intervals: [{ ...interval, client_id: 'client' }],
        },
      })
    ).intervals[0].client_id,
  ).toBe('client');
});

it('clips analytics at the raw closure timestamp despite skewed edit clocks', async () => {
  const h = sample();
  h.events[1].recorded_at = time(25); // replica clock ahead of subsequent room closure
  const opened = await open(h);
  expect(opened.timeline.range_start_at).toBe(time(20));
  expect(opened.timeline.range_end_at).toBe(time(25));
  expect(opened.timeline.edits).toEqual([]);
  expect(opened.timeline.size.at(-1)).toEqual({
    revision: 0,
    at: time(20),
    char_count: 3,
  });
  expect(opened.points.at(-1)?.atMs).toBe(Date.parse(time(25)));
  expect(opened.documentAt(2, 5).text).toBe(h.final_document.text);
  expect(opened.summary.event_span_ms).toBe(20000);
});

it('omits waiting before an old seeded room is used and retains candidate idle time', async () => {
  const value = sample();
  value.events[0].recorded_at = '2025-12-31T09:00:00.000Z';
  const reviewerOnly = await open(value);
  expect(reviewerOnly.timeline.range_start_at).toBe(time(10));
  expect(reviewerOnly.timeline.size[0]).toEqual({
    at: time(10),
    revision: 0,
    char_count: 3,
  });
  Object.assign(value.room, { started_at: time(2) });
  const candidate = await open(value);
  expect(candidate.timeline.range_start_at).toBe(time(2));
  expect(candidate.timeline.range_end_at).toBe(time(20));
  expect(candidate.timeline.size[0].at).toBe(time(2));
  expect(candidate.timeline.edits[0].started_at).toBe(time(2));
});

it('keeps a seeded room empty until candidate arrival even without edits', async () => {
  const value = sample();
  value.events = value.events.slice(0, 1);
  value.cut.through_event_seq = 1;
  value.cut.through_revision = 0;
  value.cut.room_status_at_cut = 'open';
  value.final_document = { ...value.initial_document };
  value.participants[0].display_name_at_cut = 'Alex';
  const waiting = await open(value);
  expect(waiting.timeline.range_start_at).toBeNull();
  expect(waiting.timeline.size).toEqual([]);
  Object.assign(value.room, { started_at: time(10) });
  const started = await open(value);
  expect(started.timeline.range_start_at).toBe(time(10));
  expect(started.timeline.range_end_at).toBe(time(25));
  expect(started.timeline.size).toEqual([
    { at: time(10), revision: 0, char_count: 3 },
  ]);
});

it('keeps the run completion and later journal events in a reviewer-only chart', () => {
  const timeline = timelineFor(
    [],
    {},
    3,
    5,
    null,
    [{ started_at: time(10), finished_at: time(15) }],
    Date.parse(time(20)),
    time(25),
  );
  expect(timeline.range_start_at).toBe(time(10));
  expect(timeline.range_end_at).toBe(time(20));
  expect(timeline.size.at(-1)).toEqual({
    at: time(15),
    revision: 0,
    char_count: 3,
  });
});
