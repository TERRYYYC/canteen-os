import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeRepo, WORKER, makeEnv, bearer, call } from './helpers.mjs';

const worker = (await import(WORKER)).default;
const { recipeMaterializationFiles } = await import('../dist/knowledge-materialization.js');
const { isAllowed } = await import('../dist/auth.js');
const { translations: teamTranslations } = await import('../dist/endpoints/local-team-knowledge.js');

const RECIPE = '7a1c0de5-0000-4000-8000-00000000c0de', ROW1 = '0b6e1d1e-1111-4111-8111-000000000001', ROW2 = '0b6e1d1e-1111-4111-8111-000000000002';
const STEP = '0b6e1d1e-2222-4222-8222-000000000001';
const detail = { id: RECIPE, version: 1, recipe: { title: { zh: '汤咖喱' },
  ingredients: [
    { id: ROW1, name: { zh: '手枪腿' }, amount: { kind: 'text', raw: '100%（原片配方基准）' }, preparation: { zh: '将较厚肉部划开/展开，抓拌腌料后煎制' } },
    { id: ROW2, name: { zh: '咖喱粉' }, amount: { kind: 'text', raw: '腌鸡0.5%；汤料另加3克' } },
  ], steps: [{ id: STEP, text: { zh: '鸡腿腌制后煎香' } }], sources: [], assets: [] }, media: [], sourceRecords: [] };
const sidecar = {
  title: { en: { text: 'Soup curry', origin: 'machine' }, uk: { text: 'Суп-карі', origin: 'machine' } },
  ingredients: {
    [ROW1]: { name: { en: { text: 'Chicken leg quarter', origin: 'machine' } }, original: { en: { text: '100% (base of the original recipe)', origin: 'machine' }, uk: { text: '100% (основа оригінального рецепта)', origin: 'machine' } } },
    [ROW2]: { original: { uk: { text: '0,5% для маринування курки; ще 3 г до бульйону', origin: 'machine' } } },
  },
  steps: { [STEP]: { text: { en: { text: 'Marinate the chicken legs, then pan-fry', origin: 'machine' } } } },
};
const { dishRef, files } = await recipeMaterializationFiles(structuredClone(detail));

// The KB contract: the sidecar only when the Worker asks for it (translations=1).
function fixture({ revision = { ...structuredClone(detail), translations: sidecar }, extra = {} } = {}) {
  const repo = new FakeRepo();
  repo.commit(Object.fromEntries([...files.map(file => [file.path, file.text]), ['data/techniques.json', '[]'], ...Object.entries(extra)]));
  const seen = [];
  const { env } = makeEnv(repo, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4392', __knowledgeFetch: async input => {
    seen.push(String(input));
    const url = new URL(String(input));
    if (url.pathname === `/api/v1/recipes/${RECIPE}/revisions/1`) {
      const { translations, ...stored } = revision;
      const body = url.searchParams.get('translations') === '1' && translations ? { ...stored, translations } : stored;
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: { code: 'REVISION_NOT_FOUND' } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  } });
  return { repo, env, seen };
}

test('team members read a pack built from the exact frozen revision; it lists only text the frozen files show', async () => {
  const f = fixture();
  const path = `/translation-packs?dish=${dishRef}`;
  assert.equal((await call(worker, f.env, 'GET', path)).status, 401);
  const read = await call(worker, f.env, 'GET', path, { headers: bearer('buyer') });
  assert.equal(read.status, 200, read.text);
  assert.equal(read.body.commit, f.repo.head);
  assert.deepEqual(f.seen, [`http://127.0.0.1:4392/api/v1/recipes/${RECIPE}/revisions/1?translations=1`], 'the frozen version, never the latest recipe');
  const pack = read.body.packs[dishRef];
  assert.equal(pack.snapshotHash, JSON.parse(files.find(x => x.path === `data/dishes/${dishRef}.json`).text).provenance.snapshotHash);
  assert.deepEqual(pack.entries.map(e => e.path), ['/name', '/components/0/name', '/components/0/originalAmount', '/components/1/originalAmount', '/steps/0/text']);
  assert.deepEqual(pack.entries.find(e => e.path === '/components/1/originalAmount'), { path: '/components/1/originalAmount', source: '腌鸡0.5%；汤料另加3克', uk: '0,5% для маринування курки; ще 3 г до бульйону' });
  for (const bad of ['/translation-packs', '/translation-packs?dish=tomato', `/translation-packs?dish=${dishRef}&dish=${dishRef}`, `/translation-packs?dish=${dishRef}&q=1`]) {
    assert.equal((await call(worker, f.env, 'GET', bad, { headers: bearer('chef') })).status, 400, bad);
  }
});

