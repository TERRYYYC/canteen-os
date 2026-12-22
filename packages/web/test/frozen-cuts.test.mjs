// Exercise the published reader and actual presenters with an isolated, in-memory menu.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild');
const temp = await mkdtemp(join(tmpdir(), 'frozen-cuts-'));
after(() => rm(temp, { recursive: true, force: true }));
const bundle = await esbuild.build({
  stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
    export { projectTeamMeals, estimateShoppingList } from '@canteenos/core';
    export { createPublishedData } from './view-models/published';
    export { renderPrepList } from './pages/prep-list';
    export { renderFrozenPrep, selectFrozenMealRows } from './pages/prep';
    export { renderMenuRecipe } from './pages/menu-recipe';
    export { render as renderDishes } from './pages/dishes';
  ` },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env.BASE_URL': '"/"', 'import.meta.env.VITE_WORKER_URL': '""' },
});
const file = join(temp, 'pages.mjs');
await writeFile(file, bundle.outputFiles[0].text);
const pages = await import(pathToFileURL(file).href);
globalThis.document = { body: new Element('body'), createElement: tag => new Element(tag),
  createElementNS: (_, tag) => new Element(tag), createTextNode: text => new Element('', text) };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.sessionStorage = globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const manifest = { builtAt: '2026-12-22T00:00:00Z', commit: 'a'.repeat(40), plans: ['week'], target: 'team-meals', projectionVersion: '1' };
const slot = { date: '2026-12-22', mealType: 'lunch' };
const selection = [{ ...slot, menuPlanRef: 'week' }];
function fixture() {
  const inputs = {
    menuPlans: { week: { schemaVersion: '3', meals: [{ ...slot, dishRef: 'salad', plannedServings: 12 }] } },
    ingredients: { cucumber: { schemaVersion: '3', name: { zh: '黄瓜', en: 'Cucumber', uk: 'Огірок' }, trackStock: false } },
    techniques: [{ id: 'small-cubes', kind: 'cut', name: { zh: '小丁', en: 'Small cubes', uk: 'Дрібні кубики' } }],
    dishes: { salad: { schemaVersion: '3', status: 'active', name: { zh: '黄瓜两吃', en: 'Cucumber salad', uk: 'Салат з огірків' },
      components: [
        { ingredientRef: 'cucumber', prepCut: { action: 'slice', sizeMm: 2.5, stage: 'after-cooking' },
          originalPreparation: { zh: '洗净', en: 'Wash', uk: 'Помити' }, prep: { techniqueRef: 'small-cubes', size: '8 mm' } },
        { ingredientRef: 'cucumber', prepCut: { action: 'segments', stage: 'chef-only' } },
        { ingredientRef: 'cucumber', prepCut: { action: 'chunks', sizeMm: 20 } },
      ], unknowns: [0, 1, 2].map(componentIndex => ({ kind: 'cut-size', componentIndex })) } },
  };
  return { ...pages.projectTeamMeals(inputs, { sourceRevision: manifest.commit, selection }),
    estimates: pages.estimateShoppingList(inputs, selection, manifest.builtAt), assets: [], issues: [] };
}

async function read(raw) {
  const data = pages.createPublishedData({ baseUrl: 'https://example.invalid/', fetch: async address => {
    const path = new URL(address).pathname;
    assert.ok(['/build.json', '/team-meals/week.json'].includes(path), path);
    return Response.json(path === '/build.json' ? manifest : raw);
  } });
  const publication = await data.loadPublication();
  const plan = await data.loadPublishedTeamPlan(publication, 'week');
  return { data, publication, plan };
}
const rejected = raw => assert.rejects(read(raw), { code: 'invalid_data', stage: 'projection', sourceRevision: manifest.commit });
const list = (projection, lang) => pages.renderPrepList({ lang, projection, rows: pages.selectFrozenMealRows({ mode: 'real', projection }),
  planId: 'week', timing: 'all', ingredientHref: () => '#/prep' });

test('published snapshots reject malformed, misplaced or non-v3 defaults before displaying a recipe', async () => {
  for (const value of [null, 'slice', [], {}, { action: 'unknown' }, { action: 'whole', sizeMm: 2 },
    { action: 'slice', sizeMm: '2' }, { action: 'slice', sizeMm: 0 }, { action: 'slice', sizeMm: 1.1234 },
    { action: 'slice', stage: 'morning' }, { action: 'slice', owner: 'helper' }]) {
    const raw = fixture();
    raw.dishes.salad.components[0].prepCut = value;
    await rejected(raw);
  }
  const nested = fixture(), row = nested.dishes.salad.components[0];
  row.prep.prepCut = row.prepCut;
  delete row.prepCut;
  await rejected(nested);
  const older = fixture();
  older.dishes.salad.schemaVersion = '2';
  await rejected(older);
  const entireDish = fixture();
  entireDish.dishes.salad.prepCut = { action: 'slice' };
  await rejected(entireDish);
});

test('a dish default cannot authorize a helper task for a chef-only or post-cooking row', async () => {
  const raw = fixture();
  raw.prepTasks = [{ owner: 'helper', mealIndex: 0, componentIndex: 2, dishRef: 'salad', ingredientRef: 'cucumber',
    action: 'chunks', quantity: { value: 3, unit: 'pcs' }, timing: 'morning' }];
  await read(raw);
  for (const index of [0, 1]) {
    raw.prepTasks[0].componentIndex = index;
    await rejected(raw);
  }
});

const expected = {
  zh: ['菜谱切法', '熟后再切 · 切片 · 厚 2.5 毫米', '仅主厨 · 切段', '切块 · 大小 20 毫米', '切多大没说', '洗净', '小丁', '用量未录'],
  en: ['Recipe cut', 'After cooking · Slice · Thickness 2.5 mm', 'Chef only · Cut into sections', 'Cut into chunks · Size 20 mm', 'Cut size is not said', 'Wash', 'Small cubes', 'Quantity not recorded'],
  uk: ['Нарізання за рецептом', 'Після приготування · Нарізати скибочками · Товщина 2,5 мм', 'Лише шеф-кухар · Нарізати відрізками', 'Нарізати шматками · Розмір 20 мм', 'Розмір нарізки — не сказано', 'Помити', 'Дрібні кубики', 'Кількість не записано'],
};
for (const [lang, [label, first, second, third, unknownSize, original, old, noQty]] of Object.entries(expected)) {
  test('the same three uses keep their own cut, stage, source and missing size across frozen views · ' + lang, async t => {
    const { data, publication, plan } = await read(fixture()), { projection } = plan;
    assert.ok(Object.isFrozen(projection.dishes.salad.components[0].prepCut));
    assert.equal(projection.prepTasks, undefined);
    const mount = () => { const el = new Element('main'); document.body.append(el); t.after(() => el.remove()); return el; };
    const prep = mount(), menu = mount(), dishes = mount();
    t.after(pages.renderFrozenPrep(prep, { mode: 'real', projection }, { lang, layout: 'cooking' }));
    t.after(pages.renderMenuRecipe(menu, { mode: 'real', projection }, { lang, localApp: true }));
    menu.querySelector('[data-menu-recipe-tab="ingredients"]').click();
    await pages.renderDishes(dishes, { lang, data, publication, planId: 'week', rest: 'salad', t: () => '…' });
    dishes.querySelector('.dishes-tab').click();
    const items = list(projection, lang).querySelectorAll('[data-prep-item]');
    for (const rows of [items, prep.querySelectorAll('[data-component-index]'), dishes.querySelectorAll('.dishes-row'), menu.querySelectorAll('[data-component-index]')]) {
      assert.equal(rows.length, 3);
      for (const [index, text] of [first, second, third].entries()) {
        const row = rows[index], line = row.querySelector('[data-recipe-cut]');
        assert.ok(line?.textContent.includes(label) && line.textContent.includes(text), row.textContent);
        assert.ok(row.textContent.includes(noQty), row.textContent);
        assert.doesNotMatch(row.textContent, /还没写怎么切|No cut written|Як нарізати — ще не записано/);
        assert.equal(row.textContent.includes(unknownSize), index === 1 && !row.querySelector('.menu-component-details'));
      }
      assert.ok(rows[0].textContent.includes(original) && rows[0].textContent.includes(old) && rows[0].textContent.includes('8 mm'));
    }
    assert.ok(menu.querySelector('.menu-component-details').querySelector('summary').textContent.includes(first));
    const partner = lang === 'zh' ? 'uk' : 'zh';
    assert.ok(items[0].querySelectorAll('.prep-list-sub').some(n => n.textContent.includes(expected[partner][1])));
    const previous = items[0].querySelectorAll('.prep-list-sub').find(n => n.textContent.includes(expected[partner][6]));
    assert.ok(previous?.textContent.includes(partner === 'zh' ? '原有技法' : 'Записана техніка'), 'distinguish the earlier cut in the partner language too');
    assert.equal(items[0].querySelector('[data-cut-shape="cubes"]'), null, 'old drawing must not override the new cut');
  });
}

test('an older dish without defaults keeps its technique, picture and missing-cut prompts', async () => {
  const raw = fixture();
  for (const row of raw.dishes.salad.components) delete row.prepCut;
  const root = list((await read(raw)).plan.projection, 'zh');
  assert.equal(root.querySelector('[data-recipe-cut]'), null);
  assert.ok(root.querySelector('[data-cut-shape="cubes"]'));
  assert.equal(root.textContent.split('还没写怎么切').length - 1, 2);
});
