import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, rename } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../apps/api/app.mjs';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../../scripts/translate-content.mjs', import.meta.url));
const ROW = '44444444-4444-4444-8444-444444444444', STEP = '55555555-5555-4555-8555-555555555555';
const TEXT = '汤咖喱\n咖喱粉 腌鸡0.5%；汤料另加3克\n煎香后加水，未定量';
const EN = { 汤咖喱: 'Soup curry', 咖喱粉: 'Curry powder', '腌鸡0.5%；汤料另加3克': '0.5% for marinating the chicken; another 3 g for the soup base', '煎香后加水，未定量': 'Pan-fry until fragrant, then add water; the amount is not measured' };
const UK = { 汤咖喱: 'Суп-карі', 咖喱粉: 'Порошок карі', '腌鸡0.5%；汤料另加3克': '0,5% для маринування курки; ще 3 г до бульйону', '煎香后加水，未定量': 'Обсмажити до аромату, потім додати воду; кількість не вказано' };

async function seeded(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-job-')), jobDir = await mkdtemp(join(tmpdir(), 'translation-job-'));
  const app = await buildApp({ dataDir });
  await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); await rm(jobDir, { recursive: true, force: true }); });
  const call = (method, path, payload) => app.inject({ method, url: `/api/v1${path}`, headers: { host: '127.0.0.1:4390', ...(method === 'GET' ? {} : { 'x-kb-client': 'agent' }) }, ...(payload ? { payload } : {}) });
  await call('POST', '/favorites/import/apply', { folder: '吃的', claimedCount: 1, rows: [{ index: '1', folder: '吃的', kind: 'note', content_id: '7000000000000000011',
    url: 'https://www.douyin.com/note/7000000000000000011', author: '作者', card_alt: '作者：汤咖喱', display_text: '汤咖喱' }] });
  const item = (await call('GET', '/favorites/items')).json().items[0];
  const capture = await call('POST', `/favorites/items/${item.id}/captures`, { method: 'manual_post', status: 'ready', evidence: { sourceUrl: item.url, text: TEXT, segments: [{ kind: 'post_text', locator: '正文', text: TEXT }] } });
  const ref = quote => ({ locator: '正文', quote });
  const candidate = await call('POST', `/favorites/items/${item.id}/candidates`, { captureId: capture.json().id, imageCandidates: [],
    recipe: { title: { zh: '汤咖喱' }, ingredients: [{ id: ROW, name: { zh: '咖喱粉' }, amount: { kind: 'text', raw: '腌鸡0.5%；汤料另加3克' } }], steps: [{ id: STEP, text: { zh: '煎香后加水，未定量' } }] },
    fieldEvidence: { title: ref('汤咖喱'), ingredients: [ref('咖喱粉 腌鸡0.5%；汤料另加3克')], steps: [ref('煎香后加水，未定量')] } });
  assert.equal(candidate.statusCode, 201, candidate.body);
  const kb = `http://127.0.0.1:${app.server.address().port}`;
  const job = (command, ...extra) => run(process.execPath, [script, command, '--kb', kb, '--job-dir', jobDir, ...extra]);
  return { app, call, jobDir, job, candidateId: candidate.json().id };
}
const respond = async (jobDir, batch, translate) => {
  const request = JSON.parse(await readFile(join(jobDir, 'batches', `${batch}.request.json`), 'utf8'));
  await writeFile(join(jobDir, 'batches', `${batch}.response.json`), JSON.stringify({ format: 'canteen-translation-response/1', job: request.job, batch, generator: 'test translator v1',
    units: request.units.map(unit => ({ id: unit.id, ...translate(unit) })) }));
  return request;
};

