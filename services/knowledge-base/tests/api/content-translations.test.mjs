import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../apps/api/app.mjs';
import { fieldFingerprint } from '../../apps/api/kitchen-locator.mjs';
import { createHash } from 'node:crypto';

const LEG = '11111111-1111-4111-8111-111111111111', CURRY = '22222222-2222-4222-8222-222222222222', STEP = '33333333-3333-4333-8333-333333333333';
const QUOTES = ['汤咖喱', '手枪腿 100%（原片配方基准）', '咖喱粉 腌鸡0.5%；汤料另加3克', '鸡腿腌制后煎香，汤料未定量'];
const recipe = {
  title: { zh: '汤咖喱' },
  ingredients: [
    { id: LEG, name: { zh: '手枪腿' }, amount: { kind: 'text', raw: '100%（原片配方基准）' }, preparation: { zh: '将较厚肉部划开/展开，抓拌腌料后煎制' } },
    { id: CURRY, name: { zh: '咖喱粉' }, amount: { kind: 'text', raw: '腌鸡0.5%；汤料另加3克' } },
  ],
  steps: [{ id: STEP, text: { zh: '鸡腿腌制后煎香，汤料未定量' } }],
};
const EN = {
  title: 'Soup curry', [`${LEG}:name`]: 'Chicken leg quarter', [`${LEG}:original`]: '100% (base of the original recipe)',
  [`${LEG}:preparation`]: 'Cut open and flatten the thick part, toss with the marinade, then pan-fry',
  [`${CURRY}:name`]: 'Curry powder', [`${CURRY}:original`]: '0.5% for marinating the chicken; another 3 g for the soup base',
  [`${STEP}:text`]: 'Marinate the chicken legs, then pan-fry until fragrant; the soup liquid is not measured',
};
const UK = {
  title: 'Суп-карі', [`${LEG}:name`]: 'Куряче стегно з гомілкою', [`${LEG}:original`]: '100% (основа оригінального рецепта)',
  [`${LEG}:preparation`]: 'Надрізати й розгорнути товсту частину, перемішати з маринадом і обсмажити',
  [`${CURRY}:name`]: 'Порошок карі', [`${CURRY}:original`]: '0,5% для маринування курки; ще 3 г до бульйону',
  [`${STEP}:text`]: 'Замаринувати курячі ніжки й обсмажити до аромату; кількість бульйону не вказано',
};

const request = (app, method, path, payload, headers = {}) => app.inject({ method, url: `/api/v1${path}`,
  headers: { host: '127.0.0.1:4390', ...(method === 'GET' ? {} : { 'x-kb-client': 'agent' }), ...headers }, ...(payload === undefined ? {} : { payload }) });

async function candidate(app) {
  await request(app, 'POST', '/favorites/import/apply', { folder: '吃的', claimedCount: 1, rows: [{ index: '1', folder: '吃的', kind: 'note', content_id: '7000000000000000009',
    url: 'https://www.douyin.com/note/7000000000000000009', author: '作者', card_alt: '作者：汤咖喱', display_text: '汤咖喱' }] });
  const item = (await request(app, 'GET', '/favorites/items')).json().items[0];
  const text = QUOTES.join('\n');
  const capture = await request(app, 'POST', `/favorites/items/${item.id}/captures`, { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: item.url, text, segments: [{ kind: 'post_text', locator: '正文', text }] } });
  const ref = quote => ({ locator: '正文', quote });
  const proposed = await request(app, 'POST', `/favorites/items/${item.id}/candidates`, { captureId: capture.json().id, recipe,
    fieldEvidence: { title: ref(QUOTES[0]), ingredients: [ref(QUOTES[1]), ref(QUOTES[2])], steps: [ref(QUOTES[3])] }, imageCandidates: [] });
  assert.equal(proposed.statusCode, 201, proposed.body);
  return proposed.json();
}

function entries(item, texts, lang) {
  return item.fields.map(field => ({ subject: { kind: item.subject.kind, id: item.subject.id, version: item.subject.version },
    target: field.target, field: field.field, lang, sourceHash: field.sourceHash,
    text: texts[field.field === 'title' ? 'title' : `${field.target.id}:${field.field}`] }));
}
const write = (app, key, body, client = 'agent') => request(app, 'POST', '/translations', body, { 'idempotency-key': key, 'x-kb-client': client });
const job = batch => ({ id: 'job-test', batch, generator: 'test translator v1' });

/** Astra's fixture: the candidate saved as v1, then only the curry amount edited into v2, so both share the dish name. */
async function twoVersions(app) {
  const proposed = await candidate(app);
  const recipeId = (await request(app, 'POST', `/favorites/candidates/${proposed.id}/review`, { decision: 'approve', reviewer: '测试', note: '工程测试' })).json().recipeId;
  const edited = structuredClone((await request(app, 'GET', `/recipes/${recipeId}`)).json().recipe);
  edited.ingredients[1].amount = { kind: 'text', raw: '腌鸡1%；汤料另加3克' };
  const put = await request(app, 'PUT', `/recipes/${recipeId}`, edited, { 'idempotency-key': `two-${recipeId}`, 'if-match': '"v1"' });
  assert.equal(put.statusCode, 200, put.body);
  const items = (await request(app, 'GET', `/translations/inventory?revision=${recipeId}@1`)).json().items.filter(i => i.subject.kind === 'recipe');
  const place = (version, field, row = '') => {
    const found = items.find(i => i.subject.version === version).fields.find(f => f.field === field && f.target.id === row);
    return { subject: { kind: 'recipe', id: recipeId, version }, target: found.target, field, sourceHash: found.sourceHash };
  };
  const shown = async (version, field, lang, row = '') => {
    const sidecar = (await request(app, 'GET', `/recipes/${recipeId}/revisions/${version}?translations=1`)).json().translations ?? {};
    return (field === 'text' ? sidecar.steps?.[row]?.text : row ? sidecar.ingredients?.[row]?.[field] : sidecar[field])?.[lang]?.text ?? null;
  };
  return { recipeId, place, shown };
}
const at = (place, lang, text) => ({ ...place, lang, text });

test('a correction cannot replace the handful in a recipe name or original amount with another measure', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const row = { id: LEG, name: { zh: '一把蒜' }, amount: { kind: 'text', raw: '一把' } };
  const created = await request(app, 'POST', '/recipes', { title: { zh: '工程验例·量词' }, ingredients: [row], steps: [] },
    { 'idempotency-key': 'measures-recipe' });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().id;
  const item = (await request(app, 'GET', '/translations/inventory')).json().items.find(i => i.subject.id === id);
  const entry = (field, lang, text) => {
    const { target, sourceHash } = item.fields.find(f => f.field === field);
    return { subject: item.subject, target, field, sourceHash, lang, text };
  };
  const initial = job('measures');
  const correct = [entry('name', 'en', 'a handful of garlic'), entry('name', 'uk', 'жменя часнику'),
    entry('original', 'en', 'a handful'), entry('original', 'uk', 'жменя')];
  const seed = await write(app, 'measures-seed', { job: initial, entries: correct });
  assert.deepEqual(seed.json().counts, { written: 4 });
  const read = async () => (await request(app, 'GET', `/recipes/${id}?translations=1`)).json().translations.ingredients[row.id];
  const before = await read();
  const changed = await write(app, 'measures-change', { job: { ...initial, id: initial.id + '.r1', revises: initial.id },
    entries: [entry('name', 'en', '1 clove of garlic'), entry('name', 'uk', '1 зубчик часнику'),
      entry('original', 'en', '2 handfuls'), entry('original', 'uk', 'дві жмені')] });
  assert.deepEqual(changed.json().counts, { rejected: 4 });
  const extra = await write(app, 'measures-extra', { job: { ...initial, id: initial.id + '.r2', revises: initial.id },
    entries: [entry('name', 'en', 'a handful of garlic (1 bulb)'), entry('name', 'uk', 'жменя часнику (одна головка)'),
      entry('original', 'en', 'a handful (five grams)'), entry('original', 'uk', 'жменя (п’ять грамів)')] });
  assert.deepEqual(extra.json().counts, { rejected: 4 });
  assert.deepEqual(await read(), before);
});

