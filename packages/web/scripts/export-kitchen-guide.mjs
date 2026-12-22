// node packages/web/scripts/export-kitchen-guide.mjs > kitchen-guide.html
// Build only the glossary. Never copy an application build, published data or a runtime directory.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { build } from 'vite';

const root = fileURLToPath(new URL('../',import.meta.url));
const schema = JSON.parse(await readFile(join(root,'../../schemas/prep-board.schema.json'),'utf8'));
const images = {};
async function include(file, type) {
  const data = await readFile(join(root,'public/guide',file));
  images['./guide/' + file] = 'data:image/' + type + ';base64,' + data.toString('base64');
}
for (const slug of schema.$defs.PrepAction.enum) {
  if (!/^[a-z-]+$/.test(slug)) throw new Error('Unknown cut');
  await include('cuts/' + slug + '.svg','svg+xml');
}
for (const name of ['garden','aromatics','butcher','pantry']) await include(name + '.webp','webp');

const result = await build({
  root, configFile: false, publicDir: false, envFile: false, logLevel: 'error',
  build: {
    write: false, target: 'es2020', cssCodeSplit: false, minify: 'esbuild',
    lib: { entry: join(root,'src/guide-file.ts'), name: 'KitchenGuide', formats: ['iife'] },
  },
});
const outputs = [result].flat().flatMap(r => r.output);
const js = outputs.find(r => r.type === 'chunk')?.code;
const css = outputs.find(r => r.fileName.endsWith('.css'))?.source;
if (!js || !css || outputs.length !== 2) throw new Error('Unexpected portable build output');
const safe = code => code.replace(/<\//g, '<\\/');
process.stdout.write(`<!doctype html>
<html lang="uk"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>Кухонний довідник · 厨房三语速查 · Kitchen guide</title>
<style>${css}
.appbar {min-height:53px} .outlet.kg-page {padding-bottom:24px}
@media(max-width:420px) { .appbar {padding-inline:14px} .appbar .t {font-size:16px} }
</style></head><body>
<header class="appbar"><h1 class="t">Кухонний довідник</h1>
<label class="dd"><select id="lang"><option value="uk">Українська</option><option value="zh">中文</option><option value="en">English</option></select></label></header>
<main class="outlet"></main>
<script type="application/json" id="guide-images">${JSON.stringify(images)}</script>
<script>${safe(js)}</script>
</body></html>\n`);