test('the job collects only business text, rejects a wrong translation, asks for it again and resumes without repeating work', async t => {
  const f = await seeded(t);
  const collected = JSON.parse((await f.job('collect', '--job', 'job-test', '--batch-size', '3')).stdout);
  assert.deepEqual([collected.objects, collected.missingUnits, collected.batches], [1, 4, 2]);
  // Batches are sorted by field, so the amount is in the first one. Its English drops 0.5: that one translation is
  // rejected, everything else is written.
  const first = await respond(f.jobDir, '0001', unit => ({ en: unit.source === '腌鸡0.5%；汤料另加3克' ? '5% for the chicken; 3 g for the soup' : EN[unit.source], uk: UK[unit.source] }));
  assert.deepEqual(Object.keys(first).sort(), ['batch', 'format', 'job', 'rules', 'targets', 'units']);
  assert.doesNotMatch(JSON.stringify(first), /douyin|作者|正文|fieldEvidence|7000000000000000011/);
  await respond(f.jobDir, '0002', unit => ({ en: EN[unit.source], uk: UK[unit.source] }));
  const applied = (await f.job('apply')).stdout;
  assert.match(applied, /"written":7/);
  assert.match(applied, /1 rejected/);
  const rejected = JSON.parse(await readFile(join(f.jobDir, 'batches', '0001.applied.json'), 'utf8')).rejected;
  assert.deepEqual(rejected.map(r => r.reasons.some(reason => reason.includes('0.5'))), [true], JSON.stringify(rejected));
  assert.match((await f.job('apply')).stdout, /"applied":\{\}/, 'applied batches are not sent again');

  const again = JSON.parse((await f.job('collect')).stdout);
  assert.deepEqual([again.missingUnits, again.newUnits, again.batches], [1, 1, 3]);
  const retry = await respond(f.jobDir, '0003', unit => ({ en: EN[unit.source] }));
  assert.deepEqual(retry.units.map(u => u.need), [['en']], 'only the rejected language is asked again');
  const retried = (await f.job('apply')).stdout;
  assert.match(retried, /"written":1/);
  assert.doesNotMatch(retried, /rejected/, 'the language already written is not checked again');
  // A correction to an applied batch writes only the changed text, as a revision, and the newer text is shown.
  const file = join(f.jobDir, 'batches', '0002.response.json'), corrected = JSON.parse(await readFile(file, 'utf8'));
  corrected.units = corrected.units.map(unit => ({ ...unit, en: unit.en === 'Soup curry' ? 'Curry soup' : unit.en }));
  await writeFile(file, JSON.stringify(corrected));
  const revised = (await f.job('apply')).stdout;
  assert.match(revised, /batch 0002 revision 1: \{"written":1\}/);
  assert.equal((await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json().translations.title.en.text, 'Curry soup');
  // A correction reaches only what that batch itself wrote: batch 0003 asked English only, so a Ukrainian text added
  // to its response later is not written over batch 0001's Ukrainian answer.
  const reAsked = join(f.jobDir, 'batches', '0003.response.json'), reAnswer = JSON.parse(await readFile(reAsked, 'utf8'));
  reAnswer.units = reAnswer.units.map(unit => ({ ...unit, uk: '0,5% для курки; ще 3 г (інша відповідь)' }));
  await writeFile(reAsked, JSON.stringify(reAnswer));
  assert.match((await f.job('apply')).stdout, /batch 0003 revision 1: \{\}/);
  assert.equal((await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json().translations.ingredients[ROW].original.uk.text, UK['腌鸡0.5%；汤料另加3克']);
  const reported = JSON.parse((await f.job('report')).stdout);
  assert.equal(reported.missing, 0);
  const coverage = JSON.parse(await readFile(join(f.jobDir, 'coverage.json'), 'utf8'));
  assert.ok(coverage.table.every(row => row.missing === 0 && row.machine === row.total));
  assert.match(await readFile(join(f.jobDir, 'coverage.md'), 'utf8'), /缺译 0 处/);
  const candidate = (await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json();
  assert.equal(candidate.translations.ingredients[ROW].original.en.text, EN['腌鸡0.5%；汤料另加3克']);
  assert.equal(candidate.translations.steps[STEP].text.uk.text, UK['煎香后加水，未定量']);
  // English and Ukrainian are separate KB batches: withdrawing one language of a batch leaves the other.
  const withdrawn = await f.call('POST', '/translations/batches/job-test/0001.en/disable', { reason: '工程测试：只撤英文' });
  assert.equal(withdrawn.statusCode, 200, withdrawn.body);
  const after = (await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json().translations;
  assert.equal(after.steps[STEP].text.en, undefined);
  assert.equal(after.steps[STEP].text.uk.text, UK['煎香后加水，未定量']);
  assert.equal(after.ingredients[ROW].original.en.text, EN['腌鸡0.5%；汤料另加3克'], 'the English re-asked in batch 0003 is its own batch');
});

test('history: subjects named by frozen dishes and saved lists are collected even when the current recipe dropped them; unreadable snapshots are reported', async t => {
  const f = await seeded(t);
  const OLD = '66666666-6666-4666-8666-666666666666';
  const created = await f.app.inject({ method: 'POST', url: '/api/v1/recipes', headers: { host: '127.0.0.1:4390', 'x-kb-client': 'agent', 'idempotency-key': 'make-recipe' },
    payload: { title: { zh: '姜汁菜心' }, ingredients: [{ id: ROW, name: { zh: '生姜' }, amount: { kind: 'text', raw: '一块' } }, { id: OLD, name: { zh: '老姜' }, amount: { kind: 'text', raw: '少许' } }], steps: [] } });
  assert.equal(created.statusCode, 201, created.body);
  const recipeId = created.json().id;
  const v2 = await f.app.inject({ method: 'PUT', url: `/api/v1/recipes/${recipeId}`, headers: { host: '127.0.0.1:4390', 'x-kb-client': 'agent', 'idempotency-key': 'drop-row', 'if-match': '"v1"' },
    payload: { title: { zh: '姜汁菜心' }, ingredients: [{ id: ROW, name: { zh: '生姜' }, amount: { kind: 'text', raw: '一块' } }], steps: [] } });
  assert.equal(v2.statusCode, 200, v2.body);
  const subjects = join(f.jobDir, 'subjects.json');
  await writeFile(subjects, JSON.stringify({ ok: true, commit: 'a'.repeat(40), recipes: [`${recipeId}@1`], ingredients: [], missing: [{ list: 'data/shopping-lists/lost.json', revision: 'f'.repeat(40), path: 'basis' }] }));
  const collected = JSON.parse((await f.job('collect', '--job', 'job-history', '--subjects', subjects)).stdout);
  assert.deepEqual([collected.historical, collected.missingSnapshots], [{ revisions: 1, ingredients: 0 }, 1]);
  const units = JSON.parse(await readFile(join(f.jobDir, 'units.json'), 'utf8')).units;
  const old = units.find(unit => unit.source === '老姜');
  assert.ok(old, 'the row only version 1 has is asked for');
  assert.deepEqual(old.places.map(place => [place.subject.id, place.subject.version, place.target.id]), [[recipeId, '1', OLD]]);
  const again = JSON.parse((await f.job('collect')).stdout);
  assert.deepEqual(again.historical, { revisions: 1, ingredients: 0 }, 'the job keeps its historical subjects');
  await f.job('report');
  assert.match(await readFile(join(f.jobDir, 'coverage.md'), 'utf8'), /读不到的快照 1 处[\s\S]*shopping-lists\/lost\.json/);
});

test('the job refuses a directory inside the repository and a non-loopback knowledge base', async () => {
  const repoDir = fileURLToPath(new URL('../../', import.meta.url));
  await assert.rejects(run(process.execPath, [script, 'collect', '--kb', 'http://127.0.0.1:4391', '--job-dir', join(repoDir, '.translation-job')]), /outside the repository/);
  const outside = await mkdtemp(join(tmpdir(), 'translation-job-'));
  try { await assert.rejects(run(process.execPath, [script, 'collect', '--kb', 'https://kb.example', '--job-dir', outside]), /loopback/); }
  finally { await rm(outside, { recursive: true, force: true }); }
});

test('a standard ingredient name and a recipe row with the same words are separate units, batches and withdrawals', async t => {
  const f = await seeded(t);
  const made = await f.app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: { host: '127.0.0.1:4390', 'x-kb-client': 'agent', 'idempotency-key': 'std-curry' }, payload: { name: { zh: '咖喱粉' } } });
  assert.equal(made.statusCode, 201, made.body);
  await f.job('collect', '--job', 'job-split', '--batch-size', '1');
  const units = JSON.parse(await readFile(join(f.jobDir, 'units.json'), 'utf8')).units.filter(unit => unit.source === '咖喱粉');
  assert.deepEqual(units.map(unit => [unit.target ?? 'row', unit.places.map(p => `${p.subject.kind}:${p.target.kind}`)]).sort(),
    [['record', ['ingredient:record']], ['row', ['candidate:ingredient']]]);
  const state = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8'));
  const batchOf = unit => Object.keys(state.batches).find(b => state.batches[b].units.includes(unit.id));
  const [recordUnit, rowUnit] = [units.find(u => u.target === 'record'), units.find(u => !u.target)];
  assert.notEqual(batchOf(recordUnit), batchOf(rowUnit));
  const request = JSON.parse(await readFile(join(f.jobDir, 'batches', `${batchOf(recordUnit)}.request.json`), 'utf8'));
  assert.equal(request.units[0].target, 'record', 'the translator is told it is a standard ingredient name');
  for (const batch of Object.keys(state.batches)) await respond(f.jobDir, batch, unit => ({ en: unit.target === 'record' ? 'Curry powder' : EN[unit.source], uk: UK[unit.source] }));
  await f.job('apply');
  assert.equal((await f.call('POST', `/translations/batches/job-split/${batchOf(rowUnit)}.en/disable`, { reason: '工程测试：只撤行名英文' })).statusCode, 200);
  const standard = made.json().id;
  assert.equal((await f.call('GET', `/ingredients/${standard}?translations=1`)).json().translations.record.name.en.text, 'Curry powder', 'the standard name keeps its English');
  const row = (await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json().translations.ingredients[ROW].name;
  assert.deepEqual([row.en, row.uk.text], [undefined, UK['咖喱粉']], 'only the row lost its English');
});

test('with the default batch size a standard name still gets a batch of its own; a missing revision is reported and collection goes on', async t => {
  const f = await seeded(t);
  const made = await f.app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: { host: '127.0.0.1:4390', 'x-kb-client': 'agent', 'idempotency-key': 'std-curry-2' }, payload: { name: { zh: '咖喱粉' } } });
  assert.equal(made.statusCode, 201, made.body);
  const subjects = join(f.jobDir, 'subjects.json');
  const lost = '99999999-9999-4999-8999-999999999999';
  await writeFile(subjects, JSON.stringify({ ok: true, recipes: [`${lost}@2`], ingredients: [`${made.json().id}@5`], missing: [] }));
  const collected = JSON.parse((await f.job('collect', '--job', 'job-default', '--subjects', subjects)).stdout);
  assert.equal(collected.missingRevisions, 2);
  assert.ok(collected.missingUnits >= 5, 'every readable object is still collected');
  const state = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8'));
  const units = JSON.parse(await readFile(join(f.jobDir, 'units.json'), 'utf8')).units;
  const record = units.find(u => u.target === 'record'), row = units.find(u => !u.target && u.source === '咖喱粉');
  const batchOf = unit => Object.keys(state.batches).find(b => state.batches[b].units.includes(unit.id));
  assert.notEqual(batchOf(record), batchOf(row));
  assert.deepEqual(state.batches[batchOf(record)].units, [record.id], 'standard names are not mixed with recipe rows');
  await f.job('report');
  assert.match(await readFile(join(f.jobDir, 'coverage.md'), 'utf8'), /知识库里没有的修订 2 个[\s\S]*99999999-9999-4999-8999-999999999999 第 2 版/);
});

test('a late answer fills only the real gaps: a place another job filled after collect keeps its text, the job shows it, and a correction does not reach it (Astra, recovery review of b90cf06)', async t => {
  const f = await seeded(t);
  const inject = (method, url, payload, headers) => f.app.inject({ method, url: `/api/v1${url}`, headers: { host: '127.0.0.1:4390', 'x-kb-client': 'agent', ...headers }, payload });
  const recipeId = (await f.call('POST', `/favorites/candidates/${f.candidateId}/review`, { decision: 'approve', reviewer: '测试', note: '工程测试' })).json().recipeId;
  const edited = structuredClone((await f.call('GET', `/recipes/${recipeId}`)).json().recipe);
  edited.ingredients[0].amount = { kind: 'text', raw: '腌鸡1%；汤料另加3克' };
  assert.equal((await inject('PUT', `/recipes/${recipeId}`, edited, { 'idempotency-key': 'late-v2', 'if-match': '"v1"' })).statusCode, 200);

  // Job A collects both versions: the dish name is one unit with two places.
  await f.job('collect', '--job', 'job-a', '--revision', `${recipeId}@1`);
  const title = JSON.parse(await readFile(join(f.jobDir, 'units.json'), 'utf8')).units.find(u => u.field === 'title');
  assert.deepEqual(title.places.map(p => p.subject.version).sort(), ['1', '2']);
  // Another job fills version 2's Ukrainian title first. A later collect sees only version 1 missing; the waiting
  // batch still holds both places.
  const v2 = title.places.find(p => p.subject.version === '2');
  const other = await inject('POST', '/translations', { job: { id: 'job-b', batch: '0001.uk', generator: 'another translator' },
    entries: [{ subject: v2.subject, target: v2.target, field: 'title', lang: 'uk', sourceHash: v2.sourceHash, text: 'Карі-суп' }] }, { 'idempotency-key': 'job-b-uk' });
  assert.deepEqual(other.json().counts, { written: 1 });
  await f.job('collect');
  const again = JSON.parse(await readFile(join(f.jobDir, 'units.json'), 'utf8')).units.find(u => u.id === title.id);
  assert.deepEqual(again.places.filter(p => p.missing.includes('uk')).map(p => p.subject.version), ['1']);
  const state = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8'));
  const batch = Object.keys(state.batches).find(b => state.batches[b].units.includes(title.id));
  const waiting = JSON.parse(await readFile(join(f.jobDir, 'batches', `${batch}.units.json`), 'utf8')).units.find(u => u.id === title.id);
  assert.deepEqual(waiting.places.filter(p => p.missing.includes('uk')).map(p => p.subject.version).sort(), ['1', '2']);

  // Job A's answers fill version 1 and both English titles; version 2 keeps job B's word, and the job records it.
  const more = { '腌鸡1%；汤料另加3克': ['1% for marinating the chicken; another 3 g for the soup base', '1% для маринування курки; ще 3 г до бульйону'] };
  for (const b of Object.keys(state.batches)) await respond(f.jobDir, b, unit => ({ en: EN[unit.source] ?? more[unit.source]?.[0], uk: UK[unit.source] ?? more[unit.source]?.[1] }));
  assert.match((await f.job('apply')).stdout, /"filled":1/);
  const record = JSON.parse(await readFile(join(f.jobDir, 'batches', `${batch}.applied.json`), 'utf8'));
  assert.deepEqual(record.kept.map(x => [x.status, x.entry.subject.version, x.entry.field, x.entry.lang, x.by]), [['filled', '2', 'title', 'uk', { job: 'job-b', batch: '0001.uk' }]]);
  // Another batch's place is never this batch's: version 2's Ukrainian title is not in its placed set, version 1's is.
  const placed = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8')).batches[batch].placed.map(k => JSON.parse(k)).filter(k => k[5] === 'title' && k[6] === 'uk');
  assert.deepEqual(placed.map(k => k[2]), ['1']);
  const shown = async (version, lang) => (await f.call('GET', `/recipes/${recipeId}/revisions/${version}?translations=1`)).json().translations.title[lang].text;
  assert.deepEqual([await shown(1, 'uk'), await shown(2, 'uk'), await shown(1, 'en'), await shown(2, 'en')], ['Суп-карі', 'Карі-суп', 'Soup curry', 'Soup curry']);
  assert.equal(JSON.parse((await f.job('report')).stdout).missing, 0);
  const coverage = JSON.parse(await readFile(join(f.jobDir, 'coverage.json'), 'utf8'));
  assert.equal(coverage.batches.find(b => b.batch === batch).counts.filled, 1);
  assert.deepEqual(coverage.kept.map(x => [x.batch, x.status, x.entry.subject.version, x.by.job]), [[batch, 'filled', '2', 'job-b']]);
  assert.match(await readFile(join(f.jobDir, 'coverage.md'), 'utf8'), /写入时原样保留、本作业没有改动 1 处[\s\S]*由 job-b\/0001\.uk 显示/);

  // A correction of the batch reaches only what it wrote: version 1, never job B's version 2.
  const file = join(f.jobDir, 'batches', `${batch}.response.json`), corrected = JSON.parse(await readFile(file, 'utf8'));
  corrected.units = corrected.units.map(unit => unit.id === title.id ? { ...unit, uk: 'Карі суп' } : unit);
  await writeFile(file, JSON.stringify(corrected));
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\}`));
  assert.deepEqual([await shown(1, 'uk'), await shown(2, 'uk')], ['Карі суп', 'Карі-суп']);
  // The report still counts what the batch left to job B after the correction, from the same records it lists.
  await f.job('report');
  const later = JSON.parse(await readFile(join(f.jobDir, 'coverage.json'), 'utf8'));
  assert.deepEqual([later.kept.length, later.batches.find(b => b.batch === batch).kept], [1, 1]);
  // A record written before `kept` existed (by 49fa91c) names the list `filled`: the report still counts it.
  const recordFile = join(f.jobDir, 'batches', `${batch}.applied.json`), { kept: keptNow, ...rest } = JSON.parse(await readFile(recordFile, 'utf8'));
  await writeFile(recordFile, JSON.stringify({ ...rest, filled: keptNow.filter(k => k.status === 'filled').map(({ status, ...item }) => item) }));
  await f.job('report');
  const legacy = JSON.parse(await readFile(join(f.jobDir, 'coverage.json'), 'utf8'));
  assert.deepEqual([legacy.kept.map(k => [k.status, k.entry.subject.version]), legacy.batches.find(b => b.batch === batch).kept], [[['filled', '2']], 1]);
});

test('a place another batch of the same job already wrote is not this batch\'s: it is not placed, it is kept visibly, and no later correction reaches it (Sol review of 49fa91c, P2)', async t => {
  const f = await seeded(t);
  await f.job('collect', '--job', 'job-x');
  const title = JSON.parse(await readFile(join(f.jobDir, 'units.json'), 'utf8')).units.find(u => u.field === 'title'), place = title.places[0];
  // Another batch of the same job writes the same Ukrainian title first (an earlier run under this job ID, say).
  const early = await f.app.inject({ method: 'POST', url: '/api/v1/translations', headers: { host: '127.0.0.1:4390', 'x-kb-client': 'agent', 'idempotency-key': 'job-x-early' },
    payload: { job: { id: 'job-x', batch: '0099.uk', generator: 'test translator v1' }, entries: [{ subject: place.subject, target: place.target, field: 'title', lang: 'uk', sourceHash: place.sourceHash, text: UK['汤咖喱'] }] } });
  assert.deepEqual(early.json().counts, { written: 1 });
  const state0 = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8'));
  const batch = Object.keys(state0.batches).find(b => state0.batches[b].units.includes(title.id));
  for (const b of Object.keys(state0.batches)) await respond(f.jobDir, b, unit => ({ en: EN[unit.source], uk: UK[unit.source] }));
  assert.match((await f.job('apply')).stdout, /"unchanged":1/);
  const placed = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8')).batches[batch].placed.map(k => JSON.parse(k));
  assert.deepEqual(placed.filter(k => k[5] === 'title' && k[6] === 'uk'), [], 'the Ukrainian title is batch 0099\'s, not this batch\'s');
  assert.equal(placed.filter(k => k[5] === 'title' && k[6] === 'en').length, 1);
  const record = JSON.parse(await readFile(join(f.jobDir, 'batches', `${batch}.applied.json`), 'utf8'));
  assert.deepEqual(record.kept.map(k => [k.status, k.entry.field, k.entry.lang, k.by]), [['unchanged', 'title', 'uk', { job: 'job-x', batch: '0099.uk' }]]);
  // Batch 0099 is withdrawn, so the Ukrainian title is missing again; a correction of this batch does not fill it.
  assert.equal((await f.call('POST', '/translations/batches/job-x/0099.uk/disable', { reason: '工程测试：撤回另一批' })).statusCode, 200);
  const file = join(f.jobDir, 'batches', `${batch}.response.json`), corrected = JSON.parse(await readFile(file, 'utf8'));
  corrected.units = corrected.units.map(u => u.id === title.id ? { ...u, uk: 'Карі суп' } : u);
  await writeFile(file, JSON.stringify(corrected));
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{\\}`));
  assert.equal((await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json().translations.title.uk, undefined);
});

