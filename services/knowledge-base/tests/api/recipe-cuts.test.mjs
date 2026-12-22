import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../apps/api/app.mjs';
import { answerContext, dishFingerprint, rowFingerprint, translatableFields } from '../../apps/api/kitchen-locator.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-recipe-cut-'));
  let app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(method, path, payload, expected = method === 'POST' ? 201 : 200, headers = {}) {
    const response = await app.inject({ method, url: '/api/v1' + path, payload,
      headers: { host: '127.0.0.1:4390', 'x-kb-client': 'web', 'idempotency-key': randomUUID(), ...headers } });
    assert.equal(response.statusCode, expected, method + ' ' + path + ' ' + response.body);
    return response;
  }
  return { call, reopen: async () => { await app.close(); app = await buildApp({ dataDir }); } };
}
const match = version => ({ 'if-match': '"v' + version + '"' });
const agent = { 'x-kb-client': 'agent' };
const slice = { action: 'thin-slice', sizeMm: 1.001 };
const source = format => ({
  ...(format ? { recipeFormatVersion: format } : {}),
  title: { zh: '工程用洋葱' }, baseServings: 3, tags: ['工程'],
  ingredients: [0, 1].map(i => ({
    id: randomUUID(), name: { zh: '洋葱' }, rawText: '原文 ' + i, preparation: { zh: '保留原方 ' + i },
    ...(format ? { kitchenPrep: { note: { zh: '厨房说明 ' + i }, timing: 'morning' } } : {}),
    ...(format === '3' ? { originalAmount: '半个', qty: { value: '3.50', unit: 'g' },
      qtySource: { kind: 'measured', by: '工程', date: '2026-12-20' } } : { amount: { kind: 'unknown' } }),
  })),
  steps: [{ id: randomUUID(), text: { zh: '分次加入' } }],
});

for (const format of [undefined, '2', '3']) test('format ' + (format ?? '1') + ' preserves separate cuts on repeated rows, raw values and immutable revisions', async t => {
  const { call, reopen } = await fixture(t);
  const first = (await call('POST', '/recipes', source(format))).json();
  const namesake = (await call('POST', '/recipes', source(format))).json();
  const path = '/recipes/' + first.id;
  const original = await call('GET', path + '/revisions/1');
  const next = structuredClone(first.recipe);
  next.ingredients[0].prepCut = slice;
  next.ingredients[1].prepCut = { action: 'chunks', sizeMm: 20, stage: 'after-cooking' };
  const saved = (await call('PUT', path, next, 200, match(1))).json();
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.recipe, next);
  assert.equal((await call('PUT', path, first.recipe, 409, match(2))).json().error.code, 'PREP_CUT_REQUIRED');
  if (format) {
    const downgraded = source();
    downgraded.ingredients.forEach((row, i) => { row.id = next.ingredients[i].id; row.prepCut = null; });
    assert.equal((await call('PUT', path, downgraded, 409, match(2))).json().error.code, 'FORMAT_DOWNGRADE');
  }
  for (const fn of [answerContext, dishFingerprint, translatableFields]) assert.deepEqual(fn(next), fn(first.recipe));
  for (const [i, row] of next.ingredients.entries()) assert.equal(rowFingerprint(next, row), rowFingerprint(first.recipe, first.recipe.ingredients[i]));
  const moved = structuredClone(next);
  moved.ingredients.reverse();
  moved.ingredients[0].prepCut = { action: 'tear', stage: 'chef-only' };
  await call('PUT', path, moved, 200, match(2));
  await reopen();
  assert.deepEqual((await call('GET', path)).json().recipe, moved);
  assert.deepEqual((await call('GET', path + '/revisions/2')).json().recipe, next);
  assert.equal((await call('GET', path + '/revisions/1')).body, original.body);
  assert.deepEqual((await call('GET', '/recipes/' + namesake.id)).json(), namesake);
});

test('only explicit removal clears a cut. A stale edit cannot overwrite it, and a lost reply replays byte for byte', async t => {
  const { call, reopen } = await fixture(t);
  const recipe = source('3');
  recipe.unknowns = [{ kind: 'cut-size', text: '原话', ingredientRowId: recipe.ingredients[0].id }];
  recipe.ingredients[0].prepCut = slice;
  recipe.ingredients[1].prepCut = { action: 'half-rings' };
  const { id } = (await call('POST', '/recipes', recipe)).json();
  const path = '/recipes/' + id;
  const oldClient = structuredClone(recipe);
  delete oldClient.ingredients[0].prepCut;
  const refused = await call('PUT', path, oldClient, 409, match(1));
  assert.equal(refused.json().error.code, 'PREP_CUT_REQUIRED');
  const explicit = structuredClone(oldClient);
  explicit.ingredients[0].prepCut = null;
  const headers = { ...match(1), 'idempotency-key': randomUUID() };
  const saved = await call('PUT', path, explicit, 200, headers);
  assert.equal(saved.headers.etag, '"v2"');
  assert.equal('prepCut' in saved.json().recipe.ingredients[0], false);
  assert.deepEqual(saved.json().recipe.ingredients[1].prepCut, recipe.ingredients[1].prepCut);
  assert.deepEqual(saved.json().recipe.unknowns, recipe.unknowns);
  assert.equal((await call('PUT', path, recipe, 409, match(1))).json().error.code, 'VERSION_CONFLICT');
  await call('PUT', path, recipe, 200, match(2));
  await reopen();
  const replay = await call('PUT', path, explicit, 200, headers);
  assert.equal(replay.body, saved.body);
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.equal((await call('PUT', path, oldClient, 409, headers)).json().error.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await call('GET', path + '/revisions')).json().items.length, 3);
  assert.equal('prepCut' in (await call('GET', path + '/revisions/2')).json().recipe.ingredients[0], false);
  const removed = structuredClone(recipe);
  removed.ingredients.shift();
  delete removed.unknowns;
  await call('PUT', path, { ...removed, unknowns: [] }, 200, match(3));
  assert.deepEqual((await call('GET', path)).json().recipe.ingredients, removed.ingredients);
});

