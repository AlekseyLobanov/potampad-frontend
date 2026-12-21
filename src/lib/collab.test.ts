import { describe, expect, it } from 'vitest';
import { EditorState, ChangeSet } from '@codemirror/state';
import {
  collab,
  getSyncedVersion,
  sendableUpdates,
  receiveUpdates,
} from '@codemirror/collab';
import { python } from '@codemirror/lang-python';
import { EditorView } from '@codemirror/view';
import { basicSetup } from 'codemirror';

// A first client-side M0 check; not a Go compatibility or network test.
describe('CodeMirror collab primitives', () => {
  it('creates a collaborative Python editor with basic setup and line wrapping', () => {
    const state = EditorState.create({
      doc: 'x = 1\n',
      extensions: [
        basicSetup,
        python(),
        collab({ clientID: 'a' }),
        EditorView.lineWrapping,
      ],
    });
    const edited = state.update({
      changes: { from: 4, to: 5, insert: '2' },
    }).state;
    expect(
      sendableUpdates(edited).map(({ changes }) => changes.toJSON()),
    ).toEqual([[4, [1, '2'], 1]]);
  });

  it('confirms one canonical update on both clients', () => {
    let a = EditorState.create({
      doc: 'x = 1',
      extensions: [collab({ clientID: 'a' })],
    });
    let b = EditorState.create({
      doc: 'x = 1',
      extensions: [collab({ clientID: 'b' })],
    });
    a = a.update({ changes: { from: 4, to: 5, insert: '2' } }).state;
    const canonical = sendableUpdates(a).map(({ changes, clientID }) => ({
      changes: ChangeSet.fromJSON(changes.toJSON()),
      clientID,
    }));
    a = receiveUpdates(a, canonical).state;
    b = receiveUpdates(b, canonical).state;
    expect(a.doc.toString()).toBe('x = 2');
    expect(b.doc.toString()).toBe(a.doc.toString());
    expect(getSyncedVersion(a)).toBe(1);
    expect(getSyncedVersion(b)).toBe(1);
    expect(sendableUpdates(a)).toHaveLength(0);
  });
});