test('a run stopped after an apply was recorded but before state.json was saved finishes from its record, never with empty counts (Sol review of 49fa91c, P2)', async t => {
  const f = await seeded(t);
  await f.job('collect', '--job', 'job-y');
  const state0 = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8'));
  for (const b of Object.keys(state0.batches)) await respond(f.jobDir, b, unit => ({ en: EN[unit.source], uk: UK[unit.source] }));
  await f.job('apply');
  const batch = Object.keys(state0.batches)[0];
  const stateFile = join(f.jobDir, 'state.json'), file = join(f.jobDir, 'batches', `${batch}.response.json`), answered = join(f.jobDir, 'batches', `${batch}.applied-response.json`);
  const stateBefore = await readFile(stateFile, 'utf8'), answeredBefore = await readFile(answered, 'utf8');
  const corrected = JSON.parse(await readFile(file, 'utf8'));
  corrected.units = corrected.units.map(u => u.en === 'Soup curry' ? { ...u, en: 'Curry soup' } : u);
  await writeFile(file, JSON.stringify(corrected));
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\}`));
  const recordFile = join(f.jobDir, 'batches', `${batch}.r1.applied.json`), record = await readFile(recordFile, 'utf8');
  // Stopped after the revision's record and saved answer but before state.json: the next run finishes from the record.
  await writeFile(stateFile, stateBefore);
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\} \\(recorded earlier`));
  assert.equal(await readFile(recordFile, 'utf8'), record, 'the record is not overwritten');
  const finished = JSON.parse(await readFile(stateFile, 'utf8')).batches[batch];
  assert.deepEqual([finished.revisions, finished.counts, finished.responseHash], [1, { written: 1 }, JSON.parse(record).responseHash]);
  // Stopped one step earlier, before the saved answer as well: the same, and the saved answer catches up.
  await writeFile(stateFile, stateBefore);
  await writeFile(answered, answeredBefore);
  assert.match((await f.job('apply')).stdout, /recorded earlier/);
  assert.equal(await readFile(recordFile, 'utf8'), record);
  assert.deepEqual(JSON.parse(await readFile(answered, 'utf8')), corrected);
  assert.match((await f.job('apply')).stdout, /"applied":\{\}/, 'nothing is left to apply');
  assert.equal((await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json().translations.title.en.text, 'Curry soup');
});

