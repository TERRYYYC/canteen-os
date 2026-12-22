import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { buildApp } from '../../apps/api/app.mjs';
import { dishFingerprint, rowFingerprint, fieldFingerprint } from '../../apps/api/kitchen-locator.mjs';
import { dishInput, inputDigest, inputSize } from '../../apps/api/kitchen-input.mjs';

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

test('editing only prepCut keeps the same weekly eligibility, row decisions and dish classification', async t => {
  const app = await fixture(t);
  const original = cucumber();
  original.ingredients[1].prepCut = { action: 'mince', stage: 'chef-only' };
  const first = await save(app, original);
  await judge(app, first, { course: 'side', composition: 'vegetable', standalone: true, containsAnimalIngredients: false, animalBasis: '用料与步骤均无动物配料' }, vegetableRows);
  const current = await ok(await call(app, 'GET', '/recipes/' + first.id));
  assert.equal(current.version, 2);
  assert.deepEqual(current.recipe.ingredients[1].prepCut, original.ingredients[1].prepCut);
  const before = await eligibility(app, current);
  assert.equal(before.status, 'valid');
  const next = await edit(app, current, recipe => {
    recipe.ingredients[0].prepCut = { action: 'crush' };
    return recipe;
  });
  assert.deepEqual(await eligibility(app, next), { ...before, version: next.version });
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

// Astra's check of 9b8d138 (catalog-9b8d138.json, swap.withoutRule): two rows both 「配料」, told apart by their kitchen
// notes. An answer collected before their ids swapped decides nothing about either row, and the answer made on the dish as
// it is now gives each position its own role: the result is the same as if the late answer had never come.
test('a late answer from before same-name rows swapped decides no row; the current answer then reads by position', async t => {
  const run = async late => {
    const app = await fixture(t);
    const first = await save(app, { title: { zh: '工程夹具·两行配料' }, recipeFormatVersion: '2', ingredients: [
      row('配料', { kitchenPrep: { note: { zh: '黄瓜，作主料' } } }), row('配料', { kitchenPrep: { note: { zh: '虾皮，只提鲜' } } })], steps: steps('拌匀。') });
    await ok(await call(app, 'PUT', `/recipes/${first.id}/classification`, { composition: 'meat', note: '师傅原标签' }, { 'x-kb-client': 'web', 'if-match': '"v1"' }));
    const viewOf = async () => (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === first.id);
    const collected = await viewOf();
    await edit(app, first, recipe => { const [x, y] = recipe.ingredients; [x.id, y.id] = [y.id, x.id]; return recipe; });
    // By position, as the kitchen notes say: the first is 黄瓜 as the main, the second 虾皮 only to season.
    const answer = view => ({ batchVersion: '1', generator: { ...GENERATOR, version: '2' }, items: [{ subject: view.subject,
      dish: { fingerprint: view.dish.fingerprint, course: 'side', composition: 'mixed', basis: '按厨房备注', standalone: true, containsAnimalIngredients: true, animalBasis: '虾皮只提鲜' },
      rows: view.rows.map((r, i) => ({ rowId: r.rowId, fingerprint: r.fingerprint, role: i === 0 ? 'main' : 'seasoning', roleBasis: i === 0 ? '黄瓜作主料' : '虾皮只提鲜',
        animal: i === 0 ? 'none' : 'flesh', identity: { status: 'undetermined', reason: '本测试不判身份' } })) }] });
    const lateReceipt = late ? await ok(await call(app, 'POST', '/kitchen/batches', answer(collected)), 201) : null;
    const current = await ok(await call(app, 'POST', '/kitchen/batches', answer(await viewOf())), 201);
    const detail = await ok(await call(app, 'GET', `/recipes/${first.id}`));
    return { lateReceipt, current, roles: detail.recipe.ingredients.map(r => r.role ?? 'unspecified'), read: await eligibility(app, detail) };
  };
  const late = await run(true), control = await run(false);
  assert.deepEqual(late.lateReceipt.items[0].rows.map(r => [r.role, r.binding]), [['stale', 'stale'], ['stale', 'stale']], 'nothing the late answer says about a row is applied');
  assert.equal(late.lateReceipt.items[0].dish.course, 'stale');
  assert.deepEqual(late.current.items[0].rows.map(r => r.role), ['applied', 'applied'], 'the answer on the dish as it is now decides both rows');
  for (const result of [late, control]) {
    assert.deepEqual(result.roles, ['main', 'seasoning'], 'by position: the first 配料 is 黄瓜 as the main');
    assert.deepEqual([result.read.status, result.read.meatSlotEligible], ['valid', false], 'shrimp only to season is no meat slot; the person\'s meat label alone is not either');
  }
});

// Sol's review of 9b8d138 (finding 1): the job collected the dish, then only a step changed. Its late answer is refused as a
// whole and row by row, so nothing is recorded against the new version and the answer made on that version decides. The
// same holds for an answer that carries rows only (Astra's check of the same commit).
test('an answer collected before a step changed decides no row role, with or without a dish answer', async t => {
  for (const withDish of [true, false]) {
    const app = await fixture(t);
    const first = await save(app, { title: { zh: '工程夹具·鲜虾黄瓜' }, ingredients: [row('黄瓜'), row('鲜虾')], steps: steps('鲜虾作主料，与黄瓜同炒。') });
    const viewOf = async () => (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === first.id);
    const collected = await viewOf();
    const changed = await edit(app, first, recipe => { recipe.steps[0].text = { zh: '黄瓜作主料，鲜虾少许提鲜。' }; return recipe; });
    const answer = (view, shrimp) => ({ batchVersion: '1', generator: { ...GENERATOR, version: '2' }, items: [{ subject: view.subject,
      ...(withDish ? { dish: { fingerprint: view.dish.fingerprint, course: 'main', composition: shrimp === 'main' ? 'meat' : 'mixed', basis: '按步骤', standalone: true, containsAnimalIngredients: true, animalBasis: '鲜虾' } } : {}),
      rows: view.rows.map(r => ({ rowId: r.rowId, fingerprint: r.fingerprint, role: r.name.zh === '鲜虾' ? shrimp : 'main', roleBasis: '按步骤',
        animal: r.name.zh === '鲜虾' ? 'flesh' : 'none', identity: { status: 'undetermined', reason: '本测试不判身份' } })) }] });
    const late = await ok(await call(app, 'POST', '/kitchen/batches', answer(collected, 'main')), 201);
    const label = withDish ? 'with a dish answer' : 'rows only';
    assert.deepEqual(late.items[0].rows.map(r => r.role), ['stale', 'stale'], `the late rows are refused (${label})`);
    let detail = await ok(await call(app, 'GET', `/recipes/${first.id}`));
    assert.equal(detail.version, changed.version, `nothing is written (${label})`);
    await ok(await call(app, 'POST', '/kitchen/batches', answer(await viewOf(), 'seasoning')), 201);
    detail = await ok(await call(app, 'GET', `/recipes/${first.id}`));
    assert.equal(detail.recipe.ingredients.find(r => r.name.zh === '鲜虾').role, 'seasoning', `the answer on the new version decides (${label})`);
    if (withDish) {
      const read = await eligibility(app, detail);
      assert.deepEqual([read.status, read.meatSlotEligible], ['valid', false]);
    }
  }
});

// Sol's review of 9b8d138 (finding 3) and Astra's role scenarios: an answer the old job made from a cut input (31 steps, or one
// step over 240 characters, the last words saying the shrimp only seasons) did not see the dish. From now on it is refused
// outright; a role it wrote before this rule is judged again, and the full-input answer replaces it and decides the meat slot.
test('a role an old job wrote from a cut input is judged again; the full answer replaces it', async t => {
  const thirtyOne = [...Array.from({ length: 30 }, (_, i) => `第${i + 1}步，翻炒。`), '鲜虾只提鲜。'];
  const long = [`${'翻炒均匀。'.repeat(48)}最后：鲜虾只提鲜。`];
  assert.equal(long[0].length, 249);
  for (const texts of [thirtyOne, long]) {
    const app = await fixture(t);
    const first = await save(app, { title: { zh: '工程夹具·鲜虾炒黄瓜' }, ingredients: [row('黄瓜'), row('鲜虾')], steps: steps(...texts) });
    const label = `${texts.length} step(s)`;
    const answer = (version, shrimp, composition) => judgeWith(app, first, { ...GENERATOR, version },
      { course: 'main', composition, standalone: true, containsAnimalIngredients: true, animalBasis: '鲜虾' }, { 黄瓜: { role: 'main', animal: 'none' }, 鲜虾: { role: shrimp, animal: 'flesh' } });
    const refused = await answer('1', 'main', 'meat');
    assert.deepEqual(refused.items[0].rows.map(r => r.role), ['stale', 'stale'], `an answer on a cut input writes no role (${label})`);
    // A role the old job wrote before this rule, as an upgraded library holds it: the same answer, its batch recorded as the
    // old job's. Batches are immutable, so this temporary test library lifts the guard for that one row and restores it as it was.
    const legacy = await answer('2', 'main', 'meat');
    const db = new DatabaseSync(app.kbConfig.dbPath);
    const guard = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='kitchen_batches_no_update'").get().sql;
    db.exec('DROP TRIGGER kitchen_batches_no_update');
    db.prepare('UPDATE kitchen_batches SET generator=? WHERE id=?').run(JSON.stringify({ ...GENERATOR, version: '1' }), legacy.batchId);
    db.exec(guard);
    db.close();
    const shrimpRole = async () => (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === first.id).rows.find(r => r.name.zh === '鲜虾').role;
    assert.deepEqual([(await shrimpRole()).value, (await shrimpRole()).status], ['main', 'stale'], `the old job's role is to be judged again (${label})`);
    const rerun = await answer('2', 'seasoning', 'mixed');
    assert.equal(rerun.items[0].rows.find(r => r.rowId === first.recipe.ingredients[1].id).role, 'applied', label);
    const detail = await ok(await call(app, 'GET', `/recipes/${first.id}`));
    assert.equal(detail.recipe.ingredients[1].role, 'seasoning', label);
    const read = await eligibility(app, detail);
    assert.deepEqual([read.status, read.meatSlotEligible], ['valid', false], label);
  }
});

// Sol's review of 17c1ae5 (finding 1) and Astra's boundary (catalog-17c1ae5.json, blockers.input): a job's version says
// nothing about what it sent for one dish. From version 3 each item states the digest of the dish content it sent, and the
// library checks it against the subject's own content. An older job counts only where it cannot have left anything out:
// version 2 sent every step unless the input passed 40,000 characters (then none), and its name-conflict retry added hints
// that were never recorded, so its later answers about a row that had a name conflict prove nothing.
test('a job answer counts only where it provably sent the whole dish: by its digest from version 3, by what an older job could not have cut before', async t => {
  const app = await fixture(t);
  const V3 = { ...GENERATOR, version: '3' }, V2 = { ...GENERATOR, version: '2' };
  const view = async detail => (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === detail.id);
  const answer = async (detail, generator, input) => { const v = await view(detail);
    return ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator, items: [{ subject: v.subject, ...(input === undefined ? {} : { input }),
      dish: { fingerprint: v.dish.fingerprint, basis: '工程夹具', course: 'side', composition: 'mixed', standalone: true, containsAnimalIngredients: true, animalBasis: '虾皮' },
      rows: v.rows.map(r => ({ rowId: r.rowId, fingerprint: r.fingerprint, role: r.name.zh === '配料' ? 'seasoning' : 'main', roleBasis: '工程夹具',
        animal: r.name.zh === '配料' ? 'flesh' : 'none', identity: { status: 'undetermined', reason: '工程夹具' } })) }] }), 201); };
  const status = async detail => (await eligibility(app, await ok(await call(app, 'GET', `/recipes/${detail.id}`)))).status;
  // 41 steps; the first two can carry filler, each step being at most 20,000 characters.
  const fortyOne = (a, b) => [a, b, ...Array.from({ length: 38 }, (_, i) => `第${i + 3}步，翻拌。`), '配料是虾皮，只提鲜。'];
  const roles = receipt => receipt.items[0].rows.map(r => r.role);

  const dish = await save(app, { title: { zh: '工程夹具·四十一步' }, ingredients: [row('黄瓜'), row('配料')], steps: steps(...fortyOne('先洗黄瓜。', '切段。')) });
  const whole = dishInput(await view(dish));
  assert.deepEqual(roles(await answer(dish, V3)), ['stale', 'stale'], 'version 3 without saying what it sent: nothing written');
  assert.deepEqual(roles(await answer(dish, V3, { digest: inputDigest({ ...whole, steps: [] }) })), ['stale', 'stale'], 'sent without its steps: nothing written');
  assert.equal(await status(dish), 'missing');
  assert.deepEqual(roles(await answer(dish, V3, { digest: inputDigest(whole) })), ['applied', 'applied'], 'sent whole');
  assert.equal(await status(dish), 'valid');

  // The size the job measured, before any hint: exactly 40,000 went whole, 40,001 went without steps.
  const sized = async (title, target) => {
    let detail = await save(app, { title: { zh: title }, ingredients: [row('黄瓜'), row('配料')], steps: steps(...fortyOne('翻', '翻')) });
    const extra = target - inputSize(dishInput(await view(detail)));
    detail = await edit(app, detail, recipe => { recipe.steps[0].text = { zh: '翻'.repeat(1 + Math.ceil(extra / 2)) }; recipe.steps[1].text = { zh: '翻'.repeat(1 + Math.floor(extra / 2)) }; return recipe; });
    assert.equal(inputSize(dishInput(await view(detail))), target, title);
    return detail;
  };
  const fits = await sized('工程夹具·恰好四万', 40000), over = await sized('工程夹具·四万零一', 40001);
  assert.deepEqual(roles(await answer(fits, V2)), ['applied', 'applied'], 'version 2 sent 40,000 characters whole');
  assert.equal(await status(fits), 'valid');
  assert.deepEqual(roles(await answer(over, V2)), ['stale', 'stale'], 'version 2 sent 40,001 characters without steps');
  assert.equal(await status(over), 'missing');

  // One name for two identities in one batch: both rows are a name conflict, and the retry would re-ask them with a hint.
  const pair = await save(app, { title: { zh: '工程夹具·同名两种' }, ingredients: [row('黄瓜'), row('配料')], steps: steps('拌匀。') });
  const clash = async (generator, rows, input) => { const v = await view(pair);
    return ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator, items: [{ subject: v.subject, ...(input ? { input: { digest: inputDigest(dishInput(v)) } } : {}),
      rows: v.rows.filter(r => rows[r.name.zh]).map(r => ({ rowId: r.rowId, fingerprint: r.fingerprint, role: 'main', roleBasis: '工程夹具', identity: rows[r.name.zh] })) }] }), 201); };
  const identity = (category, base, name) => ({ status: 'identified', category, base, standardName: { zh: name }, basis: '工程夹具' });
  await clash(V3, { 黄瓜: identity('vegetable', '黄瓜', '黄瓜'), 配料: identity('seafood', '虾皮', '黄瓜') }, true);
  assert.deepEqual((await view(pair)).rows.map(r => r.ingredient.reason), ['name-conflict', 'name-conflict']);
  const retried = await clash(V2, { 配料: identity('seafood', '虾皮', '虾皮') });
  assert.deepEqual([retried.items[0].rows[0].role, retried.items[0].rows[0].binding], ['stale', 'stale'], 'an older job after a name conflict may be its retry, cut by hints');
  assert.equal((await view(pair)).rows[1].ingredient.reason, 'name-conflict', 'still the conflict, no proposal from it');
  const proven = await clash(V3, { 配料: identity('seafood', '虾皮', '虾皮') }, true);
  assert.deepEqual([proven.items[0].rows[0].role, proven.items[0].rows[0].binding], ['kept', 'proposed'], 'version 3 says what it sent: recorded (its role was already main)');
});

