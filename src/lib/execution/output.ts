export type OutputStream = 'stdout' | 'stderr';

// Writes consume a shared UTF-8 budget in arrival order. Return false at the
// first incomplete write, after keeping the longest complete prefix.
export function captureOutput(limit: number) {
  const text = { stdout: '', stderr: '' };
  const encoder = new TextEncoder();
  let remaining = limit;
  return {
    text,
    write(stream: OutputStream, value: string) {
      const bytes = encoder.encode(value);
      if (bytes.length <= remaining) {
        text[stream] += value;
        remaining -= bytes.length;
        return true;
      }
      const prefix = new Uint8Array(remaining);
      const { read, written } = encoder.encodeInto(value, prefix);
      text[stream] += value.slice(0, read);
      remaining -= written;
      return false;
    },
  };
}
