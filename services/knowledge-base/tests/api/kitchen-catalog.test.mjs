import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../apps/api/app.mjs';
import { rowFingerprint, dishFingerprint, identityKey } from '../../apps/api/kitchen-locator.mjs';

const library = JSON.parse(readFileSync(new URL('../fixtures/kitchen-catalog/synthetic-library.json', import.meta.url), 'utf8'));
const GENERATOR = { name: 'kitchen-classify', version: '1', model: 'engineering-fixture', instructions: '0'.repeat(64) };

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-kitchen-'));
  let app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { get app() { return app; }, async reopen() { await app.close(); app = await buildApp({ dataDir }); } };
}
const call = (app, method, path, payload, headers = {}) => app.inject({ method, url: `/api/v1${path}`,
  headers: { host: '127.0.0.1:4390', ...(method === 'GET' ? {} : { 'x-kb-client': 'agent', 'idempotency-key': randomUUID() }), ...headers },
  ...(payload === undefined ? {} : { payload }) });
async function ok(response, status = 200) { assert.equal(response.statusCode, status, response.body); return response.json(); }

const row = (zh, extra = {}) => ({ id: randomUUID(), name: { zh }, amount: { kind: 'unknown' }, ...extra });
const text = (zh, raw) => ({ kind: 'text', raw: raw ?? zh });
// The failing example from Terry's screenshot 2: every row of a saved dish shows "未分类".
const beefDish = () => ({ title: { zh: '工程夹具·烧椒豆花牛肉' }, ingredients: [
  row('牛里脊', { preparation: { zh: '画面中为薄片/条片' } }),
  row('白胡椒粉', { amount: text('来点') }),
  row('生姜', { amount: text('一块'), preparation: { zh: '拍碎，在水中抓取姜汁' } }),
  row('水', { amount: text('汤汁用半碗') }),
], steps: [{ id: randomUUID(), text: { zh: '牛肉加白胡椒粉抓匀，倒入姜水。' } }] });
const chickenDish = () => ({ title: { zh: '工程夹具·三种鸡肉' }, ingredients: [
  row('鸡胸'), row('带骨鸡腿'), row('鸡肉'), row('白胡椒粉', { amount: text('少许') }),
  row('姜丝', { preparation: { zh: '切细丝同炒，成菜可见' } }),
], steps: [{ id: randomUUID(), text: { zh: '鸡肉分别处理后同炒。' } }] });

async function saved(app, recipe) {
  const body = await ok(await call(app, 'POST', '/recipes', recipe, { 'x-kb-client': 'web' }), 201);
  return body;
}
const identified = (category, base, standard, extra = {}) => ({ status: 'identified', category, base, standardName: { zh: standard }, basis: `原文写作 ${standard}`, ...extra });
const undetermined = reason => ({ status: 'undetermined', reason });
function rowResult(recipe, name, role, identity) {
  const target = recipe.ingredients.find(r => r.name.zh === name);
  return { rowId: target.id, fingerprint: rowFingerprint(recipe, target), role, roleBasis: `${name} 在本菜中的用途`, identity };
}
const dish = (recipe, course, composition) => ({ fingerprint: dishFingerprint(recipe), course, composition, basis: '按菜名与主料判断' });
const batch = items => ({ batchVersion: '1', generator: GENERATOR, items });
const recipeItem = (detail, extra) => ({ subject: { kind: 'recipe', recipeId: detail.id, version: detail.version }, ...extra });

