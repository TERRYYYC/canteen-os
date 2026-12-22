// Mount the real knowledge page and use the authenticated transport against an in-memory fixture.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const requireVite = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(requireVite.resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'dish-tag-library-'));
after(() => rm(dir, { recursive: true, force: true }));
const bundle = await esbuild.build({
  stdin: { contents: `export {render} from './pages/admin/knowledge';
    export {ensureKitchenAccess} from './admin/local-access';
    export {clearToken} from './admin/token';
    export {inspectReloadSafety} from './view-models/reload-safety';`, resolveDir: fileURLToPath(new URL('../src', import.meta.url)) },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env.VITE_LOCAL_MODE': 'globalThis.localMode', 'import.meta.env.VITE_WORKER_URL': '"https://fixture.invalid"' },
});
const entry = join(dir, 'library.mjs');
await writeFile(entry, bundle.outputFiles[0].text);

const saved = {
  kind: 'recipe', id: '10000000-0000-4000-8000-000000000001', version: 3, revision: 0, origin: 'suggested',
  title: { zh: '南瓜', en: 'Pumpkin' }, translatedTitle: { uk: 'Гарбуз' },
  tags: { cuisine: 'unknown', heat: 'none', category: 'soup', methods: ['boil'] },
};
const draft = {
  kind: 'candidate', id: '10000000-0000-4000-8000-000000000002', version: 'a'.repeat(64), revision: 2, origin: 'curated',
  title: { zh: '南瓜' }, translatedTitle: { en: 'Pumpkin', uk: 'Гарбуз із перцем' },
  tags: { cuisine: 'sichuan', heat: 'spicy', category: 'hot', methods: ['stir_fry'] },
};
const cursor = 'b'.repeat(64) + '_1';
const path = '/knowledge/kitchen/dish-tags';
const json = (body, status = 200) => Response.json(body, { status });
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function choose(control, value) {
  assert.ok(control);
  if (control.tagName === 'SELECT') assert(control.querySelectorAll('option').some(o => o.value === value), value);
  control.value = value;
  control.dispatchEvent({ type: control.tagName === 'INPUT' ? 'input' : 'change' });
}
async function click(host, name) {
  const action = host.querySelectorAll('button').find(b => b.textContent === name);
  assert.ok(action && !action.disabled, 'available action ' + name);
  action.click();
  await flush();
}

let serial = 0;
async function setup({ chef = true, local = true, intercept = () => {}, dishes = [saved, draft] } = {}) {
  const body = new Element('body'), root = new Element('main'), calls = [], events = {};
  body.append(root);
  const session = new Map([['canteenos.token', 't'.repeat(43)]]);
  globalThis.localMode = local ? '1' : '0';
  globalThis.sessionStorage = { getItem: key => session.get(key) ?? null, removeItem: key => session.delete(key) };
  globalThis.window = { addEventListener(name, handler) { (events[name] ??= []).push(handler); } };
  globalThis.location = { hash: '#/admin/knowledge' };
  globalThis.document = { body, createElement: tag => new Element(tag), createTextNode: text => new Element('', text) };
  globalThis.fetch = async (raw, init) => {
    const url = new URL(raw);
    calls.push({ url, init });
    const response = await intercept(url, init);
    if (response) return response;
    if (url.pathname.endsWith('/local/capabilities')) return json({ canManageKitchen: true, canAccessFavorites: chef });
    if (url.pathname === '/knowledge/recipes') return json({ items: [{ id: saved.id, version: 3, title: saved.title, tags: ['手写'] }], nextCursor: null });
    if (url.pathname.endsWith('/favorites/items')) return json({ items: [], nextCursor: null });
    if (url.pathname === path && !init.body) {
      const next = url.searchParams.get('cursor');
      return json({ total: dishes.length, items: next ? dishes.slice(1) : dishes.slice(0, 1),
        nextCursor: !next && dishes.length > 1 ? cursor : null });
    }
    return json({ error: { message: 'unexpected' } }, 404);
  };
  const app = await import(pathToFileURL(entry).href + '?' + ++serial);
  async function mount(lang = 'zh') {
    await app.ensureKitchenAccess();
    await app.render(root, { lang }, '');
    await flush();
  }
  const panel = () => root.querySelector('.kb-dish-tags');
  async function toggle(open = true) {
    assert.ok(panel(), 'the recipe library offers a dish tag panel');
    panel().open = open;
    panel().dispatchEvent({ type: 'toggle' });
    await flush();
  }
  const rows = () => panel().querySelectorAll('.kb-tag-result');
  const editor = () => panel().querySelector('.kb-tag-editor');
  const writes = () => calls.filter(c => c.init.method === 'PUT');
  await mount();
  return { root, app, events, calls, mount, panel, toggle, rows, editor, writes };
}

