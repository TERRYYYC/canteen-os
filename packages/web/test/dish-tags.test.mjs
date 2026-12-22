import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/pages/admin/knowledge/dish-tags.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env.VITE_WORKER_URL': '""', 'import.meta.env.BASE_URL': '"/"' },
});
const { matchesDishTags, readDishTags, tagLabel, dimensions, vocab, tagIndex, tagsForChoice } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
const id = '12345678-1234-4321-8123-123456789abc';
const tags = { cuisine: 'sichuan', heat: 'optional', category: 'hot', methods: ['stir_fry', 'pan_fry'] };
const first = { kind: 'recipe', id, title: { zh: '示例' }, version: 2, revision: 1, tags, origin: 'chef' };
const second = { ...first, kind: 'candidate', version: 'a'.repeat(64) };
const pages = (...values) => async () => ({ data: values.shift() });
test('all four facets combine, optional and unknown never match not spicy', () => {
  assert.ok(matchesDishTags(tags, {}));
  assert.ok(matchesDishTags(tags, { ...tags, methods: 'pan_fry' }));
  assert.ok(!matchesDishTags(tags, { cuisine: 'sichuan', heat: 'none' }));
  assert.ok(!matchesDishTags({ ...tags, heat: 'unknown' }, { heat: 'none' }));
  assert.ok(matchesDishTags({ ...tags, methods: [] }, { methods: 'unknown' }));
  for (const dim of dimensions) for (const key of Object.keys(vocab[dim].values)) {
    for (const lang of ['zh', 'uk', 'en']) assert.ok(tagLabel(dim, key, lang)?.trim());
  }
  assert.equal(tagLabel('methods', 'stir_fry', 'zh'), '小炒');
  assert.match(tagLabel('methods', 'stir_fry', 'uk'), /помішуванням/);
  assert.match(tagLabel('category', 'staple', 'uk'), /рису|локшини/i);
});
test('read whole catalog without conflating candidate, fixed or older versions', async () => {
  const page = { items: [first], total: 2, nextCursor: 'a'.repeat(64) + '_1' };
  const last = { items: [second], total: 2, nextCursor: null };
  const items = await readDishTags(pages(page, last));
  const index = tagIndex(items);
  assert.equal(tagsForChoice(index, 'kb-' + id.replaceAll('-', '') + '-v2')?.kind, 'recipe');
  assert.equal(tagsForChoice(index, 'kb-' + id.replaceAll('-', '') + '-v1'), undefined);
  assert.equal(tagsForChoice(index, 'ordinary-unlinked-dish'), undefined);
  for (const bad of [page, { ...last, total: 3 }, { ...last, items: [] },
    { ...last, items: [{ ...second, tags: { ...tags, heat: 'wrong' } }] }]) {
    await assert.rejects(readDishTags(pages(page, bad)));
  }
});