test('candidate translations are attached beside the document, searchable in English and Ukrainian, and carried to the saved recipe', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const proposed = await candidate(app);

  const inventory = (await request(app, 'GET', '/translations/inventory')).json();
  assert.equal(inventory.objectCount, 1);
  const item = inventory.items[0];
  assert.deepEqual(Object.keys(item.subject).sort(), ['format', 'id', 'kind', 'title', 'version']);
  assert.deepEqual(item.fields.map(f => f.field), ['title', 'name', 'preparation', 'original', 'name', 'original', 'text']);
  assert.ok(item.fields.every(f => f.status.en === 'missing' && f.status.uk === 'missing'));
  assert.equal(item.fields.find(f => f.target.id === CURRY && f.field === 'original').context, '咖喱粉');
  assert.doesNotMatch(JSON.stringify(inventory), /正文|作者|douyin|fieldEvidence/);

  assert.equal((await write(app, 'w-web', { job: job('b1'), entries: entries(item, EN, 'en') }, 'web')).statusCode, 403);
  const english = await write(app, 'w-en', { job: job('b1'), entries: entries(item, EN, 'en') });
  assert.equal(english.statusCode, 200, english.body);
  assert.deepEqual(english.json().counts, { written: 7 });
  const replay = await write(app, 'w-en', { job: job('b1'), entries: entries(item, EN, 'en') });
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), english.json());
  assert.equal((await write(app, 'w-en', { job: job('b1'), entries: entries(item, UK, 'uk') })).statusCode, 409);
  assert.equal((await write(app, 'w-gen', { job: { ...job('b1'), generator: 'another' }, entries: entries(item, UK, 'uk') })).statusCode, 409);

  // Facts a cook acts on are checked before anything is stored.
  const wrong = { ...UK, [`${CURRY}:original`]: '5% для курки; 3 г до бульйону', [`${STEP}:text`]: 'Замаринувати ніжки й обсмажити' };
  const ukrainian = await write(app, 'w-uk', { job: job('b2'), entries: entries(item, wrong, 'uk') });
  assert.deepEqual(ukrainian.json().counts, { written: 5, rejected: 2 });
  assert.deepEqual(ukrainian.json().results.filter(r => r.status === 'rejected').map(r => r.reasons), [['number_missing:0.5'], ['negation_missing', 'uncertainty_missing']]);
  const fixed = await write(app, 'w-uk2', { job: job('b2'), entries: entries(item, UK, 'uk') });
  assert.deepEqual(fixed.json().counts, { unchanged: 5, written: 2 });
  const stale = await write(app, 'w-stale', { job: job('b3'), entries: [{ ...entries(item, UK, 'uk')[0], sourceHash: fieldFingerprint('旧菜名') }] });
  assert.deepEqual(stale.json().counts, { stale: 1 });

  // The sidecar is opt-in: the Worker's fixer and anything else that hashes a document reads without it.
  const plainRead = await request(app, 'GET', `/favorites/candidates/${proposed.id}`);
  assert.equal(plainRead.json().translations, undefined);
  assert.equal((await request(app, 'GET', `/favorites/candidates/${proposed.id}?translations=yes`)).statusCode, 400);
  const read = (await request(app, 'GET', `/favorites/candidates/${proposed.id}?translations=1`)).json();
  assert.deepEqual(read.recipe.title, recipe.title, 'the candidate document is unchanged');
  assert.doesNotMatch(JSON.stringify(read.recipe), /"(?:en|uk)":/, 'no translation is written into the document');
  assert.deepEqual(read.translations.title, { en: { text: 'Soup curry', origin: 'machine' }, uk: { text: 'Суп-карі', origin: 'machine' } });
  assert.equal(read.translations.ingredients[CURRY].original.uk.text, UK[`${CURRY}:original`]);
  assert.equal(read.translations.steps[STEP].text.en.text, EN[`${STEP}:text`]);
  assert.equal((await request(app, 'GET', '/favorites/items?state=needs_review')).json().items[0].candidateSummary.translations, undefined);
  const listed = (await request(app, 'GET', '/favorites/items?state=needs_review&translations=1')).json().items[0].candidateSummary;
  assert.deepEqual(listed.translations.title.en, { text: 'Soup curry', origin: 'machine' });
  for (const q of ['curry', 'CURRY', 'суп', 'СУП-КАРІ']) {
    assert.equal((await request(app, 'GET', `/favorites/items?state=needs_review&q=${encodeURIComponent(q)}`)).json().items.length, 1, q);
  }
  assert.equal((await request(app, 'GET', `/favorites/items?state=needs_review&q=${encodeURIComponent('curry powder')}`)).json().items.length, 0, 'title search only');
  assert.equal((await request(app, 'GET', `/favorites/items?state=needs_review&scope=recipe&q=${encodeURIComponent('curry powder')}`)).json().items.length, 1);
  assert.equal((await request(app, 'GET', '/translations/inventory')).json().objectCount, 0, 'nothing is missing now');

  // Saving the candidate keeps its row IDs, so the first revision borrows every still-matching translation.
  const saved = await request(app, 'POST', `/favorites/candidates/${proposed.id}/review`, { decision: 'approve', reviewer: '测试', note: '工程测试' });
  assert.equal(saved.statusCode, 200, saved.body);
  const recipeId = saved.json().recipeId;
  assert.equal(saved.json().translations, undefined, 'write responses never carry the sidecar');
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}`)).json().translations, undefined);
  const first = (await request(app, 'GET', `/recipes/${recipeId}?translations=1`)).json();
  assert.equal(first.version, 1);
  assert.equal(first.translations.ingredients[LEG].preparation.en.text, EN[`${LEG}:preparation`]);
  assert.equal(first.translations.title.uk.text, 'Суп-карі');
  assert.equal((await request(app, 'GET', '/recipes')).json().items[0].translations, undefined);
  const library = (await request(app, 'GET', '/recipes?translations=1')).json().items;
  assert.deepEqual(library[0].translations.title.en.text, 'Soup curry');
  for (const q of ['soup curry', 'Curry powder', 'порошок']) assert.equal((await request(app, 'GET', `/recipes?q=${encodeURIComponent(q)}`)).json().items.length, 1, q);
  assert.equal((await request(app, 'GET', `/recipes?q=${encodeURIComponent('marinade')}`)).json().items.length, 0, 'library search: titles and ingredient names');
});

test('a revision keeps only translations whose source still matches, never borrows from a later version, and a person\'s value wins', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const proposed = await candidate(app);
  const item = (await request(app, 'GET', '/translations/inventory')).json().items[0];
  await write(app, 'en', { job: job('b1'), entries: entries(item, EN, 'en').filter(e => !(e.target.id === LEG && e.field === 'name')) });
  const recipeId = (await request(app, 'POST', `/favorites/candidates/${proposed.id}/review`, { decision: 'approve', reviewer: '测试', note: '工程测试' })).json().recipeId;
  const v1 = (await request(app, 'GET', `/recipes/${recipeId}`)).json();
  assert.equal(v1.translations, undefined);
  const edited = structuredClone(v1.recipe);
  edited.title = { zh: '汤咖喱', en: 'Japanese soup curry' };
  edited.ingredients[1].amount = { kind: 'text', raw: '腌鸡1%；汤料另加3克' };
  const put = await request(app, 'PUT', `/recipes/${recipeId}`, edited, { 'idempotency-key': 'edit-1', 'if-match': '"v1"' });
  assert.equal(put.statusCode, 200, put.body);
  assert.equal(put.json().version, 2);
  assert.equal(put.json().translations, undefined);
  const v2 = (await request(app, 'GET', `/recipes/${recipeId}?translations=1`)).json();
  assert.equal(v2.translations.title, undefined, 'the person\'s English title wins and no Ukrainian exists yet');
  assert.equal(v2.translations.ingredients[CURRY].original, undefined, 'the changed amount needs a new translation');
  assert.equal(v2.translations.ingredients[CURRY].name.en.text, 'Curry powder');
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}/revisions/1?translations=1`)).json().translations.ingredients[CURRY].original.en.text, EN[`${CURRY}:original`], 'history keeps its translation');

  const inventory = (await request(app, 'GET', '/translations/inventory')).json();
  const current = inventory.items.find(i => i.subject.kind === 'recipe');
  assert.equal(current.subject.version, '2');
  assert.equal(current.fields.find(f => f.field === 'title').status.en, 'document');
  const protectedTitle = await write(app, 'protect', { job: job('b2'), entries: [{ ...entries(current, { title: 'Soup curry' }, 'en').find(e => e.field === 'title') }] });
  assert.deepEqual(protectedTitle.json().counts, { protected: 1 });

  // A translation written for version 2 is not visible from version 1, even for unchanged text.
  const legName = current.fields.find(f => f.target.id === LEG && f.field === 'name');
  const later = await write(app, 'later', { job: job('b3'), entries: [{ subject: current.subject, target: legName.target, field: 'name', lang: 'en', sourceHash: legName.sourceHash, text: 'Chicken leg quarter' }] });
  assert.equal(later.json().counts.written, 1);
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}/revisions/2?translations=1`)).json().translations.ingredients[LEG].name.en.text, 'Chicken leg quarter');
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}/revisions/1?translations=1`)).json().translations.ingredients[LEG].name, undefined);
  const pinned = (await request(app, 'GET', `/translations/inventory?revision=${recipeId}@1`)).json();
  assert.ok(pinned.items.some(i => i.subject.kind === 'recipe' && i.subject.version === '1' && i.subject.pinned));

  // Batches can be withdrawn; the rows remain for the record but no longer show or match.
  assert.equal((await request(app, 'POST', '/translations/batches/job-test/b1/disable', { reason: '工程测试撤回' }, { 'x-kb-client': 'web' })).statusCode, 403);
  const disabled = await request(app, 'POST', '/translations/batches/job-test/b1/disable', { reason: '工程测试撤回' });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}?translations=1`)).json().translations.ingredients[CURRY]?.name, undefined);
  assert.equal((await request(app, 'GET', `/recipes?q=${encodeURIComponent('Curry powder')}`)).json().items.length, 0);
  assert.equal((await write(app, 'disabled-batch', { job: job('b1'), entries: entries(item, EN, 'en').slice(0, 1) })).statusCode, 409, 'a withdrawn batch takes no more writes');
  // The same job may answer a withdrawn text again in a new batch, even with identical words, and it shows again.
  const curryName = item.fields.find(f => f.target.id === CURRY && f.field === 'name');
  const again = await write(app, 'again', { job: job('b4'), entries: [{ subject: item.subject, target: curryName.target, field: 'name', lang: 'en', sourceHash: curryName.sourceHash, text: 'Curry powder' }] });
  assert.deepEqual(again.json().counts, { written: 1 });
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}?translations=1`)).json().translations.ingredients[CURRY].name.en.text, 'Curry powder');
});

