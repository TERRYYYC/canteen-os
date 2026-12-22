// ADR-0013 §3 in the recipe editor: machine translations are only grey hints, adopted only while the text they
// translated is unchanged (rechecked at the click), hidden once the words change, refreshed after a save whose
// response carries none, and a restricted team view never gets the original ingredient line. All data is made up.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { Element } from './team-meals-pages-unload-dom.mjs';
const here = dirname(fileURLToPath(import.meta.url)), require = createRequire(import.meta.url);
const esbuild = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'knowledge-locale-hints-'));
after(() => rm(dir, { recursive: true, force: true }));
const output = join(dir, 'knowledge.mjs');
// import.meta.env is read from a global so one bundle covers the full editor and the compact Mac editor.
const bundle = await esbuild.build({ stdin: { contents: `export {render} from './pages/admin/knowledge';`, loader: 'ts', resolveDir: join(here, '../src') }, bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' }, define: { 'import.meta.env': 'globalThis.__env' }, logLevel: 'silent', plugins: [{ name: 'auth-boundary', setup(build) {
  build.onResolve({ filter: /(?:\/admin\/token|\.\/token)$/ }, () => ({ path: 'token', namespace: 'test' }));
  build.onResolve({ filter: /\/router$/ }, () => ({ path: 'router', namespace: 'test' }));
  build.onResolve({ filter: /\/api\/team-meals$/ }, () => ({ path: 'team-meals', namespace: 'test' }));
  build.onResolve({ filter: /\/admin\/local-access$/ }, () => ({ path: 'local-access', namespace: 'test' }));
  build.onLoad({ filter: /.*/, namespace: 'test' }, args => ({ contents: {
    token: `export const getToken=()=>globalThis.fixture.token; export const peekToken=getToken; export const getAuthSessionVersion=()=>globalThis.fixture.auth; export const peekAuthSessionVersion=getAuthSessionVersion; export const stripTokenFromRest=x=>x; export const clearToken=()=>{}; export const renderLockScreen=()=>{}; export const onAuthSessionChange=fn=>{globalThis.fixture.authHooks.push(fn);return()=>{};};`,
    'team-meals': `export const getTeamMealsApi=()=>globalThis.fixture.teamApi;`,
    'local-access': `export const canAccessFavorites=()=>globalThis.fixture.favorites; export const kitchenAccess=()=>true; export const canAssignPrep=()=>false;`,
    router: `export const onRoute=fn=>{globalThis.fixture.routeHooks.push(fn);return()=>{};};`,
  }[args.path], loader: 'js' }));
} }] });
await writeFile(output, bundle.outputFiles[0].text);

const id = '10000000-0000-4000-8000-0000000000aa';
const [ginger, curry] = ['a', 'b'].map(x => `30000000-0000-4000-8000-00000000000${x}`);
const step = '40000000-0000-4000-8000-00000000000a';
const recipe = ({ rawText = true } = {}) => ({ recipeFormatVersion: '2', title: { zh: '汤咖喱' }, baseServings: 1, ingredients: [
    { id: ginger, name: { zh: '生姜' }, ...(rawText ? { rawText: '生姜一块切片' } : {}), amount: { kind: 'text', raw: '一块' }, preparation: { zh: '切片' } },
    { id: curry, name: { zh: '咖喱粉' }, amount: { kind: 'exact', value: '300', unit: 'g', raw: '两满勺' } },
  ], steps: [{ id: step, text: { zh: '煮汤' } }], sources: [], assets: [] });
const m = text => ({ en: { text, origin: 'machine' } });
const sidecar = { title: m('Soup curry'), ingredients: { [ginger]: { name: m('Ginger'), preparation: m('Sliced'), original: m('One piece') }, [curry]: { original: m('two full spoonfuls') } }, steps: { [step]: { text: m('Boil the soup') } } };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', etag: '"v1"', ...headers } });

