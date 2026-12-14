import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

// Real page source over a transport-only DOM stub. The Worker contract itself is proven by the
// Worker suite; here an in-memory double speaks the same three endpoints to drive the page.
const esbuild = await import(pathToFileURL(createRequire(createRequire(import.meta.url).resolve('vite/package.json')).resolve('esbuild')).href);
const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(join(tmpdir(), 'cooking-log-page-'));
after(() => rm(temp, { recursive: true, force: true }));
const bundle = await esbuild.build({
  stdin: { contents: `export {render as cookingLog, exportFileName} from './src/pages/admin/cooking-log';
    export {cookingLogHref} from './src/pages/cooking-log-link';
    export {render as admin} from './src/pages/admin';
    export {ensureKitchenAccess, kitchenAccess} from './src/admin/local-access';
    export {clearToken} from './src/admin/token';
    export {inspectReloadSafety} from './src/view-models/reload-safety';
    export {cookingCsv} from '@canteenos/core';`, resolveDir: web },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' },
  define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_LOCAL_MODE: '1', VITE_WORKER_URL: 'https://fixture.invalid' }) },
});
await writeFile(join(temp, 'page.mjs'), bundle.outputFiles[0].text);

const session = new Map();
const downloads = [];
globalThis.sessionStorage = { getItem: k => session.get(k) ?? null, removeItem: k => session.delete(k), setItem: (k, v) => session.set(k, String(v)) };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.document = { body: new Element('body'), activeElement: null, createElement: t => new Element(t), createTextNode: t => new Element('', t) };
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.location = { hash: '' };
globalThis.history = { replaceState() {} };
globalThis.URL.createObjectURL = blob => { downloads.push(blob); return 'blob:cooking-log'; };
globalThis.URL.revokeObjectURL = () => {};
const pages = await import(pathToFileURL(join(temp, 'page.mjs')));

const R = 'a'.repeat(40), PLAN_BLOB = 'b'.repeat(40), TOKEN = 'T'.repeat(43), OLD = '9'.repeat(40);
const PLAN = 'week-2026-50';
const A = '009eb043-5f32-4720-a1ae-ba796bf496eb', B = '3709289a-7bf0-4ff3-9f78-0b517755a254';
const KEY_A = `recipe:${A}`, KEY_B = `recipe:${B}`;
const kbA = `kb-${A.replaceAll('-', '')}-v1`, kbB = `kb-${B.replaceAll('-', '')}-v1`, TOMATO = 'tomato-egg-stir-fry';
const KEY = { [kbA]: KEY_A, [kbB]: KEY_B };
const cell = (date, mealType, dishRef, name, over = {}) => ({ date, mealType, dishRef, recipeKey: KEY[dishRef] ?? `dish:${dishRef}`,
  recipeVersion: dishRef in KEY ? 1 : null, name: name === null ? null : { zh: name }, mealIndex: 0, ...over });
const SLOTS = [
  cell('2026-12-14', 'lunch', kbA, '汤咖喱'), cell('2026-12-14', 'lunch', TOMATO, '番茄炒蛋'), cell('2026-12-14', 'dinner', kbB, '古法羊腩煲'),
  cell('2026-12-15', 'lunch', kbA, '汤咖喱'), cell('2026-12-16', 'breakfast', 'ghost', null, { recipeKey: null, recipeVersion: null }),
].map(s => ({ ...s, refs: [{ dishRef: s.dishRef, recipeVersion: s.recipeVersion }]}));
const done = (date, mealType, recipeKey, dishRef, over = {}) => ({ date, mealType, recipeKey, dishRef, recipeVersion: dishRef in KEY ? 1 : null,
  planRevision: R, status: 'done', updatedAt: '2026-12-14T09:14:00.000Z', revision: 1, ...over });
const keyOf = (r) => JSON.stringify([r.date, r.mealType, r.recipeKey]);

