<script lang="ts">
  import { reviewDeadline } from '../lib/group-review-format';
  let { value, deadline }: { value: string; deadline: string } = $props();
  const exact = $derived(reviewDeadline(deadline));
</script>

<details class="deadline">
  <summary
    title={exact}
    aria-label={`${value} remaining. Exact deadline: ${exact}`}
  >
    {value}
  </summary>
  <time datetime={deadline}>{exact}</time>
</details>

<style>
  .deadline {
    position: relative;
    display: inline-block;
  }
  summary {
    cursor: pointer;
    list-style: none;
    text-decoration: underline dotted;
    text-underline-offset: 2px;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  time {
    display: block;
    white-space: normal;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 5px 8px;
    position: absolute;
    right: 0;
    z-index: 4;
    width: max-content;
    max-width: 210px;
    font-size: 12px;
    font-weight: 400;
  }
  @media (max-width: 680px) {
    time {
      position: static;
      width: auto;
    }
  }
</style>