function beefBatch(detail) {
  const r = detail.recipe;
  return batch([recipeItem(detail, { dish: dish(r, 'main', 'meat'), rows: [
    rowResult(r, '牛里脊', 'main', identified('meat', '牛肉', '牛里脊', { part: '里脊' })),
    rowResult(r, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' })),
    rowResult(r, '生姜', 'seasoning', identified('vegetable', '姜', '生姜')),
    rowResult(r, '水', 'unspecified', undetermined('水不作为采购食材，原文未定量')),
  ] })]);
}

const OPERATOR = '工程测试·师傅（非真实）';
// A chef or admin adopts the previewed proposals (ADR-0013 §6): every non-conflicting group with its digest.
async function adopt(app, pick = () => true, key = randomUUID()) {
  const preview = await ok(await call(app, 'GET', '/kitchen/proposals'));
  const groups = preview.groups.filter(group => !group.conflict && pick(group)).map(({ key: k, digest }) => ({ key: k, digest }));
  const body = { groups, operator: OPERATOR };
  const response = await call(app, 'POST', '/kitchen/adoptions', body, { 'x-kb-client': 'web', 'idempotency-key': key });
  return { preview, body, response, receipt: response.statusCode < 300 ? response.json() : null };
}
const statuses = async (app, recipeId) => Object.fromEntries((await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items
  .find(item => item.subject.recipeId === recipeId).rows.map(r => [r.name.zh, r.ingredient]));

test('a saved dish stays 未分类 until a batch writes its roles; bindings wait for a person to adopt them', async t => {
  const f = await fixture(t);
  const first = await saved(f.app, beefDish());
  assert.ok(first.recipe.ingredients.every(r => r.role === undefined && r.ingredientId === undefined), 'precondition: the original problem');
  const pending = await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=pending'));
  const subject = pending.items.find(item => item.subject.kind === 'recipe' && item.subject.recipeId === first.id);
  assert.ok(subject, 'saved dish is queued');
  assert.deepEqual(subject.rows.map(r => r.fingerprint), first.recipe.ingredients.map(r => rowFingerprint(first.recipe, r)));
  assert.ok(subject.gaps.includes('dish.course') && subject.gaps.includes(`row:${first.recipe.ingredients[0].id}.role`));

  const receipt = await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(first)), 201);
  assert.equal(receipt.items[0].revision.version, 2);
  const current = await ok(await call(f.app, 'GET', `/recipes/${first.id}`));
  const byName = Object.fromEntries(current.recipe.ingredients.map(r => [r.name.zh, r]));
  assert.deepEqual(['牛里脊', '白胡椒粉', '生姜', '水'].map(n => byName[n].role), ['main', 'seasoning', 'seasoning', undefined], 'roles need no person');
  assert.ok(current.recipe.ingredients.every(r => r.ingredientId === undefined), 'a new mapping does not bind before it is adopted');
  const index = async () => (await ok(await call(f.app, 'GET', '/kitchen/ingredient-index'))).items.find(item => item.id === first.id);
  assert.deepEqual((await index()).ingredients, current.recipe.ingredients.map(({ name }) =>
    ({ name, state: name.zh === '水' ? 'undetermined' : 'proposed' })));
  const before = await statuses(f.app, first.id);
  assert.deepEqual([before['牛里脊'].status, before['牛里脊'].proposal.standardName, before['水'].status], ['proposed', '牛里脊', 'unknown']);
  assert.deepEqual(current.recipe.ingredients.map(r => [r.name, r.amount, r.preparation]), first.recipe.ingredients.map(r => [r.name, r.amount, r.preparation]), 'original words untouched');
  assert.ok((await ok(await call(f.app, 'GET', `/recipes/${first.id}/revisions/1`))).recipe.ingredients.every(r => r.role === undefined), 'v1 stays as saved');

  const key = randomUUID();
  const { preview, body: adoptionBody, receipt: adoption } = await adopt(f.app, () => true, key);
  assert.deepEqual(preview.groups.map(g => g.standardName).sort(), ['牛里脊', '生姜', '白胡椒粉'].sort());
  assert.deepEqual(preview.groups.find(g => g.standardName === '白胡椒粉').mergeEffect, { beforeLines: 1, afterLines: 1, standardName: '白胡椒粉' });
  assert.deepEqual([adoption.operator, adoption.created.length, adoption.revisions[0].version], [OPERATOR, 3, 3]);
  const bound = await ok(await call(f.app, 'GET', `/recipes/${first.id}`));
  const ids = Object.fromEntries(bound.recipe.ingredients.map(r => [r.name.zh, r.ingredientId]));
  assert.ok(ids['牛里脊'] && ids['白胡椒粉'] && ids['生姜'] && ids['水'] === undefined);
  assert.deepEqual((await index()).ingredients, bound.recipe.ingredients.map(({ name }) =>
    name.zh === '水' ? { name, state: 'undetermined' } : { name, state: 'bound', standard: name }));
  const pepper = await ok(await call(f.app, 'GET', `/ingredients/${ids['白胡椒粉']}`));
  assert.deepEqual([pepper.ingredient.name, pepper.ingredient.role, pepper.ingredient.qty], [{ zh: '白胡椒粉' }, undefined, undefined], 'role is per dish, never on the shared record');

  const replay = await call(f.app, 'POST', '/kitchen/batches', beefBatch(first));
  assert.deepEqual([replay.statusCode, replay.headers['idempotency-replayed']], [200, 'true']);
  const again = await call(f.app, 'POST', '/kitchen/adoptions', adoptionBody, { 'x-kb-client': 'web', 'idempotency-key': key });
  assert.deepEqual([again.statusCode, again.headers['idempotency-replayed'], again.json().adoptionId], [201, 'true', adoption.adoptionId], 'the same request replays its receipt');
  assert.equal((await ok(await call(f.app, 'GET', '/kitchen/registry'))).items.length, 3, 'no duplicate records');
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${first.id}`))).version, 3);
  const catalog = await ok(await call(f.app, 'GET', '/kitchen/catalog'));
  assert.deepEqual(catalog.items.map(i => [i.recipeId, i.version, i.course, i.composition]), [[first.id, 3, 'main', 'meat']]);
  await f.reopen();
  assert.equal((await ok(await call(f.app, 'GET', '/kitchen/catalog'))).items[0].course, 'main');
});

test('two dishes with one identity stay apart until adopted, then share one record; chicken parts never merge', async t => {
  const f = await fixture(t);
  const beefRecipe = beefDish(), chickenRecipe = chickenDish();
  beefRecipe.ingredients[2].prepCut = { action: 'crush', stage: 'chef-only' };
  chickenRecipe.ingredients[4].prepCut = { action: 'fine-shred', sizeMm: 1.5 };
  const beef = await saved(f.app, beefRecipe);
  await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(beef)), 201);
  const chicken = await saved(f.app, chickenRecipe);
  const r = chicken.recipe;
  const receipt = await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(chicken, { dish: dish(r, 'main', 'meat'), rows: [
    rowResult(r, '鸡胸', 'main', identified('poultry', '鸡', '鸡胸肉', { part: '鸡胸' })),
    rowResult(r, '带骨鸡腿', 'main', identified('poultry', '鸡', '带骨鸡腿', { part: '带骨鸡腿' })),
    rowResult(r, '鸡肉', 'main', identified('poultry', '鸡', '鸡肉', {})),
    rowResult(r, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' })),
    rowResult(r, '姜丝', 'main', identified('vegetable', '姜', '生姜')),
  ] })])), 201);
  assert.equal(receipt.items[0].rows.find(x => x.rowId === r.ingredients[2].id).binding, 'part-unknown');
  for (const id of [beef.id, chicken.id]) assert.ok((await ok(await call(f.app, 'GET', `/recipes/${id}`))).recipe.ingredients.every(x => !x.ingredientId), 'listed separately before adoption');
  const groups = Object.fromEntries((await ok(await call(f.app, 'GET', '/kitchen/proposals'))).groups.map(g => [g.standardName, g]));
  assert.deepEqual([groups['白胡椒粉'].dishes, groups['白胡椒粉'].mergeEffect.beforeLines, groups['白胡椒粉'].mergeEffect.afterLines], [2, 2, 1]);
  assert.deepEqual(groups['生姜'].rows.map(x => x.name.zh).sort(), ['姜丝', '生姜'].sort());
  assert.ok(groups['鸡胸肉'] && groups['带骨鸡腿'] && !groups['鸡肉'], 'part-unknown chicken is not even proposed');
  // Rows whose identity is unclear are listed apart for people, never merged (Astra's design 003e519).
  const unclear = (await ok(await call(f.app, 'GET', '/kitchen/proposals'))).undetermined;
  assert.deepEqual(unclear.rows.map(x => [x.name.zh, x.reason]).sort(), [['水', 'undetermined'], ['鸡肉', 'part-unknown']].sort());

  await adopt(f.app);
  const ids = Object.fromEntries((await ok(await call(f.app, 'GET', `/recipes/${chicken.id}`))).recipe.ingredients.map(x => [x.name.zh, x]));
  const beefRows = Object.fromEntries((await ok(await call(f.app, 'GET', `/recipes/${beef.id}`))).recipe.ingredients.map(x => [x.name.zh, x]));
  assert.equal(ids['白胡椒粉'].ingredientId, beefRows['白胡椒粉'].ingredientId, 'shared seasoning is one record');
  assert.equal(ids['姜丝'].ingredientId, beefRows['生姜'].ingredientId, 'synonym bound to the same ginger');
  assert.deepEqual([ids['姜丝'].role, beefRows['生姜'].role], ['main', 'seasoning'], 'ginger keeps its own role in each dish');
  assert.deepEqual(ids['姜丝'].prepCut, chickenRecipe.ingredients[4].prepCut);
  assert.deepEqual(beefRows['生姜'].prepCut, beefRecipe.ingredients[2].prepCut);
  assert.ok(ids['鸡胸'].ingredientId && ids['带骨鸡腿'].ingredientId && ids['鸡胸'].ingredientId !== ids['带骨鸡腿'].ingredientId);
  assert.equal(ids['鸡肉'].ingredientId, undefined, 'part-unknown chicken keeps its row identity');
  assert.deepEqual((await ok(await call(f.app, 'GET', `/ingredients/${ids['姜丝'].ingredientId}`))).ingredient.aliases, ['姜丝']);
  const registry = await ok(await call(f.app, 'GET', '/kitchen/registry'));
  assert.equal(registry.items.length, 5);
  assert.ok(registry.items.every(item => item.identity.key === identityKey(item.identity.attributes)));

  // An adopted rule binds later rows by itself; a different identity claiming its name is a conflict, not a merge.
  const later = await saved(f.app, { title: { zh: '工程夹具·胡椒汤' }, ingredients: [row('白胡椒粉', { prepCut: { action: 'whole', stage: 'chef-only' } })], steps: [{ id: randomUUID(), text: { zh: '煮汤' } }] });
  const reused = await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(later, { rows: [
    rowResult(later.recipe, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' })) ] })])), 201);
  assert.deepEqual([reused.items[0].rows[0].binding, reused.items[0].rows[0].ingredientId], ['bound', ids['白胡椒粉'].ingredientId]);
  assert.deepEqual((await ok(await call(f.app, 'GET', `/recipes/${later.id}`))).recipe.ingredients[0].prepCut, later.recipe.ingredients[0].prepCut);
  const third = await saved(f.app, { title: { zh: '工程夹具·姜粉饮' }, ingredients: [row('姜粉')], steps: [{ id: randomUUID(), text: { zh: '冲饮' } }] });
  const clash = await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(third, { rows: [
    rowResult(third.recipe, '姜粉', 'main', identified('spice', '姜', '生姜', { form: '粉' })) ] })])), 201);
  assert.equal(clash.items[0].rows[0].binding, 'name-conflict');
  const conflicted = (await statuses(f.app, third.id))['姜粉'];
  assert.deepEqual([conflicted.status, conflicted.reason, conflicted.proposed, conflicted.conflictWith], ['unknown', 'name-conflict', '生姜', [ids['姜丝'].ingredientId]]);
});

test('a person unbinding one row keeps it unbound through new cuts and late batches; restoring auto lets the rule bind again', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, beefDish());
  const b = await saved(f.app, { title: { zh: '工程夹具·胡椒豆腐' }, ingredients: [row('豆腐'), row('白胡椒粉', { amount: text('少许') })], steps: [{ id: randomUUID(), text: { zh: '豆腐煎香撒胡椒。' } }] });
  const tofuBatch = detail => batch([recipeItem(detail, { rows: [rowResult(detail.recipe, '豆腐', 'main', identified('soy', '豆腐', '豆腐')),
    rowResult(detail.recipe, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' }))] })]);
  await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(a)), 201);
  await ok(await call(f.app, 'POST', '/kitchen/batches', tofuBatch(await ok(await call(f.app, 'GET', `/recipes/${b.id}`)))), 201);
  await adopt(f.app);
  const pepperOf = async id => (await ok(await call(f.app, 'GET', `/recipes/${id}`))).recipe.ingredients.find(x => x.name.zh === '白胡椒粉');
  const pepper = (await pepperOf(a.id)).ingredientId;
  assert.equal((await pepperOf(b.id)).ingredientId, pepper);

  // 详情 → 对应的标准食材 → 不绑定: a normal save without the binding is this person's decision for this row only.
  const unbind = async detail => ok(await call(f.app, 'PUT', `/recipes/${b.id}`, (recipe => { delete recipe.ingredients[1].ingredientId; return recipe; })(structuredClone(detail.recipe)),
    { 'x-kb-client': 'web', 'if-match': `"v${detail.version}"` }));
  let current = await unbind(await ok(await call(f.app, 'GET', `/recipes/${b.id}`)));
  assert.deepEqual([(await statuses(f.app, b.id))['白胡椒粉'].status, (await statuses(f.app, b.id))['白胡椒粉'].value, (await statuses(f.app, b.id))['白胡椒粉'].decision], ['human', null, 'unbind']);
  current = await ok(await call(f.app, 'PUT', `/recipes/${b.id}`, (recipe => { recipe.ingredients[1].preparation = { zh: '现磨' }; return recipe; })(structuredClone(current.recipe)),
    { 'x-kb-client': 'web', 'if-match': `"v${current.version}"` }));
  const late = await ok(await call(f.app, 'POST', '/kitchen/batches', tofuBatch(current)), 201);
  assert.equal(late.items[0].rows[1].binding, 'human', 'a rerun or late result does not bind it back');
  assert.equal((await pepperOf(b.id)).ingredientId, undefined);
  assert.equal((await pepperOf(a.id)).ingredientId, pepper, 'the other dish keeps its binding');

  const restore = (headers, version) => call(f.app, 'POST', `/recipes/${b.id}/ingredient-decisions`, { rowId: current.recipe.ingredients[1].id }, { 'if-match': `"v${version}"`, ...headers });
  assert.equal((await restore({ 'x-kb-client': 'agent' }, current.version)).statusCode, 403, 'only people restore automatic matching');
  assert.equal((await restore({ 'x-kb-client': 'web' }, current.version - 1)).statusCode, 409);
  const restored = await ok(await restore({ 'x-kb-client': 'web' }, current.version));
  assert.deepEqual([restored.version, restored.ingredientId], [current.version + 1, pepper], 'the adopted rule applies again at once');
  assert.equal((await pepperOf(b.id)).ingredientId, pepper);
  assert.notEqual((await statuses(f.app, b.id))['白胡椒粉'].status, 'human', 'the row is automatic again');

  // A preview that no longer matches what is proposed cannot be adopted.
  const c = await saved(f.app, { title: { zh: '工程夹具·蚝油生菜' }, ingredients: [row('生菜'), row('蚝油')], steps: [{ id: randomUUID(), text: { zh: '生菜焯水淋蚝油。' } }] });
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(c, { rows: [rowResult(c.recipe, '生菜', 'main', identified('vegetable', '生菜', '生菜')),
    rowResult(c.recipe, '蚝油', 'seasoning', identified('sauce', '蚝油', '蚝油'))] })])), 201);
  const preview = await ok(await call(f.app, 'GET', '/kitchen/proposals'));
  const saved2 = await ok(await call(f.app, 'GET', `/recipes/${c.id}`));
  await ok(await call(f.app, 'PUT', `/recipes/${c.id}`, (recipe => { recipe.ingredients[1].preparation = { zh: '少许' }; return recipe; })(structuredClone(saved2.recipe)), { 'x-kb-client': 'web', 'if-match': `"v${saved2.version}"` }));
  const stale = await call(f.app, 'POST', '/kitchen/adoptions', { groups: preview.groups.map(({ key, digest }) => ({ key, digest })), operator: OPERATOR }, { 'x-kb-client': 'web' });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(stale.json().error.code, 'PREVIEW_CHANGED');
  assert.equal((await call(f.app, 'POST', '/kitchen/adoptions', { groups: [], operator: OPERATOR }, { 'x-kb-client': 'agent' })).statusCode, 403, 'AI cannot adopt its own mappings');
});

test('people keep their values and stale fingerprints are refused', async t => {
  const f = await fixture(t);
  const recipe = beefDish();
  recipe.ingredients[1].role = 'main';
  const first = await saved(f.app, recipe);
  const set = await call(f.app, 'PUT', `/recipes/${first.id}/classification`, { course: 'soup', note: '师傅定为汤' }, { 'x-kb-client': 'web', 'if-match': '"v1"' });
  assert.equal(set.statusCode, 200, set.body);
  // The dish changes after the job collected it. The answer no longer speaks for it, for the dish and row by row alike: the
  // other rows were judged next to 生姜, not 老姜 (Sol's review and Astra's check of 9b8d138). Before, the rows that did not
  // change still applied. A person's values stay either way.
  const edited = structuredClone(first.recipe);
  edited.ingredients[2].name = { zh: '老姜' };
  const second = await ok(await call(f.app, 'PUT', `/recipes/${first.id}`, edited, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
  const receipt = await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(first)), 201);
  const rows = Object.fromEntries(receipt.items[0].rows.map(x => [first.recipe.ingredients.find(y => y.id === x.rowId).name.zh, x]));
  assert.deepEqual(Object.values(rows).map(x => [x.role, x.binding]), Array(4).fill(['stale', 'stale']), 'nothing the late answer says about a row is applied');
  assert.equal(receipt.items[0].dish.course, 'stale', 'an answer on an outdated basis is not recorded; the person\'s class stays in force');
  const current = await ok(await call(f.app, 'GET', `/recipes/${first.id}`));
  assert.equal(current.version, second.version, 'nothing is written');
  const names = Object.fromEntries(current.recipe.ingredients.map(x => [x.name.zh, x]));
  assert.equal(names['白胡椒粉'].role, 'main', 'a person\'s role is never overwritten');
  assert.equal(names['老姜'].role, undefined);
  assert.equal(names['牛里脊'].role, undefined, 'judged next to another row: waits for the job');
  assert.equal(receipt.items[0].dish.composition, 'stale', 'renaming a row changes what the dish class depends on');
  const one = await ok(await call(f.app, 'GET', `/recipes/${first.id}/classification`));
  assert.deepEqual([one.course, one.classification.course.origin], ['soup', 'human']);
  assert.deepEqual([one.composition, one.classification.composition.status], [null, 'missing']);
  const queued = await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=pending'));
  assert.ok(queued.items[0].gaps.includes(`row:${edited.ingredients[2].id}.role`), 'stale row is queued again');
  assert.ok(queued.items[0].gaps.includes(`row:${edited.ingredients[0].id}.role`), 'and so is a row the late answer spoke about');
  assert.equal((await call(f.app, 'PUT', `/recipes/${first.id}/classification`, { course: 'side' }, { 'x-kb-client': 'web', 'if-match': '"v1"' })).statusCode, 409);
});

test('a candidate keeps its original document; results apply when it is saved', async t => {
  const f = await fixture(t);
  const source = { folder: '吃的', claimedCount: 1, rows: [{ index: '1', folder: '吃的', kind: 'note', content_id: '7000000000000000105',
    url: 'https://www.douyin.com/note/7000000000000000105', author: '工程夹具', card_alt: '牛肉', display_text: '牛肉' }] };
  await ok(await call(f.app, 'POST', '/favorites/import/apply', source), 201);
  const item = (await ok(await call(f.app, 'GET', '/favorites/items'))).items[0];
  const words = '牛里脊切片，加白胡椒粉抓匀。';
  const capture = await ok(await call(f.app, 'POST', `/favorites/items/${item.id}/captures`, { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: item.url, text: words, segments: [{ kind: 'post_text', locator: '正文', text: words }] } }), 201);
  const recipe = { title: { zh: '工程夹具·胡椒牛肉' }, ingredients: [row('牛里脊'), row('白胡椒粉')], steps: [{ id: randomUUID(), text: { zh: words } }] };
  const quote = { locator: '正文', quote: words };
  const candidate = await ok(await call(f.app, 'POST', `/favorites/items/${item.id}/candidates`, { captureId: capture.id, recipe,
    fieldEvidence: { title: { locator: '正文', quote: '牛里脊' }, ingredients: [quote, quote], steps: [quote] }, imageCandidates: [] }), 201);
  const pending = await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=pending'));
  const subject = pending.items.find(x => x.subject.kind === 'candidate');
  assert.deepEqual(subject.subject, { kind: 'candidate', candidateId: candidate.id, digest: subject.subject.digest });
  const r = candidate.recipe;
  const receipt = await ok(await call(f.app, 'POST', '/kitchen/batches', batch([{ subject: subject.subject, dish: dish(r, 'main', 'meat'), rows: [
    rowResult(r, '牛里脊', 'main', identified('meat', '牛肉', '牛里脊', { part: '里脊' })),
    rowResult(r, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' })) ] }])), 201);
  assert.deepEqual(receipt.items[0].rows.map(x => x.role), ['recorded', 'recorded']);
  const unchanged = await ok(await call(f.app, 'GET', `/favorites/candidates/${candidate.id}`));
  assert.deepEqual(unchanged.recipe, candidate.recipe, 'candidate document is the original');
  // The preview shows each row's use as judged for this dish, not the candidate's unchanged 'unspecified' original.
  const preview = await ok(await call(f.app, 'GET', '/kitchen/proposals'));
  assert.deepEqual(preview.groups.flatMap(group => group.rows).map(x => [x.name.zh, x.role]).sort(), [['牛里脊', 'main'], ['白胡椒粉', 'seasoning']].sort());

  const adoption = await adopt(f.app);
  assert.equal(adoption.receipt.applied.length, 2, 'adopted while still a candidate');
  const approved = await ok(await call(f.app, 'POST', `/favorites/candidates/${candidate.id}/review`, { decision: 'approve', reviewer: '工程测试', note: '' }, { 'x-kb-client': 'web' }));
  assert.equal(approved.recipeVersion, 1);
  const current = await ok(await call(f.app, 'GET', `/recipes/${approved.recipeId}`));
  assert.equal(current.version, 2, 'classification arrives as the next revision');
  assert.deepEqual(current.recipe.ingredients.map(x => x.role), ['main', 'seasoning']);
  assert.ok(current.recipe.ingredients.every(x => x.ingredientId));
  const v1 = await ok(await call(f.app, 'GET', `/recipes/${approved.recipeId}/revisions/1`));
  assert.deepEqual(v1.recipe.ingredients, candidate.recipe.ingredients, 'saved original equals the candidate');
  const catalog = await ok(await call(f.app, 'GET', '/kitchen/catalog'));
  assert.deepEqual(catalog.items.map(x => [x.recipeId, x.course, x.composition]), [[approved.recipeId, 'main', 'meat']]);
  assert.equal((await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=pending'))).items.length, 0);
});

test('batches never carry amounts; the catalog pages every saved dish class for weekly planning', async t => {
  const f = await fixture(t);
  const beef = await saved(f.app, beefDish());
  const bad = beefBatch(beef);
  bad.items[0].rows[0].qty = { value: '40', unit: 'g' };
  assert.equal((await call(f.app, 'POST', '/kitchen/batches', bad)).statusCode, 400);
  const human = await call(f.app, 'POST', '/kitchen/batches', beefBatch(beef), { 'x-kb-client': 'web' });
  assert.equal(human.statusCode, 403, 'AI batches come from the local agent, not the team gateway');

  const details = [];
  for (const entry of library.recipes) {
    details.push([entry, await saved(f.app, { title: entry.title, ingredients: entry.ingredients.map(name => row(name)), steps: [{ id: randomUUID(), text: { zh: '按常规做法烹制。' } }] })]);
  }
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch(details.slice(0, 30).map(([entry, detail]) => recipeItem(detail, { dish: dish(detail.recipe, entry.course, entry.composition) })))), 201);
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch(details.slice(30).map(([entry, detail]) => recipeItem(detail, { dish: dish(detail.recipe, entry.course, entry.composition) })))), 201);
  const items = [];
  let cursor = '';
  do {
    const page = await ok(await call(f.app, 'GET', `/kitchen/catalog?limit=10${cursor ? `&cursor=${cursor}` : ''}`));
    items.push(...page.items);
    cursor = page.nextCursor ?? '';
  } while (cursor);
  assert.equal(items.length, library.expectedCounts.recipes + 1);
  const ofLibrary = items.filter(x => x.recipeId !== beef.id);
  const count = field => ofLibrary.reduce((acc, x) => (x[field] ? { ...acc, [x[field]]: (acc[x[field]] ?? 0) + 1 } : acc), {});
  assert.deepEqual(count('course'), library.expectedCounts.course);
  assert.deepEqual(count('composition'), library.expectedCounts.composition);
  assert.equal(ofLibrary.filter(x => x.classification.course.status === 'unknown').length, library.expectedCounts.unknown);
  const report = await ok(await call(f.app, 'GET', '/kitchen/report'));
  assert.equal(report.denominators.subjects.recipe, library.expectedCounts.recipes + 1);
  assert.equal(report.coverage.dish.course.unknown, 1);
  assert.ok(report.pending.some(x => x.title.zh === '师傅私房小炒'));
});

// Sol's review of 27040f9, finding 5: a person's third write (main → side → main) answered 200 but was not stored,
// because a write with the same content was taken for the earlier one. A person's writes are their own requests.
test('each request from a person is its own write; only the same request key replays', async t => {
  const f = await fixture(t);
  const first = await saved(f.app, beefDish());
  const put = (body, key) => call(f.app, 'PUT', `/recipes/${first.id}/classification`, body, { 'x-kb-client': 'web', 'if-match': '"v1"', 'idempotency-key': key });
  const keys = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, course] of ['main', 'side', 'main'].entries()) assert.equal((await ok(await put({ course }, keys[index]))).course, course);
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${first.id}/classification`))).course, 'main', 'the third write is stored, not mistaken for the first');
  const batches = async () => (await ok(await call(f.app, 'GET', '/kitchen/report'))).batches;
  const before = await batches();
  assert.equal((await ok(await put({ course: 'main' }, keys[2]))).course, 'main');
  assert.equal(await batches(), before, 'a same-key replay writes nothing');
  assert.equal((await put({ course: 'soup' }, keys[2])).statusCode, 409, 'a reused key with other content is refused');
  // Restoring automatic matching twice on one version is two requests with two answers, never a server error.
  const rowId = first.recipe.ingredients[1].id;
  for (let i = 0; i < 2; i++) await ok(await call(f.app, 'POST', `/recipes/${first.id}/ingredient-decisions`, { rowId }, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
});

