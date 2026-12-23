// Serialized into a nonce-protected script in an iframe with an opaque origin.
export function bridge(origin: string) {
  function connect(event: MessageEvent) {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      event.data?.type !== 'connect' ||
      typeof event.data?.id !== 'string' ||
      event.ports.length !== 1
    )
      return;

    window.removeEventListener('message', connect);
    const id: string = event.data.id;
    const port = event.ports[0];
    let instance: Worker | undefined;
    let programURL: string | undefined;
    let phase:
      | 'init'
      | 'preparing'
      | 'ready'
      | 'mounting'
      | 'running'
      | 'done' = 'init';

    function close() {
      phase = 'done';
      instance?.terminate();
      if (programURL) URL.revokeObjectURL(programURL);
      port.close();
    }

    function fail() {
      port.postMessage({ type: 'failed', id });
      close();
    }

    port.onmessageerror = fail;
    port.onmessage = ({ data }) => {
      if (!data || data.id !== id) return fail();
      if (phase === 'init' && data.type === 'prepare') {
        const { program, files, language } = data;
        const packages = data.packages ?? [];
        if (
          !(program instanceof ArrayBuffer) ||
          !Array.isArray(files) ||
          files.some((file) => !(file instanceof ArrayBuffer)) ||
          (language === 'python'
            ? !Array.isArray(packages) ||
              packages.length > 5 ||
              files.length !== 5 + packages.length
            : language !== 'go' || files.length !== 2)
        )
          return fail();
        phase = 'preparing';
        programURL = URL.createObjectURL(
          new Blob([program], { type: 'text/javascript' }),
        );
        try {
          instance = new Worker(programURL);
        } catch {
          return fail();
        }
        instance.onerror = fail;
        instance.onmessageerror = fail;
        instance.onmessage = ({ data: message }) => {
          if (!message || message.id !== id) return fail();
          if (phase === 'preparing' && message.type === 'ready') {
            if (programURL) URL.revokeObjectURL(programURL);
            programURL = undefined;
            phase = 'ready';
            port.postMessage({
              type: 'ready',
              id,
              protocol: message.protocol,
              pythonBlocks: message.pythonBlocks === true,
            });
          } else if (
            phase === 'mounting' &&
            message.type === 'mounted' &&
            message.protocol === 2
          ) {
            phase = 'ready';
            port.postMessage({ type: 'mounted', id, protocol: 2 });
          } else if (phase === 'running' && message.type === 'output') {
            const { stream, text } = message;
            if (
              (stream !== 'stdout' && stream !== 'stderr') ||
              typeof text !== 'string' ||
              text.length === 0 ||
              text.length > 8192
            )
              return fail();
            port.postMessage({ type: 'output', id, stream, text });
          } else if (phase === 'running' && message.type === 'result') {
            if (
              (message.status !== 'completed' && message.status !== 'error') ||
              !Number.isSafeInteger(message.durationMs) ||
              message.durationMs < 0
            )
              return fail();
            port.postMessage({
              type: 'result',
              id,
              status: message.status,
              durationMs: message.durationMs,
            });
            close();
          } else {
            fail();
          }
        };
        instance.postMessage(
          {
            type: 'prepare',
            id,
            language,
            files,
            packages,
            protocol: data.protocol,
          },
          files,
        );
      } else if (
        phase === 'ready' &&
        data.type === 'mount' &&
        Array.isArray(data.files)
      ) {
        const files: { bytes: ArrayBuffer }[] = data.files;
        if (
          files.length > 32 ||
          files.some((file) => !file || !(file.bytes instanceof ArrayBuffer))
        )
          return fail();
        phase = 'mounting';
        instance?.postMessage(
          { type: 'mount', id, files },
          files.map((file) => file.bytes),
        );
      } else if (
        phase === 'ready' &&
        data.type === 'execute' &&
        (typeof data.source === 'string' ||
          (data.source &&
            typeof data.source === 'object' &&
            typeof data.source.prelude === 'string' &&
            typeof data.source.source === 'string' &&
            typeof data.source.postlude === 'string'))
      ) {
        phase = 'running';
        instance?.postMessage({ type: 'execute', id, source: data.source });
      } else {
        fail();
      }
    };
    window.addEventListener('pagehide', close, { once: true });
    port.postMessage({ type: 'connected', id });
  }

  window.addEventListener('message', connect);
}

export function frameSource(origin: string, nonce: string): string {
  const policy = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' 'wasm-unsafe-eval' blob:`,
    'worker-src blob:',
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script nonce="${nonce}">(${bridge.toString()})(${JSON.stringify(origin)})</script>`;
}