test('an answer put back to the one applied before a stopped revision does not skip that revision\'s record: it is finished first, then the old answer is applied as a revision of its own (Sol review of 0941100, P2)', async t => {
  const f = await seeded(t);
  await f.job('collect', '--job', 'job-z');
  const state0 = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8'));
  for (const b of Object.keys(state0.batches)) await respond(f.jobDir, b, unit => ({ en: EN[unit.source], uk: UK[unit.source] }));
  await f.job('apply');
  const batch = Object.keys(state0.batches)[0];
  const stateFile = join(f.jobDir, 'state.json'), file = join(f.jobDir, 'batches', `${batch}.response.json`);
  const stateR0 = await readFile(stateFile, 'utf8'), answerR0 = await readFile(file, 'utf8');
  const corrected = JSON.parse(answerR0);
  corrected.units = corrected.units.map(u => u.en === 'Soup curry' ? { ...u, en: 'Curry soup' } : u);
  await writeFile(file, JSON.stringify(corrected));
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\}`));
  const title = async () => (await f.call('GET', `/favorites/candidates/${f.candidateId}?translations=1`)).json().translations.title.en.text;
  assert.equal(await title(), 'Curry soup');
  // Stopped before state.json, then the answer put back to r0: revision 1 is finished from its record first, and r0's
  // word goes back as revision 2, so the job, the answer and the KB agree again.
  await writeFile(stateFile, stateR0);
  await writeFile(file, answerR0);
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\} \\(recorded earlier[\\s\\S]*batch ${batch} revision 2: \\{"written":1\\}`));
  assert.equal(await title(), 'Soup curry');
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).batches[batch].revisions, 2);
  assert.match((await f.job('apply')).stdout, /"applied":\{\}/, 'nothing is left to apply');
});

