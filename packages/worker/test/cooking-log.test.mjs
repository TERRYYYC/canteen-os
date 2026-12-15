/**
 * 实做记录（ADR-0013 §5）：按周、日、餐次的勾选，一格一次，私有，限师傅和管理员。
 * L1：直接调 dist/index.js 的 fetch，Git Data API 由内存假仓库打桩。
 * 这些用例证明端点合同；真实本机仓库、页面和公开投影另在隔离副本实测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient } from '../dist/github.js';
import { API, FakeRepo, REPO, WORKER, bearer, call, gitBlobSha, makeEnv } from './helpers.mjs';
import * as core from '@canteenos/core';

const worker = (await import(WORKER)).default;

const A = '009eb043-5f32-4720-a1ae-ba796bf496eb';
const B = '3709289a-7bf0-4ff3-9f78-0b517755a254';
const C = '4ba1fbad-1111-4db1-8852-f98a7fb111f8';
const KEY_A = `recipe:${A}`, KEY_B = `recipe:${B}`, KEY_C = `recipe:${C}`;
const kb = (id, version) => `kb-${id.replaceAll('-', '')}-v${version}`;
const PLAN = 'week-2026-50', NEXT = 'week-2026-51';
const LOG = `data/cooking-logs/${PLAN}.json`, NEXT_LOG = `data/cooking-logs/${NEXT}.json`;
const T0 = '2026-10-19T09:14:00.000Z', T1 = '2026-10-19T09:15:00.000Z', T2 = '2026-10-19T09:16:00.000Z';
const MINUTE = 60_000;

const knowledgeDish = (name, id, version) => ({ schemaVersion: '3', name: { zh: name }, components: [{ ingredientRef: 'salt' }],
  provenance: { source: 'knowledge', recipeId: id, recipeVersion: version, snapshotHash: 'a'.repeat(64), sourceUrl: 'https://example.org/PRIVATE_SOURCE_URL' } });
const legacyDish = () => ({ name: { zh: '番茄炒蛋' }, provenance: { source: 'video', videoUrl: 'https://example.org/PRIVATE_VIDEO' } });
const meal = (date, mealType, dishRef) => ({ date, mealType, dishRef });
const planV1 = () => ({ schemaVersion: '3', name: { zh: '第 50 周菜单' }, dateRange: { start: '2026-12-14', end: '2026-12-20' }, meals: [
  meal('2026-12-14', 'lunch', kb(A, 1)), meal('2026-12-14', 'lunch', 'tomato-egg-stir-fry'),
  meal('2026-12-14', 'dinner', kb(B, 1)),
  meal('2026-12-15', 'lunch', kb(A, 1)),
] });
const planPath = (id = PLAN) => `data/menu-plans/${id}.json`;
const nextPlan = () => ({ schemaVersion: '3', name: { zh: '第 51 周菜单' }, meals: [meal('2026-12-21', 'lunch', kb(B, 1))] });
const swappedPlan = () => ({ ...planV1(), meals: planV1().meals.map((row) => row.date === '2026-12-14' && row.mealType === 'lunch' && row.dishRef === kb(A, 1) ? meal('2026-12-14', 'lunch', kb(C, 1)) : row) });

/** 最近一次 setup() 的种子版本和那一份计划的 blobSha：页面勾选时总是带上所见计划的这两项，这里作为默认值。 */
let seed = { revision: '', planBlob: '' };
const planBlobOf = (plan) => gitBlobSha(Buffer.from(JSON.stringify(plan)));
/** 页面的做法：勾选请求带着渲染格子时读到的那一版计划。 */
const coords = (view) => ({ planRevision: view.revision, planBlobSha: view.planBlobSha });
const seenAt = async (env, query = '') => coords((await read(env, query)).body);

/**
 * 本机的私有仓库绑定。实做记录只在这个绑定下开放（auth.ts 的 PRIVATE_STORE），所以这里让同一个内存假仓库
 * 充当它。fetch 现取现用：用例替换 env.__fetch 时它也跟着换。托管默认配置（没有这个绑定）另有专门的用例。
 */
/** 收 makeEnv 的结果，给其中的 env 加上绑定，原样返回。 */
function bindLocalStore(repo, made) {
  const { env } = made;
  env.LOCAL_REPOSITORY = new GitHubClient({ repo: REPO, branch: 'main', apiBase: API, token: 'pat-not-a-real-token', fetch: (input, init) => env.__fetch(input, init) });
  return made;
}

function setup(plan = planV1()) {
  const repo = new FakeRepo();
  const files = {
    'data/techniques.json': '[]',
    [planPath()]: JSON.stringify(plan),
    [`data/dishes/${kb(A, 1)}.json`]: JSON.stringify(knowledgeDish('汤咖喱', A, 1)),
    [`data/dishes/${kb(A, 2)}.json`]: JSON.stringify(knowledgeDish('汤咖喱', A, 2)),
    [`data/dishes/${kb(B, 1)}.json`]: JSON.stringify(knowledgeDish('古法羊腩煲', B, 1)),
    'data/dishes/tomato-egg-stir-fry.json': JSON.stringify(legacyDish()),
    'data/ingredients/salt.json': JSON.stringify({ schemaVersion: '2', name: { zh: '盐' }, baseUnit: 'g', trackStock: false }),
  };
  const revision = repo.commit(files);
  seed = { revision, planBlob: planBlobOf(plan) };
  const { env, logs, clock } = bindLocalStore(repo, makeEnv(repo));
  return { repo, files, revision, planBlob: seed.planBlob, env, logs, clock };
}

const read = (env, query = '', id = PLAN) => call(worker, env, 'GET', `/cooking-logs/${id}${query}`, { headers: bearer('chef') });
const exportAll = (env, role = 'chef') => call(worker, env, 'GET', '/cooking-logs', { headers: bearer(role) });
const change = (over = {}) => ({ date: '2026-12-14', mealType: 'lunch', dishRef: kb(A, 1), status: 'done', planRevision: seed.revision, planBlobSha: seed.planBlob, ...over });
const write = (env, body, headers = {}, role = 'chef', id = PLAN) =>
  call(worker, env, 'POST', `/cooking-logs/${id}`, { headers: { ...bearer(role), ...headers }, body });
const stored = (repo, path = LOG) => JSON.parse(repo.fileText(path));
const otherFilesUnchanged = (repo, files, skip = [LOG]) => {
  for (const [path, text] of Object.entries(files)) if (!skip.includes(path)) assert.equal(repo.fileText(path), text, `${path} 不该变`);
};
/** 先确认第一格，返回之后的保存条件。 */
async function markFirst(env, over = {}, headers = {}) {
  const first = await write(env, change(over), { 'If-None-Match': '*', ...headers });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  return first;
}

test('仅师傅和管理员：采购与匿名对三个端点一律拒绝，且在任何仓库读取之前', async () => {
  const routes = [['GET', '/cooking-logs'], ['GET', `/cooking-logs/${PLAN}`], ['POST', `/cooking-logs/${PLAN}`]];
  const body = (method) => (method === 'POST' ? { body: change() } : {});
  const allowed = setup();
  for (const [method, path] of routes) {
    for (const role of ['chef', 'admin']) {
      const r = await call(worker, allowed.env, method, path, { headers: bearer(role), ...body(method) });
      assert.notEqual(r.status, 401, `${role} ${method} ${path}`); assert.notEqual(r.status, 403, `${role} ${method} ${path}`);
    }
  }
  const denied = setup();
  for (const [method, path] of routes) {
    const buyer = await call(worker, denied.env, method, path, { headers: bearer('buyer'), ...body(method) });
    assert.equal(buyer.status, 403, `buyer ${method} ${path}`);
    const anonymous = await call(worker, denied.env, method, path, body(method));
    assert.equal(anonymous.status, 401, `anonymous ${method} ${path}`);
  }
  assert.equal(denied.repo.calls.length, 0, '被拒绝的请求一次仓库都没读');
});

test('本机团队绑定只放宽采购的日常工作，不放宽实做记录', async () => {
  const { env } = setup();
  env.LOCAL_REPOSITORY = { getHeadSha: async () => { throw new Error('must not read'); } };
  for (const [method, path] of [['GET', '/cooking-logs'], ['GET', `/cooking-logs/${PLAN}`], ['POST', `/cooking-logs/${PLAN}`]]) {
    const buyer = await call(worker, env, method, path, { headers: bearer('buyer'), ...(method === 'POST' ? { body: change() } : {}) });
    assert.equal(buyer.status, 403, `buyer ${method} ${path}`);
  }
});

test('实做记录不是 /source 的可读种类，采购清单索引也不列出它', async () => {
  const { env } = setup();
  const source = await call(worker, env, 'GET', `/source/cooking-log/${PLAN}`, { headers: bearer('chef') });
  assert.equal(source.status, 400);
  assert.equal(source.body.errors[0].code, 'bad_id');
  const index = await call(worker, env, 'GET', '/shopping-lists', { headers: bearer('buyer') });
  assert.equal(index.status, 200);
  assert.deepEqual(index.body.items, []);
});

test('默认未确认：按日和餐次读出格子，旧菜用独立引用，记录和榜单都是空的', async () => {
  const { env, revision, planBlob } = setup();
  const r = await read(env);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.commit, revision);
  assert.equal(r.body.revision, revision);
  assert.equal(r.body.planBlobSha, planBlob, '视图给出这一版计划的 blobSha，勾选时原样带回');
  assert.deepEqual(r.body.plan, { id: PLAN, name: { zh: '第 50 周菜单' }, weeks: ['2026-12-14'] });
  assert.deepEqual(r.body.slots.map((s) => [s.date, s.mealType, s.dishRef, s.recipeKey, s.recipeVersion, s.name]), [
    ['2026-12-14', 'lunch', kb(A, 1), KEY_A, 1, { zh: '汤咖喱' }],
    ['2026-12-14', 'lunch', 'tomato-egg-stir-fry', 'dish:tomato-egg-stir-fry', null, { zh: '番茄炒蛋' }],
    ['2026-12-14', 'dinner', kb(B, 1), KEY_B, 1, { zh: '古法羊腩煲' }],
    ['2026-12-15', 'lunch', kb(A, 1), KEY_A, 1, { zh: '汤咖喱' }],
  ]);
  assert.deepEqual(r.body.slots.map((s) => s.refs.map((ref) => [ref.dishRef, ref.recipeVersion])),
    [[[kb(A, 1), 1]], [['tomato-egg-stir-fry', null]], [[kb(B, 1), 1]], [[kb(A, 1), 1]]], '一格记住它各行的固定引用和版本');
  assert.deepEqual(r.body.offMenu, [], '没有离开菜单的实做记录');
  assert.deepEqual(r.body.log, { blobSha: null, records: [] });
  assert.deepEqual(r.body.leaderboard, []);
  assert.ok(!JSON.stringify(r.body).includes('PRIVATE_'), '不带菜的私有来源');
  assert.ok(!('provenance' in r.body.slots[0]), '格子只有名称和身份，不外泄 provenance');
});