/** Same three endpoints as the Worker, in memory: save conditions, target-state writes, stale-plan refusal. */
function worker() {
  const w = { head: R, planBlobSha: PLAN_BLOB, slots: structuredClone(SLOTS), records: [], blobSha: null, skipped: 0, calls: [], posts: [], gets: 0, onPost: null, onView: null };
  const nameOf = (recipeKey) => w.slots.find(s => s.recipeKey === recipeKey)?.name ?? null;
  const board = () => {
    const counts = new Map();
    for (const r of w.records) if (r.status === 'done') counts.set(r.recipeKey, (counts.get(r.recipeKey) ?? 0) + 1);
    return [...counts].map(([recipeKey, count]) => ({ recipeKey, count, name: nameOf(recipeKey) }))
      .sort((a, b) => b.count - a.count || a.recipeKey.localeCompare(b.recipeKey));
  };
  const offMenu = () => w.records.filter(r => r.status === 'done' && !w.slots.some(s => keyOf(s) === keyOf(r))).map(record => ({ record, planBlobSha: PLAN_BLOB }));
  const result = (unchanged, record = null) => ({ ok: true, commit: w.head, blobSha: w.blobSha, unchanged, warnings: [], revision: R, record,
    log: { blobSha: w.blobSha, records: structuredClone(w.records) }, records: structuredClone(w.records), leaderboard: board(), offMenu: offMenu() });
  // 与 Worker 一致：没指定版本时格子依据当前提交，所以 revision 就是 commit
  w.view = (revision = w.head) => ({ ok: true, commit: w.head, revision, planBlobSha: w.planBlobSha, plan: { id: PLAN, name: { zh: '第 50 周菜单' }, weeks: ['2026-12-14'] },
    slots: w.slots, log: { blobSha: w.blobSha, records: structuredClone(w.records) }, leaderboard: board(), offMenu: offMenu(), skipped: w.skipped });
  w.export = () => ({ ok: true, format: 'canteenos-cooking-log', version: 1, generatedAt: '2026-12-14T09:14:00.000Z', commit: w.head,
    records: w.records.map(r => ({ ...r, planId: PLAN, name: nameOf(r.recipeKey) })), leaderboard: board(), skipped: w.skipped });
  w.post = (change, headers) => {
    const conflict = (path = '') => ({ status: 409, body: { ok: false, errors: [{ path, code: 'conflict', message: 'changed' }] } });
    if (headers.get('If-None-Match') === '*' ? w.blobSha !== null : headers.get('If-Match') !== w.blobSha) return conflict();
    if (change.planBlobSha !== w.planBlobSha) return conflict('/planBlobSha');
    const current = w.records.find(r => r.date === change.date && r.mealType === change.mealType && r.dishRef === change.dishRef);
    if (current?.status === change.status || (!current && change.status === 'undone')) return { status: 200, body: result(true) };
    const slot = w.slots.find(s => s.date === change.date && s.mealType === change.mealType && s.dishRef === change.dishRef);
    // 换走的菜没有格子了，撤销按已有记录自己的身份写；Worker 另外核它那一版计划的指纹。
    if (!slot && !(current && change.status === 'undone')) return { status: 422, body: { ok: false, errors: [{ path: '/dishRef', code: 'unresolved_reference', message: 'x' }] } };
    const record = { ...done(change.date, change.mealType, slot?.recipeKey ?? current.recipeKey, change.dishRef), status: change.status, revision: (current?.revision ?? 0) + 1 };
    w.records = current ? w.records.map(r => r === current ? record : r) : [...w.records, record];
    w.blobSha = 'c'.repeat(39) + String(w.records.length); w.head = 'e'.repeat(40);
    return { status: 200, body: result(false, record) };
  };
  return w;
}

let serve;
globalThis.fetch = (...args) => serve(...args);
function connect(w, role) {
  serve = async (raw, init = {}) => {
    const url = new URL(raw), method = init.method ?? 'GET', headers = new Headers(init.headers);
    const call = { url, method, headers, body: typeof init.body === 'string' ? JSON.parse(init.body) : null };
    w.calls.push(call);
    // 与真实本机服务一致：采购账户也共享厨房（能排菜），只是没有「能记实做」这个标志。
    if (url.pathname === '/local/capabilities') return Response.json({ canManageKitchen: true, ...(role === 'legacy' ? {} : { canRecordCooking: role !== 'buyer' }) });
    if (url.pathname === `/cooking-logs/${PLAN}` && method === 'GET') { w.gets++; const custom = await w.onView?.(call); return Response.json(custom ?? w.view(url.searchParams.get('revision') ?? undefined)); }
    if (url.pathname === `/cooking-logs/${PLAN}` && method === 'POST') {
      w.posts.push(call);
      const custom = await w.onPost?.(call);
      if (custom === 'network') throw new TypeError('Failed to fetch');
      if (custom) return Response.json(custom.body, { status: custom.status });
      const outcome = w.post(call.body, headers);
      return Response.json(outcome.body, { status: outcome.status });
    }
    if (url.pathname === '/cooking-logs' && method === 'GET') return Response.json(w.export());
    return Response.json({}, { status: 404 });
  };
}
const cookingCalls = (w) => w.calls.filter(c => c.url.pathname.startsWith('/cooking-logs'));

