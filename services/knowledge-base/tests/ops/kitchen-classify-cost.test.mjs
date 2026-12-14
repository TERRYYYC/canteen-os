import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../apps/api/app.mjs';
import { fakeClaude, lines, until } from './fake-claude.mjs';

const script = fileURLToPath(new URL('../../scripts/kitchen-classify.mjs', import.meta.url));

async function library(t, titles, rows = ['黄瓜']) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-cost-')), planDir = await mkdtemp(join(tmpdir(), 'kb-cost-plan-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); for (const dir of [dataDir, planDir]) await rm(dir, { recursive: true, force: true }); });
  for (const zh of titles) {
    const response = await fetch(`${base}/api/v1/recipes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ title: { zh }, ingredients: rows.map(name => ({ id: randomUUID(), name: { zh: name }, amount: { kind: 'unknown' } })), steps: [{ id: randomUUID(), text: { zh: '拍碎拌匀。' } }] }) });
    assert.equal(response.status, 201, await response.clone().text());
  }
  return { base, planDir, costLog: join(planDir, 'costs.jsonl') };
}

// Astra (thread_mxmm4ezkthgccybt#0001797236354725-000763-05319f7b): what a finished model call cost is kept the moment it
// returns, so a run interrupted later still has it. Only the fake CLI, never a paid call.
test('each finished model call\'s cost is kept as it returns; an interrupted run keeps the calls that finished', async t => {
  const { base, planDir, costLog } = await library(t, ['工程夹具·甲', '工程夹具·乙']);
  const fake = await fakeClaude({ FAKE_CLAUDE_HANG_AFTER: '1', FAKE_CLAUDE_COST: '0.0123' });
  const child = spawn(process.execPath, [script, 'run', '--api', base, '--dir', planDir, '--yes', '--batch-size', '1', '--cost-log', costLog], { env: fake.env, detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
  await until(async () => (await fake.calls()) === 2); // the first call returned; the second hangs
  await until(async () => (await lines(costLog)).length === 1);
  process.kill(-child.pid, 'SIGKILL');
  await new Promise(resolve => child.once('exit', resolve));
  const kept = await lines(costLog);
  assert.equal(kept.length, 1, 'the call that finished, and only it');
  assert.equal(kept[0].costUSD, 0.0123);
  assert.equal(kept[0].batch, 1);
  assert.equal(kept[0].model, 'fake-model');
  assert.equal(JSON.parse(await readFile(join(planDir, 'state.json'), 'utf8')).cost, 0.0123, 'the plan has it too, written when the call returned');
});

// A cost the CLI did not report is unknown: recorded as null and shown as unknown, never added as 0.
test('a cost the CLI does not report is recorded as unknown, never as 0', async t => {
  const { base, planDir, costLog } = await library(t, ['工程夹具·丙']);
  const fake = await fakeClaude({ FAKE_CLAUDE_COST: 'none' });
  await new Promise((resolve, reject) => execFile(process.execPath, [script, 'run', '--api', base, '--dir', planDir, '--yes', '--cost-log', costLog], { env: fake.env },
    (error, stdout) => (error ? reject(error) : resolve(stdout))));
  const kept = await lines(costLog);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].costUSD, null, 'unknown, not 0');
  const state = JSON.parse(await readFile(join(planDir, 'state.json'), 'utf8'));
  assert.equal(state.costUnknownCalls, 1);
  assert.match(await readFile(join(planDir, 'report.md'), 'utf8'), /1 次调用费用未知/);
});

// Sol's review of 890fdba (finding 3): the CLI printed its cost and then exited with an error; that cost was recorded as
// unknown on each of the three attempts. A cost the call returned is kept before its exit status is handled.
test('a cost the CLI printed before exiting with an error is kept, attempt by attempt', async t => {
  const { base, planDir, costLog } = await library(t, ['工程夹具·丁']);
  const fake = await fakeClaude({ FAKE_CLAUDE_EXIT: '1', FAKE_CLAUDE_COST: '0.0123' });
  const code = await new Promise(resolve => execFile(process.execPath, [script, 'run', '--api', base, '--dir', planDir, '--yes', '--cost-log', costLog], { env: fake.env }, error => resolve(error ? error.code : 0)));
  assert.equal(code, 1, 'the batch failed');
  const kept = await lines(costLog);
  assert.deepEqual(kept.map(line => [line.attempt, line.costUSD]), [[1, 0.0123], [2, 0.0123], [3, 0.0123]]);
  const state = JSON.parse(await readFile(join(planDir, 'state.json'), 'utf8'));
  assert.ok(Math.abs(state.cost - 0.0369) < 1e-9, String(state.cost));
  assert.equal(state.costUnknownCalls ?? 0, 0);
});

// Sol's review of 79859b7: the name-conflict retry was stopped after some of its batches had their receipts. Resuming it
// built the retry again from the plan's total before the retry, so what its finished batches cost went missing from the
// plan and the report. A resumed retry carries on from what it recorded; a batch with its receipt is not asked again, so
// it counts once. Each dish here has a 黄瓜 and a 虾皮 row that the fake offers the same standard name, so every dish
// goes to the retry; one batch per dish.
test('a name-conflict retry stopped part way and resumed keeps what its finished batches cost, unknown calls included', async t => {
  const { base, planDir, costLog } = await library(t, ['工程夹具·甲', '工程夹具·乙', '工程夹具·丙'], ['黄瓜', '虾皮']);
  const args = [script, 'run', '--api', base, '--dir', planDir, '--yes', '--batch-size', '1', '--cost-log', costLog];
  // Calls 1–3: the first pass. 4–5: the first two retry batches, the second reporting no cost. 6: the third, cut off.
  // 7: the third again, after resuming.
  const fake = await fakeClaude({ FAKE_CLAUDE_IDENTITY: 'conflict', FAKE_CLAUDE_COSTS: '0.0123,0.0123,0.0123,0.0123,none,0.0123,0.0123' });
  const child = spawn(process.execPath, args, { env: { ...fake.env, FAKE_CLAUDE_HANG_AFTER: '5' }, detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
  await until(async () => (await fake.calls()) === 6 && existsSync(join(planDir, 'retry', 'batches', '002', 'receipt.json')));
  process.kill(-child.pid, 'SIGKILL');
  await new Promise(resolve => child.once('exit', resolve));
  const resumed = await new Promise(resolve => execFile(process.execPath, args, { env: fake.env }, (error, stdout) => resolve({ code: error ? error.code : 0, stdout })));
  assert.equal(resumed.code, 0, resumed.stdout);
  assert.equal(await fake.calls(), 7, 'only the unfinished retry batch was asked again');
  assert.deepEqual((await lines(costLog)).map(line => [line.pass, line.batch, line.costUSD]),
    [['first', 1, 0.0123], ['first', 2, 0.0123], ['first', 3, 0.0123], ['retry', 1, 0.0123], ['retry', 2, null], ['retry', 3, 0.0123]]);
  const state = JSON.parse(await readFile(join(planDir, 'state.json'), 'utf8'));
  assert.ok(Math.abs(state.cost - 0.0615) < 1e-9, `the plan's total: ${state.cost}`);
  assert.equal(state.costUnknownCalls, 1, 'and its call of unknown cost');
  assert.match(await readFile(join(planDir, 'report.md'), 'utf8'), /模型费用：\$0\.06，另有 1 次调用费用未知/);
});
