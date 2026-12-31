import type { RoomDocument } from '../contracts';
import type { RecordedRun } from '../execution/model';
import { runStatusLabels } from '../execution/model';
import { roomPath } from '../route';
import { languageIDs } from '../editor/languages';
import type { ContextInterval, HistoryRun, ReviewNote } from './model';
import type { TimelineData } from './timeline';
import {
  parseUniqueJSON,
  trustedHistoryKeys,
  verifyHistory,
  type Verification,
} from './verification';

type ObjectValue = Record<string, unknown>;
type Participant = {
  id: string;
  initial_display_name: string;
  display_name_at_cut: string;
};
type Point = {
  revision: number;
  event_seq: number;
  atMs: number;
  author: string;
  label: string;
};
export type LocalRun = HistoryRun & { finished_seq?: number };
type Item = Point & {
  detail?: string;
  run?: LocalRun;
  note?: ReviewNote;
  interval?: ContextInterval;
};
type Change = { from: number; to: number; insert: string };
type Revision = { changes: Change[]; point: Point };
type Fact = {
  at: number;
  stamp: string;
  revision: number;
  added: number;
  deleted: number;
  size: number;
};
type LocalDocument = RoomDocument & { author: string };

export interface LocalHistory {
  alias: string;
  room: {
    alias: string;
    created_at?: string | null;
    started_at?: string | null;
    closed_at?: string | null;
  };
  status: string;
  exportedAt: string;
  participants: Participant[];
  points: Point[];
  items: Item[];
  timeline: TimelineData;
  runs: LocalRun[];
  notes: ReviewNote[];
  noteVersions: ReviewNote[];
  changes: ReviewNote[];
  intervals: ContextInterval[];
  summary: Record<string, number | null>;
  verification: Verification;
  documentAt(revision: number, eventSeq?: number): LocalDocument;
}

