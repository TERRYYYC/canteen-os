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
import { dishInput, inputSize } from '../../apps/api/kitchen-input.mjs';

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

// Sol's review of 510c615 (finding 4): a plan made before full steps (d62bdb2) stored inputs cut at 30 steps. Resuming it
// must not post a judgment made on that cut input: unfinished batches are rebuilt with full input, and a batch that may
// already have gone through gets its receipt back by its original key, without anything being applied again.
test('resuming a plan made before full steps rebuilds unfinished batches and only retrieves finished ones', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-legacy-'));
  const planDir = await mkdtemp(join(tmpdir(), 'kb-legacy-plan-')), doneDir = await mkdtemp(join(tmpdir(), 'kb-legacy-done-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); for (const dir of [dataDir, planDir, doneDir]) await rm(dir, { recursive: true, force: true }); });
  const post = async (path, body) => { const response = await fetch(`${base}/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
    assert.equal(response.status, 201, await response.clone().text()); return response.json(); };
  const steps = [...Array.from({ length: 30 }, (_, i) => ({ id: randomUUID(), text: { zh: `第${i + 1}步，翻拌。` } })), { id: randomUUID(), text: { zh: '最后加入炒香的肉末拌匀。' } }];
  const dish = await post('/recipes', { title: { zh: '工程夹具·旧计划三十一步' }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }], steps });
  const run = async dir => { try { const { stdout } = await execute(process.execPath, [script, 'run', '--api', base, '--dir', dir, '--generator', 'file']); return { code: 0, stdout }; } catch (error) { return { code: error.code, stdout: error.stdout }; } };
  const answer = (input, contains) => ({ items: input.dishes.map(item => ({ ref: item.ref, course: 'side', composition: 'vegetable', basis: '工程夹具', standalone: true, containsAnimalIngredients: contains,
    rows: item.rows.map(row => ({ ref: row.ref, role: 'main', roleBasis: '工程夹具', animal: 'none', identity: { status: 'undetermined', reason: '工程夹具' } })) })) });
  // Make a plan look like one written before full steps: no plan version, the stored input cut at 30 steps.
  const asLegacy = async dir => {
    const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
    delete state.planVersion;
    for (const s of state.batches.flat()) s.input.steps = s.input.steps.slice(0, 30);
    await writeFile(join(dir, 'state.json'), JSON.stringify(state));
    return state;
  };

  // 1. Unfinished: the old cut input and an answer made on it are set aside, never posted; full input is asked again.
  await run(planDir);
  const legacy = await asLegacy(planDir), folder = join(planDir, 'batches', '001');
  await writeFile(join(folder, 'input.json'), JSON.stringify({ registry: [], dishes: [{ ref: 's1', ...legacy.batches[0][0].input, rows: legacy.batches[0][0].input.rows.map((row, i) => ({ ref: `r${i + 1}`, ...row })) }] }));
  await writeFile(join(folder, 'output.json'), JSON.stringify(answer(JSON.parse(await readFile(join(folder, 'input.json'), 'utf8')), false)));
  let step = await run(planDir);
  assert.match(step.stdout, /made by an older job \(plan version 1\): 0 batches retrieved by their key, 1 rebuilt whole or not at all/);
  assert.equal(JSON.parse(await readFile(join(folder, 'input.json'), 'utf8')).dishes[0].steps.length, 31, 'asked again with every step');
  assert.equal(existsSync(join(folder, 'output.json')), false, 'the answer made on the cut input is set aside');
  assert.equal(existsSync(join(folder, 'receipt.json')), false);
  const eligibility = async () => (await (await fetch(`${base}/api/v1/recipes/${dish.id}/classification`)).json()).eligibility;
  assert.equal((await eligibility()).status, 'missing', 'nothing was judged on the cut input');
  assert.equal(JSON.parse(await readFile(join(planDir, 'state.json'), 'utf8')).planVersion, 3);

  // 2. Finished, receipt lost: retrieved by its original key; nothing is written again.
  await run(doneDir);
  const doneFolder = join(doneDir, 'batches', '001');
  await writeFile(join(doneFolder, 'output.json'), JSON.stringify(answer(JSON.parse(await readFile(join(doneFolder, 'input.json'), 'utf8')), true)));
  assert.equal((await run(doneDir)).code, 0);
  const receipt = JSON.parse(await readFile(join(doneFolder, 'receipt.json'), 'utf8'));
  const before = { batches: (await (await fetch(`${base}/api/v1/kitchen/report`)).json()).batches, version: (await (await fetch(`${base}/api/v1/recipes/${dish.id}`)).json()).version };
  await asLegacy(doneDir);
  await unlink(join(doneFolder, 'receipt.json'));
  step = await run(doneDir);
  assert.match(step.stdout, /made by an older job \(plan version 1\): 1 batches retrieved by their key, 0 rebuilt whole or not at all/);
  assert.equal(JSON.parse(await readFile(join(doneFolder, 'receipt.json'), 'utf8')).batchId, receipt.batchId);
  assert.deepEqual({ batches: (await (await fetch(`${base}/api/v1/kitchen/report`)).json()).batches, version: (await (await fetch(`${base}/api/v1/recipes/${dish.id}`)).json()).version }, before);
});

// Sol's review of 17c1ae5 (finding 1) and Astra's list (saved, unfinished plans): the version-2 job planned a dish too large
// to send whole as its rows without steps. Resuming such a plan rebuilds the unsent batch by today's rule, whole or not at
// all: the stripped dish is left open, the answer made on it is set aside, and the normal dish beside it goes on.
test('resuming a plan the version-2 job saved rebuilds its unsent batch whole or not at all', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-v2plan-'));
  const planDir = await mkdtemp(join(tmpdir(), 'kb-v2plan-plan-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); for (const dir of [dataDir, planDir]) await rm(dir, { recursive: true, force: true }); });
  const send = async (method, path, body, headers = {}) => { const response = await fetch(`${base}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID(), ...headers }, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text()); return response.json(); };
  const view = async id => (await (await fetch(`${base}/api/v1/kitchen/subjects?scope=all`)).json()).items.find(s => s.subject.recipeId === id);
  const normal = await send('POST', '/recipes', { title: { zh: '工程夹具·拍黄瓜' }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }], steps: [{ id: randomUUID(), text: { zh: '拍碎拌匀。' } }] });
  const over = await send('POST', '/recipes', { title: { zh: '工程夹具·四万零一' }, ingredients: [{ id: randomUUID(), name: { zh: '黄瓜' }, amount: { kind: 'unknown' } }, { id: randomUUID(), name: { zh: '配料' }, amount: { kind: 'unknown' } }],
    steps: ['翻', '翻', ...Array.from({ length: 38 }, (_, i) => `第${i + 3}步，翻拌。`), '配料是虾皮，只提鲜。'].map(zh => ({ id: randomUUID(), text: { zh } })) });
  const detail = await (await fetch(`${base}/api/v1/recipes/${over.id}`)).json();
  const extra = 40001 - inputSize(dishInput(await view(over.id)));
  detail.recipe.steps[0].text = { zh: '翻'.repeat(1 + Math.ceil(extra / 2)) };
  detail.recipe.steps[1].text = { zh: '翻'.repeat(1 + Math.floor(extra / 2)) };
  await send('PUT', `/recipes/${over.id}`, detail.recipe, { 'If-Match': `"v${detail.version}"` });
  const run = async () => { try { const { stdout } = await execute(process.execPath, [script, 'run', '--api', base, '--dir', planDir, '--generator', 'file']); return { code: 0, stdout }; } catch (error) { return { code: error.code, stdout: error.stdout }; } };
  await run();
  // As the version-2 job saved it: plan version 2, and the large dish in the batch as its rows without steps, rows asked.
  const state = JSON.parse(await readFile(join(planDir, 'state.json'), 'utf8')), v = await view(over.id);
  const stripped = dishInput(v); delete stripped.steps;
  state.planVersion = 2;
  for (const s of state.batches.flat()) delete s.digest;
  state.batches[0].push({ subject: v.subject, title: v.title, dishFingerprint: v.dish.fingerprint, dishGap: false, tooLong: true, size: inputSize(stripped),
    rows: v.rows.map(row => ({ rowId: row.rowId, fingerprint: row.fingerprint, gap: true })), input: stripped });
  await writeFile(join(planDir, 'state.json'), JSON.stringify(state));
  const folder = join(planDir, 'batches', '001');
  const oldInput = { registry: [], dishes: state.batches[0].map((s, i) => ({ ref: `s${i + 1}`, ...s.input, rows: s.input.rows.map((row, j) => ({ ref: `r${j + 1}`, ...row })) })) };
  await writeFile(join(folder, 'input.json'), JSON.stringify(oldInput));
  await writeFile(join(folder, 'output.json'), JSON.stringify({ items: oldInput.dishes.map(dish => ({ ref: dish.ref, course: 'side', composition: 'vegetable', basis: '工程夹具', standalone: true, containsAnimalIngredients: false,
    rows: dish.rows.map(row => ({ ref: row.ref, role: 'main', roleBasis: '工程夹具', animal: 'none', identity: { status: 'identified', category: 'vegetable', base: '黄瓜', standardName: { zh: '黄瓜' }, basis: '工程夹具' } })) })) }));
  const step = await run();
  assert.match(step.stdout, /made by an older job \(plan version 2\): 0 batches retrieved by their key, 1 rebuilt whole or not at all/);
  assert.match(step.stdout, /1 dishes are too large to send whole and are not sent: 工程夹具·四万零一/);
  const rebuilt = JSON.parse(await readFile(join(folder, 'input.json'), 'utf8'));
  assert.deepEqual(rebuilt.dishes.map(dish => dish.title), ['工程夹具·拍黄瓜'], 'the stripped dish is not asked again in part');
  assert.equal(existsSync(join(folder, 'output.json')), false, 'the answer made on the stripped dish is set aside');
  assert.deepEqual((await view(over.id)).rows.map(row => [row.role.status, row.ingredient.status]), [['missing', 'missing'], ['missing', 'missing']], 'nothing about its rows was written');
  const saved = JSON.parse(await readFile(join(planDir, 'state.json'), 'utf8'));
  assert.equal(saved.planVersion, 3);
  assert.match(saved.batches[0][0].digest ?? '', /^[0-9a-f]{64}$/, 'the rebuilt dish says what it will send');
});
