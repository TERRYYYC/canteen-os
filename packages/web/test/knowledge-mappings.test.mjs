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

// ADR-0013 §6 (05): a chef or admin previews proposed standard-ingredient mappings and adopts them in one go.
const ginger = { key: 'base=姜|part=|form=|variety=', standardName: '生姜', attributes: { category: 'vegetable', base: '姜' }, nameVariants: ['生姜', '姜丝'], dishes: 2,
  rows: [{ subject: { kind: 'recipe', recipeId: id }, title: { zh: '烧椒豆花牛肉' }, rowId: 'r1', name: { zh: '生姜' }, role: 'seasoning' },
    { subject: { kind: 'candidate', candidateId: 'c1' }, title: { zh: '姜丝炒鸡' }, rowId: 'r2', name: { zh: '姜丝' }, role: 'main' }],
  mergeEffect: { beforeLines: 2, afterLines: 1, standardName: '生姜' }, rules: [{ name: 'kitchen-classify', version: '1', model: 'claude-opus-5-5' }], digest: 'a'.repeat(64) };
const scallion = { key: 'base=葱|part=|form=|variety=', standardName: '葱', attributes: { category: 'vegetable', base: '葱' }, nameVariants: ['葱'], dishes: 1,
  rows: [{ subject: { kind: 'recipe', recipeId: id }, title: { zh: '葱油面' }, rowId: 'r3', name: { zh: '葱' }, role: 'seasoning' }],
  mergeEffect: { beforeLines: 1, afterLines: 1, standardName: '葱' }, rules: [], digest: 'b'.repeat(64), conflict: { reason: 'same-name-other-identity', with: ['base=大葱|part=|form=|variety='] } };
function proposals({ adoption = () => null } = {}) {
  const world = { groups: [ginger, scallion], posts: [], reads: 0 };
  const handler = (url, init) => {
    if (url.endsWith('/kitchen/proposals')) { world.reads++; return json({ groups: world.groups,
      undetermined: { rows: [{ subject: { kind: 'recipe', recipeId: id }, title: { zh: '鸡汤' }, rowId: 'r9', name: { zh: '鸡肉' }, role: 'main', reason: 'part-unknown' }] },
      suspectedSynonyms: [{ name: '葱', groups: [{ key: scallion.key, standardName: '葱', attributes: { category: 'vegetable', base: '葱' } }, { key: 'base=大葱|part=|form=|variety=', standardName: '大葱', attributes: { category: 'vegetable', base: '大葱', form: '段' } }] }],
      totals: { groups: world.groups.length, rows: world.groups.reduce((n, g) => n + g.rows.length, 0), conflicts: world.groups.filter(g => g.conflict).length } }); }
    if (url.endsWith('/kitchen/adoptions') && init.method === 'POST') {
      world.posts.push({ body: JSON.parse(init.body), key: new Headers(init.headers).get('Idempotency-Key') });
      const special = adoption(world);
      if (special) return special;
      world.groups = world.groups.filter(group => group !== ginger);
      return json({ adoptionId: 'adopt-1', created: [{ ingredientId: 'i1', name: '生姜', key: ginger.key, rows: 2 }], applied: [{}, {}], skipped: [] }, 201);
    }
    return json({ items: [], nextCursor: null });
  };
  return { world, handler };
}
const groupsShown = h => h.all('[data-testid="mapping-group"]');
const pick = (h, key) => { const box = groupsShown(h).find(g => g.getAttribute('data-key') === key).querySelector('input'); box.checked = true; box.dispatchEvent({ type: 'change' }); return box; };
const typeInto = (h, label, value) => { const control = h.all('label').find(l => l.children[0]?.textContent === label).querySelector('input'); control.value = value; control.dispatchEvent({ type: 'input' }); };

