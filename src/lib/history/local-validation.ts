import { languageIDs } from '../editor/languages';
import type { ContextInterval, ReviewNote } from './model';

export type ObjectValue = Record<string, unknown>;

export function requireValue(
  condition: unknown,
  detail = 'Invalid history format',
): asserts condition {
  if (!condition) throw new Error(detail);
}
export function object(value: unknown): ObjectValue {
  requireValue(value && typeof value === 'object' && !Array.isArray(value));
  return value as ObjectValue;
}
export function array(value: unknown): unknown[] {
  requireValue(Array.isArray(value));
  return value;
}
export function string(value: unknown): string {
  requireValue(typeof value === 'string');
  return value;
}
export function number(value: unknown): number {
  requireValue(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
  );
  return value;
}
export function date(value: unknown): string {
  const result = string(value);
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      result,
    );
  requireValue(
    match && Number.isFinite(Date.parse(result)),
    'Invalid history date',
  );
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
export function fractionalMillisecond(value: string): number {
  return Number((/\.(\d+)/.exec(value)?.[1] ?? '').padEnd(9, '0').slice(3, 9));
}
export function durationMs(start: string, end: string): number {
  return (
    Date.parse(end) -
    Date.parse(start) -
    Number(fractionalMillisecond(end) < fractionalMillisecond(start))
  );
}
export function exactKeys(
  value: ObjectValue,
  allowed: readonly string[],
): void {
  requireValue(
    Object.keys(value).every((key) => allowed.includes(key)),
    'Unexpected history property',
  );
}
export function languageID(value: unknown): string {
  const id = string(value);
  requireValue(languageIDs.includes(id), 'Unsupported document language');
  return id;
}
export function nullableDate(value: unknown): string | null | undefined {
  return value === undefined || value === null ? value : date(value);
}
export function parseNote(
  value: unknown,
  maxRevision: number,
  maxSeq: number,
  reviewSeq: number,
): ReviewNote {
  const note = object(value);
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
      number(note.review_seq) > 0 &&
      number(note.review_seq) <= reviewSeq &&
      number(note.revision) <= maxRevision &&
      number(note.event_seq) > 0 &&
      number(note.event_seq) <= maxSeq,
  );
  date(note.anchor_at);
  date(note.recorded_at);
  if (note.before !== undefined) string(note.before);
  return note as unknown as ReviewNote;
}
export function parseInterval(
  value: unknown,
  reviewSeq: number,
  v2: boolean,
): ContextInterval {
  const interval = object(value);
  for (const key of ['id', 'participant_id', 'display_name'])
    string(interval[key]);
  // The client identifier was added during the lifetime of v1.
  if (v2 || interval.client_id !== undefined) string(interval.client_id);
  requireValue(
    ['page_hidden', 'window_unfocused', 'room_connection_lost'].includes(
      string(interval.kind),
    ) &&
      ['browser', 'server'].includes(string(interval.source)) &&
      typeof interval.finished === 'boolean' &&
      number(interval.review_seq) > 0 &&
      number(interval.review_seq) <= reviewSeq,
  );
  date(interval.observed_at);
  if (interval.started_at !== null) date(interval.started_at);
  if (interval.ended_at !== null) date(interval.ended_at);
  requireValue(
    interval.finished || interval.ended_at === null,
    'Unfinished interval has an end',
  );
  return interval as unknown as ContextInterval;
}

export function uuid(value: unknown): string {
  const id = string(value);
  requireValue(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
    'Invalid participant or record identifier',
  );
  return id;
}

// Compare full RFC 3339 timestamps; Date.parse alone discards sub-ms precision.
export function compareDates(left: string, right: string): number {
  return (
    Date.parse(left) - Date.parse(right) ||
    fractionalMillisecond(left) - fractionalMillisecond(right)
  );
}

interface RoomDates {
  created_at?: string | null;
  started_at?: string | null;
  closed_at?: string | null;
}

export function validateRoomDates(
  room: RoomDates,
  status: string,
  v2: boolean,
): void {
  if (v2) {
    requireValue(
      typeof room.created_at === 'string' &&
        room.started_at !== undefined &&
        room.closed_at !== undefined,
      'Incomplete room dates',
    );
    requireValue(
      (status === 'closed') === (room.closed_at !== null),
      'Room status disagrees with closure date',
    );
  } else {
    requireValue(
      status !== 'open' || !room.closed_at,
      'Open room has a closure date',
    );
  }
  requireValue(
    !room.created_at ||
      !room.started_at ||
      compareDates(room.created_at, room.started_at) <= 0,
    'Interview starts before room creation',
  );
  requireValue(
    !room.created_at ||
      !room.closed_at ||
      compareDates(room.created_at, room.closed_at) <= 0,
    'Room closes before creation',
  );
  requireValue(
    !room.started_at ||
      !room.closed_at ||
      compareDates(room.started_at, room.closed_at) <= 0,
    'Room closes before interview start',
  );
}