// Sol's review, finding 2: in one batch 葱 became an alias of 大葱 and the standard name of another record.
test('one adoption never makes a name both a standard name and an alias, nor an alias of two records', async t => {
  const f = await fixture(t);
  const steps = () => [{ id: randomUUID(), text: { zh: '拌匀。' } }];
  const d = await saved(f.app, { title: { zh: '工程夹具·三葱拌' }, ingredients: [row('大葱'), row('葱'), row('小葱'), row('香葱', { amount: text('一把') })], steps: steps() });
  const e = await saved(f.app, { title: { zh: '工程夹具·葱油面' }, ingredients: [row('葱')], steps: steps() });
  const veg = (base, standard) => identified('vegetable', base, standard);
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch([
    recipeItem(d, { rows: [rowResult(d.recipe, '大葱', 'main', veg('大葱', '大葱')), rowResult(d.recipe, '葱', 'main', veg('大葱', '大葱')),
      rowResult(d.recipe, '小葱', 'seasoning', veg('小葱', '小葱')), rowResult(d.recipe, '香葱', 'seasoning', veg('小葱', '小葱'))] }),
    recipeItem(e, { rows: [rowResult(e.recipe, '葱', 'seasoning', veg('葱', '葱'))] })])), 201);
  const preview = await ok(await call(f.app, 'GET', '/kitchen/proposals'));
  const byName = Object.fromEntries(preview.groups.map(group => [group.standardName, group]));
  // 大葱 first: its row named 葱 must not become an alias, because 葱 is the standard name adopted alongside it.
  const body = { groups: ['大葱', '葱', '小葱'].map(name => ({ key: byName[name].key, digest: byName[name].digest })), operator: OPERATOR };
  await ok(await call(f.app, 'POST', '/kitchen/adoptions', body, { 'x-kb-client': 'web' }), 201);
  const registry = (await ok(await call(f.app, 'GET', '/kitchen/registry'))).items;
  const uses = name => registry.filter(item => item.name.zh === name || item.aliases.includes(name)).length;
  assert.equal(uses('葱'), 1, '葱 is one record\'s standard name and nobody\'s alias');
  assert.deepEqual(registry.find(item => item.name.zh === '大葱').aliases, []);
  assert.deepEqual(registry.find(item => item.name.zh === '小葱').aliases, ['香葱']);

  // Two groups that both saw a row named 青葱: the alias is ambiguous, so neither record takes it.
  const g = await saved(f.app, { title: { zh: '工程夹具·双葱' }, ingredients: [row('青葱'), row('韭葱')], steps: steps() });
  const h = await saved(f.app, { title: { zh: '工程夹具·葱爆' }, ingredients: [row('青葱'), row('分葱')], steps: steps() });
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch([
    recipeItem(g, { rows: [rowResult(g.recipe, '青葱', 'main', veg('韭葱', '韭葱')), rowResult(g.recipe, '韭葱', 'main', veg('韭葱', '韭葱'))] }),
    recipeItem(h, { rows: [rowResult(h.recipe, '青葱', 'main', veg('分葱', '分葱')), rowResult(h.recipe, '分葱', 'main', veg('分葱', '分葱'))] })])), 201);
  // The same wording under two proposed identities is listed apart as a suspected synonym, never merged by name.
  const suspected = (await ok(await call(f.app, 'GET', '/kitchen/proposals'))).suspectedSynonyms;
  assert.deepEqual(suspected.find(x => x.name === '青葱')?.groups.map(g => g.standardName).sort(), ['分葱', '韭葱']);
  await adopt(f.app, group => ['韭葱', '分葱'].includes(group.standardName));
  const after = (await ok(await call(f.app, 'GET', '/kitchen/registry'))).items;
  assert.equal(after.filter(item => item.aliases.includes('青葱')).length, 0, 'an alias seen under two identities belongs to neither');
});