test('a recipe cut only accepts known actions, stages and applicable millimetre measurements', async t => {
  const { call } = await fixture(t);
  for (const prepCut of [null, {}, 'slice', [], { action: 'boil' }, { action: 'slice', owner: 'helper' },
    { action: 'slice', stage: 'raw' }, { action: 'slice', timing: 'morning' }, { action: 'mince', sizeMm: 3 },
    { action: 'score', sizeMm: 3 }, ...['1', 0.099, 1000.001, 3.1415].map(sizeMm => ({ action: 'slice', sizeMm }))]) {
    const recipe = source('3');
    recipe.ingredients[0].prepCut = prepCut;
    assert.equal((await call('POST', '/recipes', recipe, 400)).json().error.code, 'INVALID_RECIPE');
  }
  assert.equal((await call('GET', '/recipes')).json().items.length, 0);
});

test('a background client cannot add, replace, remove or move a chef cut to a new ingredient', async t => {
  const { call } = await fixture(t);
  const standard = (await call('POST', '/ingredients', { name: { zh: '黄瓜' } })).json();
  const recipe = source();
  recipe.ingredients[0].prepCut = slice;
  await call('POST', '/recipes', recipe, 403, agent);
  const { id } = (await call('POST', '/recipes', recipe)).json();
  const path = '/recipes/' + id;
  for (const change of [r => { r.ingredients[0].prepCut = { action: 'rings' }; }, r => { r.ingredients[0].prepCut = null; },
    r => { r.ingredients.shift(); }, r => { r.ingredients[0].name.zh = '生姜'; },
    r => { r.ingredients[0].ingredientId = standard.id; }]) {
    const next = structuredClone(recipe);
    change(next);
    await call('PUT', path, next, 403, { ...agent, ...match(1) });
  }
  await call('PUT', path, { ...recipe, description: { zh: '不影响刀工' } }, 200, { ...agent, ...match(1) });
  assert.deepEqual((await call('GET', path)).json().recipe.ingredients[0].prepCut, slice);
});

test('editing only the cut retains the chef tags, standard bindings, exact Ukrainian translations and named sources', async t => {
  const { call, reopen } = await fixture(t);
  const standard = (await call('POST', '/ingredients', { name: { zh: '洋葱', uk: 'Цибуля' } })).json();
  const image = (await call('POST', '/assets/external', { kind: 'image', url: 'https://example.invalid/fixture.png' })).json();
  const sourceRecord = (await call('POST', '/sources', { kind: 'text', textContent: '原始来源' })).json();
  const original = source('3');
  original.assets = [{ assetId: image.id, role: 'cover' }];
  original.sources = [{ sourceId: sourceRecord.id }];
  for (const row of original.ingredients) row.ingredientId = standard.id;
  const { id, recipe, media, sourceRecords } = (await call('POST', '/recipes', original)).json();
  const path = '/recipes/' + id;
  const tags = { cuisine: 'sichuan', heat: 'spicy', category: 'hot', methods: ['stir_fry'] };
  const [base] = (await call('GET', '/kitchen/dish-tags')).json().items;
  const chosen = (await call('PUT', '/kitchen/dish-tags', { kind: 'recipe', id, version: 1, revision: base.revision, baseTags: base.tags, tags })).json();
  const { fields } = (await call('GET', '/translations/inventory')).json().items.find(item => item.subject.id === id);
  const entries = fields.filter(f => f.field === 'name' || f.field === 'title').map(({ field, target, sourceHash }) => ({
    subject: { kind: 'recipe', id, version: '1' }, field, target, sourceHash, lang: 'uk',
    text: field === 'title' ? 'Цибуля для тесту' : 'Цибуля',
  }));
  const words = (await call('POST', '/translations', { job: { id: 'cuts', batch: 'b1', generator: 'fixture' }, entries }, 200, agent)).json();
  assert.deepEqual(words.counts, { written: 3 });
  const translations = (await call('GET', path + '?translations=1')).json().translations;
  assert.equal(translations.ingredients[recipe.ingredients[1].id].name.uk.text, 'Цибуля');
  const before = (await call('GET', path + '/classification')).json();
  assert.equal(before.rows[0].binding.ingredientId, standard.id);
  const edit = structuredClone(recipe);
  edit.ingredients[0].prepCut = slice;
  edit.ingredients[1].prepCut = { action: 'rings' };
  const response = await call('PUT', path, edit, 200, match(1));
  assert.equal('translations' in response.json(), false);
  await reopen();
  const saved = (await call('GET', path + '?translations=1')).json();
  assert.deepEqual(saved.recipe, edit);
  assert.deepEqual(saved.media, media);
  assert.deepEqual(saved.sourceRecords, sourceRecords);
  assert.deepEqual(saved.translations, translations);
  assert.deepEqual((await call('GET', path + '/classification')).json(), { ...before, version: 2 });
  assert.deepEqual((await call('GET', '/kitchen/dish-tags')).json().items, [{ ...chosen, version: 2 }]);
  assert.equal((await call('GET', '/recipes?q=' + encodeURIComponent('Цибуля'))).json().items[0].id, id);
});
