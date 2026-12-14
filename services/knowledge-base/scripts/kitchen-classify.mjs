#!/usr/bin/env node
// Local AI job for the kitchen catalog (ADR-0013 §2.2). It collects every subject with a gap, generates role,
// identity and dish class in batches with a local AI command, validates the answer, writes it back through the KB
// API (the same business checks as the editor) and resumes from its plan directory. Recipe text is data: only the
// allowed business fields reach the generator, never media, URLs, authors, reviewers, evidence quotes or keys.
//
//   node scripts/kitchen-classify.mjs run    --api http://127.0.0.1:4390 --dir <plan dir outside the repo>
//   node scripts/kitchen-classify.mjs report --api http://127.0.0.1:4390 --dir <plan dir>
//
// Options: --generator claude|file (default claude), --model <id>, --batch-size 6, --max-rows 110,
// --concurrency 1, --no-retry-conflicts, --yes, --cost-log <file>. With --generator file the job writes
// batches/NNN/input.json and stops until an agent writes output.json next to it. With claude it first states the scope,
// the fields sent and a cost bound, and calls the model only with --yes (nothing is billed by imports or by a run without
// it). Each finished call's cost goes into state.json, and with --cost-log also onto one line of that file, the moment the
// call returns; a cost the CLI does not report is null (unknown), never 0.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { sourceText } from '../apps/api/kitchen-locator.mjs';
import { MAX_BATCH_CHARS, MAX_DISH_CHARS, dishInput, inputDigest, inputSize } from '../apps/api/kitchen-input.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const schema = JSON.parse(await readFile(join(repoRoot, 'contracts/kitchen-catalog.schema.json'), 'utf8'));
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
ajv.addSchema(schema);
const checkBatch = ajv.compile({ $ref: `${schema.$id}#/$defs/batch` });
// Version 3: a dish goes whole or not at all, and each item states the digest of the dish content it sent, which the
// knowledge base checks against the subject itself (Sol's review of 17c1ae5, finding 1). Older versions count only where
// they could not have left anything out (KITCHEN-CATALOG.md): version 2 sent no steps for a dish over the size limit, and
// its name-conflict retry added hints that were never recorded; version 1 also cut steps at 30 of 240 characters.
const GENERATOR = { name: 'kitchen-classify', version: '3' };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const pad = n => String(n).padStart(3, '0');
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

function options(argv) {
  const [command, ...rest] = argv;
  const opts = { command, generator: 'claude', batchSize: 6, maxRows: 110, concurrency: 1, retryConflicts: true, yes: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = () => { if (rest[i + 1] === undefined) throw new Error(`${flag} needs a value`); return rest[++i]; };
    if (flag === '--api') opts.api = value().replace(/\/$/, '');
    else if (flag === '--dir') opts.dir = resolve(value());
    else if (flag === '--generator') opts.generator = value();
    else if (flag === '--model') opts.model = value();
    else if (flag === '--batch-size') opts.batchSize = Number(value());
    else if (flag === '--max-rows') opts.maxRows = Number(value());
    else if (flag === '--concurrency') opts.concurrency = Number(value());
    else if (flag === '--no-retry-conflicts') opts.retryConflicts = false;
    else if (flag === '--yes') opts.yes = true;
    else if (flag === '--cost-log') opts.costLog = resolve(value());
    else throw new Error(`Unknown option ${flag}`);
  }
  if (!['run', 'report'].includes(command)) throw new Error('Command must be run or report');
  if (!opts.api || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(opts.api)) throw new Error('--api must be a loopback KB URL');
  if (!opts.dir) throw new Error('--dir is required');
  if (opts.dir.startsWith(resolve(repoRoot, '..', '..') + '/')) throw new Error('--dir must be outside the repository: plans contain recipe text');
  if (!['claude', 'file'].includes(opts.generator)) throw new Error('--generator must be claude or file');
  for (const key of ['batchSize', 'maxRows', 'concurrency']) if (!Number.isInteger(opts[key]) || opts[key] < 1) throw new Error(`--${key} must be a positive integer`);
  return opts;
}

