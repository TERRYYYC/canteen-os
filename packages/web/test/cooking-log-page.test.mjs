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
const ref = (dishRef) => ({ dishRef, recipeVersion: dishRef in KEY ? 1 : null });
const done = (date, mealType, recipeKey, dishRef, over = {}) => ({ date, mealType, recipeKey, refs: [ref(dishRef)], planRevision: R,
  status: 'done', updatedAt: '2026-12-14T09:14:00.000Z', revision: 1, ...over });
const keyOf = (r) => JSON.stringify([r.date, r.mealType, r.recipeKey]);

/**
 * Same three endpoints as the Worker, in memory: save conditions, target-state writes, stale-plan refusal.
 * w.menus 记各个菜单版本上的格子（默认只有 R 这一版）；w.slots 是当前这一版。w.planBlobs 是各版本计划文件的指纹。
 * w.elsewhere 是别的计划里仍是 done 的记录：不在这份计划的记录里，只进次数榜和导出（次数跨计划累计）。
 */
function worker() {
  const w = { head: R, planBlobSha: PLAN_BLOB, slots: structuredClone(SLOTS), menus: new Map(), planBlobs: new Map(), records: [], elsewhere: [], blobSha: null, skipped: 0, calls: [], posts: [], gets: 0, onPost: null, onView: null,
    renamed: new Map() };
  const slotsAt = (revision) => w.menus.get(revision) ?? w.slots;
  const planBlobAt = (revision) => w.planBlobs.get(revision) ?? w.planBlobSha;
  const nameOf = (recipeKey) => w.slots.find(s => s.recipeKey === recipeKey)?.name ?? null;
  /** 现名：次数榜用的。w.renamed 是别的管理员改过、而菜单上已经没有格子的菜的现名。 */
  const currentName = (recipeKey) => w.renamed.get(recipeKey) ?? nameOf(recipeKey);
  /** 与 Worker 一致（recordedName）：历史条目和逐条导出的菜名按原确认那一版菜单、按它的固定引用解析；读不到为 null。 */
  const recordedName = (record) => slotsAt(record.planRevision).find(s => s.refs.some(x => record.refs.some(y => y.dishRef === x.dishRef)))?.name ?? null;
  const board = () => {
    const counts = new Map();
    for (const r of [...w.records, ...w.elsewhere]) if (r.status === 'done') counts.set(r.recipeKey, (counts.get(r.recipeKey) ?? 0) + 1);
    return [...counts].map(([recipeKey, count]) => ({ recipeKey, count, name: currentName(recipeKey) }))
      .sort((a, b) => b.count - a.count || a.recipeKey.localeCompare(b.recipeKey));
  };
  const offMenuAt = (slots) => w.records.filter(r => r.status === 'done' && !slots.some(s => keyOf(s) === keyOf(r))).map(record => ({ record, planBlobSha: PLAN_BLOB, name: recordedName(record) }));
  /**
   * 与 Worker 的回执一致：只由提交之前的读取和这次提交的结果组成。revision / log / offMenu 是上一版 Worker 会带、
   * 现在不再带的字段：那份 offMenu 按请求里的那一版菜单算，撤销历史菜时就是一版旧菜单，和页面画的对不上。
   * 这里照旧带着，证明页面不靠它。
   */
  const result = (unchanged, record = null, seen = R) => ({ ok: true, commit: w.head, blobSha: w.blobSha, unchanged, warnings: [], planBlobSha: w.planBlobSha, record,
    records: structuredClone(w.records), leaderboard: board(),
    revision: seen, log: { blobSha: w.blobSha, records: structuredClone(w.records) }, offMenu: offMenuAt(slotsAt(seen)) });
  // 与 Worker 一致：没指定版本时格子依据当前提交，所以 revision 就是 commit；格子按所读的那一版菜单，记录和次数榜是当前的
  w.view = (revision = w.head) => ({ ok: true, commit: w.head, revision, planBlobSha: planBlobAt(revision), plan: { id: PLAN, name: { zh: '第 50 周菜单' }, weeks: ['2026-12-14'] },
    slots: slotsAt(revision), log: { blobSha: w.blobSha, records: structuredClone(w.records) }, leaderboard: board(), offMenu: offMenuAt(slotsAt(revision)), skipped: w.skipped });
  w.export = () => ({ ok: true, format: 'canteenos-cooking-log', version: 1, generatedAt: '2026-12-14T09:14:00.000Z', commit: w.head,
    records: [...w.records.map(r => ({ ...r, planId: PLAN, name: recordedName(r) ?? currentName(r.recipeKey) })), ...w.elsewhere.map(r => ({ ...r, planId: 'week-2026-49', name: recordedName(r) ?? currentName(r.recipeKey) }))],
    leaderboard: board(), skipped: w.skipped });
  w.post = (change, headers) => {
    const conflict = (path = '') => ({ status: 409, body: { ok: false, errors: [{ path, code: 'conflict', message: 'changed' }] } });
    if (headers.get('If-None-Match') === '*' ? w.blobSha !== null : headers.get('If-Match') !== w.blobSha) return conflict();
    // 与 Worker 一致：只有新确认要求菜单仍是看到的这一份；撤销历史记录不受此限。
    if (change.status === 'done' && change.planBlobSha !== w.planBlobSha) return conflict('/planBlobSha');
    // 与 Worker 一致：一格 = 日期 + 餐次 + 稳定身份。在菜单上的按格子找；已离开菜单的按它的引用找。
    const slot = w.slots.find(s => s.date === change.date && s.mealType === change.mealType && s.dishRef === change.dishRef);
    const current = w.records.find(r => r.date === change.date && r.mealType === change.mealType
      && (slot ? r.recipeKey === slot.recipeKey : r.refs.some(x => x.dishRef === change.dishRef)));
    if (current?.status === change.status || (!current && change.status === 'undone')) return { status: 200, body: result(true, current ?? null, change.planRevision) };
    // 换走的菜没有格子了，撤销按已有记录自己的身份写；Worker 另外核它那一版计划的指纹。
    if (!slot && !(current && change.status === 'undone')) return { status: 422, body: { ok: false, errors: [{ path: '/dishRef', code: 'unresolved_reference', message: 'x' }] } };
    // 确认记下这一餐当时的各个固定引用和计划提交；撤销只改状态、时间和修订，依据不变。
    const record = current && change.status === 'undone'
      ? { ...current, status: 'undone', revision: current.revision + 1 }
      : { ...done(change.date, change.mealType, slot.recipeKey, change.dishRef, { refs: structuredClone(slot.refs), planRevision: change.planRevision }), status: change.status, revision: (current?.revision ?? 0) + 1 };
    w.records = current ? w.records.map(r => r === current ? record : r) : [...w.records, record];
    w.blobSha = 'c'.repeat(39) + String(w.records.length); w.head = 'e'.repeat(40);
    return { status: 200, body: result(false, record, change.planRevision) };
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
    if (url.pathname === `/cooking-logs/${PLAN}` && method === 'GET') { w.gets++; const custom = await w.onView?.(call); return Response.json(custom ?? w.view(url.searchParams.get('revision') ?? undefined), custom && w.onViewStatus ? { status: w.onViewStatus } : undefined); }
    if (url.pathname === `/cooking-logs/${PLAN}` && method === 'POST') {
      w.posts.push(call);
      const custom = await w.onPost?.(call);
      if (custom === 'network') throw new TypeError('Failed to fetch');
      if (custom) return Response.json(custom.body, { status: custom.status });
      const outcome = w.post(call.body, headers);
      return Response.json(outcome.body, { status: outcome.status });
    }
    if (url.pathname === '/cooking-logs' && method === 'GET') return Response.json(w.export());
    // 团队目录和 06 的同版译文包：用例给了才答（实做页按格子所依据的那一版菜单读它们，只为显示译名）。
    if (url.pathname === '/catalog' && method === 'GET' && w.catalog) return Response.json(w.catalog(url.searchParams.get('revision')));
    if (url.pathname === '/translation-packs' && method === 'GET' && w.packs) return Response.json(w.packs(url));
    return Response.json({}, { status: 404 });
  };
}
const cookingCalls = (w) => w.calls.filter(c => c.url.pathname.startsWith('/cooking-logs'));

// sameSession：不碰令牌，就是同一次登录里重开这份计划（后退再回来、换语言）。默认每次 open 都清令牌再放回，会话版本会变。
async function open(w, { rest = '', lang = 'zh', hash = `#/admin/cooking-log?plan=${PLAN}`, role = 'chef', via = 'page', token = TOKEN, sameSession = false } = {}) {
  if (!sameSession) { pages.clearToken(); downloads.length = 0; }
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

test('保存成功后页面仍是最新版：不误报「较早的一版」，下一次勾选带新的提交号', async () => {
  const w = worker(); const { el } = await open(w);
  await loaded(w, el);
  const version = () => el.querySelector('.adm-cooking-version');
  const current = () => version() && version().textContent.includes('正在看较早的一版菜单');
  assert.equal(current(), false, '打开时是最新版');
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1 && state(shown(el, LUNCH_A)) === 'done', '第一格存好');
  assert.equal(current(), false, '保存一次后仍是最新版，不误报');
  assert.ok(version().textContent.includes('e'.repeat(40)), '版本栏显示保存后的提交');
  shown(el, ['2026-12-14', 'lunch', TOMATO]).click();
  await until(() => w.posts.length === 2 && state(shown(el, ['2026-12-14', 'lunch', TOMATO])) === 'done', '第二格存好');
  assert.deepEqual([w.posts[1].body.planRevision, w.posts[1].body.planBlobSha], ['e'.repeat(40), 'b'.repeat(40)], '勾选带保存后的提交号：菜单没变，格子依据跟着提交前进');
  assert.equal(w.gets, 1, '顺利的保存不重读');
  assert.deepEqual(alerts(el), []);
  assert.equal(current(), false);
});

