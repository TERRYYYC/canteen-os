import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildApp } from '../../apps/api/app.mjs';
import { insertCuratedDishTags } from '../../apps/api/dish-tags.mjs';
import { rowFingerprint } from '../../apps/api/kitchen-locator.mjs';

const route = '/kitchen/dish-tags';
const hot = { cuisine: 'sichuan', heat: 'spicy', category: 'hot', methods: ['stir_fry'] };
const soup = { cuisine: 'unknown', heat: 'none', category: 'soup', methods: ['simmer', 'boil'] };
const recipe = () => ({
  title: { zh: '工程样例', uk: 'Приклад' }, tags: ['保留手写标签'],
  ingredients: [{ id: randomUUID(), name: { zh: '南瓜' }, amount: { kind: 'unknown' }, rawText: 'PRIVATE' }],
  steps: [{ id: randomUUID(), text: { zh: 'PRIVATE' } }],
});
const edit = ({ kind, id, version, revision, tags: baseTags }, tags) => ({ kind, id, version, revision, baseTags, tags });

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-dish-tags-'));
  let app = await buildApp({ dataDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, payload, expected = payload ? 201 : 200, method = payload ? 'POST' : 'GET', headers = {}) => {
    const response = await app.inject({ method, url: '/api/v1' + path, payload, headers: {
      host: '127.0.0.1:4390', ...(payload ? { 'x-kb-client': 'web', 'idempotency-key': randomUUID() } : {}), ...headers,
    } });
    assert.equal(response.statusCode, expected, response.body);
    if (path.startsWith(route)) {
      assert.doesNotMatch(response.body, /PRIVATE|captureId|rawText|ingredients|fieldEvidence|sourceItemId|http:|保留手写标签/);
      if (expected === 200) assert.match(response.headers['cache-control'], /no-store/);
    }
    return response;
  };
  const json = async (...args) => (await call(...args)).json();
  const put = (payload, expected = 200, headers) => json(route, payload, expected, 'PUT', headers);
  return { call, json, put, async reopen() { await app.close(); app = await buildApp({ dataDir }); },
    inspect(fn) {
      const db = new DatabaseSync(app.kbConfig.dbPath);
      try { return fn(db); } finally { db.close(); }
    } };
}

test('dish tags cover all current recipes, keep namesakes separate and leave the original recipe and planning judgment untouched', async t => {
  const { json, put } = await fixture(t);
  assert.deepEqual(await json(route), { items: [], nextCursor: null, total: 0 });
  const one = await json('/recipes', recipe()), two = await json('/recipes', recipe());
  const before = await json('/kitchen/catalog');
  const page = await json(route + '?limit=1');
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 1);
  assert.match(page.nextCursor, /^[a-f0-9]{64}_1$/);
  const next = route + '?cursor=' + page.nextCursor;
  const rest = await json(next);
  assert.equal(rest.nextCursor, null);
  const first = page.items[0], second = rest.items[0];
  assert.deepEqual([first.id, second.id], [one.id, two.id].sort());
  assert.deepEqual(first, { kind: 'recipe', id: first.id, version: 1, title: one.recipe.title,
    revision: 0, origin: 'suggested', tags: first.tags });
  assert.deepEqual(Object.keys(first.tags).sort(), ['category', 'cuisine', 'heat', 'methods']);
  const changed = await put(edit(first, hot));
  assert.deepEqual(changed, { ...first, tags: hot, revision: 1, origin: 'chef' });
  assert.deepEqual((await json(route)).items, [changed, second]);
  assert.equal((await json(next, undefined, 409)).error.code, 'INDEX_CHANGED');
  assert.deepEqual(await json('/recipes/' + one.id), one);
  assert.deepEqual(await json('/recipes/' + two.id), two);
  assert.deepEqual(await json('/kitchen/catalog'), before);
});

