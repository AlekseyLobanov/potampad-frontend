import { frameSource } from './bridge';
import { assets } from './assets';
import type { ProgressSink, RuntimeKey } from './model';
import { captureOutput, type OutputStream } from './output';
import { startTimer } from './timer';
import { datasetName, type Dataset } from './datasets';
import { sha256 } from './hash';
import { randomBrowserUUID } from '../browser-profile';

export type ExecutionLanguage = 'go' | 'python';
export type RunResult = {
  status: 'completed' | 'error' | 'timed_out' | 'output_limit' | 'interrupted';
  stdout: string;
  stderr: string;
  durationMs: number;
};
export type Limits = {
  executionTimeoutMs: number;
  maxOutputBytes: number;
};
export type PythonBlocks = {
  prelude: string;
  source: string;
  postlude: string;
};
export type PreparedRun = {
  readonly supportsPythonBlocks?: boolean;
  mount(files: ReadonlyArray<Dataset>, signal: AbortSignal): Promise<void>;
  execute(source: string | PythonBlocks, limits: Limits): Promise<RunResult>;
  dispose(): void;
};

let readyGeneration = 0;
export async function prepare(
  key: RuntimeKey | ExecutionLanguage,
  signal: AbortSignal,
  onProgress: ProgressSink = () => undefined,
): Promise<PreparedRun> {
  const runtimeKey =
    typeof key === 'string'
      ? { language: key, digest: '', generation: 0 }
      : key;
  const { language } = runtimeKey;
  const buffers = await assets(runtimeKey, signal, onProgress);
  const [program, ...files] = buffers;
  const packages = buffers.packages ?? [];
  signal.throwIfAborted();
  onProgress({ phase: 'initializing', received: 0, expected: null });
  const channel = new MessageChannel();
  const id = randomBrowserUUID();
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.hidden = true;
  frame.srcdoc = frameSource(location.origin, randomBrowserUUID());
  const { port1 } = channel;
  let phase:
    | 'connecting'
    | 'preparing'
    | 'ready'
    | 'mounting'
    | 'running'
    | 'done' = 'connecting';
  let finish:
    | ((status: RunResult['status'], durationMs?: number) => void)
    | undefined;
  let rejectPreparation: ((reason: unknown) => void) | undefined;

  let protocol: number | undefined;
  let mounted = false;
  let pythonBlocks = false;
  let mountDone: (() => void) | undefined;
  let mountFailed: ((error: unknown) => void) | undefined;
  function tearDown() {
    mountFailed?.(new Error('Runtime preparation is unavailable.'));
    mountFailed = undefined;
    phase = 'done';
    port1.close();
    frame.remove();
    signal.removeEventListener('abort', abort);
  }

  function abort() {
    if (finish) finish('interrupted');
    else {
      rejectPreparation?.(signal.reason);
      tearDown();
    }
  }

  let consume: ((stream: OutputStream, text: string) => void) | undefined;
  const prepared = new Promise<void>((resolve, reject) => {
    rejectPreparation = reject;
    signal.addEventListener('abort', abort, { once: true });
    frame.addEventListener(
      'load',
      () => {
        if (phase !== 'connecting') return;
        frame.contentWindow?.postMessage({ type: 'connect', id }, '*', [
          channel.port2,
        ]);
      },
      { once: true },
    );
    function fail() {
      if (phase === 'running') finish?.('error');
      else {
        tearDown();
        reject(new Error('Runtime could not start in the sandbox'));
      }
    }
    port1.onmessageerror = fail;
    port1.onmessage = ({ data }) => {
      if (!data || data.id !== id) return fail();
      if (phase === 'connecting' && data.type === 'connected') {
        phase = 'preparing';
        port1.postMessage(
          {
            type: 'prepare',
            id,
            language,
            program,
            files,
            packages,
            protocol: 2,
          },
          [program, ...files],
        );
      } else if (phase === 'preparing' && data.type === 'ready') {
        protocol = data.protocol;
        pythonBlocks = data.pythonBlocks === true;
        if (packages.length && protocol !== 2) return fail();
        phase = 'ready';
        rejectPreparation = undefined;
        signal.removeEventListener('abort', abort);
        const mark = 'potampad.runtime-ready.' + language;
        performance.clearMarks(mark);
        performance.mark(mark, { detail: ++readyGeneration });
        onProgress({ phase: 'ready', received: 0, expected: null });
        resolve();
      } else if (
        phase === 'mounting' &&
        data.type === 'mounted' &&
        data.protocol === 2
      ) {
        phase = 'ready';
        mounted = true;
        mountDone?.();
      } else if (phase === 'running' && data.type === 'output') {
        if (
          (data.stream !== 'stdout' && data.stream !== 'stderr') ||
          typeof data.text !== 'string' ||
          data.text.length > 8192
        )
          return fail();
        consume?.(data.stream, data.text);
      } else if (
        phase === 'running' &&
        data.type === 'result' &&
        (data.status === 'completed' || data.status === 'error')
      ) {
        finish?.(data.status, data.durationMs);
      } else {
        fail();
      }
    };
    document.body.append(frame);
  });
  await prepared;

  return {
    supportsPythonBlocks: language === 'python' && pythonBlocks,
    async mount(datasets, mountSignal) {
      mountSignal.throwIfAborted();
      if (
        phase !== 'ready' ||
        mounted ||
        protocol !== 2 ||
        language !== 'python'
      )
        throw new Error('Runtime preparation is unavailable.');
      const names = new Set<string>();
      let total = 0;
      if (datasets.length > 32) throw new Error('Invalid dataset');
      const copies: Dataset[] = [];
      for (const file of datasets) {
        if (
          !datasetName(file.name) ||
          names.has(file.name.toLowerCase()) ||
          !(file.bytes instanceof ArrayBuffer) ||
          file.bytes.byteLength > 50 * 1024 * 1024 ||
          !/^[a-f0-9]{64}$/.test(file.sha256)
        )
          throw new Error('Invalid dataset');
        names.add(file.name.toLowerCase());
        total += file.bytes.byteLength;
        if (total > 100 * 1024 * 1024) throw new Error('Invalid dataset');
        const bytes = file.bytes.slice(0);
        if ((await sha256(bytes)) !== file.sha256)
          throw new Error('Invalid dataset');
        mountSignal.throwIfAborted();
        copies.push({ name: file.name, bytes, sha256: file.sha256 });
      }
      mountSignal.throwIfAborted();
      if (phase !== 'ready')
        throw new Error('Runtime preparation is unavailable.');
      phase = 'mounting';
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          reject(mountSignal.reason);
          tearDown();
        };
        const clean = () => {
          mountSignal.removeEventListener('abort', cancel);
          mountDone = undefined;
          mountFailed = undefined;
        };
        mountDone = () => {
          clean();
          resolve();
        };
        mountFailed = (error) => {
          clean();
          reject(error);
        };
        mountSignal.addEventListener('abort', cancel, { once: true });
        port1.postMessage(
          { type: 'mount', id, files: copies },
          copies.map((file) => file.bytes),
        );
      });
    },
    execute(source, limits) {
      if (
        phase !== 'ready' ||
        (typeof source !== 'string' &&
          (language !== 'python' || !pythonBlocks)) ||
        (language === 'python' && runtimeKey.digest && !mounted)
      )
        return Promise.reject(new Error('Runtime is not ready'));
      phase = 'running';
      const started = performance.now();
      return new Promise<RunResult>((resolve) => {
        const output = captureOutput(limits.maxOutputBytes);
        const stopTimer = startTimer(limits.executionTimeoutMs, () =>
          finish?.('timed_out'),
        );
        finish = (status, durationMs) => {
          stopTimer();
          finish = undefined;
          tearDown();
          resolve({
            ...output.text,
            status,
            durationMs: durationMs ?? Math.round(performance.now() - started),
          });
        };
        consume = (stream, text) => {
          if (!output.write(stream, text)) finish?.('output_limit');
        };
        port1.postMessage({ type: 'execute', id, source });
      });
    },
    dispose: abort,
  };
}
