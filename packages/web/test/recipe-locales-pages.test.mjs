// ADR-0013 §3 on the pages, without a browser: live translation packs are not kept across page openings or sessions,
// late answers for an older catalog do not overwrite newer names, and read-only recipes (drafts preview, revision
// history) show the structured amount beside the recorded words and the revision's own translations.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { Element } from './team-meals-pages-unload-dom.mjs';
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..'), require = createRequire(import.meta.url);
const esbuild = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')).href);
const dir = await mkdtemp(join(tmpdir(), 'recipe-locales-pages-'));
after(() => rm(dir, { recursive: true, force: true }));
async function load(contents, name) {
  const bundle = await esbuild.build({ stdin: { contents, loader: 'ts', resolveDir: join(root, 'src') }, bundle: true, write: false, format: 'esm', platform: 'browser',
    loader: { '.css': 'empty' }, define: { 'import.meta.env': 'globalThis.__env' }, logLevel: 'silent' });
  const file = join(dir, `${name}.mjs`); await writeFile(file, bundle.outputFiles[0].text); return import(pathToFileURL(file).href);
}
globalThis.__env = { VITE_WORKER_URL: '' };
globalThis.document = { createElement: tag => new Element(tag), createTextNode: text => new Element('', String(text)), activeElement: null };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const api = await load(`export * from './api/team-meals'; export { ApiError } from './api/types';`, 'team-api');
const { createCatalogNames } = await load(`export * from './pages/catalog-names';`, 'catalog-names');
const view = await load(`export * from './pages/admin/knowledge/recipe-view'; export { readonlyDetail } from './pages/admin/knowledge/media'; export { words } from './pages/admin/knowledge/ui';`, 'recipe-view');

const RECIPE = '7a1c0de5-0000-4000-8000-0000000000c1', DISH = `kb-${RECIPE.replaceAll('-', '')}-v1`, HASH = 'a'.repeat(64), A = 'c'.repeat(40), B = 'd'.repeat(40);
const pack = (en, extra = {}) => ({ schemaVersion: '1', dishRef: DISH, snapshotHash: HASH, recipeId: RECIPE, recipeVersion: 1, entries: [{ path: '/name', source: '汤咖喱', en }], ...extra });
const dish = { schemaVersion: '3', name: { zh: '汤咖喱' }, status: 'active', components: [], steps: [], provenance: { source: 'knowledge', recipeId: RECIPE, recipeVersion: 1, snapshotHash: HASH } };
const json = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const all = node => [node, ...node.children.flatMap(all)];

test('a live translation pack is asked again when a page opens again; callers at the same time share one request', async () => {
  const answers = [pack('Soup curry'), null], calls = [];
  const team = api.createTeamMealsApi('https://worker.example.invalid', { token: () => 'chef-token', fetch: async url => {
    calls.push(String(url)); const next = answers.shift();
    return json({ ok: true, commit: A, packs: next ? { [DISH]: next } : {}, unavailable: [] });
  } });
  after(() => team.dispose());
  const [first, same] = await Promise.all([team.getTranslationPacks(A, [DISH]), team.getTranslationPacks(A, [DISH])]);
  assert.equal(calls.length, 1, 'one request for two callers at the same time');
  assert.equal(first[DISH].entries[0].en, 'Soup curry'); assert.deepEqual(same, first);
  // The CLI withdrew the batch; opening the page again in the same session shows it.
  const reopened = await team.getTranslationPacks(A, [DISH]);
  assert.equal(calls.length, 2, 'not served from a cache kept since the first opening');
  assert.deepEqual(reopened, {});
});

test('a session or role change never hands one identity’s pack to the next', async () => {
  let token = 'chef-token';
  const gate = deferred(), seen = [];
  const team = api.createTeamMealsApi('https://worker.example.invalid', { token: () => token, fetch: async (_url, init) => {
    const who = new Headers(init.headers).get('Authorization'); seen.push(who);
    if (who === 'Bearer chef-token') { await gate.promise; return json({ ok: true, commit: A, packs: { [DISH]: pack('Chef view') }, unavailable: [] }); }
    return json({ ok: true, commit: A, packs: { [DISH]: pack('Buyer view') }, unavailable: [] });
  } });
  after(() => team.dispose());
  const chef = team.getTranslationPacks(A, [DISH]);
  await tick();
  token = 'buyer-token';
  const buyer = await team.getTranslationPacks(A, [DISH]);
  assert.equal(buyer[DISH].entries[0].en, 'Buyer view');
  gate.resolve();
  await assert.rejects(chef, { code: 'session_changed' }, 'the earlier session’s late answer is not delivered');
  assert.deepEqual(seen, ['Bearer chef-token', 'Bearer buyer-token']);
});

test('catalog names keep the newest catalog’s answer and forget everything when the session changes', async () => {
  const waits = new Map(), calls = [];
  let session = 1, repaints = 0;
  const names = createCatalogNames({ sessionKey: () => session, getTranslationPacks: (commit, refs) => {
    calls.push([commit, refs]); const wait = deferred(); waits.set(`${commit}:${calls.length}`, wait); return wait.promise;
  } }, () => repaints++);
  const catalog = commit => ({ commit, dishes: { [DISH]: dish }, ingredients: {} });
  names.load(catalog(A)); names.load(catalog(B));
  waits.get(`${B}:2`).resolve({ [DISH]: pack('Soup curry (new)') }); await tick();
  waits.get(`${A}:1`).resolve({ [DISH]: pack('Soup curry (old)') }); await tick();
  assert.deepEqual(names.name(DISH, dish), { zh: '汤咖喱', en: 'Soup curry (new)' }, 'the late answer for the older catalog is ignored');
  assert.equal(repaints, 1);
  session = 2;
  assert.deepEqual(names.name(DISH, dish), { zh: '汤咖喱' }, 'names learned in another session are forgotten');
  names.load(catalog(B));
  assert.equal(calls.length, 3, 'the new session asks again');
  waits.get(`${B}:3`).resolve({}); await tick();
  assert.deepEqual(names.name(DISH, dish), { zh: '汤咖喱' }, 'a withdrawn translation leaves the recorded name');
});