test('保存条件：缺头 428，两头同给或形状不对 400，更新用了不存在的版本 409，都不写', async () => {
  for (const [headers, status, code] of [[{}, 428, 'precondition_required'], [{ 'If-Match': '*' }, 400, 'invalid_precondition'],
    [{ 'If-Match': '0'.repeat(40), 'If-None-Match': '*' }, 400, 'invalid_precondition'], [{ 'If-Match': '0'.repeat(40) }, 409, 'conflict'],
    [{ 'If-Match': 'abc' }, 400, 'invalid_precondition']]) {
    const { repo, env } = setup();
    const r = await write(env, change(), headers);
    assert.equal(r.status, status, JSON.stringify(headers));
    assert.equal(r.body.errors[0].code, code, JSON.stringify(headers));
    assert.equal(repo.writeCalls().length, 0);
    assert.equal(repo.fileText(LOG), null);
  }
});

test('首次确认：新建 data/cooking-logs/<计划>.json，其余文件一字不动，提交带端点尾注', async () => {
  const { repo, files, env, logs, planBlob } = setup();
  const first = await markFirst(env);
  assert.equal(first.body.unchanged, false);
  assert.equal(first.body.blobSha, gitBlobSha(Buffer.from(repo.fileText(LOG))));
  assert.equal(first.body.planBlobSha, planBlob, '回执给出这次提交之后计划文件的指纹：写入不动计划，仍是所见的那一份');
  assert.deepEqual(stored(repo), { cookingLogVersion: '1', planId: PLAN, records: [
    { date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A, refs: [{ dishRef: kb(A, 1), recipeVersion: 1 }], planRevision: seed.revision, status: 'done', updatedAt: T0, revision: 1 },
  ] });
  assert.deepEqual(first.body.records, stored(repo).records, '回执里就是落盘的那份记录');
  assert.deepEqual(first.body.leaderboard, [{ recipeKey: KEY_A, count: 1, name: { zh: '汤咖喱' } }]);
  otherFilesUnchanged(repo, files);
  assert.equal(repo.commits.get(first.body.commit).parents.length, 1);
  assert.match(repo.commits.get(first.body.commit).message, /^data\(cooking-log\): 新增 week-2026-50 \[skip ci\]\n\nX-CanteenOS-Role: chef\nX-CanteenOS-Endpoint: POST \/cooking-logs\/week-2026-50$/);
  const again = await read(env);
  assert.deepEqual(again.body.log.records, stored(repo).records);
  assert.deepEqual(again.body.leaderboard.map((rank) => rank.count), [1]);
  assert.deepEqual(logs.at(-1), { time: T0, role: 'chef', endpoint: 'GET /cooking-logs/:planId', status: 200 }, '日志只有路由模板，不带请求体或路径里的计划');
});

test('同一次多次点击、重试、刷新仍只计一次：已是目标状态就零写入，字节和时间都不变', async () => {
  const { repo, env, clock } = setup();
  const first = await markFirst(env);
  const bytes = repo.fileText(LOG);
  const writes = repo.writeCalls().length;
  for (const minute of [1, 2, 3]) {
    clock.t = Date.parse(T0) + minute * MINUTE;
    const repeat = await write(env, change(), { 'If-Match': first.body.blobSha });
    assert.equal(repeat.status, 200);
    assert.equal(repeat.body.unchanged, true);
    assert.equal(repeat.body.blobSha, first.body.blobSha);
    assert.equal(repeat.body.commit, first.body.commit);
  }
  assert.equal(repo.writeCalls().length, writes, '重复点击不产生任何写调用');
  assert.equal(repo.fileText(LOG), bytes);
  assert.equal(repo.commits.size, 2, '种子一次 + 首次确认一次');
  const refreshed = await read(env);
  assert.equal(refreshed.body.leaderboard[0].count, 1);
});

test('响应丢失后的盲目重试不能覆盖：带旧条件的重复提交 409，先重读比较', async () => {
  const { repo, env } = setup();
  const first = await markFirst(env);
  const bytes = repo.fileText(LOG);
  const writes = repo.writeCalls().length;
  const stale = await write(env, change(), { 'If-None-Match': '*' });
  assert.equal(stale.status, 409);
  const reread = await read(env);
  assert.equal(reread.body.log.records[0].status, 'done', '重读后看到目标状态已达成，不需要再写');
  assert.equal(repo.fileText(LOG), bytes);
  assert.equal(repo.writeCalls().length, writes);
});

test('撤销立即重算：状态写成 undone，记录保留、修订加一，榜单清空；再勾又回来', async () => {
  const { repo, env, clock } = setup();
  const first = await markFirst(env);
  clock.t = Date.parse(T1);
  const undone = await write(env, change({ status: 'undone' }), { 'If-Match': first.body.blobSha });
  assert.equal(undone.status, 200);
  assert.equal(undone.body.unchanged, false);
  assert.deepEqual(stored(repo).records, [{ date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A, refs: [{ dishRef: kb(A, 1), recipeVersion: 1 }],
    planRevision: seed.revision, status: 'undone', updatedAt: T1, revision: 2 }]);
  assert.deepEqual(undone.body.leaderboard, []);
  const view = await read(env);
  assert.equal(view.body.log.records[0].status, 'undone');
  assert.deepEqual(view.body.leaderboard, []);
  clock.t = Date.parse(T2);
  const again = await write(env, change({ status: 'undone' }), { 'If-Match': undone.body.blobSha });
  assert.equal(again.body.unchanged, true, '重复撤销也不写');
  const redone = await write(env, change(), { 'If-Match': undone.body.blobSha });
  assert.equal(redone.status, 200);
  assert.equal(stored(repo).records[0].status, 'done');
  assert.equal(stored(repo).records[0].revision, 3);
  assert.equal(stored(repo).records[0].updatedAt, T2);
  assert.deepEqual(redone.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 1]]);
});

test('同菜不同日、午晚餐分别计；撤销其中一次只减那一次', async () => {
  const { repo, env, revision } = setup();
  let saved = await markFirst(env);                                                   // 周一午餐 汤咖喱
  assert.equal(stored(repo).records[0].planRevision, revision, '记录的是勾选时所见的那一版计划');
  saved = await write(env, change({ date: '2026-12-15' }), { 'If-Match': saved.body.blobSha });  // 周二午餐 汤咖喱
  assert.equal(saved.status, 200);
  saved = await write(env, change({ mealType: 'dinner', dishRef: kb(B, 1) }), { 'If-Match': saved.body.blobSha });  // 周一晚餐 羊腩煲
  assert.equal(saved.status, 200);
  assert.equal(stored(repo).records.length, 3);
  assert.deepEqual(saved.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 2], [KEY_B, 1]]);
  assert.deepEqual(stored(repo).records.map((record) => record.planRevision), [revision, revision, revision], '每条记录记下确认所依据的计划版本');
  const one = await write(env, change({ mealType: 'dinner', dishRef: kb(B, 1), status: 'undone' }), { 'If-Match': saved.body.blobSha });
  assert.deepEqual(one.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 2]]);
});

test('换菜不继承，历史记录保留原日期、菜和版本；旧版重开仍看到原菜的确认', async () => {
  const { repo, files, env, revision: r0, planBlob } = setup();
  await markFirst(env);
  // 排菜把周一午餐的汤咖喱换成另一道菜
  const swapped = swappedPlan();
  const r1 = repo.commit({ ...files, [planPath()]: JSON.stringify(swapped), [`data/dishes/${kb(C, 1)}.json`]: JSON.stringify(knowledgeDish('香菜炒牛肉', C, 1)), [LOG]: repo.fileText(LOG) });
  const current = await read(env);
  assert.equal(current.body.revision, r1);
  assert.equal(current.body.planBlobSha, planBlobOf(swapped));
  assert.deepEqual(current.body.slots.map((s) => [s.date, s.mealType, s.dishRef]), [
    ['2026-12-14', 'lunch', kb(C, 1)], ['2026-12-14', 'lunch', 'tomato-egg-stir-fry'], ['2026-12-14', 'dinner', kb(B, 1)], ['2026-12-15', 'lunch', kb(A, 1)]]);
  assert.deepEqual(current.body.log.records.map((record) => [record.date, record.mealType, record.recipeKey, record.status]),
    [['2026-12-14', 'lunch', KEY_A, 'done']], '原菜的记录还在，没有转给新菜');
  // 旧版重开：按排菜前的提交读，汤咖喱仍是做过
  const old = await read(env, `?revision=${r0}`);
  assert.equal(old.body.revision, r0);
  assert.equal(old.body.planBlobSha, planBlob);
  assert.deepEqual(old.body.slots.map((s) => s.dishRef).slice(0, 1), [kb(A, 1)]);
  assert.deepEqual(old.body.log.records.map((record) => [record.recipeKey, record.status]), [[KEY_A, 'done']]);
  // 新菜默认未确认；确认它要带最新一版计划的坐标，记下新菜和新版本
  const marked = await write(env, change({ dishRef: kb(C, 1), ...(await seenAt(env)) }), { 'If-Match': current.body.log.blobSha });
  assert.equal(marked.status, 200, JSON.stringify(marked.body));
  assert.deepEqual(stored(repo).records.map((record) => [record.recipeKey, record.refs[0].dishRef, record.planRevision]), [[KEY_A, kb(A, 1), r0], [KEY_C, kb(C, 1), r1]]);
  assert.deepEqual(marked.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 1], [KEY_C, 1]]);
  // 再换回汤咖喱：原来的确认还在，换走的香菜炒牛肉成了不在菜单里的记录
  repo.commit({ ...files, [planPath()]: JSON.stringify(planV1()), [`data/dishes/${kb(C, 1)}.json`]: JSON.stringify(knowledgeDish('香菜炒牛肉', C, 1)), [LOG]: repo.fileText(LOG) });
  const back = await read(env);
  assert.deepEqual(back.body.log.records.filter((record) => record.recipeKey === KEY_A && record.status === 'done').length, 1);
  assert.deepEqual(back.body.offMenu.map((item) => [item.record.recipeKey, item.record.planRevision, item.planBlobSha]), [[KEY_C, r1, planBlobOf(swapped)]]);
  // 当前菜单与旧版内容相同：按旧版坐标补记周二那格，落的仍是这份当前菜单
  const late = await write(env, change({ date: '2026-12-15', planRevision: r0 }), { 'If-Match': back.body.log.blobSha });
  assert.equal(late.status, 200, JSON.stringify(late.body));
  assert.deepEqual(stored(repo).records.map((record) => [record.recipeKey, record.date, record.status]),
    [[KEY_A, '2026-12-14', 'done'], [KEY_C, '2026-12-14', 'done'], [KEY_A, '2026-12-15', 'done']]);
  assert.deepEqual(late.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 2], [KEY_C, 1]]);
});