test('连着勾两格：后点的等前一笔落定再发，带前一笔之后的记录修订；响应按先后应用，较早的响应盖不掉新状态', async () => {
  const w = worker(); const { el } = await open(w);
  await loaded(w, el);
  const dinner = ['2026-12-14', 'dinner', kbB];
  let release; const gate = new Promise(resolve => { release = resolve; });
  // 第一格的响应故意拖住：第二格已经点了，它还没回来
  w.onPost = async (call) => { if (call.body.dishRef === kbA) await gate; return w.post(call.body, call.headers); };
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1, '第一笔发出');
  shown(el, dinner).click();
  await until(() => state(shown(el, dinner)) === 'pending', '第二格显示保存中');
  await turn(); await turn();
  assert.equal(w.posts.length, 1, '第二笔在排队：前一笔还没落定就不发');
  assert.equal(pages.inspectReloadSafety().reason, 'saving');
  release();
  await until(() => w.posts.length === 2 && state(shown(el, dinner)) === 'done', '第二笔在前一笔落定后发出并存好');
  assert.deepEqual([state(shown(el, LUNCH_A)), shown(el, LUNCH_A).checked, shown(el, dinner).checked], ['done', true, true], '两格都是已确认');
  assert.deepEqual([count(el, KEY_A), count(el, KEY_B)], ['1', '1']);
  assert.equal(w.posts[1].headers.get('If-Match'), 'c'.repeat(39) + '1', '第二笔带前一笔之后的记录修订');
  assert.equal(w.gets, 1, '两笔都顺利，不用重读');
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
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
  // (d) 两台设备：对方在这一格先勾了又撤销（修订 2），我这一下是按「还没确认」的样子点的。
  //     重读后这一格已被别人改过、且不是目标状态：不重发，免得旧的一次点击盖掉对方更新的撤销。
  const d = worker();
  const mine = { date: '2026-12-14', mealType: 'lunch', dishRef: kbA, planRevision: R, planBlobSha: PLAN_BLOB, status: 'done' };
  d.onPost = () => { d.onPost = null; d.post(mine, new Headers({ 'If-None-Match': '*' })); d.post({ ...mine, status: 'undone' }, new Headers({ 'If-Match': d.blobSha })); return conflict; };
  const fourth = await open(d);
  await loaded(d, fourth.el);
  shown(fourth.el, LUNCH_A).click();
  await until(() => d.posts.length === 1 && alerts(fourth.el).length === 1 && state(shown(fourth.el, LUNCH_A)) === 'undone', '说明这一格刚被别人改过');
  await turn();
  assert.equal(d.posts.length, 1, '不重发：师傅那一下没有盖掉对方的撤销');
  assert.equal(d.records[0].status, 'undone');
  assert.match(alerts(fourth.el)[0], /这一格刚被别人改过/);
  assert.equal(count(fourth.el, KEY_A), null);
  // (e) 「当时」指点击的时候，不是发出的时候。师傅先点午餐（在途），再点撤销晚餐（排队，那时晚餐是修订 1）。
  //     午餐那一笔等回执时，对方把晚餐撤销又勾回（修订 3），午餐因此冲突、重读、重放成功；页面这时已经知道晚餐是修订 3。
  //     轮到晚餐：发出之前就核出来它在点击之后被别人改过，一次都不发，师傅那一下撤销不会盖掉它。
  const e = worker();
  const dinnerCell = ['2026-12-14', 'dinner', kbB];
  const theirs = (status) => ({ date: '2026-12-14', mealType: 'dinner', dishRef: kbB, planRevision: R, planBlobSha: PLAN_BLOB, status });
  e.records = [done(...dinnerCell.slice(0, 2), KEY_B, kbB)]; e.blobSha = 'f'.repeat(40);
  let letGo; const held = new Promise(resolve => { letGo = resolve; });
  e.onPost = async () => {
    e.onPost = null;                                                     // 对方只动这一次，之后的请求照常
    await letGo;
    e.post(theirs('undone'), new Headers({ 'If-Match': e.blobSha }));
    e.post(theirs('done'), new Headers({ 'If-Match': e.blobSha }));
    return conflict;
  };
  const fifth = await open(e);
  await loaded(e, fifth.el);
  shown(fifth.el, LUNCH_A).click();
  await until(() => e.posts.length === 1, '午餐那一笔发出');
  shown(fifth.el, dinnerCell).click();
  await until(() => state(shown(fifth.el, dinnerCell)) === 'pending', '晚餐的撤销在排队');
  letGo();
  await until(() => e.posts.length === 2 && alerts(fifth.el).length === 1 && state(shown(fifth.el, dinnerCell)) !== 'pending', '晚餐那一笔有了结论');
  await turn();
  assert.equal(e.posts.length, 2, '午餐重放一次；晚餐一次都不发');
  assert.deepEqual(e.posts.map(post => post.body.dishRef), [kbA, kbA]);
  assert.deepEqual([e.records.find(r => r.recipeKey === KEY_B).status, e.records.find(r => r.recipeKey === KEY_B).revision], ['done', 3], '对方勾回的那一次没被盖掉');
  assert.deepEqual([state(shown(fifth.el, dinnerCell)), shown(fifth.el, dinnerCell).checked], ['done', true], '如实显示对方改过的样子');
  assert.match(alerts(fifth.el)[0], /这一格刚被别人改过/);
  assert.equal(e.gets, 2, '午餐重读一次；晚餐不用再读');
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
});

test('出队后先核这一格再发：前一笔重读时页面已经知道这一格被别人改过，排队中的那一下不带新指纹硬发，也不盖掉对方更新的改动；对方已经做到目标状态就直接结束', async () => {
  const dinnerCell = ['2026-12-14', 'dinner', kbB];
  const theirs = (status) => ({ date: '2026-12-14', mealType: 'dinner', dishRef: kbB, planRevision: R, planBlobSha: PLAN_BLOB, status });
  const settle = (el) => until(() => state(shown(el, LUNCH_A)) !== 'pending' && state(shown(el, dinnerCell)) !== 'pending', '两笔都有了结论');
  // (a) 师傅先点午餐（在途），再点撤销晚餐（排队，那时晚餐是已确认、修订 1）。午餐那一笔断线，页面重读，这时知道晚餐
  //     已被对方撤销又勾回（修订 3）。轮到晚餐：它从点的时候起被别人改过，不发，如实显示并请师傅看过再点。不用再造一次冲突。
  const a = worker();
  a.records = [done('2026-12-14', 'dinner', KEY_B, kbB)]; a.blobSha = 'f'.repeat(40);
  let letGo; const held = new Promise(resolve => { letGo = resolve; });
  a.onPost = async () => { await held; a.post(theirs('undone'), new Headers({ 'If-Match': a.blobSha })); a.post(theirs('done'), new Headers({ 'If-Match': a.blobSha })); return 'network'; };
  const first = await open(a);
  await loaded(a, first.el);
  shown(first.el, LUNCH_A).click();
  await until(() => a.posts.length === 1, '午餐那一笔发出');
  shown(first.el, dinnerCell).click();
  await until(() => state(shown(first.el, dinnerCell)) === 'pending', '晚餐的撤销在排队');
  letGo();
  await settle(first.el);
  await turn();
  assert.equal(a.posts.length, 1, '晚餐那一下没有发出去：它从点的时候起被别人改过');
  assert.deepEqual([a.records[0].status, a.records[0].revision], ['done', 3], '对方勾回的那一次没被盖掉');
  assert.deepEqual([state(shown(first.el, dinnerCell)), shown(first.el, dinnerCell).checked], ['done', true], '如实显示对方改过的样子');
  assert.match(alerts(first.el)[0], /这一格刚被别人改过/);
  assert.equal(a.gets, 2, '午餐断线后重读一次；晚餐不用再读');
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
  // (b) 对方已经把这一格做成目标状态（撤销了晚餐）：排队中的那一下直接结束，不多发请求，也不用提示。
  const b = worker();
  b.records = [done('2026-12-14', 'dinner', KEY_B, kbB)]; b.blobSha = 'f'.repeat(40);
  let go; const wait = new Promise(resolve => { go = resolve; });
  b.onPost = async () => { await wait; b.post(theirs('undone'), new Headers({ 'If-Match': b.blobSha })); return 'network'; };
  const second = await open(b);
  await loaded(b, second.el);
  shown(second.el, LUNCH_A).click();
  await until(() => b.posts.length === 1, '午餐那一笔发出');
  shown(second.el, dinnerCell).click();
  await until(() => state(shown(second.el, dinnerCell)) === 'pending', '晚餐的撤销在排队');
  go();
  await settle(second.el);
  await turn();
  assert.equal(b.posts.length, 1, '晚餐已经是撤销，不再发');
  assert.deepEqual([state(shown(second.el, dinnerCell)), shown(second.el, dinnerCell).checked], ['undone', false]);
  assert.doesNotMatch(alerts(second.el).join(' '), /这一格刚被别人改过/);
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
  // 到了保存上限（413）：Worker 零提交。共用文案里 too_large 说的是照片，这里如实说实做记录。
  const capped = worker();
  capped.onPost = () => ({ status: 413, body: { ok: false, errors: [{ path: '/status', code: 'too_large', message: '照片太大了，从后台页面正常上传' }] } });
  const full = await open(capped);
  await loaded(capped, full.el);
  shown(full.el, LUNCH_A).click();
  await until(() => alerts(full.el).length === 1, '显示到了上限');
  assert.match(alerts(full.el)[0], /实做记录到了保存上限[\s\S]*没有生效/);
  assert.doesNotMatch(alerts(full.el)[0], /照片/);
  assert.deepEqual([state(shown(full.el, LUNCH_A)), capped.gets, capped.posts.length], ['unconfirmed', 1, 1], '明确被拒：不重读、不重试');
  // 文件数越界之后读取也被拒（413）：错误卡片同样如实说，不说成照片
  const overflow = worker();
  overflow.onViewStatus = 413; overflow.onView = () => ({ ok: false, errors: [{ path: '', code: 'too_large', message: '照片太大了，从后台页面正常上传' }] });
  const flooded = await open(overflow);
  await until(() => alerts(flooded.el).length === 1, '读不出来时说明原因');
  assert.match(alerts(flooded.el)[0], /实做记录到了保存上限[\s\S]*没有生效/);
  assert.doesNotMatch(alerts(flooded.el)[0], /照片|连不上后台/);
  assert.equal(flooded.el.querySelectorAll('input[data-cooking-cell]').length, 0);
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

test('迟到的旧勾选：菜单已改。按最新菜单重画并说明，不替师傅确认没看过的菜单；重新点击才带最新坐标；已被换走就说明没有记下', async () => {
  const stale = () => ({ status: 409, body: { ok: false, errors: [{ path: '/planBlobSha', code: 'conflict', message: 'stale' }] } });
  // (a) 别处改了计划，这一格还在：师傅只点过一次，就只发这一个请求
  const kept = worker();
  kept.onPost = () => { kept.onPost = null; kept.planBlobSha = 'd'.repeat(40); return stale(); };
  const first = await open(kept);
  await loaded(kept, first.el);
  shown(first.el, LUNCH_A).click();
  await until(() => kept.posts.length === 1 && alerts(first.el).length === 1 && state(shown(first.el, LUNCH_A)) === 'unconfirmed', '按最新菜单重画并说明');
  await turn();
  assert.equal(kept.posts.length, 1, '收到菜单冲突不自动重发');
  assert.match(alerts(first.el)[0], /菜单计划已更新[\s\S]*没有记下/);
  assert.equal(kept.gets, 2, '只重读一次');
  assert.ok(box(first.el, ...LUNCH_A), '这道菜还在最新菜单里，格子照旧');
  // 师傅看过新菜单再点一次：这时才带最新坐标
  shown(first.el, LUNCH_A).click();
  await until(() => kept.posts.length === 2 && state(shown(first.el, LUNCH_A)) === 'done', '重新点击后存好');
  assert.deepEqual([kept.posts[1].body.planRevision, kept.posts[1].body.planBlobSha], [R, 'd'.repeat(40)], '重新点击带最新菜单坐标');
  assert.equal(kept.posts[1].headers.get('If-None-Match'), '*', '记录文件还没建，仍是新建');
  assert.deepEqual([alerts(first.el), kept.gets], [[], 2], '照提示重新勾过之后提示清掉，不用再重读');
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
  // (c) 师傅看着旧菜单连点两格，第一笔的 409 还没回来。前一笔因菜单已改重读之后页面换成了新菜单，
  //     排队中的后一笔仍带点击时看到的那版菜单发出：Worker 照样拒绝，页面不替他确认没看过的菜单。
  const queued = worker();
  const dinner = ['2026-12-14', 'dinner', kbB];
  let release; const gate = new Promise(resolve => { release = resolve; });
  queued.onPost = async () => { queued.onPost = null; queued.planBlobSha = 'd'.repeat(40); queued.head = 'f'.repeat(40); await gate; return stale(); };
  const third = await open(queued);
  await loaded(queued, third.el);
  shown(third.el, LUNCH_A).click();
  await until(() => queued.posts.length === 1, '第一笔发出');
  shown(third.el, dinner).click();
  await until(() => state(shown(third.el, dinner)) === 'pending', '第二格在排队');
  release();
  await until(() => queued.posts.length === 2 && state(shown(third.el, dinner)) !== 'pending', '第二笔有了结论');
  await turn();
  assert.deepEqual([queued.posts[1].body.planRevision, queued.posts[1].body.planBlobSha], [R, PLAN_BLOB], '后一笔带的是点击时看到的那版菜单，不是重读之后的新菜单');
  assert.equal(queued.posts.length, 2, '两笔各发一次：菜单冲突都不自动重发');
  assert.deepEqual([state(shown(third.el, dinner)), shown(third.el, dinner).checked, count(third.el, KEY_B)], ['unconfirmed', false, null], '后一笔没有记下');
  assert.match(alerts(third.el)[0], /午餐[\s\S]*没有记下[\s\S]*晚餐[\s\S]*没有记下/, '两格都说明了，各带是哪一格');
  assert.ok(third.el.querySelector('.adm-cooking-version').textContent.includes('f'.repeat(40)), '页面画的是最新菜单');
  assert.equal(queued.gets, 3, '两笔各重读一次');
  // 看过新菜单之后再点，才带新菜单的坐标。晚餐存好了，它的提示去掉；午餐那一下还没纠正，仍留着，直到也重新勾好。
  shown(third.el, dinner).click();
  await until(() => queued.posts.length === 3 && state(shown(third.el, dinner)) === 'done', '重新点击后存好');
  assert.deepEqual([queued.posts[2].body.planRevision, queued.posts[2].body.planBlobSha], ['f'.repeat(40), 'd'.repeat(40)]);
  assert.deepEqual(alerts(third.el).map(a => a.match(/午餐|晚餐/g)), [['午餐']], '只留还没纠正的那一格');
  shown(third.el, LUNCH_A).click();
  await until(() => queued.posts.length === 4 && state(shown(third.el, LUNCH_A)) === 'done', '午餐也重新勾好');
  assert.deepEqual([alerts(third.el), pages.inspectReloadSafety().reason], [[], 'clear']);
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

test('历史行的菜名是确认当时的那一个：离开菜单的两道菜被别人改成同名之后，两行仍各是原名，撤销其中一行只发那一条的坐标', async () => {
  const w = worker(), KEY_TOMATO = `dish:${TOMATO}`;
  // OLD 那一版菜单上午餐的两道菜都确认过；现在的菜单把这一餐换走了，番茄炒蛋又被改成了「汤咖喱」：次数榜上两道都是现名
  w.menus.set(OLD, structuredClone(SLOTS));
  w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'lunch'));
  w.records = [done('2026-12-14', 'lunch', KEY_A, kbA, { planRevision: OLD }), done('2026-12-14', 'lunch', KEY_TOMATO, TOMATO, { planRevision: OLD })];
  w.renamed.set(KEY_TOMATO, { zh: '汤咖喱' });
  w.blobSha = 'f'.repeat(40);
  const { el } = await open(w);
  await until(() => el.querySelectorAll('[data-cooking-undo]').length === 2, '列出两条历史记录');
  const labels = () => [...el.querySelectorAll('.adm-cooking-off-row')].map(row => row.querySelector('span').textContent);
  assert.deepEqual(labels(), ['午餐 · 2026年12月14日 · 汤咖喱', '午餐 · 2026年12月14日 · 番茄炒蛋'], '两行各是确认当时的名字，分得开');
  assert.deepEqual([...el.querySelector('[data-cooking-board]').querySelectorAll('li')].map(li => li.querySelector('span').textContent), ['汤咖喱', '汤咖喱'], '次数榜照旧显示现名');
  el.querySelectorAll('.adm-cooking-off-row')[1].querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 1 && el.querySelectorAll('[data-cooking-undo]').length === 1, '撤销存好');
  assert.deepEqual(w.posts[0].body, { date: '2026-12-14', mealType: 'lunch', dishRef: TOMATO, planRevision: OLD, planBlobSha: PLAN_BLOB, status: 'undone' },
    '撤销的是番茄炒蛋那一条，带它自己的坐标');
  assert.deepEqual(labels(), ['午餐 · 2026年12月14日 · 汤咖喱'], '另一条仍列着、仍是原名');
  assert.deepEqual([count(el, KEY_A), count(el, KEY_TOMATO)], ['1', null]);
});

test('原确认的菜名本来就相同：历史行各自附上稳定身份，分得出该撤销哪一条；名字不再相同的行不附', async () => {
  const w = worker(), KEY_TOMATO = `dish:${TOMATO}`;
  // OLD 那一版菜单上同一餐就有两道都叫「汤咖喱」的菜，都确认过；现在的菜单把这一餐换走了
  w.menus.set(OLD, structuredClone(SLOTS).map(s => s.dishRef === TOMATO ? { ...s, name: { zh: '汤咖喱' } } : s));
  w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'lunch'));
  w.records = [done('2026-12-14', 'lunch', KEY_A, kbA, { planRevision: OLD }), done('2026-12-14', 'lunch', KEY_TOMATO, TOMATO, { planRevision: OLD })];
  w.blobSha = 'f'.repeat(40);
  const { el } = await open(w);
  await until(() => el.querySelectorAll('[data-cooking-undo]').length === 2, '列出两条历史记录');
  const labels = () => [...el.querySelectorAll('.adm-cooking-off-row')].map(row => row.querySelector('span').textContent);
  assert.deepEqual(labels(), [`午餐 · 2026年12月14日 · 汤咖喱 · ${KEY_A}`, `午餐 · 2026年12月14日 · 汤咖喱 · ${KEY_TOMATO}`]);
  el.querySelectorAll('.adm-cooking-off-row')[1].querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 1 && el.querySelectorAll('[data-cooking-undo]').length === 1, '撤销存好');
  assert.equal(w.posts[0].body.dishRef, TOMATO);
  assert.deepEqual(labels(), ['午餐 · 2026年12月14日 · 汤咖喱'], '只剩一条之后不再需要附身份');
});