// The close payload is optional in the public examples. When supplied, its
// recorded boundary must agree with the journal and the room snapshot.
export function validateClosure(
  payload: ObjectValue,
  room: RoomDates,
  recordedAt: string,
  seq: number,
  revision: number,
  participant: string,
): void {
  if (room.closed_at)
    requireValue(
      compareDates(room.closed_at, recordedAt) === 0,
      'Closure event disagrees with room date',
    );
  if (payload.closed_at !== undefined)
    requireValue(
      compareDates(date(payload.closed_at), recordedAt) === 0,
      'Closure payload disagrees with event date',
    );
  if (payload.final_event_seq !== undefined)
    requireValue(
      number(payload.final_event_seq) === seq,
      'Invalid closure event boundary',
    );
  if (payload.final_revision !== undefined)
    requireValue(
      number(payload.final_revision) === revision,
      'Invalid closure revision boundary',
    );
  if (payload.status !== undefined)
    requireValue(payload.status === 'closed', 'Invalid closure status');
  if (payload.room_id !== undefined) uuid(payload.room_id);
  if (payload.close_reason !== undefined) string(payload.close_reason);
  if (payload.closed_by !== undefined) {
    // Legacy user-initiated closures may omit this field. System closures use null.
    const closedBy =
      payload.closed_by === null || payload.closed_by === ''
        ? ''
        : uuid(payload.closed_by);
    requireValue(
      closedBy === participant,
      'Closure actor disagrees with event',
    );
  }
}

// Keep the classification order in sync with backend/internal/history/groups.go.
export function groupType(
  inputKind: string,
  added: number,
  deleted: number,
): string {
  if (inputKind === 'paste') return 'Pasted content';
  if (added && deleted) return 'Replaced text';
  if (added) return 'Inserted code';
  if (deleted) return 'Deleted code';
  return 'Empty change';
}

export function parseGroup(value: unknown, pending: boolean) {
  const group = object(value);
  const common = [
    'first_revision',
    'last_revision',
    'author',
    'author_display_name',
    'type',
    'started_at',
    'added',
    'deleted',
    'op_count',
  ];
  if (pending) {
    // The pending-group schema allows additional fields, but a sealed boundary
    // is contradictory on a pending group.
    requireValue(
      group.ended_at === undefined && group.end_reason === undefined,
      'Pending group contains a sealed boundary',
    );
  } else {
    exactKeys(group, [...common, 'ended_at', 'end_reason']);
    requireValue(
      typeof group.end_reason === 'string',
      'Missing group end_reason',
    );
  }
  const from = number(group.first_revision),
    to = number(group.last_revision);
  const started = date(group.started_at),
    ended = date(pending ? group.updated_at : group.ended_at);
  const count = number(group.op_count);
  requireValue(
    from > 0 && to >= from && count === to - from + 1,
    'Invalid history group range or operation count',
  );
  requireValue(
    compareDates(started, ended) <= 0,
    'Invalid history group dates',
  );
  return {
    from,
    to,
    started,
    ended,
    authorID: uuid(group.author),
    authorName:
      group.author_display_name === undefined
        ? undefined
        : string(group.author_display_name),
    label: string(group.type),
    endReason: pending ? undefined : string(group.end_reason),
    added: number(group.added),
    deleted: number(group.deleted),
  };
}

function sameNote(left: ReviewNote, right: ReviewNote | undefined): boolean {
  const keys: (keyof ReviewNote)[] = [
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
  ];
  return !!right && keys.every((key) => left[key] === right[key]);
}

export function validateNoteJournal(
  notes: readonly ReviewNote[],
  changes: readonly ReviewNote[],
  versions: readonly ReviewNote[],
  fullJournal: boolean,
  revisionBySeq: readonly number[],
  eventByRevision: (revision: number) => number,
): void {
  const latest = new Map<string, ReviewNote>();
  let lastSeq = 0;
  for (const note of versions) {
    const previous = latest.get(note.id);
    const editSeq = eventByRevision(note.revision);
    requireValue(
      note.event_seq === editSeq ||
        (note.event_seq >= editSeq &&
          revisionBySeq[note.event_seq] === note.revision),
      'Invalid note anchor',
    );
    if (previous) {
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
        note.version === previous.version + 1,
        'Invalid note version sequence',
      );
    } else {
      // v1 omits the initial version of edited notes. All later revisions
      // remain available in note_changes, starting at version 2.
      requireValue(
        note.version === 1 || (!fullJournal && note.version === 2),
        'Invalid note version sequence',
      );
      if (note.version === 1)
        requireValue(
          note.before === undefined &&
            note.author_id === note.editor_id &&
            note.author_name === note.editor_name,
          'Invalid initial note metadata',
        );
      else
        requireValue(note.before !== undefined, 'Missing previous note text');
    }
    requireValue(note.review_seq > lastSeq, 'Invalid note review sequence');
    lastSeq = note.review_seq;
    latest.set(note.id, note);
  }
  requireValue(
    notes.length === latest.size &&
      new Set(notes.map((note) => note.id)).size === notes.length &&
      notes.every((note) => sameNote(note, latest.get(note.id))),
    'Review notes disagree with version journal',
  );
  const expectedChanges = versions.filter((note) => note.version > 1);
  requireValue(
    changes.length === expectedChanges.length &&
      changes.every((note, index) => sameNote(note, expectedChanges[index])),
    'Note changes disagree with version journal',
  );
}
