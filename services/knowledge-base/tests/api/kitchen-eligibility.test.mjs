import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../apps/api/app.mjs';
import { dishFingerprint, rowFingerprint, fieldFingerprint } from '../../apps/api/kitchen-locator.mjs';

const GENERATOR = { name: 'kitchen-classify', version: '1', model: 'engineering-fixture', instructions: '0'.repeat(64) };
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-eligibility-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return app;
}
const call = (app, method, path, payload, headers = {}) => app.inject({ method, url: `/api/v1${path}`,
  headers: { host: '127.0.0.1:4390', ...(method === 'GET' ? {} : { 'x-kb-client': 'agent', 'idempotency-key': randomUUID() }), ...headers },
  ...(payload === undefined ? {} : { payload }) });
async function ok(response, status = 200) { assert.equal(response.statusCode, status, response.body); return response.json(); }
const row = (zh, extra = {}) => ({ id: randomUUID(), name: { zh }, amount: { kind: 'unknown' }, ...extra });
const steps = (...texts) => texts.map(zh => ({ id: randomUUID(), text: { zh } }));
const save = async (app, recipe) => ok(await call(app, 'POST', '/recipes', recipe, { 'x-kb-client': 'web' }), 201);
const edit = async (app, detail, change) => ok(await call(app, 'PUT', `/recipes/${detail.id}`, change(structuredClone(detail.recipe)), { 'x-kb-client': 'web', 'if-match': `"v${detail.version}"` }));
// The judgment as the job would send it: one answer per dish, roles and animal sources per row.
async function judge(app, detail, dish, rows) {
  const subjects = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items;
  const view = subjects.find(s => s.subject.recipeId === detail.id);
  return ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: GENERATOR, items: [{ subject: view.subject,
    dish: { fingerprint: view.dish.fingerprint, basis: '按同版菜名、用料、用途、预处理和步骤判断', ...dish },
    rows: view.rows.map(r => ({ rowId: r.rowId, fingerprint: r.fingerprint, roleBasis: '按本菜用途', identity: { status: 'undetermined', reason: '本测试不判身份' },
      ...rows[r.name.zh] })) }] }), 201);
}
const eligibility = async (app, detail, version = detail.version) => ok(await call(app, 'GET', `/recipes/${detail.id}/revisions/${version}/eligibility`));
// The same as judge(), with the batch's rule (generator) given.
async function judgeWith(app, detail, generator, dish, rows) {
  const subjects = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items;
  const view = subjects.find(s => s.subject.recipeId === detail.id);
  return ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator, items: [{ subject: view.subject,
    dish: { fingerprint: view.dish.fingerprint, basis: '按同版菜名、用料、用途、预处理和步骤判断', ...dish },
    rows: view.rows.map(r => ({ rowId: r.rowId, fingerprint: r.fingerprint, roleBasis: '按本菜用途', identity: { status: 'undetermined', reason: '本测试不判身份' }, ...rows[r.name.zh] })) }] }), 201);
}
const cucumber = () => ({ title: { zh: '工程夹具·凉拌黄瓜' }, ingredients: [row('黄瓜'), row('蒜', { preparation: { zh: '拍碎' } }), row('调味料', { preparation: { zh: '盐、醋、香油调匀' } })],
  steps: steps('黄瓜拍碎。', '加蒜和调味料拌匀。') });
const vegetableRows = { 黄瓜: { role: 'main', animal: 'none' }, 蒜: { role: 'seasoning', animal: 'none' }, 调味料: { role: 'seasoning', animal: 'none' } };