test('translation rows and batches are append-only in SQLite', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  assert.equal((await request(app, 'GET', '/health')).json().schemaVersion, 10);
  await candidate(app);
  const item = (await request(app, 'GET', '/translations/inventory')).json().items[0];
  await write(app, 'en', { job: job('b1'), entries: entries(item, EN, 'en') });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dataDir, 'knowledge.sqlite'));
  try {
    assert.throws(() => db.exec("UPDATE content_translations SET text='x'"), /append-only/);
    assert.throws(() => db.exec('DELETE FROM content_translations'), /append-only/);
    assert.throws(() => db.exec("UPDATE content_translation_batches SET generator='x'"), /disabled once/);
    assert.throws(() => db.exec("UPDATE content_translation_batches SET revises='job-test'"), /disabled once/, 'whether a batch is a correction is fixed when it is first written');
    assert.throws(() => db.exec('DELETE FROM content_translation_batches'), /kept/);
  } finally { db.close(); }
});

const ROW = '44444444-4444-4444-8444-444444444444', S1 = '55555555-5555-4555-8555-555555555555', S2 = '66666666-6666-4666-8666-666666666666', S3 = '77777777-7777-4777-8777-777777777777';
const noodles = { title: { zh: '葱油面' }, ingredients: [{ id: ROW, name: { zh: '葱' }, amount: { kind: 'text', raw: '两根' } }],
  steps: [{ id: S1, text: { zh: '葱切段' } }, { id: S2, text: { zh: '葱切段' } }, { id: S3, text: { zh: '下面煮三分钟' } }] };
const NOODLE_EN = { title: 'Scallion oil noodles', [`${ROW}:name`]: 'Spring onion', [`${ROW}:original`]: '2 stalks',
  [`${S1}:text`]: 'Cut the spring onion into sections', [`${S2}:text`]: 'Cut the spring onion into sections', [`${S3}:text`]: 'Cook the noodles for three minutes' };

test('the sidecar is opt-in, a replayed write is byte-identical after translations change, and a borrowed row field needs the same row name', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const created = await request(app, 'POST', '/recipes', noodles, { 'idempotency-key': 'create-noodles' });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().id;
  const item = (await request(app, 'GET', `/translations/inventory`)).json().items.find(i => i.subject.id === id);
  // Two steps with the same words are two places: each gets its own row, both from one source fingerprint.
  const steps = item.fields.filter(f => f.field === 'text');
  assert.deepEqual(steps.map(f => f.target.id), [S1, S2, S3]);
  assert.equal(steps[0].sourceHash, steps[1].sourceHash);
  assert.deepEqual((await write(app, 'n-en', { job: job('n1'), entries: entries(item, NOODLE_EN, 'en') })).json().counts, { written: 6 });

  const replay = await request(app, 'POST', '/recipes', noodles, { 'idempotency-key': 'create-noodles' });
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.equal(replay.body, created.body, 'the receipt is replayed exactly, without the sidecar that changed meanwhile');
  assert.equal((await request(app, 'GET', `/recipes/${id}`)).body.includes('"translations"'), false);
  assert.equal((await request(app, 'GET', `/recipes/${id}/revisions/1`)).body.includes('"translations"'), false);
  assert.equal((await request(app, 'GET', '/recipes')).body.includes('"translations"'), false);
  const v1 = (await request(app, 'GET', `/recipes/${id}?translations=1`)).json();
  assert.equal(v1.translations.steps[S1].text.en.text, v1.translations.steps[S2].text.en.text);

  // Version 2 swaps the steps and renames the row (same ID, same words "两根"): steps follow their IDs, the amount
  // words do not follow a different ingredient. Version 3 names it a spring onion again and borrows from version 1.
  const renamed = structuredClone(noodles);
  renamed.ingredients[0].name = { zh: '肉桂' };
  renamed.steps = [noodles.steps[2], noodles.steps[0], noodles.steps[1]];
  assert.equal((await request(app, 'PUT', `/recipes/${id}`, renamed, { 'idempotency-key': 'n-v2', 'if-match': '"v1"' })).statusCode, 200);
  const v2 = (await request(app, 'GET', `/recipes/${id}?translations=1`)).json();
  assert.equal(v2.translations.ingredients?.[ROW], undefined, 'neither the new name nor "两根" of another ingredient is borrowed');
  assert.equal(v2.translations.steps[S3].text.en.text, NOODLE_EN[`${S3}:text`]);
  assert.equal(v2.translations.steps[S1].text.en.text, NOODLE_EN[`${S1}:text`]);
  assert.equal((await request(app, 'GET', '/translations/inventory')).json().items.find(i => i.subject.id === id)
    .fields.find(f => f.field === 'original').status.en, 'missing', 'the job is asked again for the words in their new row');
  assert.equal((await request(app, 'PUT', `/recipes/${id}`, noodles, { 'idempotency-key': 'n-v3', 'if-match': '"v2"' })).statusCode, 200);
  const v3 = (await request(app, 'GET', `/recipes/${id}?translations=1`)).json();
  assert.equal(v3.translations.ingredients[ROW].original.en.text, '2 stalks');
  assert.equal(v3.translations.ingredients[ROW].name.en.text, 'Spring onion');
});

