// ADR-0013 §3: wherever a team page falls back to the recorded Chinese in English or Ukrainian, it is marked
// (lang="zh-Hans", data-untranslated, a cue); copied plain text says so in words. Not browser/layout evidence.
// All data is made up.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyShoppingDecision, createShoppingList, estimateShoppingList, localizeProjection, projectTeamMeals } from '../../core/dist/index.js';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..');
const require = createRequire(import.meta.url), esbuild = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')).href);
const temp = await mkdtemp(join(tmpdir(), 'recipe-locales-marks-')); after(() => rm(temp, { recursive: true, force: true }));
async function load(file, name) {
  const bundle = await esbuild.build({ stdin: { contents: await readFile(join(root, file), 'utf8'), resolveDir: dirname(join(root, file)), loader: 'ts' }, bundle: true, write: false,
    format: 'esm', platform: 'browser', loader: { '.css': 'empty' }, define: { 'import.meta.env.BASE_URL': '"/"' }, logLevel: 'silent' });
  const out = join(temp, `${name}.mjs`); await writeFile(out, bundle.outputFiles[0].text); return import(pathToFileURL(out).href);
}
class NodeDouble {
  constructor(tag = '', text = '') { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.text = text; this.listeners = {}; this.isConnected = true;
    this.classList = { add: c => this.setAttribute('class', [this.getAttribute('class'), c].filter(Boolean).join(' ')), remove() {}, toggle() {}, contains: () => false }; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; } removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { if (typeof c === 'string') c = new NodeDouble('', c); this.children.push(c); return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); } prepend(...cs) { this.children.unshift(...cs.map(c => typeof c === 'string' ? new NodeDouble('', c) : c)); }
  replaceChildren(...cs) { this.children = []; this.text = ''; this.append(...cs); }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(''); } set textContent(v) { this.children = []; this.text = String(v); }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); } removeEventListener() {}
  querySelector() { return null; } querySelectorAll() { return []; }
}
globalThis.document = { body: new NodeDouble('body'), createElement: t => new NodeDouble(t), createElementNS: (n, t) => new NodeDouble(t), createTextNode: t => new NodeDouble('', t) };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
const all = n => [n, ...n.children.flatMap(all)];
const marked = view => all(view).filter(n => n.getAttribute('data-untranslated') !== null);

// Every page module is bundled before any test is registered: the temporary directory is removed after the tests.
const { renderPrepList } = await load('src/pages/prep-list.ts', 'prep-list');
const { renderCandidates } = await load('src/pages/purchase-list.ts', 'purchase-list');
const { supplierSections, supplierCopy } = await load('src/pages/supplier-copy.ts', 'supplier-copy');
const { shoppingCopy } = await load('src/pages/shopping-copy.ts', 'shopping-copy');
const { renderTeamDetails } = await load('src/pages/team-details.ts', 'team-details');

const RECIPE = '7a1c0de5-0000-4000-8000-0000000000aa';
const DISH = `kb-${RECIPE.replaceAll('-', '')}-v1`, ROW = n => `0b6e1d1e-1111-4111-8111-00000000000${n}`, file = n => `kbi-${RECIPE.replaceAll('-', '')}-v1-${n}`;
const dish = { schemaVersion: '3', name: { zh: '姜汁菜心' }, status: 'active',
  components: [
    { ingredientRef: file(1), originalAmount: '一块', originalPreparation: { zh: '切片' }, prep: { note: { zh: '切好后泡水' } }, knowledgeIngredientId: ROW(1) },
    { ingredientRef: file(2), originalAmount: '3克', knowledgeIngredientId: ROW(2) },
  ],
  steps: [{ text: { zh: '菜心焯水' } }],
  provenance: { source: 'knowledge', recipeId: RECIPE, recipeVersion: 1, snapshotHash: 'a'.repeat(64) } };
const inputs = { menuPlans: { 'week-2026-51': { schemaVersion: '3', meals: [{ date: '2026-12-14', mealType: 'lunch', dishRef: DISH }] } }, dishes: { [DISH]: dish },
  ingredients: { [file(1)]: { schemaVersion: '3', name: { zh: '生姜' }, trackStock: false }, [file(2)]: { schemaVersion: '3', name: { zh: '盐', en: 'Salt', uk: 'Сіль' }, trackStock: false } },
  techniques: [] };
const selection = [{ menuPlanRef: 'week-2026-51', date: '2026-12-14', mealType: 'lunch' }];
// Only the salt's recorded words have a same-version translation; the ginger row is still the recorded Chinese.
const pack = { schemaVersion: '1', dishRef: DISH, snapshotHash: 'a'.repeat(64), recipeId: RECIPE, recipeVersion: 1,
  entries: [{ path: '/components/1/originalAmount', source: '3克', en: '3 g', uk: '3 г' }] };
