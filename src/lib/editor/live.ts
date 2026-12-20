import { collab } from '@codemirror/collab';
import {
  Compartment,
  EditorState,
  StateField,
  type Extension,
  type StateEffect,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { riverHighlighting } from './languages';

interface LiveBootstrap {
  client_id: string;
  initial_revision: number;
  document: { text: string; language: string };
}

export interface EditorPreferences {
  tabSize: number;
  wrap: boolean;
}

const language = new Compartment();
const preferences = new Compartment();

function pointCount(value: string) {
  let count = 0;
  for (const _point of value) count++;
  return count;
}

const characterCount = StateField.define<number>({
  create: (state) => pointCount(state.doc.toString()),
  update: (count, transaction) => {
    if (!transaction.docChanged) return count;
    transaction.changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
      count +=
        pointCount(insert.toString()) -
        pointCount(transaction.startState.sliceDoc(from, to));
    });
    return count;
  },
});

function editorPreferences({ tabSize, wrap }: EditorPreferences): Extension {
  return [EditorState.tabSize.of(tabSize), wrap ? EditorView.lineWrapping : []];
}

export function preferencesEffect(next: EditorPreferences) {
  return preferences.reconfigure(editorPreferences(next));
}

export function createLive(
  bootstrap: LiveBootstrap,
  options: EditorPreferences = { tabSize: 4, wrap: true },
  extensions: Extension = [],
): EditorState {
  return EditorState.create({
    doc: bootstrap.document.text,
    extensions: [
      basicSetup,
      riverHighlighting,
      collab({
        clientID: bootstrap.client_id,
        startVersion: bootstrap.initial_revision,
      }),
      characterCount,
      EditorView.contentAttributes.of({
        'aria-label': 'Code editor',
        spellcheck: 'false',
        autocapitalize: 'off',
      }),
      language.of([]),
      preferences.of(editorPreferences(options)),
      extensions,
    ],
  });
}

export function editorSummary(state: EditorState) {
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  return {
    lines: state.doc.lines,
    line: line.number,
    column: pointCount(state.sliceDoc(line.from, head)) + 1,
    chars: state.field(characterCount),
  };
}

export function languageSelector(
  dispatch: (effect: StateEffect<unknown>) => void,
  load: (id: string) => Promise<Extension>,
) {
  let generation = 0;
  let disposed = false;
  return {
    async select(id: string) {
      if (disposed) return;
      const current = ++generation;
      try {
        const extension = await load(id);
        if (generation === current) dispatch(language.reconfigure(extension));
      } catch (error) {
        if (generation === current) throw error;
      }
    },
    dispose() {
      disposed = true;
      generation++;
    },
  };
}

const localEditorKey = 'potampad-editor';
const displayDefaults: LocalEditorSettings = {
  tabSize: 4,
  wrap: true,
  fontSize: 14,
};

export interface LocalEditorSettings extends EditorPreferences {
  fontSize: number;
}

export function loadEditorSettings(): LocalEditorSettings {
  try {
    const value = JSON.parse(localStorage.getItem(localEditorKey) ?? '{}');
    const { tabSize, wrap, fontSize } = value;
    return {
      tabSize: [2, 4, 8].includes(tabSize) ? tabSize : displayDefaults.tabSize,
      wrap: typeof wrap === 'boolean' ? wrap : displayDefaults.wrap,
      fontSize: [12, 14, 16, 18, 20].includes(fontSize)
        ? fontSize
        : displayDefaults.fontSize,
    };
  } catch {
    return { ...displayDefaults };
  }
}

export function saveEditorSettings(settings: LocalEditorSettings): void {
  try {
    localStorage.setItem(localEditorKey, JSON.stringify(settings));
  } catch {
    /* Settings still apply for the current page. */
  }
}