test('the mapping page shows what each proposal would merge, keeps conflicts out, and adopts exactly the previewed groups', async () => {
  const { world, handler } = proposals();
  const h = await setup(handler); await h.mount('mappings');
  assert.match(h.all('[data-testid="mapping-totals"]')[0].textContent, /共 2 组建议，作用 3 行；其中 1 组名称冲突/);
  const [first, second] = groupsShown(h);
  assert.match(first.textContent, /采纳后：2 道菜的 2 行合成一行「生姜」（现在各成一行）/);
  assert.match(first.textContent, /烧椒豆花牛肉 — 生姜（调料）/);
  assert.match(first.textContent, /各行写法：生姜、姜丝/);
  assert.equal(first.querySelector('[data-testid="mapping-scope"]').textContent, '已存菜谱 1 行（采纳后生成新修订）· 收藏候选 1 行（转存时生效） · 规则：kitchen-classify v1 claude-opus-5-5');
  assert.match(h.all('[data-testid="mapping-counts"]')[0].textContent, /可采纳 1 组 · 名称冲突 1 组 · 已选 0 组（每批 1 至 200 组）· 本批之后还剩 1 组可采纳/);
  assert.ok(h.all('[data-testid="mapping-conflicts"]')[0].querySelector('[data-testid="mapping-group"]'), 'conflicts are listed in their own section');
  assert.match(h.all('[data-testid="mapping-undetermined"]')[0].textContent, /身份不明的行（1 行，不会合并）[\s\S]*鸡汤 — 鸡肉（肉禽没写部位）/);
  assert.match(h.all('[data-testid="mapping-synonyms"]')[0].textContent, /疑似同义（1 个写法出现在不同身份里，不会自动合并）[\s\S]*「葱」：葱（基名 葱）、大葱（基名 大葱 · 形态 段）/);
  assert.equal(second.querySelector('input').disabled, true, 'a group with a name conflict cannot be picked');
  assert.ok(second.querySelector('[data-testid="mapping-conflict"]'));
  pick(h, ginger.key);
  typeInto(h, '操作者（必填）', '工程测试·师傅');
  h.click('采纳所选 1 组'); await h.flush();
  assert.deepEqual(world.posts[0].body, { groups: [{ key: ginger.key, digest: ginger.digest }], operator: '工程测试·师傅' });
  assert.ok(world.posts[0].key, 'the adoption carries its own request key');
  assert.match(h.all('[data-testid="adoption-receipt"]')[0].textContent, /已采纳 1 组：新建标准食材 1 个，绑定 2 行/);
  assert.equal(world.reads, 2, 'the preview is read again after adopting');
  assert.deepEqual(groupsShown(h).map(g => g.getAttribute('data-key')), [scallion.key]);
  typeInto(h, '按标准名、写法或菜名筛选', '不存在的写法');
  assert.ok(h.all('p').some(p => p.textContent === '没有符合筛选的建议。'), 'an empty filter result says so');
});

test('nothing is sent without a pick and an operator; a changed preview is read again; an unconfirmed adoption retries the same request', async () => {
  let fail = 'changed';
  const { world, handler } = proposals({ adoption: () => {
    if (fail === 'changed') { fail = 'lost'; return json({ error: { code: 'PREVIEW_CHANGED', message: '建议在预览后有变化', details: { keys: [ginger.key] } } }, 409); }
    if (fail === 'lost') { fail = null; return json({ error: { code: 'upstream_error', message: 'lost' } }, 503); }
    return null;
  } });
  const h = await setup(handler); await h.mount('mappings');
  pick(h, ginger.key);
  assert.equal(h.all('button').find(b => b.textContent === '采纳所选 1 组').disabled, true, 'an operator is required');
  typeInto(h, '操作者（必填）', '工程测试·师傅');
  h.click('采纳所选 1 组'); await h.flush();
  assert.ok(h.all('p').some(p => p.textContent.includes('本批一组都没有采纳') && p.textContent.includes('已重新读取')), 'a changed preview adopts nothing and is read again');
  assert.equal(world.reads, 2);
  pick(h, ginger.key);
  h.click('采纳所选 1 组'); await h.flush();
  assert.equal(world.posts.length, 2);
  assert.equal(h.all('[role="alert"]').length, 0, 'an unconfirmed result is not called a failure: only the confirm prompt shows');
  assert.ok(h.all('p').some(p => p.textContent === '采纳结果尚未确认。用原来的请求再确认一次，不会重复建档。'));
  h.click('确认采纳结果（使用同一请求）'); await h.flush();
  assert.equal(world.posts.length, 3);
  assert.equal(world.posts[2].key, world.posts[1].key, 'the same request key, so nothing is created twice');
  assert.deepEqual(world.posts[2].body, world.posts[1].body);
  assert.match(h.all('[data-testid="adoption-receipt"]')[0].textContent, /已采纳 1 组/);
});

test('a purchase account is told only a chef or admin can adopt', async () => {
  const h = await setup(url => url.endsWith('/kitchen/proposals') ? json({ error: { code: 'FORBIDDEN', message: 'forbidden' } }, 403) : json({ items: [], nextCursor: null }));
  await h.mount('mappings');
  assert.ok(h.all('[role="alert"]').some(p => p.textContent === '只有师傅或管理员能采纳标准食材映射。'));
  assert.equal(groupsShown(h).length, 0);
});

test('the recipe library links to the mappings waiting for adoption', async () => {
  const h = await setup(() => json({ items: [], nextCursor: null }));
  await h.mount('');
  const link = h.all('[data-testid="mappings-link"]')[0];
  assert.ok(link, 'link shown');
  assert.equal(link.getAttribute('href'), '#/admin/knowledge/mappings');
  assert.equal(link.textContent, '标准食材映射待采纳');
});

