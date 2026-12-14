import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../apps/api/app.mjs';
import { dishFingerprint, rowFingerprint } from '../../apps/api/kitchen-locator.mjs';

const execute = promisify(execFile);
const script = process.env.KITCHEN_CLASSIFY_SCRIPT ?? fileURLToPath(new URL('../../scripts/kitchen-classify.mjs', import.meta.url));
const GENERATOR = { name: 'kitchen-classify', version: '1', model: 'engineering-fixture', instructions: '0'.repeat(64) };

// Sol's review of 27040f9, finding 5, and bc59641: the name-conflict retry must wait, resume after an interruption,
// record a failure and pick up again, like the first pass; a lost receipt is replayed by the same request key.
test('the name-conflict retry waits, resumes, records a failure, recovers, and replays by request key', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-resume-'));
  const planDir = await mkdtemp(join(tmpdir(), 'kb-resume-plan-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); await rm(planDir, { recursive: true, force: true }); });
  const send = async (method, path, body, client = 'web', status = method === 'POST' ? 201 : 200) => {
    const response = await fetch(`${base}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', ...(method === 'GET' ? {} : { 'X-KB-Client': client, 'Idempotency-Key': randomUUID() }) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const row = zh => ({ id: randomUUID(), name: { zh }, amount: { kind: 'unknown' } });
  const steps = () => [{ id: randomUUID(), text: { zh: '翻炒。' } }];

  // An adopted 生姜 (base 姜) exists before the job runs.
  const first = await send('POST', '/recipes', { title: { zh: '工程夹具·姜汁菜心' }, ingredients: [row('生姜')], steps: steps() });
  const r = first.recipe;
  await send('POST', '/kitchen/batches', { batchVersion: '1', generator: GENERATOR, items: [{ subject: { kind: 'recipe', recipeId: first.id, version: first.version },
    dish: { fingerprint: dishFingerprint(r), course: 'side', composition: 'vegetable', basis: '工程夹具' },
    rows: [{ rowId: r.ingredients[0].id, fingerprint: rowFingerprint(r, r.ingredients[0]), role: 'seasoning', roleBasis: '工程夹具',
      identity: { status: 'identified', category: 'vegetable', base: '姜', standardName: { zh: '生姜' }, basis: '工程夹具' } }] }] }, 'agent');
  const preview = await send('GET', '/kitchen/proposals');
  await send('POST', '/kitchen/adoptions', { groups: preview.groups.map(({ key, digest }) => ({ key, digest })), operator: '工程测试·师傅（非真实）' });
  const target = await send('POST', '/recipes', { title: { zh: '工程夹具·姜粉汤' }, ingredients: [row('姜粉'), row('盐')], steps: steps() });

  const args = [script, 'run', '--api', base, '--dir', planDir, '--generator', 'file'];
  const run = async () => { try { const { stdout } = await execute(process.execPath, args); return { code: 0, stdout }; } catch (error) { return { code: error.code, stdout: error.stdout }; } };
  const answer = (input, identities) => ({ items: input.dishes.map(dish => ({ ref: dish.ref, course: 'soup', composition: 'vegetable', basis: '工程夹具',
    rows: dish.rows.map(item => ({ ref: item.ref, role: item.name === '盐' ? 'seasoning' : 'main', roleBasis: '工程夹具', identity: identities[item.name] })) })) });
  const spice = (form, standard) => ({ status: 'identified', category: 'spice', base: '姜', form, standardName: { zh: standard }, basis: '工程夹具' });
  const salt = { status: 'identified', category: 'salt', base: '盐', standardName: { zh: '盐' }, basis: '工程夹具' };
  const firstBatch = join(planDir, 'batches', '001'), retryBatch = join(planDir, 'retry', 'batches', '001');

  assert.equal((await run()).code, 0);
  // The first answer names 姜粉 「生姜」, a name the adopted record already has: a name conflict.
  await writeFile(join(firstBatch, 'output.json'), JSON.stringify(answer(JSON.parse(await readFile(join(firstBatch, 'input.json'), 'utf8')), { 姜粉: spice('粉', '生姜'), 盐: salt })));
  let step = await run();
  assert.equal(step.code, 0, step.stdout);
  assert.ok(existsSync(join(firstBatch, 'receipt.json')));
  assert.match(step.stdout, /retrying 1 dishes with name conflicts/);
  assert.match(step.stdout, /waiting for agent answers in:[\s\S]*retry/, 'the retry waits for its answer instead of ending the run');
  const retryInput = JSON.parse(await readFile(join(retryBatch, 'input.json'), 'utf8'));
  assert.match(JSON.stringify(retryInput), /现有标准食材「生姜」/, 'the retry tells the model which name is taken');
  let report = JSON.parse(await readFile(join(planDir, 'report.json'), 'utf8'));
  assert.deepEqual(report.run.retry.map(b => b.state), ['waiting']);

  // Interrupted before the answer came: the next run resumes the same retry, it does not skip it or plan another.
  step = await run();
  assert.equal(step.code, 0);
  assert.match(step.stdout, /resuming the name-conflict retry: 1 batches/);
  assert.equal(existsSync(join(planDir, 'retry', 'batches', '002')), false);

  // A bad answer is a recorded failure with its reason, and the run says so.
  const bad = answer(retryInput, { 姜粉: spice('粉', '姜粉'), 盐: salt });
  bad.items[0].rows[0].qty = { value: '5', unit: 'g' };
  await writeFile(join(retryBatch, 'output.json'), JSON.stringify(bad));
  step = await run();
  assert.equal(step.code, 1, 'a failed retry batch fails the run');
  assert.match(JSON.parse(await readFile(join(retryBatch, 'error.json'), 'utf8')).error, /off-contract answer/);
  assert.match(await readFile(join(planDir, 'report.md'), 'utf8'), /名称冲突重试：1 批，\{"failed":1\}[\s\S]*第 001 批失败：off-contract answer/);
  assert.equal(existsSync(join(retryBatch, 'receipt.json')), false);

  // Corrected: the retry goes through, the failure mark is cleared, and the row now proposes its own name.
  await writeFile(join(retryBatch, 'output.json'), JSON.stringify(answer(retryInput, { 姜粉: spice('粉', '姜粉'), 盐: salt })));
  step = await run();
  assert.equal(step.code, 0, step.stdout);
  assert.ok(existsSync(join(retryBatch, 'receipt.json')));
  assert.equal(existsSync(join(retryBatch, 'error.json')), false);
  const binding = async () => (await send('GET', `/recipes/${target.id}/classification`)).rows.find(item => item.name.zh === '姜粉').binding;
  assert.deepEqual([(await binding()).state, (await binding()).standardName], ['proposed', '姜粉']);
  report = JSON.parse(await readFile(join(planDir, 'report.json'), 'utf8'));
  assert.deepEqual([report.run.first.map(b => b.state), report.run.retry.map(b => b.state)], [['done'], ['done']]);
  assert.match(await readFile(join(planDir, 'report.md'), 'utf8'), /实际发给模型：.*标准目录的标准名、身份属性（类别、基名、部位、形态、品种）与别名。本次标准目录 1 条/);

  // A receipt lost after the write: the same request key replays it, with no new batch and no new revision.
  const receipt = JSON.parse(await readFile(join(retryBatch, 'receipt.json'), 'utf8'));
  const before = { batches: (await send('GET', '/kitchen/report')).batches, version: (await send('GET', `/recipes/${target.id}`)).version };
  await unlink(join(retryBatch, 'receipt.json'));
  await unlink(join(firstBatch, 'receipt.json'));
  assert.equal((await run()).code, 0);
  assert.equal(JSON.parse(await readFile(join(retryBatch, 'receipt.json'), 'utf8')).batchId, receipt.batchId, 'the same receipt comes back');
  assert.deepEqual({ batches: (await send('GET', '/kitchen/report')).batches, version: (await send('GET', `/recipes/${target.id}`)).version }, before);
});
