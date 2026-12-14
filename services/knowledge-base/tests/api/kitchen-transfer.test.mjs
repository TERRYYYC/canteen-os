import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../apps/api/app.mjs';
import { rowFingerprint, dishFingerprint } from '../../apps/api/kitchen-locator.mjs';
import { dishContent, dishInput, inputDigest } from '../../apps/api/kitchen-input.mjs';
import { DatabaseSync } from 'node:sqlite';

const GENERATOR = { name: 'kitchen-classify', version: '1', model: 'engineering-fixture', instructions: '0'.repeat(64) };
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-transfer-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return app;
}
const call = (app, method, path, payload, headers = {}) => app.inject({ method, url: `/api/v1${path}`,
  headers: { host: '127.0.0.1:4390', ...(method === 'GET' ? {} : { 'x-kb-client': 'agent', 'idempotency-key': randomUUID() }), ...headers },
  ...(payload === undefined ? {} : { payload }) });
async function ok(response, status = 200) { assert.equal(response.statusCode, status, response.body); return response.json(); }

// A source with a candidate, through the real favorites flow.
async function candidate(app, contentId, recipe) {
  await ok(await call(app, 'POST', '/favorites/import/apply', { folder: '吃的', claimedCount: 1, rows: [{ index: '1', folder: '吃的', kind: 'note',
    content_id: contentId, url: `https://www.douyin.com/note/${contentId}`, author: '工程夹具', card_alt: '菜', display_text: '菜' }] }), 201);
  const item = (await ok(await call(app, 'GET', '/favorites/items'))).items.find(x => x.contentId === contentId);
  return propose(app, item, recipe);
}
async function propose(app, item, recipe) {
  const words = recipe.steps.map(s => s.text.zh).join('');
  const capture = await ok(await call(app, 'POST', `/favorites/items/${item.id}/captures`, { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: item.url, text: words, segments: [{ kind: 'post_text', locator: '正文', text: words }] } }), 201);
  const quote = { locator: '正文', quote: words };
  const response = await call(app, 'POST', `/favorites/items/${item.id}/candidates`, { captureId: capture.id, recipe,
    fieldEvidence: { title: quote, ingredients: recipe.ingredients.map(() => quote), steps: recipe.steps.map(() => quote) }, imageCandidates: [] });
  assert.ok([200, 201].includes(response.statusCode), response.body);
  return { item, candidate: response.json() };
}
const dish = (title, names, rowId) => ({ title: { zh: title }, ingredients: names.map((zh, i) => ({ id: i === 0 && rowId ? rowId : randomUUID(), name: { zh }, amount: { kind: 'unknown' } })),
  steps: [{ id: randomUUID(), text: { zh: `${title}的做法。` } }] });
const approve = (app, id, body) => call(app, 'POST', `/favorites/candidates/${id}/review`, { decision: 'approve', reviewer: '工程测试', note: '', ...body }, { 'x-kb-client': 'web' });
async function classifyRoles(app, subject, recipe) {
  return ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: GENERATOR, items: [{ subject, rows: recipe.ingredients.map((row, i) => ({
    rowId: row.id, fingerprint: rowFingerprint(recipe, row), role: i === 0 ? 'main' : 'seasoning', roleBasis: '按本菜用途',
    identity: { status: 'undetermined', reason: '工程夹具不判身份' } })) }] }), 201);
}

