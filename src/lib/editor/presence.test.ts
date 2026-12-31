import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Transaction,
} from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { classify } from './input';
import {
  PresenceRoster,
  project,
  presenceDecorations,
  presenceEffect,
  participantColor,
} from './presence';

const member = (
  clientID: string,
  revision: number,
  anchor: number,
  participant = 'one',
  seq = 1,
) => ({
  participant_id: participant,
  display_name: 'Alex',
  client: {
    client_id: clientID,
    revision,
    presence_seq: seq,
    selections: [{ anchor, head: anchor }],
    primary: 0,
  },
});

describe('presence projection', () => {
  it('expires decorations while keeping participants online, including across heartbeats and snapshots', () => {
    const roster = new PresenceRoster(1, 45_000, 4);
    const own = member('self', 1, 0, 'local');
    const peer = member('peer', 1, 0);
    roster.replace([own, peer], 0);
    const cursors = (now: number) =>
      roster.cursors(roster.visible([], now), 'self', now, 15_000);
    expect(cursors(14_999)).toEqual({ remote: [peer], delay: 1 });
    roster.replace([own, peer], 14_999);
    expect(cursors(15_000)).toEqual({ remote: [], delay: Infinity });
    expect(roster.online(15_000)).toBe(2);
    const heartbeat = {
      ...peer,
      client: { ...peer.client, presence_seq: 2, cursor_idle_ms: 17_000 },
    };
    roster.receive(heartbeat, 17_000);
    expect(cursors(17_000).remote).toEqual([]);
    const moved = member('peer', 1, 1, 'one', 3);
    roster.receive(moved, 18_000);
    roster.replace([own, heartbeat], 18_010);
    expect(cursors(18_010)).toEqual({ remote: [moved], delay: 14_990 });
  });

  it('reveals only the highlighted idle participant and chooses their most recently active remote tab', () => {
    const roster = new PresenceRoster(0, 1000, 4);
    const own = member('self', 0, 0, 'target');
    const first = member('first', 0, 2, 'target');
    const second = member('second', 0, 4, 'target');
    const other = member('other', 0, 5, 'other');
    roster.receive(first, 1);
    roster.receive(second, 2);
    roster.receive(other, 3);
    roster.receive(own, 4);
    roster.receive(
      {
        ...first,
        client: { ...first.client, presence_seq: 2, cursor_idle_ms: 99 },
      },
      100,
    );
    const mapped = roster.visible([], 200);
    expect(
      roster
        .cursors(mapped, 'self', 200, 15, 'target')
        .remote.map(({ client }) => client.client_id),
    ).toEqual(['first', 'second']);
    expect(roster.cursors(mapped, 'self', 200, 15).remote).toEqual([]);
    expect(roster.cursorPosition(mapped, 'target', 'self', 5)).toBe(4);
    expect(roster.cursorPosition(mapped, 'target', 'self', 3)).toBe(2);
    roster.remove('second');
    expect(
      roster.cursorPosition(roster.visible([], 201), 'target', 'self', 5),
    ).toBe(2);
    roster.remove('first');
    expect(
      roster.cursorPosition(roster.visible([], 202), 'target', 'self', 5),
    ).toBeUndefined();
  });

  it('projects a cursor in pending emoji input to the acknowledged UTF-16 document', () => {
    const changes = ChangeSet.of({ from: 1, insert: '😀' }, 3);
    expect(
      project(EditorSelection.single(3), [{ clientID: 'local', changes }]),
    ).toEqual({
      primary: 0,
      selections: [{ anchor: 1, head: 1 }],
    });
  });

  it('projects through accepted deletion and persistent pending, but waits for a future revision', () => {
    const roster = new PresenceRoster(4, 1000, 4);
    roster.receive(member('a', 4, 3), 0);
    roster.receive(member('b', 5, 1, 'two'), 0);
    expect(
      roster.visible([], 10).map(({ client }) => client.client_id),
    ).toEqual(['a']);
    roster.advance(5, ChangeSet.of({ from: 1, to: 4 }, 5));
    const pending = [
      {
        clientID: 'local',
        changes: ChangeSet.of({ from: 0, insert: '😀' }, 2),
      },
    ];
    expect(
      roster
        .visible(pending, 20)
        .map(({ client }) => client.selections[0].head),
    ).toEqual([3, 3]);
  });

  it('counts two tabs separately for cursors and once for participants, rejects stale sequence and expires', () => {
    const roster = new PresenceRoster(0, 100, 4);
    roster.receive(member('a', 0, 1, 'same', 2), 0);
    roster.receive(member('b', 0, 3, 'same'), 0);
    roster.receive(member('a', 0, 2, 'same', 1), 50);
    expect(
      roster.visible([], 99).map(({ client }) => client.selections[0].head),
    ).toEqual([1, 3]);
    expect(roster.online(99)).toBe(1);
    expect(roster.visible([], 100)).toEqual([]);
    expect(roster.online(100)).toBe(0);
  });

  it('uses the name and freshness of a live snapshot without a cursor change', () => {
    const roster = new PresenceRoster(0, 100, 4);
    const sam = { ...member('a', 0, 1, 'one'), display_name: 'Sam' };
    const alex = member('b', 0, 2, 'two');
    roster.replace([sam, alex], 0);
    roster.replace([{ ...sam, display_name: 'Taylor' }, alex], 90);
    expect(
      roster.visible([], 110).map(({ display_name }) => display_name),
    ).toEqual(['Taylor', 'Alex']);
    roster.replace([alex], 120);
    expect(
      roster.visible([], 120).map(({ display_name }) => display_name),
    ).toEqual(['Alex']);
    expect(roster.online(220)).toBe(0);
  });
});

