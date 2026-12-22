// ADR-0013 §6 boundaries of machine translations (task 06): they never enter a snapshot hash; a live pack shows only
// what the frozen files of the same commit show; bound rows use the standard name's own translation; restricted roles
// get rows field by field; the authorized job can discover historical subjects. All data here is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { FakeRepo, WORKER, makeEnv, bearer, call } from './helpers.mjs';
import { GitHubClient } from '../dist/github.js';
import { localizeProjection, projectTeamMeals } from '@canteenos/core';

const worker = (await import(WORKER)).default;
const { recipeMaterializationFiles } = await import('../dist/knowledge-materialization.js');
const { teamView, restorePrivateFields } = await import('../dist/endpoints/local-team-knowledge.js');
const chefRules = readFileSync(new URL('../../../test/fixtures/canteen-quantities/references/chef-rules.json', import.meta.url), 'utf8');

/** Change some files at HEAD (null deletes), keeping the rest of the tree. */
function edit(repo, changes) {
  const tree = new Map(repo.trees.get(repo.commits.get(repo.head).tree));
  for (const [path, text] of Object.entries(changes)) { if (text === null) tree.delete(path); else tree.set(path, repo.addBlob(Buffer.from(text, 'utf8'))); }
  return repo.commitTree(repo.registerTree(tree), 'test edit');
}
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const missing = () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
const machine = (en, uk) => ({ ...(en ? { en: { text: en, origin: 'machine' } } : {}), ...(uk ? { uk: { text: uk, origin: 'machine' } } : {}) });

const RECIPE = '6d1a7e00-0000-4000-8000-0000000000aa', CANDIDATE = '6d1a7e00-0000-4000-8000-0000000000cc';
const STD = '6d1a7e00-0000-4000-8000-0000000000dd';
const ROWS = ['6d1a7e00-0000-4000-8000-000000000a01', '6d1a7e00-0000-4000-8000-000000000a02', '6d1a7e00-0000-4000-8000-000000000a03'];
const STEPS = ['6d1a7e00-0000-4000-8000-000000000b01', '6d1a7e00-0000-4000-8000-000000000b02', '6d1a7e00-0000-4000-8000-000000000b03'];
const legacy = (version = 1) => ({ id: RECIPE, version, recipe: { title: { zh: '姜汁菜心' },
  ingredients: [
    { id: ROWS[0], name: { zh: '姜片' }, ingredientId: STD, amount: { kind: 'text', raw: '一块' }, preparation: { zh: '切片' } },
    { id: ROWS[1], name: { zh: '姜丝' }, ingredientId: STD, amount: { kind: 'text', raw: '一小块' }, preparation: { zh: '切丝' }, kitchenPrep: { size: '两指宽' } },
    { id: ROWS[2], name: { zh: '生姜' }, amount: { kind: 'text', raw: '少许' } },
  ],
  steps: [{ id: STEPS[0], text: { zh: '菜心焯水' } }, { id: STEPS[1], text: { zh: '菜心焯水' } }, { id: STEPS[2], text: { zh: '淋姜汁' } }],
  sources: [], assets: [] }, media: [], sourceRecords: [] });
const standard = (version = 1, name = '生姜') => ({ id: STD, version, createdAt: '2026-12-01T00:00:00.000Z', ingredient: { name: { zh: name }, aliases: [], trackStock: false } });
const sidecar = {
  title: machine('Choy sum with ginger juice', 'Чой-сум з імбирним соком'),
  ingredients: {
    [ROWS[0]]: { name: machine('Ginger slices', 'Скибочки імбиру'), original: machine('1 piece', '1 шматок'), preparation: machine('Sliced', 'Нарізати скибочками') },
    [ROWS[1]]: { name: machine('Ginger shreds', 'Соломка імбиру'), original: machine('1 small piece', '1 невеликий шматок'), preparation: machine('Julienned', 'Нарізати соломкою'), 'kitchenPrep.size': machine('Two fingers wide', 'Завширшки у два пальці') },
    [ROWS[2]]: { name: machine('Fresh ginger (own row)', 'Свіжий імбир (окремий рядок)'), original: machine('A little', 'Трохи') },
  },
  steps: { [STEPS[0]]: { text: machine('Blanch the choy sum', 'Бланшувати чой-сум') }, [STEPS[1]]: { text: machine('Blanch the choy sum', 'Бланшувати чой-сум') },
    [STEPS[2]]: { text: machine('Pour over the ginger juice', 'Полити імбирним соком') } },
};