test('换版本身份不变：同一菜谱的新版本仍是同一格，已确认的不再记，记下的是确认当时的版本', async () => {
  const { repo, files, env } = setup();
  const saved = await markFirst(env, { date: '2026-12-15' });                              // 周二午餐 汤咖喱 v1
  const upgraded = { ...planV1(), meals: planV1().meals.map((row) => row.date === '2026-12-15' ? meal('2026-12-15', 'lunch', kb(A, 2)) : row) };
  repo.commit({ ...files, [planPath()]: JSON.stringify(upgraded), [`data/dishes/${kb(A, 2)}.json`]: JSON.stringify(knowledgeDish('汤咖喱', A, 2)), [LOG]: repo.fileText(LOG) });
  const view = await read(env);
  const slot = view.body.slots.find((s) => s.date === '2026-12-15');
  assert.deepEqual([slot.dishRef, slot.recipeKey, slot.recipeVersion], [kb(A, 2), KEY_A, 2]);
  assert.deepEqual(view.body.log.records.map((record) => [record.recipeKey, record.refs[0].dishRef, record.status]), [[KEY_A, kb(A, 1), 'done']], 'v1 记的实做，在 v2 的格子里仍是做过');
  const same = await write(env, change({ date: '2026-12-15', dishRef: kb(A, 2), ...(await seenAt(env)) }), { 'If-Match': view.body.log.blobSha });
  assert.equal(same.status, 200, JSON.stringify(same.body));
  assert.equal(same.body.unchanged, true, '已是目标状态，换版本本身不多记一次');
  assert.deepEqual(view.body.leaderboard.map((rank) => rank.count), [1]);
  // 另一份计划第一次就用 v2：记的是 v2
  const other = { schemaVersion: '3', name: { zh: '第 51 周菜单' }, meals: [meal('2026-12-21', 'lunch', kb(A, 2))] };
  const otherRevision = repo.commit({ ...files, [planPath(NEXT)]: JSON.stringify(other), [LOG]: repo.fileText(LOG) });
  const next = await write(env, { date: '2026-12-21', mealType: 'lunch', dishRef: kb(A, 2), status: 'done', planRevision: otherRevision, planBlobSha: planBlobOf(other) }, { 'If-None-Match': '*' }, 'chef', NEXT);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.deepEqual(stored(repo, NEXT_LOG).records.map((record) => [record.recipeKey, record.refs]), [[KEY_A, [{ dishRef: kb(A, 2), recipeVersion: 2 }]]]);
  assert.deepEqual(next.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 2]], '跨计划、跨版本累计为同一道菜');
});

/**
 * 409 之后的页面做法（合同：响应不确定时先 GET 重读比较，不用无锁重试）：
 * 自己那格在最新记录里已是目标状态就算完成，一次都不写；否则带新条件只重放一次。
 */
async function settleAfterConflict(env, mine) {
  const fresh = await read(env);
  const slot = fresh.body.slots.find((s) => s.date === mine.date && s.mealType === mine.mealType && s.dishRef === mine.dishRef);
  assert.ok(slot?.recipeKey, '这一格在最新版本里仍可确认');
  const cell = (record) => [record.date, record.mealType, record.recipeKey, record.status].join('|');
  const atTarget = fresh.body.log.records.some((record) => cell(record) === cell({ date: mine.date, mealType: mine.mealType, recipeKey: slot.recipeKey, status: mine.status }));
  if (atTarget) return { settled: true, replay: null };
  return { settled: false, replay: await write(env, mine, { 'If-Match': fresh.body.log.blobSha }) };
}

/** 两格带同一个保存条件同时提交的结果：只一方成功，败者没覆盖胜者；败者重读后重放，两条都在。与谁胜谁负无关。 */
async function assertRaceOutcome({ repo, env, both, pair, expect }) {
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], '恰好一方成功');
  const loser = both.findIndex((r) => r.status === 409);
  assert.equal(both[1 - loser].body.unchanged, false);
  assert.equal(stored(repo).records.length, expect.afterRace, '败者没有覆盖胜者的记录');
  const { settled, replay } = await settleAfterConflict(env, pair[loser]);
  assert.equal(settled, false, '败者那格还没到目标状态');
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(stored(repo).records.length, expect.afterReplay);
  assert.deepEqual(replay.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), expect.leaderboard);
}

test('同餐两行同菜（份数、版本不同）只有一格，保留各行引用；确认一次计一次，午晚分别计', async () => {
  const plan = { schemaVersion: '3', name: { zh: '第 50 周菜单' }, meals: [
    { date: '2026-12-14', mealType: 'lunch', dishRef: kb(A, 1), plannedServings: 20 },
    { date: '2026-12-14', mealType: 'lunch', dishRef: kb(A, 2), plannedServings: 25 },
    { date: '2026-12-14', mealType: 'dinner', dishRef: kb(A, 1) },
  ] };
  const { repo, env } = setup(plan);
  const view = await read(env);
  assert.deepEqual(view.body.slots.map((s) => [s.date, s.mealType, s.recipeKey, s.dishRef, s.recipeVersion]), [
    ['2026-12-14', 'lunch', KEY_A, kb(A, 1), 1], ['2026-12-14', 'dinner', KEY_A, kb(A, 1), 1]], '午餐两行是一格，晚餐另算');
  assert.deepEqual(view.body.slots[0].refs, [{ dishRef: kb(A, 1), recipeVersion: 1 }, { dishRef: kb(A, 2), recipeVersion: 2 }], '两行的固定引用和版本都留着');
  let saved = await write(env, change({ dishRef: kb(A, 2) }), { 'If-None-Match': '*' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(stored(repo).records.map((r) => [r.date, r.mealType, r.recipeKey, r.refs]),
    [['2026-12-14', 'lunch', KEY_A, [{ dishRef: kb(A, 1), recipeVersion: 1 }, { dishRef: kb(A, 2), recipeVersion: 2 }]]],
    '记下确认时这一餐里的各个固定引用和版本，不只是被点到的那一行');
  assert.deepEqual(saved.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 1]]);
  const again = await write(env, change({ dishRef: kb(A, 1) }), { 'If-Match': saved.body.blobSha });
  assert.equal(again.body.unchanged, true, '同一格换一行再勾：已是目标状态，不多记');
  assert.deepEqual(again.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 1]]);
  saved = await write(env, change({ mealType: 'dinner' }), { 'If-Match': saved.body.blobSha });
  assert.deepEqual(saved.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 2]], '晚餐是另一次');
});

test('撤销没确认过的格：本来就是未确认，不生成记录也不写', async () => {
  const { repo, env } = setup();
  const r = await write(env, change({ status: 'undone' }), { 'If-None-Match': '*' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.unchanged, true);
  assert.deepEqual([r.body.blobSha, r.body.records, r.body.record], [null, [], null]);
  assert.equal(repo.writeCalls().length, 0);
  assert.equal(repo.fileText(LOG), null);
});

test('勾选要带所见计划的版本和 blobSha：缺一项或形状不对 400，不写', async () => {
  for (const [over, code, path] of [[{ planRevision: undefined }, 'required', '/planRevision'], [{ planRevision: 'abc' }, 'pattern', '/planRevision'],
    [{ planBlobSha: undefined }, 'required', '/planBlobSha'], [{ planBlobSha: 'f'.repeat(39) }, 'pattern', '/planBlobSha']]) {
    const { repo, env } = setup();
    const r = await write(env, change(over), { 'If-None-Match': '*' });
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.equal(r.body.errors[0].code, code, JSON.stringify(over));
    assert.equal(r.body.errors[0].path, path, JSON.stringify(over));
    assert.equal(repo.writeCalls().length, 0);
  }
});

test('所述版本里的计划与 planBlobSha 对不上就 409：不能拿别的内容当勾选依据', async () => {
  const { repo, env } = setup();
  const r = await write(env, change({ planBlobSha: 'f'.repeat(40) }), { 'If-None-Match': '*' });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.errors[0].code, 'conflict');
  assert.equal(r.body.errors[0].path, '/planBlobSha');
  assert.equal(repo.fileText(LOG), null);
});

test('迟到的旧勾选被拒绝：计划后来改过，按旧版发的 done 是 409；重读后按最新计划再勾才落盘', async () => {
  const { repo, files, env } = setup();
  const late = change();                                  // 用户在种子版本的格子上勾了周一午餐 汤咖喱
  const swapped = swappedPlan();
  repo.commit({ ...files, [planPath()]: JSON.stringify(swapped), [`data/dishes/${kb(C, 1)}.json`]: JSON.stringify(knowledgeDish('香菜炒牛肉', C, 1)) });
  const rejected = await write(env, late, { 'If-None-Match': '*' });
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
  assert.equal(rejected.body.errors[0].code, 'conflict');
  assert.equal(rejected.body.errors[0].path, '/planBlobSha');
  assert.equal(repo.fileText(LOG), null, '换掉的菜没有因为迟到的勾选被记为做过');
  // 这道菜周二午餐仍在菜单里：按旧版发的一样拒绝，重读后带最新坐标才接受
  const stillThere = await write(env, change({ date: '2026-12-15' }), { 'If-None-Match': '*' });
  assert.equal(stillThere.status, 409);
  const fresh = await write(env, change({ date: '2026-12-15', ...(await seenAt(env)) }), { 'If-None-Match': '*' });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.deepEqual(stored(repo).records.map((record) => [record.date, record.recipeKey]), [['2026-12-15', KEY_A]]);
});