async function open(w, { rest = '', lang = 'zh', hash = `#/admin/cooking-log?plan=${PLAN}`, role = 'chef', via = 'page', token = TOKEN } = {}) {
  pages.clearToken(); downloads.length = 0;
  if (token) session.set('canteenos.token', token);
  connect(w, role); await pages.ensureKitchenAccess(); location.hash = hash;
  const el = new Element('section'); document.body.append(el); const coverage = [];
  const ctx = { lang, t: k => k, route: 'admin', rest, planId: PLAN, refreshLocalPublication: async () => {}, publication: null, publicationError: null, data: {},
    planSelection: { id: PLAN, choices: [], href: (page, r = '') => `#/${page}${r ? `/${r}` : ''}?plan=${PLAN}` }, setReloadCoverage: value => coverage.push(value) };
  await (via === 'page' ? pages.cookingLog(el, ctx, rest) : pages.admin(el, ctx));
  return { el, coverage };
}
const turn = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, label) { for (let i = 0; i < 800 && !predicate(); i++) await turn(); assert.ok(predicate(), `等不到：${label}`); }
const box = (el, date, meal, dish) => el.querySelectorAll('input[data-cooking-cell]').find(i => i.dataset.date === date && i.dataset.meal === meal && i.dataset.dish === dish);
const state = (input) => input.parentElement.getAttribute('data-state');
const shown = (el, cell) => box(el, ...cell);
const count = (el, recipeKey) => el.querySelector(`[data-recipe="${recipeKey}"]`)?.querySelector('.adm-cooking-count')?.textContent ?? null;
const alerts = (el) => el.querySelectorAll('[role="alert"]').map(n => n.textContent);
const loaded = (w, el) => until(() => box(el, '2026-12-14', 'lunch', kbA) && !alerts(el).length, '格子画出来');
const LUNCH_A = ['2026-12-14', 'lunch', kbA];

test('默认未确认：一周七天按日、餐次画出格子，一格一个复选框且都没勾；读不到菜谱的格只能看', async () => {
  const w = worker(); const { el, coverage } = await open(w);
  await loaded(w, el);
  const root = el.querySelector('[data-cooking-log]');
  assert.deepEqual([root.getAttribute('data-cooking-log'), root.getAttribute('data-cooking-week')], [PLAN, '2026-12-14'], '默认打开这份计划的第一周');
  assert.deepEqual(el.querySelectorAll('.adm-cooking-day').map(d => d.dataset.date), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  const boxes = el.querySelectorAll('input[data-cooking-cell]');
  assert.equal(boxes.length, 5, '一行一个复选框');
  assert.ok(boxes.every(b => b.checked === false && ['unconfirmed', 'unavailable'].includes(state(b))));
  assert.deepEqual([state(box(el, ...LUNCH_A)), box(el, ...LUNCH_A).disabled], ['unconfirmed', false]);
  const ghost = box(el, '2026-12-16', 'breakfast', 'ghost');
  assert.deepEqual([state(ghost), ghost.disabled], ['unavailable', true]);
  for (const text of ['汤咖喱', '番茄炒蛋', '古法羊腩煲', '早餐', '午餐', '晚餐', '次数榜', '还没有确认过任何一道菜', '12月14日', '导出 JSON', '导出 CSV']) assert.ok(el.textContent.includes(text), text);
  assert.doesNotMatch(el.textContent, /已撤销/);
  assert.deepEqual(cookingCalls(w).map(c => c.method), ['GET'], '打开页面只读一次');
  assert.deepEqual([...new Set(coverage)], ['tracked'], '读出格子后整页更新仍由这一页的保存状态把关');
});

test('勾选：第一次带 If-None-Match 和所见的计划版本与 blobSha；再点是撤销，带记录修订；次数随之增减', async () => {
  const w = worker(); const { el } = await open(w);
  await loaded(w, el);
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1 && state(shown(el, LUNCH_A)) === 'done', '第一格存好');
  assert.deepEqual(w.posts[0].body, { date: '2026-12-14', mealType: 'lunch', dishRef: kbA, planRevision: R, planBlobSha: PLAN_BLOB, status: 'done' });
  assert.equal(w.posts[0].headers.get('If-None-Match'), '*');
  assert.equal(w.posts[0].headers.get('If-Match'), null);
  assert.deepEqual([shown(el, LUNCH_A).checked, count(el, KEY_A)], [true, '1']);
  const tomatoCell = ['2026-12-14', 'lunch', TOMATO];
  shown(el, tomatoCell).click();
  await until(() => w.posts.length === 2 && state(shown(el, tomatoCell)) === 'done', '旧菜也能勾');
  assert.equal(w.posts[1].body.dishRef, TOMATO);
  assert.deepEqual([count(el, KEY_A), count(el, `dish:${TOMATO}`)], ['1', '1']);
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 3 && state(shown(el, LUNCH_A)) === 'undone', '撤销存好');
  assert.equal(w.posts[2].body.status, 'undone');
  assert.equal(w.posts[2].headers.get('If-Match'), 'c'.repeat(39) + '2', '撤销带最近一次读到的记录修订');
  assert.deepEqual([shown(el, LUNCH_A).checked, count(el, KEY_A), count(el, `dish:${TOMATO}`)], [false, null, '1']);
  assert.match(shown(el, LUNCH_A).parentElement.textContent, /已撤销/);
  assert.equal(w.gets, 1, '顺利的保存不用重读');
});