test('two tabs cannot overwrite a choice or replay a changed body, and reset survives reopening', async t => {
  const { call, json, put, reopen, inspect } = await fixture(t);
  await json('/recipes', recipe());
  const [first] = (await json(route)).items;
  const headers = { 'idempotency-key': randomUUID() }, body = edit(first, soup);
  const write = await call(route, body, 200, 'PUT', headers), chosen = write.json();
  assert.equal(write.headers['idempotency-replayed'], 'false');
  assert.deepEqual(chosen, { ...first, tags: soup, origin: 'chef', revision: 1 });
  await reopen();
  assert.deepEqual((await json(route)).items, [chosen]);
  assert.equal((await put(edit(first, hot), 409)).error.code, 'TAG_REVISION_CONFLICT');
  assert.equal((await put(edit(first, hot), 409, headers)).error.code, 'IDEMPOTENCY_KEY_REUSED');
  const reset = await put(edit(chosen, null));
  assert.deepEqual(reset, { ...first, revision: 2 });
  const replay = await call(route, body, 200, 'PUT', headers);
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.equal(replay.body, write.body);
  await reopen();
  assert.deepEqual((await json(route)).items, [reset]);
  inspect(db => {
    assert.equal(db.prepare('SELECT count(*) n FROM dish_tag_revisions').get().n, 2);
    assert.throws(() => db.exec("UPDATE dish_tag_revisions SET origin='curated'"));
    assert.throws(() => db.exec('DELETE FROM dish_tag_revisions'));
  });
});

test('only valid full chef selections on the current dish version can be written', async t => {
  const { json, put, inspect } = await fixture(t);
  const saved = await json('/recipes', recipe());
  const [first] = (await json(route)).items;
  const body = edit(first, hot);
  await put(body, 403, { 'x-kb-client': 'agent' });
  await put(body, 400, { 'idempotency-key': '' });
  for (const extra of [
    { origin: 'curated' }, { kind: 'ingredient' }, { version: '1' }, { version: 0 }, { revision: -1 }, { revision: '0' },
    { id: 'bad' }, { tags: undefined }, { tags: {} }, { tags: { ...hot, heat: 'very' } }, { tags: { ...hot, note: 'extra' } },
    { baseTags: undefined }, { baseTags: hot.methods }, { tags: { ...hot, methods: ['stir_fry', 'stir_fry'] } },
  ]) await put({ ...body, ...extra }, 400);
  for (const query of ['limit=0', 'limit=101', 'limit=2&limit=1', 'cursor=', 'cursor=1', 'scope=pending', 'translations=2']) {
    await json(route + '?' + query, undefined, 400);
  }
  inspect(db => assert.equal(db.prepare('SELECT count(*) n FROM dish_tag_revisions').get().n, 0));
  const chosen = await put(body);
  await json('/recipes/' + saved.id, { ...saved.recipe, baseServings: 4 }, 200, 'PUT', { 'if-match': '"v1"' });
  const [newer] = (await json(route)).items;
  assert.deepEqual(newer, { ...chosen, version: 2 });
  assert.equal((await put(edit(chosen, null), 409)).error.code, 'VERSION_CONFLICT');
  await json('/recipes/' + saved.id, { ...saved.recipe, steps: [{ id: randomUUID(), text: { zh: '最后拌入辣椒' } }] },
    200, 'PUT', { 'if-match': '"v2"' });
  const [rewritten] = (await json(route)).items;
  assert.equal(rewritten.version, 3);
  assert.equal(rewritten.origin, 'suggested');
  assert.equal(rewritten.revision, chosen.revision);
  await json('/recipes/' + saved.id + '/archive', {}, 200, 'POST', { 'if-match': '"v3"' });
  assert.equal((await json(route)).total, 0);
  await put(edit(rewritten, soup), 409);
});

