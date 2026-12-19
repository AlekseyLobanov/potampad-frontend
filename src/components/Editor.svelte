<script lang="ts">
  import { onMount } from 'svelte';
  import { basicSetup } from 'codemirror';
  import { EditorView } from '@codemirror/view';
  import { EditorState } from '@codemirror/state';
  import { python } from '@codemirror/lang-python';
  let { onChange }: { onChange: (text: string, lines: number) => void } = $props();
  let host: HTMLDivElement;
  onMount(() => {
    const view = new EditorView({ parent: host, state: EditorState.create({
      doc: '# Local preview only — no collaboration or persistence yet.\n\ndef solve():\n    pass\n',
      extensions: [basicSetup, python(), EditorView.lineWrapping, EditorView.updateListener.of((u) => {
        if (u.docChanged) onChange(u.state.doc.toString(), u.state.doc.lines);
      })],
    }) });
    onChange(view.state.doc.toString(), view.state.doc.lines);
    return () => view.destroy();
  });
</script>

<div class="editor-host" bind:this={host}></div>