const t = lang => view.words(lang);
const row = { id: '0b6e1d1e-1111-4111-8111-000000000001', name: { zh: '咖喱粉' }, amount: { kind: 'exact', value: '300', unit: 'g', raw: '两满勺' }, preparation: { zh: '过筛' }, kitchenPrep: { size: '两指宽' } };
const sidecar = { title: { en: { text: 'Soup curry', origin: 'machine' } }, ingredients: { [row.id]: { name: { en: { text: 'Curry powder', origin: 'machine' } },
  original: { en: { text: 'two full spoonfuls', origin: 'machine' } }, 'kitchenPrep.size': { en: { text: 'two fingers wide', origin: 'machine' } } } },
  steps: { s1: { text: { en: { text: 'Boil the soup', origin: 'machine' } } } } };

test('the drafts preview keeps 300 g beside the translated recorded words, and marks words still in Chinese', () => {
  const words = node => all(node).find(n => n.getAttribute('data-amount-words') !== null);
  const en = view.amountView(row, sidecar, 'en', t('en'));
  assert.equal(en.textContent, '300 g (two full spoonfuls)');
  const zh = view.amountView(row, sidecar, 'zh', t('zh'));
  assert.equal(zh.textContent, '300 g（两满勺）');
  const uk = view.amountView(row, sidecar, 'uk', t('uk'));
  assert.equal(uk.textContent, '300 g (两满勺)');
  assert.equal(words(uk).getAttribute('data-untranslated'), '', 'untranslated words are marked, the structured amount is not');
  assert.equal(all(uk).find(n => n.getAttribute('data-amount-structured') !== null).getAttribute('data-untranslated'), null);
  assert.equal(view.amountView({ ...row, amount: { kind: 'exact', value: '300', unit: 'g', raw: '300 g' } }, undefined, 'en', t('en')).textContent, '300 g', 'words that only repeat the amount appear once');
  assert.equal(view.amountView({ id: row.id, name: row.name, originalAmount: '鸡腿 500 g', originalQty: { value: '500', unit: 'g' } }, undefined, 'en', t('en')).textContent, '500 g (鸡腿 500 g)', 'format 3 keeps both too');
  assert.equal(view.amountView({ id: row.id, name: row.name, amount: { kind: 'text', raw: '一块' } }, { ingredients: { [row.id]: { original: { en: { text: 'one piece', origin: 'machine' } } } } }, 'en', t('en')).textContent, 'one piece');
  // A legacy exact amount in Chinese units: words that repeat it (or no words at all) are one amount, shown as its
  // translation; a different recorded phrase keeps the amount, with only metric unit names written in the page language.
  const chinese = { id: row.id, name: row.name, amount: { kind: 'exact', value: '300', unit: '克', raw: '300克' } };
  const translated = { ingredients: { [row.id]: { original: { en: { text: '300 g', origin: 'machine' }, uk: { text: '300 г', origin: 'machine' } } } } };
  assert.equal(view.amountView(chinese, translated, 'en', t('en')).textContent, '300 g');
  assert.equal(view.amountView({ ...chinese, amount: { kind: 'exact', value: '4', unit: '个' } }, { ingredients: { [row.id]: { original: { uk: { text: '4 шт.', origin: 'machine' } } } } }, 'uk', t('uk')).textContent, '4 шт.');
  assert.equal(view.amountView(chinese, translated, 'zh', t('zh')).textContent, '300 克');
  assert.equal(view.amountView({ ...chinese, amount: { ...chinese.amount, raw: '两满勺' } }, sidecar, 'uk', t('uk')).textContent, '300 г (两满勺)');
});

test('the revision history shows the saved revision in the page language with its own translations', () => {
  const detail = { id: RECIPE, version: 1, createdAt: '2026-12-14', media: [], sourceRecords: [], translations: sidecar,
    recipe: { recipeFormatVersion: '2', title: { zh: '汤咖喱' }, ingredients: [row], steps: [{ id: 's1', text: { zh: '煮汤' } }], sources: [], assets: [] } };
  const panel = node => all(node).find(n => n.getAttribute('data-readable-revision') !== null);
  const shown = view.readonlyDetail(detail, { t: t('en'), lang: 'en', current: () => true, image() {}, changed() {}, paint() {}, error: () => '' });
  const text = panel(shown).textContent;
  for (const expected of ['Soup curry', 'Curry powder', '300 g (two full spoonfuls)', 'Cut size: two fingers wide', 'Boil the soup']) assert.ok(text.includes(expected), expected);
  const marked = all(panel(shown)).filter(n => n.getAttribute('data-untranslated') !== null).map(n => n.textContent);
  assert.deepEqual(marked, ['过筛'], 'only the untranslated preparation is marked');
  assert.ok(shown.textContent.includes('"raw": "两满勺"'), 'the read-only record itself stays as saved');
  const plain = view.readonlyDetail({ ...detail, translations: undefined }, { t: t('uk'), lang: 'uk', current: () => true, image() {}, changed() {}, paint() {}, error: () => '' });
  assert.ok(all(panel(plain)).some(n => n.getAttribute('data-untranslated') !== null && n.textContent === '汤咖喱'), 'without translations the recorded title is marked');
});