// bc59641: a row shows one of four states, and an explicit 不绑定 is a recorded decision, not just an empty ingredientId.
test('rows show 尚无判断, 已有建议, 已绑定 or 人工明确不绑定; an explicit 不绑定 keeps a proposal out of the merge', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, beefDish());
  const b = await saved(f.app, { title: { zh: '工程夹具·胡椒豆腐' }, ingredients: [row('豆腐'), row('白胡椒粉', { amount: text('少许') })], steps: [{ id: randomUUID(), text: { zh: '豆腐煎香撒胡椒。' } }] });
  const tofuBatch = detail => batch([recipeItem(detail, { rows: [rowResult(detail.recipe, '豆腐', 'main', identified('soy', '豆腐', '豆腐')),
    rowResult(detail.recipe, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' }))] })]);
  const states = async id => Object.fromEntries((await ok(await call(f.app, 'GET', `/recipes/${id}/classification`))).rows.map(r => [r.name.zh, r.binding]));
  const detail = async id => ok(await call(f.app, 'GET', `/recipes/${id}`));
  const decide = (id, body, version, client = 'web') => call(f.app, 'POST', `/recipes/${id}/ingredient-decisions`, body, { 'x-kb-client': client, 'if-match': `"v${version}"` });
  assert.deepEqual((await states(a.id))['生姜'], { state: 'none' }, '尚无判断');
  await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(a)), 201);
  await ok(await call(f.app, 'POST', '/kitchen/batches', tofuBatch(await detail(b.id))), 201);
  let rows = await states(a.id);
  assert.deepEqual([rows['生姜'].state, rows['生姜'].standardName], ['proposed', '生姜'], '已有建议');
  assert.deepEqual(rows['水'], { state: 'none', reason: 'undetermined' }, 'judged, but nothing to propose');

  // 不绑定 on a row that was never bound: nothing to remove, so no new revision, but the decision is kept with its note.
  let current = await detail(b.id);
  const pepperB = current.recipe.ingredients[1].id;
  assert.equal((await decide(b.id, { rowId: pepperB, decision: 'unbind' }, current.version, 'agent')).statusCode, 403, 'only people decide');
  assert.equal((await decide(b.id, { rowId: pepperB, decision: 'bind' }, current.version)).statusCode, 400, 'binding is chosen in the editor, not here');
  const decided = await ok(await decide(b.id, { rowId: pepperB, decision: 'unbind', note: '这道菜单独采购现磨胡椒（工程测试）' }, current.version));
  assert.deepEqual([decided.decision, decided.version], ['unbind', current.version]);
  assert.deepEqual((await states(b.id))['白胡椒粉'], { state: 'unbound', by: 'person' }, '人工明确不绑定');
  const pepperGroup = (await ok(await call(f.app, 'GET', '/kitchen/proposals'))).groups.find(group => group.standardName === '白胡椒粉');
  assert.deepEqual(pepperGroup.rows.map(r => r.rowId), [a.recipe.ingredients[1].id], 'the declined row is not in the merge preview');
  await adopt(f.app);
  rows = await states(a.id);
  assert.deepEqual([rows['白胡椒粉'].state, rows['白胡椒粉'].by, rows['白胡椒粉'].standardName], ['bound', 'rule', '白胡椒粉'], '已绑定');
  assert.equal((await detail(b.id)).recipe.ingredients[1].ingredientId, undefined, 'adopting the group leaves the declined row alone');
  const late = await ok(await call(f.app, 'POST', '/kitchen/batches', tofuBatch(await detail(b.id))), 201);
  assert.equal(late.items[0].rows.find(r => r.rowId === pepperB).binding, 'human', 'a late or rerun batch does not bind it');

  // 不绑定 on a bound row writes a new revision without the binding; restoring auto lets the adopted rule bind again.
  current = await detail(a.id);
  const ginger = current.recipe.ingredients.find(r => r.name.zh === '生姜');
  const unbound = await ok(await decide(a.id, { rowId: ginger.id, decision: 'unbind' }, current.version));
  assert.equal(unbound.version, current.version + 1);
  assert.equal((await detail(a.id)).recipe.ingredients.find(r => r.id === ginger.id).ingredientId, undefined);
  assert.deepEqual((await states(a.id))['生姜'], { state: 'unbound', by: 'person' });
  const restored = await ok(await decide(a.id, { rowId: ginger.id, decision: 'auto' }, unbound.version));
  assert.equal(restored.ingredientId, ginger.ingredientId);
  assert.deepEqual([(await states(a.id))['生姜'].state, (await states(a.id))['生姜'].by], ['bound', 'rule']);

  // A new explicit choice in the editor (a normal save) also lifts the protection and is the person's binding.
  current = await detail(b.id);
  const chosen = structuredClone(current.recipe);
  chosen.ingredients[1].ingredientId = rows['白胡椒粉'].ingredientId;
  await ok(await call(f.app, 'PUT', `/recipes/${b.id}`, chosen, { 'x-kb-client': 'web', 'if-match': `"v${current.version}"` }));
  assert.deepEqual([(await states(b.id))['白胡椒粉'].state, (await states(b.id))['白胡椒粉'].by], ['bound', 'person']);
});

// Astra's design (003e519, 整批采纳与版本核对) and Sol's review of d62bdb2 (finding 4): a group digest covers each row's
// exact subject (recipe and version, or candidate and digest), row id, fingerprint, and the batch and rule its
// proposal came from, all read from the same lineage-bound result.
test('a previewed group is refused once its dish changed version or its rule changed; a mixed request writes nothing', async t => {
  const f = await fixture(t);
  const dishOf = () => ({ title: { zh: '工程夹具·姜汁拍黄瓜' }, ingredients: [row('生姜'), row('黄瓜'), row('香醋')], steps: [{ id: randomUUID(), text: { zh: '拍黄瓜，淋姜汁和醋。' } }] });
  const one = await saved(f.app, dishOf());
  const batchFor = (detail, generator = GENERATOR) => ({ ...batch([recipeItem(detail, { rows: [
    rowResult(detail.recipe, '生姜', 'seasoning', identified('vegetable', '姜', '生姜')), rowResult(detail.recipe, '黄瓜', 'main', identified('vegetable', '黄瓜', '黄瓜')),
    rowResult(detail.recipe, '香醋', 'seasoning', identified('sauce', '香醋', '香醋'))] })]), generator });
  await ok(await call(f.app, 'POST', '/kitchen/batches', batchFor(one)), 201);
  const judged = (await ok(await call(f.app, 'GET', `/recipes/${one.id}`))).version;
  const v1 = await ok(await call(f.app, 'GET', '/kitchen/proposals'));
  const groupOf = (preview, name) => preview.groups.find(group => group.standardName === name);
  const adoptGroups = (groups, key = randomUUID()) => call(f.app, 'POST', '/kitchen/adoptions', { groups: groups.map(({ key: k, digest }) => ({ key: k, digest })), operator: OPERATOR }, { 'x-kb-client': 'web', 'idempotency-key': key });
  await ok(await adoptGroups([groupOf(v1, '生姜')]), 201);
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${one.id}`))).version, judged + 1, 'adopting 生姜 wrote a new version');
  const stale = await adoptGroups([groupOf(v1, '黄瓜')]);
  assert.equal(stale.statusCode, 409, stale.body);
  assert.deepEqual([stale.json().error.code, stale.json().error.details.keys], ['PREVIEW_CHANGED', [groupOf(v1, '黄瓜').key]]);
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${one.id}`))).version, judged + 1, 'no further version from the older preview');
  const v2 = await ok(await call(f.app, 'GET', '/kitchen/proposals'));
  assert.notEqual(groupOf(v2, '黄瓜').digest, groupOf(v1, '黄瓜').digest);

  // The same proposal from a newer rule (R1 → R2): the old preview no longer describes it.
  const r2 = { ...GENERATOR, version: '2', instructions: '1'.repeat(64) };
  await ok(await call(f.app, 'POST', '/kitchen/batches', batchFor(await ok(await call(f.app, 'GET', `/recipes/${one.id}`)), r2)), 201);
  const ruled = await ok(await call(f.app, 'GET', '/kitchen/proposals'));
  assert.notEqual(groupOf(ruled, '黄瓜').digest, groupOf(v2, '黄瓜').digest, 'a rule change alone changes the digest');
  assert.deepEqual(groupOf(ruled, '黄瓜').rules.map(rule => rule.version), ['2']);

  // One stale group in a request refuses the whole request: nothing is created for the fresh one either.
  const before = (await ok(await call(f.app, 'GET', '/kitchen/registry'))).items.length;
  const mixed = await adoptGroups([groupOf(ruled, '香醋'), groupOf(v2, '黄瓜')]);
  assert.equal(mixed.statusCode, 409);
  assert.deepEqual(mixed.json().error.details.keys, [groupOf(v2, '黄瓜').key]);
  assert.equal((await ok(await call(f.app, 'GET', '/kitchen/registry'))).items.length, before);
  // Refreshed and confirmed: v3. More than 200 groups in one request is refused before anything is read.
  await ok(await adoptGroups([groupOf(ruled, '黄瓜'), groupOf(ruled, '香醋')]), 201);
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${one.id}`))).version, judged + 2, 'refreshed and confirmed: one more version');
  const tooMany = Array.from({ length: 201 }, (_, i) => ({ key: `base=x${i}|part=|form=|variety=`, digest: 'a'.repeat(64) }));
  assert.equal((await adoptGroups(tooMany)).statusCode, 400);
});

// Sol's review of d62bdb2 (finding 5): 恢复自动匹配 on a row a person had bound by hand kept the hand-picked standard
// (state went from person to existing). Back to automatic matching means: the adopted rule's binding if one still
// applies, otherwise no binding, with the row's proposal visible again.
test('恢复自动匹配 on a row bound by hand goes back to the adopted rule, or to no binding without one', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, beefDish());
  await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(a)), 201);
  await adopt(f.app, group => group.standardName === '生姜');
  const manual = await ok(await call(f.app, 'POST', '/ingredients', { name: { zh: '老姜（工程夹具）' } }, { 'x-kb-client': 'web' }), 201);
  const states = async () => Object.fromEntries((await ok(await call(f.app, 'GET', `/recipes/${a.id}/classification`))).rows.map(r => [r.name.zh, r.binding]));
  const rule = (await states())['生姜'].ingredientId;
  let current = await ok(await call(f.app, 'GET', `/recipes/${a.id}`));
  const byHand = structuredClone(current.recipe);
  for (const name of ['生姜', '白胡椒粉']) byHand.ingredients.find(r => r.name.zh === name).ingredientId = manual.id;
  current = await ok(await call(f.app, 'PUT', `/recipes/${a.id}`, byHand, { 'x-kb-client': 'web', 'if-match': `"v${current.version}"` }));
  assert.deepEqual([(await states())['生姜'].by, (await states())['白胡椒粉'].by], ['person', 'person']);
  const restore = async name => ok(await call(f.app, 'POST', `/recipes/${a.id}/ingredient-decisions`, { rowId: current.recipe.ingredients.find(r => r.name.zh === name).id, decision: 'auto' },
    { 'x-kb-client': 'web', 'if-match': `"v${(await ok(await call(f.app, 'GET', `/recipes/${a.id}`))).version}"` }));
  const ginger = await restore('生姜');
  assert.equal(ginger.ingredientId, rule, 'the adopted rule binds again');
  assert.deepEqual([(await states())['生姜'].state, (await states())['生姜'].by, (await states())['生姜'].ingredientId], ['bound', 'rule', rule]);
  await restore('白胡椒粉');
  const pepper = (await states())['白胡椒粉'];
  assert.deepEqual([pepper.state, pepper.standardName], ['proposed', '白胡椒粉'], 'no rule yet: the hand-picked standard goes, the proposal shows again');
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${a.id}`))).recipe.ingredients.find(r => r.name.zh === '白胡椒粉').ingredientId, undefined);
});