function requireValue(
  condition: unknown,
  detail = 'Invalid history format',
): asserts condition {
  if (!condition) throw new Error(detail);
}
function object(value: unknown): ObjectValue {
  requireValue(value && typeof value === 'object' && !Array.isArray(value));
  return value as ObjectValue;
}
function array(value: unknown): unknown[] {
  requireValue(Array.isArray(value));
  return value;
}
function string(value: unknown): string {
  requireValue(typeof value === 'string');
  return value;
}
function number(value: unknown): number {
  requireValue(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
  );
  return value;
}
function date(value: unknown): string {
  const result = string(value);
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      result,
    );
  requireValue(match && Number.isFinite(Date.parse(result)));
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [
    31,
    leap ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  requireValue(
    month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= monthDays[month - 1] &&
      hour < 24 &&
      minute < 60 &&
      second < 60,
    'Invalid history date',
  );
  return result;
}
function fractionalMillisecond(value: string): number {
  return Number((/\.(\d+)/.exec(value)?.[1] ?? '').padEnd(9, '0').slice(3, 9));
}
function durationMs(start: string, end: string): number {
  return Math.max(
    0,
    Date.parse(end) -
      Date.parse(start) -
      Number(fractionalMillisecond(end) < fractionalMillisecond(start)),
  );
}
function exactKeys(value: ObjectValue, allowed: readonly string[]): void {
  requireValue(
    Object.keys(value).every((key) => allowed.includes(key)),
    'Unexpected history property',
  );
}
function languageID(value: unknown): string {
  const id = string(value);
  requireValue(languageIDs.includes(id), 'Unsupported document language');
  return id;
}
function nullableDate(value: unknown): string | null | undefined {
  return value === undefined || value === null ? value : date(value);
}
function code(value: unknown): string {
  const result = string(value);
  requireValue(
    !result.includes('\r') && !result.includes('\0'),
    'History must use LF line endings and valid code text',
  );
  return result;
}
function chars(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}
function boundary(text: string, index: number): boolean {
  return (
    index === 0 ||
    index === text.length ||
    !(text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff)
  );
}
function apply(
  text: string,
  changes: readonly Change[],
): { text: string; added: number; deleted: number } {
  const parts: string[] = [];
  let cursor = 0,
    added = 0,
    deleted = 0;
  for (const { from, to, insert } of changes) {
    requireValue(
      from >= cursor &&
        to >= from &&
        to <= text.length &&
        boundary(text, from) &&
        boundary(text, to),
      'Invalid UTF-16 change range',
    );
    parts.push(text.slice(cursor, from), insert);
    cursor = to;
    added += chars(insert);
    deleted += chars(text.slice(from, to));
  }
  parts.push(text.slice(cursor));
  return { text: parts.join(''), added, deleted };
}
function parseNote(
  value: unknown,
  maxRevision: number,
  maxSeq: number,
  reviewSeq: number,
): ReviewNote {
  const note = object(value);
  exactKeys(note, [
    'id',
    'version',
    'review_seq',
    'revision',
    'event_seq',
    'anchor_at',
    'recorded_at',
    'author_id',
    'author_name',
    'editor_id',
    'editor_name',
    'text',
    'before',
  ]);
  for (const key of [
    'id',
    'author_id',
    'author_name',
    'editor_id',
    'editor_name',
    'text',
  ])
    string(note[key]);
  requireValue(
    number(note.version) > 0 &&
      number(note.review_seq) <= reviewSeq &&
      number(note.revision) <= maxRevision &&
      number(note.event_seq) <= maxSeq,
  );
  date(note.anchor_at);
  date(note.recorded_at);
  if (note.before !== undefined) string(note.before);
  return note as unknown as ReviewNote;
}
function parseInterval(value: unknown, reviewSeq: number): ContextInterval {
  const interval = object(value);
  exactKeys(interval, [
    'id',
    'client_id',
    'participant_id',
    'display_name',
    'kind',
    'source',
    'observed_at',
    'started_at',
    'ended_at',
    'finished',
    'review_seq',
  ]);
  for (const key of ['id', 'participant_id', 'display_name'])
    string(interval[key]);
  if (interval.client_id !== undefined) string(interval.client_id);
  requireValue(
    ['page_hidden', 'window_unfocused', 'room_connection_lost'].includes(
      string(interval.kind),
    ) &&
      ['browser', 'server'].includes(string(interval.source)) &&
      typeof interval.finished === 'boolean' &&
      number(interval.review_seq) <= reviewSeq,
  );
  date(interval.observed_at);
  nullableDate(interval.started_at);
  nullableDate(interval.ended_at);
  return interval as unknown as ContextInterval;
}
function timelineFor(
  facts: Fact[],
  policy: ObjectValue,
  first: number,
  last: number,
  initialSize: number,
  seq: number,
  creationStamp: string,
): TimelineData {
  const analytics = object(policy.analytics ?? {});
  const positive = (key: string, fallback: number) => {
    const value =
      analytics[key] === undefined ? fallback : number(analytics[key]);
    requireValue(value > 0 && value <= 9_223_372_036);
    return value;
  };
  const thresholds = {
    edits_bucket_seconds: positive('edits_bucket_seconds', 60),
    timeline_minor_tick_seconds: positive('timeline_minor_tick_seconds', 300),
    timeline_major_tick_seconds: positive('timeline_major_tick_seconds', 600),
  };
  const step = thresholds.edits_bucket_seconds * 1000;
  const iso = (value: number) => new Date(value).toISOString();
  const edits = new Map<number, TimelineData['edits'][number]>();
  // Backend analytics uses the creation time for nonempty initial documents,
  // otherwise the first substantive edit. Its last edit defines the grid end.
  const gridStamp =
    seq === 0
      ? undefined
      : initialSize > 0
        ? creationStamp
        : facts.find((fact) => fact.added + fact.deleted > 0)?.stamp;
  const gridFirst = gridStamp === undefined ? undefined : Date.parse(gridStamp);
  const gridFraction =
    gridStamp === undefined ? 0 : fractionalMillisecond(gridStamp);
  const gridEnd = facts.reduce(
    (latest, fact) =>
      fact.at > latest.at ||
      (fact.at === latest.at &&
        fractionalMillisecond(fact.stamp) > fractionalMillisecond(latest.stamp))
        ? { at: fact.at, stamp: fact.stamp }
        : latest,
    { at: gridFirst ?? first, stamp: gridStamp ?? creationStamp },
  );
  const gridLast = gridEnd.at;
  const size: TimelineData['size'] =
    gridFirst === undefined
      ? []
      : [{ at: iso(gridFirst), revision: 0, char_count: initialSize }];
  for (const fact of facts) {
    if (gridFirst === undefined) continue;
    const remainder = fractionalMillisecond(fact.stamp) - gridFraction;
    const offset = fact.at - gridFirst;
    const wholeOffset = offset - Number(remainder < 0);
    if (wholeOffset < 0) continue;
    const atGridEnd =
      fact.at === gridLast &&
      fractionalMillisecond(fact.stamp) ===
        fractionalMillisecond(gridEnd.stamp);
    const index =
      Math.floor(wholeOffset / step) -
      (atGridEnd && offset > 0 && offset % step === 0 && remainder === 0
        ? 1
        : 0);
    const start = gridFirst + index * step;
    const bucket = edits.get(index) ?? {
      started_at: iso(start),
      ended_at: iso(Math.min(gridLast, start + step)),
      added: 0,
      deleted: 0,
    };
    bucket.added += fact.added;
    bucket.deleted += fact.deleted;
    edits.set(index, bucket);
    if (fact.size !== size.at(-1)?.char_count)
      size.push({
        at: iso(fact.at),
        revision: fact.revision,
        char_count: fact.size,
      });
  }
  const tail = size.at(-1);
  if (
    tail &&
    (tail.at !== iso(gridLast) ||
      tail.revision !== (facts.at(-1)?.revision ?? 0))
  )
    size.push({
      ...tail,
      at: iso(gridLast),
      revision: facts.at(-1)?.revision ?? 0,
    });
  return {
    through_event_seq: seq,
    algorithm_version:
      typeof analytics.version === 'string'
        ? analytics.version
        : 'heuristics.v1',
    time_basis: 'recorded_at',
    range_start_at: seq > 0 ? iso(first) : null,
    range_end_at: seq > 0 ? iso(last) : null,
    thresholds,
    edits: [...edits.values()],
    size,
    buckets: [],
    markers: [],
  };
}