test('跨年的历史记录：同一份计划在 2026 和 2027 年的同月同日同餐确认了同一道菜，两行各带年份，分得出该撤销哪一条；撤销一行只改那一年的记录', async () => {
  const w = worker();
  // 计划跨年：2026-12-21 和 2027-12-21 的午餐都是汤咖喱，各确认过一次；现在的菜单把这两天都换走了
  w.records = [done('2026-12-21', 'lunch', KEY_A, kbA), done('2027-12-21', 'lunch', KEY_A, kbA)];
  w.blobSha = 'f'.repeat(40);
  const rows = el => [...el.querySelectorAll('.adm-cooking-off-row')].map(row => row.querySelector('span').textContent);
  // 另一种语言：年份照该语言的写法，两行也分得开
  const other = await open(w, { lang: 'en' });
  await until(() => other.el.querySelectorAll('[data-cooking-undo]').length === 2, '列出两条历史记录');
  const inEnglish = rows(other.el);
  assert.ok(inEnglish[0].includes('2026') && inEnglish[1].includes('2027') && inEnglish[0] !== inEnglish[1], inEnglish.join(' | '));
  const { el } = await open(w);
  await until(() => el.querySelectorAll('[data-cooking-undo]').length === 2, '列出两条历史记录');
  assert.deepEqual(rows(el), ['午餐 · 2026年12月21日 · 汤咖喱', '午餐 · 2027年12月21日 · 汤咖喱'], '历史行写全年月日：只差年份的两条也分得开，不用附稳定身份');
  assert.equal(count(el, KEY_A), '2');
  el.querySelectorAll('.adm-cooking-off-row')[1].querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 1 && el.querySelectorAll('[data-cooking-undo]').length === 1, '撤销存好');
  assert.deepEqual(w.posts[0].body, { date: '2027-12-21', mealType: 'lunch', dishRef: kbA, planRevision: R, planBlobSha: PLAN_BLOB, status: 'undone' }, '撤销的是 2027 年那一条');
  assert.deepEqual(w.records.map(r => [r.date, r.status]), [['2026-12-21', 'done'], ['2027-12-21', 'undone']], '2026 年那条原样，只改了 2027 年的');
  assert.deepEqual(rows(el), ['午餐 · 2026年12月21日 · 汤咖喱']);
  assert.equal(count(el, KEY_A), '1');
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

test('两条历史记录：撤销其中一条，另一条仍列着、仍计次（回执里按旧菜单算的列表不采信）', async () => {
  const w = worker();
  // OLD 那一版菜单上午餐的汤咖喱和晚餐的羊腩煲都确认过；现在的菜单把这两格换走了
  w.menus.set(OLD, structuredClone(SLOTS));
  w.slots = w.slots.filter(s => !((s.date === '2026-12-14' && s.mealType === 'lunch' && s.dishRef === kbA) || s.dishRef === kbB));
  w.records = [done('2026-12-14', 'lunch', KEY_A, kbA, { planRevision: OLD }), done('2026-12-14', 'dinner', KEY_B, kbB, { planRevision: OLD })];
  w.blobSha = 'f'.repeat(40);
  const { el } = await open(w);
  await until(() => el.querySelectorAll('[data-cooking-undo]').length === 2, '两条历史记录都列着');
  assert.deepEqual([count(el, KEY_A), count(el, KEY_B)], ['1', '1']);
  el.querySelectorAll('[data-cooking-undo]')[0].click();
  await until(() => w.posts.length === 1 && el.querySelectorAll('[data-cooking-undo]').length === 1, '撤销一条存好');
  assert.deepEqual([w.posts[0].body.planRevision, w.posts[0].body.dishRef, w.posts[0].body.status], [OLD, kbA, 'undone']);
  assert.deepEqual([count(el, KEY_A), count(el, KEY_B)], [null, '1'], '只减被撤销的那一次');
  const listed = el.querySelector('[data-cooking-off-menu]').textContent;
  assert.match(listed, /晚餐/, '撤销汤咖喱之后，羊腩煲那一条（晚餐）还在页面上');
  assert.doesNotMatch(listed, /午餐/);
  assert.deepEqual([w.gets, alerts(el)], [1, []], '不用刷新，也不用重读');
});

test('撤销历史记录时菜单已被别人改过：撤销照常保存，页面如实说明现在看的是较早的一版', async () => {
  const w = worker();
  w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'lunch' && s.dishRef === kbA));
  w.records = [done('2026-12-14', 'lunch', KEY_A, kbA, { planRevision: OLD })]; w.blobSha = 'f'.repeat(40);
  // 在这次提交之前，别处改了菜单。撤销历史记录不受当前菜单限制，所以照常保存。
  w.onPost = () => { w.onPost = null; w.planBlobSha = 'd'.repeat(40); };
  const { el } = await open(w);
  await until(() => el.querySelector('[data-cooking-undo]'), '列出离开菜单的记录');
  el.querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 1 && el.querySelector('[data-cooking-off-menu]') === null, '撤销存好');
  assert.equal(w.records[0].status, 'undone');
  assert.equal(count(el, KEY_A), null);
  assert.equal(alerts(el).length, 1);
  assert.match(alerts(el)[0], /^正在看较早的一版菜单/);
  assert.ok(el.querySelector('.adm-cooking-version').textContent.includes(R), '格子依据仍是打开时那一版，没有假装成最新');
  assert.deepEqual([w.gets, el.querySelectorAll('[data-cooking-undo]').length], [1, 0]);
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