test('保存成功后页面仍是最新版：不误报「较早的一版」，下一次勾选带新的提交号；之后菜单被改才按最新菜单重读', async () => {
  const w = worker(); const { el } = await open(w);
  await loaded(w, el);
  const version = () => el.querySelector('.adm-cooking-version');
  const current = () => version() && version().textContent.includes('正在看较早的一版菜单');
  assert.equal(current(), false, '打开时是最新版');
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1 && state(shown(el, LUNCH_A)) === 'done', '第一格存好');
  assert.equal(current(), false, '保存一次后仍是最新版，不误报');
  assert.ok(version().textContent.includes('e'.repeat(40)), '版本栏显示保存后的提交');
  // 之后别处改了计划：这一格还在，应重读最新菜单后带最新坐标重放，而不是请师傅「回到最新版」
  w.onPost = () => { w.onPost = null; w.planBlobSha = 'd'.repeat(40); return { status: 409, body: { ok: false, errors: [{ path: '/planBlobSha', code: 'conflict', message: 'stale' }] } }; };
  shown(el, tomatoCell()).click();
  await until(() => w.posts.length === 3 && state(shown(el, tomatoCell())) === 'done', '带最新坐标重放成功');
  assert.deepEqual([w.posts[1].body.planRevision, w.posts[1].body.planBlobSha], ['e'.repeat(40), 'b'.repeat(40)], '勾选带保存后的提交号');
  assert.deepEqual([w.posts[2].body.planRevision, w.posts[2].body.planBlobSha], ['e'.repeat(40), 'd'.repeat(40)], '重放带重读到的最新菜单坐标');
  assert.equal(w.gets, 2, '只重读一次');
  assert.deepEqual(alerts(el), []);
  assert.equal(current(), false);
  function tomatoCell() { return ['2026-12-14', 'lunch', TOMATO]; }
});

test('同一次连点只发一个请求：保存中这一格不能再点、也不多记；保存期间整页更新被拦下', async () => {
  const w = worker(); const { el } = await open(w);
  await loaded(w, el);
  let release; const gate = new Promise(resolve => { release = resolve; });
  w.onPost = async (call) => { await gate; return w.post(call.body, call.headers); };
  shown(el, LUNCH_A).click(); shown(el, LUNCH_A).click();
  await until(() => state(shown(el, LUNCH_A)) === 'pending', '进入保存中');
  assert.deepEqual([shown(el, LUNCH_A).disabled, shown(el, LUNCH_A).checked, state(shown(el, LUNCH_A))], [true, true, 'pending']);
  shown(el, LUNCH_A).click();
  assert.equal(w.posts.length, 1, '保存中的连点不再发请求');
  assert.equal(pages.inspectReloadSafety().reason, 'saving');
  release();
  await until(() => state(shown(el, LUNCH_A)) === 'done', '存好');
  assert.deepEqual([w.posts.length, shown(el, LUNCH_A).disabled, count(el, KEY_A)], [1, false, '1']);
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
});

test('409 后先重读比较：那一格已是目标状态就完成；没到目标状态才带新条件重放一次，再失败就如实显示', async () => {
  const conflict = { status: 409, body: { ok: false, errors: [{ path: '', code: 'conflict', message: 'changed' }] } };
  // (a) 另一台设备已经勾了同一格
  const a = worker();
  a.onPost = () => { a.onPost = null; a.records = [done(...LUNCH_A.slice(0, 2), KEY_A, kbA)]; a.blobSha = 'f'.repeat(40); return conflict; };
  const first = await open(a);
  await loaded(a, first.el);
  shown(first.el, LUNCH_A).click();
  await until(() => state(shown(first.el, LUNCH_A)) === 'done', '按重读结果确认已完成');
  assert.deepEqual([a.posts.length, a.gets, count(first.el, KEY_A)], [1, 2, '1'], '重读后不再重放');
  assert.deepEqual(alerts(first.el), []);
  // (b) 别人勾了另一格：重读后带新条件重放一次
  const b = worker();
  const dinner = { date: '2026-12-14', mealType: 'dinner', dishRef: kbB, planRevision: R, planBlobSha: PLAN_BLOB, status: 'done' };
  b.onPost = () => { b.onPost = null; b.post(dinner, new Headers({ 'If-None-Match': '*' })); return conflict; };
  const second = await open(b);
  await loaded(b, second.el);
  shown(second.el, LUNCH_A).click();
  await until(() => b.posts.length === 2 && state(shown(second.el, LUNCH_A)) === 'done', '重放成功');
  assert.equal(b.posts[1].headers.get('If-Match'), 'c'.repeat(39) + '1', '重放带重读到的记录修订');
  assert.deepEqual(b.posts[1].body, b.posts[0].body, '重放的是同一次勾选：记录冲突只重读正在看的那一版，坐标不变');
  assert.equal(b.posts[1].headers.get('If-None-Match'), null);
  assert.deepEqual([count(second.el, KEY_A), count(second.el, KEY_B)], ['1', '1']);
  assert.equal(b.gets, 2, '只重读一次');
  // (c) 重放也失败：不再有第三次，按重读到的样子显示，并说明原因
  const c = worker();
  c.onPost = (call) => { c.onPost = () => conflict; c.records = [done('2026-12-14', 'dinner', KEY_B, kbB)]; c.blobSha = 'f'.repeat(40); return conflict; };
  const third = await open(c);
  await loaded(c, third.el);
  shown(third.el, LUNCH_A).click();
  await until(() => c.posts.length === 2 && alerts(third.el).length === 1 && state(shown(third.el, LUNCH_A)) === 'unconfirmed', '重放失败后说明');
  await turn();
  assert.equal(c.posts.length, 2, '最多重放一次');
  assert.deepEqual([state(shown(third.el, LUNCH_A)), count(third.el, KEY_B)], ['unconfirmed', '1']);
  assert.match(alerts(third.el)[0], /有人改过/);
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
});