test('a saved candidate returns its source and effective versions, and a retry after v3 still points at v2', async t => {
  const app = await fixture(t);
  const { candidate: c } = await candidate(app, '7000000000000000201', dish('工程夹具·胡椒牛肉', ['牛里脊', '白胡椒粉']));
  await classifyRoles(app, { kind: 'candidate', candidateId: c.id, digest: c.digest }, c.recipe);
  const first = await ok(await approve(app, c.id, { digest: c.digest }));
  assert.deepEqual([first.recipeVersion, first.effectiveRecipeVersion, first.digest], [1, 2, c.digest]);
  // The first response is lost; someone edits the recipe to v3 before the client retries.
  const v2 = await ok(await call(app, 'GET', `/recipes/${first.recipeId}`));
  await ok(await call(app, 'PUT', `/recipes/${first.recipeId}`, { ...v2.recipe, title: { zh: '工程夹具·胡椒牛肉（改）' } }, { 'x-kb-client': 'web', 'if-match': '"v2"' }));
  const retry = await ok(await approve(app, c.id, { digest: c.digest }));
  assert.deepEqual([retry.recipeId, retry.recipeVersion, retry.effectiveRecipeVersion], [first.recipeId, 1, 2], 'the receipt never chases the latest');
  const read = await ok(await call(app, 'GET', `/favorites/candidates/${c.id}`));
  assert.deepEqual([read.recipeVersion, read.effectiveRecipeVersion, read.digest], [1, 2, c.digest]);
  const summary = (await ok(await call(app, 'GET', '/favorites/items'))).items[0].candidateSummary;
  assert.equal(summary.digest, c.digest, 'the list carries the version a person selects');

  // Without classification there is no new revision: both versions are the original.
  const plain = await candidate(app, '7000000000000000202', dish('工程夹具·清炒时蔬', ['油麦菜']));
  const saved = await ok(await approve(app, plain.candidate.id, {}));
  assert.deepEqual([saved.recipeVersion, saved.effectiveRecipeVersion], [1, 1]);
  // A newer candidate after a successful save: the same request still replays its receipt.
  await propose(app, plain.item, dish('工程夹具·清炒时蔬（新版）', ['油麦菜', '蒜']));
  assert.deepEqual((await ok(await approve(app, plain.candidate.id, {}))).effectiveRecipeVersion, 1);
});

test('the first save checks the selected candidate is the latest and its digest matches', async t => {
  const app = await fixture(t);
  const old = await candidate(app, '7000000000000000203', dish('工程夹具·番茄炒蛋', ['番茄', '鸡蛋']));
  const newer = await propose(app, old.item, dish('工程夹具·番茄炒蛋（新版）', ['番茄', '鸡蛋', '葱']));
  const superseded = await approve(app, old.candidate.id, { digest: old.candidate.digest });
  assert.equal(superseded.statusCode, 409, superseded.body);
  assert.equal(superseded.json().error.code, 'CANDIDATE_SUPERSEDED');
  assert.deepEqual(superseded.json().error.details, { currentCandidateId: newer.candidate.id, currentDigest: newer.candidate.digest });
  const wrong = await approve(app, newer.candidate.id, { digest: old.candidate.digest });
  assert.equal(wrong.statusCode, 409, wrong.body);
  assert.equal(wrong.json().error.code, 'CANDIDATE_DIGEST_MISMATCH');
  assert.equal((await approve(app, newer.candidate.id, { digest: 'x' })).statusCode, 400);
  assert.equal((await ok(await approve(app, newer.candidate.id, { digest: newer.candidate.digest }))).status, 'approved');
});

test('a row result applies only within its own source or explicit save, never to another dish with the same row id', async t => {
  const app = await fixture(t);
  const shared = randomUUID();
  const a = await candidate(app, '7000000000000000204', dish('工程夹具·同名菜', ['白胡椒粉'], shared));
  const b = await candidate(app, '7000000000000000205', dish('工程夹具·同名菜', ['白胡椒粉'], shared));
  assert.equal(rowFingerprint(a.candidate.recipe, a.candidate.recipe.ingredients[0]), rowFingerprint(b.candidate.recipe, b.candidate.recipe.ingredients[0]));
  await classifyRoles(app, { kind: 'candidate', candidateId: a.candidate.id, digest: a.candidate.digest }, a.candidate.recipe);
  const views = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items;
  const role = id => views.find(v => v.subject.candidateId === id).rows[0].role.status;
  assert.equal(role(a.candidate.id), 'recorded');
  assert.equal(role(b.candidate.id), 'missing', 'another source with the same row id and words is not this result');
  const saved = await ok(await approve(app, b.candidate.id, {}));
  assert.deepEqual([saved.recipeVersion, saved.effectiveRecipeVersion], [1, 1], 'B is saved without A\'s role');
});

