import { request, roomEndpoint } from '../api';
import type { VerificationProgress } from '../protection';
import { languageFilename } from '../editor/languages';
import { normalizeAlias, roomPath } from '../route';

export interface VisibleDocument {
  alias: string;
  language: string;
  text: string;
  revision?: number;
}

function save(content: string, type: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export function downloadCode(view: VisibleDocument): void {
  const filename = languageFilename(view.language);
  const extension = filename.includes('.')
    ? filename.slice(filename.lastIndexOf('.') + 1)
    : 'txt';
  if (!roomPath(view.alias)) throw new TypeError('Invalid room alias');
  const suffix = view.revision === undefined ? '' : `-r${view.revision}`;
  save(
    view.text,
    'text/plain;charset=utf-8',
    `${normalizeAlias(view.alias)}${suffix}.${extension}`,
  );
}

interface Archive extends Record<string, unknown> {
  format: string;
  format_version: number;
  position_encoding: string;
  line_ending: string;
}

export async function exportHistory(
  alias: string,
  signal?: AbortSignal,
  progress?: VerificationProgress,
): Promise<void> {
  signal?.throwIfAborted();
  const { proofHeaders } = await import('../protection');
  const headers = await proofHeaders('export', alias, signal, progress);
  const archive = await request<Archive>(
    `${roomEndpoint(alias)}/history/export`,
    { signal, headers },
  );
  signal?.throwIfAborted();
  if (
    !archive ||
    archive.format !== 'potampad-history' ||
    archive.format_version !== 1 ||
    archive.position_encoding !== 'utf-16' ||
    archive.line_ending !== 'LF'
  ) {
    throw new TypeError('Unsupported history export format');
  }
  save(
    `${JSON.stringify(archive, null, 2)}\n`,
    'application/json;charset=utf-8',
    `${normalizeAlias(alias)}-history.json`,
  );
}