test('a stopped revision is finished even with the answer file moved away, and a record without the answer in it finds that answer in either answer file (Sol review of 14a304f, P2)', async t => {
  const f = await seeded(t);
  await f.job('collect', '--job', 'job-w');
  const state0 = JSON.parse(await readFile(join(f.jobDir, 'state.json'), 'utf8'));
  for (const b of Object.keys(state0.batches)) await respond(f.jobDir, b, unit => ({ en: EN[unit.source], uk: UK[unit.source] }));
  await f.job('apply');
  const batch = Object.keys(state0.batches)[0];
  const stateFile = join(f.jobDir, 'state.json'), file = join(f.jobDir, 'batches', `${batch}.response.json`), answered = join(f.jobDir, 'batches', `${batch}.applied-response.json`);
  const stateR0 = await readFile(stateFile, 'utf8'), answeredR0 = await readFile(answered, 'utf8');
  const corrected = JSON.parse(await readFile(file, 'utf8'));
  corrected.units = corrected.units.map(u => u.en === 'Soup curry' ? { ...u, en: 'Curry soup' } : u);
  await writeFile(file, JSON.stringify(corrected));
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\}`));
  const recordFile = join(f.jobDir, 'batches', `${batch}.r1.applied.json`), record = await readFile(recordFile, 'utf8');
  const revisions = async () => JSON.parse(await readFile(stateFile, 'utf8')).batches[batch].revisions;
  // Stopped before state.json, and the answer file then moved away: revision 1 is still finished from its record.
  await writeFile(stateFile, stateR0);
  await rename(file, `${file}.away`);
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\} \\(recorded earlier`));
  assert.equal(await revisions(), 1);
  await rename(`${file}.away`, file);
  assert.match((await f.job('apply')).stdout, /"applied":\{\}/, 'the answer put back is the one applied');
  // A record from before records carried the answer (91afb86), stopped before the saved answer was updated: the answer
  // file still matches the record's hash, so the answer is found there.
  const { response: _answer, ...older } = JSON.parse(record);
  await writeFile(recordFile, JSON.stringify(older));
  await writeFile(stateFile, stateR0);
  await writeFile(answered, answeredR0);
  assert.match((await f.job('apply')).stdout, new RegExp(`batch ${batch} revision 1: \\{"written":1\\} \\(recorded earlier`));
  assert.deepEqual(JSON.parse(await readFile(answered, 'utf8')), corrected);
  assert.equal(await revisions(), 1);
});
