import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

// Exercise the real plan editor and its save path. Only the DOM and network are stand-ins.
const vite = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(vite.resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'plan-meal-groups-'));
after(() => rm(dir, { recursive: true, force: true }));
const bundle = await esbuild.build({
  stdin: {
    contents: `export {createPlanRenderer} from './pages/admin/plan';
      export {createTeamMealsApi} from './api/team-meals';
      export {text} from './pages/team-ui';`,
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_WORKER_URL: '' }) },
});
const file = join(dir, 'plan.mjs');
await writeFile(file, bundle.outputFiles[0].text);
const { createPlanRenderer, createTeamMealsApi, text } = await import(pathToFileURL(file));

class Control extends Element {
  validity = { badInput: false };
  get open() { return this.getAttribute('open') !== null; }
  set open(value) { if (value) this.setAttribute('open', ''); else this.removeAttribute('open'); }
}
globalThis.HTMLElement = Element;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.location = { hash: '#/admin/plan/week-a' };
globalThis.document = {
  body: new Element('body'), createElement: tag => new Control(tag), createTextNode: value => new Element('', value),
};

// The two servings of soup have different slots. The second lunch dish stays after the first.
const date = '2026-12-22';
const plan = { schemaVersion: '3', meals: [
  { date, mealType: 'dinner', dishRef: 'soup', plannedServings: 1 },
  { date, mealType: 'lunch', dishRef: 'soup', plannedServings: 2, serviceWindow: '12:00-13:00' },
  { date, mealType: 'breakfast', dishRef: 'rice', plannedServings: 3 },
  { date, mealType: 'lunch', dishRef: 'stew' },
  { date: '2026-12-21', mealType: 'dinner', dishRef: 'rice', plannedServings: 5 },
] };
const dishes = Object.fromEntries(['soup', 'rice', 'stew'].map(ref =>
  [ref, { schemaVersion: '3', name: { en: ref }, components: [] }]));
const row = (page, index) => page.querySelector(`[data-meal-index="${index}"]`);
const indices = node => node.querySelectorAll('[data-meal-index]').map(el => Number(el.getAttribute('data-meal-index')));

async function mount(t, lang = 'en') {
  const writes = [];
  let commit = 'a'.repeat(40);
  const api = createTeamMealsApi('https://meal-groups.invalid', {
    mode: 'mock', token: () => 'test', identity: () => 1,
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (init.method === 'POST') {
        assert.equal(path, '/plan/week-a');
        writes.push(JSON.parse(init.body));
        commit = 'b'.repeat(40);
        return Response.json({ ok: true, commit, blobSha: 'after', unchanged: false, warnings: [] });
      }
      if (path === '/catalog') return Response.json({
        commit, dishes, ingredients: {}, techniques: [], suppliers: [], translations: { machine: 0, human: 0, stale: 0 },
      });
      return Response.json({ content: plan, commit, blobSha: 'before' });
    },
  });
  const el = new Element('main');
  document.body.replaceChildren(el);
  t.after(() => { api.dispose(); el.remove(); });
  await createPlanRenderer(api)(el, { lang, planId: 'week-a', route: 'admin', rest: 'week-a' }, 'week-a');
  return { el, writes };
}

test('plan lists dates chronologically, then breakfast, lunch and dinner in kitchen order', async t => {
  const { el } = await mount(t);
  assert.deepEqual(el.querySelectorAll('.tm-plan-group').map(indices), [[4], [2], [1, 3], [0]]);
  assert.ok(row(el, 1).textContent.includes(plan.meals[1].serviceWindow));
});

test('the main path stays visible while preview, shopping and version are under More', async t => {
  const { el } = await mount(t);
  const tools = el.querySelector('details.tm-plan-more');
  assert.ok(tools);
  assert.equal(tools.open, false);
  assert.ok(tools.querySelector('.tm-plan-secondary'));
  assert.ok(tools.querySelector('.tm-plan-purchase'));
  assert.ok(tools.querySelector('.tm-plan-version'));
  assert.equal(tools.querySelector('.tm-add-form,.tm-actions'), null);
  tools.open = true;
  tools.dispatchEvent({ type: 'toggle' });
  const input = row(el, 0).querySelector('input[type="number"]');
  input.value = '4';
  input.dispatchEvent({ type: 'input' });
  assert.equal(el.querySelector('details.tm-plan-more').open, true);
});

for (const lang of ['zh', 'en', 'uk']) {
  test(`visible date and meal headings identify each group in ${lang}`, async t => {
    const { el } = await mount(t, lang);
    let day;
    const slots = [];
    // This DOM fixture only recognises letters in tag selectors. Check H2 and H3 via tagName.
    for (const heading of el.querySelectorAll('*')) {
      if (!['H2', 'H3'].includes(heading.tagName) || heading.matches('.tm-plan-sr') || heading.hidden) continue;
      const found = heading.textContent.match(/\b(?:21|22)\b/);
      if (found) day = found[0];
      if (heading.tagName !== 'H3') continue;
      const meal = ['breakfast', 'lunch', 'dinner'].find(key => heading.textContent.includes(text(lang, key)));
      if (meal) slots.push([day, meal]);
    }
    assert.deepEqual(slots, [['21', 'dinner'], ['22', 'breakfast'], ['22', 'lunch'], ['22', 'dinner']]);
  });
}

test('editing dinner preserves the separate lunch, service window, blank and saved row order', async t => {
  const { el, writes } = await mount(t);
  const input = row(el, 0).querySelector('input[type="number"]');
  input.value = '7';
  input.dispatchEvent({ type: 'input' });
  assert.equal(row(el, 1).querySelector('input[type="number"]').value, '2');
  assert.equal(writes.length, 0);
  el.querySelector('.tm-actions').querySelector('button').click();
  await new Promise(resolve => setImmediate(resolve));
  const expected = structuredClone(plan);
  expected.meals[0].plannedServings = 7;
  assert.deepEqual(writes, [expected]);
});

test('deleting the edited dinner does not open the lunch that takes its storage index', async t => {
  const { el } = await mount(t);
  const edit = row(el, 0).querySelector('.tm-plan-edit');
  edit.open = true;
  edit.dispatchEvent({ type: 'toggle' });
  edit.querySelector('button').click();
  assert.equal(indices(el).length, plan.meals.length - 1);
  assert.equal(row(el, 0).querySelector('input[type="number"]').value, '2');
  assert.equal(el.querySelectorAll('.tm-plan-edit[open]').length, 0);
});
