/** Copy in secure contexts and in explicitly enabled HTTP deployments. */
export async function copyText(value: string): Promise<void> {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.value = value;
  field.readOnly = true;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  const container =
    focused?.closest('dialog[open]') ??
    Array.from(document.querySelectorAll('dialog:modal')).at(-1) ??
    document.body;
  container.append(field);
  try {
    field.focus({ preventScroll: true });
    if (document.activeElement !== field)
      throw new Error('Clipboard unavailable');
    field.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}