test('两格都在保存时点换周：先不走，状态栏说明在等保存；队列落定、都存好了才前往那一周，重开原周两笔都在', async () => {
  const w = worker(); const { el } = await open(w);
  await loaded(w, el);
  const dinner = ['2026-12-14', 'dinner', kbB];
  const status = () => el.querySelector('.adm-cooking-status')?.textContent ?? '';
  let release; const gate = new Promise(resolve => { release = resolve; });
  w.onPost = async (call) => { if (call.body.dishRef === kbA) await gate; return w.post(call.body, call.headers); };
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1, '第一笔发出');
  shown(el, dinner).click();
  await until(() => state(shown(el, dinner)) === 'pending', '第二格显示保存中');
  const next = el.querySelector('[data-cooking-week-link="next"]');
  const target = next.getAttribute('href');
  const before = location.hash;
  next.click();
  await turn();
  assert.equal(location.hash, before, '保存还没落定：先不换周');
  assert.match(status(), /存好后自动前往/, '如实说明在等保存');
  assert.deepEqual([state(shown(el, LUNCH_A)), state(shown(el, dinner))], ['pending', 'pending'], '两格仍显示保存中');
  release();
  await until(() => w.posts.length === 2 && state(shown(el, dinner)) === 'done', '两笔都存好');
  await until(() => location.hash === target, '落定之后才前往下一周');
  assert.deepEqual(w.records.map(r => r.status), ['done', 'done']);
  const again = await open(w);
  await loaded(w, again.el);
  assert.deepEqual([state(shown(again.el, LUNCH_A)), state(shown(again.el, dinner))], ['done', 'done'], '重开原周：两笔都在');
});

test('保存没落定时页面被卸载（后退、换语言这类拦不住的）：排队的那一笔照常发完，不因为换了页面就没有了；没存下的，回到这份计划时说明', async () => {
  const dinner = ['2026-12-14', 'dinner', kbB];
  const w = worker(); const first = await open(w);
  await loaded(w, first.el);
  let release; const gate = new Promise(resolve => { release = resolve; });
  w.onPost = async (call) => { if (call.body.dishRef === kbA) await gate; return w.post(call.body, call.headers); };
  shown(first.el, LUNCH_A).click();
  await until(() => w.posts.length === 1, '第一笔发出');
  shown(first.el, dinner).click();
  await until(() => state(shown(first.el, dinner)) === 'pending', '第二格在排队');
  first.el.remove();
  release();
  await until(() => w.posts.length === 2 && w.records.length === 2, '页面卸载后，排队的那一笔照常发出并存好');
  const again = await open(w);
  await loaded(w, again.el);
  assert.deepEqual([state(shown(again.el, LUNCH_A)), state(shown(again.el, dinner))], ['done', 'done'], '重开原周：两笔都在');
  assert.deepEqual(alerts(again.el), [], '都存好了，不用说什么');
  // 后一笔被明确拒绝：原因留着，回到这份计划的实做记录时给师傅看。
  const v = worker(); const third = await open(v);
  await loaded(v, third.el);
  let go; const wait = new Promise(resolve => { go = resolve; });
  v.onPost = async (call) => {
    if (call.body.dishRef === kbA) { await wait; return v.post(call.body, call.headers); }
    return { status: 413, body: { ok: false, errors: [{ path: '/status', code: 'too_large', message: 'x' }] } };
  };
  shown(third.el, LUNCH_A).click();
  await until(() => v.posts.length === 1, '第一笔发出');
  shown(third.el, dinner).click();
  await until(() => state(shown(third.el, dinner)) === 'pending', '第二格在排队');
  third.el.remove();
  go();
  await until(() => v.posts.length === 2, '第二笔照常发出');
  for (let i = 0; i < 5; i++) await turn();
  // 回到这份计划不换会话。open() 默认清令牌再放回、会话版本就变了：那是退出重登，旧会话的原因不再提。
  const back = await open(v, { sameSession: true });
  await until(() => box(back.el, '2026-12-14', 'lunch', kbA), '格子画出来');
  assert.deepEqual([state(shown(back.el, LUNCH_A)), state(shown(back.el, dinner))], ['done', 'unconfirmed'], '第一笔在；第二笔如实是未确认');
  assert.equal(alerts(back.el).length, 1);
  assert.match(alerts(back.el)[0], /离开这一页时有 1 下没有存下/);
  assert.match(alerts(back.el)[0], /保存上限/, '带着没存下的原因');
});

test('两笔都待保存时点了换周，其中一笔没存下、另一笔存好：留在这一页，没存下的那一格连同原因还在状态栏；重新勾好才清掉', async () => {
  const dinner = ['2026-12-14', 'dinner', kbB];
  const w = worker();
  w.records = [done('2026-12-14', 'dinner', KEY_B, kbB)]; w.blobSha = 'f'.repeat(40);
  const { el } = await open(w);
  await loaded(w, el);
  const status = () => el.querySelector('.adm-cooking-status')?.textContent ?? '';
  let release; const gate = new Promise(resolve => { release = resolve; });
  w.onPost = async (call) => { if (call.body.dishRef === kbA) await gate; return w.post(call.body, call.headers); };
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1, '午餐的确认在途');
  shown(el, dinner).click();
  await until(() => state(shown(el, dinner)) === 'pending', '晚餐的撤销在排队');
  const next = el.querySelector('[data-cooking-week-link="next"]');
  const target = next.getAttribute('href');
  const before = location.hash;
  assert.notEqual(target, before);
  next.click();
  await turn();
  assert.equal(location.hash, before, '保存还没落定：先不换周');
  // 另一会话更新了菜单计划。午餐的确认是按旧画面发的，被拒回、没有记下；撤销不受当前菜单限制，照常存好。
  w.planBlobSha = 'd'.repeat(40);
  release();
  await until(() => state(shown(el, dinner)) !== 'pending' && state(shown(el, LUNCH_A)) !== 'pending', '两笔都有了结论');
  for (let i = 0; i < 3; i++) await turn();
  assert.equal(location.hash, before, '这批操作里有一笔没存下：留在这一页，不自动前往');
  assert.deepEqual([state(shown(el, LUNCH_A)), shown(el, LUNCH_A).checked], ['unconfirmed', false], '午餐如实是未确认');
  assert.deepEqual([state(shown(el, dinner)), shown(el, dinner).checked], ['undone', false], '晚餐的撤销存好了');
  assert.deepEqual(w.records.map(r => [r.recipeKey, r.status, r.revision]), [[KEY_B, 'undone', 2]], '只多了晚餐的撤销；午餐没有记下');
  assert.deepEqual([w.posts.length, w.gets], [2, 2], '午餐被拒后重读一次，不替师傅重发');
  assert.equal(alerts(el).length, 1);
  assert.match(alerts(el)[0], /午餐/, '说明是哪一格');
  assert.match(alerts(el)[0], /菜单计划已更新/);
  assert.match(alerts(el)[0], /再勾/);
  assert.doesNotMatch(status(), /自动前往/, '不再说「存好后自动前往」');
  // 按提示重新勾午餐：存好了，这一格的提示清掉；没有待保存的点击了，再点换周就直接前往。
  shown(el, LUNCH_A).click();
  await until(() => state(shown(el, LUNCH_A)) === 'done', '重新勾好');
  assert.deepEqual(alerts(el), []);
  assert.equal(count(el, KEY_A), '1');
  // 没有待保存的点击了：不拦，链接照常前往。
  const click = { type: 'click', prevented: false, preventDefault() { this.prevented = true; } };
  el.querySelector('[data-cooking-week-link="next"]').dispatchEvent(click);
  assert.equal(click.prevented, false, '不拦');
  assert.equal(location.hash, before, '夹具的链接点击不改地址：这里只验没有被拦下');
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
  // 更早已看过、还没纠正的失败不拦路：午餐先没存下（师傅看到了），之后晚餐在保存时点换周，晚餐存好就前往。
  const v = worker();
  v.records = [done('2026-12-14', 'dinner', KEY_B, kbB)]; v.blobSha = 'f'.repeat(40);
  const second = await open(v);
  await loaded(v, second.el);
  v.planBlobSha = 'd'.repeat(40);
  shown(second.el, LUNCH_A).click();
  await until(() => alerts(second.el).length === 1 && state(shown(second.el, LUNCH_A)) !== 'pending', '午餐没存下，师傅看到了');
  let go; const wait = new Promise(resolve => { go = resolve; });
  v.onPost = async (call) => { if (call.body.dishRef === kbB) await wait; return v.post(call.body, call.headers); };
  shown(second.el, dinner).click();
  await until(() => v.posts.length === 2, '晚餐的撤销在途');
  const link = second.el.querySelector('[data-cooking-week-link="next"]');
  const to = link.getAttribute('href');
  link.click();
  await turn();
  go();
  await until(() => location.hash === to, '这批操作都存好了：更早已看过的失败不拦路，照常前往');
  second.el.remove();
  const back = await open(v, { sameSession: true });
  await loaded(v, back.el);
  assert.deepEqual([state(shown(back.el, LUNCH_A)), state(shown(back.el, dinner))], ['unconfirmed', 'undone'], '午餐没记下、晚餐撤销了，都如实');
  assert.deepEqual(alerts(back.el), [], '师傅看过、离开时没有纠正的提示，回到这份计划不再重提');
});

test('离开页面后才落定的结果要送到重开的同一份计划：重开在旧请求返回之前或之后都一样，存好了的显示勾上，没存下的按格子说明', async () => {
  const conflict = { status: 409, body: { ok: false, errors: [{ path: '', code: 'conflict', message: 'changed' }] } };
  const mine = { date: '2026-12-14', mealType: 'lunch', dishRef: kbA, planRevision: R, planBlobSha: PLAN_BLOB, status: 'done' };
  // (a) 重开在旧请求返回之前，旧请求随后存好了：Worker 已记为做过，重开的页面跟着显示勾上，不用刷新。
  const a = worker();
  const first = await open(a);
  await loaded(a, first.el);
  let release; const gate = new Promise(resolve => { release = resolve; });
  a.onPost = async (call) => { if (call.body.dishRef === kbA) await gate; return a.post(call.body, call.headers); };
  shown(first.el, LUNCH_A).click();
  await until(() => a.posts.length === 1, '午餐的确认在途');
  first.el.remove();
  const again = await open(a, { sameSession: true });
  await loaded(a, again.el);
  // 重开的那一刻这一下还在保存：页面知道它（不能再点，也不多发请求），整页更新也拦着。
  const tracked = state(shown(again.el, LUNCH_A)) === 'pending' && shown(again.el, LUNCH_A).checked && pages.inspectReloadSafety().reason === 'saving';
  release();
  await until(() => state(shown(again.el, LUNCH_A)) === 'done', '旧请求存好了，重开的视图跟着勾上');
  assert.ok(tracked, '重开的页面知道这一下还在保存：不能再点，也不多发请求；整页更新也拦着');
  assert.deepEqual([shown(again.el, LUNCH_A).checked, count(again.el, KEY_A), a.posts.length, a.records.length], [true, '1', 1, 1], '只发了那一下');
  assert.deepEqual(alerts(again.el), []);
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
  // (b) 重开在旧请求返回之前，旧请求随后没存下（这一格被别人改过）：重开的视图显示最新状态，按格子说明。
  const b = worker();
  const second = await open(b);
  await loaded(b, second.el);
  let go; const wait = new Promise(resolve => { go = resolve; });
  b.onPost = async () => {
    b.onPost = null;
    await wait;
    b.post(mine, new Headers({ 'If-None-Match': '*' }));
    b.post({ ...mine, status: 'undone' }, new Headers({ 'If-Match': b.blobSha }));
    return conflict;
  };
  shown(second.el, LUNCH_A).click();
  await until(() => b.posts.length === 1, '午餐的确认在途');
  second.el.remove();
  const back = await open(b, { sameSession: true });
  await loaded(b, back.el);
  go();
  await until(() => alerts(back.el).length === 1 && state(shown(back.el, LUNCH_A)) !== 'pending', '重开的页面收到没存下的结果');
  for (let i = 0; i < 3; i++) await turn();
  assert.deepEqual([state(shown(back.el, LUNCH_A)), shown(back.el, LUNCH_A).checked], ['undone', false], '如实显示别人改过的样子');
  assert.equal(b.posts.length, 1, '不重发：师傅那一下没有盖掉对方的撤销');
  assert.match(alerts(back.el)[0], /午餐/);
  assert.match(alerts(back.el)[0], /这一格刚被别人改过/);
  assert.doesNotMatch(alerts(back.el)[0], /离开这一页时有/, '师傅正看着这份计划：当场说明，不算「离开之后」');
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
  // (c) 旧请求在离开之后返回：菜单被别人改了，那一下没有记下。重开时如实是未确认，并说明是哪一下、为什么。
  const c = worker();
  const third = await open(c);
  await loaded(c, third.el);
  let letGo; const held = new Promise(resolve => { letGo = resolve; });
  c.onPost = async (call) => { if (call.body.dishRef === kbA) await held; return c.post(call.body, call.headers); };
  shown(third.el, LUNCH_A).click();
  await until(() => c.posts.length === 1, '午餐的确认在途');
  third.el.remove();
  c.planBlobSha = 'd'.repeat(40);
  letGo();
  await until(() => c.gets === 2, '离开之后，旧请求被拒并重读最新菜单');
  for (let i = 0; i < 5; i++) await turn();
  assert.deepEqual([c.posts.length, c.records.length], [1, 0], '那一下没有记下，也没有替师傅重发');
  const reopened = await open(c, { sameSession: true });
  await until(() => box(reopened.el, '2026-12-14', 'lunch', kbA), '格子画出来');
  assert.equal(state(shown(reopened.el, LUNCH_A)), 'unconfirmed');
  assert.equal(alerts(reopened.el).length, 1);
  assert.match(alerts(reopened.el)[0], /离开这一页时有 1 下没有存下/);
  assert.match(alerts(reopened.el)[0], /午餐/);
  assert.match(alerts(reopened.el)[0], /菜单计划已更新/);
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
});