/** A KB that keeps its contract: the sidecar only with `translations=1`. Every requested URL is recorded. */
function knowledgeBase({ details, standards = [standard()] }) {
  const state = { recipe: null, ingredient: null }, urls = [];
  const fetch = async input => {
    const url = new URL(String(input)), path = url.pathname, opted = url.searchParams.get('translations') === '1';
    urls.push(path + url.search);
    const detail = details.find(d => path.startsWith(`/api/v1/recipes/${d.id}/revisions/${d.version}`)) ?? details.at(-1);
    if (path.endsWith('/adoption')) return json({ recipeId: detail.id, recipeVersion: detail.version, current: { version: detail.version, archived: false }, kitchenApproval: null });
    if (path === `/api/v1/favorites/candidates/${CANDIDATE}`) return json({ id: CANDIDATE, status: 'approved', recipeId: details[0].id, recipeVersion: details[0].version });
    const ingredient = /^\/api\/v1\/ingredients\/([0-9a-f-]{36})(?:\/revisions\/(\d+))?$/.exec(path);
    if (ingredient) {
      const found = ingredient[2] ? standards.find(s => s.id === ingredient[1] && s.version === Number(ingredient[2])) : standards.filter(s => s.id === ingredient[1]).at(-1);
      if (!found) return missing();
      const sidecarFor = typeof state.ingredient === 'function' ? state.ingredient(found) : state.ingredient;
      return json({ ...found, ...(opted && sidecarFor ? { translations: sidecarFor } : {}) });
    }
    const revision = details.find(d => path === `/api/v1/recipes/${d.id}/revisions/${d.version}`);
    if (revision) return json({ ...revision, ...(opted && state.recipe ? { translations: state.recipe } : {}) });
    return missing();
  };
  return { fetch, state, urls };
}

const legacyFormat3 = () => ({ id: '6d1a7e00-0000-4000-8000-0000000000ab', version: 2, recipe: { title: { zh: '测试菜：食堂用量（夹具）' }, recipeFormatVersion: '3', baseServings: 1,
  ingredients: [{ id: ROWS[0], ingredientId: STD, role: 'main', name: { zh: '测试姜（夹具）' }, originalAmount: '姜 50 g', originalQty: { value: '50', unit: 'g' },
    qty: { value: '10', unit: 'g' }, qtySource: { kind: 'measured', by: 'PRIVATE_NAME', date: '2026-12-01' } }],
  steps: [{ id: STEPS[0], text: { zh: '测试步骤（夹具）' } }], sources: [], assets: [] }, media: [], sourceRecords: [] });