test('计划没变就不算迟到：别的文件提交过，按原版本发的勾选照常接受，记的是所见的那一版', async () => {
  const { repo, files, env, revision } = setup();
  repo.commit({ ...files, 'data/note.txt': 'later head' });
  const r = await write(env, change(), { 'If-None-Match': '*' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(stored(repo).records[0].planRevision, revision);
});

test('换菜后可撤销历史：视图列出已不在这版菜单里的实做记录，按记录自身的修订撤销', async () => {
  const { repo, files, env, revision: r0, planBlob } = setup();
  await markFirst(env);                                   // 周一午餐 汤咖喱
  const swapped = swappedPlan();
  repo.commit({ ...files, [planPath()]: JSON.stringify(swapped), [`data/dishes/${kb(C, 1)}.json`]: JSON.stringify(knowledgeDish('香菜炒牛肉', C, 1)), [LOG]: repo.fileText(LOG) });
  const view = await read(env);
  assert.deepEqual(view.body.offMenu, [{ record: stored(repo).records[0], planBlobSha: planBlob, name: { zh: '汤咖喱' } }], '离开菜单的记录带着它自己那一版计划的 blobSha 和确认当时的菜名');
  assert.deepEqual(view.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 1]], '撤销之前仍计一次');
  // 按旧修订撤销：记录已被别人动过 → 409，不写
  const { record } = view.body.offMenu[0];
  const undo = { date: record.date, mealType: record.mealType, dishRef: record.refs[0].dishRef, status: 'undone', planRevision: record.planRevision, planBlobSha: planBlob };
  const writes = repo.writeCalls().length;
  const stale = await write(env, undo, { 'If-Match': 'e'.repeat(40) });
  assert.equal(stale.status, 409);
  assert.equal(repo.writeCalls().length, writes);
  const undone = await write(env, undo, { 'If-Match': view.body.log.blobSha });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.deepEqual(stored(repo).records.map((r) => [r.recipeKey, r.planRevision, r.status, r.revision]), [[KEY_A, r0, 'undone', 2]], '撤销改的是原记录，修订加一');
  assert.deepEqual(undone.body.leaderboard, []);
  const after = await read(env);
  assert.deepEqual(after.body.offMenu, [], '撤销后不再列出');
  // 历史里也不能给已换走的菜新确认：它不在当前保存的菜单上
  const revive = await write(env, { ...undo, status: 'done' }, { 'If-Match': undone.body.blobSha });
  assert.equal(revive.status, 409, JSON.stringify(revive.body));
  assert.equal(stored(repo).records[0].status, 'undone');
});

test('改名后同餐的两条历史记录各是原名：历史条目和导出的逐条菜名按原确认那一版解析，榜单照旧取现名；撤销其中一条只减那一次', async () => {
  const X = 'history-a', Y = 'history-b', KEY_X = `dish:${X}`, KEY_Y = `dish:${Y}`;
  const legacyNamed = (name) => ({ ...legacyDish(), name: { zh: name } });
  const plan = { schemaVersion: '3', name: { zh: '同餐两道菜' }, dateRange: { start: '2026-12-14', end: '2026-12-20' },
    meals: [meal('2026-12-14', 'lunch', X), meal('2026-12-14', 'lunch', Y)] };
  const { repo, files, env } = setup(plan);
  const dishX = `data/dishes/${X}.json`, dishY = `data/dishes/${Y}.json`;
  const seeded = { ...files, [dishX]: JSON.stringify(legacyNamed('原名甲')), [dishY]: JSON.stringify(legacyNamed('原名乙')) };
  const r1 = repo.commit(seeded);
  // 同一天同一餐确认两道不同的菜
  const first = await write(env, change({ dishRef: X, ...(await seenAt(env)) }), { 'If-None-Match': '*' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const second = await write(env, change({ dishRef: Y, ...(await seenAt(env)) }), { 'If-Match': first.body.blobSha });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  // 第二笔确认在第一笔的记录提交之后：它依据的是那之后的提交
  const [, confirmedAt] = stored(repo).records.map((record) => record.planRevision);
  assert.notEqual(confirmedAt, r1);
  const names = (body) => body.records.map((record) => [record.recipeKey, record.name?.zh]);
  const before = names((await exportAll(env)).body);
  assert.deepEqual(before, [[KEY_X, '原名甲'], [KEY_Y, '原名乙']]);
  // 另一位管理员把乙改成与甲同名，再把两道菜移出计划
  repo.commit({ ...seeded, [planPath()]: JSON.stringify({ ...plan, meals: [meal('2026-12-14', 'lunch', 'tomato-egg-stir-fry')] }),
    [dishY]: JSON.stringify(legacyNamed('原名甲')), [LOG]: repo.fileText(LOG) });
  assert.deepEqual(names((await exportAll(env)).body), before, '导出的逐条菜名不变');
  const view = await read(env);
  assert.deepEqual(view.body.offMenu.map((item) => [item.record.recipeKey, item.name?.zh]), [[KEY_X, '原名甲'], [KEY_Y, '原名乙']],
    '历史条目各是确认当时显示的那个名字');
  assert.deepEqual(view.body.leaderboard.map((rank) => [rank.recipeKey, rank.count, rank.name?.zh]), [[KEY_X, 1, '原名甲'], [KEY_Y, 1, '原名甲']],
    '榜单照旧取现名');
  const pinned = await read(env, `?revision=${r1}`);
  assert.deepEqual(pinned.body.slots.map((slot) => slot.name?.zh), ['原名甲', '原名乙'], '钉住的那一版菜单仍显示两个原名');
  // 找到乙那一条撤销：甲仍在、仍计一次；乙的记录、原确认提交和原名都留着
  const target = view.body.offMenu.find((item) => item.record.recipeKey === KEY_Y);
  const undone = await write(env, { date: target.record.date, mealType: target.record.mealType, dishRef: target.record.refs[0].dishRef, status: 'undone',
    planRevision: target.record.planRevision, planBlobSha: target.planBlobSha }, { 'If-Match': view.body.log.blobSha });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  const after = await read(env);
  assert.deepEqual(after.body.offMenu.map((item) => [item.record.recipeKey, item.name?.zh]), [[KEY_X, '原名甲']], '撤销的那条离开列表，另一条仍在');
  assert.deepEqual(after.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_X, 1]]);
  const exported = (await exportAll(env)).body;
  assert.deepEqual(exported.records.map((record) => [record.recipeKey, record.status, record.name?.zh, record.planRevision]),
    [[KEY_X, 'done', '原名甲', r1], [KEY_Y, 'undone', '原名乙', confirmedAt]], '导出里仍是原始依据：各是原确认的提交和当时的名字');
});

test('原确认那一版已不在历史可达范围：历史条目照常列出、没有指纹（不能从这里撤销），菜名退到现名；导出同', async () => {
  const { repo, files, env, revision: r0 } = setup();
  await markFirst(env);                                   // 周一午餐 汤咖喱，依据 r0
  assert.equal(stored(repo).records[0].planRevision, r0);
  // 历史被改写：另起一条不含 r0 的新线，汤咖喱改名并换出周一午餐，记录文件原样带过来
  const log = repo.fileText(LOG);
  repo.head = null;
  const fresh = repo.commit({ ...files, [planPath()]: JSON.stringify(swappedPlan()), [`data/dishes/${kb(C, 1)}.json`]: JSON.stringify(knowledgeDish('香菜炒牛肉', C, 1)),
    [`data/dishes/${kb(A, 1)}.json`]: JSON.stringify(knowledgeDish('现名咖喱', A, 1)), [LOG]: log });
  const view = await read(env);
  assert.equal(view.body.commit, fresh);
  assert.deepEqual(view.body.offMenu, [{ record: stored(repo).records[0], planBlobSha: null, name: { zh: '现名咖喱' } }], '那一版读不到：没有指纹，菜名是现名');
  assert.deepEqual(view.body.leaderboard.map((rank) => [rank.recipeKey, rank.count, rank.name?.zh]), [[KEY_A, 1, '现名咖喱']]);
  assert.deepEqual((await exportAll(env)).body.records.map((record) => [record.recipeKey, record.status, record.name?.zh]), [[KEY_A, 'done', '现名咖喱']]);
});

test('仓库的一批回答：各条路径在各个提交上是什么，每个提交只答它点名的路径；不在历史里的提交不出现，那一版没有的文件是 null', async () => {
  const { repo, files, env, revision: r0 } = setup();
  const renamed = { ...files, [`data/dishes/${kb(A, 1)}.json`]: JSON.stringify(knowledgeDish('改名咖喱', A, 1)), 'data/extra/new.json': '{}' };
  const r1 = repo.commit(renamed);
  repo.commit({ ...renamed, [planPath()]: JSON.stringify(swappedPlan()) });
  // 历史被改写：另起一条不含 r0 的新线
  const kept = repo.head;
  repo.head = null;
  const other = repo.commit({ ...files });
  const client = new GitHubClient({ repo: REPO, branch: 'main', apiBase: API, token: 'pat-not-a-real-token', fetch: (input, init) => env.__fetch(input, init) });
  const paths = [`data/dishes/${kb(A, 1)}.json`, 'data/extra/new.json', planPath()];
  const out = await client.filesAt(kept, new Map([[r1, paths], [r0, [...paths, paths[0]]], [other, paths], ['f'.repeat(40), paths]]));
  assert.deepEqual([...out.keys()].sort(), [r0, r1].sort(), '历史里的提交都在，别的线上的和不存在的不在');
  assert.equal(out.get(r1).get(paths[0]), gitBlobSha(Buffer.from(renamed[paths[0]])), '那一版上的文件');
  assert.equal(out.get(r0).get(paths[0]), gitBlobSha(Buffer.from(files[paths[0]])), '另一版上是另一份文件');
  assert.equal(out.get(r1).get(paths[1]), gitBlobSha(Buffer.from('{}')), '多层的路径逐层找到');
  assert.equal(out.get(r0).get(paths[1]), null, '那一版还没有这个文件');
  assert.deepEqual([out.get(r0).get(paths[2]), out.get(r1).get(paths[2])], [seed.planBlob, seed.planBlob], '两版上计划文件相同');
  // 那里不是普通文件（链接、带执行位的）：和没有这个文件一样是 null，和别处读仓库的规则相同
  const listing = [{ path: 'data', mode: '040000', type: 'tree', sha: 'sub' }, { path: 'link', mode: '120000', type: 'blob', sha: 'l'.repeat(40) },
    { path: 'run', mode: '100755', type: 'blob', sha: 'r'.repeat(40) }, { path: 'file', mode: '100644', type: 'blob', sha: 'f'.repeat(40) }];
  const asked = [];
  const stub = { isAncestor: async () => true, getCommit: async () => ({ treeSha: 'root' }), getTree: async (sha, recursive) => { asked.push([sha, recursive]); return listing; } };
  const modes = await GitHubClient.prototype.filesAt.call(stub, 'h'.repeat(40), new Map([['c'.repeat(40), ['link', 'run', 'file', 'data/file', 'data/link', 'file']], ['d'.repeat(40), ['file']]]));
  assert.deepEqual([...modes].map(([commit, files]) => [commit[0], [...files]]), [['c', [['link', null], ['run', null], ['file', 'f'.repeat(40)], ['data/file', 'f'.repeat(40)], ['data/link', null]]], ['d', [['file', 'f'.repeat(40)]]]],
    '每个提交只答它点名的路径，点重的答一次');
  assert.deepEqual(asked, [['root', false], ['sub', false]], '只逐层列不递归的树，同一个提交不重复问');
});