test('the judgment fingerprint covers preparation and steps, not only names', () => {
  const base = cucumber();
  const shrimp = structuredClone(base); shrimp.ingredients[2].preparation = { zh: '盐、醋、香油调匀，加一勺虾皮' };
  const pork = structuredClone(base); pork.steps[1].text = { zh: '加蒜、调味料和炒香的肉末拌匀。' };
  assert.notEqual(dishFingerprint(shrimp), dishFingerprint(base), 'a shrimp in a seasoning\'s preparation changes what the class rests on');
  assert.notEqual(dishFingerprint(pork), dishFingerprint(base), 'minced pork added only in a step changes it too');
  const translated = structuredClone(base); translated.title.en = 'Smashed cucumber';
  assert.equal(dishFingerprint(translated), dishFingerprint(base), 'a display translation does not');
  assert.equal(fieldFingerprint('黄瓜'), fieldFingerprint('黄瓜'), '06 field fingerprints are unchanged');
});

test('a vegetable judgment never carries over to a version that adds shrimp or pork; it is re-judged', async t => {
  const app = await fixture(t);
  const v1 = await save(app, cucumber());
  await judge(app, v1, { course: 'side', composition: 'vegetable', standalone: true, containsAnimalIngredients: false, animalBasis: '用料与步骤均无动物配料' }, vegetableRows);
  const judged = await eligibility(app, await ok(await call(app, 'GET', `/recipes/${v1.id}`)));
  assert.deepEqual([judged.status, judged.composition, judged.standalone, judged.containsAnimalIngredients, judged.meatSlotEligible], ['valid', 'vegetable', true, false, false]);
  const current = await ok(await call(app, 'GET', `/recipes/${v1.id}`));
  const shrimp = await edit(app, current, recipe => { recipe.ingredients[2].preparation = { zh: '盐、醋、香油调匀，加一勺虾皮' }; return recipe; });
  const stale = await eligibility(app, shrimp);
  assert.equal(stale.status, 'stale', 'the earlier judgment is not proof for this version');
  assert.equal(stale.containsAnimalIngredients, null);
  assert.equal((await eligibility(app, current)).status, 'valid', 'the judged version keeps its judgment');
  await judge(app, shrimp, { course: 'side', composition: 'mixed', standalone: true, containsAnimalIngredients: true, animalBasis: '调味料的预处理加入虾皮' },
    { ...vegetableRows, 调味料: { role: 'seasoning', animal: 'flesh' } });
  const rejudged = await eligibility(app, shrimp);
  assert.deepEqual([rejudged.status, rejudged.composition, rejudged.containsAnimalIngredients, rejudged.meatSlotEligible], ['valid', 'mixed', true, false]);
  const fingerprint = await call(app, 'GET', `/recipes/${v1.id}/revisions/${shrimp.version}/eligibility?fingerprint=${'0'.repeat(64)}`);
  assert.equal((await ok(fingerprint)).status, 'stale', 'a precheck with an older fingerprint is refused');
});

