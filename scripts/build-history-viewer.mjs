// Build the same Svelte history page as an independent local HTML application.
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const fontPath = path.resolve('public/fonts');
const fonts = await readdir(fontPath);
let css = await readFile('src/editor-fonts.css', 'utf8');
for (const name of fonts.filter((name) => name.endsWith('.woff2'))) {
  const data = await readFile(path.join(fontPath, name));
  css = css.replaceAll(
    `/fonts/${name}`,
    `data:font/woff2;base64,${data.toString('base64')}`,
  );
}
const license = (
  await Promise.all(
    fonts
      .filter((name) => name.endsWith('.txt'))
      .map(
        async (name) =>
          `${name}\n${await readFile(path.join(fontPath, name), 'utf8')}`,
      ),
  )
).join('\n\n');
const result = await build({
  configFile: false,
  publicDir: false,
  plugins: [
    svelte(),
    {
      name: 'inline-history-fonts',
      enforce: 'pre',
      transform(_code, id) {
        if (id.endsWith('/editor-fonts.css')) return css;
      },
    },
  ],
  build: {
    write: false,
    lib: {
      entry: 'src/history-main.ts',
      name: 'PotamPadHistory',
      formats: ['iife'],
    },
    cssCodeSplit: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
const outputs = Array.isArray(result)
  ? result.flatMap((item) => item.output)
  : result.output;
const script = outputs.find((item) => item.type === 'chunk');
const styles = outputs.find(
  (item) => item.type === 'asset' && item.fileName.endsWith('.css'),
);
if (!script || !styles || outputs.length !== 2)
  throw new Error(
    'Expected only inline viewer JS and CSS: ' +
      outputs.map((item) => item.fileName).join(', '),
  );
const html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>PotamPad History viewer</title>
<style>${String(styles.source).replace(/<\/style/gi, '<\\/style')}</style></head>
<body><div id="app"></div><script id="potampad-history-keys" type="application/json">{}</script>
<script>${script.code.replace(/<\/script/gi, '<\\/script')}</script>
<script type="text/plain" id="potampad-font-licenses">${license.replace(/<\/script/gi, '<\\/script')}</script></body></html>\n`;
await writeFile('dist/history-viewer.html', html);
