#!/usr/bin/env node
// Local, resumable AI translation job for recipe text (ADR-0013 §2.2, §3).
//
//   node scripts/translate-content.mjs collect   --kb <url> --job-dir <dir> [--job <id>] [--batch-size 80]
//        [--revision <recipeId@v> ...] [--ingredient <standardIngredientId@v> ...]
//        [--worker <url> --token-file <file> | --subjects <file>]   historical subjects of frozen dishes and saved lists
//   node scripts/translate-content.mjs translate --job-dir <dir> --command "<program reading a request on stdin, writing a response>"
//   node scripts/translate-content.mjs apply     --kb <url> --job-dir <dir>
//   node scripts/translate-content.mjs report    --kb <url> --job-dir <dir> [--revision ...]
//   node scripts/translate-content.mjs status    --job-dir <dir>
//
// collect asks the KB which fields still lack an English or Ukrainian translation, merges identical source text
// (same field, words and context) into one unit and writes request batches holding only that business text.
// A translator (an AI agent writing batches/NNNN.response.json, or --command) answers each batch. apply checks every
// translation (numbers, ratios, units, negation, uncertainty) and writes it through the KB API, which checks again,
// refuses stale sources and fields a person filled in, and keeps a place another batch already shows text at when the
// answer arrives (reported `filled`). A revision says which job it corrects and reaches only places its own batch wrote.
// English and Ukrainian go to separate KB batches
// (<batch>.en, <batch>.uk), so either language of a batch can be withdrawn alone. Every step can be re-run; finished
// work is kept. History (ADR-0013 §6): with --worker the job first asks the Worker which recipe revisions and standard
// ingredient revisions frozen dishes and saved lists refer to, so a row the current recipe deleted or a standard name
// that changed since still gets its own old task; the Worker reports snapshots it could not read.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTranslation } from '../apps/api/translation-checks.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const LANGS = ['en', 'uk'];
const RULES = [
  'Translate Chinese recipe text into English (en) and Ukrainian (uk) for cooks in a canteen kitchen.',
  'Keep every number exactly, including decimals, ranges, fractions, ratios and percentages; Ukrainian may write 0,5 for 0.5.',
  'Keep metric units (克 → g / г, 千克 → kg / кг, 毫升 → ml / мл). Keep traditional units with their meaning: 斤 → jin (500 g) / цзінь (500 г), 两 as a weight → liang (50 g) / лян (50 г).',
  'Keep negation and uncertainty: 未/没/不/无 (not recorded, not stated, unspecified), 约/左右/少许/适量/若干/待核/似 (about, a little, to taste, some, to be verified, looks like).',
  'Never add quantities, servings, cut sizes or facts that the Chinese does not say. Keep quoted speech as a quote. Keep brand names in pinyin.',
  'field tells what the text is: title (dish name), description, name (an ingredient row, or a standard ingredient), preparation (how it is prepared), original (the recorded amount words), rawText (the recorded ingredient line), kitchenPrep.note and kitchenPrep.size (kitchen preparation notes and cut size), text (a cooking step). target "record" marks the name of a standard ingredient (the catalog entry several recipe rows may share), not a recipe row. context is the ingredient the text belongs to.',
];

