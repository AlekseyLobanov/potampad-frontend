import { getSyncedVersion, sendableUpdates } from '@codemirror/collab';
import { EditorState, Facet, type Extension } from '@codemirror/state';
import { undo } from '@codemirror/commands';
import { describe, expect, it } from 'vitest';
import { languageIDs, loadLanguage } from './languages';
import {
  createLive,
  editorSummary,
  languageSelector,
  preferencesEffect,
} from './live';

const live = {
  client_id: 'client',
  initial_revision: 4,
  document: { text: 'a😀\n', language: 'python' },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('live editor state', () => {
  it.each(languageIDs)(
    'loads the %s parser compatibly with the collaborative editor',
    async (id) => {
      const state = createLive(live, undefined, await loadLanguage(id));
      expect(state.doc.toString()).toBe(live.document.text);
      expect(getSyncedVersion(state)).toBe(live.initial_revision);
    },
  );
  it('uses LF, stable revision, UTF-16 offsets and Unicode code-point statistics', () => {
    const state = createLive(live, { tabSize: 2, wrap: false });
    const transaction = state.update({
      changes: { from: 3, insert: 'я\r\nB' },
      selection: { anchor: 4 },
    });
    expect(state.tabSize).toBe(2);
    expect(getSyncedVersion(transaction.state)).toBe(4);
    expect(transaction.state.doc.toString()).toBe('a😀я\nB\n');
    expect(editorSummary(transaction.state)).toEqual({
      lines: 3,
      line: 1,
      column: 4,
      chars: 6,
    });
    expect(sendableUpdates(transaction.state)).toHaveLength(1);
  });

  it('reconfigures tab size and wrapping without losing local edits or undo', () => {
    let state = createLive(live, { tabSize: 2, wrap: false });
    state = state.update({
      changes: { from: 0, insert: 'x' },
      selection: { anchor: 1 },
    }).state;
    state = state.update({
      effects: preferencesEffect({ tabSize: 8, wrap: true }),
    }).state;
    expect(state.facet(EditorState.tabSize)).toBe(8);
    expect(state.selection.main.anchor).toBe(1);
    expect(
      undo({
        state,
        dispatch: (transaction) => {
          state = transaction.state;
        },
      }),
    ).toBe(true);
    expect(state.doc.toString()).toBe(live.document.text);
    expect(sendableUpdates(state)).toHaveLength(2);
  });

  it('keeps edits and selection made while a language was loading and ignores a late import', async () => {
    let state = createLive(live);
    const color = Facet.define<string>();
    const slow = deferred<Extension>();
    const fast = deferred<Extension>();
    const language = languageSelector(
      (effect) => {
        state = state.update({ effects: effect }).state;
      },
      (id) => (id === 'slow' ? slow.promise : fast.promise),
    );
    const first = language.select('slow');
    state = state.update({
      changes: { from: 3, insert: 'я' },
      selection: { anchor: 4 },
    }).state;
    const second = language.select('fast');
    fast.resolve(color.of('fast'));
    await second;
    slow.resolve(color.of('slow'));
    await first;
    expect(state.facet(color)).toEqual(['fast']);
    expect(state.doc.toString()).toBe('a😀я\n');
    expect(state.selection.main.anchor).toBe(4);
    expect(sendableUpdates(state)).toHaveLength(1);
  });
});
