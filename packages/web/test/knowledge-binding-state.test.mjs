import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { Element } from './team-meals-pages-unload-dom.mjs';
const here = dirname(fileURLToPath(import.meta.url)), require = createRequire(import.meta.url);
const viteRequire = createRequire(require.resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(viteRequire.resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'knowledge-web-'));
after(() => rm(dir, { recursive: true, force: true }));
const output = join(dir, 'knowledge.mjs');
const bundle = await esbuild.build({ stdin: { contents: `export {render} from './pages/admin/knowledge'; export * from './api/knowledge'; export * from './pages/admin/knowledge/model'; export {inspectReloadSafety} from './view-models/reload-safety';`, loader: 'ts', resolveDir: join(here, '../src') }, bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' }, define: { 'import.meta.env.VITE_WORKER_URL': '"/worker"' }, logLevel: 'silent', plugins: [{ name: 'auth-boundary', setup(build) {
  build.onResolve({ filter: /(?:\/admin\/token|\.\/token)$/ }, () => ({ path: 'token', namespace: 'test' }));
  build.onResolve({ filter: /\/router$/ }, () => ({ path: 'router', namespace: 'test' }));
  build.onResolve({ filter: /\/api\/team-meals$/ }, () => ({ path: 'team-meals', namespace: 'test' }));
  build.onLoad({ filter: /.*/, namespace: 'test' }, args => ({ contents: args.path === 'token' ? `export const getToken=()=>globalThis.fixture.token; export const peekToken=getToken; export const getAuthSessionVersion=()=>globalThis.fixture.auth; export const peekAuthSessionVersion=getAuthSessionVersion; export const stripTokenFromRest=x=>x; export const clearToken=()=>{}; export const renderLockScreen=()=>{}; export const onAuthSessionChange=fn=>{globalThis.fixture.authHooks.push(fn);return()=>{};};` : args.path === 'team-meals' ? `export const getTeamMealsApi=()=>globalThis.fixture.teamApi;` : `export const onRoute=fn=>{globalThis.fixture.routeHooks.push(fn);return()=>{};};`, loader: 'js' }));
} }] });
await writeFile(output, bundle.outputFiles[0].text);
const id = '10000000-0000-4000-8000-000000000001';
const id2 = '10000000-0000-4000-8000-000000000002';
const assetId = '20000000-0000-4000-8000-000000000001';
const detail = (overrides = {}) => ({ id, version: 1, createdAt: '2026-09-19T00:00:00.000Z', recipe: { title: { zh: '红烧肉', en: 'Braised pork', uk: 'Тушкована свинина' }, ingredients: [{ id: id2, ingredientId: id2, name: { zh: '盐', en: 'Salt' }, amount: { kind: 'unknown', raw: '未写明' }, role: 'seasoning', preparation: { uk: 'Підготувати' } }], steps: [], sources: [], assets: [] }, media: [], sourceRecords: [], ...overrides });
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', etag: '"v1"', ...headers } });
const defer = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; };
let serial = 0;
async function setup(handler = () => json(detail()), plans = {}) {
  globalThis.fixture = { token: 'test-only-token', auth: 1, authHooks: [], routeHooks: [], calls: [], handler, teamApi: { sessionKey: () => 1, getPlan: async id => plans[id] ? { content: plans[id] } : null } };
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  globalThis.window = { addEventListener() {}, confirm: () => true };
  globalThis.location = { hash: '#/admin/knowledge' };
  globalThis.document = { createElement: tag => new Element(tag), createTextNode: text => new Element('', String(text)), activeElement: null };
  const body = new Element('body'), el = new Element('main'); body.append(el);
  globalThis.fetch = async (url, init = {}) => { fixture.calls.push({ url: String(url), init }); return fixture.handler(String(url), init); };
  const m = await import(pathToFileURL(output).href + `?run=${++serial}`);
  const flush = async () => { for (let i=0;i<15;i++) await new Promise(resolve => setImmediate(resolve)); };
  const mount = async (rest = id, lang = 'zh', planId = 'week-2026-40') => { await m.render(el, { lang, planId, setReloadCoverage() {} }, rest); await flush(); };
  const all = selector => el.querySelectorAll(selector);
  const click = text => { const control = all('button').find(b => b.textContent === text); assert(control, `button ${text}`); control.click(); };
  const field = (legend, language) => {
    const container = all('fieldset').find(f => f.children[0]?.tagName === 'LEGEND' && f.children[0].textContent === legend);
    assert(container, `fieldset ${legend}`);
    const label = container.querySelectorAll('label').find(f => f.children[0]?.textContent === language);
    return label.querySelector('input,textarea');
  };
  const set = (control, value) => { control.value=value; control.dispatchEvent({ type: 'input' }); };
  return { m, el, body, flush, mount, all, click, field, set, leave() { el.replaceChildren(); location.hash='#/admin/plan'; fixture.routeHooks.forEach(fn=>fn()); } };
}