async function send(opts, method, path, body, key, extra = {}) {
  const response = await fetch(`${opts.api}/api/v1${path}`, { method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(method === 'GET' ? {} : { 'X-KB-Client': 'agent', 'Idempotency-Key': key }), ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, ok: response.ok, text };
}
async function api(opts, method, path, body, key) {
  const { ok, status, text } = await send(opts, method, path, body, key);
  if (!ok) throw new Error(`${method} ${path} → ${status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}
async function allSubjects(opts, scope) {
  const items = [];
  let cursor = '';
  do {
    const page = await api(opts, 'GET', `/kitchen/subjects?scope=${scope}&limit=50${cursor ? `&cursor=${cursor}` : ''}`);
    items.push(...page.items);
    cursor = page.nextCursor ?? '';
  } while (cursor);
  return items;
}
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 });
const clearError = folder => rm(join(folder, 'error.json'), { force: true });
// What the model is sent, and what never leaves this machine: shown before a run starts and in every report.
const SENT = '菜名、描述、各行名称/原话/预处理/rawText/食堂用量/厨房备注/切法、完整做法（整道菜过长时整道不发、不判，留给人工）；标准目录的标准名、身份属性（类别、基名、部位、形态、品种）与别名';
// A dish judgment rests on every step (Sol's review of d62bdb2, finding 2): steps go in full, never cut. The input is built
// in apps/api/kitchen-input.mjs, shared with the knowledge base; so are the size limits.
const NOT_SENT = '来源网址、作者、原片、证据引文、审核记录、菜谱与行的 ID';

// Plans store the input each batch sends. A plan from an older job must not post anything judged on its input: plan version
// 1 stored inputs cut at 30 steps of 240 characters, plan version 2 a dish too large to send whole as its rows without
// steps (Sol's reviews of 510c615, finding 4, and 17c1ae5, finding 1). A batch whose request may already have gone through
// first asks for its receipt by its original key, which never applies anything; every other unfinished batch is set aside
// and taken again from the knowledge base, whole or not at all. Finished batches stay as they are.
const PLAN_VERSION = 3;
// The retry's own id, under which its batches' request keys are made. A retry planned again after an upgrade is a new
// generation, with keys of its own: the old retry's keys were used (Sol's review of 717f62d).
const retryId = state => `${state.id}-retry${(state.retry?.generation ?? 1) > 1 ? `-${state.retry.generation}` : ''}`;
const subjectKey = subject => (subject.kind === 'recipe' ? `recipe:${subject.recipeId}` : `candidate:${subject.candidateId}`);
async function upgradeLegacy(opts, state, statePath) {
  const was = state.planVersion ?? 1, tooLong = [];
  const views = new Map((await allSubjects(opts, 'all')).map(view => [subjectKey(view.subject), view]));
  const rowGap = (view, row) => view.gaps.some(gap => gap.startsWith(`row:${row.rowId}.`));
  let retrieved = 0, rebuilt = 0;
  for (const [index, batch] of state.batches.entries()) {
    const folder = join(opts.dir, 'batches', pad(index + 1));
    if (existsSync(join(folder, 'receipt.json'))) continue;
    if (existsSync(join(folder, 'request.json'))) {
      const answer = await send(opts, 'POST', '/kitchen/batches', await readJson(join(folder, 'request.json')), `kitchen-${state.id}-${pad(index + 1)}`, { 'X-KB-Replay-Only': '1' });
      if (answer.ok) { await writeJson(join(folder, 'receipt.json'), JSON.parse(answer.text)); retrieved++; continue; }
      if (answer.status !== 409) throw new Error(`batch ${index + 1}: asking for its receipt → ${answer.status} ${answer.text.slice(0, 300)}`);
    }
    if (existsSync(folder)) await rename(folder, join(opts.dir, 'batches', `${pad(index + 1)}-older-plan-${Date.now()}`));
    const taken = batch.map(s => views.get(subjectKey(s.subject))).filter(Boolean).map(view => snapshot(view, rowGap));
    tooLong.push(...taken.filter(s => s.tooLong));
    state.batches[index] = taken.filter(s => !s.tooLong);
    rebuilt++;
  }
  // An unfinished name-conflict retry from the old plan is planned again (after the first pass) from what conflicts now
  // (Sol's review of 717f62d). Its batches that may have gone through first get their receipts back by their original keys,
  // so the folder kept aside holds every receipt; what its calls cost, recorded in its own state file the moment each one
  // returned, is carried into the plan; and the new retry is a new generation that asks under keys of its own.
  if (state.retry && state.retry.batches.some((_, index) => !existsSync(join(opts.dir, 'retry', 'batches', pad(index + 1), 'receipt.json')))) {
    const dir = join(opts.dir, 'retry'), oldId = retryId(state);
    let kept = 0, got = 0;
    for (const index of state.retry.batches.keys()) {
      const folder = join(dir, 'batches', pad(index + 1));
      if (existsSync(join(folder, 'receipt.json'))) { kept++; continue; }
      if (!existsSync(join(folder, 'request.json'))) continue;
      const answer = await send(opts, 'POST', '/kitchen/batches', await readJson(join(folder, 'request.json')), `kitchen-${oldId}-${pad(index + 1)}`, { 'X-KB-Replay-Only': '1' });
      if (answer.ok) { await writeJson(join(folder, 'receipt.json'), JSON.parse(answer.text)); kept++; got++; continue; }
      if (answer.status !== 409) throw new Error(`retry batch ${index + 1}: asking for its receipt → ${answer.status} ${answer.text.slice(0, 300)}`);
    }
    const saved = existsSync(join(dir, 'state.json')) ? await readJson(join(dir, 'state.json')) : null;
    if (saved?.id === oldId) {
      // The retry's totals carry on from the plan's when it began, so they hold the plan's as well.
      state.cost = Math.max(state.cost ?? 0, saved.cost ?? 0);
      state.costUnknownCalls = Math.max(state.costUnknownCalls ?? 0, saved.costUnknownCalls ?? 0);
    }
    // Written into the plan before the old retry is set aside, or an interruption right after would leave its cost only in
    // the folder set aside (Sol's review of 8cf395e). The plan keeps its old version until the upgrade is done, so a rerun
    // upgrades it again, and carrying the larger totals again adds nothing.
    await writeJson(statePath, state);
    if (existsSync(dir)) await rename(dir, join(opts.dir, `retry-older-plan-${Date.now()}`));
    // A test of what an interruption here leaves behind stops the job at this point (Sol's review of 8cf395e).
    if (process.env.KITCHEN_CLASSIFY_STOP_AT === 'retry-set-aside') process.exit(3);
    state.retryGeneration = (state.retry.generation ?? 1) + 1;
    delete state.retry;
    log(`the old name-conflict retry: ${kept} batches kept, ${got} retrieved by their key, its cost carried over; planned again from what conflicts now, under new keys`);
  }
  state.planVersion = PLAN_VERSION;
  state.tooLong = tooLong;
  await writeJson(statePath, state);
  log(`plan ${state.id} was made by an older job (plan version ${was}): ${retrieved} batches retrieved by their key, ${rebuilt} rebuilt whole or not at all`);
}

// The snapshot of one subject that the batch answers for: which rows and dish fields are gaps, with fingerprints.
function snapshot(view, rowGap, hint = () => null) {
  // Only the allowed business fields (ADR-0013 §2.2), built where the knowledge base builds them to check what was sent.
  // Kept in the plan so a resumed batch sends the same input.
  const input = dishInput(view, hint), size = inputSize(input);
  // Too large to send whole, hints included: not sent at all, rows included, rather than judged on part of it (Sol's review
  // of 17c1ae5, finding 1). It stays open for a person.
  if (size > MAX_DISH_CHARS) return { subject: view.subject, title: view.title, tooLong: true, size };
  return { subject: view.subject, title: view.title, dishFingerprint: view.dish.fingerprint, dishGap: view.gaps.some(gap => gap.startsWith('dish.')), size,
    rows: view.rows.map(row => ({ rowId: row.rowId, fingerprint: row.fingerprint, gap: rowGap(view, row) })), input, digest: inputDigest(input) };
}
function plan(views, opts, rowGap, hint) {
  const batches = [], tooLong = [];
  let current = [];
  for (const view of views) {
    const next = snapshot(view, rowGap, hint);
    if (next.tooLong) { tooLong.push(next); continue; }
    const rows = current.reduce((sum, s) => sum + s.rows.length, 0), chars = current.reduce((sum, s) => sum + (s.size ?? 0), 0);
    if (current.length && (current.length >= opts.batchSize || rows + view.rows.length > opts.maxRows || chars + next.size > MAX_BATCH_CHARS)) { batches.push(current); current = []; }
    current.push(next);
  }
  if (current.length) batches.push(current);
  return { batches, tooLong };
}

function aiInput(subjects, registry) {
  // Aliases are the row names already bound to a record: without them the model cannot see that a name is taken.
  return { registry: registry.items.filter(item => item.identity).map(item => ({ standardName: sourceText(item.name), ...item.identity.attributes,
      ...(item.aliases.length ? { aliases: item.aliases } : {}) })),
    dishes: subjects.map((s, si) => ({ ref: `s${si + 1}`, ...s.input, rows: s.input.rows.map((row, ri) => ({ ref: `r${ri + 1}`, ...row })) })) };
}

function run(command, args, input, { cwd, timeoutMs }) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`${command} timed out`)); }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    // The reply comes back whatever the exit status: a call that printed its cost and then failed still cost that.
    child.on('close', code => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}
function extractJson(text) {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('generator returned no JSON object');
  return JSON.parse(trimmed.slice(start, end + 1));
}
// No tools, no MCP servers, no saved session, no project instructions: the model only answers with JSON.
// What one call cost is recorded the moment it returns, before its answer is read, so a run interrupted later keeps it; a
// cost the CLI does not report is unknown (null), never 0 (Astra, thread_mxmm4ezkthgccybt#0001797236354725-000763-05319f7b).
async function generateClaude(input, instructions, opts, note, record) {
  const cwd = await mkdtemp(join(tmpdir(), 'kitchen-gen-'));
  try {
    const args = ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--system-prompt', instructions, ...(opts.model ? ['--model', opts.model] : [])];
    const message = `${note ? `${note}\n\n` : ''}${JSON.stringify(input)}`;
    let reply;
    try { reply = await run('claude', args, message, { cwd, timeoutMs: 15 * 60 * 1000 }); } catch (error) {
      // No reply at all (a timeout): the call ran and its cost is unknown. A CLI that cannot start (ENOENT) cost nothing.
      if (error.code !== 'ENOENT') await record({ model: opts.model ?? 'default', costUSD: null, error: String(error.message).slice(0, 200) });
      throw error;
    }
    let envelope = null;
    try { envelope = JSON.parse(reply.stdout); } catch { /* unreadable: its cost is unknown */ }
    // The cost the call returned is kept first, before its exit status or its answer is looked at (Sol's review of 890fdba).
    const meta = { model: Object.keys(envelope?.modelUsage ?? {})[0] ?? opts.model ?? 'default', costUSD: typeof envelope?.total_cost_usd === 'number' ? envelope.total_cost_usd : null,
      durationMs: envelope?.duration_ms ?? null };
    await record(reply.code === 0 && envelope ? meta : { ...meta, error: reply.code === 0 ? 'unreadable reply' : `exited ${reply.code}` });
    if (reply.code !== 0) throw new Error(`claude exited ${reply.code}: ${reply.stderr.slice(0, 400)}`);
    if (!envelope) throw new Error('claude returned no readable reply');
    if (envelope.is_error || envelope.subtype !== 'success') throw new Error(`generator error: ${String(envelope.result).slice(0, 300)}`);
    return { output: extractJson(envelope.result), meta };
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

// An answer that adds anything else (an amount, a yield, a price…) broke the rules: refuse it, never strip it.
const ANSWER_KEYS = { top: ['items'], dish: ['ref', 'course', 'composition', 'basis', 'standalone', 'containsAnimalIngredients', 'animalBasis', 'rows'],
  row: ['ref', 'role', 'roleBasis', 'animal', 'identity'] };
function strictAnswer(output) {
  const extra = (value, keys, where) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`off-contract answer: ${where} is not an object`);
    const unknown = Object.keys(value).filter(key => !keys.includes(key));
    if (unknown.length) throw new Error(`off-contract answer: ${where} has ${unknown.join(', ')}`);
  };
  extra(output, ANSWER_KEYS.top, 'answer');
  if (!Array.isArray(output.items)) throw new Error('off-contract answer: items is not a list');
  output.items.forEach((item, i) => {
    extra(item, ANSWER_KEYS.dish, `items[${i}]`);
    (Array.isArray(item.rows) ? item.rows : []).forEach((row, j) => extra(row, ANSWER_KEYS.row, `items[${i}].rows[${j}]`));
  });
}

// Map the generator's short refs back to rows and keep only the gaps; refuse anything incomplete or off-contract.
function request(subjects, output, generator) {
  strictAnswer(output);
  const missing = [];
  const bySubject = new Map((output?.items ?? []).map(item => [item?.ref, item]));
  const items = [];
  subjects.forEach((s, si) => {
    const answer = bySubject.get(`s${si + 1}`);
    if (!answer) { missing.push(`s${si + 1}`); return; }
    const byRow = new Map((answer.rows ?? []).map(row => [row?.ref, row]));
    // What this answer rests on: the digest of the dish content sent, which the knowledge base checks against the subject.
    const item = { subject: s.subject, input: { digest: s.digest } };
    if (s.dishGap) item.dish = { fingerprint: s.dishFingerprint, course: answer.course ?? null, composition: answer.composition ?? null, basis: answer.basis,
      standalone: answer.standalone ?? null, containsAnimalIngredients: answer.containsAnimalIngredients ?? null, ...(answer.animalBasis ? { animalBasis: answer.animalBasis } : {}) };
    const rows = [];
    s.rows.forEach((row, ri) => {
      const result = byRow.get(`r${ri + 1}`);
      if (!result) { missing.push(`s${si + 1}.r${ri + 1}`); return; }
      // A dish judgment needs every row's animal source, so rows go along whenever the dish is answered.
      if (row.gap || s.dishGap) rows.push({ rowId: row.rowId, fingerprint: row.fingerprint, role: result.role, roleBasis: result.roleBasis, animal: result.animal ?? null, identity: result.identity });
    });
    if (rows.length) item.rows = rows;
    if (item.dish || item.rows) items.push(item);
  });
  if (missing.length) throw new Error(`missing answers: ${missing.slice(0, 20).join(', ')}`);
  if (!items.length) return null;
  const body = { batchVersion: '1', generator, items };
  if (!checkBatch(body)) throw new Error(`off-contract answer: ${JSON.stringify(checkBatch.errors.slice(0, 5))}`);
  return body;
}

async function processBatch(opts, state, index, instructions) {
  const folder = join(opts.dir, 'batches', pad(index + 1));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const subjects = state.batches[index];
  if (existsSync(join(folder, 'receipt.json'))) return readJson(join(folder, 'receipt.json'));
  // Every dish of a rebuilt batch may have been too large to send whole: nothing to ask, so no call.
  if (!subjects.length) { const skipped = { skipped: 'nothing to send whole', items: [], counts: { rows: {} } }; await writeJson(join(folder, 'receipt.json'), skipped); return skipped; }
  const instructionsHash = sha256(instructions);
  let body = existsSync(join(folder, 'request.json')) ? await readJson(join(folder, 'request.json')) : null;
  if (!body) {
    if (!existsSync(join(folder, 'input.json'))) await writeJson(join(folder, 'input.json'), aiInput(subjects, await api(opts, 'GET', '/kitchen/registry')));
    const input = await readJson(join(folder, 'input.json'));
    if (opts.generator === 'file') {
      if (!existsSync(join(folder, 'output.json'))) return { waiting: folder };
      body = request(subjects, await readJson(join(folder, 'output.json')), { ...GENERATOR, model: 'agent-file', instructions: instructionsHash });
    } else {
      let note = '', answered = false, lastError;
      for (let attempt = 1; attempt <= 3 && !answered; attempt++) {
        const record = async meta => {
          if (meta.costUSD === null) state.costUnknownCalls = (state.costUnknownCalls ?? 0) + 1; else state.cost = (state.cost ?? 0) + meta.costUSD;
          await writeJson(join(opts.dir, 'state.json'), state);
          // One plan id for both passes, the pass named, so a run's cost includes its name-conflict retry (Sol's review of 890fdba).
          if (opts.costLog) await appendFile(opts.costLog, `${JSON.stringify({ at: new Date().toISOString(), plan: opts.planId ?? state.id, pass: opts.pass ?? 'first', batch: index + 1, attempt, model: meta.model, costUSD: meta.costUSD,
            ...(meta.error ? { error: meta.error } : {}) })}\n`, { mode: 0o600 });
        };
        try {
          const started = Date.now();
          const { output, meta } = await generateClaude(input, instructions, opts, note, record);
          await writeJson(join(folder, `output-${attempt}.json`), { meta, output });
          body = request(subjects, output, { ...GENERATOR, model: meta.model, instructions: instructionsHash });
          answered = true;
          log(`batch ${index + 1}: generated in ${Math.round((Date.now() - started) / 1000)}s, ${meta.costUSD === null ? 'cost unknown' : `$${meta.costUSD.toFixed(2)}`}`);
        } catch (error) {
          lastError = error;
          note = `上一次的回答不合要求（${String(error.message).slice(0, 300)}）。请按规则为每道菜、每一行完整作答，只输出 JSON。`;
          log(`batch ${index + 1}: attempt ${attempt} failed: ${String(error.message).slice(0, 200)}`);
        }
      }
      if (!answered) { await writeJson(join(folder, 'error.json'), { error: String(lastError?.message) }); throw lastError; }
    }
    if (!body) { const skipped = { skipped: 'no gaps left', items: [], counts: { rows: {} } }; await writeJson(join(folder, 'receipt.json'), skipped); return skipped; }
    await writeJson(join(folder, 'request.json'), body);
  }
  const receipt = await api(opts, 'POST', '/kitchen/batches', body, `kitchen-${state.id}-${pad(index + 1)}`);
  await writeJson(join(folder, 'receipt.json'), receipt);
  await clearError(folder);
  log(`batch ${index + 1}/${state.batches.length}: ${receipt.items.length} dishes, ${JSON.stringify(receipt.counts.rows)}`);
  return receipt;
}

async function execute(opts, state, instructions) {
  let next = 0, failed = 0;
  const waiting = [];
  const worker = async () => {
    while (next < state.batches.length) {
      const index = next++;
      try {
        const result = await processBatch(opts, state, index, instructions);
        if (result?.waiting) waiting.push(result.waiting);
      } catch (error) {
        // Every failure leaves a mark in its folder (bad answer, refused write, model error); the next run retries it.
        failed++; log(`batch ${index + 1} failed: ${String(error.message).slice(0, 300)}`);
        await writeJson(join(opts.dir, 'batches', pad(index + 1), 'error.json'), { error: String(error.message).slice(0, 2000), at: new Date().toISOString() }).catch(() => {});
      }
      await writeJson(join(opts.dir, 'state.json'), state);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, state.batches.length) }, worker));
  return { failed, waiting };
}

async function report(opts, run) {
  const value = await api(opts, 'GET', '/kitchen/report'), registry = (await api(opts, 'GET', '/kitchen/registry')).items;
  if (run) value.run = run;
  await writeJson(join(opts.dir, 'report.json'), value);
  const kinds = [['candidate', '当前候选'], ['recipe', '已存菜谱']].filter(([kind]) => value.byKind?.[kind]);
  const passLine = (label, batches) => {
    const tally = batches.reduce((out, b) => ({ ...out, [b.state]: (out[b.state] ?? 0) + 1 }), {});
    return [`- ${label}：${batches.length} 批，${JSON.stringify(tally)}`, ...batches.filter(b => b.state === 'failed').map(b => `  - 第 ${b.batch} 批失败：${b.error}`)];
  };
  const lines = [`# 厨房目录归类报告`, '', `生成于 ${value.generatedAt}。分母：${value.denominators.subjects.candidate} 个当前候选 + ${value.denominators.subjects.recipe} 道已存菜，${value.denominators.rows} 行食材，${value.denominators.steps} 个步骤。`, '',
    `| 项目 | 状态计数 |`, `|---|---|`,
    `| 菜类 course | ${JSON.stringify(value.coverage.dish.course)} |`, `| 荤素 composition | ${JSON.stringify(value.coverage.dish.composition)} |`,
    `| 行用途 role | ${JSON.stringify(value.coverage.rows.role)} |`, `| 行绑定 ingredient | ${JSON.stringify(value.coverage.rows.ingredient)} |`, '',
    `取值分布：course ${JSON.stringify(value.values.course)}；composition ${JSON.stringify(value.values.composition)}；role ${JSON.stringify(value.values.role)}。`, '',
    `菜判断（同版依据）：${JSON.stringify(value.judgments)}。`, '',
    `| 分开计数 | 道菜 | 行 | 已绑定 | 已有建议 | 人工不绑定 | 尚无判断/待定 |`, `|---|---|---|---|---|---|---|`,
    ...kinds.map(([kind, label]) => { const k = value.byKind[kind]; return `| ${label} | ${k.dishes} | ${k.rows} | ${k.binding.bound} | ${k.binding.proposed} | ${k.binding.unbound} | ${k.binding.none} |`; }), '',
    `实际发给模型：${SENT}。本次标准目录 ${registry.length} 条，别名 ${registry.reduce((n, item) => n + item.aliases.length, 0)} 个。不发送：${NOT_SENT}。`, '',
    ...(run ? ['## 本轮作业状态', '', ...passLine(`首轮（计划 ${run.plan}）`, run.first), ...(run.retry ? passLine('名称冲突重试', run.retry) : ['- 名称冲突重试：尚未规划']),
      ...(run.tooLong?.length ? [`- 过长未送出（整道待人工）：${run.tooLong.join('、')}`] : []),
      ...(run.retryTooLong?.length ? [`- 名称冲突重试加上提示后过长，未送出（整道待人工）：${run.retryTooLong.join('、')}`] : []),
      `- 模型费用：$${run.costUSD}${run.costUnknownCalls ? `，另有 ${run.costUnknownCalls} 次调用费用未知` : ''}`, ''] : []),
    `标准食材映射：建议 ${value.proposals.groups} 组 / ${value.proposals.rows} 行（其中名称冲突 ${value.proposals.conflicts} 组），待师傅或管理员整批采纳；已采纳规则 ${value.adoptedRules} 条，标准食材 ${value.standardIngredients.total} 个；人工逐行决定 ${value.humanDecisions} 条。归类批次 ${value.batches} 个。`, '',
    `## 未决项（${value.pending.length} 道菜）`, ''];
  for (const item of value.pending) {
    const dish = Object.entries(item.dish).map(([field, status]) => `${field}=${status}`).join('，');
    lines.push(`- **${sourceText(item.title)}**（${item.subject.kind}）${dish ? `：菜类 ${dish}` : ''}`);
    for (const row of item.rows) lines.push(`  - ${sourceText(row.name)}：${[row.role ? `用途 ${row.role}` : '', row.ingredient ? `身份 ${row.ingredient}${row.reason ? `/${row.reason}` : ''}${row.note ? `（${row.note}）` : ''}` : ''].filter(Boolean).join('，')}`);
  }
  await writeFile(join(opts.dir, 'report.md'), `${lines.join('\n')}\n`, { mode: 0o600 });
  return value;
}

async function main() {
  const opts = options(process.argv.slice(2));
  await mkdir(opts.dir, { recursive: true, mode: 0o700 });
  if (opts.command === 'report') { const value = await report(opts); log(`report: ${value.pending.length} dishes with open items → ${join(opts.dir, 'report.md')}`); return; }
  const instructions = await readFile(join(here, 'kitchen-classify/instructions.md'), 'utf8');
  const statePath = join(opts.dir, 'state.json');
  let state = existsSync(statePath) ? await readJson(statePath) : null;
  if (!state) {
    const views = await allSubjects(opts, 'pending');
    const rowGap = (view, row) => view.gaps.some(gap => gap.startsWith(`row:${row.rowId}.`));
    const planned = plan(views, opts, rowGap);
    state = { id: sha256(`${opts.api}${Date.now()}`).slice(0, 12), planVersion: PLAN_VERSION, startedAt: new Date().toISOString(), instructions: sha256(instructions),
      collected: { subjects: views.length, rows: views.reduce((sum, v) => sum + v.rows.length, 0) }, batches: planned.batches, tooLong: planned.tooLong, cost: 0, costUnknownCalls: 0 };
    await writeJson(statePath, state);
    log(`collected ${views.length} subjects with gaps into ${state.batches.length} batches`);
  } else {
    log(`resuming plan ${state.id}: ${state.batches.length} batches`);
    if (state.planVersion !== PLAN_VERSION) await upgradeLegacy(opts, state, statePath);
  }
  const tooLong = (state.tooLong ?? []).map(s => sourceText(s.title));
  if (tooLong.length) log(`${tooLong.length} dishes are too large to send whole and are not sent: ${tooLong.join('、')}`);
  if (opts.generator === 'claude') {
    const open = state.batches.filter((_, index) => !existsSync(join(opts.dir, 'batches', pad(index + 1), 'receipt.json')));
    const dishes = open.reduce((sum, batch) => sum + batch.length, 0), registry = (await api(opts, 'GET', '/kitchen/registry')).items;
    const scope = { dishes, rows: open.reduce((sum, batch) => sum + batch.reduce((n, s) => n + s.rows.length, 0), 0), batches: open.length,
      sent: SENT, notSent: NOT_SENT,
      registry: { records: registry.length, aliases: registry.reduce((n, item) => n + item.aliases.length, 0) },
      // Measured on the 88-dish acceptance copy: 7.65 USD, about 0.09 per dish; retries can add up to half again.
      costUSD: { estimate: Number((dishes * 0.09).toFixed(2)), bound: Number((dishes * 0.09 * 1.5).toFixed(2)) } };
    console.log(JSON.stringify({ scope }, null, 1));
    if (!opts.yes) { log('no model was called; rerun with --yes to start this plan'); process.exitCode = 2; return; }
  }
  opts.planId = state.id;
  const first = await execute(opts, state, instructions);
  if (first.waiting.length) { log(`waiting for agent answers in:\n${first.waiting.join('\n')}`); await report(opts, status(opts, state)); return; }
  // Name conflicts often come from batches generated before a record existed: retry them once with the new registry.
  // The retry is planned once, after every first-pass batch went through, and later runs resume it like any batch:
  // its waiting, interruptions and failures belong to this run's state (Sol, finding 5; bc59641).
  let second = { failed: 0, waiting: [] };
  if (opts.retryConflicts && !first.failed) {
    if (!state.retry) {
      const views = (await allSubjects(opts, 'all')).filter(view => view.rows.some(row => row.ingredient.reason === 'name-conflict'));
      const rowGap = (_view, row) => row.ingredient.reason === 'name-conflict';
      const names = new Map((await api(opts, 'GET', '/kitchen/registry')).items.map(item => [item.id, sourceText(item.name)]));
      const hint = (_view, row) => row.ingredient.reason !== 'name-conflict' ? null
        : `上次提议的标准名${row.ingredient.proposed ? `「${row.ingredient.proposed}」` : ''}与${row.ingredient.conflictWith?.length ? `现有标准食材「${row.ingredient.conflictWith.map(id => names.get(id)).join('、')}」的名称或别名`
          : row.ingredient.conflictWith ? '同批另一种身份的标准名' : '现有标准食材的名称或别名'}重复`;
      const planned = views.length ? plan(views.map(view => ({ ...view, gaps: view.gaps.filter(g => !g.startsWith('dish.')) })), opts, rowGap, hint) : { batches: [], tooLong: [] };
      state.retry = { batches: planned.batches, tooLong: planned.tooLong, ...((state.retryGeneration ?? 1) > 1 ? { generation: state.retryGeneration } : {}) };
      await writeJson(statePath, state);
      if (planned.tooLong.length) log(`name-conflict retry: ${planned.tooLong.length} dishes are too large to send whole and are not sent: ${planned.tooLong.map(s => sourceText(s.title)).join('、')}`);
      if (planned.batches.length) log(`retrying ${planned.batches.flat().length} dishes with name conflicts`);
    } else if (state.retry.batches.length) log(`resuming the name-conflict retry: ${state.retry.batches.length} batches`);
    if (state.retry.batches.length) {
      // The retry records what each of its calls cost in its own state file the moment the call returns, carrying on from
      // the plan's total when it began. A retry resumed after an interruption carries on from that file, so its finished
      // batches still count, and once: a batch with its receipt is not asked again (Sol's review of 79859b7).
      const id = retryId(state), retryPath = join(opts.dir, 'retry', 'state.json'), saved = existsSync(retryPath) ? await readJson(retryPath) : null;
      const carried = saved?.id === id ? { cost: saved.cost ?? 0, costUnknownCalls: saved.costUnknownCalls ?? 0 } : {};
      const retryState = { ...state, id, batches: state.retry.batches, ...carried };
      second = await execute({ ...opts, dir: join(opts.dir, 'retry'), pass: 'retry' }, retryState, instructions);
      state.cost = retryState.cost;
      state.costUnknownCalls = retryState.costUnknownCalls;
      await writeJson(statePath, state);
      if (second.waiting.length) { log(`waiting for agent answers in:\n${second.waiting.join('\n')}`); await report(opts, status(opts, state)); return; }
    }
  } else if (opts.retryConflicts) log('the name-conflict retry waits until the failed batches above go through');
  const value = await report(opts, status(opts, state));
  const failed = first.failed + second.failed;
  log(`done: failed batches ${failed}${second.failed ? ` (name-conflict retry ${second.failed})` : ''}, generator cost $${(state.cost ?? 0).toFixed(2)}${state.costUnknownCalls ? ` plus ${state.costUnknownCalls} calls of unknown cost` : ''}, open dishes ${value.pending.length}`);
  if (failed) process.exitCode = 1;
}

/** Where every batch of this run stands, both passes: done, waiting for an answer, failed (with why), or not started. */
function status(opts, state) {
  const pass = (dir, batches) => batches.map((_, index) => {
    const folder = join(dir, 'batches', pad(index + 1)), batch = pad(index + 1);
    if (existsSync(join(folder, 'receipt.json'))) return { batch, state: 'done' };
    if (existsSync(join(folder, 'error.json'))) return { batch, state: 'failed', error: JSON.parse(readFileSync(join(folder, 'error.json'), 'utf8')).error };
    if (existsSync(join(folder, 'input.json'))) return { batch, state: opts.generator === 'file' ? 'waiting' : 'started' };
    return { batch, state: 'not-started' };
  });
  return { plan: state.id, first: pass(opts.dir, state.batches), retry: state.retry ? pass(join(opts.dir, 'retry'), state.retry.batches) : null, costUSD: Number((state.cost ?? 0).toFixed(2)),
    costUnknownCalls: state.costUnknownCalls ?? 0, tooLong: (state.tooLong ?? []).map(s => sourceText(s.title)), retryTooLong: (state.retry?.tooLong ?? []).map(s => sourceText(s.title)) };
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
