// Render the production plan editor. Only the DOM and transports are fixtures.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const vite = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(vite.resolve('esbuild')));
const bundle = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/pages/admin/plan.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env.VITE_WORKER_URL': '""', 'import.meta.env.BASE_URL': '"/"' },
});
const dir = await mkdtemp(join(tmpdir(), 'plan-destination-'));
after(() => rm(dir, { recursive: true, force: true }));
const entry = join(dir, 'page.mjs');
await writeFile(entry, bundle.outputFiles[0].text);
const { createPlanRenderer } = await import(pathToFileURL(entry));

class PlanElement extends Element {
  get firstChild() { return this.children[0] ?? null; }
}
const recipeId = '11111111-1111-4111-8111-111111111111';
const fixed = 'kb-' + recipeId.replaceAll('-', '') + '-v1';
const meals = [
  { date: '2026-10-05', mealType: 'lunch', dishRef: 'soup', plannedServings: 3 },
  { date: '2026-10-06', mealType: 'dinner', dishRef: 'soup' },
];

async function setup(t, waitForCheck) {
  const body = new PlanElement('body');
  const globals = {
    document: { body, createElement: tag => new PlanElement(tag), createTextNode: s => new PlanElement('', s) },
    HTMLElement: PlanElement, MutationObserver: class { observe() {} disconnect() {} },
    window: { addEventListener() {} }, location: { hash: '#/admin/plan/week-a' },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    globalThis[key] = value;
  }
  const written = [], commit = 'a'.repeat(40);
  const api = {
    mode: 'mock', sessionKey: () => 1, peekSessionKey: () => 1,
    getPlan: async () => ({ content: { schemaVersion: '3', meals: structuredClone(meals) }, commit, blobSha: 'before' }),
    getCatalog: async ({ revision }) => ({
      commit: revision, ingredients: {}, techniques: [], suppliers: [], translations: {},
      dishes: {
        soup: { name: { en: 'Soup' } }, stew: { name: { en: 'Stew' } },
        [fixed]: { name: { en: 'Eggs' }, provenance: { source: 'knowledge', recipeId, recipeVersion: 1 } },
      },
    }),
    async savePlan(id, plan) {
      written.push(structuredClone(plan.meals));
      return { commit: 'b'.repeat(40), blobSha: 'after', unchanged: false, warnings: [] };
    },
  };
  const knowledge = () => ({
    async request(path) {
      if (!path.endsWith('/adoption')) return { data: { items: [], nextCursor: null } };
      await waitForCheck();
      return { data: { recipeId, recipeVersion: 1, current: { archived: false } } };
    },
  });
  const render = createPlanRenderer(api, waitForCheck ? knowledge : undefined);
  const mount = async lang => {
    const page = new PlanElement('main');
    body.replaceChildren(page);
    await render(page, { lang, planId: 'week-a', refreshLocalPublication: async () => {} }, 'week-a');
    await tick();
  };
  await mount('en');
  const find = selector => {
    const node = body.querySelector(selector);
    assert.ok(node, 'Missing ' + selector);
    return node;
  };
  const field = key => find('[data-focus="' + key + '"]');
  const meal = key => find('[data-add-meal="' + key + '"]');
  const destination = () => body.querySelectorAll('[data-add-meal][aria-pressed="true"]').map(n => n.getAttribute('data-add-meal'));
  const choose = dish => {
    const select = field('add-dish');
    select.value = dish;
    select.dispatchEvent({ type: 'change' });
  };
  const submit = () => {
    assert.equal(find('button[type="submit"]').disabled, false);
    find('form').dispatchEvent({ type: 'submit', preventDefault() {} });
  };
  const save = async () => {
    const button = find('.tm-actions').querySelector('button');
    assert.equal(button.disabled, false);
    button.click();
    await tick();
  };
  return { body, mount, find, field, meal, destination, choose, submit, save, written, render };
}

test('switching the Add meal alone leaves the saved menu and publish links available', async t => {
  const f = await setup(t);
  const links = () => f.body.querySelectorAll('a[href]').map(a => a.getAttribute('href'))
    .filter(href => href.startsWith('#/menu') || href.startsWith('#/admin/publish')).sort();
  const before = links();
  assert.ok(before.some(href => href.startsWith('#/menu')));
  assert.ok(before.some(href => href.startsWith('#/admin/publish')));
  for (const key of ['breakfast', 'dinner', 'lunch']) {
    assert.equal(f.meal(key).getAttribute('type'), 'button');
    f.meal(key).click();
    assert.deepEqual(f.destination(), [key]);
    assert.match(f.find('button[type="submit"]').textContent, new RegExp(key, 'i'));
    assert.equal(f.render.readAuxiliary('week-a').dirty, false);
    assert.deepEqual(links(), before);
  }
  assert.equal(f.written.length, 0);
});