for (const [name, detail] of [['legacy', legacy()], ['format 3', legacyFormat3()]]) {
  test(`${name}: re-freezing after a translation is added, changed or withdrawn is unchanged, same hash, no write; the fixer never asks for the sidecar`, async () => {
    const repo = new FakeRepo();
    repo.commit({ 'data/techniques.json': '[]\n', 'data/chef-rules.json': chefRules });
    const kb = knowledgeBase({ details: [detail] });
    const { env } = makeEnv(repo, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4390', __knowledgeFetch: kb.fetch });
    const freeze = compat => call(worker, env, 'POST', compat ? `/knowledge-materializations/${CANDIDATE}` : `/knowledge-materializations/recipes/${detail.id}`,
      { headers: bearer('chef'), body: { recipeVersion: detail.version } });
    const first = await freeze(false);
    assert.equal(first.status, 200, first.text);
    const head = repo.head, writes = repo.writeCalls().length;
    const states = [[sidecar, machine('Ginger', 'Імбир')], [{ ...sidecar, title: machine('Choy sum, ginger juice', 'Чой-сум, імбирний сік') }, machine('Fresh ginger', 'Свіжий імбир')], [null, null]];
    for (const [recipeSidecar, standardName] of states) {
      kb.state.recipe = recipeSidecar;
      kb.state.ingredient = standardName ? { record: { name: standardName } } : null;
      for (const compat of [false, true]) {
        const again = await freeze(compat);
        assert.equal(again.status, 200, again.text);
        assert.deepEqual([again.body.unchanged, again.body.snapshotHash, again.body.dishRef], [true, first.body.snapshotHash, first.body.dishRef]);
        assert.deepEqual([repo.head, repo.writeCalls().length], [head, writes], 'nothing is written');
      }
    }
    assert.ok(kb.urls.length > 0 && kb.urls.every(url => !url.includes('translations')), kb.urls.join('\n'));
  });
}

/** Frozen files of one revision, bound rows pinned to the given standard version, committed at HEAD. */
async function frozen(detail, std = standard()) {
  const { dishRef, files } = await recipeMaterializationFiles(structuredClone(detail), { ingredients: [std], techniques: [] });
  return { dishRef, files: Object.fromEntries(files.map(f => [f.path, f.text])) };
}

async function cutFixture() {
  const detail = legacy(2);
  detail.recipe.ingredients[0].prepCut = { action: 'slice', sizeMm: 2 };
  const { dishRef, files } = await frozen(detail);
  const kb = knowledgeBase({ details: [detail] });
  kb.state.recipe = sidecar;
  kb.state.ingredient = { record: { name: machine('Ginger', 'Імбир') } };
  const repo = new FakeRepo();
  const oldPack = 'data/translations/' + dishRef.replace('-v2', '-v1') + '.json';
  repo.commit({ 'data/techniques.json': '[]', [oldPack]: 'keep old pack' });
  const { env } = makeEnv(repo, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4390', __knowledgeFetch: kb.fetch });
  const pin = (role = 'chef', body = {}, compat = false) => call(worker, env, 'POST',
    compat ? '/knowledge-materializations/' + CANDIDATE : '/knowledge-materializations/recipes/' + RECIPE,
    { headers: bearer(role), body: { recipeVersion: 2, ...body } });
  return { env, pin, repo, kb, detail, dishRef, files, oldPack, path: 'data/translations/' + dishRef + '.json' };
}

test('first chef pin of a cut recipe includes only its exact display pack, never its preview, hash or replay', async () => {
  const { env, pin, repo, kb, dishRef, files, oldPack, path } = await cutFixture();
  const head = repo.head;
  const dry = await call(worker, env, 'GET', '/knowledge-materializations/recipes/' + RECIPE + '/versions/2', { headers: bearer('chef') });
  assert.equal(dry.status, 200, dry.text);
  assert.equal((await pin('chef', { expectedSnapshotHash: '0'.repeat(64) })).body.errors[0].code, 'snapshot_changed');
  assert.equal(repo.writeCalls().length, 0);
  assert.ok(kb.urls.every(url => !url.includes('translations')));
  const first = await pin('chef', { expectedSnapshotHash: dry.body.snapshotHash });
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(repo.commits.get(repo.head).parents, [head]);
  assert.equal(repo.head, first.body.commit);
  assert.equal(first.body.snapshotHash, dry.body.snapshotHash);
  assert.equal(repo.fileText(oldPack), 'keep old pack');
  for (const [file, text] of Object.entries(files)) assert.equal(repo.fileText(file), text);
  const stored = JSON.parse(repo.fileText(path));
  assert.ok(stored, 'the same commit needs the matching sidecar for public display');
  assert.equal(stored.snapshotHash, dry.body.snapshotHash);
  assert.equal(stored.entries.find(e => e.path === '/name').uk, sidecar.title.uk.text);
  assert.equal(stored.entries.find(e => e.path === '/components/0/name').uk, 'Імбир');
  assert.doesNotMatch(repo.fileText(path), /姜片|姜丝|Ginger slices|Ginger shreds/);
  assert.deepEqual(kb.urls.filter(url => url.includes('translations')), [
    '/api/v1/recipes/' + RECIPE + '/revisions/2?translations=1', '/api/v1/ingredients/' + STD + '/revisions/1?translations=1',
  ]);
  const view = await call(worker, env, 'GET', '/translation-packs?dish=' + dishRef, { headers: bearer('chef') });
  assert.deepEqual(stored, view.body.packs[dishRef], 'published bytes match the private preview');
  kb.urls.length = 0;
  kb.state.recipe = null;
  const writes = repo.writeCalls().length;
  assert.equal((await pin('admin')).body.unchanged, true);
  assert.equal(repo.writeCalls().length, writes);
  assert.ok(kb.urls.every(url => !url.includes('translations')));
  assert.deepEqual(JSON.parse(repo.fileText(path)), stored);
  edit(repo, { [path]: null });
  assert.equal((await pin()).body.unchanged, true);
  assert.equal(repo.fileText(path), null, 'a withdrawn pack is not regenerated by replay');
});

test('an initial display pack is optional, verified against source and never substituted with another revision', async () => {
  for (const result of ['stale', 'empty', 'missing', 'wrong-version', 'malformed', 'offline', 'untrusted']) {
    const { env, pin, repo, detail, files, path } = await cutFixture();
    const send = env.__knowledgeFetch;
    env.__knowledgeFetch = async (url, init) => {
      if (!String(url).includes('translations')) return send(url, init);
      if (result === 'offline') throw Error('not reachable');
      if (result === 'missing') return missing();
      if (String(url).includes('/ingredients/')) return json({ ...standard(2), translations: { record: { name: machine('PRIVATE') } } });
      const revised = structuredClone(detail);
      if (result === 'stale') revised.recipe.title.zh = '另一道菜';
      if (result === 'wrong-version') revised.version++;
      if (result !== 'empty') revised.translations = { title: machine(result === 'malformed' ? 'x'.repeat(20001) : 'PRIVATE') };
      if (result === 'untrusted') revised.translations.title.en.origin = 'private';
      return json(revised);
    };
    const response = await pin();
    assert.equal(response.status, 200, result + response.text);
    assert.equal(repo.fileText(path), null, result);
    for (const [file, text] of Object.entries(files)) assert.equal(repo.fileText(file), text);
  }
});

test('a sidecar accidentally returned on the original read cannot affect frozen bytes or replay', async () => {
  const { env, pin, repo, files, detail, path } = await cutFixture();
  const send = env.__knowledgeFetch;
  let leak = 'PRIVATE';
  env.__knowledgeFetch = async (url, init) => String(url).endsWith('/recipes/' + RECIPE + '/revisions/2')
    ? json({ ...detail, translations: { title: machine(leak) } }) : send(url, init);
  const pinned = await pin();
  assert.equal(pinned.status, 200, pinned.text);
  for (const [file, text] of Object.entries(files)) assert.equal(repo.fileText(file), text);
  assert.doesNotMatch(repo.fileText(path), /PRIVATE/);
  leak = 'CHANGED';
  assert.equal((await pin()).body.unchanged, true);
});

test('an unresponsive translation read or failed optional pack blob cannot break pinning', { timeout: 7000 }, async () => {
  for (const mode of ['timeout', 'blob']) {
    const { env, pin, repo, files, path } = await cutFixture();
    let exercised = false;
    if (mode === 'timeout') {
      const send = env.__knowledgeFetch;
      env.__knowledgeFetch = async (url, init) => {
        if (!String(url).includes('translations')) return send(url, init);
        return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => {
          exercised = true;
          reject(Error('aborted'));
        }));
      };
    } else {
      const local = env.LOCAL_REPOSITORY = new GitHubClient({ repo: env.GITHUB_REPO, branch: 'main',
        apiBase: env.GITHUB_API_BASE, token: env.GITHUB_PAT, fetch: env.__fetch });
      const create = local.createBlob.bind(local);
      local.createBlob = async (contents, encoding) => {
        if (Buffer.from(contents, encoding).toString().includes(sidecar.title.uk.text)) {
          exercised = true;
          throw Error('unavailable');
        }
        return create(contents, encoding);
      };
    }
    const response = await pin();
    assert.equal(response.status, 200, response.text);
    assert.equal(exercised, true, mode);
    assert.equal(repo.fileText(path), null);
    for (const [file, text] of Object.entries(files)) assert.equal(repo.fileText(file), text);
  }
});

