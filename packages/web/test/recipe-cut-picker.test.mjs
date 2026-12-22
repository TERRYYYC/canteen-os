// Exercise the real Mac editor, authorization, history, wire payload and localized instructions.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild');
const dir = await mkdtemp(join(tmpdir(), 'recipe-cuts-'));
after(() => rm(dir, { recursive: true, force: true }));
const app = join(dir, 'editor.mjs');
const bundle = await esbuild.build({
  stdin: { contents: `
    export { render } from './pages/admin/knowledge';
    export { ensureKitchenAccess } from './admin/local-access';
    export * from './pages/prep-handoff';
    export { prepActions, prepActionHasSize } from '@canteenos/core';
  `, resolveDir: fileURLToPath(new URL('../src/', import.meta.url)) },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env.VITE_LOCAL_MODE': '"1"', 'import.meta.env.VITE_WORKER_URL': '"https://example.invalid"', 'import.meta.env.BASE_URL': '"/"' },
});
await writeFile(app, bundle.outputFiles[0].text);
const id = '10000000-0000-4000-8000-000000000001', a = '20000000-0000-4000-8000-000000000001', b = '20000000-0000-4000-8000-000000000002';
const fixture = () => ({
  title: { zh: '黄瓜两吃', uk: 'Огірки двома способами' },
  ingredients: [
    { id: a, name: { zh: '黄瓜', uk: 'Огірок' }, amount: { kind: 'unknown' }, preparation: { zh: '洗净', uk: 'Помити' } },
    { id: b, name: { zh: '黄瓜', uk: 'Огірок' }, amount: { kind: 'text', raw: '半根' }, prepCut: { action: 'segments', sizeMm: 30 } },
  ],
});
const type = (input, text) => { input.value = text; input.dispatchEvent({ type: 'input' }); };
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
let serial = 0;
async function open({ recipe = fixture(), chef = true, lang = 'zh', path = id, archived = false, kb } = {}) {
  const body = new Element('body'), root = new Element('main');
  body.append(root);
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  globalThis.window = { addEventListener() {}, removeEventListener() {}, confirm: () => true, setTimeout, clearTimeout };
  globalThis.location = { hash: '#/admin/knowledge' };
  globalThis.document = { body, createElement: tag => new Element(tag), createTextNode: text => new Element('', text) };
  globalThis.sessionStorage = { getItem: key => key === 'canteenos.token' ? 'T'.repeat(43) : null };
  const writes = [], versions = [null, recipe], network = { currentReads: 0 };
  globalThis.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const version = versions.length - 1;
    if (pathname === '/local/capabilities') return Response.json({ canManageKitchen: true, canAccessFavorites: chef, canAssignPrep: chef });
    if (pathname.endsWith('/recipes/' + id) && (init.method ?? 'GET') === 'GET') {
      network.currentReads++;
      await network.delay;
      if (network.offline) throw new TypeError('Offline');
    }
    if (kb) {
      const headers = new Headers(init.headers);
      headers.delete('Authorization');
      headers.set('host', '127.0.0.1:4390');
      headers.set('x-kb-client', 'web');
      const reply = await kb.inject({ method: init.method ?? 'GET', url: '/api/v1' + pathname.slice('/knowledge'.length) + new URL(url).search,
        headers: Object.fromEntries(headers), payload: init.body });
      return new Response(reply.body, { status: reply.statusCode, headers: reply.headers });
    }
    if (pathname.endsWith('/source-illustrations')) return Response.json({ recipeId: id, recipeVersion: version, illustrations: [], stepLinks: [] });
    if (pathname.endsWith('/adoption')) return Response.json({ recipeId: id, recipeVersion: version, origin: { originalRecipeVersion: 1 }, current: {} });
    if (pathname.endsWith('/classification')) return Response.json({ recipeId: id, version, rows: [] });
    if (/\/(?:techniques|ingredients)$/.test(pathname)) return Response.json({ items: [], nextCursor: null });
    if (init.method === 'PUT' || init.method === 'POST') {
      const payload = JSON.parse(init.body);
      writes.push({ payload, version: new Headers(init.headers).get('If-Match'), method: init.method });
      const saved = structuredClone(payload);
      for (const row of saved.ingredients) if (row.prepCut === null) delete row.prepCut;
      versions.push(saved);
      if (network.lostReply) throw new TypeError('Lost reply');
    }
    const n = Number(pathname.match(/\/revisions\/(\d+)$/)?.[1]) || versions.length - 1;
    return Response.json({ id, recipe: versions[n], version: n, createdAt: '2026-12-21', media: [], sourceRecords: [], archivedAt: archived ? '2026-12-22' : null },
      { headers: { etag: '"v' + n + '"' } });
  };
  const lib = await import(pathToFileURL(app).href + '?case=' + ++serial);
  await lib.ensureKitchenAccess();
  const mount = async (rest, locale) => { await lib.render(root, { lang: locale, planId: 'test-week' }, rest); await flush(); };
  await mount(path, lang);
  const find = (selector, index = 0) => {
    const node = root.querySelectorAll(selector)[index];
    assert.ok(node, 'Expected ' + selector + ' at ' + index);
    return node;
  };
  const click = (selector, index) => find(selector, index).click();
  const save = async () => { find('.kb-savebar').querySelector('button').click(); await flush(); };
  return { root, lib, writes, find, click, save, mount, versions, network };
}