test('请求断线：先重读核实。服务端已记下就按已记下处理；没记下就恢复原状并提示，不多发请求', async () => {
  const landed = worker();
  landed.onPost = (call) => { landed.onPost = null; landed.post(call.body, call.headers); return 'network'; };
  const first = await open(landed);
  await loaded(landed, first.el);
  shown(first.el, LUNCH_A).click();
  await until(() => state(shown(first.el, LUNCH_A)) === 'done', '重读后看到已记下');
  assert.deepEqual([landed.posts.length, landed.gets, alerts(first.el)], [1, 2, []]);
  const lost = worker();
  lost.onPost = () => 'network';
  const second = await open(lost);
  await loaded(lost, second.el);
  shown(second.el, LUNCH_A).click();
  await until(() => alerts(second.el).length === 1 && state(shown(second.el, LUNCH_A)) === 'unconfirmed', '重读后看到没记下');
  assert.equal(lost.posts.length, 1);
  assert.match(alerts(second.el)[0], /连不上后台/);
  assert.equal(count(second.el, KEY_A), null);
  // 重读也失败（断网）：如实提示，恢复原状，不留未核实的操作
  const offline = worker();
  offline.onPost = () => 'network'; offline.onView = () => { if (offline.posts.length) throw new TypeError('offline'); };
  const third = await open(offline);
  await loaded(offline, third.el);
  shown(third.el, LUNCH_A).click();
  await until(() => alerts(third.el).length === 1 && state(shown(third.el, LUNCH_A)) === 'unconfirmed', '提示读不到');
  assert.deepEqual([offline.posts.length, pages.inspectReloadSafety().reason], [1, 'clear']);
});

test('明确被拒的保存不改样子：显示原因，不重读、不重试；链接失效回锁屏', async () => {
  const refused = worker();
  refused.onPost = () => ({ status: 422, body: { ok: false, errors: [{ path: '/dishRef', code: 'unresolved_reference', message: 'x' }] } });
  const { el } = await open(refused);
  await loaded(refused, el);
  shown(el, LUNCH_A).click();
  await until(() => alerts(el).length === 1, '显示原因');
  assert.match(alerts(el)[0], /资料不可用/);
  assert.deepEqual([state(shown(el, LUNCH_A)), refused.posts.length, refused.gets, shown(el, LUNCH_A).disabled], ['unconfirmed', 1, 1, false]);
  const buyer = worker();
  buyer.onPost = () => ({ status: 403, body: { ok: false, errors: [{ path: '', code: 'forbidden', message: '' }] } });
  const denied = await open(buyer);
  await loaded(buyer, denied.el);
  shown(denied.el, LUNCH_A).click();
  await until(() => alerts(denied.el).length === 1, '显示无权限');
  assert.match(alerts(denied.el)[0], /不能做这件事/);
  const expired = worker();
  expired.onPost = () => ({ status: 401, body: { ok: false, errors: [{ path: '', code: 'unauthorized', message: '' }] } });
  const stale = await open(expired);
  await loaded(expired, stale.el);
  shown(stale.el, LUNCH_A).click();
  await until(() => session.has('canteenos.token') === false, '令牌被清掉');
  assert.ok(stale.el.querySelector('.adm-lock'), '回到锁屏');
  assert.equal(stale.el.querySelectorAll('input[data-cooking-cell]').length, 0, '私有内容不再显示');
});