test('迟到的保存回执不盖掉重开时读到的新记录：回执和那次读取无法判序，这一笔照常记为存好了，按页面此刻画的这一版再读一次，以读回来的为准', async () => {
  const mine = { date: '2026-12-14', mealType: 'lunch', dishRef: kbA, planRevision: R, planBlobSha: PLAN_BLOB, status: 'done' };
  const dinnerCell = ['2026-12-14', 'dinner', kbB];
  const settle = (el) => until(() => state(shown(el, LUNCH_A)) !== 'pending', '回执落地，这一笔有了结论');
  const quiet = async () => { for (let i = 0; i < 5; i++) await turn(); };
  // (a) 确认已经记下，回执还在路上，另一台设备把这一格撤销了（修订 2）。师傅离开又回来，页面读到撤销；这时回执才到。
  //     回执里的「已确认、修订 1」比页面读到的旧，不能盖掉它。
  const a = worker(); const first = await open(a);
  await loaded(a, first.el);
  let release; const gate = new Promise(resolve => { release = resolve; });
  a.onPost = async (call) => { const outcome = a.post(call.body, call.headers); a.onPost = null; await gate; return outcome; };
  shown(first.el, LUNCH_A).click();
  await until(() => a.records.length === 1, '确认已记下，回执扣着');
  a.post({ ...mine, status: 'undone' }, new Headers({ 'If-Match': a.blobSha }));
  first.el.remove();
  const again = await open(a, { sameSession: true });
  await until(() => box(again.el, ...LUNCH_A), '重开的页面读到撤销');
  release();
  await settle(again.el); await quiet();
  assert.deepEqual([state(shown(again.el, LUNCH_A)), shown(again.el, LUNCH_A).checked, count(again.el, KEY_A)], ['undone', false, null], '如实是已撤销：旧回执里的「已确认」没有盖掉它');
  assert.deepEqual([a.records[0].status, a.records[0].revision, a.posts.length, a.gets], ['undone', 2, 1, 3], 'Worker 仍是撤销、修订 2；不多发不重发；重开读一次，回执到了对账再读一次');
  assert.deepEqual([alerts(again.el), pages.inspectReloadSafety().reason], [[], 'clear'], '这一笔存过：没有没存下的原因');
  // (b) 别人勾了另一格。放行回执后两格都在；下一笔带的是对账读到的记录修订，不是回执里那一份的。
  const b = worker(); const second = await open(b);
  await loaded(b, second.el);
  let go; const wait = new Promise(resolve => { go = resolve; });
  b.onPost = async (call) => { const outcome = b.post(call.body, call.headers); b.onPost = null; await wait; return outcome; };
  shown(second.el, LUNCH_A).click();
  await until(() => b.records.length === 1, '确认已记下，回执扣着');
  b.post({ date: '2026-12-14', mealType: 'dinner', dishRef: kbB, planRevision: R, planBlobSha: PLAN_BLOB, status: 'done' }, new Headers({ 'If-Match': b.blobSha }));
  second.el.remove();
  const back = await open(b, { sameSession: true });
  await until(() => box(back.el, ...LUNCH_A), '重开的页面读到两笔');
  go();
  await settle(back.el); await quiet();
  assert.deepEqual([state(shown(back.el, LUNCH_A)), state(shown(back.el, dinnerCell)), count(back.el, KEY_B)], ['done', 'done', '1'], '两格都在：回执里没有的那一格不被抹掉');
  shown(back.el, LUNCH_A).click();
  await until(() => b.posts.length === 2 && state(shown(back.el, LUNCH_A)) === 'undone', '下一笔：撤销午餐');
  assert.equal(b.posts[1].headers.get('If-Match'), 'c'.repeat(39) + '2', '带对账读到的记录修订（别人那一笔之后的），一次就存好，不用先吃一次冲突');
  assert.deepEqual([b.posts.length, alerts(back.el)], [2, []]);
  // (c) 对账的那一次读取读不出来（断线）：按记录文件的指纹判先后。
  //     重开读到的那份还带着发出时的指纹（这一笔那时还没落地）：它在这次提交之前，回执更新，照回执。
  const c = worker(); const third = await open(c);
  await loaded(c, third.el);
  let land; const held = new Promise(resolve => { land = resolve; });
  c.onPost = async (call) => { c.onPost = null; await held; return c.post(call.body, call.headers); };
  shown(third.el, LUNCH_A).click();
  await until(() => c.posts.length === 1, '确认在途，还没落地');
  third.el.remove();
  const reopened = await open(c, { sameSession: true });
  await until(() => box(reopened.el, ...LUNCH_A), '重开时读到：还没记下');
  c.onView = () => { throw new TypeError('offline'); };
  land();
  await settle(reopened.el); await quiet();
  assert.deepEqual([state(shown(reopened.el, LUNCH_A)), count(reopened.el, KEY_A), c.posts.length], ['done', '1', 1], '回执比页面读到的新：照回执，这一格是已确认');
  assert.deepEqual(alerts(reopened.el), []);
  //     重开读到的那份指纹已经不是发出时的（这一笔和后来的撤销都在它之前）：页面读到的已经包含这一笔，留着不动。
  const d = worker(); const fourth = await open(d);
  await loaded(d, fourth.el);
  let letGo; const pending = new Promise(resolve => { letGo = resolve; });
  d.onPost = async (call) => { const outcome = d.post(call.body, call.headers); d.onPost = null; await pending; return outcome; };
  shown(fourth.el, LUNCH_A).click();
  await until(() => d.records.length === 1, '确认已记下，回执扣着');
  d.post({ ...mine, status: 'undone' }, new Headers({ 'If-Match': d.blobSha }));
  fourth.el.remove();
  const returned = await open(d, { sameSession: true });
  await until(() => box(returned.el, ...LUNCH_A), '重开时读到撤销');
  d.onView = () => { throw new TypeError('offline'); };
  letGo();
  await settle(returned.el); await quiet();
  assert.deepEqual([state(shown(returned.el, LUNCH_A)), count(returned.el, KEY_A), d.posts.length], ['undone', null, 1], '页面读到的在提交之后：已经包含这一笔和后来的撤销');
  assert.deepEqual(alerts(returned.el), [], '这一笔存过，不提示没存下');
});

test('次数榜跨计划：回执在路上时别的计划也确认了同一道菜，重开读到 2 次，迟到的回执不把它退回 1 次；导出与页面一致', async () => {
  const w = worker(); const first = await open(w);
  await loaded(w, first.el);
  let release; const gate = new Promise(resolve => { release = resolve; });
  w.onPost = async (call) => { const outcome = w.post(call.body, call.headers); w.onPost = null; await gate; return outcome; };
  shown(first.el, LUNCH_A).click();
  await until(() => w.records.length === 1, '这份计划记下一次，回执扣着');
  // 别的计划确认了同一道菜，提交也往前走了。回执里的榜单是提交之前读到的别的计划，只有 1 次；
  // 这份计划自己的记录和记录文件的指纹都没变，靠它们判不出榜单的新旧。
  w.elsewhere.push(done('2026-12-21', 'lunch', KEY_A, kbA)); w.head = 'f'.repeat(40);
  first.el.remove();
  const again = await open(w, { sameSession: true });
  await until(() => box(again.el, ...LUNCH_A), '重开读到两份计划的记录');
  assert.equal(count(again.el, KEY_A), '2');
  release();
  await until(() => state(shown(again.el, LUNCH_A)) !== 'pending', '回执落地');
  for (let i = 0; i < 5; i++) await turn();
  const version = again.el.querySelector('.adm-cooking-version').textContent;
  assert.deepEqual([count(again.el, KEY_A), state(shown(again.el, LUNCH_A))], ['2', 'done'], '榜单仍是 2 次');
  assert.ok(version.includes('f'.repeat(40)), '提交号没有退回回执里的那一个');
  assert.doesNotMatch(version, /正在看较早的一版菜单/);
  again.el.querySelector('[data-cooking-export="json"]').click();
  await until(() => downloads.length === 1, '导出');
  const exported = JSON.parse(await downloads[0].text());
  assert.deepEqual(exported.leaderboard.map(r => [r.recipeKey, r.count]), [[KEY_A, 2]], '导出的榜单与页面一致');
  assert.deepEqual([exported.commit, alerts(again.el)], ['f'.repeat(40), []]);
});