test('Add from another day’s dinner targets that exact group and survives a language change', async t => {
  const f = await setup(t);
  f.find('[data-add-to="2026-10-06|dinner"]').click();
  assert.equal(f.field('add-date').value, '2026-10-06');
  assert.deepEqual(f.destination(), ['dinner']);
  f.choose('stew');
  await f.mount('zh');
  assert.equal(f.field('add-dish').value, 'stew');
  assert.match(f.find('button[type="submit"]').textContent, /晚餐/);
  f.submit();
  assert.equal(f.written.length, 0);
  await f.save();
  assert.deepEqual(f.written, [[...meals, { date: '2026-10-06', mealType: 'dinner', dishRef: 'stew', plannedServings: 1 }]]);
});

test('a meal shortcut folds long filters without dropping a pending choice', async t => {
  const f = await setup(t);
  f.field('toggle-filters').click();
  const search = f.field('add-search');
  search.value = 'stew';
  search.dispatchEvent({ type: 'input' });
  f.choose('stew');
  f.find('[data-add-to="2026-10-06|dinner"]').click();
  assert.equal(f.field('toggle-filters').getAttribute('aria-expanded'), 'false');
  assert.equal(f.field('add-search').value, 'stew');
  assert.equal(f.field('add-dish').value, 'stew');
  assert.equal(document.activeElement, f.field('add-dish'));
  assert.equal(f.written.length, 0);
});

test('repeating a dish by date does not carry the last applied dish into another meal', async t => {
  const f = await setup(t);
  f.choose('stew');
  f.submit();
  await f.save();
  const date = f.field('add-date');
  date.value = '2026-10-06';
  date.dispatchEvent({ type: 'input' });
  assert.equal(f.field('add-dish').value, 'stew', 'can schedule the same dish on another day');
  assert.equal(f.render.readAuxiliary('week-a').dirty, true);
  f.meal('dinner').click();
  assert.equal(f.field('add-date').value, '2026-10-06');
  assert.equal(f.field('add-dish').value, '');
  assert.equal(f.render.readAuxiliary('week-a').dirty, false);
  assert.equal(f.written.length, 1);
});

test('an empty quick-add follows the next day chosen in the calendar', async t => {
  const f = await setup(t);
  f.find('[data-add-to="2026-10-06|dinner"]').click();
  f.find('button[aria-label="2026-10-05"]').click();
  assert.equal(f.field('add-date').value, '2026-10-05');
  assert.deepEqual(f.destination(), ['dinner']);
  f.choose('stew');
  f.submit();
  await f.save();
  assert.deepEqual(f.written, [[...meals, { date: '2026-10-05', mealType: 'dinner', dishRef: 'stew', plannedServings: 1 }]]);
});

test('explicitly reselecting the last dish is a fresh choice that can follow a different meal', async t => {
  const f = await setup(t);
  f.choose('stew');
  f.submit();
  f.choose('soup');
  f.choose('stew');
  f.meal('dinner').click();
  assert.equal(f.field('add-dish').value, 'stew');
  f.submit();
  await f.save();
  assert.deepEqual(f.written[0].slice(-2).map(m => [m.mealType, m.dishRef]), [['lunch', 'stew'], ['dinner', 'stew']]);
});

test('switching to another meal after saving does not re-select a dish already added', async t => {
  const f = await setup(t);
  f.choose('stew');
  f.submit();
  await f.save();
  f.meal('dinner').click();
  assert.equal(f.render.readAuxiliary('week-a').dirty, false);
  assert.equal(f.field('add-dish').value, '');
  assert.ok(f.find('button[type="submit"]').disabled);
  assert.ok(f.body.querySelectorAll('a[href]').some(a => a.getAttribute('href').startsWith('#/admin/publish')));
  f.choose('soup');
  f.find('[data-add-to="2026-10-06|dinner"]').click();
  assert.equal(f.field('add-dish').value, 'soup', 'keep an unapplied selection');
  assert.equal(f.render.readAuxiliary('week-a').dirty, true);
  assert.equal(f.written.length, 1);
});

test('the Add destination cannot change while a fixed dish is being checked', async t => {
  let release;
  const check = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  let checking = false;
  const f = await setup(t, () => { checking = true; return check; });
  f.choose(fixed);
  f.submit();
  await tick();
  assert.ok(checking, 'the archive check started');
  assert.equal(f.field('add-date').disabled, true, 'the date is locked until the check finishes');
  assert.equal(f.meal('dinner').disabled, true);
  f.meal('dinner').click();
  f.find('[data-add-to="2026-10-06|dinner"]').click();
  f.find('button[aria-label="2026-10-06"]').click();
  assert.equal(f.field('add-date').value, '2026-10-05');
  assert.deepEqual(f.destination(), ['lunch']);
  release();
  await tick();
  assert.equal(f.field('add-date').disabled, false);
  assert.equal(f.meal('dinner').disabled, false);
  await f.save();
  assert.deepEqual(f.written, [[...meals, { date: '2026-10-05', mealType: 'lunch', dishRef: fixed, plannedServings: 1 }]]);
});
