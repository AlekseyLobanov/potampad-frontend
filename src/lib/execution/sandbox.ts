import { frameSource } from './bridge';
import { captureOutput, type OutputStream } from './output';
import { startTimer } from './timer';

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
export type PreparedRun = {
  execute(source: string, limits: Limits): Promise<RunResult>;
  dispose(): void;
};

let readyGeneration = 0;
const manifestPath = '/runtime/manifest.json';
const filesByLanguage = {
  go: ['loader', 'wasm'],
  python: ['loader', 'module', 'wasm', 'library', 'lock'],
} as const;

async function response(path: string, signal: AbortSignal) {
  const result = await fetch(path, { signal, redirect: 'error' });
  if (!result.ok) throw new Error('Runtime resources are unavailable');
  return result;
}

async function assets(language: ExecutionLanguage, signal: AbortSignal) {
  const manifest = await (await response(manifestPath, signal)).json();
  const names = [
    manifest?.worker,
    ...filesByLanguage[language].map((key) => manifest?.[language]?.[key]),
  ];
  const files = names.map((name) => {
    if (typeof name !== 'string' || !/^[\w.-]+-[a-f0-9]{16}\.[\w]+$/.test(name))
      throw new Error('Invalid runtime manifest');
    return '/runtime/' + name;
  });
  return Promise.all(
    files.map(async (url) => (await response(url, signal)).arrayBuffer()),
  );
}

export async function prepare(
  language: ExecutionLanguage,
  signal: AbortSignal,
): Promise<PreparedRun> {
  const [program, ...files] = await assets(language, signal);
  signal.throwIfAborted();
  const channel = new MessageChannel();
  const id = crypto.randomUUID();
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.hidden = true;
  frame.srcdoc = frameSource(location.origin, crypto.randomUUID());
  const { port1 } = channel;
  let phase: 'connecting' | 'preparing' | 'ready' | 'running' | 'done' =
    'connecting';
  let finish:
    | ((status: RunResult['status'], durationMs?: number) => void)
    | undefined;
  let rejectPreparation: ((reason: unknown) => void) | undefined;

  function tearDown() {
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
        port1.postMessage({ type: 'prepare', id, language, program, files }, [
          program,
          ...files,
        ]);
      } else if (phase === 'preparing' && data.type === 'ready') {
        phase = 'ready';
        rejectPreparation = undefined;
        signal.removeEventListener('abort', abort);
        const mark = 'potampad.runtime-ready.' + language;
        performance.clearMarks(mark);
        performance.mark(mark, { detail: ++readyGeneration });
        resolve();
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
    execute(source, limits) {
      if (phase !== 'ready')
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