test('select a cut for one of two identical ingredients, preview Ukrainian, reorder, then save a versioned edit', async () => {
  const { root, find, click, save, writes } = await open();
  assert.equal(root.querySelectorAll('[data-cut-toggle]').length, 2);
  assert.equal(root.querySelector('[data-recipe-cut-picker]'), null, 'no large palette per collapsed row');
  click('[data-cut-toggle]');
  assert.deepEqual(root.querySelectorAll('[data-cut-common]')[0].querySelectorAll('[data-cut-action]').map(el => el.getAttribute('data-cut-action')),
    ['slice', 'chunks', 'segments', 'dice', 'shred', 'strips', 'mince', 'whole']);
  click('[data-cut-action="slice"]');
  type(find('[data-cut-size]'), '2.5');
  click('[data-cut-stage="after-cooking"]');
  const preview = find('[data-cut-preview]');
  assert.equal(preview.getAttribute('lang'), 'uk');
  assert.match(preview.textContent, /Після приготування/);
  assert.match(preview.textContent, /скибочками.*Товщина 2,5 мм/);
  assert.equal(writes.length, 0);
  find('.kb-row-order').querySelector('[aria-label="下移"]').click();
  await save();
  const expected = fixture();
  expected.ingredients[0].prepCut = { action: 'slice', sizeMm: 2.5, stage: 'after-cooking' };
  expected.ingredients.reverse();
  assert.deepEqual(writes, [{ method: 'PUT', version: '"v1"', payload: expected }]);
  assert.match(find('[data-cut-toggle]', 1).textContent, /切片/);
});

test('read-only recipe history renders only the chosen revision, including Ukrainian stage and millimetres', async () => {
  const recipe = fixture();
  recipe.ingredients[1].prepCut.stage = 'chef-only';
  const { find, root } = await open({ recipe, path: id + '/revisions/1', lang: 'uk' });
  const label = find('[data-recipe-cut]').textContent;
  assert.match(label, /шеф-кухар/);
  assert.match(label, /відрізками.*Довжина 30 мм/);
  assert.doesNotMatch(label, /[\u3400-\u9fff]/);
  assert.equal(root.querySelectorAll('[data-recipe-cut]').length, 1);
  assert.equal(root.querySelector('[data-cut-toggle]'), null);
});

