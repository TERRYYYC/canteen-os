import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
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
  assert.deepEqual(rejected.map(r => r.reasons), [['number_missing:0.5']]);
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
  assert.equal((await f.call('GET', `/favorites/candidates/${f.candidateId}`)).json().translations.title.en.text, 'Curry soup');
  const reported = JSON.parse((await f.job('report')).stdout);
  assert.equal(reported.missing, 0);
  const coverage = JSON.parse(await readFile(join(f.jobDir, 'coverage.json'), 'utf8'));
  assert.ok(coverage.table.every(row => row.missing === 0 && row.machine === row.total));
  assert.match(await readFile(join(f.jobDir, 'coverage.md'), 'utf8'), /缺译 0 处/);
  const candidate = (await f.call('GET', `/favorites/candidates/${f.candidateId}`)).json();
  assert.equal(candidate.translations.ingredients[ROW].amount.en.text, EN['腌鸡0.5%；汤料另加3克']);
  assert.equal(candidate.translations.steps[STEP].text.uk.text, UK['煎香后加水，未定量']);
});

test('the job refuses a directory inside the repository and a non-loopback knowledge base', async () => {
  const repoDir = fileURLToPath(new URL('../../', import.meta.url));
  await assert.rejects(run(process.execPath, [script, 'collect', '--kb', 'http://127.0.0.1:4391', '--job-dir', join(repoDir, '.translation-job')]), /outside the repository/);
  const outside = await mkdtemp(join(tmpdir(), 'translation-job-'));
  try { await assert.rejects(run(process.execPath, [script, 'collect', '--kb', 'https://kb.example', '--job-dir', outside]), /loopback/); }
  finally { await rm(outside, { recursive: true, force: true }); }
});