test('one batch takes at most 200 groups and says so; the rest wait for the next batch', async () => {
  const many = Array.from({ length: 205 }, (_, i) => ({ ...ginger, key: `base=g${i}|part=|form=|variety=`, standardName: `测试${i}`, nameVariants: [`测试${i}`], digest: String(i % 10).repeat(64) }));
  const h = await setup(url => url.endsWith('/kitchen/proposals') ? json({ groups: many, totals: { groups: 205, rows: 410, conflicts: 0 } }) : json({ items: [], nextCursor: null }));
  await h.mount('mappings');
  for (let i = 0; i < 3; i++) h.click(h.all('button').find(b => b.textContent.startsWith('再显示 60 组')).textContent);
  assert.equal(groupsShown(h).length, 205);
  h.click('勾选列出的可采纳组（每批最多 200 组）'); await h.flush();
  assert.match(h.all('[data-testid="mapping-counts"]')[0].textContent, /已选 200 组（每批 1 至 200 组）· 本批之后还剩 5 组可采纳/);
  assert.ok(h.all('p').some(p => p.textContent === '每批最多采纳 200 组。已勾选 200 组，其余请在采纳本批后再选。'), 'never a silent cut');
  const last = groupsShown(h).at(-1).querySelector('input');
  assert.equal(last.checked, false);
  last.checked = true; last.dispatchEvent({ type: 'change' });
  assert.equal(last.checked, false, 'a 201st pick is refused, with the same note');
  assert.ok(h.all('button').find(b => b.textContent === '采纳所选 200 组'));
});

// Astra's check of 7f1996c: one batch's receipt and the list refresh are separate. A second batch that fails shows only
// its own state; a list that could not be read again is never called refreshed, and its old picks stay disabled until a
// reload (which never adopts anything) succeeds.
const pepper = { ...ginger, key: 'base=白胡椒|part=|form=粉|variety=', standardName: '白胡椒粉', nameVariants: ['白胡椒粉'], digest: 'c'.repeat(64) };
function scripted(steps) {
  const world = { groups: [ginger, pepper], posts: [], reads: 0 };
  const handler = (url, init) => {
    if (url.endsWith('/kitchen/proposals')) {
      world.reads++;
      if (steps.failRead?.(world)) return json({ error: { code: 'upstream_error', message: 'down' } }, 503);
      return json({ groups: world.groups, totals: { groups: world.groups.length, rows: 4, conflicts: 0 } });
    }
    if (url.endsWith('/kitchen/adoptions') && init.method === 'POST') {
      world.posts.push(JSON.parse(init.body));
      const answer = steps.post(world);
      if (answer.status === 201) world.groups = world.groups.filter(group => !answer.body.created.some(item => item.key === group.key));
      return json(answer.body, answer.status);
    }
    return json({ items: [], nextCursor: null });
  };
  return { world, handler };
}
const adopted = key => ({ status: 201, body: { adoptionId: `a-${key}`, created: [{ ingredientId: 'i', name: 'x', key, rows: 2 }], applied: [{}, {}], skipped: [] } });
const texts = h => h.all('p').map(p => p.textContent);

test('a second batch that fails shows only its own state, never the first batch\'s receipt', async () => {
  for (const second of [{ status: 503, body: { error: { code: 'upstream_error', message: 'lost' } } }, { status: 409, body: { error: { code: 'PREVIEW_CHANGED', message: 'changed', details: { keys: [pepper.key] } } } }]) {
    const { world, handler } = scripted({ post: w => w.posts.length === 1 ? adopted(ginger.key) : second });
    const h = await setup(handler); await h.mount('mappings');
    pick(h, ginger.key); typeInto(h, '操作者（必填）', '工程测试·师傅');
    h.click('采纳所选 1 组'); await h.flush();
    assert.ok(texts(h).some(t => t.startsWith('已采纳 1 组')));
    pick(h, pepper.key);
    h.click('采纳所选 1 组'); await h.flush();
    assert.equal(world.posts.length, 2);
    assert.equal(texts(h).some(t => t.startsWith('已采纳 1 组')), false, `after a ${second.status} the earlier receipt is gone`);
    assert.ok(texts(h).some(t => second.status === 503 ? t.startsWith('采纳结果尚未确认') : t.includes('本批一组都没有采纳')));
  }
});