// Sol's review of d62bdb2 (finding 4): with two sources sharing a row id and words, A's proposal was shown with B's
// rule, because the batch was looked up by row and fingerprint alone. Each row now carries the batch of its own result.
test('each proposed row carries the batch and rule of its own source, even when another source has the same row id', async t => {
  const app = await fixture(t);
  const shared = randomUUID();
  const a = await candidate(app, '7000000000000000206', dish('工程夹具·同名菜·二', ['白胡椒粉'], shared));
  const b = await candidate(app, '7000000000000000207', dish('工程夹具·同名菜·二', ['白胡椒粉'], shared));
  const propose = async (c, generator) => ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator, items: [{
    subject: { kind: 'candidate', candidateId: c.candidate.id, digest: c.candidate.digest }, rows: [{ rowId: shared, fingerprint: rowFingerprint(c.candidate.recipe, c.candidate.recipe.ingredients[0]),
      role: 'seasoning', roleBasis: '按本菜用途', identity: { status: 'identified', category: 'spice', base: '白胡椒', form: '粉', standardName: { zh: '白胡椒粉' }, basis: '工程夹具' } }] }] }), 201);
  const r1 = await propose(a, GENERATOR), r2 = await propose(b, { ...GENERATOR, version: '2', instructions: '1'.repeat(64) });
  const group = (await ok(await call(app, 'GET', '/kitchen/proposals'))).groups.find(g => g.standardName === '白胡椒粉');
  const batchOf = id => group.rows.find(row => row.subject.candidateId === id).batchId;
  assert.deepEqual([batchOf(a.candidate.id), batchOf(b.candidate.id)], [r1.batchId, r2.batchId], 'A keeps its own batch, not B\'s');
  assert.deepEqual(group.rules.map(rule => rule.version).sort(), ['1', '2']);
});

// 08's relay of Sol's review of 3c5c868: class, composition and eligibility come from the judgment made on a version's own
// row ids. The same holds when a saved candidate takes its judgment along: an older candidate of the same source item
// with the same words but other row ids, judged later, must not lend it its class.
test('a saved candidate takes along the judgment made on its own rows, not a newer one of another candidate', async t => {
  const app = await fixture(t);
  const older = await candidate(app, '7000000000000000208', dish('工程夹具·同源两版', ['黄瓜', '蒜']));
  // Same words, other row ids, from a second capture of the same post (the capture text differs, the recipe does not).
  const recipe = dish('工程夹具·同源两版', ['黄瓜', '蒜']), words = recipe.steps[0].text.zh, text = `第二次抓取：${words}`;
  const capture = await ok(await call(app, 'POST', `/favorites/items/${older.item.id}/captures`, { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: older.item.url, text, segments: [{ kind: 'post_text', locator: '正文', text }] } }), 201);
  const quote = { locator: '正文', quote: words };
  const made = await call(app, 'POST', `/favorites/items/${older.item.id}/candidates`, { captureId: capture.id, recipe,
    fieldEvidence: { title: quote, ingredients: recipe.ingredients.map(() => quote), steps: recipe.steps.map(() => quote) }, imageCandidates: [] });
  assert.ok([200, 201].includes(made.statusCode), made.body);
  const newer = { item: older.item, candidate: made.json() };
  const judgeAs = async (c, course) => {
    const r = c.candidate.recipe;
    const fingerprint = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(v => v.subject.candidateId === c.candidate.id)?.dish.fingerprint
      ?? dishFingerprint(r);
    return ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: GENERATOR, items: [{ subject: { kind: 'candidate', candidateId: c.candidate.id, digest: c.candidate.digest },
      dish: { fingerprint, course, composition: 'vegetable', basis: '工程夹具', standalone: true, containsAnimalIngredients: false },
      rows: r.ingredients.map(row => ({ rowId: row.id, fingerprint: rowFingerprint(r, row), role: 'main', roleBasis: '工程夹具', animal: 'none', identity: { status: 'undetermined', reason: '工程夹具' } })) }] }), 201);
  };
  await judgeAs(newer, 'side');
  await judgeAs(older, 'soup');
  const saved = await ok(await approve(app, newer.candidate.id, { digest: newer.candidate.digest }));
  const read = await ok(await call(app, 'GET', `/recipes/${saved.recipeId}/classification`));
  assert.deepEqual([read.course, read.eligibility.status], ['side', 'valid'], 'the saved recipe keeps the newer candidate\'s own judgment');
});

