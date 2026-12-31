<script lang="ts">
  import { onMount } from 'svelte';
  import { Compartment, EditorState, Transaction } from '@codemirror/state';
  import { EditorView } from '@codemirror/view';
  import { basicSetup } from 'codemirror';
  import { historicalChange } from '../lib/history/playback';
  import type { RoomDocument } from '../lib/contracts';
  import { loadLanguage, riverHighlighting } from '../lib/editor/languages';
  import {
    documentSelection,
    editorDisplay,
    type LocalEditorSettings,
  } from '../lib/editor/live';

  let {
    document,
    preferences,
    busy,
    syntaxLoader = loadLanguage,
  }: {
    document: RoomDocument;
    preferences: LocalEditorSettings;
    busy: boolean;
    syntaxLoader?: typeof loadLanguage;
  } = $props();
  let host: HTMLDivElement;
  let editor = $state.raw<EditorView>();
  const language = new Compartment();
  const display = new Compartment();
  const syntax = $derived(document.language);
  const text = $derived(document.text.replace(/\r\n?/g, '\n'));

  onMount(() => {
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: document.text,
        extensions: [
          basicSetup,
          documentSelection,
          riverHighlighting,
          language.of([]),
          display.of([]),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.theme({ '.cm-cursor': { display: 'block' } }),
          EditorView.contentAttributes.of({
            'aria-label': 'Historical code',
            tabindex: '0',
          }),
        ],
      }),
    });
    editor = view;
    return () => view.destroy();
  });

  $effect(() => {
    const view = editor;
    if (!view) return;
    const id = syntax;
    let current = true;
    void syntaxLoader(id)
      .then((extension) => {
        if (current)
          view.dispatch({ effects: language.reconfigure(extension) });
      })
      .catch(() => {
        if (current) view.dispatch({ effects: language.reconfigure([]) });
      });
    return () => {
      current = false;
    };
  });

  $effect(() => {
    const view = editor;
    if (!view) return;
    const change = historicalChange(view.state.doc.toString(), text);
    if (!change) return;
    const head = change.from + change.insert.length;
    view.dispatch({
      changes: change,
      selection: { anchor: head },
      effects: EditorView.scrollIntoView(head, { y: 'nearest', x: 'nearest' }),
      annotations: Transaction.addToHistory.of(false),
    });
  });

  $effect(() => {
    editor?.dispatch({
      effects: display.reconfigure(editorDisplay(preferences)),
    });
  });
</script>

<div
  class="editor-host"
  bind:this={host}
  aria-busy={busy}
  style:--editor-font-size={`${preferences.fontSize}px`}
  style:--editor-font-family={`"${preferences.fontFamily}", var(--mono)`}
></div>