test('after a successful batch, a failed reload is never called refreshed; old picks stay disabled until a reload succeeds', async () => {
  let down = true;
  const { world, handler } = scripted({ post: () => adopted(ginger.key), failRead: w => w.reads > 1 && down });
  const h = await setup(handler); await h.mount('mappings');
  pick(h, ginger.key); typeInto(h, '操作者（必填）', '工程测试·师傅');
  h.click('采纳所选 1 组'); await h.flush();
  const receipt = h.all('[data-testid="adoption-receipt"]')[0].textContent;
  assert.match(receipt, /已采纳 1 组/);
  assert.equal(receipt.includes('剩余建议已重新读取'), false, 'the list was not read again');
  assert.ok(texts(h).some(t => t.includes('建议列表没能重新读取')));
  assert.ok(groupsShown(h).every(g => g.querySelector('input').disabled), 'the stale list, adopted group included, cannot be picked');
  assert.ok(h.all('button').find(b => b.textContent.startsWith('采纳所选')).disabled);
  const posts = world.posts.length;
  down = false;
  h.click('重新读取建议'); await h.flush();
  assert.equal(world.posts.length, posts, 'reading again never adopts');
  assert.deepEqual(groupsShown(h).map(g => g.getAttribute('data-key')), [pepper.key]);
  assert.equal(groupsShown(h)[0].querySelector('input').disabled, false);
  assert.equal(texts(h).some(t => t.includes('建议列表没能重新读取')), false);
});

test('a refused batch whose reload also fails keeps everything disabled, then recovers on a successful reload', async () => {
  let down = true;
  const { world, handler } = scripted({ post: () => ({ status: 409, body: { error: { code: 'PREVIEW_CHANGED', message: 'changed', details: { keys: [ginger.key] } } } }), failRead: w => w.reads > 1 && down });
  const h = await setup(handler); await h.mount('mappings');
  pick(h, ginger.key); typeInto(h, '操作者（必填）', '工程测试·师傅');
  h.click('采纳所选 1 组'); await h.flush();
  assert.ok(texts(h).some(t => t.includes('本批一组都没有采纳')));
  assert.ok(texts(h).some(t => t.includes('建议列表没能重新读取')));
  assert.ok(groupsShown(h).every(g => g.querySelector('input').disabled));
  down = false;
  h.click('重新读取建议'); await h.flush();
  assert.equal(world.posts.length, 1);
  assert.ok(groupsShown(h).every(g => !g.querySelector('input').disabled), 'picking works again once the list is fresh');
});

// Astra's check of de84701 (catalog-de84701.json): two quick clicks on 重新读取建议 sent two reads, and the older one,
// arriving last, made an adopted group pickable again (or marked a fresh page as failed). One read at a time, only the
// latest read may change the page, and reading never writes anything.
test('re-reading is one read at a time; a late read cannot undo a newer page; reading never writes', async () => {
  const held = defer();
  const world = { groups: [ginger, pepper], reads: 0, posts: 0 };
  const listed = () => json({ groups: world.groups, totals: { groups: world.groups.length, rows: 4, conflicts: 0 } });
  const handler = (url, init) => {
    if (url.endsWith('/kitchen/proposals')) {
      world.reads++;
      if (world.reads === 2) return json({ error: { code: 'upstream_error', message: 'down' } }, 503);
      if (world.reads === 3) return held.promise.then(listed);
      return listed();
    }
    if (url.endsWith('/kitchen/adoptions') && init.method === 'POST') {
      world.posts++;
      const body = JSON.parse(init.body);
      world.groups = world.groups.filter(group => !body.groups.some(item => item.key === group.key));
      return json({ adoptionId: `a${world.posts}`, created: body.groups.map(item => ({ ingredientId: 'i', name: 'x', key: item.key, rows: 1 })), applied: [{}], skipped: [] }, 201);
    }
    return json({ items: [], nextCursor: null });
  };
  const h = await setup(handler); await h.mount('mappings');
  pick(h, ginger.key); typeInto(h, '操作者（必填）', '工程测试·师傅');
  h.click('采纳所选 1 组'); await h.flush();
  assert.ok(texts(h).some(t => t.includes('建议列表没能重新读取')), 'the refresh after adopting failed');
  h.click('重新读取建议'); await h.flush();
  const again = h.all('button').find(b => b.textContent === '重新读取建议');
  if (again && !again.disabled) { again.click(); await h.flush(); }
  assert.equal(world.reads, 3, 'a second click waits for the read in flight');
  held.resolve(); await h.flush();
  assert.deepEqual(groupsShown(h).map(g => g.getAttribute('data-key')), [pepper.key]);
  pick(h, pepper.key);
  h.click('采纳所选 1 组'); await h.flush();
  assert.equal(world.posts, 2, 'only the two adoptions wrote anything');
  assert.deepEqual(groupsShown(h).map(g => g.getAttribute('data-key')), [], 'nothing adopted comes back');
  assert.ok(texts(h).some(t => t.startsWith('已采纳 1 组') && t.includes('剩余建议已重新读取')));
});