// Astra's design (003e519, 用途和周菜单资格): an initial blank role is AI's to fill; a chef setting a role back to
// 未分类 is a person's choice kept through save, reopen and reruns. Only a role that came from AI and whose basis
// changed is judged again; a person's role and one of unknown origin are kept.
test('a role a person set back to 未分类 is kept; only an AI role whose basis changed is judged again', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, beefDish());
  await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(a)), 201);
  const read = async () => ok(await call(f.app, 'GET', `/recipes/${a.id}`));
  const put = async (detail, change) => ok(await call(f.app, 'PUT', `/recipes/${a.id}`, change(structuredClone(detail.recipe)), { 'x-kb-client': 'web', 'if-match': `"v${detail.version}"` }));
  const rowOf = (recipe, name) => recipe.ingredients.find(r => r.name.zh === name);
  const status = async name => (await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === a.id).rows.find(r => r.name.zh === name).role;
  let current = await read();
  assert.equal(rowOf(current.recipe, '白胡椒粉').role, 'seasoning', 'the blank role was filled by AI');

  // The chef sets 白胡椒粉 back to 未分类 and 牛里脊 to 调料 by hand.
  current = await put(current, recipe => { rowOf(recipe, '白胡椒粉').role = 'unspecified'; rowOf(recipe, '牛里脊').role = 'seasoning'; return recipe; });
  assert.deepEqual([(await status('白胡椒粉')).status, (await status('白胡椒粉')).value], ['human', null]);
  const rerun = await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(current)), 201);
  const outcome = name => rerun.items[0].rows.find(r => r.rowId === rowOf(current.recipe, name).id).role;
  assert.deepEqual([outcome('白胡椒粉'), outcome('牛里脊')], ['human', 'human'], 'a rerun does not write over a person');
  current = await read();
  assert.deepEqual([rowOf(current.recipe, '白胡椒粉').role ?? 'unspecified', rowOf(current.recipe, '牛里脊').role], ['unspecified', 'seasoning'], 'kept on reopen');

  // 生姜's role came from AI. Its preparation changes, so its role is judged again, and the new answer applies.
  current = await put(current, recipe => { rowOf(recipe, '生姜').preparation = { zh: '切成细丝，成菜可见' }; rowOf(recipe, '牛里脊').preparation = { zh: '逆纹切片' }; return recipe; });
  assert.equal((await status('生姜')).status, 'stale', 'an AI role on a changed basis is queued again');
  assert.equal((await status('牛里脊')).status, 'human', 'a person\'s role is not');
  const pending = (await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=pending'))).items.find(s => s.subject.recipeId === a.id);
  assert.ok(pending.gaps.includes(`row:${rowOf(current.recipe, '生姜').id}.role`));
  const r = current.recipe;
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(current, { rows: [
    rowResult(r, '生姜', 'main', identified('vegetable', '姜', '生姜')), rowResult(r, '牛里脊', 'main', identified('meat', '牛肉', '牛里脊', { part: '里脊' }))] })])), 201);
  current = await read();
  assert.deepEqual([rowOf(current.recipe, '生姜').role, rowOf(current.recipe, '牛里脊').role], ['main', 'seasoning']);
});

