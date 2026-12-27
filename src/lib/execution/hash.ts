/** Keep native Web Crypto on secure origins, with the same SHA-256 on HTTP. */
export async function sha256(bytes: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    const { sha256: wasmSHA256 } = await import('hash-wasm');
    return wasmSHA256(new Uint8Array(bytes));
  }
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
}

/** Hash HTTP asset chunks as they arrive, without adding a full post-download pass. */
export async function httpStreamingSHA256() {
  if (globalThis.crypto?.subtle) return undefined;
  const { createSHA256 } = await import('hash-wasm');
  return createSHA256();
}