test('历史条目和导出逐条的「确认当时那一版」各一次批量问仓库，不逐条问可达：多年记录也是在一次请求里读完', async () => {
  const { repo, files, env, revision: r0, planBlob } = setup();
  // 三个不同版本上各确认一格：每一笔都在上一笔的提交之后
  const first = await markFirst(env);                                   // 周一午餐 汤咖喱，依据 r0
  const dinner = await write(env, change({ mealType: 'dinner', dishRef: kb(B, 1), ...(await seenAt(env)) }), { 'If-Match': first.body.blobSha });
  assert.equal(dinner.status, 200, JSON.stringify(dinner.body));
  const tuesday = await write(env, change({ date: '2026-12-15', ...(await seenAt(env)) }), { 'If-Match': dinner.body.blobSha });
  assert.equal(tuesday.status, 200, JSON.stringify(tuesday.body));
  const revisions = stored(repo).records.map((record) => record.planRevision);
  assert.equal(new Set(revisions).size, 3, '三条记录依据三个不同的提交');
  // 两道菜都改名并换出菜单，记录原样留下
  repo.commit({ ...files, [planPath()]: JSON.stringify({ ...planV1(), meals: [meal('2026-12-14', 'lunch', 'tomato-egg-stir-fry')] }),
    [`data/dishes/${kb(A, 1)}.json`]: JSON.stringify(knowledgeDish('现名咖喱', A, 1)), [`data/dishes/${kb(B, 1)}.json`]: JSON.stringify(knowledgeDish('现名羊腩', B, 1)),
    [LOG]: repo.fileText(LOG) });
  const asked = { filesAt: 0, isAncestor: 0, resolveCommit: 0, getTree: 0 };
  const askedPaths = [];
  // 只数端点自己问仓库的次数；filesAt 里面怎么问不在这里数。getTree 数到的是 head 那一棵（读记录文件用），每个请求一次。
  env.LOCAL_REPOSITORY = new Proxy(env.LOCAL_REPOSITORY, { get(target, key) {
    const value = target[key];
    if (typeof value !== 'function') return value;
    return (...args) => { if (key in asked) asked[key] += 1; if (key === 'filesAt') askedPaths.push(args[1]); return value.apply(target, args); };
  } });
  const view = await read(env);
  assert.deepEqual(view.body.offMenu.map((item) => [item.record.date, item.record.mealType, item.name?.zh, item.planBlobSha]),
    [['2026-12-14', 'lunch', '汤咖喱', planBlob], ['2026-12-14', 'dinner', '古法羊腩煲', planBlob], ['2026-12-15', 'lunch', '汤咖喱', planBlob]], '三条历史条目各是确认当时的名字，带着那一版计划的指纹');
  assert.deepEqual(asked, { filesAt: 1, isAncestor: 0, resolveCommit: 0, getTree: 1 }, '视图把三个版本一次交给仓库，自己不逐条问可达');
  const dishA = `data/dishes/${kb(A, 1)}.json`, dishB = `data/dishes/${kb(B, 1)}.json`;
  assert.deepEqual(askedPaths, [new Map([[revisions[0], [planPath(), dishA]], [revisions[1], [planPath(), dishB]], [revisions[2], [planPath(), dishA]]])],
    '每个版本只问它这一版确认过的菜和这份计划：不是三个版本各问两道菜');
  assert.deepEqual((await exportAll(env)).body.records.map((record) => [record.date, record.mealType, record.name?.zh, record.planRevision]),
    [['2026-12-14', 'lunch', '汤咖喱', r0], ['2026-12-14', 'dinner', '古法羊腩煲', revisions[1]], ['2026-12-15', 'lunch', '汤咖喱', revisions[2]]], '导出逐条是原确认的提交和当时的名字');
  assert.deepEqual(asked, { filesAt: 2, isAncestor: 0, resolveCommit: 0, getTree: 2 }, '导出同样只多问一次：三条记录的版本一批带走');
  assert.deepEqual(askedPaths[1], new Map([[revisions[0], [dishA]], [revisions[1], [dishB]], [revisions[2], [dishA]]]), '导出同样：每个版本只问自己那一道菜，三对，不是六对');
});

test('同一版上确认的多道菜、一条记录带多个引用：这一版上要读的路径一次问齐，历史条目和导出逐条仍是确认当时的名字', async () => {
  const plan = { schemaVersion: '3', name: { zh: '第 50 周菜单' }, meals: [
    { date: '2026-12-14', mealType: 'lunch', dishRef: kb(A, 1), plannedServings: 20 },
    { date: '2026-12-14', mealType: 'lunch', dishRef: kb(A, 2), plannedServings: 25 },
    { date: '2026-12-14', mealType: 'dinner', dishRef: kb(B, 1) },
  ] };
  const { repo, files, env, revision: r0, planBlob } = setup(plan);
  const first = await markFirst(env);                                    // 午餐两行并成一格，两个引用都记下，依据 r0
  assert.deepEqual(stored(repo).records[0].refs.map((ref) => ref.dishRef), [kb(A, 1), kb(A, 2)]);
  // 计划没变，晚餐这一笔仍以 r0 为依据：同一版上两条记录、三份菜谱
  const dinner = await write(env, change({ mealType: 'dinner', dishRef: kb(B, 1) }), { 'If-Match': first.body.blobSha });
  assert.equal(dinner.status, 200, JSON.stringify(dinner.body));
  assert.deepEqual(stored(repo).records.map((record) => record.planRevision), [r0, r0], '两条记录依据同一版');
  // 三份菜谱都改名并换出菜单，记录原样留下
  repo.commit({ ...files, [planPath()]: JSON.stringify({ ...plan, meals: [meal('2026-12-14', 'lunch', 'tomato-egg-stir-fry')] }),
    [`data/dishes/${kb(A, 1)}.json`]: JSON.stringify(knowledgeDish('现名咖喱一', A, 1)), [`data/dishes/${kb(A, 2)}.json`]: JSON.stringify(knowledgeDish('现名咖喱二', A, 2)),
    [`data/dishes/${kb(B, 1)}.json`]: JSON.stringify(knowledgeDish('现名羊腩', B, 1)), [LOG]: repo.fileText(LOG) });
  const asked = { filesAt: 0, isAncestor: 0, resolveCommit: 0, getTree: 0 };
  const askedPaths = [];
  env.LOCAL_REPOSITORY = new Proxy(env.LOCAL_REPOSITORY, { get(target, key) {
    const value = target[key];
    if (typeof value !== 'function') return value;
    return (...args) => { if (key in asked) asked[key] += 1; if (key === 'filesAt') askedPaths.push(args[1]); return value.apply(target, args); };
  } });
  const curries = [`data/dishes/${kb(A, 1)}.json`, `data/dishes/${kb(A, 2)}.json`], lamb = `data/dishes/${kb(B, 1)}.json`;
  const view = await read(env);
  assert.deepEqual(view.body.offMenu.map((item) => [item.record.mealType, item.name?.zh, item.planBlobSha]),
    [['lunch', '汤咖喱', planBlob], ['dinner', '古法羊腩煲', planBlob]], '两条历史条目各是确认当时的名字，带着那一版计划的指纹');
  assert.deepEqual(askedPaths, [new Map([[r0, [planPath(), ...curries, lamb]]])], '同一版上两条记录的三份菜谱和这份计划一次问齐：漏了哪一份，哪一条就成了现名');
  assert.deepEqual(asked, { filesAt: 1, isAncestor: 0, resolveCommit: 0, getTree: 1 }, '视图只问一次');
  assert.deepEqual((await exportAll(env)).body.records.map((record) => [record.mealType, record.name?.zh]), [['lunch', '汤咖喱'], ['dinner', '古法羊腩煲']], '导出逐条是确认当时的名字');
  assert.deepEqual(askedPaths[1], new Map([[r0, [...curries, lamb]]]), '导出同样一次问齐，不带计划文件');
  assert.deepEqual(asked, { filesAt: 2, isAncestor: 0, resolveCommit: 0, getTree: 2 }, '导出只多问一次');
});

test('更新引用重试时计划已被别人改掉：在新提交上重新核对，迟到的勾选不落盘', async () => {
  const { repo, files, env } = setup();
  const realFetch = env.__fetch;
  let patches = 0;
  env.__fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (init.method === 'PATCH' && url.pathname.endsWith('/git/refs/heads/main') && patches++ === 0) {
      repo.commit({ ...files, [planPath()]: JSON.stringify(swappedPlan()), [`data/dishes/${kb(C, 1)}.json`]: JSON.stringify(knowledgeDish('香菜炒牛肉', C, 1)) });
      return new Response('{}', { status: 422 });
    }
    return realFetch(input, init);
  };
  const r = await write(env, change(), { 'If-None-Match': '*' });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.errors[0].code, 'conflict');
  assert.equal(patches, 1, '计划变了就不再写');
  assert.equal(repo.fileText(LOG), null);
});

