<script lang="ts">
  import type { WindowBoundaryMode } from '../lib/groups';
  let {
    label,
    mode = $bindable(),
    value = $bindable(),
  }: {
    label: string;
    mode: WindowBoundaryMode;
    value: string;
  } = $props();
</script>

<div class="boundary">
  <label
    >{label}<select aria-label={label + ' action'} bind:value={mode}>
      <option value="keep">Keep current</option>
      <option value="set">Set date and time</option>
      <option value="clear">Clear boundary</option>
    </select></label
  >
  {#if mode === 'set'}
    <input
      aria-label={label}
      type="datetime-local"
      step="1"
      required
      bind:value
    />
  {/if}
</div>

<style>
  .boundary {
    display: grid;
    gap: 6px;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    align-items: end;
  }
  label {
    display: grid;
    gap: 5px;
  }
  select,
  input {
    width: 100%;
    min-width: 0;
  }
  @media (max-width: 480px) {
    .boundary {
      grid-template-columns: 1fr;
    }
  }
</style>