/** Reads through the Worker carry the sidecar (it asks the KB with translations=1); write responses never do. */
function knowledgeBase(document) {
  const versions = [{ id, version: 1, createdAt: '2026-12-14T00:00:00.000Z', recipe: document, media: [], sourceRecords: [] }], puts = [], reads = [];
  const latest = () => versions.at(-1);
  const handler = (url, init) => {
    const path = new URL(url, 'http://fixture.invalid').pathname;
    if (url.includes('/source-illustrations')) return json({ recipeId: id, recipeVersion: latest().version, illustrations: [], stepLinks: [] });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: latest().version, current: { version: latest().version, archived: false }, origin: { kind: 'manual', originalRecipeVersion: 1 }, source: { status: 'needs_review' }, kitchenApproval: null, issues: [] });
    if (url.includes('/ingredients?') || url.includes('/techniques?')) return json({ items: [], nextCursor: null });
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body); puts.push(body);
      versions.push({ ...latest(), version: latest().version + 1, recipe: body });
      return json(latest(), 200, { etag: `"v${latest().version}"` });
    }
    reads.push(path);
    const revision = /\/revisions\/([0-9]+)$/.exec(path);
    if (revision) { const saved = versions.find(item => item.version === Number(revision[1])); return json({ ...saved, translations: sidecar }, 200, { etag: `"v${saved.version}"` }); }
    if (path.endsWith('/revisions')) return json({ items: versions.map(item => ({ version: item.version, createdAt: item.createdAt })) });
    return json({ ...latest(), translations: sidecar }, 200, { etag: `"v${latest().version}"` });
  };
  return { handler, puts, reads };
}
let serial = 0;
async function setup(handler, { compact = false, favorites = true } = {}) {
  globalThis.__env = { VITE_WORKER_URL: '/worker', ...(compact ? { VITE_LOCAL_MODE: '1' } : {}) };
  globalThis.fixture = { token: 'test-only-token', auth: 1, authHooks: [], routeHooks: [], favorites, handler, teamApi: { sessionKey: () => 1, getPlan: async () => null } };
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  globalThis.window = { addEventListener() {}, confirm: () => true };
  globalThis.location = { hash: '#/admin/knowledge' };
  globalThis.document = { createElement: tag => new Element(tag), createTextNode: text => new Element('', String(text)), activeElement: null };
  const body = new Element('body'), el = new Element('main'); body.append(el);
  globalThis.fetch = async (url, init = {}) => fixture.handler(String(url), init);
  const mod = await import(pathToFileURL(output).href + `?run=${++serial}`);
  const flush = async () => { for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve)); };
  const ctx = { lang: 'en', planId: 'week-2026-51', setReloadCoverage() {} };
  await mod.render(el, ctx, id); await flush();
  const button = text => { const control = el.querySelectorAll('button').find(b => b.textContent === text); assert(control, `button ${text}`); return control; };
  /** Leave the editor and come back to the same recipe in this tab: the module keeps the draft. */
  const revisit = async () => { const next = new Element('main'); body.append(next); await mod.render(next, ctx, id); return next; };
  return { el, flush, button, revisit };
}
const fieldset = (scope, title) => { const box = scope.querySelectorAll('fieldset').find(f => f.children[0]?.tagName === 'LEGEND' && f.children[0].textContent === title); assert(box, `fieldset ${title}`); return box; };
const langInput = (box, lang) => box.querySelectorAll('input,textarea').find(input => input.getAttribute('aria-label')?.endsWith(lang === 'zh' ? '中文' : lang === 'en' ? 'English' : 'Українська') || input.parentNode?.children[0]?.textContent === ({ zh: '中文', en: 'English', uk: 'Українська' })[lang]);
/** The test DOM does not bubble; a real input event reaches every ancestor's listener. */
const type = (input, value) => { input.value = value; for (let node = input; node; node = node.parentNode) node.dispatchEvent({ type: 'input', target: input }); };

