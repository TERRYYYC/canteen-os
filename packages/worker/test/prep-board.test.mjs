/** 本机 Worker 合同。内存仓库有不可变历史，更新分支时可插入真正的并发提交。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient } from '../dist/github.js';
import { API, FakeRepo, REPO, WORKER, bearer, call, gitBlobSha, makeEnv } from './helpers.mjs';

const worker = (await import(WORKER)).default;
const PATH = '/prep-boards/week';
const BOARD = 'data/prep-boards/week.json', MENU = 'data/menu-plans/week.json';
const DISH = 'data/dishes/soup.json', ONION = 'data/ingredients/onion.json', GARLIC = 'data/ingredients/garlic.json';
const plan = { schemaVersion: '3', meals: ['lunch', 'dinner'].map(mealType => ({ date: '2026-12-14', mealType, dishRef: 'soup' })) };
const dish = { schemaVersion: '3', name: { zh: '洋葱汤' }, components: ['onion', 'onion', 'garlic'].map(ingredientRef => ({ ingredientRef })) };
const ingredient = zh => ({ schemaVersion: '3', name: { zh }, trackStock: false });
const source = {
  [MENU]: JSON.stringify(plan), [DISH]: JSON.stringify(dish), [ONION]: JSON.stringify(ingredient('洋葱')),
  [GARLIC]: JSON.stringify(ingredient('蒜')), 'data/techniques.json': '[]',
};
const sha = text => gitBlobSha(Buffer.from(text));
const task = { mealIndex: 0, componentIndex: 0, dishRef: 'soup', ingredientRef: 'onion', owner: 'helper',
  action: 'shred', sizeMm: 3, timing: 'morning', quantity: { value: 180, unit: 'g' } };
const garlic = { mealIndex: 0, componentIndex: 2, dishRef: 'soup', ingredientRef: 'garlic', owner: 'chef' };
const all = [task, { ...task, componentIndex: 1, action: 'dice', quantity: { value: 50, unit: 'g' } },
  garlic, { ...task, mealIndex: 1, timing: 'before-service' }, { ...garlic, mealIndex: 1, owner: 'ask' }];
const create = { 'If-None-Match': '*' };
const match = view => ({ 'If-Match': '"' + view.blobSha + '"' });
const change = (view, tasks = [task]) => ({ planBlobSha: view.planBlobSha, planRevision: view.revision, tasks });

test('static board validation rejects inapplicable dimensions and excess decimal places before dispatch', async () => {
  const {validateEntity}=await import('../dist/validate.js');
  const valid=overrides=>validateEntity('prep-board',{prepVersion:'1',planId:'week',planBlobSha:'a'.repeat(40),rows:[{
    dishBlobSha:'b'.repeat(40),ingredientBlobSha:'c'.repeat(40),task:{...task,...overrides}}]}).valid;
  assert.equal(valid({action:'segments',sizeMm:1.001}),true);
  assert.equal(valid({action:'grate',sizeMm:1}),false);
  assert.equal(valid({action:'segments',sizeMm:2.4444}),false);
  assert.equal(valid({quantity:{value:3.2222,unit:'g'}}),false);
});
const read = (env, query = '', role = 'chef') => call(worker, env, 'GET', PATH + query, { headers: bearer(role) });
const save = (env, body, condition = create, role = 'chef') =>
  call(worker, env, 'POST', PATH, { body, headers: { ...bearer(role), ...condition } });

function setup(files = source) {
  const repo = new FakeRepo();
  const revision = repo.commit(files);
  const { env, logs } = makeEnv(repo);
  env.LOCAL_REPOSITORY = new GitHubClient({ repo: REPO, branch: 'main', apiBase: API, token: 'fixture',
    fetch: (input, init) => env.__fetch(input, init) });
  return { env, repo, logs, initial: { revision, planBlobSha: sha(files[MENU]) } };
}

async function saved(env, initial, tasks = [task]) {
  const result = await save(env, change(initial, tasks));
  assert.equal(result.status, 200, result.text);
  return result.body;
}

test('同餐重复用料和另一顿独立保存。重开、历史、幂等和整单撤销均只操作分工文件', async () => {
  const { env, repo, initial, logs } = setup();
  const start = await read(env);
  assert.equal(start.status, 200, start.text);
  assert.deepEqual(start.body, { ok: true, ...initial, blobSha: null, tasks: [], stale: false });
  assert.equal(start.res.headers.get('Cache-Control'), 'no-store');
  const first = await saved(env, initial, all);
  const stored = repo.fileText(BOARD);
  const view = { ok: true, revision: repo.head, planBlobSha: initial.planBlobSha, blobSha: sha(stored), tasks: all, stale: false };
  assert.deepEqual(first, { ...view, commit: repo.head, unchanged: false });
  assert.deepEqual(JSON.parse(stored), { prepVersion: '1', planId: 'week', planBlobSha: initial.planBlobSha,
    rows: all.map(t => ({ task: t, dishBlobSha: sha(source[DISH]), ingredientBlobSha: sha(source[t.ingredientRef === 'onion' ? ONION : GARLIC]) })) });
  assert.deepEqual((await read(env, '', 'admin')).body, view);
  const writes = repo.writeCalls().length;
  assert.equal((await save(env, change(initial))).status, 409);
  assert.deepEqual((await save(env, change(view, all), match(view))).body, { ...view, commit: repo.head, unchanged: true });
  assert.equal(repo.writeCalls().length, writes);
  const cleared = await save(env, change(view, []), match(view), 'admin');
  assert.equal(cleared.status, 200, cleared.text);
  assert.deepEqual(cleared.body.tasks, []);
  assert.deepEqual((await read(env)).body.tasks, []);
  assert.deepEqual((await read(env, '?revision=' + view.revision)).body, view);
  assert.deepEqual((await read(env, '?revision=' + initial.revision)).body, start.body);
  for (const [path, text] of Object.entries(source)) assert.equal(repo.fileText(path), text);
  assert.doesNotMatch(JSON.stringify(logs), /onion|soup|shred|garlic/);
  assert.match(repo.commits.get(view.revision).message, /\[skip ci\]/);
});

test('菜谱切法不自动派工。确认分工可另选切法，熟切与主厨专用不能转给帮厨', async () => {
  const fixed = structuredClone(dish);
  fixed.components[0].prepCut = { action: 'rings', sizeMm: 2 };
  fixed.components[1].prepCut = { action: 'dice', stage: 'after-cooking' };
  fixed.components[2].prepCut = { action: 'mince', stage: 'chef-only' };
  const files = { ...source, [DISH]: JSON.stringify(fixed) };
  const { env, repo, initial } = setup(files);
  assert.deepEqual((await read(env)).body.tasks, []);
  for (const blocked of [{ ...task, componentIndex: 1 }, { ...task, componentIndex: 2, ingredientRef: 'garlic' }]) {
    assert.equal((await save(env, change(initial, [blocked]))).status, 400);
  }
  assert.equal(repo.writeCalls().length, 0);
  const chosen = { ...task, action: 'half-rings', sizeMm: 1.001 };
  const before = await saved(env, initial, [chosen]);
  assert.deepEqual((await read(env)).body.tasks, [chosen]);
  assert.equal(repo.fileText(DISH), files[DISH]);
  repo.commit({ ...files, [BOARD]: repo.fileText(BOARD), 'data/dishes/next.json': source[DISH] });
  assert.deepEqual((await read(env)).body.tasks, [chosen]);
  assert.deepEqual((await read(env, '?revision=' + before.revision)).body.tasks, [chosen]);
});

test('托管环境拒绝所有人。本机仅主厨和管理员有权接触分工，拒绝请求不访问仓库', async () => {
  const { env, repo, initial } = setup();
  for (const local of [true, false]) {
    if (!local) delete env.LOCAL_REPOSITORY;
    for (const role of local ? ['buyer', null] : ['chef', 'admin', 'buyer', null]) {
      for (const method of ['GET', 'POST']) {
        const result = await call(worker, env, method, PATH, { headers: role ? bearer(role) : {},
          ...(method === 'POST' && { body: change(initial) }) });
        assert.equal(result.status, role ? 403 : 401, method + ' ' + role);
      }
    }
  }
  assert.equal(repo.calls.length, 0);
  const raw = await call(worker, env, 'GET', '/source/prep-board/week', { headers: bearer('buyer') });
  assert.equal(raw.status, 400);
});

test('保存条件、可达底稿版本、请求字段严格，拒绝伪造绑定和越界引用', async () => {
  const { env, repo, initial } = setup();
  const body = change(initial);
  assert.equal((await save(env, body, {})).status, 428);
  assert.equal((await save(env, body, { ...create, 'If-Match': initial.planBlobSha })).status, 400);
  assert.equal((await save(env, body, { 'If-Match': '*' })).status, 400);
  assert.equal((await save(env, { ...body, planRevision: 'a'.repeat(40) })).status, 422);
  assert.equal((await save(env, { ...body, planBlobSha: 'a'.repeat(40) })).status, 409);
  for (const bad of [{ planRevision: 'HEAD' }, { planBlobSha: 'HEAD' }, { replaceStale: false }, { rows: [] },
    { planId: 'other' }, { tasks: Array(501).fill(task) }, { tasks: [task, task] }, { tasks: null },
    ...[{ mealIndex: 2 }, { componentIndex: 9 }, { dishRef: 'other' }, { ingredientRef: 'garlic' }, { ingredientRef: '../other' },
      { ingredientRef: 'garlic', componentIndex: 2 }, { owner: 'chef' }, { quantity: { value: 0, unit: 'g' } },
      { rawText: '整套菜谱' }, { dishBlobSha: sha(source[DISH]) }, { form: 'dried' }].map(p => ({ tasks: [{ ...task, ...p }] })),
  ]) {
    const result = await save(env, { ...body, ...bad });
    assert.equal(result.status, 400, JSON.stringify([bad, result.body]).slice(0, 300));
  }
  for (const query of ['?x=1', '?revision=HEAD', '?revision=' + initial.revision + '&revision=' + initial.revision]) {
    assert.equal((await read(env, query)).status, 400);
  }
  assert.equal((await read(env, '?revision=' + 'a'.repeat(40))).status, 422);
  assert.equal((await call(worker, env, 'GET', '/prep-boards/unknown', { headers: bearer('admin') })).status, 404);
  assert.equal(repo.writeCalls().length, 0);
});

for (const path of [MENU, DISH, ONION]) {
  test('来源文件换版时整份分工失效，拒绝旧页和默默覆盖，重读确认才能保存 ' + path, async () => {
    const { env, repo, initial } = setup();
    const before = await saved(env, initial, all);
    const original = repo.fileText(BOARD);
    const files = { ...source, [BOARD]: original, [path]: source[path] + '\n' };
    const revision = repo.commit(files);
    const stale = (await read(env)).body;
    assert.deepEqual(stale, { ok: true, revision, blobSha: before.blobSha, planBlobSha: sha(files[MENU]), tasks: [], stale: true });
    assert.equal((await save(env, { ...change(before), replaceStale: true }, match(before))).status, 409);
    assert.equal((await save(env, change(stale), match(before))).status, 409);
    assert.equal(repo.fileText(BOARD), original);
    const replaced = await save(env, { ...change(stale), replaceStale: true }, match(before));
    assert.equal(replaced.status, 200, replaced.text);
    assert.deepEqual((await read(env)).body.tasks, [task]);
    assert.equal(replaced.body.stale, false);
  });
}

test('首次提交也核对菜谱和食材版本。不能拼接旧底稿与新分工的条件头', async () => {
  const { env, repo, initial } = setup();
  const files = { ...source, [ONION]: source[ONION] + '\n' };
  const revision = repo.commit(files);
  assert.equal((await save(env, change(initial))).status, 409);
  const current = { ...initial, revision };
  const first = await saved(env, current);
  assert.equal((await save(env, change(current, []), match(first))).status, 409);
  const next = await save(env, change(first, [garlic]), match(first));
  assert.equal(next.status, 200, next.text);
  assert.equal((await save(env, change(first, []), match(first))).status, 409);
  assert.equal((await save(env, change(first, []), match(next.body))).status, 409);
  assert.deepEqual((await read(env)).body.tasks, [garlic]);
});

test('分支竞争重试重新校验全部行。只变无关资料时保留对方提交，来源换版时拒绝', async () => {
  for (const path of [GARLIC, ONION, DISH, MENU]) {
    const { env, repo, initial } = setup();
    const gh = env.LOCAL_REPOSITORY;
    const update = gh.updateRef.bind(gh);
    let attempt = 0;
    gh.updateRef = async commit => {
      if (attempt++ > 0) return update(commit);
      repo.commit({ ...source, [path]: source[path] + '\n' });
      return false;
    };
    const result = await save(env, change(initial));
    assert.equal(result.status, path === GARLIC ? 200 : 409, path + result.text);
    assert.equal(repo.fileText(path), source[path] + '\n');
    assert.equal(repo.fileText(BOARD) === null, path !== GARLIC);
    assert.equal(attempt, path === GARLIC ? 2 : 1);
  }
});

test('保存第一项不会悄悄把旧页面上还没选过的食材升级到新版', async () => {
  const { env, repo, initial } = setup();
  // The other tab edits another ingredient before the first save. The current item is unaffected.
  repo.commit({ ...source, [GARLIC]: JSON.stringify(ingredient('姜')) });
  const first = await saved(env, initial);
  const original = { sourceRevision:initial.revision };
  const update = { ...task, action:'dice' };
  const result = await save(env, { ...change(first, [update]), ...original }, match(first));
  assert.equal(result.status,200,result.text);
  const second=result.body;
  // Board version advanced. The source of the page is still the same original version.
  const next = change(second,[update,garlic]);
  assert.equal((await save(env,{...next,...original},match(second))).status,409);
  assert.deepEqual((await read(env)).body.tasks,[update]);
  assert.equal((await save(env,next,match(second))).status,200);
});

test('a valid old task no longer eligible for advance prep must be suspended and explicitly replaceable',async()=>{
  const old=structuredClone(dish);
  old.components[0].originalPreparation={zh:'焯软后卷起剪段'};
  const dishText=JSON.stringify(old);
  const row={task:{...task,action:'segments'},dishBlobSha:sha(dishText),ingredientBlobSha:sha(source[ONION])};
  const raw=JSON.stringify({prepVersion:'1',planId:'week',planBlobSha:sha(source[MENU]),rows:[row]});
  const {env}=setup({...source,[DISH]:dishText,[BOARD]:raw});
  const response=await read(env);
  assert.equal(response.status,200,response.text);
  const pending=response.body;
  assert.equal(pending.stale,true);
  assert.deepEqual(pending.tasks,[]);
  assert.equal((await save(env,change(pending,[]),match(pending))).status,409);
  const keep=await save(env,{...change(pending,[row.task]),replaceStale:true},match(pending));
  assert(![200,201].includes(keep.status));
  const cleared=await save(env,{...change(pending,[]),replaceStale:true},match(pending));
  assert.equal(cleared.status,200,cleared.text);
  assert.equal((await read(env)).body.stale,false);
});

test('拒绝损坏、错计划和引用错位的已存分工，不允许覆盖坏文件', async () => {
  const row = { task, dishBlobSha: sha(source[DISH]), ingredientBlobSha: sha(source[ONION]) };
  const board = { prepVersion: '1', planId: 'week', planBlobSha: sha(source[MENU]), rows: [row] };
  for (const raw of ['{', JSON.stringify({ ...board, planId: 'wrong' }), JSON.stringify({ ...board, rows: [row, row] }),
    JSON.stringify({ ...board, rows: [{ ...row, task: { ...task, componentIndex: 2 } }] })]) {
    const { env, repo, initial } = setup({ ...source, [BOARD]: raw });
    assert.equal((await read(env)).status, 422);
    assert.equal((await save(env, { ...change(initial), replaceStale: true }, { 'If-Match': sha(raw) })).status, 422);
    assert.equal(repo.writeCalls().length, 0);
  }
});

test('过期确认只用于当前仍然过期的底稿。即使删除旧行也核对旧依赖，同步其他人的修改', async () => {
  const { env, repo, initial } = setup();
  const first = await saved(env, initial, all);
  const clear = view => save(env, { ...change(view, []), replaceStale: true }, match(view));
  assert.equal((await clear(first)).status, 409);
  const files = { ...source, [BOARD]: repo.fileText(BOARD), [GARLIC]: source[GARLIC] + '\n' };
  repo.commit(files);
  const stale = (await read(env)).body;
  assert.equal(stale.stale, true);
  delete files[GARLIC];
  repo.commit(files);
  assert.equal((await clear(stale)).status, 409);
  const reread = (await read(env)).body;
  assert.equal(reread.stale, true);
  assert.deepEqual(reread.tasks, []);
  assert.equal((await clear(reread)).status, 200);
  assert.equal((await read(env)).body.stale, false);
});

test('500 行切配写入可重开，同版菜谱、食材只读一次', async () => {
  const meals = Array(500).fill(plan.meals[0]);
  const tasks = meals.map((_, mealIndex) => ({ ...task, mealIndex }));
  const { env, repo, initial } = setup({ ...source, [MENU]: JSON.stringify({ ...plan, meals }) });
  const first = await saved(env, initial, tasks);
  assert.equal(first.tasks.length, 500);
  repo.calls.length = 0;
  const view = (await read(env)).body;
  assert.deepEqual(view.tasks, tasks);
  assert.equal(repo.calls.filter(c => c.path.includes('/git/blobs/')).length, 4, '分工、计划、菜谱、食材各一次');
  assert.equal((await save(env, change(view, []), match(view))).status, 200);
});

test('历史分支漂移或文件不是普通数据文件时拒绝读取和写入', async () => {
  const { env, repo, initial } = setup();
  const abandoned = repo.commit({ ...source, 'other.txt': '分叉' });
  repo.head = initial.revision;
  repo.commit({ ...source, 'other.txt': '主线' });
  assert.equal((await read(env, '?revision=' + abandoned)).status, 422);
  assert.equal((await save(env, change({ ...initial, revision: abandoned }))).status, 422);
  const gh = env.LOCAL_REPOSITORY;
  const getTree = gh.getTree.bind(gh);
  gh.getTree = async (...args) => (await getTree(...args)).map(row => row.path === MENU ? { ...row, mode: '120000' } : row);
  assert.equal((await read(env)).status, 422);
  assert.equal((await save(env, change(initial))).status, 422);
  assert.equal(repo.writeCalls().length, 0);
});