test('离开前的菜单冲突重读：师傅回来时显式打开了历史版本，放行那次读到的最新版不换掉它；队列里每一笔照常有结论，历史版本上的撤销带它自己的坐标', async () => {
  const stale = () => ({ status: 409, body: { ok: false, errors: [{ path: '/planBlobSha', code: 'conflict', message: 'stale' }] } });
  const dinnerCell = ['2026-12-14', 'dinner', kbB], tomato = ['2026-12-14', 'lunch', TOMATO];
  const w = worker();
  // OLD 那一版菜单没有晚餐的羊腩煲；它在最新菜单上，也确认过。所以历史版本上它单独列出、可撤销，最新版上是一格。
  w.menus.set(OLD, w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'dinner' && s.dishRef === kbB)));
  w.records = [done('2026-12-14', 'dinner', KEY_B, kbB)]; w.blobSha = 'f'.repeat(40);
  const first = await open(w);
  await loaded(w, first.el);
  // 师傅点午餐的确认时，最新菜单已经把这道菜换走了：被拒，页面开始重读最新版。这次读取扣着。
  let release; const gate = new Promise(resolve => { release = resolve; });
  w.onPost = () => { w.onPost = null; w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'lunch' && s.dishRef === kbA)); w.planBlobSha = 'd'.repeat(40); w.head = 'e'.repeat(40); return stale(); };
  w.onView = async () => { w.onView = null; await gate; };
  shown(first.el, LUNCH_A).click();
  await until(() => w.posts.length === 1 && w.gets === 2, '被拒，开始重读最新版');
  shown(first.el, tomato).click();
  await until(() => state(shown(first.el, tomato)) === 'pending', '后一下在排队');
  // 师傅离开，从菜单版本入口回来，显式打开历史版本。
  first.el.remove();
  const back = await open(w, { sameSession: true, hash: `#/admin/cooking-log?plan=${PLAN}&revision=${OLD}` });
  await until(() => box(back.el, ...LUNCH_A) && back.el.querySelector('[data-cooking-undo]'), '重开在历史版本上：格子是那一版的，离开菜单的记录单独列出');
  release();
  // 等结论只盯番茄炒蛋：它在两版菜单里都有。汤咖喱那一格在不在，正是下面要断言的。
  await until(() => alerts(back.el).length === 1 && state(shown(back.el, tomato)) !== 'pending', '两笔都有了结论');
  for (let i = 0; i < 5; i++) await turn();
  assert.ok(box(back.el, ...LUNCH_A), '历史版本里午餐的汤咖喱还在：放行最新版的读取没有换掉这一页');
  assert.equal(box(back.el, ...dinnerCell), undefined, '仍是历史版本的菜单：最新版才有的晚餐不在');
  assert.ok(back.el.querySelector('.adm-cooking-version').textContent.includes(OLD), '格子依据仍是师傅选的历史版本');
  assert.deepEqual(w.posts.map(post => [post.body.dishRef, post.body.planRevision, post.body.planBlobSha]), [[kbA, R, PLAN_BLOB], [TOMATO, R, PLAN_BLOB]], '两笔各发一次，都按点的时候看到的那版菜单，没有替师傅重发');
  assert.equal(alerts(back.el)[0].split('正在看较早的一版菜单').length - 1, 2, '两笔各说明各的：这一版上的勾选没有记下，请回到最新版');
  assert.doesNotMatch(alerts(back.el)[0], /已换成最新菜单/);
  assert.deepEqual([state(shown(back.el, LUNCH_A)), state(shown(back.el, tomato))], ['unconfirmed', 'unconfirmed']);
  // 历史版本上撤销离开菜单的那条记录：带记录自己那版计划的坐标，保存条件是重开读到的那一份。
  back.el.querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 3 && back.el.querySelector('[data-cooking-undo]') === null, '撤销存好');
  assert.deepEqual([w.posts[2].body.planRevision, w.posts[2].body.planBlobSha, w.posts[2].body.status], [R, PLAN_BLOB, 'undone']);
  assert.equal(w.posts[2].headers.get('If-Match'), 'f'.repeat(40), '带重开时读到的记录修订');
  assert.deepEqual([w.records[0].status, w.records[0].revision], ['undone', 2]);
  assert.ok(back.el.querySelector('.adm-cooking-version').textContent.includes(OLD) && box(back.el, ...LUNCH_A), '撤销之后看的仍是历史版本');
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
});

test('第一次读取失败后点重试：读出格子就退出错误态，错误卡片和重试按钮撤掉，之后保存被拒的原因照常显示；两次重试的回应乱序回来，只有最后一次作数', async () => {
  const down = () => ({ ok: false, errors: [{ path: '', code: 'unavailable', message: '' }] });
  const retry = (el) => el.querySelector('.adm-error-actions').children[0];
  // (a) 一次 503，点重试后 200：错误卡片和重试按钮撤掉；之后保存被拒（413）的原因要能显示。
  const a = worker(); let failing = true;
  a.onViewStatus = 503; a.onView = () => failing ? down() : null;
  const { el, coverage } = await open(a);
  await until(() => alerts(el).length === 1, '读不出来时说明原因');
  failing = false;
  retry(el).click();
  await until(() => box(el, ...LUNCH_A), '重试读出格子');
  for (let i = 0; i < 3; i++) await turn();
  assert.equal(el.querySelector('.adm-error'), null, '错误卡片和重试按钮撤掉');
  assert.deepEqual([alerts(el), coverage.at(-1)], [[], 'tracked'], '恢复正常的提示和把关');
  a.onPost = () => ({ status: 413, body: { ok: false, errors: [{ path: '/status', code: 'too_large', message: '照片太大了，从后台页面正常上传' }] } });
  shown(el, LUNCH_A).click();
  await until(() => alerts(el).length === 1, '保存被拒的原因显示出来');
  assert.match(alerts(el)[0], /实做记录到了保存上限[\s\S]*没有生效/);
  assert.equal(el.querySelector('.adm-error'), null, '是正常的提示，不是读不出来的那张卡片');
  // (b) 点了两次重试：先点的那次回应扣着，后点的先回来并读出格子；先点的那次随后以 503 回来，页面不退回错误态。
  const b = worker(); let downFirst = true;
  b.onViewStatus = 503; b.onView = () => downFirst ? down() : null;
  const second = await open(b);
  await until(() => alerts(second.el).length === 1, '第一次读不出来');
  let release; const gate = new Promise(resolve => { release = resolve; });
  b.onView = async () => { b.onView = () => null; await gate; b.onViewStatus = 503; return down(); };
  retry(second.el).click();
  await until(() => b.gets === 2, '第一次重试已发出，回应扣着');
  retry(second.el).click();
  await until(() => box(second.el, ...LUNCH_A), '第二次重试先回来，读出格子');
  release();
  for (let i = 0; i < 5; i++) await turn();
  assert.ok(box(second.el, ...LUNCH_A), '格子还在：先发出的那次读取晚了、还失败了，不把页面拉回错误态');
  assert.equal(second.el.querySelector('.adm-error'), null);
  assert.deepEqual([alerts(second.el), second.coverage.at(-1)], [[], 'tracked']);
  // (c) 反过来，扣着的那次其实成功了、在后面回来：页面已经读过，这一次不采用，也不再读。
  const c = worker(); let atFirst = true;
  c.onViewStatus = 503; c.onView = () => atFirst ? down() : null;
  const third = await open(c);
  await until(() => alerts(third.el).length === 1, '第一次读不出来');
  let letGo; const held = new Promise(resolve => { letGo = resolve; });
  c.onView = async () => { c.onView = () => null; c.onViewStatus = undefined; await held; };
  retry(third.el).click();
  await until(() => c.gets === 2, '第一次重试已发出，回应扣着');
  retry(third.el).click();
  await until(() => box(third.el, ...LUNCH_A), '第二次重试读出格子');
  letGo();
  for (let i = 0; i < 5; i++) await turn();
  assert.deepEqual([c.gets, third.el.querySelector('.adm-error'), alerts(third.el)], [3, null, []], '只有最后一次重试作数：晚回来的那次成功不采用，也不再读');
});