test('lazy full-library search combines four dimensions, translated names and pending recipes independently of free tags', async () => {
  const h = await setup();
  assert(h.root.querySelector('.kb-ingredient-index'));
  assert.match(h.root.textContent, /手写/);
  assert.equal(h.calls.some(c => c.url.pathname === path), false);
  await h.toggle();
  assert.match(h.panel().querySelector('summary').textContent, /按标签选菜/);
  assert.deepEqual(h.calls.filter(c => c.url.pathname === path).map(c => c.url.searchParams.get('cursor')), [null, cursor]);
  assert.equal(h.rows().length, 2);
  assert.match(h.rows()[0].textContent, /已入库.*建议/);
  assert.match(h.rows()[1].textContent, /待整理.*建议/);
  assert.doesNotMatch(h.panel().textContent, /PRIVATE|10000000-|aaaaaaaa|https?:/);
  const filters = () => h.panel().querySelectorAll('select');
  assert.equal(filters().length, 4);
  for (const [i, value] of ['sichuan', 'spicy', 'hot', 'stir_fry'].entries()) choose(filters()[i], value);
  assert.equal(h.rows().length, 1);
  assert.match(h.rows()[0].textContent, /待整理/);
  assert.deepEqual(filters()[1].querySelectorAll('option').map(o => o.value), ['', 'spicy']);
  choose(h.panel().querySelector('input[type="search"]'), 'apple');
  assert.equal(h.rows().length, 0);
  choose(h.panel().querySelector('input[type="search"]'), '');
  await click(h.panel(), '清除筛选');
  assert.equal(h.rows().length, 2);
  choose(h.panel().querySelector('input[type="search"]'), '  ПЕРЦЕМ ');
  assert.equal(h.rows().length, 1);
  assert.match(h.rows()[0].textContent, /待整理/);
  assert.equal(h.root.querySelector('input[aria-label="已入库标签"]').value, '');
  assert.equal(h.calls.filter(c => c.url.pathname === path).length, 2);
  assert.equal(h.writes().length, 0);
});

test('Mac buyer never receives the tag panel or its catalog', async () => {
  const h = await setup({ chef: false });
  assert.equal(h.panel(), null);
  assert.equal(h.calls.some(c => c.url.pathname === path), false);
  assert.match(h.root.textContent, /已入库标签/);
});

test('an interrupted multi-page read shows no partial dishes and retries from the beginning', async () => {
  let failed = false;
  const h = await setup({ intercept(url) {
    if (!failed && url.searchParams.has('cursor')) { failed = true; return json({ error: { code: 'INDEX_CHANGED' } }, 409); }
  } });
  await h.toggle();
  assert.equal(h.rows().length, 0);
  assert(h.panel().querySelector('[role="alert"]'));
  await click(h.panel(), '重新读取');
  assert.equal(h.rows().length, 2);
  assert.deepEqual(h.calls.filter(c => c.url.pathname === path).map(c => c.url.searchParams.has('cursor')), [false,true,false,true]);
});

