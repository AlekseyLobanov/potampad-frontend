<script lang="ts">
  import { onMount } from 'svelte';
  import { EditorState } from '@codemirror/state';
  import { EditorView } from '@codemirror/view';
  import type { Bootstrap } from '../lib/contracts';
  import { loadLanguage } from '../lib/editor/languages';
  import {
    createLive,
    editorSummary,
    languageSelector,
    loadEditorSettings,
  } from '../lib/editor/live';

  let {
    snapshot,
    language,
    onSummary,
  }: {
    snapshot: Bootstrap;
    language: string;
    onSummary: (summary: ReturnType<typeof editorSummary>) => void;
  } = $props();
  let host: HTMLDivElement;
  let view = $state.raw<EditorView>();
  const preferences = loadEditorSettings();
  const selector = languageSelector(
    (effect) => view?.dispatch({ effects: effect }),
    loadLanguage,
  );

  onMount(() => {
    const editor = new EditorView({
      parent: host,
      state: createLive(snapshot, preferences, [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet)
            onSummary(editorSummary(update.state));
        }),
      ]),
    });
    view = editor;
    onSummary(editorSummary(editor.state));
    return () => {
      selector.dispose();
      editor.destroy();
    };
  });

  $effect(() => {
    const id = language;
    if (view) void selector.select(id).catch(() => undefined);
  });
</script>

<div class="editor-host" bind:this={host}></div>
