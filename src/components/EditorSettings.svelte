<script lang="ts">
  import { untrack } from 'svelte';
  import Dialog from './Dialog.svelte';
  import {
    editorFonts,
    saveEditorSettings,
    type LocalEditorSettings,
  } from '../lib/editor/live';

  let {
    preferences,
    onSave,
    onClose,
  }: {
    preferences: LocalEditorSettings;
    onSave: (preferences: LocalEditorSettings) => void;
    onClose: () => void;
  } = $props();
  const id = $props.id();
  let draftPreferences = $state(untrack(() => ({ ...preferences })));

  function save(event: SubmitEvent) {
    event.preventDefault();
    const saved = { ...draftPreferences };
    saveEditorSettings(saved);
    onSave(saved);
    onClose();
  }
</script>

<Dialog title="Editor settings" {onClose}>
  <form class="editor-settings" onsubmit={save}>
    <label for={`${id}-font-family`}>Font</label>
    <select
      id={`${id}-font-family`}
      class="field"
      bind:value={draftPreferences.fontFamily}
    >
      {#each editorFonts as font (font)}
        <option value={font}>{font}</option>
      {/each}
    </select>
    <code
      class="font-preview"
      style:font-family={`"${draftPreferences.fontFamily}", var(--mono)`}
      style:font-size={`${draftPreferences.fontSize}px`}
      >// Aa Яя 0O 1l =&gt;</code
    >
    <label for={`${id}-font-size`}>Font size</label>
    <select
      id={`${id}-font-size`}
      class="field"
      bind:value={draftPreferences.fontSize}
    >
      {#each [12, 14, 16, 18, 20] as size (size)}<option value={size}
          >{size} px</option
        >{/each}
    </select>
    <label for={`${id}-tab-size`}>Tab size</label>
    <select
      id={`${id}-tab-size`}
      class="field"
      bind:value={draftPreferences.tabSize}
      aria-describedby={`${id}-tab-hint`}
    >
      {#each [2, 4, 8] as size (size)}<option value={size}>{size} spaces</option
        >{/each}
    </select>
    <p id={`${id}-tab-hint`} class="tab-hint">
      Press Esc, then Tab to move focus out of the editor.
    </p>
    <label class="wrap-option"
      ><input type="checkbox" bind:checked={draftPreferences.wrap} /> Word wrap</label
    >
    <div class="dialog-actions">
      <button type="button" onclick={onClose}>Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>
</Dialog>

<style>
  .editor-settings label {
    display: block;
    margin: 12px 0 7px;
    font-size: 12px;
    font-weight: 650;
  }
  .font-preview {
    display: block;
    margin-top: 6px;
    padding: 8px 11px;
    border-radius: var(--radius);
    background: var(--panel);
  }
  .tab-hint {
    margin: 6px 0 0;
    color: var(--muted);
    font-size: 12px;
  }
  .editor-settings .wrap-option {
    display: flex;
    align-items: center;
    gap: 7px;
  }
</style>