// Sol's review of 510c615 (finding 2): two candidate versions of one source answered in the same batch. A batch id does
// not tell their answers apart; the judgment's exact subject does, in reads and when the newer one is saved.
test('two candidate versions of one source answered in one batch keep their own judgments, read and saved', async t => {
  const app = await fixture(t);
  const older = await candidate(app, '7000000000000000209', dish('工程夹具·同批两版', ['冬瓜', '虾米']));
  const recipe = dish('工程夹具·同批两版', ['冬瓜', '虾米']), words = recipe.steps[0].text.zh, text = `第二次抓取：${words}`;
  const capture = await ok(await call(app, 'POST', `/favorites/items/${older.item.id}/captures`, { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: older.item.url, text, segments: [{ kind: 'post_text', locator: '正文', text }] } }), 201);
  const quote = { locator: '正文', quote: words };
  const made = await call(app, 'POST', `/favorites/items/${older.item.id}/candidates`, { captureId: capture.id, recipe,
    fieldEvidence: { title: quote, ingredients: recipe.ingredients.map(() => quote), steps: recipe.steps.map(() => quote) }, imageCandidates: [] });
  const newer = { candidate: made.json() };
  const item = (c, answer) => ({ subject: { kind: 'candidate', candidateId: c.candidate.id, digest: c.candidate.digest },
    dish: { fingerprint: dishFingerprint(c.candidate.recipe), composition: 'vegetable', basis: '工程夹具', containsAnimalIngredients: false, ...answer },
    rows: c.candidate.recipe.ingredients.map(row => ({ rowId: row.id, fingerprint: rowFingerprint(c.candidate.recipe, row), role: 'main', roleBasis: '工程夹具', animal: 'none', identity: { status: 'undetermined', reason: '工程夹具' } })) });
  await ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: GENERATOR, items: [
    item(newer, { course: 'side', standalone: true }), item(older, { course: 'soup', standalone: false })] }), 201);
  const view = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(v => v.subject.candidateId === newer.candidate.id);
  assert.deepEqual([view.dish.course.value, view.dish.eligibility.standalone], ['side', true], 'the newer candidate reads its own answer, not a mix');
  const saved = await ok(await approve(app, newer.candidate.id, { digest: newer.candidate.digest }));
  const read = await ok(await call(app, 'GET', `/recipes/${saved.recipeId}/classification`));
  assert.deepEqual([read.course, read.eligibility.standalone], ['side', true], 'and keeps it once saved');
});

