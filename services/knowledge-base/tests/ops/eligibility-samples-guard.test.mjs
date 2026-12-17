import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { fakeClaude, lines, until } from './fake-claude.mjs';

const generator = fileURLToPath(new URL('../fixtures/kitchen-catalog/make-eligibility-samples.mjs', import.meta.url));
const committed = fileURLToPath(new URL('../fixtures/kitchen-catalog/eligibility-samples.json', import.meta.url));
const run = (args, env) => new Promise(resolve => execFile(process.execPath, [generator, ...args], { env, timeout: 120000 },
  (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })));

// Astra (thread_mxmm4ezkthgccybt#0001797236354725-000763-05319f7b), after 05 started a paid run with --help on 2026-12-14:
// an automatic test, with the real CLI out of reach, that every argument list but --replay and --live exits with the usage
// before anything is set up, and that --replay works from the recorded answers alone.
test('the sample generator sets nothing up unless given --replay or --live; --replay never calls a model', async t => {
  const fake = await fakeClaude();
  const work = await mkdtemp(join(tmpdir(), 'samples-guard-'));
  t.after(async () => { for (const dir of [fake.bin, work]) await rm(dir, { recursive: true, force: true }); });
  for (const args of [[], ['--help'], ['--version'], ['--dry-run'], ['--model', 'none'], ['--replay', '--help'], ['--live', '--help'], ['--live', '--model'],
    ['--live', '--model', '--help'], ['--live', '--replay'], ['--live', '--model', 'x', '--help']]) {
    const scratch = await mkdtemp(join(work, 'tmp-'));
    const result = await run(args, { ...fake.env, TMPDIR: scratch, KB_SAMPLES_OUT: join(work, 'never.json') });
    assert.equal(result.code, 2, `exit 2 for ${JSON.stringify(args)}`);
    assert.match(result.stderr, /usage:/, JSON.stringify(args));
    assert.deepEqual(await readdir(scratch), [], `nothing set up for ${JSON.stringify(args)}`);
  }
  assert.equal(existsSync(join(work, 'never.json')), false);
  // --replay: the recorded answers only, written to a scratch copy, the committed record untouched.
  const before = await readFile(committed, 'utf8'), out = join(work, 'replayed.json');
  const replayed = await run(['--replay'], { ...fake.env, KB_SAMPLES_OUT: out });
  assert.equal(replayed.code, 0, replayed.stderr);
  assert.equal(await fake.calls(), 0, 'the CLI was never called');
  assert.equal(await readFile(committed, 'utf8'), before, 'the committed record is untouched');
  // The 19 reads 08 replays, the library's fresh recipe ids aside.
  const reads = samples => [...Object.values(samples.cases).map(c => c.eligibility), ...samples.cucumberDerived.flatMap(d => [d.beforeRejudge, d.afterRejudge, d.originalStillValid]),
    samples.rowSwap.beforeRejudge, samples.rowSwap.afterRejudge, samples.rowSwap.judgedStillValid].map(({ recipeId, ...read }) => read);
  assert.equal(reads(JSON.parse(before)).length, 19);
  assert.deepEqual(reads(JSON.parse(await readFile(out, 'utf8'))), reads(JSON.parse(before)));
});

// Astra (same message): a sample run interrupted part way keeps a record of what its finished calls cost, kept the moment
// each returns; it does not wait for the whole run to succeed. Tested with the fake CLI only.
test('an interrupted live sample run keeps what its finished calls cost', async t => {
  const fake = await fakeClaude({ FAKE_CLAUDE_HANG_AFTER: '1', FAKE_CLAUDE_COST: '0.0123' });
  const work = await mkdtemp(join(tmpdir(), 'samples-live-'));
  const out = join(work, 'eligibility-samples.json'), costs = join(work, 'eligibility-samples.costs.jsonl');
  const child = spawn(process.execPath, [generator, '--live'], { env: { ...fake.env, KB_SAMPLES_OUT: out }, detached: true, stdio: 'ignore' });
  t.after(async () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} for (const dir of [fake.bin, work]) await rm(dir, { recursive: true, force: true }); });
  await until(async () => (await fake.calls()) === 2, 60000); // the first call returned; the second hangs
  await until(async () => (await lines(costs)).length === 1);
  process.kill(-child.pid, 'SIGKILL');
  await new Promise(resolve => child.once('exit', resolve));
  const kept = await lines(costs);
  assert.equal(kept.length, 1, 'the call that finished, and only it');
  assert.equal(kept[0].costUSD, 0.0123);
  assert.equal(existsSync(out), false, 'the run did not finish, so no samples were written');
});

// Sol's review of 890fdba (finding 3): a sample run with a name-conflict retry summed only the first pass; the retry's calls
// were in the cost record but not in the samples. Every finished call of a run counts toward it. Fake CLI only.
test('a live sample run counts every call it made, its name-conflict retries included', async t => {
  const fake = await fakeClaude({ FAKE_CLAUDE_IDENTITY: 'conflict', FAKE_CLAUDE_COST: '0.0123' });
  const work = await mkdtemp(join(tmpdir(), 'samples-retry-'));
  t.after(async () => { for (const dir of [fake.bin, work]) await rm(dir, { recursive: true, force: true }); });
  const out = join(work, 'eligibility-samples.json'), costs = join(work, 'eligibility-samples.costs.jsonl');
  const result = await run(['--live'], { ...fake.env, KB_SAMPLES_OUT: out });
  assert.equal(result.code, 0, result.stderr);
  const kept = await lines(costs), samples = JSON.parse(await readFile(out, 'utf8'));
  assert.ok(kept.some(line => line.pass === 'retry'), 'the run went through a name-conflict retry');
  assert.equal(kept.length, await fake.calls(), 'one line per call');
  assert.equal(samples.generator.paid.reduce((n, run) => n + run.calls, 0), kept.length, 'the samples count every call');
  assert.equal(samples.generator.recordedCostUSD, Number((kept.length * 0.0123).toFixed(4)));
});