// bc59641 (05): the collapsed row shows whether it is bound and to what, and 详情 → 对应的标准食材 records an explicit
// 不绑定 or 恢复自动匹配 as a decision on the saved version, distinct from a row that was simply never bound.
const rowA = '10000000-0000-4000-8000-0000000000a1', rowB = '10000000-0000-4000-8000-0000000000a2', rowC = '10000000-0000-4000-8000-0000000000a3', rowD = '10000000-0000-4000-8000-0000000000a4';
const ginger = '30000000-0000-4000-8000-000000000001', pepper = '30000000-0000-4000-8000-000000000002';
function kitchen() {
  const world = { decisions: [], bindings: new Map([[rowA, { state: 'bound', by: 'rule', ingredientId: ginger, standardName: '生姜' }], [rowB, { state: 'proposed', standardName: '生姜', key: 'base=姜|part=|form=|variety=' }],
    [rowC, { state: 'unbound', by: 'person' }], [rowD, { state: 'none', reason: 'undetermined' }]]) };
  world.stored = detail({ recipe: { ...detail().recipe, recipeFormatVersion: '2', ingredients: [
    { id: rowA, ingredientId: ginger, name: { zh: '生姜' }, amount: { kind: 'unknown' }, role: 'seasoning' }, { id: rowB, name: { zh: '姜丝' }, amount: { kind: 'unknown' }, role: 'main' },
    { id: rowC, name: { zh: '白胡椒粉' }, amount: { kind: 'unknown' }, role: 'seasoning' }, { id: rowD, name: { zh: '水' }, amount: { kind: 'unknown' } }] } });
  const handler = (url, init) => {
    if (url.includes('/source-illustrations')) return json({ recipeId: id, recipeVersion: world.stored.version, illustrations: [], stepLinks: [] });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: world.stored.version, current: { version: world.stored.version, archived: false }, origin: { kind: 'manual', originalRecipeVersion: 1 }, source: { status: 'needs_review' }, kitchenApproval: null, issues: [] });
    if (url.includes('/ingredients?')) return json({ items: [{ id: ginger, version: 1, name: { zh: '生姜', en: 'Ginger', uk: 'Імбир' } }, { id: pepper, version: 1, name: { zh: '白胡椒粉' } }], nextCursor: null });
    if (url.includes('/techniques?')) return json({ items: [], nextCursor: null });
    if (url.endsWith(`/ingredients/${ginger}`)) return json({ id: ginger, version: 1, ingredient: { name: { zh: '生姜', en: 'Ginger', uk: 'Імбир' }, trackStock: false } });
    if (url.endsWith('/classification')) return json({ recipeId: id, version: world.stored.version, rows: world.stored.recipe.ingredients.map(row => ({ rowId: row.id, name: row.name, binding: world.bindings.get(row.id) ?? { state: 'none' } })) });
    if (url.endsWith('/ingredient-decisions')) {
      const body = JSON.parse(init.body), headers = new Headers(init.headers);
      world.decisions.push({ body, ifMatch: headers.get('If-Match'), key: headers.get('Idempotency-Key') });
      const row = world.stored.recipe.ingredients.find(item => item.id === body.rowId);
      if (body.decision === 'unbind') {
        if (row.ingredientId) { delete row.ingredientId; world.stored = { ...world.stored, version: world.stored.version + 1 }; }
        world.bindings.set(body.rowId, { state: 'unbound', by: 'person' });
      } else world.bindings.set(body.rowId, { state: 'proposed', standardName: '白胡椒粉', key: 'base=白胡椒|part=|form=粉|variety=' });
      return json({ recipeId: id, version: world.stored.version, rowId: body.rowId, decision: body.decision });
    }
    if (init.method === 'PUT') throw new Error('a decision never goes through the recipe save');
    return json(world.stored, 200, { etag: `"v${world.stored.version}"` });
  };
  return { world, handler };
}
const badges = h => h.all('[data-testid="row-binding"]').map(badge => badge.textContent);
const choosers = h => h.all('label').filter(label => label.children[0]?.textContent === '对应的标准食材').map(label => label.querySelector('select'));
const options = chooser => Object.fromEntries(chooser.querySelectorAll('option').map(option => [option.getAttribute('value'), option.textContent]));
const choose = (chooser, value) => { chooser.value = value; chooser.dispatchEvent({ type: 'change' }); };