test('迟到的旧勾选：菜单已改。这道菜还在就重读后带最新坐标重放一次；已被换走就按最新菜单重画并说明', async () => {
  const stale = () => ({ status: 409, body: { ok: false, errors: [{ path: '/planBlobSha', code: 'conflict', message: 'stale' }] } });
  // (a) 别处改了计划，这一格还在
  const kept = worker();
  kept.onPost = () => { kept.onPost = null; kept.planBlobSha = 'd'.repeat(40); return stale(); };
  const first = await open(kept);
  await loaded(kept, first.el);
  shown(first.el, LUNCH_A).click();
  await until(() => kept.posts.length === 2 && state(shown(first.el, LUNCH_A)) === 'done', '带最新坐标重放成功');
  assert.deepEqual([kept.posts[1].body.planRevision, kept.posts[1].body.planBlobSha], [R, 'd'.repeat(40)]);
  assert.equal(kept.posts[1].headers.get('If-None-Match'), '*', '记录文件还没建，重放仍是新建');
  assert.deepEqual([kept.gets, alerts(first.el)], [2, []]);
  // (b) 这一格已被换走
  const w = worker();
  w.onPost = () => {
    w.onPost = null;
    w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'lunch' && s.dishRef === kbA));
    w.planBlobSha = 'd'.repeat(40);
    return stale();
  };
  const { el } = await open(w);
  await loaded(w, el);
  shown(el, LUNCH_A).click();
  await until(() => alerts(el).length === 1 && shown(el, LUNCH_A) === undefined, '按最新菜单重画');
  assert.equal(w.posts.length, 1, '不重放');
  assert.match(alerts(el)[0], /菜单计划已更新/);
  assert.equal(el.querySelectorAll('input[data-cooking-cell]').length, 4);
  assert.ok(box(el, '2026-12-14', 'lunch', TOMATO), '别的格子还在');
});

test('换菜后可撤销历史：不在这一版菜单里的实做记录单独列出，带它自己的计划坐标撤销', async () => {
  const w = worker();
  w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'lunch' && s.dishRef === kbA));
  w.records = [done('2026-12-14', 'lunch', KEY_A, kbA)]; w.blobSha = 'f'.repeat(40);
  const { el } = await open(w);
  await until(() => el.querySelector('[data-cooking-off-menu]'), '列出离开菜单的记录');
  assert.equal(shown(el, LUNCH_A), undefined, '换走的菜不再出现在格子里');
  assert.equal(count(el, KEY_A), '1', '撤销之前仍计一次');
  assert.match(el.querySelector('[data-cooking-off-menu]').textContent, /已不在这版菜单里[\s\S]*汤咖喱/);
  el.querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 1 && el.querySelector('[data-cooking-off-menu]') === null, '撤销存好');
  assert.deepEqual(w.posts[0].body, { date: '2026-12-14', mealType: 'lunch', dishRef: kbA, planRevision: R, planBlobSha: PLAN_BLOB, status: 'undone' });
  assert.equal(w.posts[0].headers.get('If-Match'), 'f'.repeat(40));
  assert.equal(count(el, KEY_A), null);
});

test('在旧版视图里撤销历史记录：带记录自己那版计划的坐标，不误报迟到，视图仍是旧版', async () => {
  const w = worker();
  w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'lunch' && s.dishRef === kbA));
  w.records = [done('2026-12-14', 'lunch', KEY_A, kbA, { planRevision: OLD })]; w.blobSha = 'f'.repeat(40);
  const { el } = await open(w, { hash: `#/admin/cooking-log?plan=${PLAN}&revision=${OLD}` });
  await until(() => el.querySelector('[data-cooking-undo]'), '列出离开菜单的记录');
  assert.equal(w.posts.length, 0);
  el.querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 1 && el.querySelector('[data-cooking-off-menu]') === null, '撤销存好');
  assert.deepEqual([w.posts[0].body.planRevision, w.posts[0].body.planBlobSha, w.posts[0].body.status], [OLD, PLAN_BLOB, 'undone']);
  assert.deepEqual([w.gets, alerts(el)], [1, []]);
  assert.ok(el.querySelector('.adm-cooking-version').textContent.includes('正在看较早的一版菜单'), '撤销之后看的仍是旧版');
});