test('页面卸载后仍有写入在途（第二笔在途、第三笔待发）：整页更新照样被拦，直到都落定', async () => {
  const dinner = ['2026-12-14', 'dinner', kbB], tomato = ['2026-12-14', 'lunch', TOMATO];
  const w = worker(); const { el } = await open(w);
  await loaded(w, el);
  let releaseDinner, releaseTomato;
  const dinnerGate = new Promise(resolve => { releaseDinner = resolve; }), tomatoGate = new Promise(resolve => { releaseTomato = resolve; });
  w.onPost = async (call) => { if (call.body.dishRef === kbB) await dinnerGate; if (call.body.dishRef === TOMATO) await tomatoGate; return w.post(call.body, call.headers); };
  shown(el, LUNCH_A).click(); shown(el, dinner).click(); shown(el, tomato).click();
  await until(() => w.posts.length === 2 && state(shown(el, tomato)) === 'pending', '午餐存好，晚餐在途，番茄在排队');
  el.remove();
  assert.equal(pages.inspectReloadSafety().reason, 'saving');
  releaseDinner();
  await until(() => w.posts.length === 3, '卸载后排队的那一笔照常发出');
  assert.equal(w.records.length, 2);
  assert.equal(pages.inspectReloadSafety().reason, 'saving', '在途的那一笔已经没有页面了，整页更新仍要拦');
  assert.equal(pages.inspectReloadSafety().records.filter(r => r.phase === 'busy').length, 1, '在途的那一笔有票据');
  releaseTomato();
  await until(() => w.records.length === 3, '三笔都存好');
  assert.equal(pages.inspectReloadSafety().reason, 'clear');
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
  assert.ok(csv.startsWith('planId,date,mealType,recipeKey,refs,planRevision,status,updatedAt,revision,name\r\n'), csv.slice(0, 80));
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

/**
 * 连续重开（第五轮复核的补测）：每次重读取到快照后先扣住响应，等同一会话重开页面并读完再放行。
 * 四条路径：迟到的成功回执（receipt）、菜单已改被拒后的重读（conflict）、别的计划也确认了同一道菜（cross-plan）、
 * 这一格随后被撤销（undo）。最后在页面上点 JSON、CSV 导出，从下载的内容分别重算。
 */
async function reopenRace(path, interruptions) {
  const w = worker();
  const dinner = ['2026-12-14', 'dinner', kbB];
  const historical = path === 'receipt' || path === 'conflict';
  w.menus.set(OLD, w.slots.filter(slot => slot.dishRef !== kbB));
  w.planBlobs.set(OLD, '8'.repeat(40));
  let { el } = await open(w);
  await loaded(w, el);
  const reopen = async (old) => {
    el.remove();
    const hash = `#/admin/cooking-log?plan=${PLAN}` + (old ? `&revision=${OLD}` : '');
    ({ el } = await open(w, { hash, sameSession: true }));
    await until(() => shown(el, LUNCH_A), '重开页已读出午餐');
    assert.equal(Boolean(shown(el, dinner)), !old);
  };
  const receipt = Promise.withResolvers();
  w.onPost = async (call) => {
    if (path === 'conflict') {
      w.head = 'd'.repeat(40);
      w.planBlobSha = '7'.repeat(40);
      w.slots = w.slots.filter(slot => slot.mealType !== 'breakfast');
    }
    const out = w.post(call.body, call.headers);
    assert.equal(out.status, path === 'conflict' ? 409 : 200);
    await receipt.promise;
    return out;
  };
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1, '已发出确认');
  if (path !== 'conflict') await reopen(false); // 使迟到的 200 触发对账
  let release = receipt.resolve;
  for (let i = 1; i <= interruptions; i++) {
    const gate = Promise.withResolvers();
    let started = false;
    w.onView = async (call) => {
      w.onView = null; // 重开页的读取照常返回
      const snapshot = structuredClone(w.view(call.url.searchParams.get('revision') ?? undefined));
      started = true;
      await gate.promise;
      return snapshot;
    };
    release();
    await until(() => started || pages.inspectReloadSafety().reason === 'clear', `第 ${i} 次重读已取到快照`);
    assert.ok(started, `第 ${i} 次重读：这一笔没有再读就落定了——判不清先后的读回不该采用`);
    if (path === 'cross-plan' && i === interruptions) {
      w.elsewhere.push(done('2026-12-21', 'lunch', KEY_A, kbA));
      w.head = 'f'.repeat(40);
    }
    if (path === 'undo' && i === interruptions) {
      w.records = [{ ...w.records[0], status: 'undone', revision: 2 }];
      w.blobSha = '6'.repeat(40);
      w.head = 'f'.repeat(40);
    }
    await reopen(historical && i === interruptions);
    release = gate.resolve;
  }
  const read = () => ({
    historical: el.querySelector('.adm-cooking-version').textContent.includes(OLD),
    latestOnlyDinner: Boolean(shown(el, dinner)),
    count: Number(count(el, KEY_A) ?? 0),
  });
  const before = read();
  assert.equal(before.historical, historical);
  release();
  await until(() => state(shown(el, LUNCH_A)) !== 'pending' && pages.inspectReloadSafety().reason === 'clear', '写入已落定');
  for (let i = 0; i < 5; i++) await turn();
  const after = read();
  const displayed = state(shown(el, LUNCH_A));
  const recorded = w.records[0]?.status ?? 'unconfirmed';
  // 两种导出：JSON 看记录明细和榜单，CSV 看明细行。只用固定的合成明细，不含引号、逗号或换行的字段。
  el.querySelector('[data-cooking-export="json"]').click();
  await until(() => downloads.length === 1, '下载 JSON');
  el.querySelector('[data-cooking-export="csv"]').click();
  await until(() => downloads.length === 2, '下载 CSV');
  const doc = JSON.parse(await downloads[0].text());
  const json = doc.records.filter(r => r.recipeKey === KEY_A && r.status === 'done').length;
  const [header, ...rows] = (await downloads[1].text()).trim().split(/\r?\n/);
  const columns = header.split(',');
  const csv = rows.filter((line) => {
    const parts = line.split(',');
    return parts[columns.indexOf('recipeKey')] === KEY_A && parts[columns.indexOf('status')] === 'done';
  }).length;
  const gets = w.gets;
  el.remove();
  return { path, interruptions, gets, before, after, displayed, recorded, exported: { json, csv },
    issue: after.historical !== historical || after.latestOnlyDinner === historical || after.count !== json || after.count !== csv
      || displayed !== recorded || json !== csv || json !== (doc.leaderboard.find(r => r.recipeKey === KEY_A)?.count ?? 0) };
}

test('连续重开：回执对账和冲突重读的每一次读回都判得清先后才采用——重开几次，页面都仍是重开时选的那一版，格子、次数榜与 JSON、CSV 导出一致', async () => {
  const results = [];
  for (const path of ['receipt', 'conflict', 'cross-plan', 'undo']) for (const n of [2, 3, 4]) results.push(await reopenRace(path, n));
  assert.deepEqual(results.filter(r => r.issue), [], '重开页刚读到的视图没有被过时的读回盖掉');
  // 判不清先后就再读，没有「到第三次硬采用」。每次被重开打断的读都不算，最后补一次判得清的。
  // 成功回执的三条路径读 n + 1 次（n 次被打断，1 次作数）；读取总数里另有首读 1 次、重开 n 次，和放行回执之前先重开的那 1 次。
  // 菜单已改那条在历史版本上不再读，由「正在看较早的一版」直接说明：读 n 次，另有首读 1 次、重开 n 次。
  const reads = results.map(r => [r.path, r.interruptions, r.gets - 1 - r.interruptions - (r.path === 'conflict' ? 0 : 1)]);
  assert.deepEqual(reads, ['receipt', 'conflict', 'cross-plan', 'undo'].flatMap(path => [2, 3, 4].map(n => [path, n, path === 'conflict' ? n : n + 1])));
});

test('地址点名的那一版原是最新，随后被别人换菜：勾选被拒后仍照点名的那一版画着，不读、不换成最新菜单；说明菜单已更新，请回到最新版', async () => {
  const w = worker(); const dinnerCell = ['2026-12-14', 'dinner', kbB];
  w.menus.set(R, structuredClone(w.slots));
  const hash = `#/admin/cooking-log?plan=${PLAN}&revision=${R}`;
  const { el } = await open(w, { hash });
  await loaded(w, el);
  assert.ok(shown(el, dinnerCell), '点名的那一版此刻就是最新：晚餐的羊腩煲在');
  // 另一端换了菜：晚餐的羊腩煲换走，提交也往前走了。
  w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'dinner' && s.dishRef === kbB));
  w.planBlobSha = 'd'.repeat(40); w.head = 'e'.repeat(40);
  shown(el, LUNCH_A).click();
  await until(() => alerts(el).length === 1 && pages.inspectReloadSafety().reason === 'clear', '被拒，有了结论');
  for (let i = 0; i < 5; i++) await turn();
  assert.ok(shown(el, LUNCH_A) && shown(el, dinnerCell), '仍是指名的那一版菜单：被换走的晚餐还在');
  const version = el.querySelector('.adm-cooking-version').textContent;
  assert.ok(version.includes(R) && version.includes('正在看较早的一版菜单'), '格子依据仍是指名的版本，页面知道它已是较早的一版');
  assert.equal(location.hash, hash, '地址没变');
  assert.deepEqual([state(shown(el, LUNCH_A)), w.records.length, w.posts.length], ['unconfirmed', 0, 1], '那一下没有记下，也没有替师傅重发');
  assert.match(alerts(el)[0], /菜单计划已更新/);
  assert.doesNotMatch(alerts(el)[0], /已换成最新菜单/);
  const latest = el.querySelector('.adm-cooking-status').querySelector('a')?.getAttribute('href') ?? '';
  assert.deepEqual([latest.includes('revision='), latest.includes(`plan=${PLAN}`), latest.includes('/2026-12-14')], [false, true, true], '给「回到最新版」：不带版本，仍是这份计划的这一周');
  assert.ok(cookingCalls(w).filter(c => c.url.pathname === `/cooking-logs/${PLAN}`).every(c => c.method === 'POST' || c.url.searchParams.get('revision') === R), '没有去读最新版');
});

test('点名的那一版原是最新，保存途中重开，提交之后菜单才被别人换掉：对账读到的最新菜单不换掉点名的那一版，如实说明它已是较早的一版', async () => {
  const w = worker(); const dinnerCell = ['2026-12-14', 'dinner', kbB];
  w.menus.set(R, structuredClone(w.slots));
  const hash = `#/admin/cooking-log?plan=${PLAN}&revision=${R}`;
  const first = await open(w, { hash });
  await loaded(w, first.el);
  let land; const held = new Promise(resolve => { land = resolve; });
  w.onPost = async (call) => { w.onPost = null; await held; return w.post(call.body, call.headers); };
  shown(first.el, LUNCH_A).click();
  await until(() => w.posts.length === 1, '确认在途，还没落地');
  first.el.remove();
  const back = await open(w, { sameSession: true, hash });
  await until(() => box(back.el, ...LUNCH_A), '重开读出点名的那一版（此时还没记下）');
  // 这一笔记下之后、对账读取之前，另一端换了菜。
  w.onView = () => { w.onView = null; w.slots = w.slots.filter(s => !(s.date === '2026-12-14' && s.mealType === 'dinner' && s.dishRef === kbB)); w.planBlobSha = 'd'.repeat(40); w.head = 'f'.repeat(40); };
  land();
  await until(() => state(shown(back.el, LUNCH_A)) === 'done' && alerts(back.el).length === 1 && pages.inspectReloadSafety().reason === 'clear', '存好了，对账也读过了');
  for (let i = 0; i < 5; i++) await turn();
  assert.ok(shown(back.el, dinnerCell), '仍是点名的那一版菜单：被换走的晚餐还在，没有换成最新菜单');
  const version = back.el.querySelector('.adm-cooking-version').textContent;
  assert.ok(version.includes(R) && version.includes('正在看较早的一版菜单'), '格子依据仍是指名的版本，页面知道它已是较早的一版');
  assert.equal(location.hash, hash, '地址没变');
  assert.deepEqual([w.records[0].status, w.posts.length], ['done', 1]);
  assert.match(alerts(back.el)[0], /正在看较早的一版菜单/);
});

test('保存途中重开到历史版本、对账的那次读取失败：这一笔照常记为存好了；新确认的菜不在历史菜单里，「已不在这版菜单里」缺它——如实说明并给重试读取，读出来就有撤销入口', async () => {
  const w = worker(); const dinnerCell = ['2026-12-14', 'dinner', kbB];
  w.menus.set(OLD, w.slots.filter(s => s.dishRef !== kbB)); w.planBlobs.set(OLD, '8'.repeat(40));
  const first = await open(w);
  await loaded(w, first.el);
  let land; const held = new Promise(resolve => { land = resolve; });
  w.onPost = async (call) => { w.onPost = null; await held; return w.post(call.body, call.headers); };
  shown(first.el, dinnerCell).click();
  await until(() => w.posts.length === 1, '晚餐的确认在途，还没落地');
  first.el.remove();
  const back = await open(w, { sameSession: true, hash: `#/admin/cooking-log?plan=${PLAN}&revision=${OLD}` });
  await until(() => box(back.el, ...LUNCH_A), '重开在历史版本上，此时还没有历史记录');
  assert.equal(back.el.querySelector('[data-cooking-undo]'), null);
  w.onView = () => ({ message: 'unavailable' }); w.onViewStatus = 503;
  land();
  await until(() => alerts(back.el).length === 1 && pages.inspectReloadSafety().reason === 'clear', '回执落地，对账的读取失败');
  for (let i = 0; i < 5; i++) await turn();
  assert.deepEqual([w.records.length, w.records[0].status, w.view(OLD).offMenu.length, w.posts.length], [1, 'done', 1, 1], 'Worker 已记下，仍读得到一条可撤销的历史记录；没有重发');
  assert.equal(back.el.querySelector('[data-cooking-undo]'), null, '回执不带这份列表：页面上还没有撤销入口');
  assert.match(alerts(back.el)[0], /已经保存/);
  assert.doesNotMatch(alerts(back.el)[0], /没有记下|没有存下/);
  const retry = back.el.querySelector('.adm-cooking-status').querySelector('button');
  assert.ok(retry, '给「重试读取」');
  w.onView = null; w.onViewStatus = undefined;
  retry.click();
  await until(() => back.el.querySelector('[data-cooking-undo]'), '重试读到历史记录');
  assert.deepEqual([alerts(back.el), count(back.el, KEY_B)], [[], '1']);
  back.el.querySelector('[data-cooking-undo]').click();
  await until(() => w.posts.length === 2 && back.el.querySelector('[data-cooking-undo]') === null, '撤销存好');
  assert.deepEqual([w.posts[1].body.status, w.posts[1].body.planRevision, w.records[0].status], ['undone', R, 'undone'], '带记录自己那版计划的坐标');
});

test('地址点名的那一版原是最新，连着确认两格：两笔都照地址点名的这一版落盘，页面不跟着回执的提交往前走，也不误报「较早的一版」', async () => {
  const w = worker(); const dinnerCell = ['2026-12-14', 'dinner', kbB];
  w.menus.set(R, structuredClone(w.slots));
  const hash = `#/admin/cooking-log?plan=${PLAN}&revision=${R}`;
  const { el } = await open(w, { hash });
  await loaded(w, el);
  shown(el, LUNCH_A).click();
  await until(() => w.posts.length === 1 && state(shown(el, LUNCH_A)) === 'done' && pages.inspectReloadSafety().reason === 'clear', '第一笔落定');
  shown(el, dinnerCell).click();
  await until(() => w.posts.length === 2 && state(shown(el, dinnerCell)) === 'done' && pages.inspectReloadSafety().reason === 'clear', '第二笔落定');
  for (let i = 0; i < 5; i++) await turn();
  assert.deepEqual(w.posts.map(c => c.body.planRevision), [R, R], '第二笔的坐标仍是地址点名的那一版，不是第一笔回执带来的提交');
  assert.deepEqual(w.records.map(r => [r.mealType, r.status, r.planRevision]), [['lunch', 'done', R], ['dinner', 'done', R]]);
  assert.equal(location.hash, hash, '地址没变');
  const version = el.querySelector('.adm-cooking-version').textContent;
  assert.ok(version.includes(R) && !version.includes('正在看较早的一版菜单'), '格子依据仍是指名的版本；菜单没被别人换过，不误报较早的一版');
  assert.deepEqual([alerts(el), count(el, KEY_A), count(el, KEY_B)], [[], '1', '1'], '没有要师傅留意的说明；次数榜照常');
});