// Round 6 on the page: two groups that merely share a standard name are a name conflict (listed there), not a
// suspected synonym; a suspected synonym is a wording seen as a row name under another identity, shown with attributes.
test('suspected synonyms are wordings shared across identities, not repeats of a name conflict', async t => {
  const f = await fixture(t);
  const steps = () => [{ id: randomUUID(), text: { zh: '拌匀。' } }];
  const d = await saved(f.app, { title: { zh: '工程夹具·双蒜' }, ingredients: [row('大蒜'), row('蒜瓣')], steps: steps() });
  const e = await saved(f.app, { title: { zh: '工程夹具·蒜泥' }, ingredients: [row('大蒜')], steps: steps() });
  // From separate batches, as in real runs: within one batch the second claim on a name is already a row-level conflict.
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch([
    recipeItem(d, { rows: [rowResult(d.recipe, '大蒜', 'seasoning', identified('vegetable', '蒜', '大蒜')), rowResult(d.recipe, '蒜瓣', 'seasoning', identified('vegetable', '蒜', '大蒜'))] })])), 201);
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch([
    recipeItem(e, { rows: [rowResult(e.recipe, '大蒜', 'seasoning', identified('vegetable', '大蒜', '大蒜', { form: '瓣' }))] })])), 201);
  const preview = await ok(await call(f.app, 'GET', '/kitchen/proposals'));
  assert.equal(preview.groups.filter(group => group.conflict?.reason === 'same-name-other-identity').length, 2, 'the shared standard name is a conflict');
  assert.equal(preview.suspectedSynonyms.some(item => item.name === '大蒜' && item.groups.every(group => group.standardName === '大蒜')), false, 'not repeated as a synonym');
  const g = await saved(f.app, { title: { zh: '工程夹具·双葱·二' }, ingredients: [row('青葱'), row('韭葱')], steps: steps() });
  const h = await saved(f.app, { title: { zh: '工程夹具·葱爆·二' }, ingredients: [row('青葱'), row('分葱')], steps: steps() });
  await ok(await call(f.app, 'POST', '/kitchen/batches', batch([
    recipeItem(g, { rows: [rowResult(g.recipe, '青葱', 'main', identified('vegetable', '韭葱', '韭葱')), rowResult(g.recipe, '韭葱', 'main', identified('vegetable', '韭葱', '韭葱'))] }),
    recipeItem(h, { rows: [rowResult(h.recipe, '青葱', 'main', identified('vegetable', '分葱', '分葱')), rowResult(h.recipe, '分葱', 'main', identified('vegetable', '分葱', '分葱'))] })])), 201);
  const shared = (await ok(await call(f.app, 'GET', '/kitchen/proposals'))).suspectedSynonyms.find(item => item.name === '青葱');
  assert.deepEqual(shared.groups.map(group => [group.standardName, group.attributes.base]).sort(), [['分葱', '分葱'], ['韭葱', '韭葱']], 'listed with each identity\'s attributes');
});

