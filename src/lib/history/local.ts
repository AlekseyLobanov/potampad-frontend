import type { RoomDocument } from '../contracts';
import type { RecordedRun } from '../execution/model';
import { runStatusLabels } from '../execution/model';
import { roomPath } from '../route';
import type { ContextInterval, HistoryRun, ReviewNote } from './model';
import type { TimelineData } from './timeline';
import { timelineFor, type Fact } from './local-timeline';
import { pointIndex } from './point-index';
import {
  array,
  compareDates,
  date,
  durationMs,
  exactKeys,
  languageID,
  nullableDate,
  number,
  object,
  parseGroup,
  groupType,
  parseInterval,
  parseNote,
  requireValue,
  string,
  uuid,
  validateClosure,
  validateRoomDates,
  validateNoteJournal,
} from './local-validation';
import {
  parseUniqueJSON,
  trustedHistoryKeys,
  verifyHistory,
  type Verification,
} from './verification';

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
type Revision = {
  changes: Change[];
  point: Point;
  participantID: string;
  inputKind: string;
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
  if (v2)
    exactKeys(roomData, ['alias', 'created_at', 'started_at', 'closed_at']);
  const room = {
    alias,
    created_at: nullableDate(roomData.created_at),
    started_at: nullableDate(roomData.started_at),
    closed_at: nullableDate(roomData.closed_at),
  };
  validateRoomDates(room, status, v2);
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
        id: uuid(p.id),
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
  let closed = false;
  let closureStamp: string | undefined;
  let activeRun: LocalRun | undefined;
  let pasteCount = 0,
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
    requireValue(
      (seq === 1) === (type === 'room.created'),
      'Invalid room creation event',
    );
    // Opaque redacted entries do not change document or lifecycle state.
    requireValue(
      !closed || type === 'event.redacted',
      'Room event after closure',
    );
    priorTime = Math.max(priorTime, atMs);
    languageBySeq.push(language);
    revisionBySeq.push(revision);
    const id =
      event.participant_id === undefined ? '' : uuid(event.participant_id);
    requireValue(!id || names.has(id), 'Unknown event participant');
    const author = id ? (names.get(id) ?? 'Participant') : 'System';
    if (event.actor_role !== undefined) {
      const role = string(event.actor_role);
      requireValue(
        id && ['participant', 'reviewer', 'delegated_reviewer'].includes(role),
        'Invalid event actor role',
      );
      if (
        [
          'edit.accepted',
          'participant.renamed',
          'document.language_changed',
          'execution.started',
        ].includes(type)
      )
        requireValue(
          role !== 'delegated_reviewer',
          'Read-only reviewer cannot author a write event',
        );
      if (['room.created', 'room.closed', 'execution.changed'].includes(type))
        requireValue(role === 'reviewer', 'Invalid reviewer event role');
    }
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
    const payload = event.payload === undefined ? {} : object(event.payload);
    const point: Point = {
      revision,
      event_seq: seq,
      atMs: priorTime,
      author,
      label: type.replace(/[._]/g, ' '),
    };
    if (type === 'edit.accepted') {
      const updates = array(event.updates);
      requireValue(
        id && updates.length > 0,
        'Invalid edit author or empty update batch',
      );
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
        const source = string(update.input_kind_source);
        requireValue(
          [
            'typing',
            'paste',
            'drop',
            'completion',
            'undo',
            'redo',
            'ime',
            'unknown',
          ].includes(kind) &&
            (source === 'client' ||
              (source === 'unspecified' && kind === 'unknown')),
          'Invalid edit input kind or source',
        );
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
        revisions.push({
          changes,
          point: editPoint,
          participantID: id,
          inputKind: kind,
        });
        facts.push({
          at: atMs,
          stamp: recordedAt,
          revision,
          added: result.added,
          deleted: result.deleted,
          size,
        });
        // TODO: Bound retained checkpoint bytes for very large documents while
        // preserving efficient random access and exact portable replay.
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
      requireValue(id, 'Language change has no actor');
      language = languageID(payload.language);
      languageBySeq[seq] = language;
      point.label = 'Language changed';
    } else if (type === 'participant.renamed') {
      const target = uuid(payload.participant_id),
        name = string(payload.display_name);
      requireValue(
        names.has(target) && target === id,
        'Rename actor disagrees with participant',
      );
      names.set(target, name);
      point.label = 'Participant renamed';
    } else if (type === 'room.created') {
      if (payload.initial_language !== undefined)
        requireValue(
          languageID(payload.initial_language) === initialLanguage,
          'Creation event disagrees with initial language',
        );
      if (room.created_at)
        requireValue(
          compareDates(room.created_at, recordedAt) === 0,
          'Creation event disagrees with room date',
        );
      point.label = 'Room created';
    } else if (type === 'room.closed') {
      requireValue(
        status === 'closed' && !activeRun,
        'Room closure disagrees with open state or execution',
      );
      validateClosure(payload, room, recordedAt, seq, revision, id);
      closed = true;
      closureStamp = recordedAt;
      point.label = 'Room closed';
    } else if (type === 'execution.changed') {
      requireValue(
        typeof payload.enabled === 'boolean' && (payload.enabled || !activeRun),
        'Invalid execution setting',
      );
    } else if (type === 'execution.started') {
      const runId = uuid(payload.run_id),
        runRevision = number(payload.revision),
        runLanguage = languageID(payload.language),
        runParticipant = uuid(payload.participant_id);
      uuid(payload.client_id);
      const deadline = date(payload.deadline);
      requireValue(
        compareDates(deadline, recordedAt) > 0,
        'Execution deadline precedes its start',
      );
      requireValue(
        !activeRun &&
          !runMap.has(runId) &&
          runRevision === revision &&
          runLanguage === language &&
          runParticipant === id &&
          names.has(runParticipant),
        'Invalid execution start reference',
      );
      const run: LocalRun = {
        run_id: runId,
        start_seq: seq,
        revision: runRevision,
        language: runLanguage,
        participant_id: runParticipant,
        author_display_name: author,
        started_at: recordedAt,
        finished_at: null,
        result: null,
      };
      runs.push(run);
      runMap.set(runId, run);
      activeRun = run;
      point.label = 'Run started';
    } else if (type === 'execution.finished') {
      const runId = uuid(payload.run_id),
        run = runMap.get(runId);
      requireValue(
        run && run === activeRun && !run.finished_at,
        'Invalid execution finish reference',
      );
      activeRun = undefined;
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
  // An empty journal has no lifecycle events. It may represent an empty open snapshot.
  requireValue(
    events.length === 0 ? status === 'open' : closed === (status === 'closed'),
    'Room status disagrees with lifecycle events',
  );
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
  const groups = array(archive.groups).map((value) => parseGroup(value, false));
  if (archive.pending_group !== null) {
    requireValue(status === 'open', 'Closed room has a pending group');
    const pending = parseGroup(archive.pending_group, true);
    requireValue(
      pending.to === revision,
      'Pending group must end at the snapshot revision',
    );
    groups.push(pending);
  }
  let lastGroupRevision = 0;
  let previousGroup: ReturnType<typeof parseGroup> | undefined;
  let latestEditStamp: string | undefined;
  if (groups.length === 0 && !v2) {
    for (const item of editItems) items.push(item);
  } else {
    for (const group of groups) {
      const { from, to, started, ended, authorID, authorName, label } = group;
      requireValue(
        from > lastGroupRevision &&
          to <= revision &&
          (!v2 || from === lastGroupRevision + 1),
        'Invalid history group range',
      );
      const sparse = from > lastGroupRevision + 1;
      for (let missed = lastGroupRevision + 1; missed < from; missed++) {
        items.push(revisions[missed - 1].point);
        const stamp = facts[missed - 1].stamp;
        if (!latestEditStamp || compareDates(stamp, latestEditStamp) > 0)
          latestEditStamp = stamp;
      }
      lastGroupRevision = to;
      const firstStamp = facts[from - 1].stamp;
      let expectedEnd = started;
      // history.Advance clamps the next edit to the last edit of an open
      // group before deciding whether that edit seals the prior group.
      // A group sealed independently (or a one-shot operation) cannot
      // carry its clock forward into the next group.
      const previousEdit = previousGroup && revisions[previousGroup.to - 1];
      const backwardsFromRepeatableGroup =
        previousGroup &&
        previousGroup.to === from - 1 &&
        previousEdit &&
        previousEdit.inputKind === 'typing' &&
        previousEdit.changes.length === 1 &&
        Boolean(facts[previousGroup.to - 1].added) !==
          Boolean(facts[previousGroup.to - 1].deleted) &&
        compareDates(firstStamp, previousGroup.ended) < 0;
      const boundaryDuringEdit =
        backwardsFromRepeatableGroup &&
        ['client_switch', 'operation', 'selection'].includes(
          previousGroup?.endReason ?? '',
        );
      const ambiguousBoundary =
        backwardsFromRepeatableGroup &&
        ['idle', 'max_age'].includes(previousGroup?.endReason ?? '');
      requireValue(
        compareDates(
          started,
          boundaryDuringEdit && v2 && previousGroup
            ? previousGroup.ended
            : firstStamp,
        ) === 0 ||
          ((ambiguousBoundary || (!v2 && boundaryDuringEdit)) &&
            previousGroup &&
            compareDates(started, previousGroup.ended) === 0) ||
          // Legacy v1 may omit earlier groups, including the group whose
          // edit clock supplied the clamp. Bound that ambiguity by the
          // timestamps actually present in the preceding journal.
          (!v2 &&
            sparse &&
            latestEditStamp &&
            compareDates(started, firstStamp) >= 0 &&
            compareDates(started, latestEditStamp) <= 0),
        'History group start disagrees with its first edit',
      );
      let added = 0,
        deleted = 0;
      for (let r = from; r <= to; r++) {
        const fact = facts[r - 1];
        requireValue(
          revisions[r - 1].participantID === authorID && names.has(authorID),
          'History group author disagrees with journal',
        );
        if (v2) {
          const edit = revisions[r - 1];
          requireValue(
            groupType(edit.inputKind, fact.added, fact.deleted) === label,
            'History group type disagrees with its edits',
          );
        }
        if (compareDates(fact.stamp, expectedEnd) > 0) expectedEnd = fact.stamp;
        if (!latestEditStamp || compareDates(fact.stamp, latestEditStamp) > 0)
          latestEditStamp = fact.stamp;
        added += fact.added;
        deleted += fact.deleted;
      }
      requireValue(
        compareDates(ended, expectedEnd) === 0,
        'History group end disagrees with its last edit',
      );
      previousGroup = group;
      requireValue(
        added === group.added && deleted === group.deleted,
        'History group counters disagree with journal',
      );
      if (authorName !== undefined)
        requireValue(
          authorName === revisions[from - 1].point.author,
          'History group author name disagrees with journal',
        );
      const target = revisions[to - 1].point;
      items.push({
        ...target,
        atMs: Date.parse(started),
        author: authorName ?? revisions[from - 1].point.author,
        label,
        detail: from === to ? `r${to}` : `r${from}–${to}`,
      });
    }
    requireValue(
      !v2 || lastGroupRevision === revision,
      'History groups do not cover the snapshot revisions',
    );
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
  // Ordinary v1 exports omit an empty review projection entirely. The early
  // signed v1 prototype can include the later full note_versions extension.
  const review =
    archive.review === undefined && !v2 ? undefined : object(archive.review);
  const reviewSeq = review ? number(review.through_review_seq) : 0;
  if (review) {
    requireValue(
      number(review.through_event_seq) === maxSeq,
      'Review event cut disagrees with history',
    );
    if (v2)
      exactKeys(review, [
        'through_event_seq',
        'through_review_seq',
        'notes',
        'note_changes',
        'note_versions',
        'intervals',
      ]);
  }
  if (v2 || cut.through_review_seq !== undefined)
    requireValue(
      number(cut.through_review_seq) === reviewSeq,
      'Review sequence cut disagrees with history',
    );
  const parseNotes = (value: unknown) =>
    array(value).map((note) => parseNote(note, maxRevision, maxSeq, reviewSeq));
  const notes = review ? parseNotes(review.notes) : [];
  const changes = review ? parseNotes(review.note_changes) : [];
  const fullJournal = v2 || review?.note_versions !== undefined;
  const noteVersions = fullJournal
    ? parseNotes(review?.note_versions)
    : [
        ...new Map(
          [...notes, ...changes].map((note) => [
            `${note.id}:${note.version}`,
            note,
          ]),
        ).values(),
      ].sort((a, b) => a.review_seq - b.review_seq);
  const intervals = review
    ? array(review.intervals).map((value) =>
        parseInterval(value, reviewSeq, v2),
      )
    : [];
  validateNoteJournal(
    notes,
    changes,
    noteVersions,
    fullJournal,
    revisionBySeq,
    (r) => (r === 0 ? 1 : revisions[r - 1].point.event_seq),
  );
  requireValue(
    new Set(intervals.map((interval) => interval.id)).size === intervals.length,
    'Duplicate context interval',
  );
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
  const index = pointIndex(points);
  for (const interval of intervals) {
    const atMs = Date.parse(interval.started_at ?? interval.observed_at);
    const p = points[index.atTime(atMs)];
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
    // The exported event span deliberately saturates at zero if server clocks
    // regress. Interview bounds were checked separately above.
    event_span_ms: events.length
      ? Math.max(
          0,
          durationMs(
            date(object(events[0]).recorded_at),
            date(object(events[events.length - 1]).recorded_at),
          ),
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
    initialSize,
    maxSeq,
    room.started_at,
    runs,
    priorTime,
    exportedAt,
    closureStamp,
  );
  if (
    timeline.range_end_at === null &&
    (notes.length > 0 || intervals.length > 0)
  )
    timeline.range_end_at = new Date(priorTime).toISOString();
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
        (anchor ===
          (requested === 0 ? 0 : revisions[requested - 1].point.event_seq) ||
          revisionBySeq[anchor] === requested),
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