test('a standard ingredient revision carries its own name translation; a renamed version starts over and history keeps its own', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const made = await request(app, 'POST', '/ingredients', { name: { zh: '生姜' } }, { 'idempotency-key': 'ginger-1' });
  assert.equal(made.statusCode, 201, made.body);
  const ginger = made.json().id;
  const inventory = (await request(app, 'GET', '/translations/inventory')).json();
  const subject = inventory.items.find(i => i.subject.kind === 'ingredient' && i.subject.id === ginger);
  assert.equal(subject.subject.version, '1');
  assert.deepEqual(subject.fields.map(f => [f.target.kind, f.target.id, f.field, f.status.en]), [['record', '', 'name', 'missing']]);
  const one = (lang, text) => ({ subject: { kind: 'ingredient', id: ginger, version: '1' }, target: { kind: 'record', id: '' }, field: 'name', lang, sourceHash: subject.fields[0].sourceHash, text });
  assert.equal((await write(app, 'g-bad', { job: job('g0'), entries: [{ ...one('en', 'Ginger'), target: { kind: 'ingredient', id: ROW } }] })).statusCode, 400);
  assert.equal((await write(app, 'g-bad2', { job: job('g0'), entries: [{ ...one('en', 'Ginger'), subject: { kind: 'recipe', id: ginger, version: '1' } }] })).statusCode, 400);
  assert.deepEqual((await write(app, 'g-en', { job: job('g1.en'), entries: [one('en', 'Ginger')] })).json().counts, { written: 1 });
  assert.deepEqual((await write(app, 'g-uk', { job: job('g1.uk'), entries: [one('uk', 'Імбир')] })).json().counts, { written: 1 });
  assert.equal((await request(app, 'GET', `/ingredients/${ginger}`)).json().translations, undefined);
  assert.deepEqual((await request(app, 'GET', `/ingredients/${ginger}?translations=1`)).json().translations,
    { record: { name: { en: { text: 'Ginger', origin: 'machine' }, uk: { text: 'Імбир', origin: 'machine' } } } });

  const renamed = await request(app, 'PUT', `/ingredients/${ginger}`, { name: { zh: '鲜姜' } }, { 'idempotency-key': 'ginger-2', 'if-match': '"v1"' });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal((await request(app, 'GET', `/ingredients/${ginger}?translations=1`)).json().translations, undefined, 'v2 has a new name to translate');
  assert.equal((await request(app, 'GET', `/ingredients/${ginger}/revisions/1?translations=1`)).json().translations.record.name.en.text, 'Ginger');
  const current = (await request(app, 'GET', '/translations/inventory')).json().items.filter(i => i.subject.id === ginger);
  assert.deepEqual(current.map(i => i.subject.version), ['2'], 'the registry lists the current version only');
  const pinned = (await request(app, 'GET', `/translations/inventory?scope=all&ingredient=${ginger}@1`)).json().items.filter(i => i.subject.id === ginger);
  assert.deepEqual(pinned.map(i => [i.subject.version, i.subject.pinned ?? false, i.fields[0].status.en, i.fields[0].status.uk]), [['2', false, 'missing', 'missing'], ['1', true, 'machine', 'machine']]);
  assert.deepEqual((await request(app, 'GET', `/translations/inventory?ingredient=${ginger}@9`)).json().missing, [{ kind: 'ingredient', id: ginger, version: '9' }]);

  // English and Ukrainian are separate batches: withdrawing one leaves the other.
  assert.equal((await request(app, 'POST', '/translations/batches/job-test/g1.en/disable', { reason: '工程测试：只撤英文' })).statusCode, 200);
  assert.deepEqual((await request(app, 'GET', `/ingredients/${ginger}/revisions/1?translations=1`)).json().translations,
    { record: { name: { uk: { text: 'Імбир', origin: 'machine' } } } });
});

test('search follows what the page shows: a person\'s value hides the machine word, the newest correction wins, Ukrainian capitals match', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const proposed = await candidate(app);
  const item = (await request(app, 'GET', '/translations/inventory')).json().items[0];
  await write(app, 's-en', { job: job('s1'), entries: entries(item, EN, 'en') });
  const drafts = async q => (await request(app, 'GET', `/favorites/items?state=needs_review&q=${encodeURIComponent(q)}`)).json().items.length;
  assert.equal(await drafts('soup curry'), 1);
  // A correction of that batch replaces the title; readers pick the newest row, so search does too. (A plain write by
  // another job would not: the place is already filled.)
  const title = item.fields.find(f => f.field === 'title');
  await write(app, 's-fix', { job: { id: 'job-test.r1', batch: 's1', generator: 'test translator v2', revises: 'job-test' }, entries: [{ subject: item.subject, target: title.target, field: 'title', lang: 'en', sourceHash: title.sourceHash, text: 'Curry soup with chicken' }] });
  assert.equal((await request(app, 'GET', `/favorites/candidates/${proposed.id}?translations=1`)).json().translations.title.en.text, 'Curry soup with chicken');
  assert.equal(await drafts('soup curry'), 0, 'the superseded word no longer finds the draft');
  assert.equal(await drafts('CURRY SOUP'), 1);
  assert.equal((await request(app, 'POST', '/translations/batches/job-test.r1/s1/disable', { reason: '工程测试：撤回更正' })).statusCode, 200);
  assert.equal(await drafts('soup curry'), 1, 'withdrawing the correction shows the earlier row again');

  const recipeId = (await request(app, 'POST', `/favorites/candidates/${proposed.id}/review`, { decision: 'approve', reviewer: '测试', note: '工程测试' })).json().recipeId;
  const library = async q => (await request(app, 'GET', `/recipes?q=${encodeURIComponent(q)}`)).json().items.length;
  assert.equal(await library('soup curry'), 1, 'the saved recipe borrows the candidate title');
  const v1 = (await request(app, 'GET', `/recipes/${recipeId}`)).json();
  const edited = structuredClone(v1.recipe);
  edited.title = { zh: '汤咖喱', en: 'Curry broth', uk: 'Суп-карі домашній' };
  assert.equal((await request(app, 'PUT', `/recipes/${recipeId}`, edited, { 'idempotency-key': 's-v2', 'if-match': '"v1"' })).statusCode, 200);
  assert.equal(await library('soup curry'), 0, 'the person\'s English title hides the machine one');
  assert.equal(await library('curry broth'), 1);
  assert.equal(await library('СУП-КАРІ ДОМАШНІЙ'), 1, 'a person\'s Ukrainian matches in capitals');
  assert.equal(await library('CHICKEN LEG QUARTER'), 1, 'row names keep their borrowed translation');
  assert.equal(await library('MARINADE'), 0, 'library search covers titles and ingredient names only');
});

test('rawText (the recorded source line) is never inventoried, attached, written or found by a team search', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const withLine = structuredClone(noodles);
  withLine.ingredients[0].rawText = '老葱两根（视频原话）';
  const created = await request(app, 'POST', '/recipes', withLine, { 'idempotency-key': 'raw-line' });
  assert.equal(created.statusCode, 201, created.body);
  const item = (await request(app, 'GET', '/translations/inventory')).json().items.find(i => i.subject.id === created.json().id);
  assert.equal(item.fields.some(f => f.field === 'rawText'), false);
  assert.doesNotMatch(JSON.stringify(item), /视频原话/);
  const name = item.fields.find(f => f.field === 'name');
  const refused = await write(app, 'raw-write', { job: job('r1'), entries: [{ subject: item.subject, target: name.target, field: 'rawText', lang: 'en', sourceHash: name.sourceHash, text: 'Two old spring onions (as said in the video)' }] });
  assert.equal(refused.statusCode, 400);
});

test('a standard name is translated per exact version: a later version without its own translation does not borrow', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const ginger = (await request(app, 'POST', '/ingredients', { name: { zh: '生姜' } }, { 'idempotency-key': 'g-exact' })).json().id;
  const field = (await request(app, 'GET', '/translations/inventory')).json().items.find(i => i.subject.id === ginger).fields[0];
  await write(app, 'g-exact-en', { job: job('x1.en'), entries: [{ subject: { kind: 'ingredient', id: ginger, version: '1' }, target: field.target, field: 'name', lang: 'en', sourceHash: field.sourceHash, text: 'Ginger' }] });
  // Version 2 changes only the aliases: the same name, but its own translation is still missing.
  const v2 = await request(app, 'PUT', `/ingredients/${ginger}`, { name: { zh: '生姜' }, aliases: ['姜'] }, { 'idempotency-key': 'g-exact-2', 'if-match': '"v1"' });
  assert.equal(v2.statusCode, 200, v2.body);
  assert.equal((await request(app, 'GET', `/ingredients/${ginger}?translations=1`)).json().translations, undefined, 'v2 falls back to the recorded name');
  assert.equal((await request(app, 'GET', `/ingredients/${ginger}/revisions/1?translations=1`)).json().translations.record.name.en.text, 'Ginger');
  const now = (await request(app, 'GET', '/translations/inventory')).json().items.find(i => i.subject.id === ginger);
  assert.deepEqual([now.subject.version, now.fields[0].status.en], ['2', 'missing']);
});

test('a named revision the KB does not have is reported, and every readable subject is still listed', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const created = (await request(app, 'POST', '/recipes', noodles, { 'idempotency-key': 'gap-1' })).json();
  const ginger = (await request(app, 'POST', '/ingredients', { name: { zh: '生姜' } }, { 'idempotency-key': 'gap-2' })).json().id;
  const lost = '88888888-8888-4888-8888-888888888888';
  const response = await request(app, 'GET', `/translations/inventory?revision=${created.id}@1&revision=${created.id}@7&revision=${lost}@1&ingredient=${ginger}@4`);
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json();
  assert.ok(body.items.some(i => i.subject.id === created.id && i.subject.version === '1'));
  assert.ok(body.items.some(i => i.subject.id === ginger && i.subject.version === '1'));
  assert.deepEqual(body.missing, [{ kind: 'recipe', id: created.id, version: '7' }, { kind: 'recipe', id: lost, version: '1' }, { kind: 'ingredient', id: ginger, version: '4' }]);
});