// Astra's check of 510c615: a role a person set when creating the recipe (or on a row added in an edit) read as
// classified/ai once a job answered the same value, and after a basis change a later answer overwrote it. A role is
// AI's own only if the AI job actually wrote it into the recipe; one that merely agrees stays the person's.
test('a role a person set is never claimed by an AI answer that agrees; only a role AI filled in is judged again', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, { title: { zh: '工程夹具·姜汁菠菜' }, ingredients: [row('生姜', { role: 'seasoning' }), row('菠菜')], steps: [{ id: randomUUID(), text: { zh: '菠菜焯水，淋姜汁。' } }] });
  const read = async () => ok(await call(f.app, 'GET', `/recipes/${a.id}`));
  const put = async (detail, change) => ok(await call(f.app, 'PUT', `/recipes/${a.id}`, change(structuredClone(detail.recipe)), { 'x-kb-client': 'web', 'if-match': `"v${detail.version}"` }));
  const rowOf = (recipe, name) => recipe.ingredients.find(r => r.name.zh === name);
  const role = async name => (await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === a.id).rows.find(r => r.name.zh === name).role;
  const answer = (detail, roles) => batch([recipeItem(detail, { rows: Object.entries(roles).map(([name, value]) => rowResult(detail.recipe, name, value, undetermined('工程夹具'))) })]);
  const first = await ok(await call(f.app, 'POST', '/kitchen/batches', answer(a, { 生姜: 'seasoning', 菠菜: 'main' })), 201);
  assert.deepEqual(first.items[0].rows.map(r => r.role), ['kept', 'applied']);
  assert.deepEqual([(await role('生姜')).status, (await role('菠菜')).status], ['kept', 'classified'], 'agreeing does not make the person\'s role AI\'s');

  // Both rows' preparation changes: only the role AI wrote is queued again, and only it takes the new answer.
  let current = await put(await read(), recipe => { rowOf(recipe, '生姜').preparation = { zh: '拍碎取汁' }; rowOf(recipe, '菠菜').preparation = { zh: '焯水切段' }; return recipe; });
  assert.deepEqual([(await role('生姜')).status, (await role('菠菜')).status], ['kept', 'stale']);
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(current, { 生姜: 'main', 菠菜: 'seasoning' })), 201);
  current = await read();
  assert.deepEqual([rowOf(current.recipe, '生姜').role, rowOf(current.recipe, '菠菜').role], ['seasoning', 'seasoning'], 'the person\'s 调料 stays; AI replaces its own');

  // A row a person adds in an edit, with its role filled in, is the person's as well.
  current = await put(current, recipe => { recipe.ingredients.push(row('香油', { role: 'seasoning' })); return recipe; });
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(current, { 香油: 'seasoning' })), 201);
  current = await put(await read(), recipe => { rowOf(recipe, '香油').preparation = { zh: '出锅前淋' }; return recipe; });
  assert.equal((await role('香油')).status, 'kept');
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(current, { 香油: 'main' })), 201);
  assert.equal(rowOf((await read()).recipe, '香油').role, 'seasoning');
});

// Sol's review of 510c615 (finding 3): a 主料 AI wrote, re-judged as unknown after its basis changed, stayed in the recipe
// and kept counting for the meat slot. A valid unknown answer clears AI's own outdated role; a person's role is never cleared.
test('an AI role re-judged as unknown on a changed basis is cleared; a person\'s role is not', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, { title: { zh: '工程夹具·牛肉白菜' }, ingredients: [row('牛肉'), row('白菜'), row('葱', { role: 'seasoning' })], steps: [{ id: randomUUID(), text: { zh: '同炒。' } }] });
  const read = async () => ok(await call(f.app, 'GET', `/recipes/${a.id}`));
  const rowOf = (recipe, name) => recipe.ingredients.find(r => r.name.zh === name);
  const answer = (detail, roles) => batch([recipeItem(detail, { rows: Object.entries(roles).map(([name, value]) => rowResult(detail.recipe, name, value, undetermined('工程夹具'))) })]);
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(a, { 牛肉: 'main', 白菜: 'main', 葱: 'seasoning' })), 201);
  let current = await read();
  assert.equal(rowOf(current.recipe, '牛肉').role, 'main', 'AI filled the blank');
  current = await ok(await call(f.app, 'PUT', `/recipes/${a.id}`, (recipe => { rowOf(recipe, '牛肉').preparation = { zh: '用途待核' }; rowOf(recipe, '葱').preparation = { zh: '切段' }; return recipe; })(structuredClone(current.recipe)),
    { 'x-kb-client': 'web', 'if-match': `"v${current.version}"` }));
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(current, { 牛肉: 'unspecified', 葱: 'unspecified' })), 201);
  current = await read();
  assert.equal(rowOf(current.recipe, '牛肉').role ?? 'unspecified', 'unspecified', 'AI\'s own outdated 主料 is cleared by the valid unknown answer');
  assert.equal(rowOf(current.recipe, '葱').role, 'seasoning', 'a role a person set is never cleared');
});