function args(argv) {
  const [command, ...rest] = argv, options = { revision: [], ingredient: [] };
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (!key.startsWith('--') || rest[i + 1] === undefined) throw new Error(`Unknown or incomplete option: ${key}`);
    const name = key.slice(2), value = rest[++i];
    if (name === 'revision' || name === 'ingredient') options[name].push(value); else options[name] = value;
  }
  return { command, options };
}
const sha = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
function writeJson(file, value) {
  const scratch = `${file}.tmp`;
  writeFileSync(scratch, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(scratch, file);
}

/** The nearest existing ancestor resolved through links, plus the part that does not exist yet. */
function realTarget(path) {
  let existing = path, rest = '';
  while (!existsSync(existing)) { rest = join(basename(existing), rest); existing = dirname(existing); }
  return join(realpathSync(existing), rest);
}
function jobDir(options) {
  if (!options['job-dir']) throw new Error('--job-dir is required (outside the repository)');
  const dir = resolve(options['job-dir']), repo = realpathSync(REPO), real = realTarget(dir);
  // Checked before anything is created: the directory holds private recipe text and must never land in the repository.
  if (real === repo || !relative(repo, real).startsWith('..')) throw new Error('The job directory must be outside the repository: it holds private recipe text');
  mkdirSync(join(dir, 'batches'), { recursive: true, mode: 0o700 });
  return dir;
}
function kbUrl(options) {
  const url = options.kb;
  if (!url || !/^http:\/\/127\.0\.0\.1:[0-9]{2,5}\/?$/.test(url)) throw new Error('--kb must be a loopback knowledge base, e.g. http://127.0.0.1:4391');
  return url.replace(/\/$/, '');
}
async function kb(options, path, init = {}) {
  const response = await fetch(`${kbUrl(options)}/api/v1${path}`, { ...init, headers: { 'X-KB-Client': 'agent', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) } });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`KB ${init.method ?? 'GET'} ${path}: ${response.status} ${JSON.stringify(body?.error ?? body)}`);
  return body;
}
/**
 * Subjects named for this run: --revision / --ingredient, plus the Worker's discovery of frozen dishes and saved lists
 * (--worker with --token-file, or a saved --subjects file). Discovery is kept in the job directory.
 */
async function named(options, dir) {
  let found = null;
  if (options.worker) {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]{2,5}\/?$/.test(options.worker)) throw new Error('--worker must be a loopback Worker, e.g. http://127.0.0.1:8787');
    if (!options['token-file']) throw new Error('--worker needs --token-file (a chef or admin token; it is never printed)');
    const token = readFileSync(options['token-file'], 'utf8').trim();
    const response = await fetch(`${options.worker.replace(/\/$/, '')}/translation-packs/subjects`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.ok !== true) throw new Error(`Worker discovery: ${response.status} ${JSON.stringify(body?.error ?? body?.errors ?? body)}`);
    found = body;
    if (dir) writeJson(join(dir, 'discovery.json'), { discoveredAt: new Date().toISOString(), ...body });
  } else if (options.subjects) found = readJson(options.subjects);
  const ref = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@[1-9][0-9]{0,8}$/;
  const revisions = [...new Set([...options.revision, ...(found?.recipes ?? [])])];
  const ingredients = [...new Set([...options.ingredient, ...(found?.ingredients ?? [])])];
  for (const value of [...revisions, ...ingredients]) if (!ref.test(value)) throw new Error(`Not an ID@version: ${value}`);
  return { revisions, ingredients, missing: found?.missing ?? [] };
}

/** The KB inventory for the current subjects plus every named one, asked in bounded pages and merged. */
async function inventory_(options, scope, subjects) {
  const pages = [], size = 150;
  for (let i = 0; i === 0 || i < Math.max(subjects.revisions.length, subjects.ingredients.length); i += size) {
    const params = [['scope', scope], ...subjects.revisions.slice(i, i + size).map(r => ['revision', r]), ...subjects.ingredients.slice(i, i + size).map(r => ['ingredient', r])];
    pages.push(await kb(options, `/translations/inventory?${new URLSearchParams(params)}`));
  }
  const items = new Map(), missing = new Map();
  for (const page of pages) {
    for (const item of page.items) items.set(`${item.subject.kind}\u0000${item.subject.id}\u0000${item.subject.version}`, item);
    for (const gap of page.missing ?? []) missing.set(`${gap.kind}\u0000${gap.id}\u0000${gap.version}`, gap);
  }
  // Named revisions the KB does not have are reported; everything readable is still collected (ADR-0013 §6).
  return { items: [...items.values()], objectCount: items.size, missing: [...missing.values()] };
}