test('并发：两格同时确认只一方成功，败者重读后按目标状态重放，两条都在；同时新建也只有一方成功', async () => {
  const pair = () => [change({ date: '2026-12-15' }), change({ mealType: 'dinner', dishRef: kb(B, 1) })];
  const expect = { afterRace: 2, afterReplay: 3, leaderboard: [[KEY_A, 2], [KEY_B, 1]] };
  // 同一格同时新建：只落一条。败者重读发现自己那格已是目标状态，就此完成，一次都不写
  const { repo, env } = setup();
  const [nextDay, dinner] = pair();
  const created = await Promise.all([write(env, change(), { 'If-None-Match': '*' }), write(env, change(), { 'If-None-Match': '*' })]);
  assert.deepEqual(created.map((r) => r.status).sort(), [200, 409]);
  assert.equal(stored(repo).records.length, 1, '同一格同时新建只落一条');
  const writes = repo.writeCalls().length;
  assert.deepEqual(await settleAfterConflict(env, change()), { settled: true, replay: null });
  assert.equal(repo.writeCalls().length, writes, '重读后确认已是目标状态：零写入');
  // 自然并发：谁先走到更新引用由调度决定，哪一方胜出都必须成立
  const base = await read(env);
  const both = await Promise.all([nextDay, dinner].map((mine) => write(env, mine, { 'If-Match': base.body.log.blobSha })));
  await assertRaceOutcome({ repo, env, both, pair: [nextDay, dinner], expect });

  // 强制先发出的请求落败：它已读旧提交、算好内容，停在更新引用前，等后发的请求整个写完才继续
  const forced = setup();
  await markFirst(forced.env);
  const [firstCell, secondCell] = pair();
  const { env: stalled } = bindLocalStore(forced.repo, makeEnv(forced.repo));
  let reachRef, release;
  const atRef = new Promise((resolve) => { reachRef = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const realFetch = stalled.__fetch;
  stalled.__fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (init.method === 'PATCH' && url.pathname.endsWith('/git/refs/heads/main')) { reachRef(); await gate; }
    return realFetch(input, init);
  };
  const forcedBase = await read(forced.env);
  const first = write(stalled, firstCell, { 'If-Match': forcedBase.body.log.blobSha });
  await Promise.race([atRef, first.then((r) => { throw new Error(`先发的请求没走到更新引用：${r.status}`); })]);
  const second = await write(forced.env, secondCell, { 'If-Match': forcedBase.body.log.blobSha });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const writesBeforeLate = forced.repo.writeCalls().length;
  release();
  const late = await first;
  assert.deepEqual([late.status, second.status], [409, 200], '先发者更新引用被拒，重读后是文件级冲突');
  assert.equal(late.body.errors[0].code, 'conflict');
  assert.deepEqual(forced.repo.writeCalls().slice(writesBeforeLate).map((c) => c.method), ['PATCH'],
    '文件级冲突不重试：落败的请求只有那一次被拒的更新引用，没有新建 blob / tree / commit');
  await assertRaceOutcome({ repo: forced.repo, env: forced.env, both: [late, second], pair: [firstCell, secondCell], expect });
});

test('引用级冲突重试一次：计划版本不在新提交的历史里就拒绝，且不写', async () => {
  const { repo, files, env } = setup();
  const r0 = repo.head;
  repo.commit({ ...files, 'data/note.txt': 'later head' });
  let patches = 0;
  const realFetch = env.__fetch;
  env.__fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (init.method === 'PATCH' && url.pathname.endsWith('/git/refs/heads/main') && patches++ === 0) return new Response('{}', { status: 422 });
    return realFetch(input, init);
  };
  const ok = await write(env, change({ planRevision: r0 }), { 'If-None-Match': '*' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(patches, 2, '第一次更新引用被拒，重读后重试一次成功');
  assert.equal(stored(repo).records[0].planRevision, r0);
});

test('并发落后时在新提交上重新核对计划版本的可达性', async () => {
  const { repo, files, env } = setup();
  const r0 = repo.head;
  repo.commit({ ...files, 'data/note.txt': 'later head' });
  let comparisons = 0;
  const realFetch = env.__fetch;
  env.__fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.pathname.includes('/compare/')) comparisons++;
    // 第一次更新引用失败的同时，把 r0 从历史里「拿走」：新提交不再是它的后代
    if (init.method === 'PATCH' && url.pathname.endsWith('/git/refs/heads/main')) {
      const fork = new FakeRepo();
      fork.commit({ 'data/techniques.json': '[]' }, 'unrelated history');
      for (const [k, v] of fork.blobs) repo.blobs.set(k, v);
      for (const [k, v] of fork.trees) repo.trees.set(k, v);
      for (const [k, v] of fork.commits) repo.commits.set(k, v);
      repo.head = fork.head;
      return new Response('{}', { status: 422 });
    }
    return realFetch(input, init);
  };
  const r = await write(env, change({ planRevision: r0 }), { 'If-None-Match': '*' });
  assert.equal(r.status, 422);
  assert.equal(r.body.errors[0].code, 'revision_unavailable');
  assert.equal(r.body.errors[0].path, '/planRevision');
  assert.equal(comparisons, 3, '动笔前核一次，两次尝试各再核一次');
  assert.equal(repo.fileText(LOG), null);
});

test('备料勾选、排菜保存和发布都不计作实做，也不生成实做记录', async () => {
  const { repo, files, env, revision } = setup();
  // 一张全部勾了「核对」的采购清单
  const list = { shoppingListVersion: '1', id: 'trip', basis: { sourceRevision: revision, selection: [{ menuPlanRef: PLAN, date: '2026-12-14', mealType: 'lunch' }] },
    items: [{ ingredientRef: 'salt', decision: 'check' }] };
  const seeded = repo.commit({ ...files, 'data/shopping-lists/trip.json': JSON.stringify(list) });
  const empty = await read(env);
  assert.deepEqual(empty.body.log.records, []);
  assert.deepEqual(empty.body.leaderboard, []);
  assert.deepEqual(empty.body.slots.map((s) => [s.date, s.mealType, s.dishRef]).length, 4, '备料勾选没有变成任何一格的确认');
  // 重新排菜（原样保存）和发布（空提交）
  const saved = await call(worker, env, 'POST', `/plan/${PLAN}`, { headers: { ...bearer('chef'), 'If-Match': gitBlobSha(Buffer.from(files[planPath()])) }, body: planV1() });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const { env: publishEnv } = makeEnv(repo, { PUBLISH_MODE: 'push-trigger', PUBLISH_CLAIM_TIMEOUT_MS: '0' });
  const published = await call(worker, publishEnv, 'POST', '/publish', { headers: bearer('chef') });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.notEqual(repo.head, seeded);
  assert.equal(repo.fileText(LOG), null, '排菜和发布都没有生成实做记录');
  // 原样重存按 Worker 的规范写法重写了计划文件：按重存前的格子发的勾选算迟到，重读后再勾
  const late = await write(env, change(), { 'If-None-Match': '*' });
  assert.equal(late.status, 409, JSON.stringify(late.body));
  assert.equal(repo.fileText(LOG), null);
  const first = await write(env, change({ ...(await seenAt(env)) }), { 'If-None-Match': '*' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.unchanged, false);
  const bytes = repo.fileText(LOG);
  const republished = await call(worker, publishEnv, 'POST', '/publish', { headers: bearer('admin') });
  assert.equal(republished.status, 200);
  assert.notEqual(republished.body.commit, first.body.commit);
  assert.equal(repo.fileText(LOG), bytes);
  const after = await read(env);
  assert.equal(after.body.commit, republished.body.commit);
  assert.deepEqual(after.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), [[KEY_A, 1]], '重新发布仍只计一次');
  // 实做记录不改采购清单
  assert.equal(repo.fileText('data/shopping-lists/trip.json'), JSON.stringify(list));
});

test('导出可核算：明细与各计划文件一致，榜单可由明细重算，CSV 与 JSON 同源，不带凭据和私有来源', async () => {
  const { repo, files, env, clock } = setup();
  let saved = await markFirst(env);
  saved = await write(env, change({ date: '2026-12-15' }), { 'If-Match': saved.body.blobSha });
  clock.t = Date.parse(T1);
  saved = await write(env, change({ mealType: 'dinner', dishRef: kb(B, 1) }), { 'If-Match': saved.body.blobSha });
  saved = await write(env, change({ dishRef: 'tomato-egg-stir-fry' }), { 'If-Match': saved.body.blobSha });
  clock.t = Date.parse(T2);
  await write(env, change({ date: '2026-12-15', status: 'undone' }), { 'If-Match': saved.body.blobSha });
  const next = nextPlan();
  repo.commit({ ...files, [planPath(NEXT)]: JSON.stringify(next), [LOG]: repo.fileText(LOG) });
  const nextView = await read(env, '', NEXT);
  await write(env, { date: '2026-12-21', mealType: 'lunch', dishRef: kb(B, 1), status: 'done', ...coords(nextView.body) }, { 'If-None-Match': '*' }, 'admin', NEXT);

  const exported = await exportAll(env);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  assert.equal(exported.body.ok, true);
  assert.equal(exported.body.format, 'canteenos-cooking-log');
  assert.equal(exported.body.version, 1);
  assert.equal(exported.body.commit, repo.head);
  assert.equal(exported.body.generatedAt, T2);
  assert.equal(exported.body.skipped, 0);
  const { ok, skipped, ...document } = exported.body;
  assert.equal(ok, true); assert.equal(skipped, 0);
  assert.deepEqual(document, core.cookingExport({ generatedAt: T2, commit: repo.head, rows: exported.body.records }), '端点就是 core 的导出函数');
  // 汤咖喱 2 次里撤销 1 次 → 1；羊腩煲跨两份计划 → 2；同次数按稳定标识，dish: 在 recipe: 前
  const expected = [{ recipeKey: KEY_B, count: 2 }, { recipeKey: 'dish:tomato-egg-stir-fry', count: 1 }, { recipeKey: KEY_A, count: 1 }];
  assert.deepEqual(exported.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), expected.map((rank) => [rank.recipeKey, rank.count]));
  // 从明细重算。榜次的规则：次数降序，同次数按稳定标识
  const ranked = (counts) => [...counts].map(([recipeKey, count]) => [recipeKey, count])
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const recounted = new Map();
  for (const record of exported.body.records) if (record.status === 'done') recounted.set(record.recipeKey, (recounted.get(record.recipeKey) ?? 0) + 1);
  assert.deepEqual(ranked(recounted), expected.map((rank) => [rank.recipeKey, rank.count]));
  // 从 CSV 重算（页面用同一个函数生成 CSV）
  const fromCsv = new Map();
  const lines = core.cookingCsv(exported.body.records).slice(1).split('\r\n');
  const header = lines[0].split(',');
  for (const line of lines.slice(1, -1)) {
    const cells = line.slice(0, line.lastIndexOf(',')).split(',');
    const status = cells[header.indexOf('status')], recipeKey = cells[header.indexOf('recipeKey')];
    if (status === 'done') fromCsv.set(recipeKey, (fromCsv.get(recipeKey) ?? 0) + 1);
  }
  assert.deepEqual(ranked(fromCsv), expected.map((rank) => [rank.recipeKey, rank.count]));
  // 与页面读到的榜单一致
  const view = await read(env);
  assert.deepEqual(view.body.leaderboard.map((rank) => [rank.recipeKey, rank.count]), expected.map((rank) => [rank.recipeKey, rank.count]));
  const text = JSON.stringify(exported.body);
  for (const secret of ['PRIVATE_', 'provenance', 'sourceUrl', 'candidateId', 'videoUrl']) assert.ok(!text.includes(secret), `导出不带 ${secret}`);
  assert.equal((await exportAll(env, 'buyer')).status, 403);
});

