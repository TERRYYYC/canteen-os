import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { openDatabase } from '../../apps/api/database.mjs';
import { ContentTranslations } from '../../apps/api/content-translations.mjs';
import { StandardIngredients } from '../../apps/api/standard-ingredients.mjs';
import { Repository } from '../../apps/api/repository.mjs';
import { fieldFingerprint } from '../../apps/api/kitchen-locator.mjs';

import { checkKitchenTranslation } from '../../scripts/kitchen-terms.mjs';

test('the trilingual kitchen checks catch substitutions that a number check alone accepts', () => {
  for (const [zh, lang, wrong, right] of [
    ['孜然粉', 'uk', 'Мелений кмин', 'Мелена зіра'],
    ['料酒', 'en', 'Shaoxing cooking wine', 'Cooking wine'],
    ['料酒', 'uk', 'Кулінарне рисове вино', 'Кулінарне вино'],
    ['白糖', 'en', 'Sugar', 'White sugar'],
    ['白糖', 'uk', 'Цукор', 'Білий цукор'],
    ['马蹄', 'uk', 'Водяний горіх', 'Китайський водяний каштан'],
    ['粉条', 'en', 'Sweet potato noodles', 'Starch noodles'],
    ['冰糖', 'uk', 'Кусковий цукор', 'Цукор у великих кристалах'],
    ['蒜黄', 'en', 'Blanched garlic', 'Yellow garlic shoots'],
    ['大葱', 'en', 'Leek', 'Welsh onion'],
    ['一把蒜', 'en', 'A handful of ginger', 'A handful of garlic'],
    ['一把蒜', 'uk', 'Жменя імбиру', 'Жменя часнику'],
    ['一头蒜', 'en', 'A head of cabbage', 'A head of garlic'],
    ['一头蒜', 'uk', 'Головка цибулі', 'Головка часнику'],
  ]) {
    const inspect = text => checkKitchenTranslation({ source: zh, lang, field: 'name', text });
    assert.notDeepEqual(inspect(wrong), [], zh);
    assert.deepEqual(inspect(right), [], zh);
  }
  for (const [source, text] of [['绍兴料酒', 'Shaoxing cooking wine'], ['红薯粉条', 'Sweet potato noodles'],
    ['糖', 'Sugar'], ['蒜黄油', 'Garlic butter'], ['洋葱', 'Onion']]) {
    assert.deepEqual(checkKitchenTranslation({ source, text, lang: 'en', field: 'name' }), []);
  }
});

test('retains informal measures, keeps the existing quantity, negation and uncertainty checks', () => {
  const issues = (source, text, lang = 'en') => checkKitchenTranslation({ field: 'original', source, text, lang });
  assert.notDeepEqual(issues('一把', '1 clove'), []);
  assert.notDeepEqual(issues('一把', 'один зубчик', 'uk'), []);
  assert.notDeepEqual(issues('一勺', '1 tablespoon'), []);
  assert.notDeepEqual(issues('一勺', '1 чайна ложка', 'uk'), []);
  assert.deepEqual(issues('一把', 'a handful'), []);
  assert.deepEqual(issues('一把', 'жменя', 'uk'), []);
  assert.deepEqual(issues('一勺', '1 spoonful'), []);
  assert.deepEqual(issues('一勺', '1 ложка', 'uk'), []);
  assert.notDeepEqual(issues('0.5% 和 3克', '0.5 g and 3%'), []);
  assert.notDeepEqual(issues('不要切开', 'Cut into pieces'), []);
  assert.notDeepEqual(issues('约5克', '5 g'), []);
});

const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
function snapshot(t, zh = '料酒', translations = [
  ['en', 'Shaoxing cooking wine', 'Cooking wine'], ['uk', 'Кулінарне рисове вино', 'Кулінарне вино'],
]) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-test-terms-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'old.sqlite'), patch = join(dir, 'patch.json'), output = join(dir, 'new.sqlite');
  const { db } = openDatabase(source);
  const standards = new StandardIngredients(new Repository(db));
  const service = new ContentTranslations(db, standards);
  const id = standards.createRecord({ name: { zh }, aliases: [] }, new Date().toISOString()).id;
  const changes = [];
  for (const [lang, before, text] of translations) {
    const sourceHash = fieldFingerprint(zh);
    const entry = { subject: { kind: 'ingredient', id, version: '1' }, target: { kind: 'record', id: '' },
      field: 'name', lang, sourceHash, text: before };
    const job = { id: 'seed', batch: 'one.' + lang, generator: 'fixture' };
    const saved = service.write({ job, entries: [entry] }, { actor: 'agent', key: 'fixture-' + lang });
    assert.equal(saved.body.counts.written, 1);
    changes.push({ id: db.prepare('SELECT id FROM content_translations WHERE lang=?').get(lang).id, lang, sourceHash, before, text });
  }
  db.close();
  const original = digest(source);
  const body = { format: 1, sourceSha256: original, job: { id: 'seed.r1', revises: 'seed', generator: 'corrected fixture' }, changes };
  function run(data = body, filename = output, input = source) {
    writeFileSync(patch, JSON.stringify(data));
    return spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/kitchen-terms.mjs', import.meta.url)),
      '--source', input, '--patch', patch, '--output', filename], { encoding: 'utf8', timeout: 10000 });
  }
  return { run, source, output, body, id, original };
}