/** One translation unit per distinct (field, source, context); it lists every place that still needs it. */
function unitsOf(inventory) {
  const units = new Map();
  for (const item of inventory.items) {
    for (const field of item.fields) {
      const missing = LANGS.filter(lang => field.status[lang] === 'missing');
      if (!missing.length) continue;
      // A standard ingredient's own name is a separate task from a recipe row with the same words (ADR-0013 §6): it
      // never shares a unit, so it never shares a batch and either can be withdrawn alone. Other unit IDs are unchanged.
      const record = field.target.kind === 'record';
      const id = `u-${sha(record ? ['record', field.field, field.source, field.context] : [field.field, field.source, field.context]).slice(0, 16)}`;
      const unit = units.get(id) ?? { id, field: field.field, ...(record ? { target: 'record' } : {}), source: field.source, ...(field.context ? { context: field.context } : {}), places: [] };
      unit.places.push({ subject: { kind: item.subject.kind, id: item.subject.id, version: item.subject.version }, target: field.target, field: field.field, sourceHash: field.sourceHash, missing });
      units.set(id, unit);
    }
  }
  return [...units.values()].sort((a, b) => a.field.localeCompare(b.field) || a.source.localeCompare(b.source, 'zh'));
}

async function collect(options) {
  const dir = jobDir(options), stateFile = join(dir, 'state.json');
  const state = existsSync(stateFile) ? readJson(stateFile) : { format: 'canteen-translation-job/1', job: options.job ?? `job-${new Date().toISOString().slice(0, 10)}-${sha(String(Date.now())).slice(0, 6)}`, batches: {}, createdAt: new Date().toISOString() };
  if (options.job && options.job !== state.job) throw new Error(`This directory belongs to job ${state.job}`);
  if (!/^[a-z0-9._-]{1,100}$/.test(state.job)) throw new Error('Job IDs use a-z, 0-9, dot, underscore and dash');
  const size = Number(options['batch-size'] ?? 80);
  if (!Number.isSafeInteger(size) || size < 1 || size > 400) throw new Error('--batch-size must be 1 to 400');
  // Historical subjects found once stay part of this job, so a later collect still asks for what they lack.
  const subjects = await named(options, dir);
  subjects.revisions = [...new Set([...subjects.revisions, ...(state.named?.revisions ?? [])])];
  subjects.ingredients = [...new Set([...subjects.ingredients, ...(state.named?.ingredients ?? [])])];
  if (!options.worker && !options.subjects && state.missingSnapshots) subjects.missing = state.missingSnapshots;
  const inventoryResult = await inventory_(options, 'missing', subjects);
  const units = unitsOf(inventoryResult);
  // Units already waiting in an unapplied batch are not asked twice; rejected ones come back in a new batch.
  const waiting = new Set(Object.values(state.batches).filter(b => !b.appliedAt).flatMap(b => b.units));
  const fresh = units.filter(unit => !waiting.has(unit.id));
  writeJson(join(dir, 'units.json'), { collectedAt: new Date().toISOString(), objectCount: inventoryResult.objectCount, units });
  if (subjects.revisions.length || subjects.ingredients.length || subjects.missing.length) {
    state.named = { revisions: subjects.revisions, ingredients: subjects.ingredients };
    state.missingSnapshots = subjects.missing;
  }
  state.missingRevisions = inventoryResult.missing;
  let next = Object.keys(state.batches).length + 1;
  // Standard ingredient names get batches of their own: withdrawing one never takes a recipe row's words with it, or
  // the reverse, even when both say 生姜.
  const groups = [fresh.filter(unit => unit.target !== 'record'), fresh.filter(unit => unit.target === 'record')];
  for (const group of groups) for (let start = 0; start < group.length; start += size) {
    const batch = String(next++).padStart(4, '0'), chosen = group.slice(start, start + size);
    writeJson(join(dir, 'batches', `${batch}.request.json`), { format: 'canteen-translation-request/1', job: state.job, batch, targets: LANGS, rules: RULES,
      // `need` lists the languages still missing for this text; a translator may answer only those.
      units: chosen.map(({ id, field, target, source, context, places }) => ({ id, field, ...(target ? { target } : {}), source, ...(context ? { context } : {}),
        need: LANGS.filter(lang => places.some(place => place.missing.includes(lang))) })) });
    // Each batch keeps the places it was asked for, so a later collect cannot change what applying it writes.
    writeJson(join(dir, 'batches', `${batch}.units.json`), { units: chosen });
    state.batches[batch] = { units: chosen.map(unit => unit.id), requestedAt: new Date().toISOString() };
  }
  writeJson(stateFile, state);
  console.log(JSON.stringify({ job: state.job, objects: inventoryResult.objectCount, missingUnits: units.length, newUnits: fresh.length, batches: Object.keys(state.batches).length,
    ...(subjects.revisions.length || subjects.ingredients.length ? { historical: { revisions: subjects.revisions.length, ingredients: subjects.ingredients.length } } : {}),
    ...(subjects.missing.length ? { missingSnapshots: subjects.missing.length } : {}),
    ...(inventoryResult.missing.length ? { missingRevisions: inventoryResult.missing.length } : {}) }));
}

