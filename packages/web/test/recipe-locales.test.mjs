// ADR-0013 §3: same-version translation packs from publication to the prep list. Not browser/layout evidence.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm, readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { publishedFixture } from './published-fixture.mjs';
import { runBuild } from '../../../scripts/build-data.mjs';
import { localizeProjection, projectTeamMeals } from '../../core/dist/index.js';
import { recipeMaterializationFiles } from '../../worker/dist/knowledge-materialization.js';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..');
const require = createRequire(import.meta.url), esbuild = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')).href);
const temp = await mkdtemp(join(tmpdir(), 'recipe-locales-')); after(() => rm(temp, { recursive: true, force: true }));
async function load(contents, name, resolveDir = root) {
  const bundle = await esbuild.build({ stdin: { contents, resolveDir, loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'browser',
    loader: { '.css': 'empty' }, define: { 'import.meta.env.BASE_URL': '"/"' }, logLevel: 'silent' });
  const file = join(temp, `${name}.mjs`); await writeFile(file, bundle.outputFiles[0].text); return import(pathToFileURL(file).href);
}
const { createPublishedData } = await load("export * from './src/view-models/published';", 'reader');
// Minimal DOM transport, as in prep-list.test.mjs.
class NodeDouble {
  constructor(tag = '', text = '') { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.text = text; this.listeners = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(c) { if (typeof c === 'string') c = new NodeDouble('', c); this.children.push(c); return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(''); } set textContent(v) { this.children = []; this.text = String(v); }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
}
globalThis.document = { body: new NodeDouble('body'), createElement: t => new NodeDouble(t), createElementNS: (n, t) => new NodeDouble(t), createTextNode: t => new NodeDouble('', t) };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const all = n => [n, ...n.children.flatMap(all)];
// Every page module is bundled before any test is registered: the temporary directory is removed after the tests.
const { renderPrepList } = await load(await readFile(join(root, 'src/pages/prep-list.ts'), 'utf8'), 'prep-list', join(root, 'src/pages'));
const { createCatalogNames } = await load(await readFile(join(root, 'src/pages/catalog-names.ts'), 'utf8'), 'catalog-names', join(root, 'src/pages'));

// The lunch shape: a legacy KB revision frozen as v1, rows with recorded words and an original preparation.
const RECIPE = '7a1c0de5-0000-4000-8000-00000000c0de', ROW = n => `0b6e1d1e-1111-4111-8111-00000000000${n}`;
const detail = { id: RECIPE, version: 1, media: [], sourceRecords: [], recipe: { title: { zh: '汤咖喱' }, sources: [], assets: [],
  ingredients: [
    { id: ROW(1), name: { zh: '手枪腿' }, amount: { kind: 'text', raw: '100%（原片配方基准）' }, preparation: { zh: '将较厚肉部划开/展开，抓拌腌料后煎制' } },
    { id: ROW(2), name: { zh: '咖喱粉' }, amount: { kind: 'text', raw: '腌鸡0.5%；汤料另加3克' } },
    { id: ROW(3), name: { zh: '莲藕' }, amount: { kind: 'unknown' } },
  ], steps: [{ id: '0b6e1d1e-2222-4222-8222-000000000001', text: { zh: '鸡腿腌制后煎香' } }] } };
const { dishRef, files, snapshotHash } = await recipeMaterializationFiles(structuredClone(detail));
const pack = { schemaVersion: '1', dishRef, snapshotHash, recipeId: RECIPE, recipeVersion: 1, entries: [
  { path: '/name', source: '汤咖喱', en: 'Soup curry', uk: 'Суп-карі' },
  { path: '/components/0/name', source: '手枪腿', en: 'Chicken leg quarter', uk: 'Куряче стегно з гомілкою' },
  { path: '/components/0/originalAmount', source: '100%（原片配方基准）', en: '100% (base of the original recipe)', uk: '100% (основа оригінального рецепта)' },
  { path: '/components/0/originalPreparation', source: '将较厚肉部划开/展开，抓拌腌料后煎制', en: 'Cut open and flatten the thick part, toss with the marinade, then pan-fry', uk: 'Надрізати й розгорнути товсту частину, перемішати з маринадом і обсмажити' },
  { path: '/components/1/name', source: '咖喱粉', en: 'Curry powder', uk: 'Порошок карі' },
  { path: '/components/1/originalAmount', source: '腌鸡0.5%；汤料另加3克', en: '0.5% for marinating the chicken; another 3 g for the soup base', uk: '0,5% для маринування курки; ще 3 г до бульйону' },
  { path: '/steps/0/text', source: '鸡腿腌制后煎至金黄', en: 'This entry describes other text and must be dropped' },
] };
const plan = { schemaVersion: '3', name: { zh: '12 月 14 日' }, meals: [{ date: '2026-12-14', mealType: 'lunch', dishRef }] };

test('publishing carries only matching same-version entries and the reader shows them; frozen files are unchanged', async () => {
  const fixture = publishedFixture('normal'); after(() => fixture.cleanup());
  for (const file of files) { await mkdir(dirname(join(fixture.root, file.path)), { recursive: true }); await writeFile(join(fixture.root, file.path), file.text); }
  await mkdir(join(fixture.root, 'data/translations'), { recursive: true });
  await writeFile(join(fixture.root, `data/translations/${dishRef}.json`), JSON.stringify(pack));
  await writeFile(join(fixture.root, 'data/menu-plans/week-2026-51.json'), JSON.stringify(plan));
  const git = args => execFileSync('git', args, { cwd: fixture.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['add', 'data']); git(['-c', 'user.name=Locales fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Frozen lunch with pack']);
  const revision = git(['rev-parse', 'HEAD']);
  const built = runBuild({ root: fixture.root, commit: revision, target: 'team-meals', at: 'December 14, 2026 00:00:00 GMT', write: false });
  assert.equal(built.issues.some(issue => issue.kind === 'error'), false, JSON.stringify(built.issues));
  const sheet = built.sheets['week-2026-51'].teamMeals;
  assert.deepEqual(sheet.translations[dishRef].entries.map(e => e.path), pack.entries.slice(0, 6).map(e => e.path), 'the mismatched step entry is not published');
  assert.ok(sheet.issues.some(i => i.code === 'translation-mismatch' && i.dishRef === dishRef && i.dropped === 1));
  assert.equal(built.sheets['week-41'].teamMeals.translations, undefined, 'other plans carry no pack');
  assert.equal(JSON.stringify(sheet.dishes[dishRef].name), '{"zh":"汤咖喱"}', 'the frozen projection keeps its recorded text');
  // The publication manifest names the exact pack version (its Git blob); a later pack change does not reach it.
  const packBlob = git(['rev-parse', `${revision}:data/translations/${dishRef}.json`]);
  assert.deepEqual(built.build.translationPacks, { [dishRef]: packBlob });
  const changedPack = { ...pack, entries: pack.entries.map(e => e.path === '/name' ? { ...e, en: 'Japanese soup curry' } : e) };
  await writeFile(join(fixture.root, `data/translations/${dishRef}.json`), JSON.stringify(changedPack));
  git(['add', 'data']); git(['-c', 'user.name=Locales fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Newer pack']);
  const newer = runBuild({ root: fixture.root, commit: git(['rev-parse', 'HEAD']), target: 'team-meals', at: 'December 14, 2026 00:00:00 GMT', write: false });
  assert.notEqual(newer.build.translationPacks[dishRef], packBlob);
  assert.equal(newer.sheets['week-2026-51'].teamMeals.translations[dishRef].entries[0].en, 'Japanese soup curry');
  const again = runBuild({ root: fixture.root, commit: revision, target: 'team-meals', at: 'December 14, 2026 00:00:00 GMT', write: false });
  assert.deepEqual([again.build.translationPacks[dishRef], again.sheets['week-2026-51'].teamMeals.translations[dishRef].entries[0].en], [packBlob, 'Soup curry'], 'the older publication keeps its own pack');

  const manifest = { builtAt: '2026-12-14T00:00:00.000Z', commit: revision, plans: Object.keys(built.sheets).sort(), target: 'team-meals', projectionVersion: '1' };
  const served = { 'build.json': manifest, 'team-meals/week-2026-51.json': JSON.parse(JSON.stringify(sheet)) };
  const fetch = async input => { const path = new URL(input).pathname.replace(/^\/data\//, ''); return served[path] ? new Response(JSON.stringify(served[path]), { headers: { 'Content-Type': 'application/json' } }) : new Response('', { status: 404 }); };
  const reader = createPublishedData({ baseUrl: 'https://menu.example/data/', fetch });
  const publication = await reader.loadPublication();
  const view = await reader.loadPublishedTeamPlan(publication, 'week-2026-51');
  assert.deepEqual(view.projection.dishes[dishRef].name, { zh: '汤咖喱', en: 'Soup curry', uk: 'Суп-карі' });
  assert.equal(view.projection.localized[`${dishRef}/components/1/originalAmount`].uk, '0,5% для маринування курки; ще 3 г до бульйону');
  const group = view.projection.collection.items.find(item => item.snapshotRefs?.includes(`kbi-${RECIPE.replaceAll('-', '')}-v1-1`));
  assert.equal(view.projection.ingredients[group?.ingredientRef ?? `kbi-${RECIPE.replaceAll('-', '')}-v1-1`].name.en, 'Chicken leg quarter');

  // A tampered pack is left out without blocking the menu.
  served['team-meals/week-2026-51.json'] = { ...JSON.parse(JSON.stringify(sheet)), translations: { [dishRef]: { ...pack, extra: true } } };
  reader.clearCache();
  const plain = await reader.loadPublishedTeamPlan(await reader.loadPublication(), 'week-2026-51');
  assert.deepEqual(plain.projection.dishes[dishRef].name, { zh: '汤咖喱' });
});



test('the prep list shows the lunch in English and Ukrainian, keeps ids as keys and marks what is still Chinese', () => {
  const ingredients = Object.fromEntries(files.filter(f => f.path.startsWith('data/ingredients/')).map(f => [f.path.slice(17, -5), JSON.parse(f.text)]));
  const dish = JSON.parse(files.find(f => f.path === `data/dishes/${dishRef}.json`).text);
  const inputs = { menuPlans: { 'week-2026-51': plan }, dishes: { [dishRef]: dish }, ingredients, techniques: [] };
  const selection = [{ menuPlanRef: 'week-2026-51', date: '2026-12-14', mealType: 'lunch' }];
  const frozen = projectTeamMeals(inputs, { sourceRevision: 'a'.repeat(40), selection }, { identity: 'canonical' });
  const projection = localizeProjection(frozen, { [dishRef]: pack });
  const rows = [{ menuPlanRef: 'week-2026-51', mealIndex: 0, meal: plan.meals[0], dish: projection.dishes[dishRef] }];
  const render = (lang, p = projection) => renderPrepList({ lang, projection: p, rows: [{ ...rows[0], dish: p.dishes[dishRef] }], planId: 'week-2026-51', timing: 'all', ingredientHref: ref => `#/prep/${ref}`, now: () => new Date('2026-12-14T08:00:00Z') });
  const en = render('en'), text = en.textContent;
  for (const expected of ['Chicken leg quarter', '100% (base of the original recipe)', 'Original: Cut open and flatten the thick part', 'For Soup curry', 'Curry powder', '0.5% for marinating the chicken; another 3 g for the soup base']) assert.ok(text.includes(expected), expected);
  // The partner-language line (class prep-list-sub, lang zh-Hans) shows the recorded Chinese on purpose.
  const mainText = node => (node.getAttribute('class') ?? '').split(' ').includes('prep-list-sub') ? '' : node.text + node.children.map(mainText).join('');
  assert.doesNotMatch(mainText(en).replace(/莲藕/g, ''), /手枪腿|咖喱粉|原片配方|腌鸡|汤咖喱/, 'translated rows show no recorded Chinese beyond the partner line');
  assert.ok(all(en).some(n => n.getAttribute('class') === 'prep-list-sub' && n.getAttribute('lang') === 'zh-Hans' && n.textContent === '手枪腿'));
  const marked = all(en).filter(n => n.getAttribute('data-untranslated') !== null);
  assert.deepEqual(marked.map(n => n.textContent), ['莲藕'], 'only the untranslated ingredient is marked');
  assert.equal(marked[0].getAttribute('lang'), 'zh-Hans');
  const uk = render('uk').textContent;
  for (const expected of ['Куряче стегно з гомілкою', '100% (основа оригінального рецепта)', '0,5% для маринування курки; ще 3 г до бульйону', 'Страва: Суп-карі']) assert.ok(uk.includes(expected), expected);
  const keys = view => all(view).flatMap(n => n.getAttribute('data-prep-done') ?? []);
  assert.deepEqual(keys(render('en')), keys(render('zh', frozen)), 'prep-check keys do not depend on language or translations');
  assert.equal(all(render('zh')).some(n => n.getAttribute('data-untranslated') !== null), false, 'Chinese pages mark nothing');
});

test('a recorded cut size shows its same-version translation on the prep list and is marked while still Chinese', () => {
  const ingredients = Object.fromEntries(files.filter(f => f.path.startsWith('data/ingredients/')).map(f => [f.path.slice(17, -5), JSON.parse(f.text)]));
  const dish = JSON.parse(files.find(f => f.path === `data/dishes/${dishRef}.json`).text);
  dish.components[1].prep = { ...dish.components[1].prep, size: '两指宽' };
  const inputs = { menuPlans: { 'week-2026-51': plan }, dishes: { [dishRef]: dish }, ingredients, techniques: [] };
  const selection = [{ menuPlanRef: 'week-2026-51', date: '2026-12-14', mealType: 'lunch' }];
  const frozen = projectTeamMeals(inputs, { sourceRevision: 'a'.repeat(40), selection }, { identity: 'canonical' });
  const sized = { ...pack, entries: [...pack.entries, { path: '/components/1/prep/size', source: '两指宽', en: 'two fingers wide', uk: 'завширшки у два пальці' }] };
  const render = (lang, p) => renderPrepList({ lang, projection: p, rows: [{ menuPlanRef: 'week-2026-51', mealIndex: 0, meal: plan.meals[0], dish: p.dishes[dishRef] }], planId: 'week-2026-51', timing: 'all', ingredientHref: ref => `#/prep/${ref}`, now: () => new Date('2026-12-14T08:00:00Z') });
  const sizes = node => all(node).filter(n => n.getAttribute('data-prep-size') !== null);
  const translated = localizeProjection(frozen, { [dishRef]: sized });
  assert.deepEqual(sizes(render('en', translated)).map(n => n.textContent), ['two fingers wide']);
  assert.deepEqual(sizes(render('uk', translated)).map(n => n.textContent), ['завширшки у два пальці']);
  assert.deepEqual(sizes(render('zh', translated)).map(n => n.textContent), ['两指宽'], 'Chinese pages keep the recorded words');
  const untranslated = sizes(render('en', localizeProjection(frozen, { [dishRef]: pack })));
  assert.deepEqual(untranslated.map(n => [n.textContent, n.getAttribute('data-untranslated'), n.getAttribute('lang')]), [['两指宽', '', 'zh-Hans']], 'without a translation the size is shown as recorded and marked');
});

test('the plan editor reads frozen dish names from same-version packs only, once per catalog revision', async () => {
  const dish = JSON.parse(files.find(f => f.path === `data/dishes/${dishRef}.json`).text);
  const ingredients = Object.fromEntries(files.filter(f => f.path.startsWith('data/ingredients/')).map(f => [f.path.slice(17, -5), JSON.parse(f.text)]));
  const catalog = { commit: 'c'.repeat(40), dishes: { [dishRef]: dish, 'plain-dish': { name: { zh: '番茄炒蛋' } } }, ingredients };
  const calls = []; let repaints = 0;
  const api = { getTranslationPacks: async (revision, refs) => { calls.push([revision, refs]); return { [dishRef]: pack }; } };
  const names = createCatalogNames(api, () => repaints++);
  assert.deepEqual(names.name(dishRef, dish), { zh: '汤咖喱' });
  names.load(catalog); names.load(catalog);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, [['c'.repeat(40), [dishRef]]], 'only frozen KB dishes, once per revision');
  assert.equal(repaints, 1);
  assert.deepEqual(names.name(dishRef, dish), { zh: '汤咖喱', en: 'Soup curry', uk: 'Суп-карі' });
  const other = createCatalogNames({ getTranslationPacks: async () => ({ [dishRef]: { ...pack, snapshotHash: 'd'.repeat(64) } }) }, () => repaints++);
  other.load(catalog); await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(other.name(dishRef, dish), { zh: '汤咖喱' }, 'another snapshot changes nothing');
  const failing = createCatalogNames({ getTranslationPacks: async () => { throw new Error('offline'); } }, () => repaints++);
  failing.load(catalog); await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(failing.name(dishRef, dish), { zh: '汤咖喱' }, 'no translations, no error');
});
