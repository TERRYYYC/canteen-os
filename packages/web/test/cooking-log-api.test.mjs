import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
// CI runs Node 20, which cannot import TypeScript source directly. Use the same
// Vite/esbuild test boundary as the other web source tests.
const require = createRequire(import.meta.url);
const esbuild = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')).href);
const dir = await mkdtemp(join(tmpdir(), 'cooking-log-api-'));
after(() => rm(dir, {recursive:true, force:true}));
const build = await esbuild.build({entryPoints:[join(dirname(fileURLToPath(import.meta.url)), '../src/api/cooking-log.ts')], bundle:true, write:false, format:'esm', platform:'browser', define:{'import.meta.env.VITE_WORKER_URL':'""'}, logLevel:'silent'});
await writeFile(join(dir, 'api.mjs'), build.outputFiles[0].text);
const {createCookingLogApi} = await import(pathToFileURL(join(dir, 'api.mjs')));

const BASE = 'https://cooking-log.invalid', R = 'a'.repeat(40), PLAN_BLOB = 'b'.repeat(40), TOKEN = 't'.repeat(43);
const PLAN = 'week-2026-50';
const A = '009eb043-5f32-4720-a1ae-ba796bf496eb', B = '3709289a-7bf0-4ff3-9f78-0b517755a254';
const KEY_A = `recipe:${A}`, KEY_B = `recipe:${B}`;
const kbA = `kb-${A.replaceAll('-', '')}-v1`, kbB = `kb-${B.replaceAll('-', '')}-v1`;
const record = (over = {}) => ({date:'2026-12-14', mealType:'lunch', recipeKey:KEY_A, refs:[{dishRef:kbA, recipeVersion:1}], planRevision:R, status:'done',
  updatedAt:'2026-12-14T09:14:00.000Z', revision:1, ...over});
const slot = (over = {}) => ({date:'2026-12-14', mealType:'lunch', dishRef:kbA, recipeKey:KEY_A, recipeVersion:1, name:{zh:'汤咖喱', en:'Soup curry'},
  mealIndex:0, refs:[{dishRef:kbA, recipeVersion:1}], ...over});
const view = (over = {}) => ({ok:true, commit:R, revision:R, planBlobSha:PLAN_BLOB, plan:{id:PLAN, name:{zh:'第 50 周菜单'}, weeks:['2026-12-14']},
  slots:[slot()], log:{blobSha:null, records:[]}, leaderboard:[], offMenu:[], skipped:0, ...over});
/** 保存的回执只由提交之前的读取和这次提交的结果组成，不带按别的菜单版本算的「已不在菜单里」列表。 */
const written = (over = {}) => ({ok:true, commit:'c'.repeat(40), blobSha:'d'.repeat(40), unchanged:false, warnings:[], planBlobSha:PLAN_BLOB, record:record(),
  records:[record()], leaderboard:[{recipeKey:KEY_A, count:1, name:{zh:'汤咖喱'}}], ...over});
const change = {date:'2026-12-14', mealType:'lunch', dishRef:kbA, planRevision:R, planBlobSha:PLAN_BLOB, status:'done'};
const json = (body, status = 200) => new Response(JSON.stringify(body), {status});
function create(respond = () => json(view()), options = {}) {
  const calls = [];
  const api = createCookingLogApi(BASE, {token:() => TOKEN, fetch:async (url, init) => {
    calls.push({url:String(url), init}); return respond(url, init, calls.length);
  }, ...options});
  after(() => api.dispose());
  return {api, calls};
}
const refuse = (status, code) => async () => json({ok:false, errors:[{path:'', code, message:'nope'}]}, status);

test('cooking log client: authenticated view, optional revision, a fresh object every time', async () => {
  const {api, calls} = create();
  assert.equal(api.mode, 'real');
  const first = await api.view(PLAN);
  assert.equal(first.planBlobSha, PLAN_BLOB);
  assert.equal(first.revision, R);
  assert.deepEqual([first.plan.id, first.plan.name, first.plan.weeks], [PLAN, {zh:'第 50 周菜单'}, ['2026-12-14']]);
  assert.deepEqual([first.slots[0].refs, first.slots[0].name], [[{dishRef:kbA, recipeVersion:1}], {zh:'汤咖喱', en:'Soup curry'}]);
  assert.deepEqual([first.blobSha, first.records, first.offMenu, first.skipped, first.leaderboard], [null, [], [], 0, []]);
  first.slots[0].refs.push('mutated'); first.records.push('mutated');
  const second = await api.view(PLAN, {revision:R});
  assert.equal(second.slots[0].refs.length, 1, '每次都是新读，不与上一次共享对象');
  assert.deepEqual(second.records, []);
  assert.deepEqual(calls.map(c => c.url), [`${BASE}/cooking-logs/${PLAN}`, `${BASE}/cooking-logs/${PLAN}?revision=${R}`]);
  for (const c of calls) {
    assert.equal(c.init.method, 'GET');
    assert.equal(new Headers(c.init.headers).get('Authorization'), `Bearer ${TOKEN}`);
    assert.equal(c.init.body, undefined, '读取不带请求体');
  }
});

