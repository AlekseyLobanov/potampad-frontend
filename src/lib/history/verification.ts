export type Verification = {
  status: 'verified' | 'unsigned' | 'unknown-key' | 'invalid' | 'unavailable';
  reason: string;
  digest?: string;
  algorithm?: string;
};

// JSON.parse alone accepts duplicate keys (including escaped spellings).
// Reject them before a parsed document can be used or trusted.
export function parseUniqueJSON(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const scopes: (Set<string> | null)[] = [];
  for (let index = 0; index < text.length; index++) {
    const token = text[index];
    if (token === '{') scopes.push(new Set());
    else if (token === '[') scopes.push(null);
    else if (token === '}' || token === ']') scopes.pop();
    else if (token === '"') {
      const start = index;
      // JSON.parse has already validated string escaping. Skip escaped quotes.
      while (++index < text.length && text[index] !== '"') {
        if (text[index] === '\\') index++;
      }
      const decoded: string = JSON.parse(text.slice(start, index + 1));
      if (/[\uD800-\uDFFF]/u.test(decoded))
        throw new Error('Invalid Unicode string');
      let end = index + 1;
      while (/\s/.test(text[end] ?? '')) end++;
      const keys = scopes.at(-1);
      if (keys && text[end] === ':') {
        if (keys.has(decoded)) throw new Error('Duplicate JSON property');
        keys.add(decoded);
      }
    }
  }
  return value;
}

export function trustedHistoryKeys(): Readonly<Record<string, string>> {
  try {
    const value = JSON.parse(
      document.getElementById('potampad-history-keys')?.textContent ?? '{}',
    );
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value;
  } catch {
    /* Missing or malformed installation configuration grants no trust. */
  }
  return {};
}

const algorithm = 'Ed25519 over SHA-256';

export async function verifyHistory(
  text: string,
  value: Record<string, unknown>,
  keys: Readonly<Record<string, string>>,
  original?: ArrayBuffer,
): Promise<Verification> {
  const unavailable: Verification = {
    status: 'unavailable',
    reason: 'Signature verification is unavailable in this browser context.',
  };
  if (!globalThis.isSecureContext || !globalThis.crypto?.subtle)
    return unavailable;
  const subtle = crypto.subtle;
  // Probe algorithm support independently of whether a particular file is signed.
  try {
    await subtle.importKey('raw', new Uint8Array(32), 'Ed25519', false, [
      'verify',
    ]);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotSupportedError')
      return unavailable;
    // Some implementations reject an all-zero point even when Ed25519 works.
    if (!(error instanceof DOMException && error.name === 'DataError'))
      return unavailable;
  }
  if (!Object.prototype.hasOwnProperty.call(value, 'signature'))
    return { status: 'unsigned', reason: 'This file has no signature.' };
  const invalid = (reason: string, digest?: string): Verification => ({
    status: 'invalid',
    reason,
    digest,
    algorithm,
  });
  const suffix =
    /,"signature":\{"alg":"Ed25519-SHA256","kid":"([A-Za-z0-9_-]{1,64})","value":"([A-Za-z0-9+/]{86}==)"\}\}\n?$/.exec(
      text,
    );
  if (!suffix || suffix.index + suffix[0].length !== text.length)
    return invalid('Unsupported or malformed signature profile.');
  const [, kid, encoded] = suffix;
  if (
    value.format_version === 2 &&
    (!text.endsWith('\n') || !/^[a-f0-9]{64}$/.test(kid))
  )
    return invalid('Unsupported signature profile.');
  let digest: string | undefined;
  try {
    const encoder = new TextEncoder();
    const source = original ? new Uint8Array(original) : encoder.encode(text);
    // The exact suffix is ASCII, so its character length is also its byte length.
    const prefix = source.subarray(0, source.length - suffix[0].length);
    const domain = encoder.encode(`potampad-history/v1/${kid}\n`);
    const bytes = new Uint8Array(domain.length + prefix.length + 1);
    bytes.set(domain);
    bytes.set(prefix, domain.length);
    bytes[bytes.length - 1] = 0x7d;
    const hash = await subtle.digest('SHA-256', bytes);
    digest = Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    const decode = (base64: string) => {
      const binary = atob(base64);
      if (btoa(binary) !== base64) throw new Error('Non-canonical base64');
      return Uint8Array.from(binary, (char) => char.charCodeAt(0));
    };
    const signature = decode(encoded);
    if (!Object.prototype.hasOwnProperty.call(keys, kid))
      return {
        status: 'unknown-key',
        reason:
          'This file is signed with a key that is absent from this installation’s trusted key set. Its authenticity cannot be confirmed.',
        algorithm,
        digest,
      };
    const key = await subtle.importKey(
      'raw',
      decode(keys[kid]),
      'Ed25519',
      false,
      ['verify'],
    );
    const valid = await subtle.verify('Ed25519', key, signature, hash);
    return valid
      ? {
          status: 'verified',
          reason: 'Signed by a trusted key of this installation.',
          algorithm,
          digest,
        }
      : invalid(
          'The file differs from the signed content. Treat it as untrusted.',
          digest,
        );
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotSupportedError')
      return unavailable;
    return invalid(
      'The signature or trusted key could not be verified.',
      digest,
    );
  }
}