test('换周：上一周、下一周的链接带着计划和菜单版本；没排菜的一周如实说明；地址不对就不发请求', async () => {
  const w = worker();
  const { el } = await open(w, { hash: `#/admin/cooking-log?plan=${PLAN}&revision=${OLD}` });
  await loaded(w, el);
  const link = (name) => el.querySelector(`[data-cooking-week-link="${name}"]`).getAttribute('href');
  assert.equal(link('prev'), `#/admin/cooking-log/2026-12-07?plan=${PLAN}&revision=${OLD}`);
  assert.equal(link('next'), `#/admin/cooking-log/2026-12-21?plan=${PLAN}&revision=${OLD}`);
  assert.match(el.textContent, /较早的一版菜单/);
  assert.equal(el.querySelector('[data-cooking-week-link="planned"]'), null, '看的已是排菜的那一周，不必再给「回到排菜的那一周」');
  const empty = worker();
  const next = await open(empty, { rest: '2026-12-21' });
  await until(() => next.el.querySelector('[data-cooking-log]')?.getAttribute('data-cooking-week') === '2026-12-21', '打开下一周');
  assert.match(next.el.textContent, /这一周没有排菜/);
  assert.equal(next.el.querySelector('[data-cooking-week-link="planned"]').getAttribute('href'), `#/admin/cooking-log/2026-12-14?plan=${PLAN}`);
  for (const rest of ['2026-12-17', '2026-02-30', 'cooking-log/x']) {
    const bad = worker();
    const { el } = await open(bad, { rest, via: 'page' });
    assert.match(el.textContent, /这一周的地址不对/, rest);
    assert.equal(el.querySelectorAll('a').find(a => a.getAttribute('href') === `#/admin/cooking-log?plan=${PLAN}`).textContent, '打开实做记录');
    assert.equal(cookingCalls(bad).length, 0, '地址不对就不读');
  }
});

test('切换语言：整页文案跟着换，格子内容不变', async () => {
  const w = worker();
  const en = await open(w, { lang: 'en' });
  await loaded(w, en.el);
  for (const text of ['Cooking log', 'Lunch', 'Dinner', 'Times cooked', 'Export CSV', 'No dish has been marked as cooked yet', 'Dec 14']) assert.ok(en.el.textContent.includes(text), text);
  assert.doesNotMatch(en.el.textContent, /次数榜|午餐/);
  const uk = await open(worker(), { lang: 'uk' });
  await until(() => box(uk.el, ...LUNCH_A), '乌语页面');
  for (const text of ['Журнал приготування', 'Обід', 'Вечеря', 'Експортувати CSV']) assert.ok(uk.el.textContent.includes(text), text);
  assert.equal(uk.el.textContent.split('Експортувати').length - 1, 2, '两个导出按钮各写各的格式');
  assert.ok(uk.el.textContent.includes('Експортувати JSON'));
  assert.ok(uk.el.textContent.includes('汤咖喱'), '内容语言与界面语言分开');
});

test('导出：JSON 与 CSV 来自同一份明细，CSV 用 core 的同一个函数生成；失败时说明且不下载', async () => {
  const w = worker();
  w.records = [done(...LUNCH_A.slice(0, 2), KEY_A, kbA), done('2026-12-14', 'lunch', `dish:${TOMATO}`, TOMATO)]; w.blobSha = 'f'.repeat(40);
  const { el } = await open(w);
  await until(() => count(el, KEY_A) === '1', '读出记录');
  el.querySelector('[data-cooking-export="json"]').click();
  await until(() => downloads.length === 1, '下载 JSON');
  const document = JSON.parse(await downloads[0].text());
  assert.deepEqual(Object.keys(document).sort(), ['commit', 'format', 'generatedAt', 'leaderboard', 'records', 'version']);
  assert.deepEqual(document.leaderboard.map(r => [r.recipeKey, r.count]), [[`dish:${TOMATO}`, 1], [KEY_A, 1]], '同数时按身份排，顺序稳定');
  assert.equal(document.records.length, 2);
  el.querySelector('[data-cooking-export="csv"]').click();
  await until(() => downloads.length === 2, '下载 CSV');
  // Blob.text() 按规范剥掉开头的 BOM，所以字节和文字分开核：BOM 让表格软件按 UTF-8 读中文。
  assert.deepEqual([...new Uint8Array(await downloads[1].arrayBuffer()).slice(0, 3)], [0xEF, 0xBB, 0xBF]);
  const csv = await downloads[1].text();
  assert.equal(`\uFEFF${csv}`, pages.cookingCsv(document.records), 'CSV 由刚导出的同一份明细生成');
  assert.ok(csv.startsWith('planId,date,mealType,recipeKey,dishRef,recipeVersion,planRevision,status,updatedAt,revision,name\r\n'));
  assert.equal(cookingCalls(w).filter(c => c.url.pathname === '/cooking-logs').length, 2, '每次导出读一次');
  const denied = worker();
  const refused = await open(denied);
  await loaded(denied, refused.el);
  const serve403 = serve;
  serve = async (raw, init) => new URL(raw).pathname === '/cooking-logs' ? Response.json({ ok: false, errors: [{ path: '', code: 'forbidden', message: '' }] }, { status: 403 }) : serve403(raw, init);
  refused.el.querySelector('[data-cooking-export="csv"]').click();
  await until(() => alerts(refused.el).length === 1, '说明导出被拒');
  assert.equal(downloads.length, 0);
  assert.equal(refused.el.querySelector('[data-cooking-export="csv"]').disabled, false, '按钮恢复可用');
  assert.match(pages.exportFileName('csv', '2026-12-14'), /^cooking-log-2026-12-14\.csv$/);
});

