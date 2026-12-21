<script lang="ts">
  import { onMount } from 'svelte';
  import { Compartment, EditorState } from '@codemirror/state';
  import { EditorView } from '@codemirror/view';
  import { basicSetup } from 'codemirror';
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
  }: { document: RoomDocument; preferences: LocalEditorSettings } = $props();
  let host: HTMLDivElement;
  let editor = $state.raw<EditorView>();
  const language = new Compartment();
  const display = new Compartment();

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
          EditorView.contentAttributes.of({
            'aria-label': 'Historical code',
            tabindex: '0',
          }),
        ],
      }),
    });
    editor = view;
    let mounted = true;
    void loadLanguage(document.language)
      .then((extension) => {
        if (mounted)
          view.dispatch({ effects: language.reconfigure(extension) });
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
      view.destroy();
    };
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
  style:--editor-font-size={`${preferences.fontSize}px`}
  style:--editor-font-family={`"${preferences.fontFamily}", var(--mono)`}
></div>
