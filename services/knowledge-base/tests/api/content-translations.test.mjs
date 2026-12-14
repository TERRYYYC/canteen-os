import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../apps/api/app.mjs';
import { fingerprint } from '../../apps/api/content-locator.mjs';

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
  title: 'Soup curry', [`${LEG}:name`]: 'Chicken leg quarter', [`${LEG}:amount`]: '100% (base of the original recipe)',
  [`${LEG}:preparation`]: 'Cut open and flatten the thick part, toss with the marinade, then pan-fry',
  [`${CURRY}:name`]: 'Curry powder', [`${CURRY}:amount`]: '0.5% for marinating the chicken; another 3 g for the soup base',
  [`${STEP}:text`]: 'Marinate the chicken legs, then pan-fry until fragrant; the soup liquid is not measured',
};
const UK = {
  title: 'Суп-карі', [`${LEG}:name`]: 'Куряче стегно з гомілкою', [`${LEG}:amount`]: '100% (основа оригінального рецепта)',
  [`${LEG}:preparation`]: 'Надрізати й розгорнути товсту частину, перемішати з маринадом і обсмажити',
  [`${CURRY}:name`]: 'Порошок карі', [`${CURRY}:amount`]: '0,5% для маринування курки; ще 3 г до бульйону',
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

test('candidate translations are attached beside the document, searchable in English and Ukrainian, and carried to the saved recipe', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const proposed = await candidate(app);

  const inventory = (await request(app, 'GET', '/translations/inventory')).json();
  assert.equal(inventory.objectCount, 1);
  const item = inventory.items[0];
  assert.deepEqual(Object.keys(item.subject).sort(), ['format', 'id', 'kind', 'title', 'version']);
  assert.deepEqual(item.fields.map(f => f.field), ['title', 'name', 'preparation', 'amount', 'name', 'amount', 'text']);
  assert.ok(item.fields.every(f => f.status.en === 'missing' && f.status.uk === 'missing'));
  assert.equal(item.fields.find(f => f.target.id === CURRY && f.field === 'amount').context, '咖喱粉');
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
  const wrong = { ...UK, [`${CURRY}:amount`]: '5% для курки; 3 г до бульйону', [`${STEP}:text`]: 'Замаринувати ніжки й обсмажити' };
  const ukrainian = await write(app, 'w-uk', { job: job('b2'), entries: entries(item, wrong, 'uk') });
  assert.deepEqual(ukrainian.json().counts, { written: 5, rejected: 2 });
  assert.deepEqual(ukrainian.json().results.filter(r => r.status === 'rejected').map(r => r.reasons), [['number_missing:0.5'], ['negation_missing', 'uncertainty_missing']]);
  const fixed = await write(app, 'w-uk2', { job: job('b2'), entries: entries(item, UK, 'uk') });
  assert.deepEqual(fixed.json().counts, { unchanged: 5, written: 2 });
  const stale = await write(app, 'w-stale', { job: job('b3'), entries: [{ ...entries(item, UK, 'uk')[0], sourceHash: fingerprint('title', '旧菜名') }] });
  assert.deepEqual(stale.json().counts, { stale: 1 });

  const read = (await request(app, 'GET', `/favorites/candidates/${proposed.id}`)).json();
  assert.deepEqual(read.recipe.title, recipe.title, 'the candidate document is unchanged');
  assert.doesNotMatch(JSON.stringify(read.recipe), /"(?:en|uk)":/, 'no translation is written into the document');
  assert.deepEqual(read.translations.title, { en: { text: 'Soup curry', origin: 'machine' }, uk: { text: 'Суп-карі', origin: 'machine' } });
  assert.equal(read.translations.ingredients[CURRY].amount.uk.text, UK[`${CURRY}:amount`]);
  assert.equal(read.translations.steps[STEP].text.en.text, EN[`${STEP}:text`]);
  const listed = (await request(app, 'GET', '/favorites/items?state=needs_review')).json().items[0].candidateSummary;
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
  const first = (await request(app, 'GET', `/recipes/${recipeId}`)).json();
  assert.equal(first.version, 1);
  assert.equal(first.translations.ingredients[LEG].preparation.en.text, EN[`${LEG}:preparation`]);
  assert.equal(first.translations.title.uk.text, 'Суп-карі');
  const library = (await request(app, 'GET', '/recipes')).json().items;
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
  const edited = structuredClone(v1.recipe);
  edited.title = { zh: '汤咖喱', en: 'Japanese soup curry' };
  edited.ingredients[1].amount = { kind: 'text', raw: '腌鸡1%；汤料另加3克' };
  const put = await request(app, 'PUT', `/recipes/${recipeId}`, edited, { 'idempotency-key': 'edit-1', 'if-match': '"v1"' });
  assert.equal(put.statusCode, 200, put.body);
  const v2 = put.json();
  assert.equal(v2.version, 2);
  assert.equal(v2.translations.title, undefined, 'the person\'s English title wins and no Ukrainian exists yet');
  assert.equal(v2.translations.ingredients[CURRY].amount, undefined, 'the changed amount needs a new translation');
  assert.equal(v2.translations.ingredients[CURRY].name.en.text, 'Curry powder');
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}/revisions/1`)).json().translations.ingredients[CURRY].amount.en.text, EN[`${CURRY}:amount`], 'history keeps its translation');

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
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}/revisions/2`)).json().translations.ingredients[LEG].name.en.text, 'Chicken leg quarter');
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}/revisions/1`)).json().translations.ingredients[LEG].name, undefined);
  const pinned = (await request(app, 'GET', `/translations/inventory?revision=${recipeId}@1`)).json();
  assert.ok(pinned.items.some(i => i.subject.kind === 'recipe' && i.subject.version === '1' && i.subject.pinned));

  // Batches can be withdrawn; the rows remain for the record but no longer show or match.
  assert.equal((await request(app, 'POST', '/translations/batches/job-test/b1/disable', { reason: '工程测试撤回' }, { 'x-kb-client': 'web' })).statusCode, 403);
  const disabled = await request(app, 'POST', '/translations/batches/job-test/b1/disable', { reason: '工程测试撤回' });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}`)).json().translations.ingredients[CURRY]?.name, undefined);
  assert.equal((await request(app, 'GET', `/recipes?q=${encodeURIComponent('Curry powder')}`)).json().items.length, 0);
  assert.equal((await write(app, 'disabled-batch', { job: job('b1'), entries: entries(item, EN, 'en').slice(0, 1) })).statusCode, 409, 'a withdrawn batch takes no more writes');
  // The same job may answer a withdrawn text again in a new batch, even with identical words, and it shows again.
  const curryName = item.fields.find(f => f.target.id === CURRY && f.field === 'name');
  const again = await write(app, 'again', { job: job('b4'), entries: [{ subject: item.subject, target: curryName.target, field: 'name', lang: 'en', sourceHash: curryName.sourceHash, text: 'Curry powder' }] });
  assert.deepEqual(again.json().counts, { written: 1 });
  assert.equal((await request(app, 'GET', `/recipes/${recipeId}`)).json().translations.ingredients[CURRY].name.en.text, 'Curry powder');
});

test('translation rows and batches are append-only in SQLite', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-translations-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  assert.equal((await request(app, 'GET', '/health')).json().schemaVersion, 7);
  await candidate(app);
  const item = (await request(app, 'GET', '/translations/inventory')).json().items[0];
  await write(app, 'en', { job: job('b1'), entries: entries(item, EN, 'en') });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dataDir, 'knowledge.sqlite'));
  try {
    assert.throws(() => db.exec("UPDATE content_translations SET text='x'"), /append-only/);
    assert.throws(() => db.exec('DELETE FROM content_translations'), /append-only/);
    assert.throws(() => db.exec("UPDATE content_translation_batches SET generator='x'"), /disabled once/);
    assert.throws(() => db.exec('DELETE FROM content_translation_batches'), /kept/);
  } finally { db.close(); }
});