// Sol's review of 9b8d138 (finding 2): a new candidate of the same source keeps its rows, and only a step changed. The old
// candidate's roles were judged in another dish, so the new one shows them as to be judged again, not as recorded, and
// saving it writes none of them.
test('a new candidate where only a step changed does not take the old candidate\'s roles, read or saved', async t => {
  const app = await fixture(t);
  const shrimp = randomUUID(), cucumber = randomUUID();
  const recipe = step => ({ title: { zh: '工程夹具·同源改步' }, ingredients: [{ id: cucumber, name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }, { id: shrimp, name: { zh: '鲜虾' }, amount: { kind: 'unknown' } }],
    steps: [{ id: randomUUID(), text: { zh: step } }] });
  const older = await candidate(app, '7000000000000000210', recipe('鲜虾作主料，与黄瓜同炒。'));
  await ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: { ...GENERATOR, version: '2' }, items: [{ subject: { kind: 'candidate', candidateId: older.candidate.id, digest: older.candidate.digest },
    rows: older.candidate.recipe.ingredients.map(row => ({ rowId: row.id, fingerprint: rowFingerprint(older.candidate.recipe, row), role: 'main', roleBasis: '按步骤',
      identity: { status: 'undetermined', reason: '工程夹具' } })) }] }), 201);
  const newer = await propose(app, older.item, recipe('黄瓜作主料，鲜虾少许提鲜。'));
  assert.notEqual(newer.candidate.id, older.candidate.id);
  const view = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(v => v.subject.candidateId === newer.candidate.id);
  assert.equal(view.rows.find(r => r.rowId === shrimp).role.status, 'stale', 'judged in the old dish: to be judged again');
  assert.ok(view.gaps.includes(`row:${shrimp}.role`), 'listed for the job');
  const saved = await ok(await approve(app, newer.candidate.id, { digest: newer.candidate.digest }));
  const detail = await ok(await call(app, 'GET', `/recipes/${saved.recipeId}`));
  assert.equal(detail.recipe.ingredients.find(r => r.id === shrimp).role ?? 'unspecified', 'unspecified', 'saving it writes no old role');
});

// Sol's review of 17c1ae5 (finding 2): an adoption made under older rules may have adopted a proposal judged on a cut input
// (the first 30 steps say nothing of 「配料」; step 31 says it is 虾皮). An adoption judges nothing itself, so it counts only
// while the proposal it adopted would. Then saving the candidate binds nothing and the row is open again; the adoption's
// receipt and record stay. A recipe the adoption already bound keeps the binding in its revision (a person's adoption),
// but the library no longer vouches for it as AI's. The control: the same adoption of a proposal that saw the whole dish.
test('an adoption counts only while the proposal it adopted would; one judged on a cut input binds nothing when saved', async t => {
  const thirtyOne = [...Array.from({ length: 30 }, (_, i) => `第${i + 1}步，翻炒。`), '配料是虾皮，只提鲜。'];
  const doc = title => ({ title: { zh: title }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }, { id: randomUUID(), name: { zh: '配料' }, amount: { kind: 'unknown' } }],
    steps: thirtyOne.map(zh => ({ id: randomUUID(), text: { zh } })) });
  for (const legacy of [false, true]) {
    // Its own library, reopened on the same data below: an upgrade is a restart on what older code wrote.
    const dataDir = await mkdtemp(join(tmpdir(), 'kb-adopted-'));
    let app = await buildApp({ dataDir });
    t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
    const label = legacy ? 'adopted under older rules' : 'control';
    const older = await candidate(app, '7000000000000000801', doc('工程夹具·三十一步候选'));
    const recipe = await ok(await call(app, 'POST', '/recipes', doc('工程夹具·三十一步菜谱'), { 'x-kb-client': 'web' }), 201);
    const views = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items;
    const batches = [];
    for (const view of [views.find(v => v.subject.candidateId === older.candidate.id), views.find(v => v.subject.recipeId === recipe.id)]) {
      batches.push((await ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: { ...GENERATOR, version: '3' }, items: [{ subject: view.subject,
        input: { digest: inputDigest(dishInput(view)) }, rows: view.rows.filter(r => r.name.zh === '配料').map(r => ({ rowId: r.rowId, fingerprint: r.fingerprint, role: 'main', roleBasis: '工程夹具',
          identity: { status: 'identified', category: 'vegetable', base: '黄瓜', standardName: { zh: '黄瓜' }, basis: '工程夹具' } })) }] }), 201)).batchId);
    }
    const preview = await ok(await call(app, 'GET', '/kitchen/proposals'));
    assert.equal(preview.groups.length, 1, label);
    const adopted = await ok(await call(app, 'POST', '/kitchen/adoptions', { groups: preview.groups.map(({ key, digest }) => ({ key, digest })), operator: '工程测试·师傅（非真实）' }, { 'x-kb-client': 'web' }), 201);
    const record = adopted.created[0].ingredientId, dbPath = app.kbConfig.dbPath;
    await app.close();
    const db = new DatabaseSync(dbPath);
    const receipt = () => db.prepare('SELECT receipt FROM kitchen_batches WHERE id=?').get(adopted.adoptionId).receipt;
    const before = receipt();
    if (legacy) {
      // As an upgraded library holds it: the proposals behind the adoption were the old job's, which cut at 30 steps.
      // Batches are immutable; this temporary library lifts the guard for those rows and restores it as it was.
      const guard = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='kitchen_batches_no_update'").get().sql;
      db.exec('DROP TRIGGER kitchen_batches_no_update');
      for (const id of batches) db.prepare('UPDATE kitchen_batches SET generator=? WHERE id=?').run(JSON.stringify({ ...GENERATOR, version: '1' }), id);
      db.exec(guard);
    }
    app = await buildApp({ dataDir });
    const saved = await ok(await approve(app, older.candidate.id, { digest: older.candidate.digest }));
    const transferred = await ok(await call(app, 'GET', `/recipes/${saved.recipeId}`));
    assert.equal(transferred.recipe.ingredients[1].ingredientId ?? null, legacy ? null : record, `${label}: saving the candidate`);
    const field = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(v => v.subject.recipeId === saved.recipeId).rows[1].ingredient;
    assert.equal(field.status === 'missing' || field.status === 'stale' || field.status === 'unknown', legacy, `${label}: the saved row is open again only when the proposal cannot stand (${field.status})`);
    const bound = await ok(await call(app, 'GET', `/recipes/${recipe.id}`));
    assert.equal(bound.recipe.ingredients[1].ingredientId, record, `${label}: the recipe the adoption bound keeps its revision`);
    const kept = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(v => v.subject.recipeId === recipe.id).rows[1].ingredient;
    assert.deepEqual([kept.status, kept.origin], legacy ? ['kept', null] : ['classified', 'ai'], `${label}: vouched for as AI's only while its proposal stands`);
    assert.equal(receipt(), before, `${label}: the adoption receipt is unchanged`);
    assert.ok(await ok(await call(app, 'GET', `/ingredients/${record}`)), `${label}: the record stays`);
    db.close();
  }
});

