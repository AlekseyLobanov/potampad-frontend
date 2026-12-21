import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { collab, rebaseUpdates, sendableUpdates } from '@codemirror/collab';
import { history, redo, undo } from '@codemirror/commands';
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  type ChangeSpec,
  type Transaction,
} from '@codemirror/state';

interface PortableChange {
  from: number;
  to: number;
  insert: string;
}

export interface Vector {
  name: string;
  before: string;
  changes: ReturnType<ChangeSet['toJSON']>;
  after: string;
  added: number;
  deleted: number;
  portable: PortableChange[];
  cmVersion: string;
}

const statePackage = resolve(
  createRequire(import.meta.url).resolve('@codemirror/state'),
  '../../package.json',
);
const cmVersion: string = JSON.parse(
  readFileSync(statePackage, 'utf8'),
).version;

function vector(name: string, start: EditorState, changes: ChangeSet): Vector {
  let added = 0;
  let deleted = 0;
  const portable: PortableChange[] = [];
  changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
    const insert = inserted.toString();
    portable.push({ from, to, insert });
    added += [...insert].length;
    deleted += [...start.sliceDoc(from, to)].length;
  });
  return {
    name,
    before: start.doc.toString(),
    changes: changes.toJSON(),
    after: changes.apply(start.doc).toString(),
    added,
    deleted,
    portable,
    cmVersion,
  };
}

function edit(name: string, doc: string, changes: ChangeSpec): Vector {
  const state = EditorState.create({ doc });
  return vector(name, state, state.update({ changes }).changes);
}

function historyVectors(): Vector[] {
  let state = EditorState.create({ doc: 'x = 1\n', extensions: history() });
  state = state.update({ changes: { from: 4, to: 5, insert: '2' } }).state;
  const vectors: Vector[] = [];
  for (const [name, command] of [
    ['undo', undo],
    ['redo', redo],
  ] as const) {
    const dispatch = (transaction: Transaction) => {
      vectors.push(vector(name, transaction.startState, transaction.changes));
      state = transaction.state;
    };
    if (!command({ state, dispatch }))
      throw new Error(`Missing ${name} transaction`);
  }
  return vectors;
}

function emptyRebase(): Vector {
  const doc = 'abc';
  const changes = { from: 2, to: 3 };
  const local = EditorState.create({
    doc,
    extensions: collab({ clientID: 'local' }),
  });
  const peer = EditorState.create({
    doc,
    extensions: collab({ clientID: 'peer' }),
  });
  const localEdit = local.update({ changes });
  const peerEdit = peer.update({ changes });
  const [rebased] = rebaseUpdates(
    sendableUpdates(localEdit.state),
    sendableUpdates(peerEdit.state),
  );
  return vector('empty-rebase', peerEdit.state, rebased.changes);
}

export function makeVectors(): Vector[] {
  const selected = EditorState.create({
    doc: 'ab\ncd\n',
    selection: EditorSelection.create([
      EditorSelection.range(0, 1),
      EditorSelection.range(3, 4),
    ]),
    extensions: EditorState.allowMultipleSelections.of(true),
  });
  return [
    edit('lf', 'x = 1\n', { from: 4, to: 5, insert: '2' }),
    edit('cyrillic', 'кот\n', { from: 1, to: 2, insert: 'и' }),
    edit('emoji', 'a😀b\n', { from: 1, to: 3, insert: '🌊' }),
    edit('combining-mark', 'e\u0301\n', { from: 1, to: 2 }),
    vector(
      'multi-selection',
      selected,
      selected.update(selected.replaceSelection('Z')).changes,
    ),
    edit('multiline-insert', 'first\n', { from: 6, insert: 'next\nlast\n' }),
    ...historyVectors(),
    emptyRebase(),
  ];
}