test('the visible search scope matches only what a restricted team view shows', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  await candidate(app);
  const search = async (q, scope) => (await request(app, 'GET', `/favorites/items?state=needs_review&q=${encodeURIComponent(q)}&scope=${scope}`)).json().items.length;
  // The candidate's evidence quotes and source fields are not recipe text; row names and amount words are.
  assert.equal(await search('原片配方基准', 'visible'), 1, 'amount words are visible');
  assert.equal(await search('手枪腿', 'visible'), 1);
  assert.equal(await search('作者', 'visible'), 0, 'source fields stay out');
  assert.equal(await search('作者', 'source'), 1);
});

test('through the write API, a ratio the Chinese never gives is refused however it is written; a range of the Chinese is written (Sol review 4)', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const SOY = '99999999-1111-4111-8111-000000000001', EGG = '99999999-1111-4111-8111-000000000002';
  const created = await request(app, 'POST', '/recipes', { title: { zh: '工程验例·酱油与鸡蛋' }, ingredients: [
    { id: SOY, name: { zh: '酱油' }, amount: { kind: 'text', raw: '照原方加酱油适量' } }, { id: EGG, name: { zh: '鸡蛋' }, amount: { kind: 'text', raw: '1到3个' } }], steps: [] }, { 'idempotency-key': 'ratio-api' });
  assert.equal(created.statusCode, 201, created.body);
  const item = (await request(app, 'GET', '/translations/inventory')).json().items.find(i => i.subject.id === created.json().id);
  const field = row => item.fields.find(f => f.field === 'original' && f.target.id === row);
  const entry = (row, lang, text) => ({ subject: item.subject, target: field(row).target, field: 'original', lang, sourceHash: field(row).sourceHash, text });
  const response = await write(app, 'ratio-api-1', { job: job('ratio'), entries: [
    entry(SOY, 'en', 'Soy sauce to taste, at a ratio of 1 to 9 by weight'), entry(SOY, 'uk', 'Соєвий соус за смаком, у співвідношенні 1 до 9 за вагою'),
    entry(EGG, 'en', '1 to 3'), entry(EGG, 'uk', 'від 1 до 3')] });
  assert.deepEqual(response.json().results.map(r => [r.status, r.reasons ?? []]),
    [['rejected', ['ratio_unverified:1:9']], ['rejected', ['ratio_unverified:1:9']], ['written', []], ['written', []]]);
  const read = (await request(app, 'GET', `/recipes/${created.json().id}?translations=1`)).json().translations.ingredients;
  assert.equal(read[SOY], undefined, 'nothing refused can be read back');
  assert.deepEqual([read[EGG].original.en.text, read[EGG].original.uk.text], ['1 to 3', 'від 1 до 3']);
});

test('through the write API, a range turned into a stated ratio and a ratio added before other words are refused; a range in fractions is written (Sol review 5)', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const TAKE = '99999999-2222-4222-8222-000000000001', SOY = '99999999-2222-4222-8222-000000000002', HALF = '99999999-2222-4222-8222-000000000003';
  const created = await request(app, 'POST', '/recipes', { title: { zh: '工程验例·配比与区间' }, ingredients: [
    { id: TAKE, name: { zh: '鸡蛋' }, amount: { kind: 'text', raw: '取1到3个' } }, { id: SOY, name: { zh: '酱油' }, amount: { kind: 'text', raw: '照原方加酱油适量' } },
    { id: HALF, name: { zh: '糖' }, amount: { kind: 'text', raw: '1/2至3/4杯' } }], steps: [] }, { 'idempotency-key': 'ratio-range-api' });
  assert.equal(created.statusCode, 201, created.body);
  const item = (await request(app, 'GET', '/translations/inventory')).json().items.find(i => i.subject.id === created.json().id);
  const field = row => item.fields.find(f => f.field === 'original' && f.target.id === row);
  const entry = (row, lang, text) => ({ subject: item.subject, target: field(row).target, field: 'original', lang, sourceHash: field(row).sourceHash, text });
  const response = await write(app, 'ratio-range-1', { job: job('ratio-range'), entries: [
    entry(TAKE, 'en', 'Use a ratio of 1 to 3 by weight'), entry(TAKE, 'uk', 'Використайте співвідношення 1 до 3 за вагою'),
    entry(SOY, 'en', 'Soy sauce to taste, at a ratio of 1 to 9 for the dressing'), entry(SOY, 'uk', 'Соєвий соус за смаком, у співвідношенні 1 до 9 для заправки'),
    entry(HALF, 'en', '0.5 to 0.75 cup'), entry(HALF, 'uk', '0,5 до 0,75 склянки')] });
  assert.deepEqual(response.json().results.map(r => [r.status, r.reasons ?? []]), [
    ['rejected', ['ratio_unverified:1:3']], ['rejected', ['ratio_unverified:1:3']], ['rejected', ['ratio_unverified:1:9']], ['rejected', ['ratio_unverified:1:9']],
    ['written', []], ['written', []]]);
  const read = (await request(app, 'GET', `/recipes/${created.json().id}?translations=1`)).json().translations.ingredients;
  assert.equal(read[TAKE], undefined);
  assert.equal(read[SOY], undefined);
  assert.deepEqual([read[HALF].original.en.text, read[HALF].original.uk.text], ['0.5 to 0.75 cup', '0,5 до 0,75 склянки']);
});

test('a late gap fill keeps what another batch already shows and still fills the real gaps (Astra, recovery review of b90cf06)', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const { recipeId, place, shown } = await twoVersions(app);
  const [t1, t2] = [place('1', 'title'), place('2', 'title')];
  assert.equal(t1.sourceHash, t2.sourceHash, 'one dish name, one fingerprint, two places');
  const jobA = batch => ({ id: 'job-a', batch, generator: 'test translator v1' });

  // Job A collected both titles as missing. Before it answers, job B fills version 2's Ukrainian title.
  assert.deepEqual((await write(app, 'b-uk', { job: { id: 'job-b', batch: '0001.uk', generator: 'test translator v2' }, entries: [at(t2, 'uk', 'Карі-суп')] })).json().counts, { written: 1 });
  // Job A's late answer fills version 1 and leaves version 2 to job B, and says so.
  const late = await write(app, 'a-uk', { job: jobA('0001.uk'), entries: [at(t1, 'uk', 'Суп-карі'), at(t2, 'uk', 'Суп-карі')] });
  assert.deepEqual(late.json().results, [{ index: 0, status: 'written' }, { index: 1, status: 'filled', by: { job: 'job-b', batch: '0001.uk' } }]);
  assert.deepEqual([await shown('1', 'title', 'uk'), await shown('2', 'title', 'uk')], ['Суп-карі', 'Карі-суп']);
  // English is missing in both: one batch fills both versions, and a place sent in a later part of the same batch is
  // not "another batch" (a unit's places can straddle two parts).
  assert.deepEqual((await write(app, 'a-en', { job: jobA('0001.en'), entries: [at(t1, 'en', 'Soup curry'), at(t2, 'en', 'Soup curry')] })).json().counts, { written: 2 });
  const [p1, p2] = [place('1', 'preparation', LEG), place('2', 'preparation', LEG)];
  assert.deepEqual((await write(app, 'a-en-part0', { job: jobA('0002.en'), entries: [at(p1, 'en', EN[`${LEG}:preparation`])] })).json().counts, { written: 1 });
  assert.deepEqual((await write(app, 'a-en-part1', { job: jobA('0002.en'), entries: [at(p2, 'en', EN[`${LEG}:preparation`])] })).json().counts, { written: 1 });

  // Version 2 also shows what it borrows from version 1: a late answer for either place changes nothing.
  const [n1, n2] = [place('1', 'name', LEG), place('2', 'name', LEG)];
  await write(app, 'c-uk', { job: { id: 'job-c', batch: '0001.uk', generator: 'test translator v3' }, entries: [at(n1, 'uk', 'Куряче стегно')] });
  assert.equal(await shown('2', 'name', 'uk', LEG), 'Куряче стегно');
  const borrowed = await write(app, 'a-uk-names', { job: jobA('0003.uk'), entries: [at(n1, 'uk', UK[`${LEG}:name`]), at(n2, 'uk', UK[`${LEG}:name`])] });
  assert.deepEqual(borrowed.json().results.map(r => [r.status, r.by?.job]), [['filled', 'job-c'], ['filled', 'job-c']]);
  assert.equal(await shown('2', 'name', 'uk', LEG), 'Куряче стегно');
  // Once job C is withdrawn both places are real gaps again, and a new batch fills each version (as batch 0039 did).
  assert.equal((await request(app, 'POST', '/translations/batches/job-c/0001.uk/disable', { reason: '工程测试：撤回' })).statusCode, 200);
  assert.deepEqual((await write(app, 'a-uk-refill', { job: jobA('0004.uk'), entries: [at(n1, 'uk', UK[`${LEG}:name`]), at(n2, 'uk', UK[`${LEG}:name`])] })).json().counts, { written: 2 });
  assert.deepEqual([await shown('1', 'name', 'uk', LEG), await shown('2', 'name', 'uk', LEG)], [UK[`${LEG}:name`], UK[`${LEG}:name`]]);

  // The earlier rules still come first: the same key replays its original receipt, a person's value is protected,
  // and job A's own answer is unchanged or a conflict.
  const replay = await write(app, 'a-uk', { job: jobA('0001.uk'), entries: [at(t1, 'uk', 'Суп-карі'), at(t2, 'uk', 'Суп-карі')] });
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), late.json());
  const signed = structuredClone((await request(app, 'GET', `/recipes/${recipeId}`)).json().recipe);
  signed.title = { zh: '汤咖喱', uk: 'Суп-карі від шефа' };
  assert.equal((await request(app, 'PUT', `/recipes/${recipeId}`, signed, { 'idempotency-key': 'late-v3', 'if-match': '"v2"' })).statusCode, 200);
  const t3 = { ...t2, subject: { ...t2.subject, version: '3' } };
  assert.deepEqual((await write(app, 'a-uk-v3', { job: jobA('0005.uk'), entries: [at(t3, 'uk', 'Суп-карі')] })).json().counts, { protected: 1 });
  assert.deepEqual((await write(app, 'a-uk-same', { job: jobA('0006.uk'), entries: [at(t1, 'uk', 'Суп-карі')] })).json().results, [{ index: 0, status: 'unchanged', by: { job: 'job-a', batch: '0001.uk' } }]);
  assert.deepEqual((await write(app, 'a-uk-other', { job: jobA('0006.uk'), entries: [at(t1, 'uk', 'Карі суп')] })).json().results, [{ index: 0, status: 'conflict', by: { job: 'job-a', batch: '0001.uk' } }]);
});