test('请求校验：形状、不在计划里的格、版本不可达、菜谱缺失，都指向具体字段且不写', async () => {
  const shape = [
    [[], 400, 'type', ''],
    [{ ...change(), note: 'x' }, 400, 'additionalProperties', ''],
    [change({ date: '2026-02-30' }), 400, 'format', '/date'],
    [change({ date: '20261214' }), 400, 'format', '/date'],
    [change({ mealType: 'snack' }), 400, 'enum', '/mealType'],
    [change({ dishRef: '../etc' }), 400, 'pattern', '/dishRef'],
    [change({ status: 'maybe' }), 400, 'enum', '/status'],
    [change({ planRevision: 'abc' }), 400, 'pattern', '/planRevision'],
    [change({ planRevision: 'a'.repeat(40) }), 422, 'revision_unavailable', '/planRevision'],
  ];
  for (const [body, status, code, path] of shape) {
    const { repo, env } = setup();
    const r = await write(env, body, { 'If-None-Match': '*' });
    assert.equal(r.status, status, JSON.stringify(body));
    assert.equal(r.body.errors[0].code, code, JSON.stringify(body));
    assert.equal(r.body.errors[0].path, path, JSON.stringify(body));
    assert.equal(repo.writeCalls().length, 0);
  }
  const selection = [
    [change({ date: '2026-12-16' }), '/date'],                 // 这天没排菜
    [change({ mealType: 'breakfast' }), '/mealType'],           // 这餐没排菜
    [change({ dishRef: kb(B, 1) }), '/dishRef'],                // 羊腩煲不在周一午餐
    [change({ date: '2026-12-14', mealType: 'dinner', dishRef: kb(A, 1) }), '/dishRef'], // 汤咖喱不在晚餐
  ];
  for (const [body, path] of selection) {
    const { repo, env } = setup();
    const r = await write(env, body, { 'If-None-Match': '*' });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.errors[0].code, 'invalid_selection', JSON.stringify(body));
    assert.equal(r.body.errors[0].path, path, JSON.stringify(body));
    assert.equal(repo.writeCalls().length, 0);
  }
  // 计划指向的菜谱文件不在：读的时候这格没有身份，也不能确认
  const { repo, files, env } = setup();
  const ghost = { ...planV1(), meals: [...planV1().meals, meal('2026-12-16', 'lunch', 'ghost-dish')] };
  repo.commit({ ...files, [planPath()]: JSON.stringify(ghost) });
  const view = await read(env);
  const slot = view.body.slots.find((s) => s.dishRef === 'ghost-dish');
  assert.deepEqual([slot.recipeKey, slot.recipeVersion, slot.name], [null, null, null]);
  const r = await write(env, change({ date: '2026-12-16', dishRef: 'ghost-dish', ...(await seenAt(env)) }), { 'If-None-Match': '*' });
  assert.equal(r.status, 422);
  assert.equal(r.body.errors[0].code, 'unresolved_reference');
  assert.equal(r.body.errors[0].path, '/dishRef');
  assert.equal(repo.fileText(LOG), null);
});

test('读不到菜谱的两道菜在同一餐是两格，各有自己的引用，都只能看不能确认', async () => {
  const plan = { ...planV1(), meals: [...planV1().meals, meal('2026-12-16', 'lunch', 'ghost-a'), meal('2026-12-16', 'lunch', 'ghost-b')] };
  const { env } = setup(plan);
  const view = await read(env);
  const ghosts = view.body.slots.filter((s) => s.date === '2026-12-16');
  assert.deepEqual(ghosts.map((s) => [s.dishRef, s.recipeKey, s.refs.map((ref) => ref.dishRef)]), [['ghost-a', null, ['ghost-a']], ['ghost-b', null, ['ghost-b']]],
    '没有身份的两道菜不能并成一格');
});

test('读取校验：坏计划 id、没有的计划、坏版本参数', async () => {
  const { env } = setup();
  for (const id of ['Bad_Id', '..', 'a%20b']) {
    const r = await read(env, '', id);
    assert.ok([400, 404].includes(r.status), id);
  }
  const missing = await read(env, '', 'week-1999-1');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.errors[0].code, 'not_found');
  for (const [query, status, code] of [['?revision=abc', 400, 'invalid_revision'], [`?revision=${'f'.repeat(40)}`, 422, 'revision_unavailable'], ['?foo=1', 400, 'invalid_selection']]) {
    const r = await read(env, query);
    assert.equal(r.status, status, query);
    assert.equal(r.body.errors[0].code, code, query);
  }
});

test('已存记录损坏：本计划的读写都拒绝；别的计划的坏文件不进榜单并报告跳过数', async () => {
  const { repo, files, env } = setup();
  await markFirst(env);
  const broken = JSON.stringify({ cookingLogVersion: '1', planId: NEXT, records: [{ nope: 1 }] });
  const ownBroken = '{"cookingLogVersion":"1","planId":"week-2026-50","records":[{"nope":1}]}';
  repo.commit({ ...files, [LOG]: repo.fileText(LOG), [NEXT_LOG]: broken });
  const view = await read(env);
  assert.equal(view.status, 200);
  assert.deepEqual(view.body.leaderboard.map((rank) => rank.count), [1]);
  assert.equal(view.body.skipped, 1);
  const exported = await exportAll(env);
  assert.equal(exported.body.skipped, 1);
  assert.equal(exported.body.records.length, 1);
  // 本计划自己的文件坏了：不能在坏数据上继续写
  repo.commit({ ...files, [LOG]: ownBroken, [NEXT_LOG]: broken });
  const bad = await read(env);
  assert.equal(bad.status, 422);
  assert.equal(bad.body.errors[0].code, 'invalid_source');
  const writes = repo.writeCalls().length;
  const r = await write(env, change(), { 'If-Match': gitBlobSha(Buffer.from(ownBroken)) });
  assert.equal(r.status, 422);
  assert.equal(r.body.errors[0].code, 'invalid_source');
  assert.equal(repo.writeCalls().length, writes);
});

test('计划文件被删除：这份计划的单页打不开，已存的记录仍在导出里', async () => {
  const { repo, files, env } = setup();
  await markFirst(env);
  const { [planPath()]: _removed, ...rest } = files;
  repo.commit({ ...rest, [LOG]: repo.fileText(LOG) }, 'remove the plan');
  const page = await read(env);
  assert.deepEqual([page.status, page.body.errors[0].code], [404, 'not_found'], '没有计划就没有格子可画');
  const exported = await exportAll(env);
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.body.records.map((record) => [record.planId, record.date, record.status]), [[PLAN, '2026-12-14', 'done']], '记录不随计划消失');
  assert.deepEqual(exported.body.leaderboard, [{ recipeKey: KEY_A, count: 1 }]);
});

// ---- 首轮复核退回的六条，各自一条回归 ----

const V1 = { dishRef: kb(A, 1), recipeVersion: 1 }, V2 = { dishRef: kb(A, 2), recipeVersion: 2 };

test('托管默认配置（没有本机仓库绑定）：三个端点对任何角色都是关闭的，一次仓库都不读', async () => {
  const repo = new FakeRepo();
  repo.commit({ 'data/techniques.json': '[]' });
  // 托管的默认配置：写目标是公开仓库 TERRYYYC/canteen-os:main，没有 LOCAL_REPOSITORY
  const { env } = makeEnv(repo);
  assert.equal(env.GITHUB_REPO, 'TERRYYYC/canteen-os');
  assert.equal(env.LOCAL_REPOSITORY, undefined);
  const routes = [['GET', '/cooking-logs'], ['GET', `/cooking-logs/${PLAN}`], ['POST', `/cooking-logs/${PLAN}`]];
  for (const [method, path] of routes) {
    for (const role of ['chef', 'admin', 'buyer']) {
      const r = await call(worker, env, method, path, { headers: bearer(role), ...(method === 'POST' ? { body: change() } : {}) });
      assert.equal(r.status, 403, `${role} ${method} ${path}`);
      assert.equal(r.body.errors[0].code, 'forbidden');
    }
    const anonymous = await call(worker, env, method, path, method === 'POST' ? { body: change() } : {});
    assert.equal(anonymous.status, 401, `anonymous ${method} ${path}`);
  }
  assert.equal(repo.calls.length, 0, '被拒绝的请求一次仓库都没读：记录不会写进公开仓库');
  // 本机的能力标志取自同一个权限函数：有本机仓库绑定时师傅和管理员可以，采购不行；没有绑定谁都不行
  const { isAllowed } = await import('../dist/auth.js');
  for (const role of ['chef', 'admin', 'buyer']) {
    assert.equal(isAllowed('GET /cooking-logs', role, env), false, `托管 ${role}`);
    assert.equal(isAllowed('GET /cooking-logs', role, { ...env, LOCAL_REPOSITORY: {} }), role !== 'buyer', `本机 ${role}`);
  }
});

test('同餐两个版本：导出一格一行、两个版本都在；菜单换成只剩 v2 后撤销，依据仍是原来那次确认的', async () => {
  const both = { schemaVersion: '3', name: { zh: '第 50 周菜单' }, meals: [meal('2026-12-14', 'lunch', kb(A, 1)), meal('2026-12-14', 'lunch', kb(A, 2))] };
  const { repo, files, env, revision: r0 } = setup(both);
  const saved = await markFirst(env, { dishRef: kb(A, 2) });
  assert.deepEqual(saved.body.records[0].refs, [V1, V2], '页面上看得到两个版本，记录里也留两个');
  const first = await exportAll(env);
  assert.equal(first.body.records.length, 1, '一格一行');
  assert.deepEqual(first.body.records[0].refs, [V1, V2]);
  assert.ok(core.cookingCsv(first.body.records).slice(1).split('\r\n')[1].includes(`${kb(A, 1)}@1;${kb(A, 2)}@2`), 'CSV 同一行里两个版本都在');
  // 菜单把同一道菜切到只剩 v2；师傅在最新菜单上撤销这一格
  repo.commit({ ...files, [planPath()]: JSON.stringify({ ...both, meals: [meal('2026-12-14', 'lunch', kb(A, 2))] }), [LOG]: repo.fileText(LOG) });
  const view = await read(env);
  assert.deepEqual(view.body.log.records.map((record) => [record.recipeKey, record.status]), [[KEY_A, 'done']], '换版本身份不变，仍是做过');
  assert.deepEqual(view.body.slots.map((slot) => slot.refs), [[V2]]);
  const undone = await write(env, change({ dishRef: kb(A, 2), status: 'undone', ...(await seenAt(env)) }), { 'If-Match': view.body.log.blobSha });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.deepEqual(undone.body.records, [{ date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A, refs: [V1, V2], planRevision: r0, status: 'undone', updatedAt: T0, revision: 2 }],
    '撤销只改状态、时间和修订：两个版本和原来那次确认的计划提交都还在');
  const after = await exportAll(env);
  assert.deepEqual([after.body.records[0].refs, after.body.records[0].planRevision, after.body.records[0].status], [[V1, V2], r0, 'undone']);
  assert.deepEqual(after.body.leaderboard, []);
});

test('写入与读取共用上限：会让记录文件超过读取上限的保存不提交（413），既有记录仍读得出、导得出', async () => {
  const { repo, files, env, revision } = setup();
  const { stableSerialize } = await import('../dist/serialize.js');
  const LIMIT = 256 * 1024;
  const record = (day, mealType) => ({ date: new Date(Date.UTC(2027, 0, 1 + day)).toISOString().slice(0, 10), mealType, recipeKey: KEY_A, refs: [V1],
    planRevision: revision, status: 'done', updatedAt: T0, revision: 1 });
  const rows = [];
  for (let day = 0; day < 800; day++) for (const mealType of ['breakfast', 'lunch', 'dinner']) rows.push(record(day, mealType));
  const size = (n) => Buffer.byteLength(stableSerialize({ cookingLogVersion: '1', planId: PLAN, records: rows.slice(0, n) }));
  // 一份刚好还读得出来的文件：再多一条就越界
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (size(mid) <= LIMIT) low = mid; else high = mid - 1;
  }
  const n = low;
  assert.ok(size(n) > LIMIT - 400 && size(n + 1) > LIMIT, `夹具贴着上限：${size(n)} / ${size(n + 1)}`);
  const text = stableSerialize({ cookingLogVersion: '1', planId: PLAN, records: rows.slice(0, n) });
  repo.commit({ ...files, [LOG]: text });
  const before = await read(env);
  assert.equal(before.status, 200);
  assert.equal(before.body.log.records.length, n, '上限之内的既有记录读得出');
  const writes = repo.writeCalls().length;
  const r = await write(env, change(), { 'If-Match': before.body.log.blobSha });
  assert.equal(r.status, 413, JSON.stringify(r.body));
  assert.equal(r.body.errors[0].code, 'too_large');
  assert.equal(repo.writeCalls().length, writes, '越界零提交');
  assert.equal(repo.fileText(LOG), text, '已存的记录一字不动');
  const after = await read(env);
  assert.equal(after.status, 200, '此前被拒的那次保存没有把这份计划变成读不出');
  assert.equal(after.body.log.records.length, n);
  const exported = await exportAll(env);
  assert.deepEqual([exported.status, exported.body.records.length, exported.body.skipped], [200, n, 0], '既有记录导得出，不被跳过');
});