test('the full editor refuses a hint once the Chinese it translated or, for a preparation, the row name has changed', async () => {
  const kb = knowledgeBase(recipe()), h = await setup(kb.handler);
  const rows = h.el.querySelectorAll('.kb-row');
  const title = fieldset(h.el, 'Title (at least one language)');
  assert.equal(langInput(title, 'en').getAttribute('placeholder'), 'Soup curry');
  const name = fieldset(rows[0], 'Ingredient name'), prep = fieldset(rows[0], 'Preparation');
  assert.equal(langInput(prep, 'en').getAttribute('placeholder'), 'Sliced');
  // Typing does not repaint the editor: the adopt buttons are still there after both edits.
  type(langInput(title, 'zh'), '番茄汤');
  type(langInput(name, 'zh'), '大蒜');
  title.querySelector('[data-adopt-machine="en"]').click();
  prep.querySelector('[data-adopt-machine="en"]').click();
  for (const box of [title, prep]) {
    assert.equal(langInput(box, 'en').value, '', 'the stale hint is not adopted');
    assert.equal(box.querySelector('[data-adopt-machine]'), null);
    assert.ok(box.querySelector('[data-machine-stale]'), 'the page says the hint no longer applies');
    assert.equal(langInput(box, 'en').getAttribute('placeholder'), null);
  }
  // A hint whose text is unchanged is still adopted.
  const stepBox = fieldset(h.el, 'Step instructions');
  stepBox.querySelector('[data-adopt-machine="en"]').click();
  assert.equal(langInput(stepBox, 'en').value, 'Boil the soup');
  h.button('Save recipe').click(); await h.flush();
  assert.equal(kb.puts.length, 1);
  const [saved] = kb.puts;
  assert.deepEqual(saved.title, { zh: '番茄汤' });
  assert.deepEqual(saved.ingredients[0].name, { zh: '大蒜' });
  assert.deepEqual(saved.ingredients[0].preparation, { zh: '切片' }, 'the old-context preparation translation is not saved');
  assert.deepEqual(saved.steps[0].text, { zh: '煮汤', en: 'Boil the soup' });
});

test('after a save the hints come back from the exact saved revision, because a write response carries none', async () => {
  const kb = knowledgeBase(recipe()), h = await setup(kb.handler);
  const title = fieldset(h.el, 'Title (at least one language)');
  title.querySelector('[data-adopt-machine="en"]').click();
  h.button('Save recipe').click(); await h.flush();
  assert.deepEqual(kb.puts[0].title, { zh: '汤咖喱', en: 'Soup curry' });
  assert.ok(kb.reads.includes(`/worker/knowledge/recipes/${id}/revisions/2`), 'the saved revision is read again for its hints');
  const stepBox = fieldset(h.el, 'Step instructions');
  assert.equal(langInput(stepBox, 'en').getAttribute('placeholder'), 'Boil the soup', 'the remaining hints are shown again');
  assert.equal(fieldset(h.el, 'Title (at least one language)').querySelector('[data-adopt-machine]'), null, 'an adopted title is a person’s value now');
});

test('the compact editor hides the amount hint as soon as the recorded words change', async () => {
  const kb = knowledgeBase(recipe()), h = await setup(kb.handler, { compact: true });
  const hints = h.el.querySelectorAll('[data-machine-amount]');
  assert.deepEqual(hints.map(node => node.textContent), ['AI translation: One piece', 'AI translation: two full spoonfuls']);
  const words = hints[1].parentNode.querySelectorAll('label').find(label => label.children[0]?.textContent === 'Original amount text').querySelector('input');
  type(words, '三满勺');
  assert.notEqual(hints[1].getAttribute('hidden'), null, 'changed words hide their old translation');
  assert.equal(hints[0].getAttribute('hidden'), null, 'other rows keep theirs');
  type(words, '两满勺');
  assert.equal(hints[1].getAttribute('hidden'), null, 'restoring the words shows it again');
});

test('a restricted team view gets no original ingredient line field; a view that may see sources keeps it', async () => {
  const label = 'Original ingredient text';
  const restricted = await setup(knowledgeBase(recipe({ rawText: false })).handler, { compact: true, favorites: false });
  assert.equal(restricted.el.querySelectorAll('label').some(item => item.children[0]?.textContent === label), false);
  const full = await setup(knowledgeBase(recipe()).handler, { compact: true, favorites: true });
  const field = full.el.querySelectorAll('label').find(item => item.children[0]?.textContent === label);
  assert.equal(field?.querySelector('textarea')?.value, '生姜一块切片');
  const desk = await setup(knowledgeBase(recipe({ rawText: false })).handler, { favorites: false });
  assert.equal(desk.el.querySelectorAll('label').some(item => item.children[0]?.textContent === label), false, 'the full editor follows the same rule');
});