describe('input boundaries', () => {
  const state = EditorState.create({ doc: 'ab' });
  it.each([
    ['input.type', 'typing'],
    ['input.type.compose', 'ime'],
    ['input.paste', 'paste'],
    ['input.drop', 'drop'],
    ['input.complete', 'completion'],
    ['undo', 'undo'],
    ['redo', 'redo'],
  ])('classifies %s as %s', (event, expected) => {
    const transaction = state.update({
      changes: { from: 2, insert: 'x' },
      annotations: Transaction.userEvent.of(event),
    });
    expect(classify(transaction)).toBe(expected);
  });
  it('distinguishes a cursor move, a backlog edit and a remote transaction', () => {
    expect(classify(state.update({ selection: { anchor: 1 } }))).toBe(
      'cursor_move',
    );
    expect(
      classify(state.update({ changes: { from: 2, insert: 'x' } }), true),
    ).toBe('backlog');
    expect(
      classify(
        state.update({
          changes: { from: 0, insert: 'x' },
          annotations: Transaction.remote.of(true),
        }),
      ),
    ).toBe('none');
  });
});

describe('presence names', () => {
  it('renames two tabs with the same participant ID and preserves cursor state and TTL', () => {
    const roster = new PresenceRoster(0, 100, 4);
    const tabs = [
      { ...member('a', 0, 1, 'target'), display_name: 'Sam' },
      { ...member('b', 0, 2, 'target'), display_name: 'Sam' },
      { ...member('c', 0, 3, 'namesake'), display_name: 'Sam' },
    ];
    tabs.forEach((tab) => roster.receive(tab, 0));
    roster.rename('target', 'Casey', 9, 80);
    roster.rename('target', 'Old', 8, 90);
    expect(roster.visible([], 99)).toEqual([
      { ...tabs[0], display_name: 'Casey', display_name_event_seq: 9 },
      { ...tabs[1], display_name: 'Casey', display_name_event_seq: 9 },
      tabs[2],
    ]);
    expect(roster.online(99)).toBe(2);
    expect(roster.visible([], 100)).toEqual([]);
  });

  it('keeps the name across a late snapshot, a heartbeat and tab removal', () => {
    const roster = new PresenceRoster(0, 100, 4);
    const a = {
      ...member('a', 0, 1),
      display_name: 'Sam',
      display_name_event_seq: 3,
    };
    const b = { ...a, client: { ...a.client, client_id: 'b' } };
    roster.replace([a, b], 0);
    roster.rename('one', 'Casey', 7, 10);
    roster.replace([a, b], 20);
    roster.remove('b');
    roster.receive({ ...a, client: { ...a.client, presence_seq: 2 } }, 30);
    expect(
      roster
        .visible([], 30)
        .map(({ client, display_name }) => [
          client.client_id,
          client.presence_seq,
          display_name,
        ]),
    ).toEqual([['a', 2, 'Casey']]);
    expect(roster.online(130)).toBe(0);
  });
});

it('keeps remote decorations mapped to the document and orders coincident peers consistently', () => {
  const first = member('a', 0, 2, 'one');
  const second = member('b', 0, 2, 'two');
  second.display_name = 'Sam';
  first.client.selections = [
    { anchor: 0, head: 2 },
    { anchor: 1, head: 1 },
  ];
  const state = EditorState.create({
    doc: 'abcd',
    extensions: [presenceDecorations],
  });
  const decorated = state.update({
    effects: presenceEffect(
      [second, first, member('invalid', 0, 99)],
      4,
      'one',
    ),
  }).state;
  const ranges = decorated.field(presenceDecorations).iter();
  expect(ranges.from).toBe(0);
  expect(ranges.value?.spec.class).toBe(
    'remote-selection remote-selection-highlighted',
  );
  ranges.next();
  expect(ranges.from).toBe(1);
  expect(ranges.value?.spec.widget.label).toBe('');
  ranges.next();
  expect(ranges.from).toBe(2);
  expect(ranges.value?.spec.widget.label).toBe('Alex');
  expect(ranges.value?.spec.widget.color).toBe(participantColor('one'));
  ranges.next();
  expect(ranges.from).toBe(2);
  expect(ranges.value?.spec.widget.label).toBe('Sam');
  ranges.next();
  expect(ranges.value).toBeNull();
  const moved = decorated.update({ changes: { from: 0, insert: 'x' } }).state;
  const movedRanges = moved.field(presenceDecorations).iter();
  expect(movedRanges.to).toBe(3);
  movedRanges.next();
  expect(movedRanges.from).toBe(2);
});
