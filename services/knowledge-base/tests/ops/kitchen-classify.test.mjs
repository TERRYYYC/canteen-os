import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../apps/api/app.mjs';
import { dishInput, inputSize } from '../../apps/api/kitchen-input.mjs';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../../scripts/kitchen-classify.mjs', import.meta.url));

test('the job sends only allowed fields, refuses off-contract answers, resumes and writes back once', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-job-'));
  const planDir = await mkdtemp(join(tmpdir(), 'kb-job-plan-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); await rm(planDir, { recursive: true, force: true }); });
  const post = async (path, body) => {
    const response = await fetch(`${base}/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const source = await post('/sources', { kind: 'web', url: 'https://private.example.test/post', author: 'AUTHOR_SENTINEL', textContent: 'PRIVATE_SOURCE_SENTINEL' });
  const recipe = await post('/recipes', { title: { zh: '工程夹具·胡椒牛肉' }, sources: [{ sourceId: source.id }], ingredients: [
    { id: randomUUID(), name: { zh: '牛里脊' }, amount: { kind: 'unknown' } },
    { id: randomUUID(), name: { zh: '白胡椒粉' }, amount: { kind: 'text', raw: '来点' } }], steps: [{ id: randomUUID(), text: { zh: '牛肉加白胡椒粉抓匀。' } }] });
  const args = [script, 'run', '--api', base, '--dir', planDir, '--generator', 'file'];

  await execute(process.execPath, args);
  const folder = join(planDir, 'batches', '001');
  const input = await readFile(join(folder, 'input.json'), 'utf8');
  for (const secret of ['PRIVATE_SOURCE_SENTINEL', 'AUTHOR_SENTINEL', 'private.example.test', recipe.id, source.id]) assert.equal(input.includes(secret), false, secret);
  assert.deepEqual(JSON.parse(input).dishes[0].rows, [{ ref: 'r1', name: '牛里脊' }, { ref: 'r2', name: '白胡椒粉', original: '来点' }]);

  const answer = { items: [{ ref: 's1', course: 'main', composition: 'meat', basis: '牛肉为主料的热菜', rows: [
    { ref: 'r1', role: 'main', roleBasis: '牛里脊是成菜主体', identity: { status: 'identified', category: 'meat', base: '牛肉', part: '里脊', standardName: { zh: '牛里脊' }, basis: '行名为牛里脊' } },
    { ref: 'r2', role: 'seasoning', roleBasis: '白胡椒粉用于抓匀调味', identity: { status: 'identified', category: 'spice', base: '白胡椒', form: '粉', standardName: { zh: '白胡椒粉' }, basis: '行名为白胡椒粉' } }] }] };
  const offContract = structuredClone(answer);
  offContract.items[0].rows[0].qty = { value: '40', unit: 'g' };
  await writeFile(join(folder, 'output.json'), JSON.stringify(offContract));
  await assert.rejects(execute(process.execPath, args), /exit code 1|Command failed/);
  assert.equal(existsSync(join(folder, 'receipt.json')), false, 'an answer with an amount is never written');

  await writeFile(join(folder, 'output.json'), JSON.stringify(answer));
  await execute(process.execPath, args);
  const receipt = JSON.parse(await readFile(join(folder, 'receipt.json'), 'utf8'));
  assert.equal(receipt.items[0].revision.version, 2);
  const saved = await (await fetch(`${base}/api/v1/recipes/${recipe.id}`)).json();
  assert.deepEqual(saved.recipe.ingredients.map(row => row.role), ['main', 'seasoning']);
  const report = JSON.parse(await readFile(join(planDir, 'report.json'), 'utf8'));
  // Roles and the dish class are done; the two new mappings wait for a chef or admin to adopt them (ADR-0013 §6).
  assert.deepEqual(report.pending.flatMap(item => item.rows.map(row => row.ingredient)), ['proposed', 'proposed']);
  assert.equal(report.proposals.groups, 2);
  assert.match(await readFile(join(planDir, 'report.md'), 'utf8'), /1 道已存菜，2 行食材/);

  await execute(process.execPath, args);
  assert.equal((await (await fetch(`${base}/api/v1/recipes/${recipe.id}`)).json()).version, 2, 'a rerun replays the receipt and writes nothing');
});

// Sol's review of d62bdb2 (finding 2): the job sent only the first 30 steps, each cut at 240 characters, and a dish
// judgment made on that partial view was saved for the whole version. Every step now goes in full; a dish too large to
// send whole is not judged at all (its rows still are), and the run says so.
// Sol's review of 17c1ae5 (finding 1) and Astra's boundary (catalog-17c1ae5.json): a dish goes whole or not at all. The
// job measures the input it would send; 40,000 characters go with all 41 steps, 40,001 are not sent, rows included, and stay
// open for a person. Every item states the digest of what it sent, which the library checks.
test('the job sends a dish whole or not at all: 40,000 characters go with every step, 40,001 stay open, rows included', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-job-steps-'));
  const planDir = await mkdtemp(join(tmpdir(), 'kb-job-steps-plan-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); await rm(planDir, { recursive: true, force: true }); });
  const send = async (method, path, body, headers = {}) => { const response = await fetch(`${base}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID(), ...headers }, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text()); return response.json(); };
  const view = async id => (await (await fetch(`${base}/api/v1/kitchen/subjects?scope=all`)).json()).items.find(s => s.subject.recipeId === id);
  const long = '先把黄瓜洗净，'.repeat(60);
  const steps = [...Array.from({ length: 30 }, (_, i) => ({ id: randomUUID(), text: { zh: i === 1 ? long : `第${i + 1}步，翻拌。` } })), { id: randomUUID(), text: { zh: '最后加入炒香的肉末拌匀。' } }];
  const full = await send('POST', '/recipes', { title: { zh: '工程夹具·三十一步拌黄瓜' }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }], steps });
  // A dish of exactly this many characters as the job measures them, its 41st step saying what 「配料」 is.
  const sized = async (title, target) => {
    const made = await send('POST', '/recipes', { title: { zh: title }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }, { id: randomUUID(), name: { zh: '配料' }, amount: { kind: 'unknown' } }],
      steps: ['翻', '翻', ...Array.from({ length: 38 }, (_, i) => `第${i + 3}步，翻拌。`), '配料是虾皮，只提鲜。'].map(zh => ({ id: randomUUID(), text: { zh } })) });
    const detail = await (await fetch(`${base}/api/v1/recipes/${made.id}`)).json();
    const extra = target - inputSize(dishInput(await view(made.id))); // two filler steps, each at most 20,000 characters
    detail.recipe.steps[0].text = { zh: '翻'.repeat(1 + Math.ceil(extra / 2)) };
    detail.recipe.steps[1].text = { zh: '翻'.repeat(1 + Math.floor(extra / 2)) };
    await send('PUT', `/recipes/${made.id}`, detail.recipe, { 'If-Match': `"v${detail.version}"` });
    assert.equal(inputSize(dishInput(await view(made.id))), target, title);
    return made;
  };
  const fits = await sized('工程夹具·恰好四万', 40000), over = await sized('工程夹具·四万零一', 40001);
  const args = [script, 'run', '--api', base, '--dir', planDir, '--generator', 'file'];
  const first = await execute(process.execPath, args);
  assert.match(first.stdout, /1 dishes are too large to send whole and are not sent: 工程夹具·四万零一/);
  const folder = join(planDir, 'batches', '001');
  const input = JSON.parse(await readFile(join(folder, 'input.json'), 'utf8'));
  const byTitle = Object.fromEntries(input.dishes.map(dish => [dish.title, dish]));
  assert.deepEqual(Object.keys(byTitle).sort(), ['工程夹具·三十一步拌黄瓜', '工程夹具·恰好四万'].sort(), 'never a dish in part, rows included');
  assert.equal(byTitle['工程夹具·三十一步拌黄瓜'].steps.length, 31, 'all 31 steps');
  assert.equal(byTitle['工程夹具·三十一步拌黄瓜'].steps[1], long, 'a long step is not cut');
  assert.equal(byTitle['工程夹具·恰好四万'].steps.length, 41, '40,000 characters go whole');
  assert.equal(byTitle['工程夹具·恰好四万'].steps[40], '配料是虾皮，只提鲜。');
  const answer = { items: input.dishes.map(dish => ({ ref: dish.ref, course: 'side', composition: 'mixed', basis: '工程夹具', standalone: true, containsAnimalIngredients: true, animalBasis: '肉末或虾皮',
    rows: dish.rows.map(row => ({ ref: row.ref, role: row.name === '配料' ? 'seasoning' : 'main', roleBasis: '工程夹具', animal: row.name === '配料' ? 'flesh' : 'none', identity: { status: 'undetermined', reason: '工程夹具' } })) })) };
  await writeFile(join(folder, 'output.json'), JSON.stringify(answer));
  await execute(process.execPath, args);
  const request = JSON.parse(await readFile(join(folder, 'request.json'), 'utf8'));
  assert.equal(request.generator.version, '3');
  for (const item of request.items) assert.match(item.input?.digest ?? '', /^[0-9a-f]{64}$/, 'each item says what it sent');
  const eligibility = async id => (await (await fetch(`${base}/api/v1/recipes/${id}/classification`)).json()).eligibility;
  assert.deepEqual([(await eligibility(full.id)).status, (await eligibility(full.id)).containsAnimalIngredients], ['valid', true]);
  assert.equal((await eligibility(fits.id)).status, 'valid', 'checked against its own content and accepted');
  assert.equal((await eligibility(over.id)).status, 'missing', 'judged on nothing partial: still open');
  assert.deepEqual((await view(over.id)).rows.map(row => row.role.status), ['missing', 'missing'], 'its rows were not asked either');
  const report = await readFile(join(planDir, 'report.md'), 'utf8');
  assert.match(report, /过长未送出（整道待人工）：工程夹具·四万零一/);
  assert.match(report, /完整做法/);
});