test('别的计划的记录文件读不出来时如实说明；会话结束就清掉页面', async () => {
  const w = worker(); w.skipped = 2;
  const { el } = await open(w);
  await until(() => el.textContent.includes('2 份计划'), '说明跳过了几份');
  assert.equal(pages.kitchenAccess(), true);
  pages.clearToken();
  assert.equal(el.textContent.includes('汤咖喱'), false, '退出后不再显示私有内容');
  assert.equal(el.querySelectorAll('input[data-cooking-cell]').length, 0);
});

test('入口与权限：没有令牌只画锁屏且一次请求都不发；本机采购账户进不了这一页', async () => {
  const w = worker();
  const locked = await open(w, { via: 'admin', token: null });
  assert.ok(locked.el.querySelector('.adm-lock'));
  assert.equal(w.calls.length, 0);
  // 本机采购账户共享厨房（能排菜、能发布），但不能记实做：进到这一页一次都不读
  const buyer = worker();
  const { el, coverage } = await open(buyer, { role: 'buyer' });
  assert.equal(cookingCalls(buyer).length, 0, '采购账户一次都不读');
  assert.equal(el.querySelectorAll('input[data-cooking-cell]').length, 0, '没有可勾的格');
  assert.equal(downloads.length, 0);
  assert.match(el.textContent, /只有师傅和管理员能查看和勾选实做记录/);
  assert.deepEqual([el.querySelector('[data-cooking-export]'), el.querySelector('[data-cooking-log]')], [null, null], '没有导出入口，也不登记整页更新的把关');
  assert.deepEqual(coverage, ['read-only']);
  // 服务没给这个标志（旧版本机服务）：按不能处理，不放行
  const legacy = worker();
  const old = await open(legacy, { role: 'legacy' });
  assert.equal(cookingCalls(legacy).length, 0, '没有标志就不读');
  assert.match(old.el.textContent, /只有师傅和管理员/);
  assert.deepEqual(old.coverage, ['read-only']);
});

test('分发器把 #/admin/cooking-log/<周一> 交给这一屏；壳层标题、窄屏样式和菜单入口都在各自文件里', async () => {
  const w = worker();
  const { el } = await open(w, { via: 'admin', rest: 'cooking-log/2026-12-14' });
  await until(() => el.querySelector('[data-cooking-log]')?.getAttribute('data-cooking-week') === '2026-12-14', '经分发器打开');
  assert.ok(box(el, ...LUNCH_A));
  const read = (file) => readFile(join(web, file), 'utf8');
  const dispatcher = await read('src/pages/admin.ts');
  assert.match(dispatcher, /"cooking-log": \(\) => import\("\.\/admin\/cooking-log\.js"\)/);
  assert.match(dispatcher, /case "cooking-log":/);
  const shell = await read('src/shell.ts');
  assert.match(shell, /section==='cooking-log'/);
  assert.match(shell, /实做记录',\s*'Cooking log',\s*'Журнал приготування'/);
  const css = await read('src/pages/admin/cooking-log.css');
  assert.match(css, /\.adm-cooking-days\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(\s*min\(\d+px,\s*100%\),\s*1fr\)\)/, '日卡片按可用宽度自动分列，窄屏自然成一列');
  assert.match(css, /@media\s*\(max-width:\s*480px\)\s*\{[^}]*\.adm-cooking/);
  assert.match(css, /\.adm-cooking-slot input\[type="checkbox"\]\s*\{[^}]*min-height:\s*44px|\.adm-cooking-slot\s*\{[^}]*min-height:\s*44px/, '勾选目标不小于 44px');
});

test('实做记录页的地址：带计划，可带周一和菜单版本；无效的部分不进地址', async () => {
  assert.equal(pages.cookingLogHref(PLAN), `#/admin/cooking-log?plan=${PLAN}`);
  assert.equal(pages.cookingLogHref(PLAN, '2026-12-14'), `#/admin/cooking-log/2026-12-14?plan=${PLAN}`);
  assert.equal(pages.cookingLogHref(PLAN, '2026-12-14', OLD), `#/admin/cooking-log/2026-12-14?plan=${PLAN}&revision=${OLD}`);
  assert.equal(pages.cookingLogHref(PLAN, null, 'abc'), `#/admin/cooking-log?plan=${PLAN}`, '版本不是提交号就不带');
  assert.equal(pages.cookingLogHref('Bad_Id'), '#/admin/cooking-log', '计划标识不合法就不带');
});
