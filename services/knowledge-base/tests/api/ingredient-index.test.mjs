import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../../apps/api/app.mjs';

const route = '/kitchen/ingredient-index';
const recipe = () => ({
  title: { zh: '工程样例', uk: 'Приклад' },
  ingredients: ['一把蒜', '洋葱', '洋葱'].map(zh => ({ id: randomUUID(), name: { zh },
    rawText: 'PRIVATE', amount: { kind: 'text', raw: 'PRIVATE' }, preparation: { zh: 'PRIVATE' } })),
  steps: [{ id: randomUUID(), text: { zh: 'PRIVATE' } }],
});

async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-index-'));
  const app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return async (path, payload, expected = payload ? 201 : 200, method = payload ? 'POST' : 'GET', headers) => {
    const response = await app.inject({ method, url: '/api/v1' + path, payload, headers: {
      host: '127.0.0.1:4390', ...(payload ? { 'x-kb-client': 'agent', 'idempotency-key': randomUUID() } : {}), ...headers,
    } });
    assert.equal(response.statusCode, expected, response.body);
    if (path.startsWith(route)) {
      assert.doesNotMatch(response.body, /PRIVATE|captureId|rawText|ingredientId|fieldEvidence|sourceItemId|http:/);
      if (expected === 200) assert.match(response.headers['cache-control'], /no-store/);
    }
    return response.json();
  };
}

test('ingredient index returns only field-level names and version, keeps repeated lines and has no side effects', async t => {
  const call = await setup(t);
  assert.deepEqual(await call(route), { items: [], total: 0, nextCursor: null });
  const original = await call('/recipes', recipe());
  const before = await call('/recipes/' + original.id);
  const item = { kind: 'recipe', id: original.id, version: 1, title: before.recipe.title,
    ingredients: before.recipe.ingredients.map(({ name }) => ({ name })) };
  assert.deepEqual(await call(route), { items: [item], nextCursor: null, total: 1 });
  const target = route + '?kind=recipe&id=' + original.id + '&version=1';
  assert.deepEqual(await call(target), { items: [item], nextCursor: null, total: 1 });
  await call(target + '&limit=1', undefined, 400);
  await call(target + '&kind=recipe', undefined, 400);
  await call(target.replace('version=1', 'version=2'), undefined, 409);
  assert.deepEqual(await call('/recipes/' + original.id), before);
  for (const query of ['scope=all', 'q=foo', 'limit=0', 'limit=101', 'limit=1&limit=1', 'cursor=bad', 'cursor=', 'translations=0']) {
    await call(route + '?' + query, undefined, 400);
  }
});

test('index does not splice pages across edits, duplicate dishes or translations', async t => {
  const call = await setup(t);
  const saved = await Promise.all([call('/recipes', recipe()), call('/recipes', recipe())]);
  const page = await call(route + '?limit=1');
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 1);
  assert.match(page.nextCursor, /^[a-f0-9]{64}_1$/);
  const next = route + '?cursor=' + page.nextCursor;
  const rest = await call(next);
  assert.equal(rest.nextCursor, null);
  assert.deepEqual([page.items[0].id, rest.items[0].id], saved.map(x => x.id).sort());
  await call(next + '&translations=1', undefined, 409);
  const first = saved[0];
  await call('/recipes/' + first.id, { ...first.recipe, title: { zh: '改名' } }, 200, 'PUT', { 'if-match': '"v1"' });
  await call(next, undefined, 409);
  const latest = (await call(route)).items.find(x => x.id === first.id);
  assert.equal(latest.version, 2);
  assert.deepEqual(latest.title, { zh: '改名' });
});

