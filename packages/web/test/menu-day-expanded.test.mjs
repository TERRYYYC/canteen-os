import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

// Use the Mac saved-plan reader, menu page and recipe dialog with in-memory HTTP responses.
const vite = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(vite.resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'menu-day-'));
after(() => rm(dir, { recursive: true, force: true }));
const bundle = await esbuild.build({
  stdin: {
    contents: `export {render} from './pages/menu';
      export {createPlanSelection} from './plan-selection';
      export {parseHash} from './router';
      export {ensureKitchenAccess} from './admin/local-access';
      export {clearToken} from './admin/token';`,
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_LOCAL_MODE: '1', VITE_WORKER_URL: 'https://menu-day.invalid' }) },
});
const file = join(dir, 'menu.mjs');
await writeFile(file, bundle.outputFiles[0].text);
const { render, createPlanSelection, parseHash, ensureKitchenAccess, clearToken } = await import(pathToFileURL(file));

const planId = 'week-a', commit = 'a'.repeat(40), date = '2026-12-22', next = '2026-12-23';
const plan = { schemaVersion: '3', name: { zh: '第 52 周计划' }, meals: [
  { date, mealType: 'dinner', dishRef: 'soup', plannedServings: 1, serviceWindow: '18:00-19:00' },
  { date, mealType: 'lunch', dishRef: 'soup', plannedServings: 2, serviceWindow: '12:00-13:00' },
  { date, mealType: 'breakfast', dishRef: 'rice' },
  { date, mealType: 'lunch', dishRef: 'stew', serviceWindow: '12:00-13:00' },
  { date: next, mealType: 'dinner', dishRef: 'noodles', serviceWindow: '17:00-18:00' },
] };
const dishes = Object.fromEntries(Object.entries({ soup: '豆腐汤', rice: '米粥', stew: '炖牛肉', noodles: '拌面' })
  .map(([id, zh]) => [id, { schemaVersion: '3', name: { zh }, components: [] }]));
globalThis.fetch = async raw => {
  const { pathname } = new URL(raw);
  if (pathname === '/local/capabilities') return Response.json({ canManageKitchen: true });
  if (pathname === '/source/plan/' + planId) return Response.json({ commit, blobSha: 'b'.repeat(40), content: plan });
  if (pathname === '/catalog') return Response.json({ commit, dishes, ingredients: {}, techniques: [], suppliers: [], translations: { machine: 0, human: 0, stale: 0 } });
  throw new Error('Unexpected request ' + pathname);
};
globalThis.document = {
  body: new Element('body'), createElement: tag => new Element(tag), createTextNode: text => new Element('', text),
  // Native focus falls back to the body when the focused dialog is removed.
  get activeElement() { return this.focused?.isConnected ? this.focused : this.body; },
  set activeElement(node) { this.focused = node; },
};
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.location = { hash: '', replace(hash) { this.hash = hash; } };