const projection = localizeProjection(projectTeamMeals(inputs, { sourceRevision: 'b'.repeat(40), selection }, { identity: 'canonical' }), { [DISH]: pack });
const estimate = estimateShoppingList(inputs, selection, '2026-12-14T00:00:00.000Z', 'canonical');

test('the prep list marks a recorded note still in Chinese, in English and Ukrainian only', () => {
  const render = lang => renderPrepList({ lang, projection, rows: [{ menuPlanRef: 'week-2026-51', mealIndex: 0, meal: inputs.menuPlans['week-2026-51'].meals[0], dish: projection.dishes[DISH] }],
    planId: 'week-2026-51', timing: 'all', ingredientHref: ref => `#/prep/${ref}`, now: () => new Date('2026-12-14T08:00:00Z') });
  for (const lang of ['en', 'uk']) {
    const note = all(render(lang)).find(n => n.getAttribute('data-prep-note') !== null);
    assert.equal(note?.textContent, '切好后泡水');
    assert.equal(note.getAttribute('data-untranslated'), '', lang);
    assert.equal(note.getAttribute('lang'), 'zh-Hans');
  }
  assert.equal(marked(render('zh')).length, 0, 'a Chinese page marks nothing');
});

test('purchase rows mark recorded original words still in Chinese, in the source list and in the usage cell', () => {
  const plain = renderCandidates({ lang: 'en', collection: projection.collection, estimate, ingredients: projection.ingredients, dishes: projection.dishes, localized: projection.localized });
  const originals = all(plain).filter(n => n.getAttribute('data-original-amount') !== null);
  assert.deepEqual(originals.map(n => [n.textContent, n.getAttribute('data-untranslated') !== null]).sort(), [['3 g', false], ['一块', true]]);
  const sections = supplierSections(projection.collection.items, projection, 'uk', estimate).sections;
  const table = renderCandidates({ lang: 'uk', collection: projection.collection, estimate, ingredients: projection.ingredients, dishes: projection.dishes, localized: projection.localized, tabular: true, sections });
  const usage = all(table).filter(n => n.getAttribute('data-original-amount') !== null && n.getAttribute('data-untranslated') !== null);
  assert.ok(usage.some(n => n.textContent === '一块'), 'the usage cell marks it too');
  assert.ok(all(table).some(n => n.getAttribute('data-original-amount') !== null && n.textContent === '3 г' && n.getAttribute('data-untranslated') === null));
  // The first column names the item; a name still in Chinese is marked there too (Sol review 3), a translated one is not.
  const toggles = all(table).filter(n => n.getAttribute('class') === 'tm-source-toggle').map(b => [b.textContent, all(b).some(n => n.getAttribute('data-untranslated') !== null)]);
  assert.deepEqual(toggles.sort(), [['Сіль', false], ['生姜', true]]);
  const zh = renderCandidates({ lang: 'zh', collection: projection.collection, estimate, ingredients: projection.ingredients, dishes: projection.dishes, localized: projection.localized });
  assert.equal(marked(zh).length, 0);
});

test('a purchase detail page marks the dish name, row name, original words, note, preparation and step still in Chinese', () => {
  const el = new NodeDouble('main');
  renderTeamDetails(el, { lang: 'en', projection, kind: 'dish', id: DISH, asset: async () => { throw new Error('no images in this test'); }, href: (kind, id) => `#/purchase/x/${kind}/${id}` });
  const texts = marked(el).map(n => n.textContent);
  for (const expected of ['姜汁菜心', '生姜', '一块', '切好后泡水', '切片', '菜心焯水']) assert.ok(texts.includes(expected), `${expected} is marked`);
  assert.ok(!texts.includes('3 g') && !texts.includes('Salt'), 'translated text is not marked');
});

test('copied texts say in words which recorded Chinese was not translated', () => {
  const list = applyShoppingDecision(createShoppingList('shop-2026-12-14-marks', { sourceRevision: 'b'.repeat(40), selection }, inputs, '2'),
    projection.collection.items.find(item => item.snapshotRefs?.includes(file(1)))?.ingredientRef ?? file(1), 'buy');
  const en = shoppingCopy(list, projection, 'en', estimate);
  assert.match(en, /生姜 \(not translated\) \[/);
  assert.match(en, /Original recipe quantity: 一块 \(not translated\)/);
  assert.match(en, /Original recipe quantity: 3 g · /, 'a translated amount carries no note');
  assert.match(en, /姜汁菜心 \(not translated\) \[/, 'dish names too');
  assert.match(shoppingCopy(list, projection, 'uk', estimate), /生姜 \(не перекладено\) \[/);
  assert.doesNotMatch(shoppingCopy(list, projection, 'zh', estimate), /not translated|не перекладено/);
  assert.match(supplierCopy(list, projection, 'en', estimate).text, /生姜 \(not translated\)/);
  assert.doesNotMatch(supplierCopy(list, projection, 'zh', estimate).text, /not translated/);
});