test('translated index rejects a cursor after a second part of the same translation batch', async t => {
  const call = await setup(t);
  for (let i = 0; i < 2; i++) await call('/recipes', { ...recipe(), title: { zh: '工程样例' } });
  const inventory = (await call('/translations/inventory')).items;
  const plain = await call(route + '?limit=1');
  const [first, second] = (await call(route)).items;
  const entry = ({ kind, id, version }, lang, text) => {
    const { field, target, sourceHash } = inventory.find(x => x.subject.id === id).fields.find(f => f.field === 'title');
    return { subject: { kind, id, version: String(version) }, field, target, sourceHash, lang, text };
  };
  const job = { id: 'run', batch: 'b1', generator: 'fixture' };
  const write = async entries => assert.deepEqual((await call('/translations', { job, entries }, 200)).counts, { written: entries.length });
  await write([entry(first, 'en', 'Sample')]);
  const page = await call(route + '?limit=1&translations=1');
  assert.deepEqual(page.items[0].translatedTitle, { en: 'Sample' });
  await write([entry(first, 'uk', 'Приклад'), entry(second, 'en', 'Example')]);
  const next = cursor => route + '?translations=1&cursor=' + cursor;
  await call(next(page.nextCursor), undefined, 409);
  assert.equal((await call(route + '?cursor=' + plain.nextCursor)).items[0].id, second.id);
  const fresh = await call(route + '?limit=1&translations=1');
  assert.deepEqual(fresh.items[0].translatedTitle, { en: 'Sample', uk: 'Приклад' });
  assert.deepEqual((await call(next(fresh.nextCursor))).items[0].translatedTitle, { en: 'Example' });
  await call('/translations/batches/run/b1/disable', { reason: '工程测试' }, 200);
  await call(next(fresh.nextCursor), undefined, 409);
});

test('index includes only latest pending candidate and eligible title/name translations beside authored text', async t => {
  const call = await setup(t);
  await call('/favorites/import/apply', { folder: 'test', claimedCount: 1, rows: [{ folder: 'test', index: '1', kind: 'note',
    content_id: '7000000000000002111', url: 'https://www.douyin.com/note/7000000000000002111', author: 'PRIVATE',
    card_alt: 'PRIVATE', display_text: 'PRIVATE' }] });
  const item = (await call('/favorites/items')).items[0];
  const text = '工程样例 一把蒜 洋葱 PRIVATE';
  const capture = await call('/favorites/items/' + item.id + '/captures', { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: item.url, text, segments: [{ kind: 'post_text', locator: '正文', text }] } });
  const ref = { locator: '正文', quote: text };
  const propose = () => call('/favorites/items/' + item.id + '/candidates', { captureId: capture.id, recipe: recipe(),
    fieldEvidence: { title: ref, ingredients: [ref, ref, ref], steps: [ref] }, imageCandidates: [] });
  const first = await propose();
  const pending = await propose();
  const bySubject = candidate => route + '?kind=candidate&id=' + candidate.id + '&version=' + candidate.digest;
  assert.equal((await call('/favorites/candidates/' + first.id)).status, 'needs_review');
  await call(bySubject(first), undefined, 409);
  const shown = { kind: 'candidate', id: pending.id, version: pending.digest, title: pending.recipe.title,
    ingredients: pending.recipe.ingredients.map(({ name }) => ({ name })) };
  const inventory = (await call('/translations/inventory')).items.find(x => x.subject.id === pending.id);
  const entries = inventory.fields.filter(f => f.field === 'title' || f.field === 'name').map(f => ({
    subject: { kind: 'candidate', id: pending.id, version: pending.digest }, target: f.target, field: f.field, lang: 'en',
    sourceHash: f.sourceHash, text: f.field === 'title' ? 'Example' : f.target.id === pending.recipe.ingredients[0].id ? 'A handful of garlic' : 'Onion',
  }));
  await call('/translations', { job: { id: 'index-test', batch: 'b1', generator: 'fixture' }, entries }, 200);
  assert.deepEqual(await call(route), { items: [shown], total: 1, nextCursor: null });
  const translated = await call(route + '?translations=1');
  assert.deepEqual(await call(bySubject(pending) + '&translations=1'), translated);
  assert.deepEqual(translated.items, [{ ...shown, translatedTitle: { en: 'Example' },
    ingredients: shown.ingredients.map((row, i) => ({ ...row, translatedName: { en: i ? 'Onion' : 'A handful of garlic' } })) }]);
  const accepted = await call('/favorites/candidates/' + pending.id + '/review',
    { decision: 'approve', reviewer: 'PRIVATE', note: 'PRIVATE' }, 200);
  await call(bySubject(pending), undefined, 409);
  const after = await call(route);
  assert.equal(after.total, 1);
  assert.equal(after.items[0].kind, 'recipe');
  assert.equal(after.items[0].id, accepted.recipeId);
});