// Sol's review of 890fdba (finding 2): one batch answered two candidates of one source (only a step differs), both proposing
// 黄瓜 for the same row, so their answers share row id, words, identity, lineage and batch. The preview offers the newer
// candidate's proposal and the adoption binds that row; the adoption must keep that very proposal, not whichever answer of
// the batch looks like it, or the confirmed binding falls back to a name conflict and is lost when the candidate is saved.
test('an adoption keeps the exact proposal it confirmed when one batch answered two candidates of one source', async t => {
  const app = await fixture(t);
  const cucumber = randomUUID(), step = randomUUID();
  const doc = zh => ({ title: { zh: '工程夹具·同批两版黄瓜' }, ingredients: [{ id: cucumber, name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }], steps: [{ id: step, text: { zh } }] });
  const older = await candidate(app, '7000000000000000830', doc('黄瓜拍碎。'));
  const newer = await propose(app, older.item, doc('黄瓜拍碎，拌匀。'));
  assert.notEqual(newer.candidate.id, older.candidate.id);
  const item = c => ({ subject: { kind: 'candidate', candidateId: c.candidate.id, digest: c.candidate.digest }, input: { digest: inputDigest(dishInput(dishContent(c.candidate.recipe))) },
    rows: c.candidate.recipe.ingredients.map(row => ({ rowId: row.id, fingerprint: rowFingerprint(c.candidate.recipe, row), role: 'main', roleBasis: '工程夹具',
      identity: { status: 'identified', category: 'vegetable', base: '黄瓜', standardName: { zh: '黄瓜' }, basis: '工程夹具' } })) });
  // The newer candidate first, so the older one's answer is the later result of the batch.
  const batch = await ok(await call(app, 'POST', '/kitchen/batches', { batchVersion: '1', generator: { ...GENERATOR, version: '3' }, items: [item(newer), item(older)] }), 201);
  assert.ok(batch.items.every(entry => entry.rows.every(row => row.role !== 'stale')), 'both answers were made on their own candidate, whole');
  const preview = await ok(await call(app, 'GET', '/kitchen/proposals'));
  const group = preview.groups.find(g => g.standardName === '黄瓜');
  assert.deepEqual(group.rows.map(row => row.subject.candidateId), [newer.candidate.id], 'the preview offers the newer candidate');
  const adopted = await ok(await call(app, 'POST', '/kitchen/adoptions', { groups: [{ key: group.key, digest: group.digest }], operator: '工程测试·师傅（非真实）' }, { 'x-kb-client': 'web' }), 201);
  assert.equal(adopted.applied.length, 1);
  const record = adopted.created[0].ingredientId;
  const field = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.find(v => v.subject.candidateId === newer.candidate.id).rows[0].ingredient;
  assert.deepEqual([field.value, field.status], [record, 'recorded'], 'the confirmed binding stands, not a name conflict again');
  assert.ok(!(await ok(await call(app, 'GET', '/kitchen/proposals'))).groups.some(g => g.rows.some(row => row.subject.candidateId === newer.candidate.id)), 'nothing left to adopt for it');
  const saved = await ok(await approve(app, newer.candidate.id, { digest: newer.candidate.digest }));
  assert.equal((await ok(await call(app, 'GET', `/recipes/${saved.recipeId}`))).recipe.ingredients[0].ingredientId, record, 'bound when saved');
});