test('cooking log client: a malformed view never becomes a usable grid', async () => {
  const bad = [
    view({planBlobSha: undefined}), view({revision:'abc'}), view({commit:'abc'}), view({plan:{id:'other-plan', weeks:[]}}),
    view({plan:{id:PLAN, name:{zh:'x'}, weeks:['2026-13-01']}}),
    view({slots:[slot({mealType:'snack'})]}), view({slots:[slot({recipeKey:''})]}), view({slots:[slot({date:'2026-02-30'})]}), view({slots:[slot({date:'20261214'})]}),
    view({slots:[slot({refs:[{dishRef:'Bad', recipeVersion:1}]})]}),
    view({log:{blobSha:'abc', records:[]}}), view({log:{blobSha:null, records:[record(), record()]}}),
    view({log:{blobSha:'d'.repeat(40), records:[record({refs:[{dishRef:kbA, recipeVersion:null}]})]}}),
    // 记录里各固定引用与身份、版本对不上，或者同一个文件出现两次，都读不懂
    view({log:{blobSha:'d'.repeat(40), records:[record({refs:[]})]}}), view({log:{blobSha:'d'.repeat(40), records:[record({refs:[{dishRef:kbA, recipeVersion:2}]})]}}),
    view({log:{blobSha:'d'.repeat(40), records:[record({refs:[{dishRef:kbA, recipeVersion:1}, {dishRef:kbA, recipeVersion:1}]})]}}),
    view({log:{blobSha:'d'.repeat(40), records:[record({refs:[{dishRef:kbB, recipeVersion:1}]})]}}),
    view({leaderboard:[{recipeKey:KEY_A, count:0, name:null}]}), view({leaderboard:[{recipeKey:'anything', count:1, name:null}]}),
    view({offMenu:[{record:record({status:'undone', revision:2}), planBlobSha:PLAN_BLOB}]}),
    view({offMenu:[{record:record(), planBlobSha:'abc'}]}),
    view({offMenu:[{record:record(), planBlobSha:PLAN_BLOB, name:'汤咖喱'}]}),
    view({skipped:-1}),
  ];
  for (const body of bad) {
    const {api} = create(() => json(body));
    await assert.rejects(api.view(PLAN), {status:502, code:'bad_response'}, JSON.stringify(body));
  }
  const {api, calls} = create();
  await assert.rejects(api.view(PLAN, {revision:'abc'}), {code:'invalid_revision'});
  await assert.rejects(api.view('Bad_Id'), {code:'bad_id'});
  assert.equal(calls.length, 0, '形状不对的请求一次都不发');
});

test('cooking log client: an off-menu record carries the name it showed when it was confirmed; no readable dish is null', async () => {
  const name = {zh:'汤咖喱', en:'Soup curry'};
  const named = create(() => json(view({offMenu:[{record:record(), planBlobSha:PLAN_BLOB, name}]})));
  assert.deepEqual((await named.api.view(PLAN)).offMenu, [{record:record(), planBlobSha:PLAN_BLOB, name}]);
  const bare = create(() => json(view({offMenu:[{record:record(), planBlobSha:null}]})));
  assert.deepEqual((await bare.api.view(PLAN)).offMenu[0].name, null);
});

test('cooking log client: a write sends exactly the change under its save condition', async () => {
  const {api, calls} = create((_url, _init, at) => json(written(at === 1 ? {} : {unchanged:true, records:[record({status:'undone', revision:2})], leaderboard:[]})));
  const done = await api.setRecord(PLAN, change, {ifNoneMatch:'*'});
  assert.equal(new Headers(calls[0].init.headers).get('If-None-Match'), '*');
  assert.equal(new Headers(calls[0].init.headers).get('If-Match'), null);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), change, '请求体原样是这一格的变更，不多不少');
  assert.deepEqual([done.unchanged, done.blobSha, done.records.length, done.leaderboard[0].count, done.planBlobSha, done.commit], [false, 'd'.repeat(40), 1, 1, PLAN_BLOB, 'c'.repeat(40)]);
  const undone = await api.setRecord(PLAN, {...change, status:'undone'}, {ifMatch:'d'.repeat(40)});
  assert.equal(new Headers(calls[1].init.headers).get('If-Match'), 'd'.repeat(40));
  assert.equal(new Headers(calls[1].init.headers).get('If-None-Match'), null);
  assert.deepEqual([undone.unchanged, undone.records[0].status, undone.leaderboard.length], [true, 'undone', 0]);
  // 撤销一个没确认过的格：服务端什么都不写，记录文件也还不存在
  const absent = create(() => json(written({unchanged:true, blobSha:null, record:null, records:[], leaderboard:[]})));
  const nothing = await absent.api.setRecord(PLAN, {...change, status:'undone'}, {ifNoneMatch:'*'});
  assert.deepEqual([nothing.unchanged, nothing.blobSha, nothing.records, nothing.leaderboard, nothing.planBlobSha], [true, null, [], [], PLAN_BLOB]);
  // 读不懂的回执不交给页面：缺提交之后计划指纹的、记录还是旧形状（单一个引用、没有 refs）的
  const {dishRef:_old, recipeVersion:_oldVersion, ...oldRest} = record();
  for (const body of [written({planBlobSha:undefined}), written({planBlobSha:'abc'}), written({records:[{...oldRest, dishRef:kbA, recipeVersion:1}]})]) {
    const broken = create(() => json(body));
    await assert.rejects(broken.api.setRecord(PLAN, change, {ifNoneMatch:'*'}), {code:'bad_response'}, JSON.stringify(body));
  }
});

