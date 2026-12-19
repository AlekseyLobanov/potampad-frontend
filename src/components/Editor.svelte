<script lang="ts">
  import { onMount } from 'svelte';
  import { basicSetup } from 'codemirror';
  import { EditorView } from '@codemirror/view';
  import { EditorState } from '@codemirror/state';
  import { python } from '@codemirror/lang-python';
  let {
    text,
    language,
    onChange,
  }: {
    text: string;
    language: string;
    onChange: (text: string, lines: number) => void;
  } = $props();
  let host: HTMLDivElement;
  onMount(() => {
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: text,
        extensions: [
          basicSetup,
          language === 'python' ? python() : [],
          EditorView.lineWrapping,
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({ 'aria-label': 'Code editor' }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged)
              onChange(u.state.doc.toString(), u.state.doc.lines);
          }),
        ],
      }),
    });
    onChange(view.state.doc.toString(), view.state.doc.lines);
    return () => view.destroy();
  });
</script>

<div class="editor-host" bind:this={host}></div>