export async function openHistory(
  file: Blob,
  keys = trustedHistoryKeys(),
): Promise<LocalHistory> {
  const bytes = await file.arrayBuffer();
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
  const archive = object(parseUniqueJSON(raw));
  requireValue(
    archive.format === 'potampad-history' &&
      (archive.format_version === 1 || archive.format_version === 2) &&
      archive.position_encoding === 'utf-16' &&
      archive.line_ending === 'LF',
    'Unsupported history format',
  );
  const v2 = archive.format_version === 2;
  exactKeys(archive, [
    'format',
    'format_version',
    'position_encoding',
    'line_ending',
    'exported_at',
    'cut',
    'room',
    'policy',
    'initial_document',
    'final_document',
    'participants',
    'events',
    'groups',
    'pending_group',
    'review',
    'summary',
    'signature',
  ]);
  const cut = object(archive.cut),
    maxSeq = number(cut.through_event_seq),
    maxRevision = number(cut.through_revision);
  exactKeys(cut, [
    'through_event_seq',
    'through_revision',
    'room_status_at_cut',
    'through_review_seq',
  ]);
  const status = string(cut.room_status_at_cut);
  requireValue(status === 'open' || status === 'closed');
  const exportedAt = date(archive.exported_at);
  const roomData = object(archive.room),
    alias = string(roomData.alias);
  requireValue(roomPath(alias) === `/r/${alias}`, 'Invalid room alias');
  exactKeys(roomData, ['alias', 'created_at', 'started_at', 'closed_at']);
  const room = {
    alias,
    created_at: nullableDate(roomData.created_at),
    started_at: nullableDate(roomData.started_at),
    closed_at: nullableDate(roomData.closed_at),
  };
  if (v2)
    requireValue(
      typeof room.created_at === 'string' &&
        room.started_at !== undefined &&
        room.closed_at !== undefined,
    );
  const initial = object(archive.initial_document),
    final = object(archive.final_document);
  exactKeys(initial, ['revision', 'text', 'language']);
  exactKeys(final, ['revision', 'text', 'language']);
  let text = code(initial.text),
    language = languageID(initial.language),
    size = chars(text),
    revision = 0;
  requireValue(
    number(initial.revision) === 0 && number(final.revision) === maxRevision,
  );
  const initialText = text,
    initialLanguage = language,
    initialSize = size;
  const participants: Participant[] = array(archive.participants).map(
    (value) => {
      const p = object(value);
      exactKeys(p, ['id', 'initial_display_name', 'display_name_at_cut']);
      return {
        id: string(p.id),
        initial_display_name: string(p.initial_display_name),
        display_name_at_cut: string(p.display_name_at_cut),
      };
    },
  );
  const names = new Map(
    participants.map((p) => [p.id, p.initial_display_name]),
  );
  requireValue(names.size === participants.length);
  const points: Point[] = [],
    items: Item[] = [],
    revisions: Revision[] = [],
    facts: Fact[] = [],
    runs: LocalRun[] = [];
  const runMap = new Map<string, LocalRun>();
  const checkpoints = new Map<number, string>([[0, text]]);
  const languageBySeq = [initialLanguage];
  const revisionBySeq = [0];
  const editItems: Item[] = [];
  const events = array(archive.events);
  requireValue(events.length === maxSeq);
  const first = events.length
    ? Date.parse(date(object(events[0]).recorded_at))
    : Date.parse(exportedAt);
  let last = first,
    pasteCount = 0,
    completed = 0,
    priorTime = first;
  points.push({
    revision: 0,
    event_seq: 0,
    atMs: first,
    author: 'System',
    label: 'Initial document',
  });
  for (const [index, value] of events.entries()) {
    const event = object(value),
      seq = number(event.seq),
      recordedAt = date(event.recorded_at),
      atMs = Date.parse(recordedAt),
      type = string(event.type);
    requireValue(seq === index + 1, 'Invalid event sequence');
    exactKeys(event, [
      'seq',
      'type',
      'recorded_at',
      'participant_id',
      'actor_role',
      'payload',
      'updates',
    ]);
    priorTime = Math.max(priorTime, atMs);
    last = Math.max(last, atMs);
    languageBySeq.push(language);
    revisionBySeq.push(revision);
    const id =
      event.participant_id === undefined ? '' : string(event.participant_id);
    requireValue(!id || names.has(id), 'Unknown event participant');
    const author = id ? (names.get(id) ?? 'Participant') : 'System';
    if (event.actor_role !== undefined)
      requireValue(
        ['participant', 'reviewer', 'delegated_reviewer'].includes(
          string(event.actor_role),
        ),
      );
    requireValue(
      [
        'room.created',
        'edit.accepted',
        'document.language_changed',
        'participant.renamed',
        'room.closed',
        'execution.changed',
        'execution.started',
        'execution.finished',
        'event.redacted',
      ].includes(type),
      'Unsupported history event',
    );
    const payload = object(event.payload ?? {});
    const point: Point = {
      revision,
      event_seq: seq,
      atMs: priorTime,
      author,
      label: type.replace(/[._]/g, ' '),
    };
    if (type === 'edit.accepted') {
      const updates = array(event.updates);
      requireValue(updates.length > 0);
      for (const value of updates) {
        const update = object(value);
        exactKeys(update, [
          'revision',
          'changes',
          'input_kind',
          'input_kind_source',
        ]);
        requireValue(
          number(update.revision) === ++revision,
          'Invalid revision sequence',
        );
        const changes = array(update.changes).map((value) => {
          const c = object(value);
          exactKeys(c, ['from', 'to', 'insert']);
          return {
            from: number(c.from),
            to: number(c.to),
            insert: code(c.insert),
          };
        });
        const result = apply(text, changes);
        text = result.text;
        size += result.added - result.deleted;
        const kind = string(update.input_kind);
        string(update.input_kind_source);
        if (kind === 'paste') pasteCount++;
        const editPoint = {
          ...point,
          revision,
          label:
            kind === 'paste'
              ? 'Pasted content'
              : kind === 'typing'
                ? 'Typing'
                : 'Edit',
        };
        points.push(editPoint);
        revisions.push({ changes, point: editPoint });
        facts.push({
          at: atMs,
          stamp: recordedAt,
          revision,
          added: result.added,
          deleted: result.deleted,
          size,
        });
        if (revision % 256 === 0) checkpoints.set(revision, text);
      }
      revisionBySeq[seq] = revision;
      editItems.push({
        ...points.at(-1)!,
        atMs,
        detail: `r${revision - updates.length + 1}–${revision}`,
      });
      continue;
    }
    requireValue(event.updates === undefined);
    if (type === 'document.language_changed') {
      language = languageID(payload.language);
      languageBySeq[seq] = language;
      point.label = 'Language changed';
    } else if (type === 'participant.renamed') {
      const target = string(payload.participant_id),
        name = string(payload.display_name);
      requireValue(names.has(target));
      names.set(target, name);
      point.label = 'Participant renamed';
    } else if (type === 'room.created') point.label = 'Room created';
    else if (type === 'room.closed') point.label = 'Room closed';
    else if (type === 'execution.started') {
      const runId = string(payload.run_id),
        runRevision = number(payload.revision);
      requireValue(!runMap.has(runId) && runRevision <= revision);
      const run: LocalRun = {
        run_id: runId,
        start_seq: seq,
        revision: runRevision,
        language: languageID(payload.language),
        participant_id: string(payload.participant_id),
        author_display_name: author,
        started_at: recordedAt,
        finished_at: null,
        result: null,
      };
      runs.push(run);
      runMap.set(runId, run);
      point.label = 'Run started';
    } else if (type === 'execution.finished') {
      const runId = string(payload.run_id),
        run = runMap.get(runId);
      requireValue(run && !run.finished_at);
      const resultStatus = string(payload.status);
      requireValue(
        Object.prototype.hasOwnProperty.call(runStatusLabels, resultStatus),
      );
      const result: RecordedRun = {
        run_id: runId,
        status: resultStatus as RecordedRun['status'],
        stdout: string(payload.stdout),
        stderr: string(payload.stderr),
        duration_ms:
          payload.duration_ms === null ? null : number(payload.duration_ms),
      };
      run.finished_at = recordedAt;
      run.finished_seq = seq;
      run.result = result;
      run.status = result.status;
      if (result.status === 'completed') completed++;
      point.label = `Run · ${result.status}`;
      items.push({
        ...point,
        atMs,
        revision: run.revision,
        run,
        detail: `r${run.revision}`,
      });
      points.push(point);
      continue;
    } else if (type === 'event.redacted') {
      points.push(point);
      continue;
    }
    points.push(point);
    if (type !== 'execution.started') items.push({ ...point, atMs });
  }
  for (const run of runs.filter((run) => !run.finished_at)) {
    items.push({
      revision: run.revision,
      event_seq: run.start_seq,
      atMs: Date.parse(run.started_at),
      author: run.author_display_name ?? 'System',
      label: 'Run started',
      run,
      detail: `r${run.revision}`,
    });
  }
  const groups = array(archive.groups).map(object);
  if (archive.pending_group !== null)
    groups.push(object(archive.pending_group));
  if (groups.length === 0) {
    for (const item of editItems) items.push(item);
  } else {
    let lastGroupRevision = 0;
    for (const group of groups) {
      const from = number(group.first_revision),
        to = number(group.last_revision);
      requireValue(
        from > lastGroupRevision && to >= from && to <= revision,
        'Invalid history group range',
      );
      for (let missed = lastGroupRevision + 1; missed < from; missed++)
        items.push(revisions[missed - 1].point);
      lastGroupRevision = to;
      exactKeys(group, [
        'first_revision',
        'last_revision',
        'author',
        'author_display_name',
        'type',
        'started_at',
        'ended_at',
        'updated_at',
        'added',
        'deleted',
        'op_count',
        'end_reason',
      ]);
      const started = date(group.started_at);
      date(group.ended_at ?? group.updated_at);
      number(group.added);
      number(group.deleted);
      number(group.op_count);
      const authorID = string(group.author);
      const target = revisions[to - 1].point;
      items.push({
        ...target,
        atMs: Date.parse(started),
        author:
          group.author_display_name === undefined
            ? revisions[from - 1].point.author ||
              names.get(authorID) ||
              'System'
            : string(group.author_display_name),
        label: string(group.type),
        detail: from === to ? `r${to}` : `r${from}–${to}`,
      });
    }
    for (let missed = lastGroupRevision + 1; missed <= revision; missed++)
      items.push(revisions[missed - 1].point);
  }
  requireValue(
    revision === maxRevision &&
      text === code(final.text) &&
      language === languageID(final.language),
    'History replay disagrees with final document',
  );
  requireValue(
    participants.every((p) => names.get(p.id) === p.display_name_at_cut),
    'Participant roster disagrees with rename history',
  );
  const review = object(archive.review ?? {}),
    reviewSeq = number(
      v2 ? review.through_review_seq : (review.through_review_seq ?? 0),
    );
  if (v2)
    requireValue(
      number(cut.through_review_seq) === reviewSeq &&
        number(review.through_event_seq) === maxSeq,
    );
  exactKeys(review, [
    'through_event_seq',
    'through_review_seq',
    'notes',
    'note_changes',
    'note_versions',
    'intervals',
  ]);
  if (v2) {
    for (const key of ['notes', 'note_changes', 'note_versions', 'intervals'])
      array(review[key]);
  }
  const parseNotes = (value: unknown) =>
    array(value ?? []).map((note) =>
      parseNote(note, maxRevision, maxSeq, reviewSeq),
    );
  const notes = parseNotes(review.notes),
    changes = parseNotes(review.note_changes),
    noteVersions =
      review.note_versions === undefined
        ? [
            ...new Map(
              [...notes, ...changes].map((note) => [
                `${note.id}:${note.version}`,
                note,
              ]),
            ).values(),
          ].sort((a, b) => a.review_seq - b.review_seq)
        : parseNotes(review.note_versions);
  const intervals = array(review.intervals ?? []).map((value) =>
    parseInterval(value, reviewSeq),
  );
  if (v2) {
    const latest = new Map<string, ReviewNote>();
    let lastSeq = 0;
    for (const note of noteVersions) {
      const previous = latest.get(note.id);
      const editSeq =
        note.revision === 0 ? 1 : revisions[note.revision - 1].point.event_seq;
      requireValue(
        note.event_seq === editSeq ||
          (note.event_seq >= editSeq &&
            revisionBySeq[note.event_seq] === note.revision),
        'Invalid note anchor',
      );
      if (previous)
        requireValue(
          note.anchor_at === previous.anchor_at &&
            note.event_seq === previous.event_seq &&
            note.revision === previous.revision &&
            note.author_id === previous.author_id &&
            note.author_name === previous.author_name &&
            note.before === previous.text,
          'Inconsistent note version metadata',
        );
      requireValue(
        note.review_seq > lastSeq &&
          note.version === (latest.get(note.id)?.version ?? 0) + 1,
        'Invalid note version sequence',
      );
      lastSeq = note.review_seq;
      latest.set(note.id, note);
    }
    const identical = (left: ReviewNote, right: ReviewNote | undefined) =>
      right &&
      Object.keys(left).length === Object.keys(right).length &&
      Object.entries(left).every(
        ([key, value]) => right[key as keyof ReviewNote] === value,
      );
    requireValue(
      notes.length === latest.size &&
        new Set(notes.map((note) => note.id)).size === notes.length &&
        notes.every((note) => identical(note, latest.get(note.id))),
      'Review notes disagree with version journal',
    );
    const expectedChanges = noteVersions.filter((note) => note.version > 1);
    requireValue(
      changes.length === expectedChanges.length &&
        changes.every((note, index) => identical(note, expectedChanges[index])),
      'Note changes disagree with version journal',
    );
  }
  for (const note of notes)
    items.push({
      revision: note.revision,
      event_seq: note.event_seq,
      atMs: Date.parse(note.anchor_at),
      author: note.author_name,
      label: 'Reviewer note',
      detail: note.text,
      note,
    });
  for (const interval of intervals) {
    const atMs = Date.parse(interval.started_at ?? interval.observed_at);
    let index = points.length - 1;
    while (index > 0 && points[index].atMs > atMs) index--;
    const p = points[index];
    items.push({
      ...p,
      atMs,
      author: interval.display_name,
      label: interval.kind.replace(/_/g, ' '),
      interval,
    });
  }
  items.sort(
    (a, b) =>
      a.atMs - b.atMs || a.event_seq - b.event_seq || a.revision - b.revision,
  );
  const summary: LocalHistory['summary'] = {
    participant_count: participants.length,
    revision_count: revision,
    event_count: maxSeq,
    execution_count: runs.length,
    completed_execution_count: completed,
    paste_count: pasteCount,
    note_count: notes.length,
    event_span_ms: events.length
      ? durationMs(
          date(object(events[0]).recorded_at),
          date(object(events[events.length - 1]).recorded_at),
        )
      : 0,
    interview_duration_ms:
      room.started_at && room.closed_at
        ? durationMs(room.started_at, room.closed_at)
        : null,
  };
  if (v2) {
    const reported = object(archive.summary);
    exactKeys(reported, Object.keys(summary));
    for (const [key, value] of Object.entries(summary))
      requireValue(
        reported[key] === value,
        `History summary disagrees with journal: ${key}`,
      );
  }
  const timeline = timelineFor(
    facts,
    object(archive.policy),
    first,
    last,
    initialSize,
    maxSeq,
    room.created_at ??
      (events.length ? date(object(events[0]).recorded_at) : exportedAt),
  );
  const verification = await verifyHistory(raw, archive, keys, bytes);
  // Random access uses sparse checkpoints; each update is replayed in UTF-16.
  const documentAt = (requested: number, eventSeq?: number): LocalDocument => {
    requireValue(
      Number.isSafeInteger(requested) &&
        requested >= 0 &&
        requested <= revision,
    );
    const checkpoint = Math.floor(requested / 256) * 256;
    let contents = checkpoints.get(checkpoint) ?? initialText;
    for (let i = checkpoint; i < requested; i++)
      contents = apply(contents, revisions[i].changes).text;
    const anchor =
      eventSeq ??
      (requested === 0 ? 0 : revisions[requested - 1].point.event_seq);
    requireValue(
      Number.isSafeInteger(anchor) &&
        anchor >= 0 &&
        anchor <= maxSeq &&
        (requested === 0 || anchor >= revisions[requested - 1].point.event_seq),
    );
    const lang = languageBySeq[anchor];
    return {
      revision: requested,
      event_seq: anchor,
      text: contents,
      language: lang,
      author:
        requested === 0 ? 'System' : revisions[requested - 1].point.author,
    };
  };
  return {
    alias,
    room,
    status,
    exportedAt,
    participants,
    points,
    items,
    timeline,
    runs,
    notes,
    noteVersions,
    changes,
    intervals,
    summary,
    verification,
    documentAt,
  };
}