test('cooking log client: bad conditions and a missing session never reach the Worker; refusals pass through', async () => {
  const {api, calls} = create();
  await assert.rejects(api.setRecord(PLAN, change, null), {status:428, code:'precondition_required'});
  await assert.rejects(api.setRecord(PLAN, change, {}), {status:400, code:'invalid_precondition'});
  await assert.rejects(api.setRecord(PLAN, change, {ifMatch:PLAN_BLOB, ifNoneMatch:'*'}), {status:400, code:'invalid_precondition'});
  await assert.rejects(api.setRecord(PLAN, change, {ifMatch:'not a token'}), {status:400, code:'invalid_precondition'});
  await assert.rejects(api.setRecord('Bad_Id', change, {ifNoneMatch:'*'}), {code:'bad_id'});
  assert.equal(calls.length, 0);
  for (const [status, code] of [[409, 'conflict'], [403, 'forbidden'], [401, 'unauthorized'], [422, 'unresolved_reference']]) {
    const denied = create(refuse(status, code));
    const error = await denied.api.setRecord(PLAN, change, {ifNoneMatch:'*'}).catch(err => err);
    assert.equal(error.status, status); assert.equal(error.code, code);
    assert.deepEqual(error.errors.map(e => e.path), [''], '错误原样交给页面显示');
  }
  const anonymous = createCookingLogApi(BASE, {token:() => null, fetch:async () => { throw new Error('must not fetch'); }});
  after(() => anonymous.dispose());
  await assert.rejects(anonymous.view(PLAN), {status:401, code:'unauthorized'});
  await assert.rejects(anonymous.exportAll(), {status:401, code:'unauthorized'});
  assert.equal(createCookingLogApi('', {token:() => TOKEN}).mode, 'unconfigured');
});

test('cooking log client: the export is the Worker document with its board recomputable from its own detail', async () => {
  const row = (over) => ({...record(over), planId:PLAN, name:{zh:'汤咖喱'}});
  const records = [row({}), row({date:'2026-12-15'}), {...record({date:'2026-12-21', recipeKey:KEY_B, refs:[{dishRef:kbB, recipeVersion:1}]}), planId:'week-2026-51', name:null}];
  const exported = (over = {}) => ({ok:true, format:'canteenos-cooking-log', version:1, generatedAt:'2026-12-14T09:14:00.000Z', commit:R,
    records, leaderboard:[{recipeKey:KEY_A, count:2}, {recipeKey:KEY_B, count:1}], skipped:0, ...over});
  const {api, calls} = create(() => json(exported()));
  const document = await api.exportAll();
  assert.equal(calls[0].url, `${BASE}/cooking-logs`);
  assert.equal(calls[0].init.method, 'GET');
  assert.deepEqual(Object.keys(document).sort(), ['commit', 'format', 'generatedAt', 'leaderboard', 'records', 'skipped', 'version']);
  assert.deepEqual(document.leaderboard, [{recipeKey:KEY_A, count:2}, {recipeKey:KEY_B, count:1}]);
  assert.deepEqual(document.records.map(r => [r.planId, r.name]), [[PLAN, {zh:'汤咖喱'}], [PLAN, {zh:'汤咖喱'}], ['week-2026-51', null]]);
  for (const body of [exported({version:2}), exported({format:'other'}), exported({generatedAt:'yesterday'}), exported({records:[{...records[0], extra:1}]}),
    exported({records:[{...records[0], planId:'Bad'}]}), exported({records:[records[0], records[0]]}),
    exported({records:[{...records[0], status:'maybe'}]}),
    exported({leaderboard:[{recipeKey:KEY_A, count:5}]}), exported({leaderboard:[{recipeKey:KEY_A, count:2}, {recipeKey:KEY_B, count:1}, {recipeKey:'dish:not-in-detail', count:1}]})]) {
    const broken = create(() => json(body));
    await assert.rejects(broken.api.exportAll(), {code:'bad_response'}, JSON.stringify(body));
  }
  const empty = create(() => json(exported({records:[], leaderboard:[]})));
  assert.deepEqual([await empty.api.exportAll()].map(d => [d.records.length, d.leaderboard.length]), [[0, 0]]);
});