test('all core actions appear exactly once with translated names, suitable dimensions and no stale values', async () => {
  const { root, lib, find, click } = await open();
  click('[data-cut-toggle]', 1);
  const buttons = root.querySelectorAll('[data-cut-action]');
  assert.deepEqual(buttons.map(b => b.getAttribute('data-cut-action')).sort(), [...lib.prepActions].sort());
  for (const action of lib.prepActions) {
    assert.match(lib.actionText(action, 'zh'), /\p{Script=Han}/u);
    assert.match(lib.actionText(action, 'uk'), /\p{Script=Cyrillic}/u);
    assert.match(lib.actionText(action, 'en'), /[a-z]/i);
  }
  for (const [action, label] of [['rings', '厚'], ['diagonal-segments', '长'], ['fine-shred', '宽'], ['small-dice', '大小']]) {
    assert.equal(lib.sizeLabel(action, 'zh'), label);
  }
  click('[data-cut-action="thin-slice"]');
  assert.equal(find('[data-cut-size]').value, '', 'a length cannot silently become thickness');
  type(find('[data-cut-size]'), '2');
  click('[data-cut-action="whole"]');
  assert.equal(find('[data-cut-size]').disabled, true);
  assert.doesNotMatch(find('[data-cut-preview]').textContent, /мм/);
  click('[data-cut-action="chunks"]');
  assert.equal(find('[data-cut-size]').value, '');
});

test('bad dimensions never submit or lose their raw input on repaint, and explicit clearing sends null only on PUT', async () => {
  const { find, click, save, writes } = await open();
  click('[data-cut-toggle]', 1);
  for (const bad of ['0', '-1', '1.2222', '1000.1', '1,250', '1e2']) {
    type(find('[data-cut-size]'), bad);
    assert.equal(find('[data-cut-size]').getAttribute('aria-invalid'), 'true', bad);
    assert.equal(find('.kb-savebar').querySelector('button').disabled, true);
  }
  click('[lang="en"][aria-pressed]');
  assert.equal(find('[data-cut-size]').value, '1e2');
  click('[data-cut-clear]');
  await save();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].payload.ingredients[1].prepCut, null);
  assert.ok(!('prepCut' in writes[0].payload.ingredients[0]));
});

test('changing the source ingredient cannot silently retain a previous instruction', async () => {
  const { find, save, writes } = await open();
  type(find('.kb-ingredient-name', 1).querySelector('input'), '南瓜');
  assert.doesNotMatch(find('[data-cut-toggle]', 1).textContent, /切段/);
  await save();
  assert.equal(writes[0].payload.ingredients[1].prepCut, null);
  assert.deepEqual(writes[0].payload.ingredients[1].name, { zh: '南瓜', uk: 'Огірок' });
});

test('a new row cannot bind a cut before the ingredient has a name or after the name is erased', async () => {
  const { root, find, click, save, writes } = await open({ path: 'new' });
  type(find('.kb-edit-basics').querySelector('input[lang]'), '今日小炒');
  root.querySelectorAll('button').find(b => b.textContent === '＋ 添加食材或调料').click();
  const name = find('.kb-ingredient-name').querySelector('input');
  const toggle = find('[data-cut-toggle]');
  click('[data-cut-toggle]');
  assert.equal(root.querySelectorAll('[data-recipe-cut-picker]').length, 0);
  type(name, '  ');
  assert.equal(toggle.disabled, true);
  type(name, '白菜');
  assert.equal(toggle.disabled, false);
  click('[data-cut-toggle]');
  type(name, '');
  assert.equal(toggle.disabled, true);
  assert.equal(root.querySelectorAll('[data-recipe-cut-picker]').length, 0);
  type(name, '白菜');
  click('[data-cut-toggle]');
  click('[data-cut-action="slice"]');
  type(name, '牛肉');
  assert.equal(toggle.getAttribute('data-cut-state'), 'check');
  assert.doesNotMatch(toggle.textContent, /切片/);
  await save();
  assert.deepEqual(writes[0]?.payload.ingredients[0].name, { zh: '牛肉' });
  assert.ok(!('prepCut' in writes[0].payload.ingredients[0]));
});

