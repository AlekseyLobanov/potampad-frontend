export type Dataset = { name: string; bytes: ArrayBuffer; sha256: string };
export type RoomFileInfo = {
  name: string;
  size_bytes: number;
  sha256: string;
  version: string;
};
export type DatasetSource = {
  files(signal: AbortSignal): Promise<{ items: RoomFileInfo[] }>;
  file(name: string, signal: AbortSignal): Promise<Response>;
};
export const datasetName = (name: unknown): name is string =>
  typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name);
export async function sha256(bytes: ArrayBuffer) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
}
const invalid = () => new Error('Dataset preparation is unavailable.');
// Owned by one admitted execution controller. Never persisted or shared with public caches.
export class DatasetCache {
  private epoch = 0;
  private originals = new Map<
    string,
    { info: RoomFileInfo; bytes: ArrayBuffer }
  >();
  constructor(private readonly source: DatasetSource) {}
  clear() {
    this.epoch++;
    this.originals.clear();
  }
  async load(signal: AbortSignal): Promise<Dataset[]> {
    const epoch = this.epoch;
    const check = () => {
      signal.throwIfAborted();
      if (epoch !== this.epoch)
        throw new DOMException('Context changed', 'AbortError');
    };
    try {
      check();
      const { items } = await this.source.files(signal);
      check();
      if (!Array.isArray(items) || items.length > 32) throw invalid();
      const names = new Set<string>();
      let total = 0;
      for (const info of items) {
        if (
          !info ||
          !datasetName(info.name) ||
          names.has(info.name.toLowerCase()) ||
          !Number.isSafeInteger(info.size_bytes) ||
          info.size_bytes < 0 ||
          info.size_bytes > 50 * 1024 * 1024 ||
          !/^[a-f0-9]{64}$/.test(info.sha256) ||
          typeof info.version !== 'string' ||
          !info.version
        )
          throw invalid();
        names.add(info.name.toLowerCase());
        total += info.size_bytes;
      }
      if (total > 100 * 1024 * 1024) throw invalid();
      const next = new Map<
        string,
        { info: RoomFileInfo; bytes: ArrayBuffer }
      >();
      for (const info of items) {
        check();
        const cached = this.originals.get(info.name);
        let bytes =
          cached &&
          cached.info.version === info.version &&
          cached.info.sha256 === info.sha256 &&
          cached.info.size_bytes === info.size_bytes
            ? cached.bytes
            : undefined;
        if (!bytes) {
          const response = await this.source.file(info.name, signal);
          check();
          if (!response.ok) throw invalid();
          const reader = response.body?.getReader();
          if (!reader) throw invalid();
          const chunks: Uint8Array[] = [];
          let size = 0;
          try {
            for (;;) {
              const { value, done } = await reader.read();
              check();
              if (done) break;
              size += value.byteLength;
              if (size > info.size_bytes) throw invalid();
              chunks.push(value);
            }
          } catch (error) {
            await reader.cancel().catch(() => undefined);
            throw error;
          } finally {
            reader.releaseLock();
          }
          if (size !== info.size_bytes) throw invalid();
          const buffer = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            buffer.set(chunk, offset);
            offset += chunk.byteLength;
          }
          bytes = buffer.buffer;
          if ((await sha256(bytes)) !== info.sha256) throw invalid();
          check();
        }
        next.set(info.name, { info: { ...info }, bytes });
      }
      check();
      this.originals = next;
      return [...next].map(([name, value]) => ({
        name,
        bytes: value.bytes.slice(0),
        sha256: value.info.sha256,
      }));
    } catch (error) {
      if (epoch === this.epoch) this.clear();
      throw error;
    }
  }
}
