import { languageFilename } from '../editor/languages';
import { normalizeAlias, roomPath } from '../route';

export interface VisibleDocument {
  alias: string;
  language: string;
  text: string;
  revision?: number;
}

export function saveDownloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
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
  saveDownloadBlob(
    new Blob([view.text], { type: 'text/plain;charset=utf-8' }),
    `${normalizeAlias(view.alias)}${suffix}.${extension}`,
  );
}
