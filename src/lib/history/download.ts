import { requestResponse, roomEndpoint } from '../api';
import type { VerificationProgress } from '../protection';
import { normalizeAlias } from '../route';

import { saveDownloadBlob } from './code-download';
export { downloadCode } from './code-download';

export async function exportHistory(
  alias: string,
  signal?: AbortSignal,
  progress?: VerificationProgress,
): Promise<void> {
  signal?.throwIfAborted();
  const { proofHeaders } = await import('../protection');
  const headers = await proofHeaders('export', alias, signal, progress);
  const response = await requestResponse(
    `${roomEndpoint(alias)}/history/export`,
    { signal, headers },
  );
  const type = response.headers
    .get('Content-Type')
    ?.split(';')[0]
    .trim()
    .toLowerCase();
  const version = response.headers.get('X-PotamPad-History-Version');
  // Older servers omit profile headers. Preserve their bytes as well.
  const header = (name: string, expected: string) => {
    const value = response.headers.get(name);
    return value === null ? version === null : value === expected;
  };
  if (
    type !== 'application/json' ||
    (version !== null && version !== '1' && version !== '2') ||
    !header('X-PotamPad-History-Format', 'potampad-history') ||
    !header('X-PotamPad-History-Position-Encoding', 'utf-16') ||
    !header('X-PotamPad-History-Line-Ending', 'LF')
  )
    throw new TypeError('Unsupported history export format');
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const filename =
    /^attachment;\s*filename="?([a-z0-9-]+-history\.json)"?$/i.exec(
      disposition,
    )?.[1];
  const blob = await response.blob();
  signal?.throwIfAborted();
  if (blob.size === 0) throw new TypeError('Empty history export');
  saveDownloadBlob(
    blob,
    filename && filename.startsWith(`${normalizeAlias(alias)}-`)
      ? filename
      : `${normalizeAlias(alias)}-history.json`,
  );
}