// Sol's review of 890fdba (finding 1): a whole-dish answer that carries no rows went past the digest check, which only row
// results were held to. Every item of a batch is held to the same proof, whatever it answers.
test('a whole-dish answer without rows is held to the same proof: no digest, or the digest of a part, writes nothing', async t => {
  const app = await fixture(t);
  const V3 = { ...GENERATOR, version: '3' };
  const dish = await save(app, { title: { zh: '工程夹具·三十一步清汤' }, ingredients: [row('白萝卜'), row('配料')],
    steps: steps(...Array.from({ length: 30 }, (_, i) => `第${i + 1}步，慢炖。`), '配料是虾皮，只提鲜。') });
  const view = async () => (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(s => s.subject.recipeId === dish.id);
  const answer = async input => { const v = await view();
    return ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: V3, items: [{ subject: v.subject, ...(input ? { input } : {}),
      dish: { fingerprint: v.dish.fingerprint, basis: '工程夹具', course: 'soup', composition: 'vegetable', standalone: true, containsAnimalIngredients: false } }] }), 201); };
  const status = async () => (await eligibility(app, await ok(await call(app, 'GET', `/recipes/${dish.id}`)))).status;
  const whole = dishInput(await view());
  assert.equal((await answer()).items[0].dish.course, 'stale', 'no statement of what was sent');
  assert.equal(await status(), 'missing');
  assert.equal((await answer({ digest: inputDigest({ ...whole, steps: [] }) })).items[0].dish.course, 'stale', 'the digest of the dish without its steps');
  assert.equal(await status(), 'missing');
  assert.equal((await answer({ digest: inputDigest(whole) })).items[0].dish.course, 'classified', 'the whole dish');
  assert.equal(await status(), 'valid');
});
