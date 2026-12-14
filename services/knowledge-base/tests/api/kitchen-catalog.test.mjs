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
  const beef = await saved(f.app, beefDish());
  await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(beef)), 201);
  const chicken = await saved(f.app, chickenDish());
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

  await adopt(f.app);
  const ids = Object.fromEntries((await ok(await call(f.app, 'GET', `/recipes/${chicken.id}`))).recipe.ingredients.map(x => [x.name.zh, x]));
  const beefRows = Object.fromEntries((await ok(await call(f.app, 'GET', `/recipes/${beef.id}`))).recipe.ingredients.map(x => [x.name.zh, x]));
  assert.equal(ids['白胡椒粉'].ingredientId, beefRows['白胡椒粉'].ingredientId, 'shared seasoning is one record');
  assert.equal(ids['姜丝'].ingredientId, beefRows['生姜'].ingredientId, 'synonym bound to the same ginger');
  assert.deepEqual([ids['姜丝'].role, beefRows['生姜'].role], ['main', 'seasoning'], 'ginger keeps its own role in each dish');
  assert.ok(ids['鸡胸'].ingredientId && ids['带骨鸡腿'].ingredientId && ids['鸡胸'].ingredientId !== ids['带骨鸡腿'].ingredientId);
  assert.equal(ids['鸡肉'].ingredientId, undefined, 'part-unknown chicken keeps its row identity');
  assert.deepEqual((await ok(await call(f.app, 'GET', `/ingredients/${ids['姜丝'].ingredientId}`))).ingredient.aliases, ['姜丝']);
  const registry = await ok(await call(f.app, 'GET', '/kitchen/registry'));
  assert.equal(registry.items.length, 5);
  assert.ok(registry.items.every(item => item.identity.key === identityKey(item.identity.attributes)));

  // An adopted rule binds later rows by itself; a different identity claiming its name is a conflict, not a merge.
  const later = await saved(f.app, { title: { zh: '工程夹具·胡椒汤' }, ingredients: [row('白胡椒粉')], steps: [{ id: randomUUID(), text: { zh: '煮汤' } }] });
  const reused = await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(later, { rows: [
    rowResult(later.recipe, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' })) ] })])), 201);
  assert.deepEqual([reused.items[0].rows[0].binding, reused.items[0].rows[0].ingredientId], ['bound', ids['白胡椒粉'].ingredientId]);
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
  // The dish changes after the job collected it: the renamed row is stale, the rest still applies.
  const edited = structuredClone(first.recipe);
  edited.ingredients[2].name = { zh: '老姜' };
  const second = await ok(await call(f.app, 'PUT', `/recipes/${first.id}`, edited, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
  const receipt = await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(first)), 201);
  const rows = Object.fromEntries(receipt.items[0].rows.map(x => [first.recipe.ingredients.find(y => y.id === x.rowId).name.zh, x]));
  assert.equal(rows['生姜'].role, 'stale');
  assert.equal(rows['白胡椒粉'].role, 'kept');
  assert.equal(receipt.items[0].dish.course, 'stale', 'an answer on an outdated basis is not recorded; the person\'s class stays in force');
  const current = await ok(await call(f.app, 'GET', `/recipes/${first.id}`));
  assert.equal(current.version, second.version + 1);
  const names = Object.fromEntries(current.recipe.ingredients.map(x => [x.name.zh, x]));
  assert.equal(names['白胡椒粉'].role, 'main', 'a person\'s role is never overwritten');
  assert.equal(names['老姜'].role, undefined);
  assert.equal(names['牛里脊'].role, 'main');
  assert.equal(receipt.items[0].dish.composition, 'stale', 'renaming a row changes what the dish class depends on');
  const one = await ok(await call(f.app, 'GET', `/recipes/${first.id}/classification`));
  assert.deepEqual([one.course, one.classification.course.origin], ['soup', 'human']);
  assert.deepEqual([one.composition, one.classification.composition.status], [null, 'missing']);
  const queued = await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=pending'));
  assert.ok(queued.items[0].gaps.includes(`row:${edited.ingredients[2].id}.role`), 'stale row is queued again');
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