async function mount(t, lang = 'zh', mealType = 'dinner') {
  const session = new Map([['canteenos.token', 'T'.repeat(43)]]);
  globalThis.sessionStorage = { getItem: key => session.get(key) ?? null, removeItem: key => session.delete(key) };
  await ensureKitchenAccess();
  const el = new Element('main'), selection = createPlanSelection();
  document.body.append(el);
  t.after(() => { clearToken(); el.remove(); });
  selection.select(planId);
  selection.setTeamPlans({ revision: commit, plans: [{ id: planId, name: plan.name, pending: true }] });
  async function open(hash) {
    location.hash = hash;
    const route = parseHash(hash);
    assert.equal(route.page, 'menu');
    assert.equal(route.planId, planId);
    if (route.mealType) selection.selectSlot(route.rest.split('/')[0], route.mealType);
    await render(el, {
      lang, t: key => key, planId, route: route.page, rest: route.rest, refreshLocalPublication: async () => {},
      planSelection: { ...selection.snapshot(), selectSlot: selection.selectSlot }, publication: null,
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(el.querySelector('[data-saved-plan]'), el.textContent);
  }
  await open(selection.href('menu', date, { date, mealType }));
  return { el, open };
}
const groups = el => el.querySelectorAll('section[data-menu-meal]');
const indices = el => el.querySelectorAll('a.mr[data-recipe-index]').map(link => Number(link.getAttribute('data-recipe-index')));
function visible(node) {
  if (node.hidden) return '';
  if (node.tagName === 'DETAILS' && !node.open) return node.querySelector('summary')?.textContent ?? '';
  return node.text + node.children.map(visible).join('');
}

for (const [lang, titles] of Object.entries({
  zh: ['早餐', '午餐', '晚餐'], en: ['Breakfast', 'Lunch', 'Dinner'], uk: ['Сніданок', 'Обід', 'Вечеря'],
})) {
  test(`Mac menu opens the entire day in kitchen order even from a dinner link (${lang})`, async t => {
    const { el } = await mount(t, lang);
    assert.deepEqual(indices(el), [2, 1, 3, 0]);
    assert.deepEqual(groups(el).map(indices), [[2], [1, 3], [0]]);
    // The fixture's tag selector only accepts letters, so inspect H2 via tagName.
    const headings = groups(el).map(group => group.querySelectorAll('*').find(node => node.tagName === 'H2' && !node.hidden));
    titles.forEach((title, index) => assert.ok(headings[index]?.textContent.startsWith(title), title));
    assert.equal(el.querySelector('button[data-meal],a[data-meal]'), null);
  });
}

test('each service window appears once beside its meal heading, before the dishes', async t => {
  const { el } = await mount(t);
  const windows = /\d\d:\d\d-\d\d:\d\d/g;
  assert.deepEqual(visible(el).match(windows), ['12:00-13:00', '18:00-19:00']);
  assert.deepEqual(groups(el).map(group => visible(group).match(windows) ?? []), [[], ['12:00-13:00'], ['18:00-19:00']]);
  assert.match(visible(el), /午餐.*12:00-13:00.*豆腐汤.*晚餐.*18:00-19:00.*豆腐汤/);
});

test('the day lists each dish once per meal, retaining the same soup at lunch and dinner', async t => {
  const { el } = await mount(t);
  assert.deepEqual(visible(el).match(/豆腐汤|米粥|炖牛肉|拌面/g), ['米粥', '豆腐汤', '炖牛肉', '豆腐汤']);
});

test('a date link replaces all meal groups with just the meals on that day', async t => {
  const { el, open } = await mount(t);
  await open(el.querySelector(`a[data-date="${next}"]`).getAttribute('href'));
  assert.equal(el.querySelector('[aria-current="date"]').getAttribute('data-date'), next);
  assert.deepEqual(groups(el).map(group => group.getAttribute('data-menu-meal')), ['dinner']);
  assert.deepEqual(groups(el).map(indices), [[4]]);
  assert.match(visible(el), /拌面/);
  assert.doesNotMatch(visible(el), /米粥|豆腐汤|炖牛肉/);
});

test('lunch and dinner links to the same dish open their own saved meal rows', async t => {
  const { el, open } = await mount(t);
  for (const [index, mealType] of [[1, 'lunch'], [0, 'dinner']]) {
    const link = el.querySelector(`a.mr[data-recipe-index="${index}"]`);
    assert.ok(link, mealType);
    const hash = link.getAttribute('href');
    assert.deepEqual(parseHash(hash), { page: 'menu', rest: date + '/soup', planId, mealType });
    link.click();
    await open(hash);
    const dialog = el.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.deepEqual(dialog.querySelectorAll('[data-recipe-meal-index]').map(node => node.getAttribute('data-recipe-meal-index')), [String(index)]);
    await open(el.querySelector('[aria-current="date"]').getAttribute('href'));
  }
});

test('closing the dinner recipe restores focus to the dinner link, past the identical lunch dish', async t => {
  const { el, open } = await mount(t, 'zh', 'lunch');
  const previous = location.hash;
  globalThis.history = { back() { location.hash = previous; } };
  const dinner = el.querySelector('a.mr[data-recipe-index="0"]');
  assert.ok(dinner, 'the dinner link is available from the lunch URL');
  dinner.focus();
  dinner.click();
  await open(dinner.getAttribute('href'));
  const dialog = el.querySelector('[role="dialog"]');
  assert.ok(dialog);
  dialog.querySelector('button[aria-label="关闭原配方"]').click();
  assert.equal(parseHash(location.hash).rest, date);
  await open(location.hash);
  assert.equal(document.activeElement.getAttribute('data-recipe-index'), '0');
});

test('browser Back to the same day also returns to the dinner occurrence', async t => {
  const oldWindow = window;
  globalThis.window = new EventTarget();
  t.after(() => { globalThis.window = oldWindow; });
  const { el, open } = await mount(t, 'zh', 'lunch');
  const day = location.hash;
  const dinner = el.querySelector('a.mr[data-recipe-index="0"]');
  dinner.focus();
  dinner.click();
  await open(dinner.getAttribute('href'));
  location.hash = day;
  window.dispatchEvent(new Event('popstate'));
  await open(day);
  assert.equal(document.activeElement.getAttribute('data-recipe-index'), '0');
});