/** Direct rows of one field and language, in write order: [version, job, text]. Read beside the running app. */
async function directRows(dataDir, field = 'title', lang = 'uk') {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dataDir, 'knowledge.sqlite'), { readOnly: true });
  try { return db.prepare('SELECT subject_version AS v, job_id AS job, text FROM content_translations WHERE field=? AND lang=? ORDER BY rowid').all(field, lang).map(r => [r.v, r.job, r.text]); }
  finally { db.close(); }
}

test('an explicit correction names the original job and batch: it changes only places that batch wrote, never another batch\'s text or a newer revision, and a replay adds nothing (Astra, review of the correction draft)', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const { recipeId, place, shown } = await twoVersions(app);
  const [t1, t2] = [place('1', 'title'), place('2', 'title')];
  const words = async lang => [await shown('1', 'title', lang), await shown('2', 'title', lang)];
  const fix = (job, n) => ({ id: `${job}.r${n}`, batch: '0001.uk', generator: 'test translator v2', revises: job });
  const jobA = batch => ({ id: 'job-a', batch, generator: 'test translator v1' });

  // Job B fills version 2 first. Job A's late batch fills version 1 and writes no row for version 2.
  await write(app, 'b-uk', { job: { id: 'job-b', batch: '0001.uk', generator: 'test translator v2' }, entries: [at(t2, 'uk', 'Карі-суп')] });
  const lateBody = { job: jobA('0001.uk'), entries: [at(t1, 'uk', 'Суп-карі'), at(t2, 'uk', 'Суп-карі')] };
  const late = await write(app, 'a-uk', lateBody);
  assert.deepEqual(late.json().results.map(r => r.status), ['written', 'filled']);
  assert.deepEqual((await directRows(dataDir)).filter(([v, job]) => v === '2' && job === 'job-a'), [], 'no direct row of job A for version 2');
  await write(app, 'a-en', { job: jobA('0001.en'), entries: [at(t1, 'en', 'Soup curry'), at(t2, 'en', 'Soup curry')] });

  // A.r1 has no say over version 2: job A's batch 0001.uk never wrote it.
  assert.deepEqual((await write(app, 'a-r1', { job: fix('job-a', 1), entries: [at(t2, 'uk', 'Карі суп')] })).json().results, [{ index: 0, status: 'not_in_batch' }]);
  // B.r1 names job B and its batch, so it appends a correction for version 2 only.
  const fixBody = { job: fix('job-b', 1), entries: [at(t2, 'uk', 'Карі суп')] };
  const corrected = await write(app, 'b-r1', fixBody);
  assert.deepEqual(corrected.json().results, [{ index: 0, status: 'written' }]);
  assert.deepEqual(await words('uk'), ['Суп-карі', 'Карі суп']);
  // A newer revision first and an older one later: at that place the older one is superseded.
  assert.deepEqual((await write(app, 'b-r3', { job: fix('job-b', 3), entries: [at(t2, 'uk', 'Суп з карі')] })).json().counts, { written: 1 });
  const older = await write(app, 'b-r2', { job: fix('job-b', 2), entries: [at(t2, 'uk', 'Суп із карі')] });
  assert.deepEqual(older.json().results, [{ index: 0, status: 'superseded', by: { job: 'job-b.r3', batch: '0001.uk' } }]);
  assert.deepEqual(await words('uk'), ['Суп-карі', 'Суп з карі']);

  // Replays under the original keys return the original receipts and change nothing: words, the other language, rows.
  const rows = await directRows(dataDir);
  assert.deepEqual(rows, [['2', 'job-b', 'Карі-суп'], ['1', 'job-a', 'Суп-карі'], ['2', 'job-b.r1', 'Карі суп'], ['2', 'job-b.r3', 'Суп з карі']]);
  for (const [key, body, original] of [['b-r1', fixBody, corrected], ['a-uk', lateBody, late]]) {
    const replay = await write(app, key, body);
    assert.deepEqual([replay.headers['idempotency-replayed'], replay.json()], ['true', original.json()], key);
  }
  assert.deepEqual(await directRows(dataDir), rows);
  assert.deepEqual([await words('uk'), await words('en')], [['Суп-карі', 'Суп з карі'], ['Soup curry', 'Soup curry']]);

  // A person's value comes before any correction.
  const signed = structuredClone((await request(app, 'GET', `/recipes/${recipeId}`)).json().recipe);
  signed.title = { zh: '汤咖喱', uk: 'Суп-карі від шефа' };
  assert.equal((await request(app, 'PUT', `/recipes/${recipeId}`, signed, { 'idempotency-key': 'fix-v3', 'if-match': '"v2"' })).statusCode, 200);
  assert.deepEqual((await write(app, 'b-r4', { job: fix('job-b', 4), entries: [at({ ...t2, subject: { ...t2.subject, version: '3' } }, 'uk', 'Суп')] })).json().counts, { protected: 1 });

  // The marker is checked: the ID carries the original job and a number, the original batch exists and is not itself
  // a correction, and a batch keeps the kind it was first written as.
  assert.equal((await write(app, 'bad-id', { job: { ...fix('job-b', 5), id: 'job-x' }, entries: [at(t2, 'uk', 'Суп')] })).statusCode, 400);
  const code = async (key, job) => (await write(app, key, { job, entries: [at(t2, 'uk', 'Суп')] })).json().error?.code;
  assert.equal(await code('no-batch', { ...fix('job-b', 5), batch: '0099.uk' }), 'REVISED_BATCH_NOT_FOUND');
  assert.equal(await code('of-a-fix', { id: 'job-b.r1.r1', batch: '0001.uk', generator: 'g', revises: 'job-b.r1' }), 'REVISED_BATCH_NOT_FOUND');
  assert.equal(await code('kind-changed', { id: 'job-b.r1', batch: '0001.uk', generator: 'test translator v2' }), 'BATCH_REVISES_MISMATCH');
});