test('two dishes both labelled meat by a person: seasoning shrimp is not a meat slot, beef as the main is', async t => {
  const app = await fixture(t);
  const a = await save(app, { title: { zh: '工程夹具·甲·芥末老虎菜' }, ingredients: [row('青椒'), row('黄瓜'), row('虾皮', { preparation: { zh: '少许，提鲜' } })], steps: steps('拌匀。') });
  const b = await save(app, { title: { zh: '工程夹具·乙·韭菜土豆拌牛肉' }, ingredients: [row('牛腱'), row('韭菜'), row('土豆')], steps: steps('牛腱卤熟切片，与韭菜土豆拌匀。') });
  for (const detail of [a, b]) await ok(await call(app, 'PUT', `/recipes/${detail.id}/classification`, { composition: 'meat', note: '师傅原标签' }, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
  await judge(app, a, { course: 'side', composition: 'mixed', standalone: true, containsAnimalIngredients: true, animalBasis: '只有虾皮且仅提鲜' },
    { 青椒: { role: 'main', animal: 'none' }, 黄瓜: { role: 'main', animal: 'none' }, 虾皮: { role: 'seasoning', animal: 'flesh' } });
  await judge(app, b, { course: 'side', composition: 'meat', standalone: true, containsAnimalIngredients: true, animalBasis: '牛腱为主料' },
    { 牛腱: { role: 'main', animal: 'flesh' }, 韭菜: { role: 'main', animal: 'none' }, 土豆: { role: 'main', animal: 'none' } });
  const [ea, eb] = [await eligibility(app, await ok(await call(app, 'GET', `/recipes/${a.id}`))), await eligibility(app, await ok(await call(app, 'GET', `/recipes/${b.id}`)))];
  assert.deepEqual([ea.composition, ea.classification.composition.origin, ea.containsAnimalIngredients, ea.meatSlotEligible], ['meat', 'human', true, false], 'label kept, not a meat slot');
  assert.deepEqual([eb.composition, eb.containsAnimalIngredients, eb.meatSlotEligible], ['meat', true, true]);
  // A role nobody could decide leaves the meat slot unknown, never yes.
  const unclear = await save(app, { title: { zh: '工程夹具·用途不明' }, ingredients: [row('牛肉碎'), row('白菜')], steps: steps('同炒。') });
  await ok(await call(app, 'PUT', `/recipes/${unclear.id}/classification`, { composition: 'meat' }, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
  await judge(app, unclear, { course: 'side', composition: 'meat', standalone: true, containsAnimalIngredients: true, animalBasis: '有牛肉碎' },
    { 牛肉碎: { role: 'unspecified', animal: 'flesh' }, 白菜: { role: 'main', animal: 'none' } });
  assert.equal((await eligibility(app, await ok(await call(app, 'GET', `/recipes/${unclear.id}`)))).meatSlotEligible, null);
});

test('a semi-finished skin is not a standalone dish whatever its labels; the catalog carries the same judgment', async t => {
  const app = await fixture(t);
  const skin = await save(app, { title: { zh: '工程夹具·麻糍皮（商用蒸制及搅打）' }, ingredients: [row('糯米粉'), row('水')], steps: steps('蒸熟搅打成皮。') });
  await judge(app, skin, { course: 'other', composition: 'other', standalone: false, containsAnimalIngredients: false, animalBasis: '糯米粉和水' },
    { 糯米粉: { role: 'main', animal: 'none' }, 水: { role: 'seasoning', animal: 'none' } });
  const item = (await ok(await call(app, 'GET', '/kitchen/catalog'))).items.find(x => x.recipeId === skin.id);
  assert.deepEqual([item.eligibility.status, item.eligibility.standalone, item.eligibility.meatSlotEligible], ['valid', false, false]);
  assert.equal(item.eligibility.basisFingerprint, (await eligibility(app, await ok(await call(app, 'GET', `/recipes/${skin.id}`)))).basisFingerprint);
  const missing = await save(app, { title: { zh: '工程夹具·未整理' }, ingredients: [row('土豆')], steps: steps('炒。') });
  assert.deepEqual([(await eligibility(app, missing)).status, (await eligibility(app, missing)).standalone], ['missing', null]);
});

// Sol's review of d62bdb2 (finding 1), relayed by 08: the animal evidence is keyed by row id. Swapping two rows' ids
// keeps every word and the order, so the content fingerprint is the same, but the old evidence would land on the wrong
// rows: seasoning shrimp would make the cucumber main look like meat. A judgment applies only where each id still names
// the same content as on the version it was made on; otherwise that version waits for a new judgment.
test('swapping two row ids never moves the animal evidence; the new version waits for a new judgment', async t => {
  const app = await fixture(t);
  const first = await save(app, { title: { zh: '工程夹具·虾皮拌黄瓜' }, ingredients: [row('黄瓜'), row('虾皮', { preparation: { zh: '少许，提鲜' } })], steps: steps('拌匀。') });
  await ok(await call(app, 'PUT', `/recipes/${first.id}/classification`, { composition: 'meat', note: '师傅原标签' }, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
  const answer = [{ course: 'side', composition: 'mixed', standalone: true, containsAnimalIngredients: true, animalBasis: '只有虾皮且仅提鲜' },
    { 黄瓜: { role: 'main', animal: 'none' }, 虾皮: { role: 'seasoning', animal: 'flesh' } }];
  await judge(app, first, ...answer);
  const judged = await ok(await call(app, 'GET', `/recipes/${first.id}`));
  assert.deepEqual([(await eligibility(app, judged)).status, (await eligibility(app, judged)).meatSlotEligible], ['valid', false]);

  const swapped = await edit(app, judged, recipe => { const [a, b] = recipe.ingredients; [a.id, b.id] = [b.id, a.id]; return recipe; });
  assert.equal(dishFingerprint(swapped.recipe), dishFingerprint(judged.recipe), 'same words, same order: the content fingerprint cannot tell');
  const after = await eligibility(app, swapped);
  assert.deepEqual([after.status, after.meatSlotEligible, after.containsAnimalIngredients], ['stale', null, null], 'no meat slot from evidence keyed on other rows');
  assert.deepEqual([(await eligibility(app, judged, judged.version)).status, (await eligibility(app, judged, judged.version)).meatSlotEligible], ['valid', false], 'the judged version keeps its judgment');
  const pending = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=pending'))).items.find(s => s.subject.recipeId === first.id);
  assert.ok(pending?.gaps.includes('dish.judgment'), 'the new version is queued for a new judgment');

  // The new judgment happens to call it a soup (08's relay of Sol's review of 3c5c868): each version keeps its own.
  await judge(app, swapped, { ...answer[0], course: 'soup' }, answer[1]);
  const rejudged = await eligibility(app, await ok(await call(app, 'GET', `/recipes/${first.id}`)));
  assert.deepEqual([rejudged.status, rejudged.meatSlotEligible, rejudged.course], ['valid', false, 'soup']);
  // Both versions share one fingerprint; class, composition and eligibility each come from the judgment made on the
  // version's own ids, whichever came last.
  const old = await eligibility(app, judged, judged.version);
  assert.deepEqual([old.status, old.meatSlotEligible, old.course, old.classification.course.origin], ['valid', false, 'side', 'ai'], 'the judged version keeps its own class and eligibility');
  assert.equal(old.composition, 'meat', 'a person\'s label still comes first');
});

// Sol's review of 510c615 (finding 1): an answer the job collected before two rows swapped ids, submitted afterwards.
// Both row results are refused as stale; the whole-dish answer rested on those rows, so it is refused too.
test('an answer made before two rows swapped ids is not recorded for the new version', async t => {
  const app = await fixture(t);
  const first = await save(app, { title: { zh: '工程夹具·迟到的判断' }, ingredients: [row('黄瓜'), row('虾皮', { preparation: { zh: '少许，提鲜' } })], steps: steps('拌匀。') });
  const view = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === first.id);
  await edit(app, first, recipe => { const [a, b] = recipe.ingredients; [a.id, b.id] = [b.id, a.id]; return recipe; });
  const answers = { 黄瓜: { role: 'main', animal: 'none' }, 虾皮: { role: 'seasoning', animal: 'flesh' } };
  const late = await ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: GENERATOR, items: [{ subject: view.subject,
    dish: { fingerprint: view.dish.fingerprint, course: 'side', composition: 'mixed', basis: '按收集时的用料判断', standalone: true, containsAnimalIngredients: true, animalBasis: '只有虾皮且仅提鲜' },
    rows: view.rows.map(r => ({ rowId: r.rowId, fingerprint: r.fingerprint, roleBasis: '按本菜用途', identity: { status: 'undetermined', reason: '本测试不判身份' }, ...answers[r.name.zh] })) }] }), 201);
  assert.deepEqual(late.items[0].rows.map(r => r.role), ['stale', 'stale']);
  assert.deepEqual([late.items[0].dish.course, late.items[0].dish.composition], ['stale', 'stale'], 'the answer rested on rows that have since moved');
  const read = await eligibility(app, await ok(await call(app, 'GET', `/recipes/${first.id}`)));
  assert.deepEqual([read.status, read.standalone, read.course], ['missing', null, null], 'the new version keeps its gap');
});

// Sol's review of de84701 (finding 1): two rows with the same name, told apart only by their kitchen notes, have the same
// row fingerprint. Swapping their ids after the job collected the dish must still refuse the late whole-dish answer.
test('a late answer is refused when rows that look alike swapped ids', async t => {
  const app = await fixture(t);
  const first = await save(app, { title: { zh: '工程夹具·两行配料' }, recipeFormatVersion: '2', ingredients: [
    row('配料', { kitchenPrep: { note: { zh: '黄瓜，作主料' } } }), row('配料', { kitchenPrep: { note: { zh: '虾皮，只提鲜' } } })], steps: steps('拌匀。') });
  await ok(await call(app, 'PUT', `/recipes/${first.id}/classification`, { composition: 'meat', note: '师傅原标签' }, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
  const view = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === first.id);
  const [a, b] = view.rows;
  assert.equal(a.fingerprint, b.fingerprint, 'the row fingerprints cannot tell them apart');
  const swapped = await edit(app, first, recipe => { const [x, y] = recipe.ingredients; [x.id, y.id] = [y.id, x.id]; return recipe; });
  const late = await ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: GENERATOR, items: [{ subject: view.subject,
    dish: { fingerprint: view.dish.fingerprint, course: 'side', composition: 'mixed', basis: '按收集时的用料判断', standalone: true, containsAnimalIngredients: true, animalBasis: '第二行虾皮只提鲜' },
    rows: [{ rowId: a.rowId, fingerprint: a.fingerprint, role: 'main', roleBasis: '黄瓜作主料', animal: 'none', identity: { status: 'undetermined', reason: '本测试不判身份' } },
      { rowId: b.rowId, fingerprint: b.fingerprint, role: 'seasoning', roleBasis: '虾皮只提鲜', animal: 'flesh', identity: { status: 'undetermined', reason: '本测试不判身份' } }] }] }), 201);
  assert.equal(late.items[0].dish.course, 'stale', 'the rows are no longer where the answer saw them');
  const read = await eligibility(app, swapped);
  assert.notEqual(read.status, 'valid');
  assert.equal(read.meatSlotEligible, null);
});