for (const [lang, cut, original, size, note] of [
  ['zh', '菜谱切法 · 切段', '原方处理 · 切片', '原有规格 · 2 毫米', '原有备注 · 切丁'],
  ['en', 'Recipe cut · Cut into sections', 'Original preparation · Slice', 'Recorded size · 2 毫米', 'Recorded note · Dice'],
  ['uk', 'Нарізання за рецептом · Нарізати відрізками', 'Підготовка за рецептом · Нарізати скибочками',
   'Записаний розмір · 2 毫米', 'Записана примітка · Нарізати кубиками'],
]) test('saved cut and conflicting recorded instructions carry separate labels in ' + lang, async () => {
  const recipe = fixture();
  const legacy = {
    preparation: { zh: '切片', en: 'Slice', uk: 'Нарізати скибочками' },
    kitchenPrep: { size: '2 毫米', note: { zh: '切丁', en: 'Dice', uk: 'Нарізати кубиками' } },
  };
  for (const row of recipe.ingredients) Object.assign(row, legacy);
  const { find, mount, writes } = await open({ recipe, path: id + '/revisions/1', lang, archived: true });
  const detail = find('.kb-recipe-ingredient', 1);
  assert.ok(detail.querySelector('[data-recipe-cut]').textContent.startsWith(cut));
  assert.equal(detail.querySelector('[data-original-preparation]').textContent, original);
  assert.equal(detail.querySelector('[data-kitchen-size]').textContent, size);
  assert.equal(detail.querySelector('[data-kitchen-note]').textContent, note);
  if (lang !== 'zh') assert.ok(detail.querySelector('[data-kitchen-size]').querySelector('[data-untranslated]'));
  const source = find('.kb-recipe-ingredient', 0);
  assert.equal(source.querySelector('[data-recipe-cut]'), null);
  assert.equal(source.querySelector('[data-kitchen-note]').textContent, legacy.kitchenPrep.note[lang]);
  await mount(id, lang);
  for (const col of find('.kb-comparison').querySelectorAll('.kb-comparison-column')) {
    assert.ok(col.querySelector('[data-recipe-cut]').textContent.startsWith(cut));
    assert.deepEqual(col.querySelectorAll('[data-original-preparation]').map(el => el.textContent), [legacy.preparation[lang], original]);
  }
  assert.ok(find('.kb-ingredient-prep', 1).textContent.includes(cut));
  assert.equal(find('.kb-ingredient-prep', 1).querySelector('[data-original-preparation]')?.textContent, original);
  assert.equal(find('.kb-ingredient-prep', 1).querySelector('textarea'), null, 'archived instructions must wrap as plain text');
  assert.equal(writes.length, 0);
});

test('changing a cut never changes original words, quantity provenance or format 3 unknowns', async () => {
  const recipe = { recipeFormatVersion: '3', title: { zh: '黄瓜汤' }, unknowns: [{ ingredientRowId: a, kind: 'amount', text: '未说' }],
    ingredients: [{ id: a, name: { zh: '黄瓜' }, originalAmount: '一根', kitchenPrep: { size: '老做法', timing: 'morning' } }] };
  const { find, click, save, writes } = await open({ recipe, lang: 'uk' });
  click('[data-cut-toggle]');
  click('[data-cut-action="coarse-shred"]');
  type(find('[data-cut-size]'), '3,125');
  await save();
  assert.deepEqual(writes[0].payload, { ...recipe, ingredients: [{ ...recipe.ingredients[0], prepCut: { action: 'coarse-shred', sizeMm: 3.125 } }] });
});

test('a purchasing account gets no cut controls, normal authorized edits still work', async () => {
  const recipe = fixture();
  delete recipe.ingredients[1].prepCut;
  const { root, find, save, writes } = await open({ recipe, chef: false });
  assert.equal(root.querySelector('[data-cut-toggle],[data-recipe-cut-picker]'), null);
  type(find('.kb-edit-basics').querySelector('input[lang]'), '凉拌黄瓜');
  await save();
  assert.deepEqual(writes[0].payload, { ...recipe, title: { ...recipe.title, zh: '凉拌黄瓜' } });
});

test('the editor and saved revision never suggest helper work for a chef-only or post-cooking cut', async () => {
  const { find, click, save, mount } = await open();
  const owner = () => find('.kb-ingredient-name', 1).querySelector('[data-kitchen-owner]').getAttribute('data-kitchen-owner');
  assert.equal(owner(), 'helper');
  click('[data-cut-toggle]', 1);
  click('[data-cut-stage="after-cooking"]');
  await flush();
  assert.equal(owner(), 'ask');
  click('[data-cut-stage="chef-only"]');
  await flush();
  assert.equal(owner(), 'chef');
  await save();
  await mount(id + '/revisions/2', 'uk');
  assert.equal(find('.kb-recipe-ingredient', 1).querySelector('[data-kitchen-owner]').getAttribute('data-kitchen-owner'), 'chef');
});

