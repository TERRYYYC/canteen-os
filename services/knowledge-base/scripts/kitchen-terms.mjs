#!/usr/bin/env node
// Offline corrections for an explicitly identified, closed SQLite snapshot.
// A check flags candidates for inspection. It never translates or merges by name.
import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ContentTranslations, fieldsOf } from '../apps/api/content-translations.mjs';
import { openDatabase } from '../apps/api/database.mjs';
import { Repository } from '../apps/api/repository.mjs';
import { StandardIngredients } from '../apps/api/standard-ingredients.mjs';
import { checkTranslation } from '../apps/api/translation-checks.mjs';

// Exact names only. In particular 料酒 and 绍兴料酒, 粉条 and 红薯粉条 do not license the same specificity.
const nameRisks = new Map([
  ['孜然粉', { uk: /кмин/iu }],
  ['料酒', { en: /shaoxing|rice wine/iu, uk: /рисов|шаосін/iu }],
  ['马蹄', { uk: /водяний горіх/iu }],
  ['冰糖', { uk: /кусков|рафінад/iu }],
  ['粉条', { en: /sweet potato/iu, uk: /батат/iu }],
  ['白糖', { en: /^sugar$/iu, uk: /^цукор$/iu }],
  ['蒜黄', { en: /blanched|boiled/iu }],
  ['大葱', { en: /\bleeks?\b/iu, uk: /порей/iu }],
]);

/** Additional conservative checks for this offline correction pass. The source remains authoritative. */
export function checkKitchenTranslation(entry) {
  const { field, lang, source, text } = entry;
  const issues = checkTranslation(entry);
  if (issues.length) return issues;
  if (field === 'name' && nameRisks.get(source)?.[lang]?.test(text.trim())) issues.push('ingredient_term');
  // A correct measure must not hide a substituted ingredient in a combined name such as 一把蒜.
  if (field === 'name' && /^(?:[一二两兩三四五六七八九十半\d]+[小大]?[把头頭瓣片])?(?:大蒜|蒜|蒜瓣)$/u.test(source.trim())) {
    const garlic = lang === 'en' ? /\bgarlic\b/iu : /(?<!\p{L})часни[кч]/iu;
    if (!garlic.test(text)) issues.push('ingredient_term');
  }
  return issues;
}

function standalone(path) {
  if (['-wal', '-shm', '-journal'].some(suffix => existsSync(path + suffix))) throw new Error('Use a closed, checkpointed snapshot.');
}

// An immutable translation id pins the exact subject version, row or step, original batch and language.
// The source hash, old value and snapshot digest prevent applying an old review to a different text.
function reviewedBatches(service, { job, changes }) {
  const batches = new Map(), seen = new Set();
  if (!job?.revises || !Array.isArray(changes) || !changes.length) throw new Error('Expected an explicit correction job and changes.');
  if (service.one('SELECT 1 FROM content_translation_batches WHERE job_id=?', job.id)) throw new Error('Correction job already exists.');
  const latest = service.db.prepare(
    'SELECT t.* FROM content_translations t JOIN content_translation_batches b USING(job_id,batch_id) ' +
    'WHERE t.id=? AND b.disabled_at IS NULL AND t.origin=? AND NOT EXISTS (' +
    'SELECT 1 FROM content_translations u JOIN content_translation_batches v ON u.job_id=v.job_id AND u.batch_id=v.batch_id ' +
    'WHERE v.disabled_at IS NULL AND u.rowid>t.rowid AND u.subject_id=t.subject_id AND u.subject_kind=t.subject_kind ' +
    'AND u.subject_version=t.subject_version AND u.target_kind=t.target_kind AND u.target_id=t.target_id ' +
    'AND u.field=t.field AND u.lang=t.lang AND u.source_hash=t.source_hash)');
  for (const [index, change] of changes.entries()) {
    const row = latest.get(change.id, 'machine');
    if (!row || seen.has(change.id) || row.lang !== change.lang || row.text !== change.before ||
        row.source_hash !== change.sourceHash || typeof change.text !== 'string' || change.text.trim() === change.before) {
      throw new Error('Stale, duplicate or invalid change ' + (index + 1));
    }
    seen.add(change.id);
    const subject = { kind: row.subject_kind, id: row.subject_id, version: row.subject_version };
    const target = { kind: row.target_kind, id: row.target_id };
    const source = fieldsOf(subject.kind, service.document(subject)).find(f =>
      f.targetKind === target.kind && f.targetId === target.id && f.field === row.field && f.sourceHash === row.source_hash);
    if (!source || source.present.includes(row.lang)) throw new Error('Missing or protected field at change ' + (index + 1));
    const entry = { subject, target, field: row.field, lang: row.lang, sourceHash: row.source_hash, text: change.text.trim() };
    const issues = checkKitchenTranslation({ ...entry, source: source.source });
    if (issues.length) throw new Error('Change ' + (index + 1) + ' failed ' + issues.join(', '));
    if (!batches.has(row.batch_id)) batches.set(row.batch_id, []);
    batches.get(row.batch_id).push(entry);
  }
  return batches;
}