function translate(options) {
  const dir = jobDir(options), state = readJson(join(dir, 'state.json'));
  if (!options.command) throw new Error('--command is required; or let an AI agent write batches/NNNN.response.json');
  for (const [batch, info] of Object.entries(state.batches)) {
    const responseFile = join(dir, 'batches', `${batch}.response.json`);
    if (info.appliedAt || existsSync(responseFile)) continue;
    const run = spawnSync('/bin/sh', ['-c', options.command], { input: readFileSync(join(dir, 'batches', `${batch}.request.json`)), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (run.status !== 0) { console.error(`batch ${batch}: translator exited ${run.status}; it can be re-run`); continue; }
    writeJson(responseFile, JSON.parse(run.stdout));
    console.log(`batch ${batch}: response written`);
  }
}

const placeKey = (place, lang) => JSON.stringify([place.subject.kind, place.subject.id, place.subject.version, place.target.kind, place.target.id, place.field, lang, place.sourceHash]);

async function apply(options) {
  const dir = jobDir(options), stateFile = join(dir, 'state.json'), state = readJson(stateFile);
  const latest = new Map(readJson(join(dir, 'units.json')).units.map(unit => [unit.id, unit]));
  const totals = {};
  for (const [batch, info] of Object.entries(state.batches)) {
    const responseFile = join(dir, 'batches', `${batch}.response.json`);
    const previousFile = join(dir, 'batches', `${batch}.applied-response.json`);
    // First finish an apply recorded but not yet in state.json (a run stopped in between), whatever the response file
    // says now and even with no response file at all: the record holds what the KB answered and the response it came
    // from, so nothing is sent or counted again and the record is never overwritten. Only then is the response
    // compared with what was applied.
    for (;;) {
      const next = info.appliedAt ? (info.revisions ?? 0) + 1 : 0;
      const pendingFile = join(dir, 'batches', next ? `${batch}.r${next}.applied.json` : `${batch}.applied.json`);
      const pending = existsSync(pendingFile) ? readJson(pendingFile) : null;
      if (pending?.responseHash === undefined) break;
      // The response it came from: carried in the record, or (a record from before that) whichever response file still
      // has its hash, the saved one or the current one.
      const appliedFrom = [pending.response, existsSync(previousFile) ? readJson(previousFile) : null, existsSync(responseFile) ? readJson(responseFile) : null]
        .find(candidate => candidate && sha(candidate) === pending.responseHash);
      if (!appliedFrom) throw new Error(`batch ${batch}${next ? ` revision ${next}` : ''} was applied (${pendingFile}) but the response it came from is gone: restore it as ${responseFile} and run apply again`);
      writeJson(previousFile, appliedFrom);
      Object.assign(info, { appliedAt: pending.appliedAt, responseHash: pending.responseHash, counts: pending.counts, rejected: pending.rejected.length, kept: pending.kept.length, placed: pending.placed, ...(next ? { revisions: next } : {}) });
      writeJson(stateFile, state);
      console.log(`batch ${batch}${next ? ` revision ${next}` : ''}: ${JSON.stringify(pending.counts)} (recorded earlier; state.json brought up to date)`);
    }
    if (!existsSync(responseFile)) continue;
    const response = readJson(responseFile), responseHash = sha(response);
    if (info.appliedAt && info.responseHash === responseHash) continue;
    // A response that differs from the one applied is a correction: only its changed texts are written, as a revision
    // job of their own, and reads prefer the newer text. Earlier rows stay for the record. A correction reaches only
    // the places and languages this batch itself put text in, never another batch's answer. Putting an earlier answer
    // back is a correction too: its words are written again.
    const previous = info.appliedAt && existsSync(previousFile) ? new Map(readJson(previousFile).units.map(unit => [unit.id, unit])) : null;
    const revision = info.appliedAt ? (info.revisions ?? 0) + 1 : 0;
    const jobId = revision ? `${state.job}.r${revision}` : state.job;
    const placed = new Set(info.placed ?? []);
    const recordFile = join(dir, 'batches', revision ? `${batch}.r${revision}.applied.json` : `${batch}.applied.json`);
    if (response.format !== 'canteen-translation-response/1' || response.job !== state.job || response.batch !== batch || typeof response.generator !== 'string' || !response.generator.trim() || !Array.isArray(response.units)) {
      throw new Error(`batch ${batch}: not a response for this job and batch`);
    }
    const own = join(dir, 'batches', `${batch}.units.json`);
    const units = existsSync(own) ? new Map(readJson(own).units.map(unit => [unit.id, unit])) : latest;
    const entries = { en: [], uk: [] }, rejected = [], asked = new Set(info.units);
    for (const answer of response.units) {
      const unit = units.get(answer?.id);
      if (!unit || !asked.has(unit.id)) { rejected.push({ id: answer?.id, reasons: ['not_requested'] }); continue; }
      for (const lang of LANGS) {
        const targets = unit.places.filter(place => revision ? placed.has(placeKey(place, lang)) : place.missing.includes(lang));
        if (!targets.length) continue;
        const text = typeof answer[lang] === 'string' ? answer[lang].trim() : '';
        if (previous && typeof previous.get(unit.id)?.[lang] === 'string' && previous.get(unit.id)[lang].trim() === text) continue;
        const reasons = checkTranslation({ field: unit.field, source: unit.source, text, lang });
        if (reasons.length) { rejected.push({ id: unit.id, lang, source: unit.source, text, reasons }); continue; }
        for (const place of targets) entries[lang].push({ subject: place.subject, target: place.target, field: place.field, lang, sourceHash: place.sourceHash, text });
      }
    }
    const counts = {}, kept = [];
    // English and Ukrainian are separate KB batches, so either can be withdrawn on its own. A revision says which job
    // it corrects; without that the KB would treat it as one more gap fill and keep the batch's earlier text.
    for (const lang of LANGS) {
      const kbBatch = `${batch}.${lang}`;
      for (let start = 0, part = 0; start < entries[lang].length; start += 400, part++) {
        const chunk = entries[lang].slice(start, start + 400);
        const kbJob = { id: jobId, batch: kbBatch, generator: response.generator.trim(), ...(revision ? { revises: state.job } : {}) };
        const result = await kb(options, '/translations', { method: 'POST', body: JSON.stringify({ job: kbJob, entries: chunk }),
          headers: { 'Idempotency-Key': `${jobId}:${kbBatch}:${part}:${sha(chunk).slice(0, 16)}` } });
        for (const [status, n] of Object.entries(result.counts)) counts[status] = (counts[status] ?? 0) + n;
        for (const r of result.results) {
          // This batch's place: a row it wrote now, or its own earlier row with the same text (never another batch's).
          const mine = r.by?.job === jobId && r.by?.batch === kbBatch;
          if (r.status === 'written' || (r.status === 'unchanged' && mine)) placed.add(placeKey(chunk[r.index], lang));
          if (r.status === 'rejected') rejected.push({ id: 'kb', entry: chunk[r.index], reasons: r.reasons });
          // Left as it was: another batch shows text there (filled), holds this job's same or other text (unchanged,
          // conflict), a later revision of this batch does (superseded), or the original batch never wrote it (not_in_batch).
          if (['filled', 'superseded', 'not_in_batch', 'conflict'].includes(r.status) || (r.status === 'unchanged' && !mine)) kept.push({ status: r.status, entry: chunk[r.index], ...(r.by ? { by: r.by } : {}) });
        }
      }
    }
    // Recorded first, with the response it came from (itself, not only its hash) and the places it leaves this batch:
    // enough to finish from even if the response file has been changed since.
    const appliedAt = new Date().toISOString();
    writeJson(recordFile, { appliedAt, job: jobId, responseHash, response, kbBatches: LANGS.filter(lang => entries[lang].length).map(lang => `${batch}.${lang}`), generator: response.generator,
      counts, rejected, kept, placed: [...placed].sort() });
    writeJson(previousFile, response);
    Object.assign(info, { appliedAt, responseHash, counts, rejected: rejected.length, kept: kept.length, placed: [...placed].sort(), ...(revision ? { revisions: revision } : {}) });
    writeJson(stateFile, state);
    for (const [status, n] of Object.entries(counts)) totals[status] = (totals[status] ?? 0) + n;
    console.log(`batch ${batch}${revision ? ` revision ${revision}` : ''}: ${JSON.stringify(counts)}${rejected.length ? `, ${rejected.length} rejected (re-run collect to ask again)` : ''}${kept.length ? `, ${kept.length} left as they were (see ${batch}${revision ? `.r${revision}` : ''}.applied.json)` : ''}`);
  }
  console.log(JSON.stringify({ applied: totals }));
}

async function report(options) {
  const dir = jobDir(options), state0 = existsSync(join(dir, 'state.json')) ? readJson(join(dir, 'state.json')) : null;
  const subjects = await named(options, null);
  subjects.revisions = [...new Set([...subjects.revisions, ...(state0?.named?.revisions ?? [])])];
  subjects.ingredients = [...new Set([...subjects.ingredients, ...(state0?.named?.ingredients ?? [])])];
  const inventory = await inventory_(options, 'all', subjects);
  const rows = new Map(), missing = [];
  const add = (key, status) => { const row = rows.get(key) ?? { total: 0, document: 0, machine: 0, missing: 0, not_needed: 0 }; row.total++; row[status]++; rows.set(key, row); };
  const objects = { candidate: 0, recipe: 0, ingredient: 0 };
  for (const item of inventory.items) {
    objects[item.subject.kind]++;
    const group = `${item.subject.kind}/${item.subject.format}${item.subject.pinned ? '/pinned' : ''}`;
    for (const field of item.fields) for (const lang of LANGS) {
      add(JSON.stringify([group, field.field, lang]), field.status[lang]);
      if (field.status[lang] === 'missing') missing.push({ subject: item.subject.id, kind: item.subject.kind, title: item.subject.title?.zh, field: field.field, lang, source: field.source });
    }
  }
  const table = [...rows].map(([key, row]) => { const [group, field, lang] = JSON.parse(key); return { group, field, lang, ...row }; })
    .sort((a, b) => a.group.localeCompare(b.group) || a.field.localeCompare(b.field) || a.lang.localeCompare(b.lang));
  const state = existsSync(join(dir, 'state.json')) ? readJson(join(dir, 'state.json')) : null;
  // Places this job left as they were when it wrote them (kept): another batch showed text there, a later revision of
  // the batch did, or the original batch never wrote the place. From every apply of a batch, its revisions included.
  const kept = state ? Object.entries(state.batches).flatMap(([batch, b]) => [`${batch}.applied.json`, ...Array.from({ length: b.revisions ?? 0 }, (_, i) => `${batch}.r${i + 1}.applied.json`)]
    .flatMap(name => { const file = join(dir, 'batches', name); if (!existsSync(file)) return [];
      // A record written before `kept` (49fa91c) named the list `filled`, all of that one status.
      const record = readJson(file);
      return (record.kept ?? (record.filled ?? []).map(item => ({ status: 'filled', ...item }))).map(item => ({ batch, ...item }));
    })) : [];
  const result = { generatedAt: new Date().toISOString(), job: state?.job ?? null, objects, objectCount: inventory.objectCount, table, missing,
    missingSnapshots: state?.missingSnapshots ?? [], missingRevisions: inventory.missing, kept,
    // A batch's kept count comes from the same records as the list, so a later revision does not hide it.
    batches: state ? Object.entries(state.batches).map(([batch, b]) => ({ batch, units: b.units.length, applied: Boolean(b.appliedAt), counts: b.counts ?? null, rejected: b.rejected ?? 0,
      kept: kept.filter(item => item.batch === batch).length })) : [] };
  const at = by => `${by?.job ?? '—'}/${by?.batch ?? '—'}`;
  const why = ({ status, by }) => ({ not_in_batch: '原批没有写过这个位置', superseded: `已有更新的修订 ${at(by)}`, unchanged: `同一作业的 ${at(by)} 已有同样译文`,
    conflict: `同一作业的 ${at(by)} 已有不同译文` })[status] ?? `由 ${at(by)} 显示`;
  writeJson(join(dir, 'coverage.json'), result);
  const lines = [`# 英乌译文覆盖报告`, '', `作业 ${result.job ?? '—'} · ${result.generatedAt} · 对象 ${inventory.objectCount}（候选 ${objects.candidate}，菜谱 ${objects.recipe}，标准食材 ${objects.ingredient}）`, '',
    '| 分组 | 字段 | 语言 | 总数 | 原有译文 | 机器译文 | 缺译 | 无需翻译 |', '|---|---|---|---:|---:|---:|---:|---:|',
    ...table.map(r => `| ${r.group} | ${r.field} | ${r.lang} | ${r.total} | ${r.document} | ${r.machine} | ${r.missing} | ${r.not_needed} |`), '',
    `缺译 ${missing.length} 处。`, ...missing.slice(0, 200).map(m => `- ${m.kind} ${m.subject.slice(0, 8)} ${m.title ?? ''} · ${m.field} · ${m.lang} · ${m.source}`),
    ...(result.missingSnapshots.length ? ['', `读不到的快照 ${result.missingSnapshots.length} 处（按原样报告，不用当前文件补）：`, ...result.missingSnapshots.map(m => `- ${m.list ?? '固定菜品'} · ${m.revision.slice(0, 12)} · ${m.path}`)] : []),
    ...(result.missingRevisions.length ? ['', `知识库里没有的修订 ${result.missingRevisions.length} 个（其余对象照常盘点）：`, ...result.missingRevisions.map(m => `- ${m.kind === 'ingredient' ? '标准食材' : '菜谱'} ${m.id} 第 ${m.version} 版`)] : []),
    ...(kept.length ? ['', `写入时原样保留、本作业没有改动 ${kept.length} 处：`,
      ...kept.slice(0, 200).map(item => `- 批次 ${item.batch} · ${item.entry.subject.kind === 'candidate' ? `候选 ${item.entry.subject.id.slice(0, 8)}`
        : `${item.entry.subject.kind === 'ingredient' ? '标准食材' : '菜谱'} ${item.entry.subject.id.slice(0, 8)} 第 ${item.entry.subject.version} 版`} · ${item.entry.field} · ${item.entry.lang} · ${why(item)}`)] : [])];
  writeFileSync(join(dir, 'coverage.md'), `${lines.join('\n')}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ objects: inventory.objectCount, missing: missing.length, report: join(dir, 'coverage.md') }));
}

function status(options) {
  const dir = jobDir(options), state = readJson(join(dir, 'state.json'));
  const batches = Object.entries(state.batches).map(([batch, b]) => ({ batch, units: b.units.length,
    response: existsSync(join(dir, 'batches', `${batch}.response.json`)), applied: Boolean(b.appliedAt), rejected: b.rejected ?? 0 }));
  console.log(JSON.stringify({ job: state.job, batches }, null, 2));
}

const { command, options } = args(process.argv.slice(2));
const commands = { collect, translate, apply, report, status };
if (!Object.hasOwn(commands, command)) { console.error('commands: collect | translate | apply | report | status'); process.exit(2); }
try { await commands[command](options); }
catch (error) { console.error(error.message); process.exit(1); }
