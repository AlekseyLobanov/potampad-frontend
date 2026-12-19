import { describe, expect, it } from 'vitest';
import { EditorState, ChangeSet } from '@codemirror/state';
import { collab, getSyncedVersion, sendableUpdates, receiveUpdates } from '@codemirror/collab';

// A first client-side M0 check; not a Go compatibility or network test.
describe('CodeMirror collab primitives', () => {
  it('confirms one canonical update on both clients', () => {
    let a = EditorState.create({doc: 'x = 1', extensions: [collab({clientID: 'a'})]});
    let b = EditorState.create({doc: 'x = 1', extensions: [collab({clientID: 'b'})]});
    a = a.update({changes: {from: 4, to: 5, insert: '2'}}).state;
    const canonical = sendableUpdates(a).map(({changes, clientID}) => ({changes: ChangeSet.fromJSON(changes.toJSON()), clientID}));
    a = receiveUpdates(a, canonical).state;
    b = receiveUpdates(b, canonical).state;
    expect(a.doc.toString()).toBe('x = 2');
    expect(b.doc.toString()).toBe(a.doc.toString());
    expect(getSyncedVersion(a)).toBe(1);
    expect(getSyncedVersion(b)).toBe(1);
    expect(sendableUpdates(a)).toHaveLength(0);
  });
});