test('a correction is judged by what its batch actually wrote and what is recorded as its revision, place by place, never by names or borrowed text (Astra, scope cases of the correction draft)', async () => {
  const fix = n => ({ id: `job-b.r${n}`, batch: '0001.uk', generator: 'offline-probe', revises: 'job-b' });
  const plain = (id, batch = '0001.uk') => ({ id, batch, generator: 'offline-probe' });
  // Steps: [job or 'disable' (job-b/0001.uk), {version: text}, statuses, words of v1 and v2 after it]; then direct rows.
  const cases = {
    inherited: [[[plain('job-b'), { 1: 'Суп-карі' }, ['written'], ['Суп-карі', 'Суп-карі']],
      [fix(1), { 2: 'Карі суп' }, ['not_in_batch'], ['Суп-карі', 'Суп-карі']]],
    [['1', 'job-b', 'Суп-карі']]],
    direct: [[[plain('job-b'), { 1: 'Суп-карі', 2: 'Карі-суп' }, ['written', 'written'], ['Суп-карі', 'Карі-суп']],
      [fix(1), { 2: 'Карі суп' }, ['written'], ['Суп-карі', 'Карі суп']]],
    [['1', 'job-b', 'Суп-карі'], ['2', 'job-b', 'Карі-суп'], ['2', 'job-b.r1', 'Карі суп']]],
    similarName: [[[plain('job-b.r1'), { 2: 'Карі-суп' }, ['written'], [null, 'Карі-суп']],
      [plain('job-b'), { 1: 'Суп-карі' }, ['written'], ['Суп-карі', 'Карі-суп']],
      [fix(2), { 2: 'Карі суп' }, ['not_in_batch'], ['Суп-карі', 'Карі-суп']]],
    [['2', 'job-b.r1', 'Карі-суп'], ['1', 'job-b', 'Суп-карі']]],
    suffixOnly: [[[plain('job-b'), { 1: 'Суп-карі', 2: 'Карі-суп' }, ['written', 'written'], ['Суп-карі', 'Карі-суп']],
      ['disable', null, null, [null, null]],
      [plain('job-b.r1'), { 2: 'Суп з карі' }, ['written'], [null, 'Суп з карі']],
      [fix(2), { 2: 'Суп із карі' }, ['filled'], [null, 'Суп з карі']]],
    [['1', 'job-b', 'Суп-карі'], ['2', 'job-b', 'Карі-суп'], ['2', 'job-b.r1', 'Суп з карі']]],
    mixedOrder: [[[plain('job-b'), { 1: 'Суп-карі', 2: 'Карі-суп' }, ['written', 'written'], ['Суп-карі', 'Карі-суп']],
      [fix(3), { 1: 'Суп з карі' }, ['written'], ['Суп з карі', 'Карі-суп']],
      [fix(2), { 1: 'Суп із карі', 2: 'Карі суп' }, ['superseded', 'written'], ['Суп з карі', 'Карі суп']]],
    [['1', 'job-b', 'Суп-карі'], ['2', 'job-b', 'Карі-суп'], ['1', 'job-b.r3', 'Суп з карі'], ['2', 'job-b.r2', 'Карі суп']]],
    // The original batch withdrawn and the place truly missing: its correction may restore it.
    restore: [[[plain('job-b'), { 1: 'Суп-карі', 2: 'Карі-суп' }, ['written', 'written'], ['Суп-карі', 'Карі-суп']],
      ['disable', null, null, [null, null]],
      [fix(1), { 2: 'Карі суп' }, ['written'], [null, 'Карі суп']]],
    [['1', 'job-b', 'Суп-карі'], ['2', 'job-b', 'Карі-суп'], ['2', 'job-b.r1', 'Карі суп']]],
    // Another batch of the same job is another batch: its correction does not reach batch 0001's place.
    otherBatch: [[[plain('job-b'), { 2: 'Карі-суп' }, ['written'], [null, 'Карі-суп']],
      [plain('job-b', '0002.uk'), { 1: 'Суп-карі' }, ['written'], ['Суп-карі', 'Карі-суп']],
      [{ ...fix(1), batch: '0002.uk' }, { 1: 'Карі суп', 2: 'Карі суп' }, ['written', 'not_in_batch'], ['Карі суп', 'Карі-суп']]],
    [['2', 'job-b', 'Карі-суп'], ['1', 'job-b', 'Суп-карі'], ['1', 'job-b.r1', 'Карі суп']]],
  };
  for (const [name, [steps, expectedRows]] of Object.entries(cases)) {
    const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
    const app = await buildApp({ dataDir });
    try {
      const { place, shown } = await twoVersions(app);
      for (const [n, [job, texts, statuses, words]] of steps.entries()) {
        if (job === 'disable') assert.equal((await request(app, 'POST', '/translations/batches/job-b/0001.uk/disable', { reason: '工程测试：停用原批' })).statusCode, 200);
        else {
          const body = { job, entries: Object.entries(texts).map(([version, text]) => at(place(version, 'title'), 'uk', text)) };
          const response = await write(app, `${name}-${n}`, body);
          assert.deepEqual(response.json().results?.map(r => r.status), statuses, `${name} step ${n}: ${response.body}`);
          const replay = await write(app, `${name}-${n}`, body);
          assert.deepEqual([replay.headers['idempotency-replayed'], replay.body], ['true', response.body], `${name} step ${n} replays its receipt`);
        }
        assert.deepEqual([await shown('1', 'title', 'uk'), await shown('2', 'title', 'uk')], words, `${name} step ${n} words`);
      }
      assert.deepEqual(await directRows(dataDir), expectedRows, `${name} direct rows`);
    } finally { await app.close(); await rm(dataDir, { recursive: true, force: true }); }
  }
});

test('writes in the same millisecond keep the revision order: a higher revision shows at once and a later lower one is superseded, alike in reads, search and writes (Sol review of a37b8fe)', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const { recipeId, place, shown } = await twoVersions(app);
  const fix = (n, batch) => ({ id: `job-b.r${n}`, batch, generator: 'test translator v2', revises: 'job-b' });

  // Rows written in one millisecond, the original's ID sorting after the revision's: the case a tie-break on time and
  // then a random ID got wrong. They go straight into SQLite so the case is exact.
  const p = place('2', 'title'), at0 = '2026-12-14T08:52:00.000Z';
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dataDir, 'knowledge.sqlite'));
  try {
    const batch = db.prepare('INSERT INTO content_translation_batches(job_id,batch_id,generator,created_at,revises) VALUES(?,?,?,?,?)');
    batch.run('job-b', '0001.uk', 'test translator v2', at0, null);
    batch.run('job-b.r3', '0001.uk', 'test translator v2', at0, 'job-b');
    const row = db.prepare(`INSERT INTO content_translations(id,subject_kind,subject_id,subject_version,target_kind,target_id,field,lang,source_hash,text,origin,job_id,batch_id,created_at)
      VALUES(?,'recipe',?,'2','dish','','title','uk',?,?,'machine',?,'0001.uk',?)`);
    row.run('ffffffff-ffff-4fff-8fff-ffffffffffff', recipeId, p.sourceHash, 'Карі-суп', 'job-b', at0);
    row.run('00000000-0000-4000-8000-000000000000', recipeId, p.sourceHash, 'Суп з карі', 'job-b.r3', at0);
  } finally { db.close(); }
  assert.equal(await shown('2', 'title', 'uk'), 'Суп з карі', 'the higher revision shows at once');
  const older = await write(app, 'same-ms-r2', { job: fix(2, '0001.uk'), entries: [at(p, 'uk', 'Суп із карі')] });
  assert.deepEqual(older.json().results, [{ index: 0, status: 'superseded', by: { job: 'job-b.r3', batch: '0001.uk' } }]);
  assert.equal(await shown('2', 'title', 'uk'), 'Суп з карі');
  const library = async q => (await request(app, 'GET', `/recipes?q=${encodeURIComponent(q)}`)).json().items.length;
  assert.deepEqual([await library('Суп з карі'), await library('Карі-суп'), await library('Суп із карі')], [1, 0, 0], 'search shows the same word');

  // Through the API with the clock frozen, at every place of version 1: whatever the random IDs are, the revision
  // written last shows, and a lower one arriving after it is superseded.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-14T09:00:00.000Z') });
  const places = [['title', '', EN.title], ['name', LEG], ['preparation', LEG], ['original', LEG], ['name', CURRY], ['original', CURRY], ['text', STEP]]
    .map(([field, row, text]) => ({ place: place('1', field, row), field, row, text: text ?? EN[`${row}:${field}`] }));
  for (const [i, { place: q, field, row, text }] of places.entries()) {
    const batch = `${String(i + 2).padStart(4, '0')}.en`, send = (key, job, words) => write(app, `frozen-${i}-${key}`, { job, entries: [at(q, 'en', words)] });
    assert.deepEqual((await send('b', { id: 'job-b', batch, generator: 'test translator v2' }, text)).json().counts, { written: 1 }, `${field} original`);
    assert.deepEqual((await send('r3', fix(3, batch), `${text} (newer wording)`)).json().counts, { written: 1 }, `${field} r3`);
    assert.equal(await shown('1', field, 'en', row), `${text} (newer wording)`, `${field}: r3 shows at once`);
    assert.deepEqual((await send('r2', fix(2, batch), `${text} (older wording)`)).json().results, [{ index: 0, status: 'superseded', by: { job: 'job-b.r3', batch } }], `${field} r2`);
    assert.equal(await shown('1', field, 'en', row), `${text} (newer wording)`, `${field}: r3 still shows`);
  }
  t.mock.timers.reset();
});