test('a KB revision whose text differs from the frozen dish gives no entry for that text', async () => {
  const revision = { ...structuredClone(detail), translations: sidecar };
  revision.recipe.ingredients[1].amount.raw = '腌鸡1%；汤料另加3克';
  revision.recipe.steps[0].text.zh = '鸡腿腌制后煎至金黄';
  const read = await call(worker, fixture({ revision }).env, 'GET', `/translation-packs?dish=${dishRef}`, { headers: bearer('chef') });
  assert.deepEqual(read.body.packs[dishRef].entries.map(e => e.path), ['/name', '/components/0/name', '/components/0/originalAmount']);
  const missing = await call(worker, fixture({ revision: { error: 'x' } }).env, 'GET', `/translation-packs?dish=kb-00000000000000000000000000000000-v1`, { headers: bearer('chef') });
  assert.deepEqual(missing.body, { ok: true, commit: missing.body.commit, packs: {}, unavailable: ['kb-00000000000000000000000000000000-v1'] });
});

test('writing packs commits only data/translations files in one commit and leaves the frozen files byte-identical', async () => {
  const f = fixture();
  const dishPath = `data/dishes/${dishRef}.json`, before = f.repo.fileText(dishPath), head = f.repo.head;
  assert.equal((await call(worker, f.env, 'POST', '/translation-packs', { headers: bearer('buyer'), body: {} })).status, 403);
  const dry = await call(worker, f.env, 'GET', '/translation-packs/status', { headers: bearer('buyer') });
  assert.equal(dry.status, 200, dry.text);
  assert.deepEqual([dry.body.written, dry.body.changed, f.repo.head], [false, 1, head]);
  const written = await call(worker, f.env, 'POST', '/translation-packs', { headers: bearer('chef'), body: {} });
  assert.equal(written.status, 200, written.text);
  assert.equal(written.body.written, true);
  assert.notEqual(f.repo.head, head);
  assert.equal(f.repo.fileText(dishPath), before);
  const stored = JSON.parse(f.repo.fileText(`data/translations/${dishRef}.json`));
  assert.equal(stored.entries.length, 5, 'with the frozen ingredient files the name is checked and kept');
  assert.deepEqual(stored.entries.find(e => e.path === '/components/0/name'), { path: '/components/0/name', source: '手枪腿', en: 'Chicken leg quarter' });
  const message = f.repo.commits.get(f.repo.head).message;
  assert.match(message, /^data\(translations\): 更新 1 道固定菜谱的同版译文 \[skip ci\]/);
  const again = await call(worker, f.env, 'POST', '/translation-packs', { headers: bearer('chef'), body: {} });
  assert.deepEqual([again.body.written, again.body.changed], [false, 0]);
  assert.equal((await call(worker, f.env, 'POST', '/translation-packs', { headers: bearer('chef'), body: { dryRun: true } })).status, 400);
  assert.equal((await call(worker, f.env, 'GET', '/translation-packs/status?x=1', { headers: bearer('chef') })).status, 400);
});

test('a pack left behind by a removed frozen dish is removed; local buyers may refresh packs like other kitchen writes', async () => {
  const stray = 'kb-11111111111111111111111111111111-v1';
  const f = fixture({ extra: { [`data/translations/${stray}.json`]: '{}' } });
  const result = await call(worker, f.env, 'POST', '/translation-packs', { headers: bearer('admin'), body: {} });
  assert.equal(result.status, 200, result.text);
  assert.equal(f.repo.fileText(`data/translations/${stray}.json`), null);
  assert.equal(isAllowed('POST /translation-packs', 'buyer', { LOCAL_REPOSITORY: {} }), true);
  assert.equal(isAllowed('POST /translation-packs', 'buyer', {}), false);
  assert.equal(isAllowed('GET /translation-packs', 'buyer', {}), true);
});

test('the team view passes only the known translation shape', () => {
  assert.deepEqual(teamTranslations({ title: { en: { text: 'Soup curry', origin: 'machine' }, fr: { text: 'x', origin: 'machine' } },
    ingredients: { [ROW1]: { name: { uk: { text: 'Стегно', origin: 'machine', jobId: 'secret' } }, rawText: { en: { text: 'x', origin: 'machine' } }, amount: { en: { text: 'old key', origin: 'machine' } } }, 'not-a-row': { name: { en: { text: 'x', origin: 'machine' } } } },
    steps: { [STEP]: { text: { en: { text: 'Fry', origin: 'human' } } } }, evidence: 'private' }),
  { title: { en: { text: 'Soup curry', origin: 'machine' } }, ingredients: { [ROW1]: { name: { uk: { text: 'Стегно', origin: 'machine' } } } } });
  assert.equal(teamTranslations('nope'), undefined);
});