test('接受了的确认始终撤销得了：确认时按「所有已确认的格全部撤销之后」量大小，量不下就不提交（413）；量得下的那次确认之后立即撤销成功、次数重算', async () => {
  const { stableSerialize } = await import('../dist/serialize.js');
  const LIMIT = 256 * 1024;
  const dateAt = (at) => new Date(Date.UTC(2027, 0, 1 + at)).toISOString().slice(0, 10);
  /** 夹具：各占一天的已确认记录。提交后师傅确认一格，马上撤销，返回这两次写入的响应。 */
  const run = async (meals) => {
    const { repo, files, env } = setup();
    const text = stableSerialize({ cookingLogVersion: '1', planId: PLAN, records: meals.map((mealType, at) => ({ ...added, date: dateAt(at), mealType })) });
    repo.commit({ ...files, [LOG]: text });
    const writes = repo.writeCalls().length;
    const view = await read(env);
    if (view.status !== 200) return { repo, env, writes, text, confirmed: { status: view.status, body: view.body }, undone: null };
    const confirmed = await write(env, change(), { 'If-Match': view.body.log.blobSha });
    const undone = confirmed.status === 200 ? await write(env, change({ status: 'undone' }), { 'If-Match': confirmed.body.blobSha }) : null;
    return { repo, env, writes, text, confirmed, undone };
  };
  // 师傅这一格确认之后新增的那一条。夹具的每一条都和它同形状，只换日期和餐次：午餐最短，换成晚餐多 1 字节、早餐多 4 字节。
  const added = (await run([])).confirmed.body.record;
  const rowsOf = (meals) => meals.map((mealType, at) => ({ ...added, date: dateAt(at), mealType }));
  const size = (records) => Buffer.byteLength(stableSerialize({ cookingLogVersion: '1', planId: PLAN, records }));
  const lunches = (n) => Array(n).fill('lunch');
  /** n 天各一条，让「确认这一格之后」的文件正好是 target 字节：先都用最短的午餐，差的字节数用早餐（4）和晚餐（1）补齐。 */
  const tuned = (n, target) => {
    const extra = target - size([...rowsOf(lunches(n)), added]);
    assert.ok(extra >= 0 && Math.floor(extra / 4) + (extra % 4) <= n, `调得到 ${target} 字节：差 ${extra}，共 ${n} 条`);
    return lunches(n).map((_mealType, at) => (at < Math.floor(extra / 4) ? 'breakfast' : at < Math.floor(extra / 4) + (extra % 4) ? 'dinner' : 'lunch'));
  };
  /** 每条午餐之外每条再算 perRow 字节，最多放得下几条仍在 bound 之内。 */
  const most = (bound, perRow) => {
    let low = 0, high = 2400;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (size([...rowsOf(lunches(mid)), added]) + perRow * mid <= bound) low = mid; else high = mid - 1;
    }
    return low;
  };
  // 确认之后文件正好是上限：这次确认自己没有越过读取上限。可撤销会把每个 done 换成 undone、各多 2 字节，
  // 接受了它，这一格就再也撤销不了。所以不接受，零提交。
  const n = most(LIMIT, 0);
  const meals = tuned(n, LIMIT);
  const edge = await run(meals);
  if (edge.confirmed.status === 200) assert.equal(edge.undone.status, 200, `接受了的确认要撤销得了，撤销回了 ${edge.undone.status}`);
  assert.equal(edge.confirmed.status, 413, JSON.stringify(edge.confirmed.body));
  assert.deepEqual([edge.confirmed.body.errors[0].code, edge.confirmed.body.errors[0].path], ['too_large', '/status']);
  assert.equal(size([...rowsOf(meals), added]), LIMIT, '这次确认本身没有越过读取上限');
  assert.equal(edge.repo.writeCalls().length, edge.writes, '零提交');
  assert.equal(edge.repo.fileText(LOG), edge.text, '已存的记录一字不动');
  const after = await read(edge.env);
  assert.deepEqual([after.status, after.body.log.records.length], [200, n], '这份计划仍读得出');
  // 刚好给撤销留够了位置的一档：确认之后把所有已确认的格全部撤销，正好是上限。接受，并且马上撤销得了。
  const fit = most(LIMIT - 2, 2);
  const ok = await run(tuned(fit, LIMIT - 2 * (fit + 1)));
  assert.equal(ok.confirmed.status, 200, JSON.stringify(ok.confirmed.body));
  assert.equal(size(ok.confirmed.body.records), LIMIT - 2 * (fit + 1), '确认之后的文件：离上限正好差所有格撤销时要长出的字节数');
  assert.equal(ok.undone.status, 200, JSON.stringify(ok.undone.body));
  assert.deepEqual([ok.undone.body.record.status, ok.undone.body.record.revision, ok.undone.body.leaderboard.find((rank) => rank.recipeKey === KEY_A)?.count],
    ['undone', 2, fit], '撤销成功，次数少一次');
  assert.equal(size(ok.undone.body.records), LIMIT - 2 * fit, '撤销之后的文件仍在上限之内');
});

test('文件数也共用上限：已有 500 份记录时再新建第 501 份不提交（413），已有的仍读得出、导得出', async () => {
  const { repo, files, env, revision } = setup();
  const id = (i) => `plan-${String(i).padStart(3, '0')}`;
  const logs = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`data/cooking-logs/${id(i)}.json`, JSON.stringify({ cookingLogVersion: '1', planId: id(i), records: [] })]));
  logs['data/cooking-logs/plan-000.json'] = JSON.stringify({ cookingLogVersion: '1', planId: 'plan-000', records: [
    { date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A, refs: [V1], planRevision: revision, status: 'done', updatedAt: T0, revision: 1 },
  ] });
  repo.commit({ ...files, ...logs });
  const view = await read(env);
  assert.equal(view.status, 200);
  assert.deepEqual([view.body.skipped, view.body.leaderboard.map((rank) => rank.count)], [0, [1]]);
  const writes = repo.writeCalls().length;
  const r = await write(env, change(), { 'If-None-Match': '*' });
  assert.equal(r.status, 413, JSON.stringify(r.body));
  assert.equal(r.body.errors[0].code, 'too_large');
  assert.equal(repo.writeCalls().length, writes, '越界零提交');
  assert.equal(repo.fileText(LOG), null);
  const exported = await exportAll(env);
  assert.deepEqual([exported.status, exported.body.records.length, exported.body.skipped], [200, 1, 0]);
});

test('回执不依赖提交之后的读取：更新引用之后再读仓库会失败，保存仍如实回执', async () => {
  const { repo, env, planBlob } = setup();
  const realFetch = env.__fetch;
  let committed = false;
  env.__fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (init.method === 'PATCH') { committed = true; return realFetch(input, init); }
    if (committed && url.pathname.includes('/git/trees/')) return new Response('{"message":"boom"}', { status: 500 });
    return realFetch(input, init);
  };
  const r = await write(env, change(), { 'If-None-Match': '*' });
  assert.equal(committed, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.records, stored(repo).records);
  assert.deepEqual(r.body.leaderboard, [{ recipeKey: KEY_A, count: 1, name: { zh: '汤咖喱' } }]);
  assert.equal(r.body.planBlobSha, planBlob);
});

test('/changes 不列出实做记录：买手看不到它的路径、时间和角色，实做提交也不占待发布清单的窗口', async () => {
  const repo = new FakeRepo();
  repo.commit({ 'data/techniques.json': '[]' });
  const online = repo.head;
  const onTop = (changes) => repo.registerTree(new Map([...repo.trees.get(repo.commits.get(repo.head).tree),
    ...Object.entries(changes).map(([path, text]) => [path, repo.addBlob(Buffer.from(text, 'utf8'))])]));
  repo.commitTree(onTop({ 'data/menu-plans/week-43.json': '{\n  "meals": []\n}\n' }),
    'data(plan): 排 2026-10-19 那周（1 道菜） [skip ci]\n\nX-CanteenOS-Role: chef\nX-CanteenOS-Endpoint: POST /plan/week-43');
  // 之后 35 次实做确认，一次一个提交，标题和端点尾注与真实写入一致：比清单窗口（30 个）还多
  for (let i = 1; i <= 35; i++) {
    repo.commitTree(onTop({ 'data/cooking-logs/week-43.json': `{"cookingLogVersion":"1","planId":"week-43","records":[{"n":${i}}]}` }),
      `data(cooking-log): ${i === 1 ? '新增' : '更新'} week-43 [skip ci]\n\nX-CanteenOS-Role: chef\nX-CanteenOS-Endpoint: POST /cooking-logs/week-43`);
  }
  // 一次手工提交同时动了计划和实做记录：提交照列，实做记录的路径不列
  repo.commitTree(onTop({ 'data/menu-plans/week-43.json': '{\n  "meals": [],\n  "note": "手工整理"\n}\n', 'data/cooking-logs/week-43.json': '{"n":99}' }), 'chore(data): 手工整理');
  repo.buildJson = { commit: online, builtAt: '2026-10-19T08:00:00.000Z' };
  const { env } = makeEnv(repo);
  for (const role of ['buyer', 'chef']) {
    const r = await call(worker, env, 'GET', '/changes', { headers: bearer(role) });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.unpublished.map((commit) => commit.subject), ['chore(data): 手工整理', 'data(plan): 排 2026-10-19 那周（1 道菜）'],
      '排菜那一次没有被后面的实做提交挤出窗口');
    assert.deepEqual(r.body.unpublished[0].files, ['data/menu-plans/week-43.json'], '手工提交只列计划文件');
    assert.deepEqual(r.body.unpublished[1].files, ['data/menu-plans/week-43.json']);
    assert.equal(r.body.truncated, false);
    assert.ok(!JSON.stringify(r.body).includes('cooking-log'), `${role} 的响应里没有实做记录的路径、时间或角色`);
  }
});