/** As knowledgeBase, with machine translations per version that can be withdrawn, and reads that can be held. */
function changingKnowledgeBase(document) {
  const versions = [{ id, version: 1, createdAt: '2026-12-14T00:00:00.000Z', recipe: document, media: [], sourceRecords: [] }], puts = [], reads = [];
  const state = { sidecars: { 1: sidecar }, held: [] , hold: false };
  const latest = () => versions.at(-1);
  const reply = saved => json({ ...saved, ...(state.sidecars[saved.version] ? { translations: state.sidecars[saved.version] } : {}) }, 200, { etag: `"v${saved.version}"` });
  const handler = (url, init) => {
    const path = new URL(url, 'http://fixture.invalid').pathname;
    if (url.includes('/source-illustrations')) return json({ recipeId: id, recipeVersion: latest().version, illustrations: [], stepLinks: [] });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: latest().version, current: { version: latest().version, archived: false }, origin: { kind: 'manual', originalRecipeVersion: 1 }, source: { status: 'needs_review' }, kitchenApproval: null });
    if (url.includes('/ingredients?') || url.includes('/techniques?')) return json({ items: [], nextCursor: null });
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body); puts.push(body);
      versions.push({ ...latest(), version: latest().version + 1, recipe: body });
      return json(latest(), 200, { etag: `"v${latest().version}"` });
    }
    reads.push(path);
    const revision = /\/revisions\/([0-9]+)$/.exec(path);
    if (revision) {
      const saved = versions.find(item => item.version === Number(revision[1]));
      // A held read answers later with what the KB had when it was asked (holdVersion holds that version's reads).
      if ((state.hold && saved.version === 1) || state.holdVersion === saved.version) { const response = reply(saved); return new Promise(resolve => state.held.push(() => resolve(response))); }
      return reply(saved);
    }
    if (path.endsWith('/revisions')) return json({ items: versions.map(item => ({ version: item.version, createdAt: item.createdAt })) });
    return reply(latest());
  };
  return { handler, puts, reads, state };
}
const stepHint = scope => langInput(fieldset(scope, 'Step instructions'), 'en');

test('back on a kept draft in the same tab, withdrawn hints are gone, unsaved input stays, and nothing is adoptable while the read is pending', async () => {
  const kb = changingKnowledgeBase(recipe()), h = await setup(kb.handler);
  assert.equal(stepHint(h.el).getAttribute('placeholder'), 'Boil the soup');
  type(langInput(fieldset(h.el, 'Title (at least one language)'), 'en'), 'My own title');
  // The batch is withdrawn while the cook is elsewhere; the same version is read again on return, slowly.
  kb.state.sidecars[1] = undefined; kb.state.hold = true;
  const back = await h.revisit(); await h.flush();
  assert.equal(back.querySelector('[data-adopt-machine]'), null, 'no hint can be adopted before the read returns');
  assert.equal(back.querySelector('[data-machine-hint]'), null);
  assert.equal(langInput(fieldset(back, 'Title (at least one language)'), 'en').value, 'My own title', 'the unsaved input is kept');
  kb.state.held.splice(0).forEach(release => release()); kb.state.hold = false; await h.flush();
  assert.equal(back.querySelector('[data-adopt-machine]'), null, 'the withdrawn translations stay away');
  assert.equal(stepHint(back).getAttribute('placeholder'), null);
  assert.equal(langInput(fieldset(back, 'Title (at least one language)'), 'en').value, 'My own title');
  // Translations that are still there come back on the next visit.
  kb.state.sidecars[1] = sidecar;
  const again = await h.revisit(); await h.flush();
  assert.equal(stepHint(again).getAttribute('placeholder'), 'Boil the soup');
});

