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
test('the job sends every step in full; a dish too large to send whole keeps its dish judgment open', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-job-steps-'));
  const planDir = await mkdtemp(join(tmpdir(), 'kb-job-steps-plan-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); await rm(planDir, { recursive: true, force: true }); });
  const post = async body => { const response = await fetch(`${base}/api/v1/recipes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
    assert.equal(response.status, 201, await response.clone().text()); return response.json(); };
  const long = '先把黄瓜洗净，'.repeat(60);
  const steps = [...Array.from({ length: 30 }, (_, i) => ({ id: randomUUID(), text: { zh: i === 1 ? long : `第${i + 1}步，翻拌。` } })), { id: randomUUID(), text: { zh: '最后加入炒香的肉末拌匀。' } }];
  const full = await post({ title: { zh: '工程夹具·三十一步拌黄瓜' }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }], steps });
  const huge = await post({ title: { zh: '工程夹具·超长做法' }, ingredients: [{ id: randomUUID(), name: { zh: '豆腐' }, amount: { kind: 'unknown' } }],
    steps: Array.from({ length: 3 }, () => ({ id: randomUUID(), text: { zh: '慢慢翻炒豆腐，'.repeat(2200) } })) });
  const args = [script, 'run', '--api', base, '--dir', planDir, '--generator', 'file'];
  const first = await execute(process.execPath, args);
  assert.match(first.stdout, /1 dishes are too large to send whole; their dish judgment stays open: 工程夹具·超长做法/);
  const folder = join(planDir, 'batches', '001');
  const input = JSON.parse(await readFile(join(folder, 'input.json'), 'utf8'));
  const byTitle = Object.fromEntries(input.dishes.map(dish => [dish.title, dish]));
  assert.equal(byTitle['工程夹具·三十一步拌黄瓜'].steps.length, 31, 'all 31 steps');
  assert.equal(byTitle['工程夹具·三十一步拌黄瓜'].steps[1], long, 'a long step is not cut');
  assert.equal(byTitle['工程夹具·三十一步拌黄瓜'].steps[30], '最后加入炒香的肉末拌匀。');
  assert.equal(byTitle['工程夹具·超长做法'].steps, undefined, 'never a partial view of the steps');
  const answer = { items: input.dishes.map(dish => ({ ref: dish.ref, course: 'side', composition: 'mixed', basis: '工程夹具', standalone: true, containsAnimalIngredients: true, animalBasis: '第31步有肉末',
    rows: dish.rows.map(row => ({ ref: row.ref, role: 'main', roleBasis: '工程夹具', animal: 'none', identity: { status: 'undetermined', reason: '工程夹具' } })) })) };
  await writeFile(join(folder, 'output.json'), JSON.stringify(answer));
  await execute(process.execPath, args);
  const eligibility = async detail => (await (await fetch(`${base}/api/v1/recipes/${detail.id}/classification`)).json()).eligibility;
  assert.deepEqual([(await eligibility(full)).status, (await eligibility(full)).containsAnimalIngredients], ['valid', true]);
  assert.equal(JSON.parse(await readFile(join(folder, 'request.json'), 'utf8')).generator.version, '2', 'the job says it sent every step');
  assert.equal((await eligibility(huge)).status, 'missing', 'judged on nothing partial: still open');
  const report = await readFile(join(planDir, 'report.md'), 'utf8');
  assert.match(report, /过长未整道送出（菜判断保持待定）：工程夹具·超长做法/);
  assert.match(report, /完整做法/);
});