// Resuming old plans (Sol's review of 510c615, finding 4): asking for a receipt by key never applies anything.
test('a replay-only batch request returns an earlier receipt, or 409 with nothing written', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, beefDish());
  const body = beefBatch(a), key = randomUUID();
  const ask = () => call(f.app, 'POST', '/kitchen/batches', body, { 'idempotency-key': key, 'x-kb-replay-only': '1' });
  const none = await ask();
  assert.deepEqual([none.statusCode, none.json().error.code], [409, 'NO_RECEIPT']);
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${a.id}`))).version, a.version, 'nothing was applied');
  const done = await ok(await call(f.app, 'POST', '/kitchen/batches', body, { 'idempotency-key': key }), 201);
  const again = await ok(await ask(), 201);
  assert.equal(again.batchId, done.batchId, 'the earlier receipt by its key');
});

// Sol's review of de84701 (finding 2): the job judges a row's role from the whole dish it sends, steps included. Changing
// only a step ('鲜虾作主料' → '少许提鲜') must let a new answer replace the role AI wrote; a person's role stays.
test('a role AI wrote is judged again when the dish it was judged in changes, steps included; a person\'s role stays', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, { title: { zh: '工程夹具·虾仁炒蛋' }, ingredients: [row('鲜虾'), row('鸡蛋'), row('葱', { role: 'seasoning' })], steps: [{ id: randomUUID(), text: { zh: '鲜虾作主料，与鸡蛋同炒。' } }] });
  const read = async () => ok(await call(f.app, 'GET', `/recipes/${a.id}`));
  const rowOf = (recipe, name) => recipe.ingredients.find(r => r.name.zh === name);
  const role = async name => (await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === a.id).rows.find(r => r.name.zh === name).role;
  const answer = (detail, roles) => batch([recipeItem(detail, { rows: Object.entries(roles).map(([name, value]) => rowResult(detail.recipe, name, value, undetermined('工程夹具'))) })]);
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(a, { 鲜虾: 'main', 鸡蛋: 'main', 葱: 'main' })), 201);
  let current = await read();
  assert.deepEqual([rowOf(current.recipe, '鲜虾').role, rowOf(current.recipe, '葱').role], ['main', 'seasoning']);
  current = await ok(await call(f.app, 'PUT', `/recipes/${a.id}`, (recipe => { recipe.steps[0].text = { zh: '鸡蛋炒熟，鲜虾少许提鲜。' }; return recipe; })(structuredClone(current.recipe)),
    { 'x-kb-client': 'web', 'if-match': `"v${current.version}"` }));
  assert.equal((await role('鲜虾')).status, 'stale', 'the dish it was judged in has changed');
  assert.equal((await role('葱')).status, 'kept', 'a person\'s role is not queued');
  const rerun = await ok(await call(f.app, 'POST', '/kitchen/batches', answer(current, { 鲜虾: 'seasoning', 鸡蛋: 'main', 葱: 'main' })), 201);
  current = await read();
  assert.deepEqual([rowOf(current.recipe, '鲜虾').role, rowOf(current.recipe, '葱').role], ['seasoning', 'seasoning'], 'the new answer replaces AI\'s own role; the person\'s stays');
  assert.equal(rerun.items[0].rows.find(r => r.rowId === rowOf(current.recipe, '鲜虾').id).role, 'applied');
});

// Astra's check of 9b8d138 (catalog-9b8d138.json, swap.withRule): with 黄瓜's rule adopted from another dish, a late answer
// collected before two 「配料」 rows swapped ids binds neither row, and the answer on the dish as it is now binds only the first,
// the same as if the late answer had never come. Shopping merges by binding, so a wrong one merges 虾皮 into 黄瓜.
test('a late answer from before same-name rows swapped binds no row; the current answer binds by position', async t => {
  const run = async late => {
    const f = await fixture(t);
    const other = await saved(f.app, { title: { zh: '工程夹具·拍黄瓜' }, ingredients: [row('黄瓜')], steps: [{ id: randomUUID(), text: { zh: '拍碎拌匀。' } }] });
    await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(other, { rows: [rowResult(other.recipe, '黄瓜', 'main', identified('vegetable', '黄瓜', '黄瓜'))] })])), 201);
    const adopted = await adopt(f.app);
    assert.equal(adopted.response.statusCode, 201, adopted.response.body);
    const cucumberId = adopted.receipt.created[0].ingredientId;
    const first = await saved(f.app, { title: { zh: '工程夹具·两行配料' }, recipeFormatVersion: '2', ingredients: [
      row('配料', { kitchenPrep: { note: { zh: '黄瓜，作主料' } } }), row('配料', { kitchenPrep: { note: { zh: '虾皮，只提鲜' } } })], steps: [{ id: randomUUID(), text: { zh: '拌匀。' } }] });
    const viewOf = async () => (await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === first.id);
    const collected = await viewOf();
    await ok(await call(f.app, 'PUT', `/recipes/${first.id}`, (recipe => { const [x, y] = recipe.ingredients; [x.id, y.id] = [y.id, x.id]; return recipe; })(structuredClone(first.recipe)),
      { 'x-kb-client': 'web', 'if-match': '"v1"' }));
    // By position: the first 配料 is 黄瓜 (its standard identity), the second 虾皮 (identity not settled).
    const answer = view => batch([{ subject: view.subject, rows: view.rows.map((r, i) => ({ rowId: r.rowId, fingerprint: r.fingerprint, role: i === 0 ? 'main' : 'seasoning',
      roleBasis: '按厨房备注', identity: i === 0 ? identified('vegetable', '黄瓜', '黄瓜') : undetermined('虾皮的身份未定') })) }]);
    const lateReceipt = late ? await ok(await call(f.app, 'POST', '/kitchen/batches', answer(collected)), 201) : null;
    const current = await ok(await call(f.app, 'POST', '/kitchen/batches', answer(await viewOf())), 201);
    const detail = await ok(await call(f.app, 'GET', `/recipes/${first.id}`));
    return { lateReceipt, current, bound: detail.recipe.ingredients.map(r => r.ingredientId === cucumberId), unbound: detail.recipe.ingredients.map(r => !r.ingredientId) };
  };
  const late = await run(true), control = await run(false);
  assert.deepEqual(late.lateReceipt.items[0].rows.map(r => r.binding), ['stale', 'stale'], 'the late answer binds nothing');
  assert.deepEqual(late.current.items[0].rows.map(r => r.binding), ['bound', 'undetermined']);
  for (const result of [late, control]) {
    assert.deepEqual(result.bound, [true, false], 'only the first 配料 is 黄瓜');
    assert.deepEqual(result.unbound, [false, true], '虾皮 stays on its own line');
  }
});

// Proposals rest on the same check (Astra's check of 9b8d138): a proposal judged in a dish that has changed since is not
// offered for adoption; the row waits for an answer on the dish as it is now, and that answer proposes it again.
test('a proposal judged before its dish changed is not offered until the dish is answered again', async t => {
  const f = await fixture(t);
  const a = await saved(f.app, { title: { zh: '工程夹具·姜汁菠菜' }, ingredients: [row('菠菜'), row('生姜')], steps: [{ id: randomUUID(), text: { zh: '菠菜焯水，淋姜汁。' } }] });
  const answer = detail => batch([recipeItem(detail, { rows: [rowResult(detail.recipe, '菠菜', 'main', identified('vegetable', '菠菜', '菠菜')),
    rowResult(detail.recipe, '生姜', 'seasoning', identified('vegetable', '姜', '生姜'))] })]);
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(a)), 201);
  const keys = async () => (await ok(await call(f.app, 'GET', '/kitchen/proposals'))).groups.map(group => group.key).sort();
  assert.equal((await keys()).length, 2);
  const roled = await ok(await call(f.app, 'GET', `/recipes/${a.id}`)); // the batch wrote the roles as a new version
  const changed = await ok(await call(f.app, 'PUT', `/recipes/${a.id}`, (recipe => { recipe.steps[0].text = { zh: '菠菜焯水，姜切末同拌。' }; return recipe; })(structuredClone(roled.recipe)),
    { 'x-kb-client': 'web', 'if-match': `"v${roled.version}"` }));
  assert.deepEqual(await keys(), [], 'judged in a dish that has changed since');
  assert.equal((await statuses(f.app, a.id)).生姜.status, 'stale', 'the row waits for a new answer');
  await ok(await call(f.app, 'POST', '/kitchen/batches', answer(changed)), 201);
  assert.equal((await keys()).length, 2, 'the answer on the dish as it is now proposes them again');
});
