<script lang="ts">
  import { healthReason, type InstanceHealth } from '../lib/health';

  let { diagnosis, stale }: { diagnosis: InstanceHealth; stale: boolean } =
    $props();
  let wrapper = $state<HTMLDivElement>();
  let trigger = $state<HTMLButtonElement>();
  let open = $state(false);
  const detailsID = $props.id();

  function outside(event: MouseEvent) {
    if (
      open &&
      event.target instanceof Node &&
      !wrapper?.contains(event.target)
    )
      open = false;
  }

  function dismiss(event: KeyboardEvent) {
    if (open && event.key === 'Escape') {
      if (wrapper?.contains(document.activeElement)) trigger?.focus();
      open = false;
    }
  }
</script>

<svelte:window onclick={outside} onkeydown={dismiss} />

<div
  class="health-status"
  role="group"
  aria-label="Health status"
  bind:this={wrapper}
  onpointerleave={(event) => {
    if (
      event.pointerType === 'mouse' &&
      !wrapper?.contains(document.activeElement)
    )
      open = false;
  }}
  onfocusout={(event) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !wrapper?.contains(event.relatedTarget)
    )
      open = false;
  }}
>
  <span
    class="health-pill"
    class:good={diagnosis.status === 'ok' && !stale}
    class:bad={diagnosis.status !== 'ok' || stale}
  >
    <span class="dot" aria-hidden="true"></span>
    <span aria-live="polite"
      >{stale ? 'Health data stale' : diagnosis.status}</span
    >
    <button
      bind:this={trigger}
      class="health-info"
      type="button"
      aria-label="Instance health details"
      aria-expanded={open}
      aria-controls={open ? detailsID : undefined}
      onpointerenter={(event) => {
        if (event.pointerType === 'mouse') open = true;
      }}
      onfocus={() => {
        if (trigger?.matches(':focus-visible')) open = true;
      }}
      onclick={() => (open = true)}
    >
      <svg
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M10 9v5" stroke-linecap="round" />
        <circle cx="10" cy="6" r=".8" fill="currentColor" stroke="none" />
      </svg>
    </button>
  </span>
  {#if open}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard scrolling of the diagnostic report.) -->
    <section
      id={detailsID}
      aria-label="Instance health"
      class="health-details"
      tabindex="0"
    >
      <strong
        >Live: {diagnosis.live ? 'yes' : 'no'} · Ready: {diagnosis.ready
          ? 'yes'
          : 'no'}</strong
      >
      <p class="checked">
        Checked {new Date(diagnosis.checked_at).toLocaleString()}{stale
          ? ' · stale'
          : ''}
      </p>
      <ul class="health-checks">
        {#each Object.entries(diagnosis.checks) as [name, check] (name)}
          <li>
            <div class="check-line">
              <strong>{name.replace(/_/g, ' ')}</strong>
              <span
                class="check-status"
                class:passed={check.status === 'ok'}
                class:failed={check.status === 'failed' ||
                  check.status === 'degraded'}>{check.status}</span
              >
            </div>
            {#if check.reason}<small>{healthReason(check.reason)}</small>{/if}
            {#if check.last_success_at}<small
                >Last success {new Date(
                  check.last_success_at,
                ).toLocaleString()}</small
              >{/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<style>
  .health-status {
    position: relative;
    display: inline-flex;
  }
  .health-pill {
    display: inline-flex;
    gap: 7px;
    align-items: center;
    padding: 3px 6px 3px 9px;
    border-radius: 6px;
    background: var(--soft);
    font-weight: 650;
    color: var(--muted);
  }
  .health-pill.good {
    color: var(--live);
  }
  .health-pill.bad {
    color: var(--danger);
    background: var(--danger-bg);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
    flex-shrink: 0;
  }
  .health-info {
    min-height: 27px;
    width: 27px;
    padding: 4px;
    border: 0;
    border-radius: 5px;
    color: inherit;
    background: transparent;
  }
  .health-info:hover,
  .health-info[aria-expanded='true'] {
    background: var(--surface);
  }
  .health-info svg {
    width: 17px;
    height: 17px;
  }
  .health-details {
    position: absolute;
    z-index: 20;
    inset-block-start: 100%;
    inset-inline-end: 0;
    width: min(390px, calc(100vw - 32px));
    max-height: min(65vh, 500px);
    overflow: auto;
    overscroll-behavior: contain;
    padding: 12px 14px;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 10px 38px #0002;
    overflow-wrap: anywhere;
  }
  .checked {
    margin: 4px 0 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .health-checks {
    padding: 0;
    margin: 0;
    list-style: none;
  }
  .health-checks li {
    padding: 6px 0;
    border-top: 1px solid var(--border);
  }
  .check-line {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .check-status {
    color: var(--muted);
    font-size: 12px;
    text-align: end;
    flex-shrink: 0;
  }
  .check-status.passed {
    color: var(--live);
  }
  .check-status.failed {
    color: var(--danger);
  }
  .health-checks small {
    display: block;
    margin-top: 2px;
    color: var(--muted);
    font-size: 11px;
  }
  @media (max-width: 760px) {
    .health-status {
      width: 100%;
    }
    .health-details {
      inset-inline-start: 0;
      inset-inline-end: auto;
      width: min(390px, 100%);
    }
  }
</style>