test('点名的那一版原是最新，保存途中重开，另一端只改了菜名（菜单文件没换）：迟到的回执对账后仍照点名的那一版画，不换成新菜名', async () => {
  const w = worker();
  w.menus.set(R, structuredClone(w.slots));
  const hash = `#/admin/cooking-log?plan=${PLAN}&revision=${R}`;
  const first = await open(w, { hash });
  await loaded(w, first.el);
  let land; const held = new Promise(resolve => { land = resolve; });
  w.onPost = async (call) => { w.onPost = null; await held; return w.post(call.body, call.headers); };
  shown(first.el, LUNCH_A).click();
  await until(() => w.posts.length === 1, '确认在途，还没落地');
  first.el.remove();
  const back = await open(w, { sameSession: true, hash });
  await until(() => box(back.el, ...LUNCH_A), '重开读出点名的那一版');
  // 对账读取之前，另一端只改了晚餐那道菜的名字：计划文件没动，指纹不变，提交往前走了。
  w.onView = () => { w.onView = null; w.slots = w.slots.map(s => s.dishRef === kbB ? { ...s, name: { zh: '新式羊腩煲' } } : s); w.head = 'f'.repeat(40); };
  land();
  await until(() => state(shown(back.el, LUNCH_A)) === 'done' && pages.inspectReloadSafety().reason === 'clear', '存好了，对账也读过了');
  for (let i = 0; i < 5; i++) await turn();
  assert.equal(w.planBlobSha, PLAN_BLOB, '菜单文件没换');
  assert.ok(box(back.el, '2026-12-14', 'dinner', kbB), '晚餐的格子还在');
  assert.ok(back.el.textContent.includes('古法羊腩煲') && !back.el.textContent.includes('新式羊腩煲'), '菜名仍是指名的那一版的，没换成最新提交里的新名字');
  assert.deepEqual([w.records[0].status, w.records[0].planRevision, location.hash], ['done', R, hash], '这一笔照点名的版本落盘，地址没变');
});

test('新版上排队勾两道菜，首笔回执前重开到不含这两道菜的历史菜单：两笔都存好，历史菜单上两个撤销入口都在，不用师傅点重试读取', async () => {
  const w = worker(); const dinnerCell = ['2026-12-14', 'dinner', kbB], tomatoCell = ['2026-12-14', 'lunch', TOMATO];
  w.menus.set(OLD, w.slots.filter(s => s.dishRef !== kbB && s.dishRef !== TOMATO)); w.planBlobs.set(OLD, '8'.repeat(40));
  const first = await open(w);
  await loaded(w, first.el);
  let land; const held = new Promise(resolve => { land = resolve; });
  w.onPost = async (call) => { w.onPost = null; await held; return w.post(call.body, call.headers); };
  shown(first.el, dinnerCell).click();
  shown(first.el, tomatoCell).click();
  await until(() => w.posts.length === 1, '第一笔在途，第二笔排队');
  first.el.remove();
  const back = await open(w, { sameSession: true, hash: `#/admin/cooking-log?plan=${PLAN}&revision=${OLD}` });
  await until(() => box(back.el, ...LUNCH_A), '重开在历史版本上，此时还没有历史记录');
  land();
  await until(() => w.posts.length === 2 && pages.inspectReloadSafety().reason === 'clear', '两笔都落定');
  for (let i = 0; i < 5; i++) await turn();
  assert.deepEqual([w.records.length, w.view(OLD).offMenu.length], [2, 2], '两笔都存好；Worker 的历史视图有两个撤销项');
  assert.equal(back.el.querySelectorAll('[data-cooking-undo]').length, 2, '页面画出两个撤销入口，不是只有一个');
  assert.deepEqual([back.el.querySelector('.adm-cooking-status').querySelector('button'), alerts(back.el)], [null, []], '列表已补齐：没有「重试读取」，也没有别的提示');
});

test('首笔对账读取失败、列表没补齐，排队的后一笔又被拒：「重试读取」不被后一笔的原因遮掉，读出来才有撤销入口', async () => {
  const w = worker(); const dinnerCell = ['2026-12-14', 'dinner', kbB];
  w.menus.set(OLD, w.slots.filter(s => s.dishRef !== kbB)); w.planBlobs.set(OLD, '8'.repeat(40));
  const first = await open(w);
  await loaded(w, first.el);
  let land; const held = new Promise(resolve => { land = resolve; });
  w.onPost = async (call) => w.posts.length === 1 ? (await held, w.post(call.body, call.headers))
    : { status: 413, body: { ok: false, errors: [{ path: '/status', code: 'too_large', message: 'x' }] } };
  shown(first.el, dinnerCell).click();
  await until(() => w.posts.length === 1, '第一笔在途');
  first.el.remove();
  const back = await open(w, { sameSession: true, hash: `#/admin/cooking-log?plan=${PLAN}&revision=${OLD}` });
  await until(() => box(back.el, ...LUNCH_A), '重开在历史版本上');
  shown(back.el, LUNCH_A).click(); // 排在第一笔后面
  w.onView = () => ({ message: 'unavailable' }); w.onViewStatus = 503;
  land();
  await until(() => w.posts.length === 2 && pages.inspectReloadSafety().reason === 'clear', '第一笔存好、对账没读到；后一笔被拒');
  for (let i = 0; i < 5; i++) await turn();
  const status = () => back.el.querySelector('.adm-cooking-status');
  assert.deepEqual([w.records.length, back.el.querySelectorAll('[data-cooking-undo]').length], [1, 0], '第一笔已记下；回执带不来这份列表，页面上还没有撤销入口');
  assert.match(status().textContent, /到了保存上限/, '后一笔被拒的原因在');
  assert.match(status().textContent, /已经保存/, '第一笔「已保存、列表可能不全」的说明也在');
  const retry = status().querySelector('button');
  assert.ok(retry, '仍给「重试读取」，没被后一笔的原因遮掉');
  w.onView = null; w.onViewStatus = undefined;
  retry.click();
  await until(() => back.el.querySelector('[data-cooking-undo]'), '重试读到历史记录');
  assert.doesNotMatch(status().textContent, /已经保存/);
  assert.match(status().textContent, /到了保存上限/, '没存下的那一下照旧说明');
});

test('英乌界面：格子、读屏标签、菜单外的菜和次数榜按 06 的同版译名显示；没有同版译名的照记录显示并标明；身份、计次和导出不变', async () => {
  // Astra 对 7fc818b 的复验 P2（thread_mxrzrludvw4ebupe，astra-7fc818b/README.md）：英乌界面上这四处都是 Worker 给的中文菜名，
  // 也没标明未翻译。06 只有 kbA 这一版的译名：kbA 显示译名；kbB 和老菜番茄炒蛋照记录显示，并标明未翻译。
  const hash = id => (id.replaceAll('-', '') + id.replaceAll('-', '')).slice(0, 64);
  const fixed = (id, zh) => ({ schemaVersion: '3', name: { zh }, components: [], provenance: { source: 'knowledge', recipeId: id, recipeVersion: 1, snapshotHash: hash(id) } });
  const curryIn = { en: 'Soup curry', uk: 'Суп-карі', zh: '汤咖喱' };
  for (const lang of ['en', 'uk', 'zh']) {
    const w = worker();
    w.catalog = revision => ({ commit: revision, dishes: { [kbA]: fixed(A, '汤咖喱'), [kbB]: fixed(B, '古法羊腩煲'), [TOMATO]: { schemaVersion: '3', name: { zh: '番茄炒蛋' }, components: [] } },
      ingredients: {}, techniques: [], suppliers: [], translations: { machine: 1, human: 0, stale: 0 } });
    w.packs = url => ({ commit: url.searchParams.get('revision'), packs: Object.fromEntries(url.searchParams.getAll('dish').filter(dish => dish === kbA).map(dish =>
      [dish, { schemaVersion: '1', dishRef: dish, snapshotHash: hash(A), recipeId: A, recipeVersion: 1, entries: [{ path: '/name', source: '汤咖喱', en: 'Soup curry', uk: 'Суп-карі' }] }])) });
    // 14 日午餐的 kbA、晚餐的 kbB 做过；17 日午餐的 kbA 已不在这版菜单上（菜单外，仍计次）。
    w.records = [done(...LUNCH_A.slice(0, 2), KEY_A, kbA), done('2026-12-14', 'dinner', KEY_B, kbB), done('2026-12-17', 'lunch', KEY_A, kbA)]; w.blobSha = 'f'.repeat(40);
    const { el } = await open(w, { lang });
    await loaded(w, el);
    const nameOf = cell => cell.parentNode.querySelector('.adm-cooking-name');
    await until(() => nameOf(box(el, ...LUNCH_A)).textContent === curryIn[lang], `${lang}: 同版译名到了`);
    const marked = node => node.querySelectorAll('[data-untranslated]').map(x => [x.textContent, x.getAttribute('lang')]).sort();
    const curry = box(el, ...LUNCH_A), lamb = box(el, '2026-12-14', 'dinner', kbB), tomato = box(el, '2026-12-14', 'lunch', TOMATO);
    assert.ok(curry.getAttribute('aria-label').startsWith(`${curryIn[lang]} · `), `${lang}: 读屏标签也是这个名字：${curry.getAttribute('aria-label')}`);
    assert.deepEqual([nameOf(lamb).textContent, nameOf(tomato).textContent], ['古法羊腩煲', '番茄炒蛋'], `${lang}: 没有同版译名的照记录显示`);
    assert.ok(lamb.getAttribute('aria-label').startsWith('古法羊腩煲 · '));
    const off = el.querySelector(`[data-off-recipe="${KEY_A}"]`);
    assert.ok(off && off.textContent.includes(` · ${curryIn[lang]}`), `${lang}: 菜单外的那一行：${off?.textContent}`);
    const rank = key => el.querySelector(`[data-recipe="${key}"]`).querySelector('span').textContent;
    assert.deepEqual([rank(KEY_A), rank(KEY_B)], [curryIn[lang], '古法羊腩煲'], `${lang}: 次数榜`);
    const body = el.querySelector('.adm-cooking-body');
    assert.deepEqual(marked(body), lang === 'zh' ? [] : [['古法羊腩煲', 'zh-Hans'], ['古法羊腩煲', 'zh-Hans'], ['番茄炒蛋', 'zh-Hans']], `${lang}: 只标明没有译文的那几个`);
    // 只影响显示：计次、勾选发出的请求和导出都照旧。
    assert.deepEqual([count(el, KEY_A), count(el, KEY_B)], ['2', '1']);
    assert.equal(curry.dataset.dish, kbA);
    box(el, '2026-12-15', 'lunch', kbA).click();
    await until(() => w.posts.length === 1 && w.records.length === 4, `${lang}: 勾上 15 日的午餐`);
    assert.deepEqual([w.posts[0].body.date, w.posts[0].body.mealType, w.posts[0].body.dishRef, w.posts[0].body.status], ['2026-12-15', 'lunch', kbA, 'done']);
    el.querySelector('[data-cooking-export="json"]').click();
    await until(() => downloads.length === 1, `${lang}: 下载 JSON`);
    const exported = await downloads[0].text();
    assert.ok(exported.includes('汤咖喱') && !exported.includes('Soup curry') && !exported.includes('Суп-карі'), `${lang}: 导出照记录的菜名`);
  }
});
