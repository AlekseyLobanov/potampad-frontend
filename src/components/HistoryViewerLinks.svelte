<script lang="ts">
  import { copyText } from '../lib/clipboard';

  let feedback = $state('');
  async function copyViewerLink() {
    try {
      await copyText(new URL('/history', location.origin).href);
      feedback = 'Viewer link copied.';
    } catch {
      feedback = 'Could not copy viewer link.';
    }
  }
</script>

<a href="/history" target="_blank" rel="noopener noreferrer">Open viewer</a>
<button type="button" onclick={() => void copyViewerLink()}
  >Copy viewer link</button
>
{#if feedback}<span role="status">{feedback}</span>{/if}

<style>
  a {
    align-self: center;
    color: var(--accent);
    font-size: 12px;
    padding: 5px;
  }
  button,
  span {
    font-size: 12px;
  }
  span {
    color: var(--muted);
  }
</style>