test('edits and resets the exact candidate through tag-only writes, preserving namesakes and the original saved recipe', async () => {
  const h = await setup({ intercept(url, init) {
    if (init.method === 'PUT') {
      const { tags, revision } = JSON.parse(init.body);
      return json({ ...draft, revision: revision + 1, ...(tags ? { tags, origin: 'chef' } : {}) });
    }
  } });
  await h.toggle();
  await click(h.rows()[1], '编辑标签');
  const edit = h.editor();
  assert.equal(edit.querySelectorAll('select').length, 3);
  choose(edit.querySelectorAll('select')[0], 'unknown');
  choose(edit.querySelectorAll('select')[1], 'none');
  choose(edit.querySelectorAll('select')[2], 'soup');
  for (const method of ['stir_fry', 'boil', 'simmer']) {
    const box = edit.querySelector('input[value="' + method + '"]');
    box.checked = !box.checked;
    box.dispatchEvent({ type: 'change' });
  }
  assert.equal(h.app.inspectReloadSafety().reason, 'dirty');
  await click(edit, '保存标签');
  assert.equal(h.app.inspectReloadSafety().reason, 'clear');
  assert.equal(h.editor(), null);
  assert.match(h.rows()[0].textContent, /建议/);
  assert.match(h.rows()[1].textContent, /主厨设置/);
  const { kind, id, version, revision } = draft;
  const body = JSON.parse(h.writes()[0].init.body);
  const userTags = { ...saved.tags, methods: ['boil', 'simmer'] };
  assert.deepEqual(body, { kind, id, version, revision, baseTags: draft.tags, tags: userTags });
  await click(h.rows()[1], '编辑标签');
  await click(h.editor(), '恢复建议');
  assert.equal(h.writes().length, 1, 'reset must be explicit');
  await click(h.editor(), '确认恢复建议');
  assert.deepEqual(JSON.parse(h.writes()[1].init.body), { kind, id, version, revision: revision + 1, baseTags: userTags, tags: null });
  assert(h.writes().every(c => c.url.pathname === path && c.init.headers.get('Idempotency-Key')));
  assert.match(h.rows()[1].textContent, /建议/);
  assert.equal(h.calls.some(c => c.init.method === 'POST'), false);
});