test('offline corrections refuse a changed measure before publishing the copy, including in a name', t => {
  const { source, original, run, output, body } = snapshot(t, '一把蒜', [
    ['en', 'A handful of garlic', 'One handful of garlic'], ['uk', 'Жменя часнику', '1 зубчик часнику'],
  ]);
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Change 2 failed/);
  assert.equal(existsSync(output), false);
  assert.equal(digest(source), original);
  for (const extra of ['Жменя часнику (одна головка)', 'Жменя часнику (п’ять грамів)']) {
    body.changes[1].text = extra;
    const rejected = run(body);
    assert.match(rejected.stderr, /Change 2 failed/);
    assert.notEqual(rejected.status, 0);
    assert.equal(existsSync(output), false);
  }
  body.changes[1].text = 'Одна жменя часнику';
  const accepted = run(body);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).written, 2);
  assert.equal(digest(source), original);
});

test('writes only a new copy, preserving the previous KB records and independent rollback per language', t => {
  const { source, original, run, output, id } = snapshot(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(output), 'a new translation copy is required');
  assert.equal(JSON.parse(result.stdout).written, 2);
  assert.equal(digest(source), original);
  const { db } = openDatabase(output);
  try {
    const standards = new StandardIngredients(new Repository(db));
    const service = new ContentTranslations(db, standards);
    const record = standards.revision(id, 1);
    assert.deepEqual(record.ingredient.name, { zh: '料酒' });
    const read = () => service.forIngredient(record).record.name;
    assert.equal(read().en.text, 'Cooking wine');
    assert.equal(read().uk.text, 'Кулінарне вино');
    service.disable('seed.r1', 'one.uk', { reason: 'test rollback' });
    assert.equal(read().en.text, 'Cooking wine');
    assert.equal(read().uk.text, 'Кулінарне рисове вино');
    assert.equal(db.prepare('SELECT count(*) n FROM content_translations').get().n, 4);
  } finally { db.close(); }
  const generated = digest(output);
  assert.notEqual(run().status, 0);
  assert.equal(digest(output), generated);
});

test('stale or ambiguous changes, an invalid second batch, a live source and a reused destination never publish a partial copy', t => {
  const { source, body, original, output, run } = snapshot(t);
  const fail = (data, path) => {
    const result = run(data, path);
    assert.notEqual(result.status, 0, result.stdout);
    assert.equal(existsSync(output), false);
    assert.equal(digest(source), original);
  };
  fail(body, source);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    fail(body, source + suffix);
    assert.equal(existsSync(source + suffix), false);
  }
  fail({ ...body, sourceSha256: '0'.repeat(64) });
  fail({ ...body, changes: [...body.changes, body.changes[0]] });
  for (const override of [{ before: 'a new translation' }, { lang: 'en' }, { sourceHash: '0'.repeat(64) },
    { text: 'Китайське рисове вино' }, { text: '500 г' }]) {
    const changed = structuredClone(body);
    Object.assign(changed.changes[1], override);
    fail(changed);
  }
  writeFileSync(source + '-wal', '');
  fail(body);
});

test('refreshing the snapshot fingerprint cannot reapply a superseded translation id', t => {
  const { original, source, body, output, run } = snapshot(t);
  assert.equal(run().status, 0);
  const next = output + '.next.sqlite';
  const updated = digest(output);
  const stale = { ...body, sourceSha256: updated, job: { ...body.job, id: 'seed.r2' } };
  const result = run(stale, next, output);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Stale/);
  assert.equal(existsSync(next), false);
  assert.equal(digest(source), original);
  assert.equal(digest(output), updated);
});