// Sol's review of de84701 (finding 3): a judgment from a job that cut steps at 30 of 240 characters only counts where the
// judged version fit inside that cut; a job that sends every step says so (generator version 2). Otherwise: judge again.
test('a judgment that cannot prove it saw every step does not count; one from a full-input job does', async t => {
  const app = await fixture(t);
  const long = [...Array.from({ length: 30 }, (_, i) => `第${i + 1}步，翻拌。`), '最后加入炒香的肉末拌匀。'];
  const first = await save(app, { title: { zh: '工程夹具·三十一步' }, ingredients: [row('黄瓜')], steps: steps(...long) });
  const answer = (generator) => judgeWith(app, first, generator, { course: 'side', composition: 'vegetable', standalone: true, containsAnimalIngredients: false }, { 黄瓜: { role: 'main', animal: 'none' } });
  await answer({ ...GENERATOR, version: '1' });
  let read = await eligibility(app, await ok(await call(app, 'GET', `/recipes/${first.id}`)));
  assert.notEqual(read.status, 'valid', 'an old job may have seen only 30 steps');
  const pending = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=pending'))).items.find(s => s.subject.recipeId === first.id);
  assert.ok(pending?.gaps.includes('dish.judgment'), 'queued for a judgment on the full input');
  await answer({ ...GENERATOR, version: '2' });
  read = await eligibility(app, await ok(await call(app, 'GET', `/recipes/${first.id}`)));
  assert.equal(read.status, 'valid', 'a full-input job counts');
  const short = await save(app, { title: { zh: '工程夹具·两步' }, ingredients: [row('黄瓜')], steps: steps('拍黄瓜。', '拌匀。') });
  await judgeWith(app, short, { ...GENERATOR, version: '1' }, { course: 'side', composition: 'vegetable', standalone: true, containsAnimalIngredients: false }, { 黄瓜: { role: 'main', animal: 'none' } });
  assert.equal((await eligibility(app, await ok(await call(app, 'GET', `/recipes/${short.id}`)))).status, 'valid', 'an old job saw all of a dish that fit its cut');
});