test('one pending write survives panel closure and language switches, retries only the same body and key', async () => {
  const lost = deferred();
  let sends = 0;
  const h = await setup({ intercept(url, init) {
    if (init.method === 'PUT') return ++sends === 1 ? lost.promise : json({ ...saved, origin: 'chef', revision: 1, tags: JSON.parse(init.body).tags });
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  choose(h.editor().querySelectorAll('select')[1], 'spicy');
  await click(h.editor(), '保存标签');
  assert.equal(h.app.inspectReloadSafety().reason, 'saving');
  assert.equal(h.editor().querySelector('select').disabled, true);
  await h.toggle(false);
  lost.resolve(json({ error: { code: 'UNAVAILABLE' } }, 503));
  await flush();
  assert.equal(h.app.inspectReloadSafety().reason, 'unknown');
  await h.mount('en');
  if (!h.panel().open) await h.toggle();
  assert.equal(h.editor().querySelectorAll('select')[1].value, 'spicy');
  assert.equal(h.editor().querySelector('select').disabled, true);
  assert(h.editor().querySelector('[role="alert"]'));
  await click(h.editor(), 'Check save result');
  const [one, two] = h.writes();
  assert.equal(two.init.body, one.init.body);
  assert.equal(two.init.headers.get('Idempotency-Key'), one.init.headers.get('Idempotency-Key'));
  assert.equal(h.app.inspectReloadSafety().reason, 'clear');
  assert.equal(h.editor(), null);
  await h.mount('uk');
  if (!h.panel().open) await h.toggle();
  assert.match(h.panel().textContent, /Гарбуз із перцем/);
  assert.doesNotMatch(h.panel().textContent, /编辑标签|Save tags|按标签选菜/);
});

test('409 keeps the draft, checks the latest tags and only rebases after an explicit decision', async () => {
  let changed = false;
  const h = await setup({ dishes: [saved], intercept(url, init) {
    if (init.method === 'PUT') {
      if (!changed) { changed = true; return json({ error: { code: 'TAG_REVISION_CONFLICT' } }, 409); }
      return json({ ...saved, origin: 'chef', revision: 2, tags: JSON.parse(init.body).tags });
    }
    if (changed && url.pathname === path) return json({ items: [{ ...saved, origin: 'chef', revision: 1, tags: draft.tags }], total: 1, nextCursor: null });
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  choose(h.editor().querySelectorAll('select')[2], 'hot');
  await click(h.editor(), '保存标签');
  assert(h.editor().querySelector('[role="alert"]'));
  assert.equal(h.editor().querySelectorAll('select')[2].value, 'hot');
  await click(h.editor(), '核对最新标签');
  assert.equal(h.writes().length, 1);
  assert.equal(h.editor().querySelectorAll('select')[2].value, 'hot');
  await click(h.editor(), '保留我的选择');
  await click(h.editor(), '保存标签');
  assert.equal(JSON.parse(h.writes()[1].init.body).revision, 1);
  assert.deepEqual(JSON.parse(h.writes()[0].init.body).baseTags, saved.tags);
  assert.deepEqual(JSON.parse(h.writes()[1].init.body).baseTags, draft.tags);
  assert.notEqual(h.writes()[0].init.headers.get('Idempotency-Key'), h.writes()[1].init.headers.get('Idempotency-Key'));
});

test('the read-only preview checks the selected revision or candidate digest and never renders source evidence', async () => {
  let stale = false;
  const recipe = { title: saved.title, ingredients: [], steps: [{ text: { zh: '煮开' } }], rawText: 'PRIVATE' };
  const translations = dish => ({ title: Object.fromEntries(Object.entries(dish.translatedTitle).map(([lang,text]) => [lang,{ text, origin: 'machine' }])) });
  const h = await setup({ intercept(url) {
    if (url.pathname === '/knowledge/kitchen/ingredient-index') {
      const current = url.searchParams.get('kind') === 'candidate' ? draft : saved;
      return json({ items: [{ ...current, ingredients: [] }], nextCursor: null, total: 1 });
    }
    if (url.pathname === '/knowledge/recipes/' + saved.id + '/revisions/3') return json({ id: saved.id, version: 3, recipe, translations: translations(saved) });
    if (url.pathname === '/knowledge/favorites/candidates/' + draft.id) return json({ id: draft.id, digest: stale ? 'old' : draft.version,
      status: 'needs_review', recipe: { ...recipe, title: draft.title }, translations: translations(draft), fieldEvidence: 'PRIVATE' });
  } });
  await h.toggle();
  for (const i of [0,1]) {
    await click(h.rows()[i], '查看做法');
    assert.match(h.rows()[i].textContent, /煮开/);
    assert.doesNotMatch(h.panel().textContent, /PRIVATE|10000000-|aaaaaaaa/);
    await click(h.rows()[i], '收起做法');
  }
  stale = true;
  await click(h.rows()[1], '查看做法');
  assert.doesNotMatch(h.rows()[1].textContent, /煮开/);
  assert(h.rows()[1].querySelector('[role="alert"]'));
  assert.equal(h.writes().length, 0);
});

test('closing the panel aborts reads and a previous session cannot repopulate the library', async () => {
  const pending = deferred();
  const h = await setup({ intercept(url) { if (url.pathname === path) return pending.promise; } });
  await h.toggle();
  await h.toggle(false);
  assert(h.calls.find(c => c.url.pathname === path).init.signal.aborted);
  await h.toggle();
  h.app.clearToken();
  pending.resolve(json({ items: [draft], total: 1, nextCursor: null }));
  await flush();
  assert.equal(h.root.textContent, '');
});

test('a tag-only receipt omits translated titles, so an active translated name search still uses the matching read', async () => {
  const h = await setup({ intercept(url, init) {
    if (init.method === 'PUT') {
      const { translatedTitle, ...receipt } = draft;
      return json({ ...receipt, revision: receipt.revision + 1, origin: 'chef', tags: JSON.parse(init.body).tags });
    }
  } });
  await h.mount('uk');
  await h.toggle();
  choose(h.panel().querySelector('input[type="search"]'), 'перцем');
  await click(h.rows()[0], 'Змінити мітки');
  choose(h.editor().querySelectorAll('select')[1], 'optional');
  await click(h.editor(), 'Зберегти мітки');
  assert.equal(h.rows().length, 1);
  assert.match(h.rows()[0].textContent, /Гарбуз із перцем/);
  assert.match(h.rows()[0].textContent, /Чилі за бажанням/);
  assert.doesNotMatch(h.writes()[0].init.body, /Гарбуз|title/);
});

test('an uncertain receipt never confirms another dish, a replay shows the latest catalog rather than replacing newer tags', async () => {
  let writes = 0;
  const h = await setup({ dishes: [saved], intercept(url, init) {
    if (init.method === 'PUT') {
      if (++writes === 1) return json({ ...saved, id: draft.id, origin: 'chef', revision: 1 });
      return Response.json({ ...saved, origin: 'chef', revision: 1 }, { headers: { 'Idempotency-Replayed': 'true' } });
    }
    if (writes && url.pathname === path) return json({ items: [{ ...saved, tags: draft.tags, origin: 'chef', revision: 2 }], total: 1, nextCursor: null });
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  await click(h.editor(), '保存标签');
  assert.equal(h.app.inspectReloadSafety().reason, 'unknown');
  assert(h.editor().querySelector('select').disabled);
  await click(h.editor(), '核对保存结果');
  assert.equal(h.app.inspectReloadSafety().reason, 'clear');
  assert.match(h.rows()[0].textContent, /川菜/);
  assert.equal(h.writes()[0].init.headers.get('Idempotency-Key'), h.writes()[1].init.headers.get('Idempotency-Key'));
});

test('an updated recipe does not inherit a stale draft even if its title and ID are unchanged', async () => {
  let changed = false;
  const h = await setup({ dishes: [saved], intercept(url, init) {
    if (init.method === 'PUT') { changed = true; return json({ error: { code: 'VERSION_CONFLICT' } }, 409); }
    if (changed && url.pathname === path) return json({ items: [{ ...saved, version: 4 }], total: 1, nextCursor: null });
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  choose(h.editor().querySelectorAll('select')[1], 'spicy');
  await click(h.editor(), '保存标签');
  await click(h.editor(), '核对最新标签');
  assert.equal(h.editor().querySelectorAll('select')[1].value, 'spicy');
  assert.doesNotMatch(h.editor().textContent, /保留我的选择|保存标签/);
  await click(h.editor(), '放弃修改并返回');
  assert.match(h.rows()[0].textContent, /v4/);
  assert.equal(h.writes().length, 1);
  assert.equal(h.app.inspectReloadSafety().reason, 'clear');
});

test('all results are searchable beyond the initially displayed 20 and pagination preserves keyboard access', async () => {
  const dishes = Array.from({ length: 33 }, (_, i) => ({ ...saved,
    id: '10000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'), title: { zh: '菜品' + (i + 1) } }));
  const h = await setup({ dishes, local: false });
  await h.toggle();
  assert.equal(h.rows().length, 20);
  await click(h.panel(), '更多菜品');
  assert.equal(h.rows().length, 33);
  assert(h.rows()[20].querySelectorAll('button').includes(document.activeElement));
  choose(h.panel().querySelector('input[type="search"]'), '菜品33');
  assert.equal(h.rows().length, 1);
  assert.match(h.rows()[0].textContent, /菜品33/);
});

test('unsaved input survives closing and reopening, and is removed when the account changes', async () => {
  const h = await setup();
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  choose(h.editor().querySelectorAll('select')[2], 'dessert');
  await h.toggle(false);
  let prevented = false;
  for (const listener of h.events.beforeunload) listener({ preventDefault() { prevented = true; } });
  assert(prevented);
  await h.toggle();
  assert.equal(h.editor().querySelectorAll('select')[2].value, 'dessert');
  const save = h.editor().querySelectorAll('button').find(b => b.textContent === '保存标签');
  h.app.clearToken();
  save.click();
  await flush();
  assert.equal(h.root.textContent, '');
  assert.equal(h.writes().length, 0);
  assert.equal(h.app.inspectReloadSafety().reason, 'clear');
});

test('a superseded candidate whose historical detail still says needs_review cannot appear as a current recipe', async () => {
  const h = await setup({ dishes: [draft], intercept(url) {
    if (url.pathname === '/knowledge/kitchen/ingredient-index') return json({ items: [], nextCursor: null, total: 0 });
    if (url.pathname === '/knowledge/favorites/candidates/' + draft.id) return json({
      id: draft.id, digest: draft.version, status: 'needs_review',
      recipe: { title: draft.title, steps: [{ text: { zh: '过期做法' } }] },
    });
  } });
  await h.toggle();
  await click(h.rows()[0], '查看做法');
  assert.doesNotMatch(h.rows()[0].textContent, /过期做法/);
  assert(h.rows()[0].querySelector('[role="alert"]'));
  const { url } = h.calls.find(c => c.url.pathname === '/knowledge/kitchen/ingredient-index');
  assert.deepEqual(Object.fromEntries(url.searchParams), { kind: draft.kind, id: draft.id, version: draft.version });
});

test('a refusal before verification cannot clear an earlier unknown write or replace its idempotency key', async () => {
  for (const refused of [429, 401, 403]) {
    let sends = 0;
    const h = await setup({ dishes: [saved], intercept(url, init) {
      if (init.method !== 'PUT') return;
      sends++;
      if (sends === 1) return json({ error: { code: 'UNAVAILABLE' } }, 503);
      if (sends === 2) return json({ error: { code: 'PREFLIGHT' } }, refused);
      return Response.json({ ...saved, origin: 'chef', revision: 1, tags: JSON.parse(init.body).tags },
        { headers: { 'Idempotency-Replayed': 'true' } });
    } });
    await h.toggle();
    await click(h.rows()[0], '编辑标签');
    choose(h.editor().querySelectorAll('select')[1], 'spicy');
    await click(h.editor(), '保存标签');
    await click(h.editor(), '核对保存结果');
    assert.equal(h.app.inspectReloadSafety().reason, 'unknown', 'preflight ' + refused);
    assert.deepEqual(h.editor().querySelectorAll('button').map(b => b.textContent), ['核对保存结果']);
    assert(h.editor().querySelectorAll('select,input').every(control => control.disabled));
    assert.match(h.editor().textContent, refused === 429 ? /稍后重试/ : /登录链接/);
    await click(h.editor(), '核对保存结果');
    assert.equal(h.app.inspectReloadSafety().reason, 'clear');
    assert.equal(h.writes().length, 3);
    assert.equal(new Set(h.writes().map(c => c.init.headers.get('Idempotency-Key'))).size, 1);
    assert.equal(new Set(h.writes().map(c => c.init.body)).size, 1);
  }
});

test('a genuine version conflict on the retained request resolves uncertainty without overwriting the draft', async () => {
  let first = true;
  const h = await setup({ dishes: [saved], intercept(url, init) {
    if (init.method !== 'PUT') return;
    if (first) { first = false; return json({ error: { code: 'UNAVAILABLE' } }, 503); }
    return json({ error: { code: 'VERSION_CONFLICT' } }, 409);
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  choose(h.editor().querySelectorAll('select')[1], 'spicy');
  await click(h.editor(), '保存标签');
  await click(h.editor(), '核对保存结果');
  assert.equal(h.app.inspectReloadSafety().reason, 'dirty');
  assert.equal(h.editor().querySelectorAll('select')[1].value, 'spicy');
  assert.match(h.editor().textContent, /核对最新标签/);
  assert.equal(h.writes()[0].init.headers.get('Idempotency-Key'), h.writes()[1].init.headers.get('Idempotency-Key'));
});

test('after a reset conflict only a fresh confirmation against current chef tags can send another reset', async () => {
  const original = { ...saved, origin: 'chef', revision: 5 };
  const latest = { ...original, revision: 6, tags: draft.tags };
  let attempts = 0;
  const h = await setup({ dishes: [original], intercept(url, init) {
    if (init.method === 'PUT') {
      if (++attempts === 1) return json({ error: { code: 'TAG_REVISION_CONFLICT' } }, 409);
      return json({ ...saved, revision: 7 });
    }
    if (attempts && url.pathname === path) return json({ items: [latest], total: 1, nextCursor: null });
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  await click(h.editor(), '恢复建议');
  await click(h.editor(), '确认恢复建议');
  await click(h.editor(), '核对最新标签');
  assert.equal(h.writes().length, 1);
  assert.doesNotMatch(h.editor().textContent, /保留我的选择|保存标签/);
  assert.match(h.editor().querySelector('.dish-tag-list').textContent, /川菜/);
  await click(h.editor(), '确认恢复建议');
  assert.equal(h.writes().length, 2);
  assert.deepEqual(h.writes().map(c => JSON.parse(c.init.body)), [original, latest].map(({ kind,id,version,revision,tags }) =>
    ({ kind,id,version,revision,baseTags: tags,tags: null })));
  assert.notEqual(h.writes()[0].init.headers.get('Idempotency-Key'), h.writes()[1].init.headers.get('Idempotency-Key'));
  assert.equal(h.app.inspectReloadSafety().reason, 'clear');
});

test('a definite failed reset preserves the reset action without offering a save of stale tags', async () => {
  const original = { ...saved, origin: 'chef', revision: 5 };
  let attempts = 0;
  const h = await setup({ dishes: [original], intercept(url, init) {
    if (init.method !== 'PUT') return;
    if (++attempts === 1) return json({ error: { code: 'RATE_LIMIT' } }, 429);
    return json({ ...saved, revision: 6 });
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  await click(h.editor(), '恢复建议');
  await click(h.editor(), '确认恢复建议');
  assert.match(h.editor().querySelector('[role="alert"]').textContent, /稍后重试/);
  assert.doesNotMatch(h.editor().textContent, /保存标签/);
  await click(h.editor(), '确认恢复建议');
  assert.equal(h.writes().length, 2);
  assert(h.writes().every(c => JSON.parse(c.init.body).tags === null));
});

test('when another chef has already restored suggestions, a reset conflict offers no redundant write', async () => {
  const original = { ...saved, origin: 'chef', revision: 5 };
  let changed = false;
  const h = await setup({ dishes: [original], intercept(url, init) {
    if (init.method === 'PUT') { changed = true; return json({ error: { code: 'TAG_REVISION_CONFLICT' } }, 409); }
    if (changed && url.pathname === path) return json({ items: [{ ...saved, revision: 6 }], total: 1, nextCursor: null });
  } });
  await h.toggle();
  await click(h.rows()[0], '编辑标签');
  await click(h.editor(), '恢复建议');
  await click(h.editor(), '确认恢复建议');
  await click(h.editor(), '核对最新标签');
  assert.doesNotMatch(h.editor().textContent, /保留我的选择|保存标签|确认恢复建议/);
  assert.match(h.editor().textContent, /已使用建议标签/);
  await click(h.editor(), '放弃修改并返回');
  assert.equal(h.writes().length, 1);
});