for (const organized of [false, true]) test('only the current candidate carries its own tags to saved v' + (organized ? 2 : 1), async t => {
  const { json, put, inspect } = await fixture(t);
  await json('/favorites/import/apply', { folder: 'test', claimedCount: 1, rows: [{ folder: 'test', index: '1', kind: 'note',
    content_id: '7000000000000002111', url: 'https://www.douyin.com/note/7000000000000002111', author: 'PRIVATE',
    card_alt: 'PRIVATE', display_text: 'PRIVATE' }] });
  const [item] = (await json('/favorites/items')).items;
  const text = '工程样例 南瓜 PRIVATE';
  const capture = await json('/favorites/items/' + item.id + '/captures', { method: 'manual_post', status: 'ready',
    evidence: { sourceUrl: item.url, text, segments: [{ kind: 'post_text', locator: '正文', text }] } });
  const ref = { locator: '正文', quote: text };
  const propose = () => json('/favorites/items/' + item.id + '/candidates', { captureId: capture.id, recipe: recipe(),
    fieldEvidence: { title: ref, ingredients: [ref], steps: [ref] }, imageCandidates: [] });
  await propose();
  const [old] = (await json(route)).items;
  const superseded = await put(edit(old, hot));
  const pending = await propose();
  const { items: [current], total } = await json(route);
  assert.equal(total, 1);
  assert.deepEqual(current, { kind: 'candidate', id: pending.id, version: pending.digest, title: pending.recipe.title,
    revision: 0, origin: 'suggested', tags: current.tags });
  await put(edit(superseded, soup), 409);
  await put({ ...edit(current, hot), version: old.version }, 409);
  if (organized) {
    const row = pending.recipe.ingredients[0];
    await json('/kitchen/batches', { batchVersion: '1',
      generator: { name: 'kitchen-classify', version: '1', model: 'fixture', instructions: '0'.repeat(64) },
      items: [{ subject: { kind: 'candidate', candidateId: pending.id, digest: pending.digest }, rows: [{
        rowId: row.id, fingerprint: rowFingerprint(pending.recipe, row), role: 'main', roleBasis: '主料为南瓜',
        identity: { status: 'undetermined', reason: '工程样例' },
      }] }],
    }, 201, 'POST', { 'x-kb-client': 'agent' });
    assert.equal(inspect(db => insertCuratedDishTags(db, { ...current, tags: hot })), true);
  }
  const [editable] = (await json(route)).items;
  const key = { 'idempotency-key': randomUUID() };
  const saved = await put(edit(editable, soup), 200, key);
  const pendingPath = '/favorites/candidates/' + pending.id;
  assert.equal((await json(pendingPath)).status, 'needs_review');
  assert.equal((await json('/recipes')).items.length, 0);
  const accepted = await json(pendingPath + '/review', { decision: 'approve', reviewer: 'PRIVATE', note: 'PRIVATE', digest: pending.digest }, 200);
  assert.equal(accepted.effectiveRecipeVersion, organized ? 2 : 1);
  const [promoted] = (await json(route)).items;
  assert.deepEqual(promoted, { ...saved, kind: 'recipe', id: accepted.recipeId, version: accepted.effectiveRecipeVersion });
  await put(edit(saved, hot), 409);
  assert.deepEqual(await put(edit(editable, soup), 200, key), saved);
  inspect(db => assert.equal(db.prepare('SELECT count(*) n FROM dish_tag_revisions').get().n, organized ? 5 : 3));
  if (organized) assert.deepEqual(await put(edit(promoted, null)), { ...promoted, tags: hot, origin: 'curated', revision: 3 });
});