test('a buyer pin does not request a pack, and an admin pin never overwrites one even after a concurrent push', async () => {
  for (const mode of ['buyer', 'present', 'racing', 'new']) {
    const { env, pin, repo, kb, path } = await cutFixture();
    const local = env.LOCAL_REPOSITORY = new GitHubClient({ repo: env.GITHUB_REPO, branch: 'main',
      apiBase: env.GITHUB_API_BASE, token: env.GITHUB_PAT, fetch: env.__fetch });
    if (mode === 'present') edit(repo, { [path]: 'existing' });
    if (mode === 'racing') {
      const update = local.updateRef.bind(local);
      let first = true;
      local.updateRef = async commit => {
        if (first) { first = false; edit(repo, { [path]: 'existing' }); }
        return update(commit);
      };
    }
    const result = await pin(mode === 'buyer' ? 'buyer' : 'admin', {}, true);
    assert.equal(result.status, 200, mode + result.text);
    if (mode === 'new') assert.equal(JSON.parse(repo.fileText(path))?.recipeVersion, 2);
    else assert.equal(repo.fileText(path), mode === 'buyer' ? null : 'existing');
    if (mode === 'buyer' || mode === 'present') assert.ok(kb.urls.every(url => !url.includes('translations')));
  }
});

test('a live pack shows a bound row under its standard name\'s own translation, never the recipe row name, even to a buyer', async () => {
  const { dishRef, files } = await frozen(legacy());
  const repo = new FakeRepo();
  repo.commit({ 'data/techniques.json': '[]', ...files });
  const kb = knowledgeBase({ details: [legacy()] });
  kb.state.recipe = sidecar;
  kb.state.ingredient = { record: { name: machine('Ginger', 'Імбир') } };
  const { env } = makeEnv(repo, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4392', __knowledgeFetch: kb.fetch });
  const read = await call(worker, env, 'GET', `/translation-packs?dish=${dishRef}`, { headers: bearer('buyer') });
  assert.equal(read.status, 200, read.text);
  const entries = read.body.packs[dishRef].entries, at = path => entries.find(e => e.path === path);
  assert.deepEqual(at('/components/0/name'), { path: '/components/0/name', source: '生姜', en: 'Ginger', uk: 'Імбир' });
  assert.deepEqual(at('/components/1/name'), { path: '/components/1/name', source: '生姜', en: 'Ginger', uk: 'Імбир' });
  assert.equal(at('/components/2/name').en, 'Fresh ginger (own row)', 'the unbound row keeps its own name and translation');
  assert.equal(at('/components/0/originalPreparation').en, 'Sliced');
  assert.equal(at('/components/1/originalPreparation').en, 'Julienned', 'each bound row keeps its own cut');
  assert.equal(at('/components/1/prep/size').uk, 'Завширшки у два пальці');
  assert.doesNotMatch(read.text, /姜片|姜丝|Ginger slices|Ginger shreds/, 'the recipe row names never leave the KB for a frozen bound row');
  assert.ok(kb.urls.includes(`/api/v1/ingredients/${STD}/revisions/1?translations=1`), 'the exact pinned standard version');
  assert.ok(kb.urls.includes(`/api/v1/recipes/${RECIPE}/revisions/1?translations=1`));
  // Two steps with the same words each get their entry.
  assert.deepEqual(entries.filter(e => e.path.startsWith('/steps/')).map(e => [e.path, e.en]),
    [['/steps/0/text', 'Blanch the choy sum'], ['/steps/1/text', 'Blanch the choy sum'], ['/steps/2/text', 'Pour over the ginger juice']]);

  // Without a translation of the pinned standard version, the bound rows have no name entry: never the row name,
  // never a newer version's name.
  kb.state.ingredient = std => std.version === 2 ? { record: { name: machine('Fresh ginger', 'Свіжий імбир') } } : null;
  const none = await call(worker, env, 'GET', `/translation-packs?dish=${dishRef}`, { headers: bearer('chef') });
  assert.equal(none.body.packs[dishRef].entries.some(e => e.path === '/components/0/name' || e.path === '/components/1/name'), false);
});

test('positions are trusted only inside one snapshot: swapped steps follow their own version, an old dish without row IDs matches by position and words', async () => {
  const v1 = legacy(1), v2 = legacy(2);
  v2.recipe.steps = [v1.recipe.steps[2], v1.recipe.steps[0], v1.recipe.steps[1]];
  const one = await frozen(v1), two = await frozen(v2);
  // An old snapshot written before rows carried their KB ID.
  const oldDish = JSON.parse(one.files[`data/dishes/${one.dishRef}.json`]);
  oldDish.components.forEach(component => delete component.knowledgeIngredientId);
  const repo = new FakeRepo();
  repo.commit({ 'data/techniques.json': '[]', ...one.files, [`data/dishes/${one.dishRef}.json`]: JSON.stringify(oldDish), ...two.files });
  const kb = knowledgeBase({ details: [v1, v2] });
  kb.state.recipe = sidecar;
  const { env } = makeEnv(repo, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4392', __knowledgeFetch: kb.fetch });
  const read = await call(worker, env, 'GET', `/translation-packs?dish=${one.dishRef}&dish=${two.dishRef}`, { headers: bearer('chef') });
  assert.equal(read.status, 200, read.text);
  const steps = ref => read.body.packs[ref].entries.filter(e => e.path.startsWith('/steps/')).map(e => e.en);
  assert.deepEqual(steps(one.dishRef), ['Blanch the choy sum', 'Blanch the choy sum', 'Pour over the ginger juice']);
  assert.deepEqual(steps(two.dishRef), ['Pour over the ginger juice', 'Blanch the choy sum', 'Blanch the choy sum']);
  const old = read.body.packs[one.dishRef].entries;
  assert.equal(old.find(e => e.path === '/components/2/name').en, 'Fresh ginger (own row)', 'same snapshot, same position, same words');
  assert.equal(old.find(e => e.path === '/components/1/originalAmount').en, '1 small piece');
});

test('the job discovers historical subjects from frozen dishes and saved lists, even when the current catalog dropped them', async () => {
  // Old menu: two ginger rows, one bound to 生姜 v1 and one unbound. Later: 生姜 becomes 鲜姜 v2, the recipe drops the
  // unbound row (v2), and the old frozen dish is gone from HEAD; only the saved list still points at it.
  const v1 = legacy(1), v2 = legacy(2);
  v2.recipe.ingredients = v2.recipe.ingredients.filter(row => row.id !== ROWS[2]);
  const old = await frozen(v1, standard(1)), now = await frozen(v2, standard(2, '鲜姜'));
  const plan = dishRef => JSON.stringify({ schemaVersion: '3', meals: [{ date: '2026-12-14', mealType: 'lunch', dishRef }] });
  const repo = new FakeRepo();
  repo.commit({ 'data/techniques.json': '[]', 'data/menu-plans/team.json': plan(old.dishRef), ...old.files });
  const basis = repo.head;
  const list = { shoppingListVersion: '2', id: 'lunch-1214', basis: { sourceRevision: basis, selection: [{ menuPlanRef: 'team', date: '2026-12-14', mealType: 'lunch' }] },
    items: [{ ingredientRef: `kbci-${STD.replaceAll('-', '')}`, decision: 'check', snapshotRefs: [`kbi-${STD.replaceAll('-', '')}-v1`] },
      { ingredientRef: `kbri-${RECIPE.replaceAll('-', '')}-${ROWS[2].replaceAll('-', '')}`, decision: 'check', snapshotRefs: [`kbi-${RECIPE.replaceAll('-', '')}-v1-3`] }] };
  const gone = { shoppingListVersion: '1', id: 'lost-basis', basis: { sourceRevision: 'f'.repeat(40), selection: [{ menuPlanRef: 'team', date: '2026-12-14', mealType: 'lunch' }] },
    items: [{ ingredientRef: 'salt', decision: 'check' }] };
  const removeOld = Object.fromEntries(Object.keys(old.files).map(path => [path, null]));
  edit(repo, { ...removeOld, ...now.files, 'data/menu-plans/team.json': plan(now.dishRef),
    'data/shopping-lists/lunch-1214.json': JSON.stringify(list), 'data/shopping-lists/lost-basis.json': JSON.stringify(gone) });
  const { env } = makeEnv(repo, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4392', __knowledgeFetch: knowledgeBase({ details: [v1, v2] }).fetch });
  assert.equal((await call(worker, env, 'GET', '/translation-packs/subjects', { headers: bearer('buyer') })).status, 403);
  const found = await call(worker, env, 'GET', '/translation-packs/subjects', { headers: bearer('admin') });
  assert.equal(found.status, 200, found.text);
  assert.deepEqual(found.body.recipes, [`${RECIPE}@1`, `${RECIPE}@2`]);
  assert.deepEqual(found.body.ingredients, [`${STD}@1`, `${STD}@2`]);
  assert.deepEqual(found.body.missing, [{ list: 'data/shopping-lists/lost-basis.json', revision: 'f'.repeat(40), path: 'basis' }]);
  assert.equal(repo.writeCalls().length, 0);
});

test('a restricted team view gets rows and steps field by field; a team save keeps the hidden recorded line', () => {
  const revision = { id: RECIPE, version: 1, createdAt: 'x', recipe: { title: { zh: '菜' }, ingredients: [{ id: ROWS[0], name: { zh: '姜' }, rawText: '老姜一块（视频原话）', amount: { kind: 'text', raw: '一块', secret: 'x' }, kitchenPrep: { size: '两指宽', reviewerNote: 'x' }, reviewer: 'x' }],
    steps: [{ id: STEPS[0], text: { zh: '切' }, evidence: 'x' }], sources: [{ url: 'https://example.test/private' }], assets: [] },
    translations: { ingredients: { [ROWS[0]]: { rawText: machine('One piece of old ginger'), 'kitchenPrep.size': machine('Two fingers wide') } } } };
  const view = teamView('GET /knowledge/recipes/:id', revision, true);
  assert.deepEqual(view.recipe.ingredients, [{ id: ROWS[0], name: { zh: '姜' }, amount: { kind: 'text', raw: '一块' }, kitchenPrep: { size: '两指宽' } }]);
  assert.deepEqual(view.recipe.steps, [{ id: STEPS[0], text: { zh: '切' } }]);
  assert.deepEqual(view.translations, { ingredients: { [ROWS[0]]: { 'kitchenPrep.size': machine('Two fingers wide') } } });
  assert.doesNotMatch(JSON.stringify(view), /视频原话|private|reviewer|evidence|secret/);
  const body = { title: { zh: '菜' }, ingredients: [{ id: ROWS[0], name: { zh: '姜' }, amount: { kind: 'text', raw: '一块' }, rawText: '编辑器不该写的' }, { id: ROWS[1], name: { zh: '葱' }, amount: { kind: 'unknown' }, rawText: 'x' }], steps: [] };
  const restored = JSON.parse(restorePrivateFields({ params: { id: RECIPE }, body }, revision, 1));
  assert.deepEqual(restored.ingredients.map(row => row.rawText), ['老姜一块（视频原话）', undefined]);
});

// Actual companion validation is explicit and remains outside production databases (same switch as packages/web).
const companion = process.env.KB_SOURCE_ROOT;
test('with the real knowledge base: translations written, changed and withdrawn through its API never change a frozen hash', { skip: !companion }, async () => {
  const { buildApp } = await import(pathToFileURL(join(companion, 'apps/api/app.mjs')));
  const dataDir = await mkdtemp(join(tmpdir(), 'worker-translations-')), app = await buildApp({ dataDir });
  try {
    const inject = (method, url, payload, headers = {}) => app.inject({ method, url, headers: { host: '127.0.0.1:4390', ...(method === 'GET' ? {} : { 'x-kb-client': 'agent', 'idempotency-key': crypto.randomUUID() }), ...headers }, ...(payload === undefined ? {} : { payload }) });
    const recipe = structuredClone(legacy().recipe);
    recipe.ingredients.forEach(row => { delete row.ingredientId; delete row.kitchenPrep; });
    const created = await inject('POST', '/api/v1/recipes', recipe);
    assert.equal(created.statusCode, 201, created.body);
    const id = created.json().id;
    const repo = new FakeRepo();
    repo.commit({ 'data/techniques.json': '[]\n' });
    const urls = [];
    const { env } = makeEnv(repo, { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4390', __knowledgeFetch: async (input, init = {}) => {
      const url = new URL(String(input));
      urls.push(url.pathname + url.search);
      const result = await app.inject({ method: init.method ?? 'GET', url: url.pathname + url.search, headers: { host: '127.0.0.1:4390', 'x-kb-client': 'web' } });
      return new Response(result.body, { status: result.statusCode, headers: { 'Content-Type': result.headers['content-type'] } });
    } });
    const freeze = () => call(worker, env, 'POST', `/knowledge-materializations/recipes/${id}`, { headers: bearer('chef'), body: { recipeVersion: 1 } });
    const first = await freeze();
    assert.equal(first.status, 200, first.text);
    const head = repo.head;
    const item = (await inject('GET', '/api/v1/translations/inventory')).json().items.find(i => i.subject.id === id);
    const write = (batch, text, lang = 'en') => inject('POST', '/api/v1/translations', { job: { id: 'job-freeze', batch, generator: 'synthetic' },
      entries: [{ subject: item.subject, target: item.fields[0].target, field: 'title', lang, sourceHash: item.fields[0].sourceHash, text }] });
    for (const step of [() => write('b1', 'Choy sum with ginger juice'), () => write('b2', 'Choy sum, ginger juice'),
      () => inject('POST', '/api/v1/translations/batches/job-freeze/b2/disable', { reason: 'synthetic withdrawal' })]) {
      assert.equal((await step()).statusCode, 200);
      const again = await freeze();
      assert.deepEqual([again.status, again.body.unchanged, again.body.snapshotHash, repo.head], [200, true, first.body.snapshotHash, head]);
    }
    assert.ok(urls.every(url => !url.includes('translations')));
    assert.ok((await inject('GET', `/api/v1/recipes/${id}/revisions/1?translations=1`)).json().translations.title.en.text);

    // The title translation belongs to v1. A chef changes only a cut, then publishes v2 without a pack refresh.
    const ukrainian = 'Чой-сум з імбирним соком';
    assert.equal((await write('uk', ukrainian, 'uk')).json().counts.written, 1);
    recipe.ingredients[0].prepCut = { action: 'slice' };
    const edited = await inject('PUT', '/api/v1/recipes/' + id, recipe, { 'x-kb-client': 'web', 'if-match': '"v1"' });
    assert.equal(edited.statusCode, 200, edited.body);
    const pinned = await call(worker, env, 'POST', '/knowledge-materializations/recipes/' + id,
      { headers: bearer('chef'), body: { recipeVersion: 2 } });
    assert.equal(pinned.status, 200, pinned.text);
    const ref = pinned.body.dishRef;
    const meal = { date: '2026-12-22', mealType: 'lunch' };
    const plan = { schemaVersion: '3', meals: [{ ...meal, dishRef: ref }] };
    const saved = await call(worker, env, 'POST', '/plan/team', { headers: { ...bearer('chef'), 'If-None-Match': '*' }, body: plan });
    assert.equal(saved.status, 200, saved.text);
    const published = await call(worker, env, 'POST', '/publish', { headers: bearer('chef') });
    assert.equal(published.status, 200, published.text);
    const pack = JSON.parse(repo.fileText('data/translations/' + ref + '.json'));
    const dish = JSON.parse(repo.fileText('data/dishes/' + ref + '.json'));
    const ingredients = Object.fromEntries(dish.components.map(({ ingredientRef }) =>
      [ingredientRef, JSON.parse(repo.fileText('data/ingredients/' + ingredientRef + '.json'))]));
    const projected = projectTeamMeals({ menuPlans: { team: plan }, dishes: { [ref]: dish }, ingredients, techniques: [] },
      { sourceRevision: repo.head, selection: [{ menuPlanRef: 'team', ...meal }] });
    const guest = localizeProjection(projected, { [ref]: pack });
    assert.equal(guest.dishes[ref].name.uk, ukrainian);
    assert.deepEqual(dish.name, recipe.title);
    assert.equal(repo.fileText('data/translations/' + first.body.dishRef + '.json'), null);
  } finally { await app.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test('the team view names no person in a value source, and a team save gives each untouched source its original back', () => {
  const measured = { kind: 'measured', by: 'PRIVATE_PERSON_NAME', date: '2026-12-01' };
  const revision = { id: RECIPE, version: 2, createdAt: 'x', recipe: { title: { zh: '菜' }, recipeFormatVersion: '3', baseServings: 1,
    ingredients: [{ id: ROWS[0], name: { zh: '姜' }, originalAmount: '姜 50 g', qty: { value: '10', unit: 'g' }, qtySource: measured },
      { id: ROWS[1], name: { zh: '盐' }, originalAmount: '少许', qty: { value: '2', unit: 'g' }, qtySource: { kind: 'rule', ruleId: 'test-salt' } }],
    steps: [], sources: [], assets: [] } };
  const view = teamView('GET /knowledge/recipes/:id', revision, true);
  assert.deepEqual(view.recipe.ingredients.map(row => row.qtySource), [{ kind: 'measured', by: 'chef', date: '2026-12-01' }, { kind: 'rule', ruleId: 'test-salt' }]);
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_PERSON_NAME/);
  // The editor sends back what it was shown; a changed source is the team member's own and is kept as sent.
  const body = { ...structuredClone(view.recipe), ingredients: [{ ...view.recipe.ingredients[0] }, { ...view.recipe.ingredients[1], qtySource: { kind: 'measured', by: 'chef', date: '2026-12-14' } }] };
  const restored = JSON.parse(restorePrivateFields({ params: { id: RECIPE }, body }, revision, 2));
  assert.deepEqual(restored.ingredients.map(row => row.qtySource), [measured, { kind: 'measured', by: 'chef', date: '2026-12-14' }]);
});

test('a value source sent back in another key order is still the one the team member was shown (Sol review 3)', () => {
  const measured = { kind: 'measured', by: 'PRIVATE_PERSON_NAME', date: '2026-12-01' };
  const revision = { id: RECIPE, version: 2, createdAt: 'x', recipe: { title: { zh: '菜' }, recipeFormatVersion: '3', baseServings: 1,
    ingredients: [{ id: ROWS[0], name: { zh: '姜' }, originalAmount: '姜 50 g', qty: { value: '10', unit: 'g' }, qtySource: measured }], steps: [], sources: [], assets: [] } };
  const body = { title: { zh: '菜（改了标题）' }, recipeFormatVersion: '3', baseServings: 1, steps: [],
    ingredients: [{ id: ROWS[0], name: { zh: '姜' }, originalAmount: '姜 50 g', qty: { value: '10', unit: 'g' }, qtySource: { date: '2026-12-01', by: 'chef', kind: 'measured' } }] };
  assert.deepEqual(JSON.parse(restorePrivateFields({ params: { id: RECIPE }, body }, revision, 2)).ingredients[0].qtySource, measured);
});

test('with the real knowledge base: a buyer save keeps the original name of a value source, read back from the new revision', { skip: !companion }, async () => {
  const { buildApp } = await import(pathToFileURL(join(companion, 'apps/api/app.mjs')));
  const dataDir = await mkdtemp(join(tmpdir(), 'worker-source-')), app = await buildApp({ dataDir });
  try {
    const NAME = 'PRIVATE_PERSON_NAME';
    const created = await app.inject({ method: 'POST', url: '/api/v1/recipes', headers: { host: '127.0.0.1:4390', 'x-kb-client': 'agent', 'idempotency-key': 'source-1' },
      payload: { title: { zh: '工程验例·称量出处' }, recipeFormatVersion: '3', baseServings: 1,
        ingredients: [{ id: ROWS[0], name: { zh: '姜' }, originalAmount: '姜 50 g', originalQty: { value: '50', unit: 'g' }, qty: { value: '10', unit: 'g' }, qtySource: { kind: 'measured', by: NAME, date: '2026-12-01' } }],
        steps: [{ id: STEPS[0], text: { zh: '切片' } }] } });
    assert.equal(created.statusCode, 201, created.body);
    const id = created.json().id;
    const { env } = makeEnv(new FakeRepo(), { KNOWLEDGE_BASE_URL: 'http://127.0.0.1:4390', LOCAL_REPOSITORY: {}, __knowledgeFetch: async (input, init = {}) => {
      const url = new URL(String(input));
      const result = await app.inject({ method: init.method ?? 'GET', url: url.pathname + url.search, headers: { host: '127.0.0.1:4390', ...Object.fromEntries(new Headers(init.headers ?? {})) },
        ...(init.body ? { payload: Buffer.from(init.body instanceof ArrayBuffer ? new Uint8Array(init.body) : init.body) } : {}) });
      return new Response(result.body, { status: result.statusCode, headers: { 'Content-Type': result.headers['content-type'], ...(result.headers.etag ? { ETag: result.headers.etag } : {}) } });
    } });
    const shown = await call(worker, env, 'GET', `/knowledge/recipes/${id}`, { headers: bearer('buyer') });
    assert.equal(shown.status, 200, shown.text);
    assert.deepEqual(shown.body.recipe.ingredients[0].qtySource, { kind: 'measured', by: 'chef', date: '2026-12-01' });
    // The editor sends the source back with its keys in another order, and changes only the title.
    const body = structuredClone(shown.body.recipe);
    body.title = { zh: '工程验例·称量出处（采购改了标题）' };
    body.ingredients[0].qtySource = { date: '2026-12-01', by: 'chef', kind: 'measured' };
    const saved = await call(worker, env, 'PUT', `/knowledge/recipes/${id}`, { headers: { ...bearer('buyer'), 'If-Match': '"v1"', 'Idempotency-Key': 'buyer-save-1' }, body });
    assert.equal(saved.status, 200, saved.text);
    assert.doesNotMatch(saved.text, new RegExp(NAME));
    const stored = (await app.inject({ method: 'GET', url: `/api/v1/recipes/${id}/revisions/2`, headers: { host: '127.0.0.1:4390' } })).json();
    assert.equal(stored.recipe.title.zh, '工程验例·称量出处（采购改了标题）');
    assert.deepEqual(stored.recipe.ingredients[0].qtySource, { kind: 'measured', by: NAME, date: '2026-12-01' });
  } finally { await app.close(); await rm(dataDir, { recursive: true, force: true }); }
});