test('each collapsed row shows 已绑定, 建议, 人工不绑定 or 未绑定, and offers only the decisions that apply', async () => {
  const { handler } = kitchen();
  const h = await setup(handler); await h.mount();
  assert.deepEqual(badges(h), ['已绑定：生姜', '建议：生姜，待采纳', '人工不绑定', '未绑定']);
  assert.equal(h.all('[data-testid="row-binding"]')[0].getAttribute('title'), '已采纳的映射');
  const [a, b, c, d] = choosers(h).map(options);
  assert.ok('__unbind__' in a && !('__auto__' in a), 'a bound row can be explicitly unbound');
  assert.ok('__unbind__' in b && !('__auto__' in b), 'a proposal can be declined for this row');
  assert.equal(c[''], '人工明确不绑定：单独一行，不参与合并', 'a person\'s 不绑定 reads differently from never bound');
  assert.ok('__auto__' in c && !('__unbind__' in c));
  assert.ok('__unbind__' in d && !('__auto__' in d));
  assert.equal(b[''], '不绑定：采购单上单独一行');
  // A person's 不绑定 stands: that row offers no name suggestion, and every standard stays choosable by its own name.
  const values = choosers(h)[2].querySelectorAll('option').map(option => option.getAttribute('value'));
  assert.equal(values[0], '', 'the decided state comes first, not 按名字建议');
  assert.equal(c[pepper], '白胡椒粉');
  assert.equal(h.all('[data-testid="standard-suggestion"]').length, 0, 'no 按名字建议 under a row a person decided');
});

test('明确不绑定 is recorded at once on the saved version, for a proposal and for a bound row, then the editor rereads', async () => {
  const { world, handler } = kitchen();
  const h = await setup(handler); await h.mount();
  choose(choosers(h)[1], '__unbind__'); await h.flush();
  assert.deepEqual(world.decisions[0].body, { rowId: rowB, decision: 'unbind' });
  assert.equal(world.decisions[0].ifMatch, '"v1"');
  assert.ok(world.decisions[0].key, 'the decision carries its own request key');
  assert.deepEqual(badges(h), ['已绑定：生姜', '人工不绑定', '人工不绑定', '未绑定']);
  choose(choosers(h)[0], '__unbind__'); await h.flush();
  assert.deepEqual([world.decisions[1].body, world.decisions[1].ifMatch], [{ rowId: rowA, decision: 'unbind' }, '"v1"']);
  assert.equal(world.stored.version, 2);
  assert.deepEqual(badges(h), ['人工不绑定', '人工不绑定', '人工不绑定', '未绑定'], 'the reread recipe has no binding on the first row');
  assert.ok('__auto__' in options(choosers(h)[0]));
  choose(choosers(h)[2], '__auto__'); await h.flush();
  assert.deepEqual([world.decisions[2].body, world.decisions[2].ifMatch], [{ rowId: rowC, decision: 'auto' }, '"v2"']);
  assert.equal(badges(h)[2], '建议：白胡椒粉，待采纳');
});

test('a decision waits for other unsaved edits and an unsaved choice is marked as such', async () => {
  const { world, handler } = kitchen();
  const h = await setup(handler); await h.mount();
  choose(choosers(h)[3], ginger); await h.flush();
  assert.equal(badges(h)[3], '已绑定：生姜（未保存）');
  choose(choosers(h)[1], '__unbind__'); await h.flush();
  assert.equal(world.decisions.length, 0, 'nothing is sent while the page has unsaved edits');
  assert.ok(h.all('p').some(p => p.textContent.includes('先保存或放弃本页其他修改，再记录这项决定。')));
  choose(choosers(h)[0], ''); await h.flush();
  assert.equal(badges(h)[0], '未绑定（未保存）');
});

test('without access to row states (a purchase account), the editor offers no binding decisions', async () => {
  const { world, handler } = kitchen();
  const h = await setup((url, init) => url.endsWith('/classification') ? json({ error: { code: 'FORBIDDEN', message: 'forbidden' } }, 403) : handler(url, init));
  await h.mount();
  const values = choosers(h).flatMap(chooser => chooser.querySelectorAll('option').map(option => option.getAttribute('value')));
  assert.equal(values.includes('__unbind__') || values.includes('__auto__'), false, 'no 明确不绑定 or 恢复自动匹配 it could not record');
  assert.equal(badges(h)[0], '已绑定：生姜', 'the row still shows what it is bound to');
  assert.equal(world.decisions.length, 0);
});