// Astra's boundary (catalog-17c1ae5.json): 39,999 characters fit, but the name-conflict retry adds a hint to the row it
// re-asks, and with it the dish no longer fits. The retry leaves that dish open instead of sending it without steps, and
// goes on with the rest.
test('a name-conflict retry whose hint takes a dish over the limit leaves it open; the other dish is retried', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-job-hint-'));
  const planDir = await mkdtemp(join(tmpdir(), 'kb-job-hint-plan-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); await rm(planDir, { recursive: true, force: true }); });
  const send = async (method, path, body, headers = {}) => { const response = await fetch(`${base}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID(), ...headers }, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text()); return response.json(); };
  const view = async id => (await (await fetch(`${base}/api/v1/kitchen/subjects?scope=all`)).json()).items.find(s => s.subject.recipeId === id);
  const made = await send('POST', '/recipes', { title: { zh: '工程夹具·差一字四万' }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }, { id: randomUUID(), name: { zh: '配料' }, amount: { kind: 'unknown' } }],
    steps: ['翻', '翻', ...Array.from({ length: 38 }, (_, i) => `第${i + 3}步，翻拌。`), '配料是虾皮，只提鲜。'].map(zh => ({ id: randomUUID(), text: { zh } })) });
  const detail = await (await fetch(`${base}/api/v1/recipes/${made.id}`)).json();
  const extra = 39999 - inputSize(dishInput(await view(made.id)));
  detail.recipe.steps[0].text = { zh: '翻'.repeat(1 + Math.ceil(extra / 2)) };
  detail.recipe.steps[1].text = { zh: '翻'.repeat(1 + Math.floor(extra / 2)) };
  await send('PUT', `/recipes/${made.id}`, detail.recipe, { 'If-Match': `"v${detail.version}"` });
  assert.equal(inputSize(dishInput(await view(made.id))), 39999);
  const small = await send('POST', '/recipes', { title: { zh: '工程夹具·拍黄瓜' }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }], steps: [{ id: randomUUID(), text: { zh: '拍碎拌匀。' } }] });
  const args = [script, 'run', '--api', base, '--dir', planDir, '--generator', 'file'];
  await execute(process.execPath, args);
  const folder = join(planDir, 'batches', '001');
  const input = JSON.parse(await readFile(join(folder, 'input.json'), 'utf8'));
  assert.equal(input.dishes.find(dish => dish.title === '工程夹具·差一字四万').steps.length, 41, '39,999 characters go whole in the first pass');
  // One standard name for two identities: both rows become a name conflict, which the retry re-asks with a hint.
  const identity = (category, base, name) => ({ status: 'identified', category, base, standardName: { zh: name }, basis: '工程夹具' });
  await writeFile(join(folder, 'output.json'), JSON.stringify({ items: input.dishes.map(dish => ({ ref: dish.ref, course: 'side', composition: 'mixed', basis: '工程夹具', standalone: true, containsAnimalIngredients: false,
    rows: dish.rows.map(row => ({ ref: row.ref, role: 'main', roleBasis: '工程夹具', animal: 'none',
      identity: dish.title === '工程夹具·拍黄瓜' ? identity('vegetable', '黄瓜', '黄瓜') : row.name === '配料' ? identity('seafood', '虾皮', '黄瓜') : { status: 'undetermined', reason: '工程夹具' } })) })) }));
  const second = await execute(process.execPath, args);
  assert.equal((await view(made.id)).rows[1].ingredient.reason, 'name-conflict');
  assert.match(second.stdout, /name-conflict retry: 1 dishes are too large to send whole and are not sent: 工程夹具·差一字四万/);
  const retryInput = JSON.parse(await readFile(join(planDir, 'retry', 'batches', '001', 'input.json'), 'utf8'));
  assert.deepEqual(retryInput.dishes.map(dish => dish.title), ['工程夹具·拍黄瓜'], 'only the dish that still fits with its hint');
  assert.ok(retryInput.dishes[0].rows[0].conflict, 'with its hint');
  assert.equal((await view(made.id)).rows[1].ingredient.reason, 'name-conflict', 'left as it was: no proposal from a cut input');
});