test('archived and original comparison rows keep the exact saved cuts visible without a picker', async () => {
  const { find, root } = await open({ archived: true });
  assert.equal(root.querySelector('[data-cut-toggle]'), null);
  assert.match(find('.kb-ingredient-prep', 1).textContent, /切段.*长 30 毫米/);
  assert.deepEqual(find('.kb-comparison').querySelectorAll('[data-recipe-cut]').map(node => node.textContent), ['切段 · 长 30 毫米', '切段 · 长 30 毫米']);
});

test('choosing a less common cut reveals the preview without scrolling through every other button', async () => {
  const { find, click } = await open();
  click('[data-cut-toggle]');
  const details = find('[data-cut-more]');
  details.open = true;
  click('[data-cut-action="half-rings"]');
  assert.equal(details.open, false);
  assert.match(details.querySelector('summary').textContent, /半圈/);
  assert.match(find('[data-cut-preview]').textContent, /півкільцями/);
});

test('clearing a never-saved choice sends no null on creation and a subsequent standard change drops a saved cut', async () => {
  const { find, click, save, root, writes } = await open({ path: 'new' });
  type(find('.kb-edit-basics').querySelector('input[lang]'), '洋葱汤');
  root.querySelectorAll('button').find(b => b.textContent === '＋ 添加食材或调料').click();
  type(find('.kb-ingredient-name').querySelector('input'), '洋葱');
  click('[data-cut-toggle]');
  click('[data-cut-action="slice"]');
  click('[data-cut-clear]');
  await save();
  assert.equal(writes[0].method, 'POST');
  assert.ok(!('prepCut' in writes[0].payload.ingredients[0]));
  click('[data-cut-toggle]');
  click('[data-cut-action="dice"]');
  await save();
  const binding = root.querySelectorAll('label').find(item => item.children[0]?.textContent === '对应的标准食材').querySelector('select');
  binding.value = b; binding.dispatchEvent({ type: 'change' });
  await save();
  assert.equal(writes[2].payload.ingredients[0].prepCut, null);
});

function oldCanteenRecipe(servings) {
  return { recipeFormatVersion: '3', ...(servings === undefined ? {} : { baseServings: servings }), title: { zh: '旧版洋葱' },
    ingredients: [{ id: a, name: { zh: '洋葱' }, qty: { value: '35.50', unit: 'g' },
      qtySource: { kind: 'measured', by: '工程测试', date: '2026-12-22' } }] };
}
for (const servings of [undefined, 4]) test('a cut-only save preserves an existing net quantity and ' + (servings ?? 'unknown') + ' servings', async () => {
  const recipe = oldCanteenRecipe(servings);
  const { click, save, writes } = await open({ recipe });
  click('[data-cut-toggle]');
  click('[data-cut-action="rings"]');
  await save();
  assert.deepEqual(writes[0]?.payload, { ...recipe, ingredients: [{ ...recipe.ingredients[0], prepCut: { action: 'rings' } }] });
});
test('an unrelated change alongside a cut still needs the prior serving count resolved', async () => {
  const { click, find, save, writes } = await open({ recipe: oldCanteenRecipe(4) });
  click('[data-cut-toggle]');
  click('[data-cut-action="dice"]');
  type(find('.kb-edit-basics').querySelector('input[lang]'), '另一个标题');
  await save();
  assert.equal(writes.length, 0);
  assert.match(find('[role="alert"]').textContent, /4 份/);
});