/**
 * The current candidate of a source is its latest: newest first, and two made in the same millisecond in the order they
 * were made in. Candidate IDs are random UUIDs and say nothing about order. The translation inventory, the kitchen catalog
 * and the favorites list all read that one definition (candidate-order.mjs) and judge the status only after picking the
 * latest, exactly as approved 05 (5b0308a) does. The first seven cases are Astra's counterexample (candidate order
 * 5b0308a / 7a50918). The last two are Sol's: an older candidate translated in both languages must not hide the missing
 * title of a newer one that reads the same — once with the UUIDs the wrong way round (the counterexample) and once in
 * write order (the control, which passes either way). Each case is its own test, so a failure names the case.
 */
const ORDER_HIGH = 'ffffffff-ffff-4fff-bfff-ffffffffffff', ORDER_LOW = '11111111-1111-4111-8111-111111111111';
const ORDER_T0 = '2099-12-14T00:00:00.000Z', ORDER_T1 = '2099-12-14T00:00:00.001Z';   // both after the candidate the API makes
// Approved 05 (5b0308a), kitchen catalog selection verbatim: the latest candidate of a source by time, then write order.
const KITCHEN_05 = `SELECT c.id FROM favorite_source_items i
  JOIN favorite_candidates c ON c.id=(SELECT n.id FROM favorite_candidates n WHERE n.source_item_id=i.id ORDER BY n.created_at DESC,n.rowid DESC LIMIT 1)
  WHERE i.state<>'non_recipe' AND c.status='needs_review'`;
const ORDER_CASES = [
  ['both pending', 'needs_review', 'needs_review', {}, true],
  ['first rejected', 'rejected', 'needs_review', {}, true],
  ['second rejected', 'needs_review', 'rejected', {}, false],
  ['second approved', 'needs_review', 'approved', {}, false],
  ['different times', 'needs_review', 'needs_review', { later: true }, true],
  ['ascending UUIDs', 'needs_review', 'needs_review', { ascending: true }, true],
  ['non-recipe source', 'needs_review', 'needs_review', { nonRecipe: true }, false],
  ['same title, the older translated in both languages', 'needs_review', 'needs_review', { sameTitle: true }, true],
  ['same title, ascending UUIDs (control)', 'needs_review', 'needs_review', { sameTitle: true, ascending: true }, true],
];
for (const [name, firstStatus, secondStatus, { later, ascending, nonRecipe, sameTitle }, listed] of ORDER_CASES) {
  test(`the inventory, the kitchen catalog and the favorites list take the same latest candidate of a source: ${name} (Astra, candidate order 5b0308a / 7a50918)`, async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
    const app = await buildApp({ dataDir });
    try {
      // A source, its capture and one candidate through the API; then two more candidates of that source written straight
      // into SQLite, so their time and the order of their IDs are exact. The first one is created first.
      const template = await candidate(app);
      const recipeId = (await request(app, 'POST', '/recipes', { title: { zh: '工程验例·已转存' }, ingredients: [], steps: [] }, { 'idempotency-key': `saved-${name}` })).json().id;
      const ids = ascending ? [ORDER_LOW, ORDER_HIGH] : [ORDER_HIGH, ORDER_LOW], titles = sameTitle ? ['黄瓜', '黄瓜'] : ['黄瓜', '黄瓜加姜'];
      // With the same title the two documents still differ elsewhere, so their digests differ while the title's fingerprint is the same.
      const docs = titles.map((zh, at) => JSON.stringify({ recipe: { title: { zh }, ingredients: [], steps: [] }, ...(at === 1 && sameTitle ? { source: 'second' } : {}) }));
      const digests = docs.map(d => createHash('sha256').update(d).digest('hex'));
      const db = new DatabaseSync(join(dataDir, 'knowledge.sqlite'));
      let source;
      try {
        const row = db.prepare('SELECT source_item_id,capture_id FROM favorite_candidates WHERE id=?').get(template.id);
        source = row.source_item_id;
        const insert = db.prepare(`INSERT INTO favorite_candidates(id,source_item_id,capture_id,digest,document,status,reviewer,review_note,recipe_id,recipe_version,created_at,reviewed_at)
          VALUES(?,?,?,?,?,?,?,NULL,?,?,?,?)`);
        const put = (i, status, at) => insert.run(ids[i], source, row.capture_id, digests[i], docs[i], status, status === 'needs_review' ? null : '测试',
          status === 'approved' ? recipeId : null, status === 'approved' ? 1 : null, at, status === 'needs_review' ? null : at);
        put(0, firstStatus, ORDER_T0);
        put(1, secondStatus, later ? ORDER_T1 : ORDER_T0);
        if (nonRecipe) db.prepare("UPDATE favorite_source_items SET state='non_recipe' WHERE id=?").run(source);
      } finally { db.close(); }
      // The first candidate's title is translated. That must not cover the second candidate's missing title: the translation
      // belongs to that candidate's own version of the document.
      for (const lang of sameTitle ? ['uk', 'en'] : ['uk']) {
        assert.deepEqual((await write(app, `first-${name}-${lang}`, { job: job('older'), entries: [{ subject: { kind: 'candidate', id: ids[0], version: digests[0] },
          target: { kind: 'dish', id: '' }, field: 'title', lang, sourceHash: fieldFingerprint(titles[0]), text: lang === 'uk' ? 'Огірок' : 'Cucumber' }] })).json().counts, { written: 1 });
      }

      // Both inventory scopes list the second candidate exactly when it is the latest one still waiting, with its own digest and
      // source text, both languages missing; an older candidate never comes back.
      const want = listed ? [1] : [];
      for (const scope of ['missing', 'all']) {
        const items = (await request(app, 'GET', `/translations/inventory?scope=${scope}`)).json().items.filter(item => item.subject.kind === 'candidate');
        assert.deepEqual(items.filter(item => ids.includes(item.subject.id)).map(item => ids.indexOf(item.subject.id)), want, `scope ${scope}: candidates listed`);
        assert.equal(items.some(item => item.subject.id === template.id), false, `scope ${scope}: an older candidate never comes back`);
        for (const item of items.filter(i => ids.includes(i.subject.id))) {
          const title = item.fields.find(f => f.field === 'title');
          assert.deepEqual([item.subject.version, title.source, title.status.uk, title.status.en], [digests[1], titles[1], 'missing', 'missing'], `scope ${scope}: the second candidate as it is`);
        }
      }
      // This tree's kitchen catalog, asked for every subject, lists the same candidate, and approved 05's selection agrees.
      const catalog = (await request(app, 'GET', '/kitchen/subjects?scope=all&limit=50')).json().items.map(item => item.subject.candidateId).filter(id => ids.includes(id) || id === template.id);
      assert.deepEqual(catalog, listed ? [ids[1]] : [], 'the kitchen catalog lists the same candidate and no older one');
      const check = new DatabaseSync(join(dataDir, 'knowledge.sqlite'), { readOnly: true });
      try { assert.deepEqual(check.prepare(KITCHEN_05).all().map(r => r.id).filter(id => ids.includes(id)).map(id => ids.indexOf(id)), want, 'approved 05 agrees'); }
      finally { check.close(); }
      // The list shows that candidate with its own status and title; the source's own candidates are newest first.
      const summary = (await request(app, 'GET', '/favorites/items')).json().items.find(item => item.id === source)?.candidateSummary;
      assert.deepEqual([summary?.candidateId, summary?.status, summary?.title], [ids[1], secondStatus, { zh: titles[1] }], 'the list summary is the latest candidate, with its status and title');
      assert.deepEqual((await request(app, 'GET', `/favorites/items/${source}/candidates`)).json().items.map(c => c.id), [ids[1], ids[0], template.id], 'newest first');
    } finally { await app.close(); await rm(dataDir, { recursive: true, force: true }); }
  });
}