// Found while recording 08's replay on 61b1d0b: the latest candidate of a source was chosen by when it was made, then by its
// random id. Two candidates made in the same millisecond came in random order, so the kitchen views and the save could each
// take a different one as the latest. The tie is now broken by the order they were made in, wherever a latest is chosen.
test('two candidates of one source made in the same millisecond: the one made later is the latest, for the kitchen views and the save', async t => {
  const app = await fixture(t);
  const db = new DatabaseSync(app.kbConfig.dbPath);
  t.after(() => db.close());
  let pair;
  // A pair whose random ids sort against the order they were made in: the case a tie broken by id gets wrong.
  for (let i = 0; i < 20 && !pair; i++) {
    const older = await candidate(app, `70000000000000009${String(i).padStart(2, '0')}`, dish('工程夹具·同刻两版', ['黄瓜']));
    const newer = await propose(app, older.item, dish('工程夹具·同刻两版（再抓）', ['黄瓜']));
    if (older.candidate.id > newer.candidate.id) pair = { older, newer };
  }
  assert.ok(pair, 'such a pair turned up');
  const { older, newer } = pair;
  db.prepare('UPDATE favorite_candidates SET created_at=(SELECT created_at FROM favorite_candidates WHERE id=?) WHERE id=?').run(older.candidate.id, newer.candidate.id);
  const listed = (await ok(await call(app, 'GET', '/kitchen/subjects?scope=all'))).items.filter(v => v.subject.kind === 'candidate' && v.sourceItemId === older.item.id).map(v => v.subject.candidateId);
  assert.deepEqual(listed, [newer.candidate.id], 'the kitchen views take the one made later');
  const refused = await approve(app, older.candidate.id, { digest: older.candidate.digest });
  assert.deepEqual([refused.statusCode, refused.json().error?.code], [409, 'CANDIDATE_SUPERSEDED'], 'the earlier one is not the latest');
  assert.equal((await approve(app, newer.candidate.id, { digest: newer.candidate.digest })).statusCode, 200, 'the later one saves');
});