function correctCopy(db, patch) {
  const service = new ContentTranslations(db, new StandardIngredients(new Repository(db)));
  const batches = reviewedBatches(service, patch);
  let written = 0;
  for (const [batch, entries] of batches) {
    const job = { ...patch.job, batch };
    for (let i = 0; i < entries.length; i += 500) {
      const chunk = entries.slice(i, i + 500);
      const key = createHash('sha256').update(JSON.stringify([job.id, batch, i])).digest('hex');
      const result = service.write({ job, entries: chunk }, { actor: 'agent', key: 'terms-' + key });
      if (result.replayed || result.body.counts.written !== chunk.length) {
        throw new Error('Correction refused ' + JSON.stringify(result.body.counts));
      }
      written += chunk.length;
    }
  }
  if (service.one('PRAGMA integrity_check').integrity_check !== 'ok' || service.one('PRAGMA foreign_key_check')) {
    throw new Error('Failed SQLite integrity check.');
  }
  return { job: patch.job.id, batches: [...batches.keys()], written };
}

function run() {
  const { values } = parseArgs({ options: { source: { type: 'string' }, patch: { type: 'string' }, output: { type: 'string' } } });
  if (!values.source || !values.patch || !values.output) {
    throw new Error('Usage: kitchen-terms.mjs --source SNAPSHOT --patch CORRECTIONS.json --output NEW.sqlite');
  }
  const source = realpathSync(values.source), output = resolve(values.output);
  const dir = realpathSync(dirname(output));
  for (let path = dir; ; path = dirname(path)) {
    if (existsSync(join(path, '.git'))) throw new Error('Private knowledge data must stay outside Git.');
    if (dirname(path) === path) break;
  }
  if (/-(?:wal|shm|journal)$/i.test(output)) throw new Error('A SQLite companion path is not a standalone output.');
  if (existsSync(output)) throw new Error('Use an unused output path.');
  standalone(source);
  standalone(output);
  const patch = JSON.parse(readFileSync(values.patch, 'utf8'));
  const temp = mkdtempSync(join(dir, '.kitchen-terms-'));
  const file = join(temp, 'copy.sqlite');
  try {
    copyFileSync(source, file, constants.COPYFILE_EXCL);
    standalone(source);
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (patch.format !== 1 || patch.sourceSha256 !== digest) throw new Error('Unexpected patch format or source digest.');
    const { db } = openDatabase(file);
    let result;
    try { result = correctCopy(db, patch); } finally { db.close(); }
    standalone(file);
    standalone(output);
    // A link is atomic and, unlike rename, never replaces an existing destination.
    linkSync(file, output);
    return result;
  } finally { rmSync(temp, { force: true, recursive: true }); }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(run())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
