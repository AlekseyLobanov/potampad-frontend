import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { tags } from '@lezer/highlight';

export const riverHighlighting = syntaxHighlighting(
  HighlightStyle.define([
    {
      tag: [tags.keyword, tags.modifier, tags.controlKeyword],
      color: 'var(--syntax-keyword)',
    },
    { tag: [tags.string, tags.regexp], color: 'var(--syntax-string)' },
    { tag: [tags.number, tags.bool, tags.null], color: 'var(--syntax-number)' },
    {
      tag: [tags.function(tags.variableName), tags.typeName],
      color: 'var(--syntax-function)',
    },
    { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  ]),
);

const javascript = async (typescript = false) =>
  (await import('@codemirror/lang-javascript')).javascript({ typescript });
const languages = new Map<
  string,
  { label: string; filename: string; load: () => Promise<Extension> }
>([
  [
    'plaintext',
    { label: 'Plain text', filename: 'document.txt', load: async () => [] },
  ],
  [
    'python',
    {
      label: 'Python',
      filename: 'main.py',
      load: async () => (await import('@codemirror/lang-python')).python(),
    },
  ],
  [
    'go',
    {
      label: 'Go',
      filename: 'main.go',
      load: async () => (await import('@codemirror/lang-go')).go(),
    },
  ],
  [
    'javascript',
    { label: 'JavaScript', filename: 'main.js', load: () => javascript() },
  ],
  [
    'typescript',
    { label: 'TypeScript', filename: 'main.ts', load: () => javascript(true) },
  ],
  [
    'java',
    {
      label: 'Java',
      filename: 'Main.java',
      load: async () => (await import('@codemirror/lang-java')).java(),
    },
  ],
  [
    'cpp',
    {
      label: 'C++',
      filename: 'main.cpp',
      load: async () => (await import('@codemirror/lang-cpp')).cpp(),
    },
  ],
  [
    'sql',
    {
      label: 'SQL',
      filename: 'query.sql',
      load: async () => (await import('@codemirror/lang-sql')).sql(),
    },
  ],
  [
    'json',
    {
      label: 'JSON',
      filename: 'document.json',
      load: async () => (await import('@codemirror/lang-json')).json(),
    },
  ],
  [
    'markdown',
    {
      label: 'Markdown',
      filename: 'document.md',
      load: async () => (await import('@codemirror/lang-markdown')).markdown(),
    },
  ],
]);

export const languageIDs = [...languages.keys()];

export function languageLabel(id: string): string {
  return languages.get(id)?.label ?? id;
}

export function languageFilename(id: string): string {
  return languages.get(id)?.filename ?? 'document';
}

export async function loadLanguage(id: string): Promise<Extension> {
  const language = languages.get(id);
  if (!language)
    throw new Error('Syntax highlighting is unavailable for this language.');
  return language.load();
}