test('a hints reply for the old version that arrives after a save is dropped', async () => {
  const kb = changingKnowledgeBase(recipe()), h = await setup(kb.handler);
  kb.state.sidecars[1] = { ...sidecar, steps: { [step]: { text: m('STALE reply for version 1') } } };
  kb.state.sidecars[2] = { steps: { [step]: { text: m('Boil the soup, version 2') } } };
  kb.state.hold = true;
  const back = await h.revisit(); await h.flush();
  type(langInput(fieldset(back, 'Title (at least one language)'), 'en'), 'Saved title');
  back.querySelectorAll('button').find(b => b.textContent === 'Save recipe').click(); await h.flush();
  assert.equal(kb.puts.length, 1);
  assert.equal(stepHint(back).getAttribute('placeholder'), 'Boil the soup, version 2', 'the saved version’s own hints');
  kb.state.held.splice(0).forEach(release => release()); await h.flush();
  assert.equal(stepHint(back).getAttribute('placeholder'), 'Boil the soup, version 2', 'the late reply for version 1 changes nothing');
});

test('a slow hints read from before a withdrawal cannot bring the withdrawn hints back after a newer read dropped them (Sol review 3)', async () => {
  const kb = changingKnowledgeBase(recipe()), h = await setup(kb.handler);
  kb.state.sidecars[2] = { steps: { [step]: { text: m('Boil the soup, version 2') } } };
  // The read of the saved version that follows a save is slow; it was asked while version 2 still had hints.
  kb.state.holdVersion = 2;
  type(langInput(fieldset(h.el, 'Title (at least one language)'), 'en'), 'Saved title');
  h.el.querySelectorAll('button').find(b => b.textContent === 'Save recipe').click(); await h.flush();
  assert.equal(kb.puts.length, 1);
  assert.equal(kb.state.held.length, 1, 'the read after the save is still pending');
  // The batch is withdrawn; the cook reopens version 2 in the same editor, and that newer read answers first.
  kb.state.sidecars[2] = undefined; kb.state.holdVersion = undefined;
  h.el.querySelectorAll('button').find(b => b.textContent === 'Discard input and reload').click(); await h.flush();
  assert.equal(stepHint(h.el).getAttribute('placeholder'), null);
  // The slow reply from before the withdrawal arrives last and is dropped.
  kb.state.held.splice(0).forEach(release => release()); await h.flush();
  assert.equal(h.el.querySelector('[data-adopt-machine]'), null, 'no withdrawn hint can be adopted');
  assert.equal(stepHint(h.el).getAttribute('placeholder'), null);
});

test('the compact original column shows the same-version translation of the recorded words, or marks them while still Chinese', async () => {
  const kb = changingKnowledgeBase(recipe()), h = await setup(kb.handler, { compact: true });
  const column = scope => scope.querySelectorAll('.kb-original-qty').map(cell => cell.querySelector('[data-original-words]'));
  const [ginger, curry] = column(h.el);
  assert.deepEqual([ginger.textContent, ginger.getAttribute('data-untranslated')], ['One piece', null]);
  assert.deepEqual([curry.textContent, curry.getAttribute('data-untranslated')], ['300 g', null], 'a structured amount stays; its different words are not put in its place');
  // Changing the recorded words drops the translation; the new words are marked while they are still Chinese.
  const rows = h.el.querySelectorAll('.kb-ingredient-extras');
  const words = rows[0].querySelectorAll('label').find(label => label.children[0]?.textContent === 'Original amount text').querySelector('input');
  type(words, '两块');
  const [edited] = column(h.el);
  assert.deepEqual([edited.textContent, edited.getAttribute('data-untranslated'), edited.getAttribute('lang')], ['两块', '', 'zh-Hans']);
  // Without a translation the recorded words are shown and marked.
  kb.state.sidecars[1] = undefined;
  const plain = await setup(kb.handler, { compact: true });
  const [bare] = column(plain.el);
  assert.deepEqual([bare.textContent, bare.getAttribute('data-untranslated')], ['一块', '']);
});