test('a curated suggestion is private to an exact subject and cannot overrule the chef', async t => {
  const { json, put, inspect } = await fixture(t);
  await json('/recipes', recipe());
  const [first] = (await json(route)).items;
  const { kind, id, version } = first;
  const seed = (tags, v = version) => inspect(db => insertCuratedDishTags(db, { kind, id, version: v, tags }));
  assert.equal(seed(hot, 2), false);
  assert.equal(seed(hot), true);
  assert.equal(seed(hot), false);
  const [curated] = (await json(route)).items;
  assert.deepEqual(curated, { ...first, revision: 1, tags: hot, origin: 'curated' });
  const chef = await put(edit(curated, soup));
  assert.equal(seed({ ...hot, heat: 'none' }), false);
  assert.deepEqual((await json(route)).items, [chef]);
  assert.deepEqual(await put(edit(chef, null)), { ...curated, revision: 3 });
});

test('same-version course edits and newly translated titles invalidate the relevant page, without leaking text in write replies', async t => {
  const { json, put } = await fixture(t);
  await json('/recipes', recipe());
  await json('/recipes', recipe());
  const page = await json(route + '?limit=1');
  const [first] = page.items;
  const next = cursor => route + '?cursor=' + cursor;
  await json('/recipes/' + first.id + '/classification', { course: 'soup' }, 200, 'PUT', { 'if-match': '"v1"' });
  await json(next(page.nextCursor), undefined, 409);
  const fresh = await json(route + '?limit=1');
  const [current] = fresh.items;
  assert.equal(current.tags.category, 'soup');
  assert.equal(current.revision, first.revision);
  assert.equal((await put(edit(first, { ...first.tags, heat: 'none' }), 409)).error.code, 'TAG_REVISION_CONFLICT');
  assert.deepEqual((await json(route + '?limit=1')).items, [current]);
  const translated = await json(route + '?limit=1&translations=1');
  const inventory = (await json('/translations/inventory')).items.find(item => item.subject.id === first.id);
  const { field, target, sourceHash } = inventory.fields.find(entry => entry.field === 'title');
  await json('/translations', { job: { id: 'dish-test', batch: 'b1', generator: 'fixture' },
    entries: [{ subject: { kind: first.kind, id: first.id, version: String(first.version) },
      field, target, sourceHash, lang: 'en', text: 'Example' }] }, 200,
    'POST', { 'x-kb-client': 'agent' });
  await json(next(translated.nextCursor) + '&translations=1', undefined, 409);
  assert.equal((await json(next(fresh.nextCursor))).items.length, 1);
  assert.deepEqual((await json(route + '?translations=1')).items[0], { ...current, translatedTitle: { en: 'Example' } });
  const response = await put(edit(current, hot));
  assert.equal(response.translatedTitle, undefined);
  assert.equal((await json('/recipes/' + first.id + '/classification')).course, 'soup');
});

test('upgrading schema 9 adds the index without altering revisions, receipts or handwritten tags', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'kb-tags-upgrade-'));
  const migrationsDir = join(dataDir, 'v9');
  const source = new URL('../../db/', import.meta.url);
  await mkdir(migrationsDir);
  for (const name of await readdir(source)) if (/^00[1-9]_.*\.sql$/.test(name)) {
    await copyFile(new URL(name, source), join(migrationsDir, name));
  }
  let app = await buildApp({ dataDir, migrationsDir });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const post = () => app.inject({ method: 'POST', url: '/api/v1/recipes', headers: {
    host: '127.0.0.1:4390', 'x-kb-client': 'web', 'idempotency-key': 'upgrade-seed',
  }, payload });
  const payload = { ...recipe(), tags: ['川菜', '小炒', '不辣'] };
  const original = await post();
  assert.equal(original.statusCode, 201);
  await app.close();
  app = await buildApp({ dataDir });
  const replay = await post();
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.equal(replay.body, original.body);
  const get = path => app.inject({ method: 'GET', url: '/api/v1' + path, headers: { host: 'localhost' } });
  const [item] = (await get(route)).json().items;
  assert.deepEqual(item.tags, { ...hot, heat: 'none' });
  assert.equal(item.origin, 'suggested');
  assert.equal(item.revision, 0);
  assert.deepEqual((await get('/recipes/' + item.id + '/revisions/1')).json(), original.json());
});
