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

test('a saved dish stays 未分类 until a kitchen batch writes a new revision with roles and trusted bindings', async t => {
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
  assert.equal(current.version, 2);
  const byName = Object.fromEntries(current.recipe.ingredients.map(r => [r.name.zh, r]));
  assert.equal(byName['牛里脊'].role, 'main');
  assert.equal(byName['白胡椒粉'].role, 'seasoning');
  assert.equal(byName['生姜'].role, 'seasoning');
  assert.equal(byName['水'].role, undefined, 'unknown stays unspecified');
  assert.ok(byName['牛里脊'].ingredientId && byName['白胡椒粉'].ingredientId && byName['生姜'].ingredientId);
  assert.equal(byName['水'].ingredientId, undefined, 'undetermined keeps the row identity');
  assert.deepEqual(current.recipe.ingredients.map(r => [r.name, r.amount, r.preparation]), first.recipe.ingredients.map(r => [r.name, r.amount, r.preparation]), 'original words untouched');
  const original = await ok(await call(f.app, 'GET', `/recipes/${first.id}/revisions/1`));
  assert.ok(original.recipe.ingredients.every(r => r.role === undefined && r.ingredientId === undefined), 'v1 stays as saved');
  const pepper = await ok(await call(f.app, 'GET', `/ingredients/${byName['白胡椒粉'].ingredientId}`));
  assert.deepEqual(pepper.ingredient.name, { zh: '白胡椒粉' });
  assert.equal(pepper.ingredient.role, undefined, 'role is per dish, never written to the shared record');
  assert.equal(pepper.ingredient.qty, undefined);

  const replay = await call(f.app, 'POST', '/kitchen/batches', beefBatch(first));
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${first.id}`))).version, 2, 'replay writes nothing');
  const catalog = await ok(await call(f.app, 'GET', '/kitchen/catalog'));
  assert.deepEqual(catalog.items.map(i => [i.recipeId, i.version, i.course, i.composition]), [[first.id, 2, 'main', 'meat']]);
  await f.reopen();
  assert.equal((await ok(await call(f.app, 'GET', '/kitchen/catalog'))).items[0].course, 'main');
});

test('the same identity in two dishes binds one standard ingredient; chicken parts stay apart', async t => {
  const f = await fixture(t);
  const beef = await saved(f.app, beefDish());
  await ok(await call(f.app, 'POST', '/kitchen/batches', beefBatch(beef)), 201);
  const chicken = await saved(f.app, chickenDish());
  const r = chicken.recipe;
  const body = batch([recipeItem(chicken, { dish: dish(r, 'main', 'meat'), rows: [
    rowResult(r, '鸡胸', 'main', identified('poultry', '鸡', '鸡胸肉', { part: '鸡胸' })),
    rowResult(r, '带骨鸡腿', 'main', identified('poultry', '鸡', '带骨鸡腿', { part: '带骨鸡腿' })),
    rowResult(r, '鸡肉', 'main', identified('poultry', '鸡', '鸡肉', {})),
    rowResult(r, '白胡椒粉', 'seasoning', identified('spice', '白胡椒', '白胡椒粉', { form: '粉' })),
    rowResult(r, '姜丝', 'main', identified('vegetable', '姜', '生姜')),
  ] })]);
  const receipt = await ok(await call(f.app, 'POST', '/kitchen/batches', body), 201);
  const outcome = Object.fromEntries(receipt.items[0].rows.map(x => [r.ingredients.find(y => y.id === x.rowId).name.zh, x]));
  assert.equal(outcome['鸡肉'].binding, 'part-unknown');
  const after = await ok(await call(f.app, 'GET', `/recipes/${chicken.id}`));
  const ids = Object.fromEntries(after.recipe.ingredients.map(x => [x.name.zh, x.ingredientId]));
  const beefIds = Object.fromEntries((await ok(await call(f.app, 'GET', `/recipes/${beef.id}`))).recipe.ingredients.map(x => [x.name.zh, x]));
  assert.equal(ids['白胡椒粉'], beefIds['白胡椒粉'].ingredientId, 'shared seasoning is one record');
  assert.equal(ids['姜丝'], beefIds['生姜'].ingredientId, 'synonym bound to the same ginger');
  assert.equal(after.recipe.ingredients.find(x => x.name.zh === '姜丝').role, 'main');
  assert.equal(beefIds['生姜'].role, 'seasoning', 'ginger keeps its own role in each dish');
  assert.ok(ids['鸡胸'] && ids['带骨鸡腿'] && ids['鸡胸'] !== ids['带骨鸡腿']);
  assert.equal(ids['鸡肉'], undefined, 'part-unknown chicken keeps its row identity');
  const ginger = await ok(await call(f.app, 'GET', `/ingredients/${ids['姜丝']}`));
  assert.deepEqual(ginger.ingredient.aliases, ['姜丝'], 'synonym recorded once');
  const registry = await ok(await call(f.app, 'GET', '/kitchen/registry'));
  assert.equal(registry.items.length, 5);
  assert.ok(registry.items.every(item => item.identity.key === identityKey(item.identity.attributes)));

  // A different identity that claims an existing standard name is a conflict, not a merge.
  const third = await saved(f.app, { title: { zh: '工程夹具·姜粉饮' }, ingredients: [row('姜粉')], steps: [{ id: randomUUID(), text: { zh: '冲饮' } }] });
  const clash = await ok(await call(f.app, 'POST', '/kitchen/batches', batch([recipeItem(third, { rows: [
    rowResult(third.recipe, '姜粉', 'main', identified('spice', '姜', '生姜', { form: '粉' })) ] })])), 201);
  assert.equal(clash.items[0].rows[0].binding, 'name-conflict');
  assert.equal((await ok(await call(f.app, 'GET', `/recipes/${third.id}`))).recipe.ingredients[0].ingredientId, undefined);
  const conflicted = (await ok(await call(f.app, 'GET', '/kitchen/subjects?scope=all'))).items.find(x => x.subject.recipeId === third.id).rows[0].ingredient;
  assert.deepEqual([conflicted.status, conflicted.reason, conflicted.proposed, conflicted.conflictWith], ['unknown', 'name-conflict', '生姜', [ids['姜丝']]], 'people and the retry see what it collided with');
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