const companion = process.env.KB_SOURCE_ROOT;
test('Mac editor and isolated SQLite keep an old serving count, exact history and a deliberate withdrawal', { skip: !companion }, async t => {
  const { buildApp } = await import(pathToFileURL(join(companion, 'apps/api/app.mjs')));
  const dataDir = await mkdtemp(join(tmpdir(), 'recipe-cut-roundtrip-'));
  const kb = await buildApp({ dataDir });
  t.after(async () => { await kb.close(); await rm(dataDir, { recursive: true, force: true }); });
  const headers = { host: '127.0.0.1:4390', 'x-kb-client': 'web', 'idempotency-key': webcrypto.randomUUID() };
  const first = await kb.inject({ method: 'POST', url: '/api/v1/recipes', payload: oldCanteenRecipe(4), headers });
  assert.equal(first.statusCode, 201, first.body);
  const { id: path, recipe } = first.json();
  const read = async version => (await kb.inject({ method: 'GET', url: '/api/v1/recipes/' + path + '/revisions/' + version, headers })).json().recipe;
  const editor = await open({ path, kb });
  editor.click('[data-cut-toggle]');
  editor.click('[data-cut-action="half-rings"]');
  type(editor.find('[data-cut-size]'), '1.25');
  await editor.save();
  const second = { ...recipe, ingredients: [{ ...recipe.ingredients[0], prepCut: { action: 'half-rings', sizeMm: 1.25 } }] };
  assert.deepEqual(await read(2), second);
  const reopened = await open({ path, kb, lang: 'uk' });
  assert.match(reopened.find('[data-cut-toggle]').textContent, /Півкільця.*1,25/);
  reopened.click('[data-cut-toggle]');
  reopened.click('[data-cut-clear]');
  await reopened.save();
  assert.deepEqual(await read(3), recipe);
  assert.deepEqual(await read(2), second);
  assert.deepEqual(await read(1), recipe);
});

test('on a clean return, show cuts saved from a separate prep view and save against that newer ETag', async () => {
  const { versions, mount, click, find, save, writes } = await open();
  const updated = fixture();
  updated.ingredients[0].prepCut = { action: 'shred', sizeMm: 3 };
  versions.push(updated);
  await mount(id, 'zh');
  assert.match(find('[data-cut-toggle]').textContent, /切丝.*3/);
  click('[data-cut-toggle]');
  click('[data-cut-action="slice"]');
  await save();
  assert.equal(writes[0].version, '"v2"');
});
test('a user edit made during a return read cannot be replaced by the response', async () => {
  const { versions, mount, click, find, network } = await open();
  const updated = fixture();
  updated.ingredients[0].prepCut = { action: 'shred', sizeMm: 3 };
  versions.push(updated);
  let release;
  network.delay = new Promise(resolve => { release = resolve; });
  await mount(id, 'zh');
  assert.equal(network.currentReads, 2);
  click('[data-cut-toggle]');
  click('[data-cut-action="chunks"]');
  release();
  await flush();
  assert.match(find('[data-cut-toggle]').textContent, /切块/);
  await mount(id, 'en');
  assert.equal(network.currentReads, 2, 'dirty input stays on the exact saved revision');
  assert.match(find('[data-cut-toggle]').textContent, /Chunks/);
});
test('an offline return keeps the saved version and a lost reply does not discard the original attempt', async () => {
  const { network, mount, click, find, save, writes } = await open();
  network.offline = true;
  await mount(id, 'zh');
  assert.equal(network.currentReads, 2);
  assert.match(find('[data-cut-toggle]', 1).textContent, /切段/);
  network.offline = false;
  network.lostReply = true;
  click('[data-cut-toggle]');
  click('[data-cut-action="dice"]');
  await save();
  await mount(id, 'en');
  assert.equal(network.currentReads, 2);
  assert.equal(find('.kb-savebar').querySelector('button').textContent, 'Check save result');
  assert.match(find('[data-cut-toggle]').textContent, /Cubes/);
  assert.equal(writes.length, 1);
});
test('adding a missing primary-language translation in multiple keystrokes does not replace the original ingredient', async () => {
  const recipe = fixture();
  recipe.ingredients[1].name = { uk: 'Огірок' };
  const { find, save, writes } = await open({ recipe });
  const input = find('.kb-ingredient-name', 1).querySelector('input');
  type(input, '黄');
  type(input, '黄瓜');
  await save();
  assert.deepEqual(writes[0].payload.ingredients[1].prepCut, recipe.ingredients[1].prepCut);
});
