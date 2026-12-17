import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { Element } from './team-meals-pages-unload-dom.mjs';
// Chromium moves the keyboard to the page as soon as the control it is on leaves the document. Without that, a test
// would keep reading a key from a button that is long gone and pass where the browser loses the keyboard.
class PageElement extends Element {
  replaceChildren(...cs) { this.releases(); super.replaceChildren(...cs); }
  remove() { this.releases(); super.remove(); }
  releases() { for (let at = document.activeElement; at; at = at.parentNode) if (at === this) { document.activeElement = null; return; } }
}
const here = dirname(fileURLToPath(import.meta.url)), require = createRequire(import.meta.url);
const viteRequire = createRequire(require.resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(viteRequire.resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'knowledge-batch-'));
after(() => rm(dir, { recursive: true, force: true }));
const output = join(dir, 'knowledge-batch.mjs');
const bundle = await esbuild.build({ stdin: { contents: `export {renderTeamDrafts} from './pages/admin/knowledge/team-drafts'; export {render} from './pages/admin/knowledge'; export {ensureKitchenAccess} from './admin/local-access'; export {inspectReloadSafety} from './view-models/reload-safety';`, loader: 'ts', resolveDir: join(here, '../src') }, bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' }, define: { 'import.meta.env.VITE_LOCAL_MODE': 'globalThis.fixture.localMode', 'import.meta.env.VITE_WORKER_URL': '"/worker"' }, logLevel: 'silent', plugins: [{ name: 'auth-boundary', setup(build) {
  build.onResolve({ filter: /(?:\/admin\/token|^\.\/token)$/ }, () => ({ path: 'token', namespace: 'test' }));
  build.onResolve({ filter: /\/router$/ }, () => ({ path: 'router', namespace: 'test' }));
  build.onResolve({ filter: /\/api\/team-meals$/ }, () => ({ path: 'team-meals', namespace: 'test' }));
  build.onLoad({ filter: /.*/, namespace: 'test' }, args => ({ contents: args.path === 'token' ? `export const getToken=()=>globalThis.fixture.token; export const clearToken=()=>{}; export const renderLockScreen=()=>{}; export const peekToken=getToken; export const getAuthSessionVersion=()=>globalThis.fixture.auth; export const peekAuthSessionVersion=getAuthSessionVersion; export const stripTokenFromRest=x=>x; export const onAuthSessionChange=fn=>{globalThis.fixture.authHooks.push(fn);return()=>{};};` : args.path === 'team-meals' ? `export const getTeamMealsApi=()=>globalThis.fixture.teamApi;` : `export const onRoute=fn=>{globalThis.fixture.routeHooks.push(fn);return()=>{};}; export const hrefOf=(page,rest="")=>"#/"+page+(rest?"/"+rest:""); export const parseHash=hash=>{const [page,...rest]=hash.replace(/^#\\//,"").split("/");return {page,rest:rest.join("/")};};`, loader: 'js' }));
} }] });
await writeFile(output, bundle.outputFiles[0].text);

// ADR-0011: the fixed record every save sends; no person reviews the source in the app.
const SYSTEM_REVIEWER = 'CanteenOS：直接存为菜谱（复核在 app 外，ADR-0011）', SYSTEM_NOTE = 'app 里没有人审核来源；复核在 app 外进行。';
const candidateId = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';
const recipeId = n => ('2000000' + n).slice(-8) + '-0000-4000-8000-000000000000';
const [BEEF, BEANS, EGG, NOODLES] = [1, 2, 3, 4].map(candidateId);
const DISHES = [['牛肉烩菜', 'Braised beef', 'Тушкована яловичина'], ['西瓜酱豆', 'Beans in watermelon sauce', 'Квасоля в кавуновому соусі'], ['醋炒蛋', 'Vinegar eggs', 'Яйця з оцтом'], ['香菜炒牛肉', 'Coriander beef', 'Яловичина з кінзою'], ['肉丝炝锅面', 'Noodles with pork', 'Лапша зі свининою']];
const titles = n => Object.fromEntries(['zh', 'en', 'uk'].map((lang, i) => [lang, DISHES[n - 1][i]]));
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

/** One SQLite knowledge base with only the calls the list uses. Writes land exactly like the KB review transaction. */
function knowledge(rows, { pageSize = rows.length, saved = [] } = {}) {
  const kb = { rows, saved, pageSize, calls: [], interceptor: undefined, candidates: new Map() };
  // A row's digest is the version of the candidate it was listed from (ADR-0013 §6).
  const candidate = id => {
    if (!kb.candidates.has(id)) {
      const digest = rows.find(row => row.candidateSummary.candidateId === id)?.candidateSummary.digest;
      kb.candidates.set(id, { id, status: 'needs_review', ...(digest ? { digest } : {}), recipe: { title: titles(Number(id.slice(0, 8))), ingredients: [], steps: [] } });
    }
    return kb.candidates.get(id);
  };
  // The service holds a candidate as one version (KITCHEN-CATALOG.md §4.1). A new version of a dish is another
  // candidate for the same source; the next list read shows it in place of the one it replaced.
  kb.latest = new Map();
  kb.supersede = (id, digest) => {
    // A newer candidate of the same source always starts as one to organize; it never inherits what became of the one it replaced.
    const older = candidate(id), newer = { id: candidateId(Number(id.slice(0, 8)) + 100), status: 'needs_review', digest, recipe: older.recipe };
    kb.candidates.set(newer.id, newer); kb.latest.set(id, newer);
    const row = kb.rows.find(row => row.candidateSummary.candidateId === id);
    if (row) row.candidateSummary = { ...row.candidateSummary, candidateId: newer.id, digest };
  };
  // The candidate itself now holds another version than the row read: the service says so, and never saves either.
  kb.revise = (id, digest) => { candidate(id).digest = digest; const row = kb.rows.find(row => row.candidateSummary.candidateId === id); if (row) row.candidateSummary.digest = digest; };
  // `versions` is the receipt a save answers with: `recipeVersion` is the source text, `effectiveRecipeVersion` the version this save made usable.
  kb.approve = (id, recipe = recipeId(Number(id.slice(0, 8))), list = true, versions = { recipeVersion: 1 }) => {
    Object.assign(candidate(id), { status: 'approved', recipeId: recipe, ...versions });
    if (list) for (const row of kb.rows) if (row.candidateSummary.candidateId === id) row.candidateSummary.status = 'approved';
    return kb.candidates.get(id);
  };
  kb.fetch = async (raw, init = {}) => {
    const url = new URL(raw, 'http://local.test'), method = init.method ?? 'GET';
    const path = url.pathname.replace(/^\/worker\/knowledge/, ''), call = { path, query: url.searchParams, init, url };
    kb.calls.push(call);
    const hit = await kb.interceptor?.(call);
    if (hit) return hit;
    if (url.pathname.endsWith('/local/capabilities')) return json({ canManageKitchen: true, canAccessFavorites: false });
    if (path === '/recipes') return json({ items: kb.saved, nextCursor: null });
    if (path === '/favorites/items') {
      const q = url.searchParams.get('q');
      // The KB lists each source's latest candidate by its status; what is saved leaves `needs_review`.
      const shown = kb.rows.filter(row => row.candidateSummary.status === 'needs_review' && (!q || row.candidateSummary.title.zh.includes(q)));
      const later = url.searchParams.has('cursor');
      return json({ items: later ? shown.slice(kb.pageSize) : shown.slice(0, kb.pageSize), nextCursor: !later && shown.length > kb.pageSize ? 'p2' : null });
    }
    const review = /^\/favorites\/candidates\/([^/]+)\/review$/.exec(path);
    if (review) {
      const current = candidate(review[1]);
      // The same request replays its receipt first, as the KB does; it never writes twice.
      if (current.status !== 'needs_review') return current.status === 'approved' ? json(current) : json({ error: { code: 'ALREADY_REVIEWED', message: '此候选已有不同的审核决定。' } }, 409);
      // A first write checks the version the person chose, in the KB's own words and shape (Chinese only: the Worker
      // passes `code` and `message` through, and the list words each refusal itself).
      const latest = kb.latest.get(review[1]);
      if (latest) return json({ error: { code: 'CANDIDATE_SUPERSEDED', message: '这条做法已有新版本，请重新选择后再保存。', details: { currentCandidateId: latest.id, currentDigest: latest.digest } } }, 409);
      if (current.digest && JSON.parse(init.body).digest !== current.digest)
        return json({ error: { code: 'CANDIDATE_DIGEST_MISMATCH', message: '所选版本与候选不符，请重新选择后再保存。', details: { currentDigest: current.digest } } }, 409);
      return json(kb.approve(review[1]));
    }
    const read = /^\/favorites\/candidates\/([^/]+)$/.exec(path);
    if (read) return json(candidate(read[1]));
    throw new Error(`unexpected ${url}`);
  };
  return kb;
}
const draftRow = n => ({ candidateSummary: { candidateId: candidateId(n), title: titles(n), status: 'needs_review', ingredientCount: 4, stepCount: 2 } });
const drafts = (...numbers) => numbers.map(draftRow);
const writes = kb => kb.calls.filter(call => call.init.method === 'POST').map(call => /^\/favorites\/candidates\/([^/]+)\/review$/.exec(call.path)[1]);
const reads = kb => kb.calls.filter(call => call.init.method !== 'POST' && /^\/favorites\/candidates\/[^/]+$/.test(call.path)).map(call => call.path.split('/').at(-1));
let serial = 0;
// Both real entries are Mac local pages: the shared library (`''`) and its to-organize tab (`drafts`).
async function setup(kb, { localMode = '1', q = '' } = {}) {
  globalThis.fixture = { localMode, token: 'test-only-token', auth: 1, authHooks: [], routeHooks: [], calls: [], teamApi: { sessionKey: () => 1, getPlan: async () => null } };
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  globalThis.window = { addEventListener() {}, confirm: () => true };
  globalThis.location = { hash: '#/admin/knowledge/drafts' };
  globalThis.document = { createElement: tag => new PageElement(tag), createTextNode: text => new Element('', String(text)), activeElement: null };
  globalThis.fetch = (url, init = {}) => { fixture.calls.push({ url: String(url), init }); return kb.fetch(String(url), init); };
  const m = await import(pathToFileURL(output).href + `?run=${++serial}`);
  const body = new Element('body'), el = new Element('main'); body.append(el);
  const shared = { q };
  const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)); };
  // A mount is one rendered list. A second mount is a language redraw or a tab reopened in the same session.
  const mount = async (rest = 'drafts', lang = 'zh') => { el.replaceChildren(); if (localMode === '1') await m.ensureKitchenAccess(); await m.render(el, { lang, planId: 'week-2026-50', setReloadCoverage() {} }, rest); await flush(); };
  const all = selector => el.querySelectorAll(selector);
  const box = id => el.querySelector(`input[type="checkbox"][data-candidate="${id}"]`);
  const row = id => el.querySelector(`tr[data-candidate="${id}"]`);
  const item = id => all('.kb-batch-item').find(node => node.getAttribute('data-candidate') === id);
  const check = (id, on = true) => { const control = box(id); assert(control, `checkbox for ${id}`); assert.equal(control.disabled, false, `checkbox for ${id} can be changed`); control.checked = on; control.dispatchEvent({ type: 'change' }); };
  const click = text => { const control = all('button').find(node => node.textContent === text); assert(control, `button ${text}`); assert.equal(control.disabled, false, `button ${text} is enabled`); control.click(); };
  const submit = async () => { all('form')[0].dispatchEvent({ type: 'submit', preventDefault() {} }); await flush(); };
  const search = async (term, field = 0) => { const input = all('input').filter(node => node.getAttribute('type') !== 'checkbox')[field]; input.value = term; input.dispatchEvent({ type: 'input' }); await submit(); };
  const open = async id => { const card = row(id).querySelector('.kb-inbox-item'); card.open = true; card.dispatchEvent({ type: 'toggle' }); await flush(); };
  const outcomes = () => all('.kb-batch-item').map(node => [node.getAttribute('data-candidate'), node.getAttribute('data-outcome')]);
  // A route change, as the router delivers it: every route listener first, then the page. The list's listener is where the
  // receipts of finished saves leave. A redraw by `mount` alone is a language change, which is no route change.
  const route = rest => { const where = `knowledge${rest === 'drafts' ? '/drafts' : ''}`; fixture.routeHooks.forEach(fn => fn('admin', where, undefined, undefined)); location.hash = `#/admin/${where}`; };
  const leave = async () => { route(''); el.replaceChildren(); await flush(); };
  const comeBack = () => { route('drafts'); return mount(); };
  return { m, kb, el, all, box, row, item, check, click, submit, search, open, outcomes, flush, mount, shared, leave, comeBack,
    changeSession() { fixture.auth++; fixture.authHooks.forEach(fn => fn()); } };
}

test('select two and leave one: only the checked candidates are saved, each once, and the list stays where it is', async () => {
  const h = await setup(knowledge(drafts(1, 2, 3)));
  await h.mount();
  const address = location.hash;
  assert.match(h.el.textContent, /已选 0 条/);
  assert.equal(h.all('button').find(node => node.textContent === '存为菜谱（0）').disabled, true, 'nothing to save yet');
  h.check(BEEF); h.check(BEANS);
  assert.match(h.el.textContent, /已选 2 条/);
  assert.equal(h.box(EGG).checked, false, 'the third dish was not selected');
  h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(writes(h.kb), [BEEF, BEANS], 'exactly the two checked candidates');
  for (const call of h.kb.calls.filter(call => call.init.method === 'POST'))
    assert.deepEqual(JSON.parse(call.init.body), { decision: 'approve', reviewer: SYSTEM_REVIEWER, note: SYSTEM_NOTE }, 'the same transaction and record as one save');
  // Every write follows its own receipt read; nothing is written for the dish left alone.
  assert.deepEqual(h.kb.calls.filter(call => /\/favorites\/candidates\/[^/]+(\/review)?$/.test(call.path)).map(call => call.init.method === 'POST' ? `write ${call.path.split('/').at(-2)}` : `read ${call.path.split('/').at(-1)}`),
    [`read ${BEEF}`, `write ${BEEF}`, `read ${BEANS}`, `write ${BEANS}`]);
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']], 'one receipt per selected recipe, in list order');
  for (const id of [BEEF, BEANS]) {
    assert.match(h.row(id).textContent, /已存为菜谱/, 'the row says so where it sits');
    assert.equal(h.row(id).querySelector('a').getAttribute('href'), '#/admin/knowledge/' + recipeId(Number(id.slice(0, 8))) + '/revisions/1', 'the row opens the version that was saved');
    assert.equal(h.row(id).querySelector('a').textContent, '已存为菜谱', 'the row status is the way in');
    assert.equal(h.box(id).disabled, true, 'a saved row cannot be submitted again');
  }
  assert.deepEqual(h.all('tr[data-candidate]').map(node => node.getAttribute('data-candidate')), [BEEF, BEANS, EGG], 'no row is removed or reordered');
  assert.equal(h.box(EGG).disabled, false, 'the dish left alone can still be chosen');
  assert.equal(location.hash, address, 'a batch stays on the list instead of opening a recipe');
  assert.equal(h.item(BEEF).querySelectorAll('button').length, 0, 'a saved recipe has nothing left to retry');
});

test('the batch controls and receipts are written in the interface language', async () => {
  const words = {
    en: ['Select all 3 shown', '2 selected', '0 selected', 'Clear selection', 'Save as recipes (2)', 'Saved as a recipe', 'Open this version', 'Not saved', 'Retry'],
    uk: ['Вибрати всі 3 у списку', 'Вибрано 2', 'Вибрано 0', 'Скасувати вибір', 'Зберегти як рецепти (2)', 'Збережено як рецепт', 'Відкрити цю версію', 'Не збережено', 'Повторити'],
  };
  for (const [lang, [selectAll, two, none, clear, save, saved, open, notSaved, retry]] of Object.entries(words)) {
    let refuse = true;
    const kb = knowledge(drafts(1, 2, 3));
    kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEANS + '/review') && refuse ? (refuse = false, json({ error: { code: 'FORBIDDEN', message: '当前角色不能写入' } }, 403)) : undefined;
    const h = await setup(kb);
    await h.mount('drafts', lang);
    h.click(selectAll);
    h.click(clear);
    assert(h.el.textContent.includes(none), `${lang}: ${none}`);
    h.check(BEEF); h.check(BEANS);
    assert(h.el.textContent.includes(two), `${lang}: ${two}`);
    h.click(save); await h.flush();
    assert(h.item(BEEF).textContent.includes(saved) && h.item(BEEF).querySelector('a').textContent === open, `${lang}: saved receipt`);
    assert(h.item(BEANS).textContent.includes(notSaved), `${lang}: refused receipt`);
    assert.deepEqual(h.item(BEANS).querySelectorAll('button').map(node => node.textContent), [retry]);
    assert(h.row(BEANS).textContent.includes(notSaved), `${lang}: the row says so in place`);
  }
});

test('opening a preview or loading another page never submits and never changes the selection', async () => {
  const h = await setup(knowledge(drafts(1, 2, 3, 4), { pageSize: 3 }));
  await h.mount();
  assert.equal(h.row(NOODLES), null, 'the fourth recipe waits on the next page');
  h.check(BEEF);
  await h.open(EGG);
  assert.match(h.el.textContent, /原方没说几份/, 'the preview opened');
  assert.equal(h.row(EGG).querySelector('.kb-batch-state').hidden, true, 'the preview is not a status line');
  assert.equal(h.box(EGG).checked, false, 'opening a preview is not a selection');
  assert.equal(h.box(BEEF).checked, true);
  assert.equal(writes(h.kb).length, 0, 'reading a preview writes nothing');
  h.click('继续加载'); await h.flush();
  assert.ok(h.row(NOODLES), 'the next page is appended');
  assert.equal(writes(h.kb).length, 0, 'paging writes nothing');
  assert.equal(h.box(BEEF).checked, true, 'an earlier selection survives paging');
  assert.equal(h.box(NOODLES).checked, false, 'newly loaded rows start unchecked');
  h.click('全选当前显示的 4 条');
  for (const id of [BEEF, BEANS, EGG, NOODLES]) assert.equal(h.box(id).checked, true, `select all covers ${id}`);
  h.click('取消选择');
  assert.match(h.el.textContent, /已选 0 条/, 'cancel clears every row');
  for (const id of [BEEF, BEANS, EGG, NOODLES]) assert.equal(h.box(id).checked, false);
  assert.equal(writes(h.kb).length, 0, 'selecting is not saving');
  h.click('全选当前显示的 4 条');
  h.click('存为菜谱（4）'); await h.flush();
  assert.deepEqual(writes(h.kb), [BEEF, BEANS, EGG, NOODLES], 'only an explicit save writes, and only what was selected');
});

test('a changed search clears selections that are no longer shown, and nothing is submitted', async () => {
  const h = await setup(knowledge(drafts(1, 2, 3)));
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  await h.search('醋');
  assert.equal(h.all('.kb-inbox-item').length, 1, 'only the matching recipe is listed');
  assert.match(h.el.textContent, /已选 0 条/, 'the hidden selections are gone');
  assert.equal(h.el.querySelector(`tr[data-candidate="${BEEF}"]`), null);
  assert.equal(writes(h.kb).length, 0);
  assert.equal(h.all('button').find(node => node.textContent === '存为菜谱（0）').disabled, true);
  h.check(EGG); h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(writes(h.kb), [EGG], 'the earlier selections cannot come back with a later save');
});

test('one refused save is retried alone; the others are saved once and never re-sent', async () => {
  let refuse = true;
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEANS + '/review') && refuse ? (refuse = false, json({ error: { code: 'FORBIDDEN', message: '当前角色不能写入' } }, 403)) : undefined;
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG], 'one refusal does not stop the others');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'failed'], [EGG, 'saved']]);
  assert.match(h.row(BEANS).textContent, /没有存上/, 'the refused row says so in place');
  assert.equal(h.box(BEANS).disabled, false, 'a refused recipe can be chosen again');
  const retry = h.item(BEANS).querySelectorAll('button');
  assert.deepEqual(retry.map(node => node.textContent), ['重试'], 'only the refused recipe offers a retry');
  retry[0].click(); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG, BEANS], 'the retry sends that one recipe again');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved'], [EGG, 'saved']]);
  assert.equal(h.item(BEANS).querySelector('a').getAttribute('href'), '#/admin/knowledge/' + recipeId(2) + '/revisions/1');
  assert.equal(h.el.querySelectorAll('tr[data-candidate]').length, 3);
});

test('a recipe that already has another decision is reported as a conflict, is not retried and does not stop the rest', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  kb.candidates.set(BEANS, { id: BEANS, status: 'rejected', recipe: { title: titles(2), ingredients: [], steps: [] } });
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, EGG], 'the set-aside recipe is never written');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'conflict'], [EGG, 'saved']]);
  assert.match(h.item(BEANS).textContent, /这条做法已变更/);
  assert.equal(h.item(BEANS).querySelectorAll('button').length, 0, 'a conflict is not retried');
  assert.equal(h.box(BEANS).disabled, true);
  assert.equal(h.item(BEANS).querySelector('[role="alert"]') !== null, true);
});

test('a lost save response is checked against the receipt first: a landed save is confirmed without a second write', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  // The request reaches SQLite; only its answer disappears.
  kb.interceptor = call => { if (call.init.method === 'POST' && call.path.endsWith(BEANS + '/review')) { kb.approve(BEANS); return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); } };
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS], 'an unconfirmed result stops the queue');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'unknown']]);
  assert.match(h.row(BEANS).textContent, /尚未确认/, 'the unconfirmed row says so in place');
  assert.equal(h.box(EGG).checked, true, 'what was not reached stays selected');
  assert.equal(h.m.inspectReloadSafety().reason, 'unknown', 'an unconfirmed save still protects the page');
  assert.deepEqual(h.item(BEANS).querySelectorAll('button').map(node => node.textContent), ['确认或重试原请求']);
  const before = reads(kb).length;
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS], 'nothing is written twice');
  assert.deepEqual(reads(kb).slice(before), [BEANS], 'only that recipe is checked');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']]);
  assert.equal(h.item(BEANS).querySelector('a').getAttribute('href'), '#/admin/knowledge/' + recipeId(2) + '/revisions/1');
  assert.notEqual(h.m.inspectReloadSafety().reason, 'unknown', 'the receipt settles the page');
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG], 'the rest continues from what stayed selected');
  assert.equal(h.el.querySelectorAll('tr[data-candidate]').length, 3);
});

test('when the receipt shows a lost save never landed, the same keyed request is replayed for that recipe only', async () => {
  let lost = true;
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => { if (call.init.method === 'POST' && call.path.endsWith(BEANS + '/review') && lost) { lost = false; return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); } };
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'unknown']]);
  h.click('确认或重试原请求'); await h.flush();
  const sent = kb.calls.filter(call => call.init.method === 'POST' && call.path.endsWith(BEANS + '/review'));
  assert.equal(sent.length, 2);
  assert.equal(new Headers(sent[1].init.headers).get('Idempotency-Key'), new Headers(sent[0].init.headers).get('Idempotency-Key'), 'the original key is kept');
  assert.equal(sent[1].init.body, sent[0].init.body);
  assert.deepEqual(writes(kb), [BEEF, BEANS, BEANS], 'the first two recipes are not sent again');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']]);
  assert.equal(kb.candidates.get(BEANS).recipeId, recipeId(2), 'one recipe, not a duplicate');
});

test('a recipe saved from the plan page meanwhile is reported as already saved and is not submitted again', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  const planRecipe = recipeId(92);
  // The plan page saves 西瓜酱豆 while 牛肉烩菜 is being written.
  kb.interceptor = call => { if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review')) kb.approve(BEANS, planRecipe); };
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, EGG], 'the recipe the plan page saved is not written again');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'already'], [EGG, 'saved']]);
  assert.match(h.item(BEANS).textContent, /已经存过/);
  assert.equal(h.item(BEANS).querySelector('a').getAttribute('href'), '#/admin/knowledge/' + planRecipe + '/revisions/1', 'the receipt opens the recipe the plan page made, at the version it reports');
  assert.equal(kb.candidates.get(BEANS).recipeId, planRecipe);
  assert.equal(h.box(BEANS).disabled, true);
});

test('a row whose own preview shows it was already saved cannot be selected or submitted', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  kb.approve(BEEF, undefined, false);     // saved elsewhere; this list was read before that
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  await h.open(BEEF);
  assert.match(h.row(BEEF).textContent, /已存为菜谱/);
  assert.equal(h.box(BEEF).disabled, true);
  assert.equal(h.box(BEEF).checked, false, 'learning that it is saved drops it from the selection');
  assert.match(h.el.textContent, /已选 0 条/);
  assert.equal(h.el.querySelector('.kb-batch-bar').hidden, false, 'the other recipes can still be selected');
  assert.equal(writes(kb).length, 0);
  assert.equal(h.all('button').some(node => node.textContent === '存为菜谱'), false, 'the single save is not offered for a saved recipe');
});

test('a row saved by an earlier batch stays saved and cannot be chosen again when a later batch starts', async () => {
  const h = await setup(knowledge(drafts(1, 2, 3, 4)));
  await h.mount();
  h.check(BEEF); h.check(BEANS); h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']]);
  // The next batch replaces the receipts of the one before. It does not undo what the list knows about its rows.
  h.check(EGG); h.check(NOODLES); h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[EGG, 'saved'], [NOODLES, 'saved']], 'the panel shows the latest batch');
  for (const id of [BEEF, BEANS]) {
    assert.equal(h.box(id).disabled, true, `${id}: a row saved earlier cannot be chosen again`);
    assert.match(h.row(id).textContent, /已存为菜谱/, `${id}: still says so where it sits`);
    assert.equal(h.row(id).querySelector('a').getAttribute('href'), pinned(recipeId(Number(id.slice(0, 8))), 1), `${id}: still opens the version that was saved`);
  }
  assert.equal(writes(h.kb).length, 4, 'nothing is sent again for a saved row');
});

test('a batch started under one sign-in stops at the session change and leaves nothing for the next one', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the first save is in flight');
  h.changeSession();                      // the person signs out and opens another link
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the rest is never sent under either sign-in');
  await h.mount('drafts', 'en');
  assert.equal(h.el.querySelector('.kb-batch-receipts'), null, 'the next sign-in sees no receipt from the old one');
  assert.match(h.el.textContent, /0 selected/);
  for (const id of [BEANS, EGG]) assert.equal(h.box(id).checked, false);
  assert.equal(kb.candidates.get(BEEF).status, 'approved', 'the save that was already sent did land');
  assert.equal(kb.candidates.get(BEANS)?.status ?? 'needs_review', 'needs_review', 'and the ones behind it were never written');
  assert.equal(kb.candidates.get(EGG)?.status ?? 'needs_review', 'needs_review');
});

test('a redraw while a batch is running does not start the remaining saves again', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  const saveButton = () => h.all('button').find(node => /^(存为菜谱（\d+）|Save as recipes \(\d+\))$/.test(node.textContent));
  assert.equal(saveButton().disabled, true, 'a running batch cannot be started twice');
  h.check(EGG);                           // choosing the next batch is allowed meanwhile
  assert.equal(saveButton().disabled, true);
  await h.mount('drafts', 'en');          // the interface language changes: same list, same session
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the old list does not go on saving in the redrawn page');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']], 'the save that was sent is still reported, and so is the one that was not');
  assert.equal(h.el.querySelector('.kb-batch-receipts').textContent.includes('Braised beef'), true);
  assert.equal(h.box(BEANS).checked, false, 'what the old list had taken is not silently resubmitted');
  assert.equal(kb.candidates.get(BEANS)?.status ?? 'needs_review', 'needs_review');
});

test('in the shared library only to-organize rows can be selected; saved recipes are never submitted', async () => {
  const saved = { id: recipeId(31), title: { zh: '白菜汤', en: 'Cabbage soup' }, version: 2, updatedAt: '2026-12-14T00:00:00.000Z' };
  const kb = knowledge(drafts(1, 2, 3), { saved: [saved] });
  const h = await setup(kb, { localMode: '1', q: '' });
  await h.mount('', 'zh');
  assert.equal(h.all('th[scope="col"]').length, 3, 'the table keeps its three columns');
  assert.equal(h.all('th[scope="row"]').length, 4, 'three to organize and one saved');
  assert.equal(h.all('input[type="checkbox"]').length, 3, 'a saved recipe has no checkbox');
  const savedRow = h.el.querySelector('a[data-recipe-id]').parentNode.parentNode;
  assert.equal(savedRow.tagName, 'TR');
  assert.equal(savedRow.querySelector('input[type="checkbox"]'), null);
  const order = ['kb-catalog-search', 'kb-batch-bar', 'kb-catalog'];
  const positions = order.map(name => h.all('div,table,form').findIndex(node => (node.getAttribute('class') ?? '').split(' ').includes(name)));
  assert.ok(positions[0] < positions[1] && positions[1] < positions[2], 'the controls sit between the search and the table');
  h.check(BEEF);
  // A tag filters saved recipes only. The to-organize rows leave the table and take their selection with them.
  await h.search('清汤', 1);
  assert.equal(h.all('.kb-inbox-item').length, 0);
  assert.equal(h.el.querySelector('.kb-batch-bar').hidden, true, 'no controls without a to-organize row');
  assert.equal(writes(kb).length, 0);
  await h.search('', 1);
  assert.match(h.el.textContent, /已选 0 条/, 'the hidden selection did not come back');
  h.click('全选当前显示的 3 条');
  assert.match(h.el.textContent, /已选 3 条/, 'select all counts to-organize rows only');
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG], 'the saved recipe is never submitted');
  assert.equal(h.all('a[data-recipe-id]').length, 1, 'the saved list is untouched');
  assert.equal(h.all('th[scope="row"]').length, 4, 'saved rows stay, and the three new ones stay in place');
  const settled = ['kb-catalog-search', 'kb-batch-bar', 'kb-batch-receipts', 'kb-catalog'].map(name => h.all('div,table,form,section').findIndex(node => (node.getAttribute('class') ?? '').split(' ').includes(name)));
  assert.ok(settled[0] < settled[1] && settled[1] < settled[2] && settled[2] < settled[3], 'search, controls, receipts, then the rows');
});

// The version of a candidate is the digest its list row carried (ADR-0013 §6). The service checks it on the first write.
const digestOf = n => String(n).repeat(64);
const versioned = (...numbers) => drafts(...numbers).map((row, i) => { row.candidateSummary.digest = digestOf(i + 1); return row; });
const savedRecord = digest => ({ decision: 'approve', reviewer: SYSTEM_REVIEWER, note: SYSTEM_NOTE, ...(digest ? { digest } : {}) });
const bodies = kb => kb.calls.filter(call => call.init.method === 'POST').map(call => JSON.parse(call.init.body));
const pinned = (id, version) => `#/admin/knowledge/${id}/revisions/${version}`;
// The answer of a receipt read that was held before the base looked at it: a dish still waiting to be organized.
const waitingDish = () => json({ id: BEANS, status: 'needs_review', recipe: { title: titles(2), ingredients: [], steps: [] } });

test('each save names the version of the row the person checked, exactly as the list gave it', async () => {
  const kb = knowledge(versioned(1, 2, 3));
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(EGG);
  h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(bodies(kb), [savedRecord(digestOf(1)), savedRecord(digestOf(3))], 'the single-save record plus the checked version, in list order');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [EGG, 'saved']]);
  // The single save from an opened preview names the version that preview read.
  await h.open(BEANS);
  h.click('存为菜谱'); await h.flush();
  assert.deepEqual(bodies(kb).at(-1), savedRecord(digestOf(2)));
  assert.equal(location.hash, pinned(recipeId(2), 1), 'the single save opens the version it made, as a fixed version');
});

test('a row whose candidate now holds another version conflicts for that row only; the others are saved and the row waits to be chosen again from a new list', async () => {
  const kb = knowledge(versioned(1, 2, 3, 4));
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  kb.revise(BEANS, digestOf(9));               // the candidate now holds another version than the row was read from
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG], 'the other version does not stop the saves behind it');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'conflict'], [EGG, 'saved']], 'only that row conflicts; the other results stay');
  assert.deepEqual(bodies(kb)[1], savedRecord(digestOf(2)), 'the save named the version that was checked, not the newer one');
  assert.match(h.item(BEANS).textContent, /没有保存：这条做法已变更，请重新搜索后再选。/);
  assert.doesNotMatch(h.item(BEANS).textContent, /所选版本与候选不符/, 'the service words its refusal in Chinese only; the receipt has its own words');
  assert.equal(h.item(BEANS).querySelectorAll('button').length, 0, 'the other version is not retried by itself');
  assert.equal(h.box(BEANS).disabled, true, 'the row read from the other version cannot be chosen again');
  assert.equal(kb.candidates.get(BEANS).status, 'needs_review', 'nothing was saved for it');
  // A later batch never resends the other version, even once the conflict receipt has made room.
  h.check(NOODLES); h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG, NOODLES]);
  assert.equal(h.box(BEANS).disabled, true, 'still waiting for a new list');
  assert.match(h.row(BEANS).textContent, /已变更/);
  // Reading the list again brings the version the candidate holds. Choosing it again saves that version.
  await h.search('');
  assert.equal(h.box(BEANS).disabled, false, 'chosen again from the new list');
  h.check(BEANS); h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(bodies(kb).at(-1), savedRecord(digestOf(9)), 'the new choice names the new version');
  assert.equal(kb.candidates.get(BEANS).status, 'approved');
  assert.equal(h.item(BEANS).querySelector('a').getAttribute('href'), pinned(recipeId(2), 1));
});

test('a candidate that a newer one replaced conflicts for that row only; the newer candidate is the one chosen again from a new list', async () => {
  const kb = knowledge(versioned(1, 2, 3, 4));
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  const newer = candidateId(102);
  kb.supersede(BEANS, digestOf(9));            // 西瓜酱豆 gets a new version, as another candidate, before its save is sent
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG], 'the newer candidate does not stop the saves behind it');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'conflict'], [EGG, 'saved']], 'only that row conflicts; the other results stay');
  assert.deepEqual(bodies(kb)[1], savedRecord(digestOf(2)), 'the save named the version that was checked, not the newer one');
  assert.match(h.item(BEANS).textContent, /没有保存：这条做法已变更，请重新搜索后再选。/);
  assert.doesNotMatch(h.item(BEANS).textContent, /这条做法已有新版本，请重新选择后再保存/, 'the service words its refusal in Chinese only; the receipt has its own words');
  assert.equal(h.item(BEANS).querySelectorAll('button').length, 0, 'not retried by itself');
  assert.equal(h.box(BEANS).disabled, true, 'the replaced candidate cannot be chosen again');
  assert.equal(kb.candidates.get(BEANS).status, 'needs_review', 'nothing was saved for it');
  h.check(NOODLES); h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG, NOODLES]);
  assert.equal(h.box(BEANS).disabled, true, 'still waiting for a new list');
  // Reading the list again brings the newer candidate in place of the one it replaced.
  await h.search('');
  assert.equal(h.row(BEANS), null, 'the replaced candidate is no longer listed');
  assert.equal(h.box(newer).disabled, false, 'the newer candidate can be chosen');
  h.check(newer); h.click('存为菜谱（1）'); await h.flush();
  assert.equal(writes(kb).at(-1), newer, 'the newer candidate is the one saved');
  assert.deepEqual(bodies(kb).at(-1), savedRecord(digestOf(9)), 'the new choice names the new version');
  assert.equal(kb.candidates.get(newer).status, 'approved');
  assert.equal(kb.candidates.get(BEANS).status, 'needs_review');
  assert.equal(h.item(newer).querySelector('a').getAttribute('href'), pinned(recipeId(102), 1));
});

test('a single save refused because the dish has a newer version says to search again in each language, and never that retrying would help', async () => {
  for (const [lang, words, retry] of [
    ['zh', /这条做法已变更，请重新搜索后再选。/, '重试'],
    ['en', /This recipe changed\. Search again, then select it again\./, 'Retry'],
    ['uk', /Цей рецепт змінився\. Повторіть пошук і виберіть його знову\./, 'Повторити'],
  ]) {
    const kb = knowledge(versioned(1, 2, 3));
    const h = await setup(kb);
    await h.mount('drafts', lang);
    const newer = candidateId(101);
    kb.supersede(BEEF, digestOf(9));          // someone proposed a new version after this list was read
    await h.open(BEEF);
    h.click(lang === 'zh' ? '存为菜谱' : lang === 'en' ? 'Save as recipe' : 'Зберегти як рецепт'); await h.flush();
    assert.deepEqual(bodies(kb), [savedRecord(digestOf(1))], `${lang}: the checked version was sent once`);
    assert.equal(location.hash, '#/admin/knowledge/drafts', `${lang}: nothing was opened`);
    const notice = h.el.querySelector('.kb-inbox-recovery');
    assert.match(notice.textContent, words, `${lang}: the receipt says what to do`);
    assert.doesNotMatch(notice.textContent, /请重新选择后再保存|Could not complete the request|Запит не виконано/, `${lang}: neither the service's Chinese-only words nor a promise that retrying helps`);
    // As after a batch: the row keeps what the refusal said about it, and cannot be chosen until the list is read again.
    assert.equal(h.box(BEEF).disabled, true, `${lang}: the row the service refused cannot be chosen for a batch either`);
    assert.match(h.row(BEEF).textContent, lang === 'zh' ? /已变更/ : lang === 'en' ? /Changed/ : /Змінено/, `${lang}: the row says so where it sits`);
    const before = writes(kb).length;
    h.click(retry); await h.flush();           // reads the list again, which now holds the newer candidate
    assert.equal(h.row(newer) !== null, true, `${lang}: the new list shows the newer candidate`);
    assert.equal(h.el.querySelector('.kb-inbox-recovery'), null, `${lang}: the refusal leaves with the list it was about`);
    assert.equal(writes(kb).length, before, `${lang}: retrying here reads; it does not send again`);
    assert.equal(h.box(newer).disabled, false, `${lang}: the newer candidate can be chosen from the new list`);
  }
});

test('a preview left open on a row that could not be saved says the dish changed where its save button was', async () => {
  for (const [path, refuse] of [
    ['a batch', async h => { h.check(BEEF); h.click('存为菜谱（1）'); }],
    ['the single save', async h => { h.click('存为菜谱'); }],
  ]) {
    const kb = knowledge(versioned(1, 2));
    const h = await setup(kb);
    await h.mount();
    kb.supersede(BEEF, digestOf(9));          // a newer version exists by the time this dish is saved
    await h.open(BEEF);                       // the person is reading this very dish
    await refuse(h); await h.flush();
    const panel = h.el.querySelector('#candidate-' + BEEF);
    assert.deepEqual(panel.querySelectorAll('button').map(node => node.textContent), [], `${path}: nothing there offers to save it again`);
    assert.match(panel.textContent, /这条做法已变更，请重新搜索后再选。/, `${path}: the refusal stands where the button was`);
    assert.equal(h.row(BEEF).querySelector('.kb-inbox-item').open, true, `${path}: the preview stays open`);
  }
});

test('a receipt opens the version its save made usable, keeps the source version and never follows a later edit', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  // v1 is the source text. The same save organizes it into v2, which is what can be cooked from now on.
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? json(kb.approve(BEEF, undefined, true, { recipeVersion: 1, effectiveRecipeVersion: 2 })) : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']]);
  const link = h.item(BEEF).querySelector('a');
  assert.equal(link.getAttribute('href'), pinned(recipeId(1), 2), 'the organized version, as a fixed version of the recipe');
  assert.equal(link.textContent, '打开这一版');
  assert.match(h.item(BEEF).textContent, /已存为菜谱 · 原文第 1 版，整理后第 2 版/, 'the source version stays visible beside it');
  assert.equal(h.row(BEEF).querySelector('a').getAttribute('href'), pinned(recipeId(1), 2), 'the row status opens the same version');
  // No organizing step: the usable version is still the source one.
  assert.equal(h.item(BEANS).querySelector('a').getAttribute('href'), pinned(recipeId(2), 1));
  assert.match(h.item(BEANS).textContent, /已存为菜谱 · 第 1 版/);
  // Nothing asked which version is current, so a later edit cannot be picked up by accident.
  assert.equal(kb.calls.some(call => /^\/recipes\/[^/]+$/.test(call.path)), false);
});

test('only an old receipt without the organized version falls back to the source version; a bad version is an error and opens nothing', async () => {
  const broken = [0, -1, 1.5, '2'].map(effectiveRecipeVersion => [String(effectiveRecipeVersion), { effectiveRecipeVersion }]);
  // The fixed-version page takes a version as `[1-9][0-9]*`: an integer in form only, too large to write out, is none.
  broken.push(['1e21', { effectiveRecipeVersion: 1e21 }], ['2 to the 53rd', { effectiveRecipeVersion: 2 ** 53 }]);
  // The organized version is never older than the source it organizes (KITCHEN-CATALOG.md §4.1).
  broken.push(['organized before source', { recipeVersion: 3, effectiveRecipeVersion: 2 }]);
  for (const [label, receipt] of broken) {
    let once = true;
    const kb = knowledge(drafts(1));
    kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && once ? (once = false, json({ ...kb.approve(BEEF), ...receipt })) : undefined;
    const h = await setup(kb);
    await h.mount();
    h.check(BEEF); h.click('存为菜谱（1）'); await h.flush();
    assert.deepEqual(h.outcomes(), [[BEEF, 'failed']], `${label}: a receipt with a bad version is not reported as saved`);
    assert.equal(h.item(BEEF).querySelector('a'), null, `${label}: no version is opened, and never the current one`);
    assert.match(h.item(BEEF).textContent, /回执没有可用的版本号/);
    assert.equal(h.m.inspectReloadSafety().reason, 'clear', `${label}: nothing is left unconfirmed`);
    h.click('重试'); await h.flush();
    assert.deepEqual(h.outcomes(), [[BEEF, 'already']], `${label}: reading the receipt settles it`);
    assert.equal(writes(kb).length, 1, `${label}: the save is not sent twice`);
    assert.equal(h.item(BEEF).querySelector('a').getAttribute('href'), pinned(recipeId(1), 1), `${label}: an old receipt opens its source version`);
  }
});

test('after a lost answer and a later edit to v3, the retry still opens the v2 this save made', async () => {
  let lost = true;
  const kb = knowledge(drafts(1, 2, 3));
  // The save lands as source v1 organized into v2 and only its answer is lost. The recipe is then edited on to v3.
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEANS + '/review') && lost) { lost = false; kb.approve(BEANS, undefined, true, { recipeVersion: 1, effectiveRecipeVersion: 2 }); return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); }
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'unknown']]);
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']]);
  assert.equal(h.item(BEANS).querySelector('a').getAttribute('href'), pinned(recipeId(2), 2), 'the version of this save, not v3');
  assert.match(h.item(BEANS).textContent, /原文第 1 版，整理后第 2 版/);
  assert.deepEqual(writes(kb), [BEEF, BEANS], 'nothing is written twice');
  assert.equal(kb.calls.some(call => /^\/recipes\/[^/]+$/.test(call.path)), false);
});

test('a single save whose answer was lost lands, once its retry confirms it, on the version that save made: not a later v3', async () => {
  let lost = true;
  const kb = knowledge(drafts(1, 2, 3));
  // The save lands as source v1 organized into v2 and only its answer is lost. The recipe is edited on to v3 afterwards.
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && lost) { lost = false; kb.approve(BEEF, undefined, true, { recipeVersion: 1, effectiveRecipeVersion: 2 }); return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); }
  };
  const h = await setup(kb);
  await h.mount();
  await h.open(BEEF);
  h.click('存为菜谱'); await h.flush();
  assert.match(h.el.querySelector('.kb-inbox-recovery').textContent, /保存结果尚未确认/);
  assert.equal(location.hash, '#/admin/knowledge/drafts', 'nothing is opened while the save is unconfirmed');
  h.click('确认或重试原请求'); await h.flush();
  const sent = kb.calls.filter(call => call.init.method === 'POST');
  assert.equal(sent.length, 2);
  assert.equal(new Headers(sent[0].init.headers).get('Idempotency-Key'), new Headers(sent[1].init.headers).get('Idempotency-Key'), 'the retry replays the same keyed request');
  assert.equal(location.hash, pinned(recipeId(1), 2), 'the usable version of this save, as a fixed version');
  assert.equal(kb.calls.some(call => /^\/recipes\/[^/]+$/.test(call.path)), false, 'nothing asked which version is current, so v3 could not be picked up');
});

test('a single save made while the person moved on reports both versions inline and opens the usable one in place', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  const address = location.hash;
  await h.open(BEEF);
  h.click('存为菜谱');
  await h.search('醋');                     // the person moves on to another search before the answer arrives
  release(json(kb.approve(BEEF, undefined, false, { recipeVersion: 1, effectiveRecipeVersion: 2 }))); await h.flush();
  assert.equal(location.hash, address, 'the late answer does not pull the person away from the new search');
  const line = h.el.querySelectorAll('.kb-full-video')[0].parentNode;
  assert.match(line.textContent, /已存为菜谱 · 原文第 1 版，整理后第 2 版打开这一版/);
  assert.equal(line.querySelector('a').getAttribute('href'), pinned(recipeId(1), 2));
});

test('the receipts appear under the controls, which stay where they are; a keyboard that started the batch lands on the summary', async () => {
  const h = await setup(knowledge(drafts(1, 2, 3)));
  await h.mount();
  const order = ['kb-catalog-search', 'kb-batch-bar', 'kb-batch-receipts', 'kb-catalog'];
  const positions = () => order.map(name => h.all('div,table,form,section').findIndex(node => (node.getAttribute('class') ?? '').split(' ').includes(name)));
  h.check(BEEF); h.check(BEANS);
  const button = h.all('button').find(node => node.textContent === '存为菜谱（2）');
  document.activeElement = button;             // pressed with the keyboard
  button.click(); await h.flush();
  const at = positions();
  assert.ok(at[0] < at[1] && at[1] < at[2] && at[2] < at[3], 'search, controls, receipts, then the rows');
  assert.equal(document.activeElement.getAttribute('class'), 'kb-batch-summary', 'the button went grey, so the keyboard is on the summary of what happened');
  assert.match(document.activeElement.textContent, /全部已存/);
  // A repaint keeps the keyboard on the summary it was on; a batch started with the pointer does not move the keyboard.
  h.check(EGG); h.click('存为菜谱（1）'); await h.flush();
  assert.equal(document.activeElement.getAttribute('data-key'), 'summary');
});

test('a retry made from the keyboard ends on the receipt it produced', async () => {
  let refuse = true;
  const kb = knowledge(drafts(1, 2));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEANS + '/review') && refuse ? (refuse = false, json({ error: { code: 'FORBIDDEN', message: '当前角色不能写入' } }, 403)) : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEANS); h.click('存为菜谱（1）'); await h.flush();
  const retry = h.item(BEANS).querySelector('button');
  document.activeElement = retry;
  retry.click(); await h.flush();
  assert.equal(document.activeElement.getAttribute('data-key'), 'open:' + BEANS, 'the retry button is gone; the saved recipe is where the keyboard is');
});

// ---- what a person does while saves are on their way -----------------------------------------------------------------
// Like the proxy of the isolated instance, this holds one request for as long as a test needs: a save that is out is not a save that landed.

test('unchecking a waiting row while an earlier save is out stops that row; the save already sent keeps its receipt', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the first save is out');
  h.click('取消选择');                     // the second dish is taken back while the first is still being written
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the save that was taken back is never sent');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']], 'the receipt of the save sent stays; the other says it was not sent');
  assert.match(h.item(BEANS).textContent, /没有发送/);
  assert.equal(h.item(BEANS).querySelectorAll('button').length, 0, 'nothing to retry: in the end nothing was asked of it');
  assert.equal(h.box(BEANS).disabled, false, 'it is a dish to organize again, nothing more');
  assert.equal(h.box(BEANS).checked, false);
  assert.doesNotMatch(h.row(BEANS).textContent, /没有发送/, 'the row carries no state from a save that never was');
  assert.match(h.el.textContent, /批量保存 2 条：已存 1 条，未完成 1 条。/, 'the summary counts the dish of the batch that was not saved');
  assert.equal(kb.candidates.get(BEANS)?.status ?? 'needs_review', 'needs_review');
  // Choosing it again is a new batch. It replaces the receipt that said nothing was sent.
  h.check(BEANS); h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS]);
  assert.deepEqual(h.outcomes(), [[BEANS, 'saved']]);
});

test('a search that hides a waiting row stops its save; the next page, which keeps the rows, does not', async () => {
  for (const [move, across, sent, outcomes] of [
    ['another search', async h => h.search('醋'), [BEEF], [[BEEF, 'saved'], [BEANS, 'skipped']]],
    ['the next page', async h => h.click('继续加载'), [BEEF, BEANS], [[BEEF, 'saved'], [BEANS, 'saved']]],
  ]) {
    let release;
    const held = new Promise(resolve => release = resolve);
    const kb = knowledge(drafts(1, 2, 3, 4), { pageSize: 3 });
    kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
    const h = await setup(kb);
    await h.mount();
    h.check(BEEF); h.check(BEANS);
    h.click('存为菜谱（2）'); await h.flush();
    await across(h);
    release(json(kb.approve(BEEF))); await h.flush();
    assert.deepEqual(writes(kb), sent, `${move}: what the list still shows, and the person still has checked, is what gets saved`);
    assert.deepEqual(h.outcomes(), outcomes, move);
  }
});

test('a save whose receipt read is still out when the person leaves the page is not sent, and the page the person comes back to says so', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  // What hangs is the read before the second save: of that save, nothing was sent yet.
  kb.interceptor = call => call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEANS) ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF]);
  assert.deepEqual(reads(kb), [BEEF, BEANS], 'the receipt read of the second save is out');
  await h.leave();                       // the page is left, listeners first, while that read is out
  release(waitingDish()); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'nothing is sent from the page that was left');
  assert.equal(kb.candidates.get(BEANS)?.status ?? 'needs_review', 'needs_review');
  await h.comeBack();                    // a route change once more, then the page
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']], 'the batch ends whole where the person is told: saved, and not sent');
  await h.leave(); await h.comeBack();
  assert.deepEqual(h.outcomes(), [], 'seen there, the receipts of finished saves leave with the page as any others');
});

test('a batch still saving when the person leaves the page keeps the receipt of the save sent, and says which row was not sent', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  // What hangs is the first save itself. The row behind it has not been asked for yet.
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  await h.leave();
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the row behind the save that was out is not sent from the page that was left');
  await h.comeBack();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']]);
});

test('coming back before the save that was out answers: the batch still ends whole, on the page the person is on', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  await h.leave(); await h.comeBack();
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']], 'what was left of the batch reports to the page that is on');
  assert.deepEqual(writes(kb), [BEEF]);
  await h.leave(); await h.comeBack();
  assert.deepEqual(h.outcomes(), [], 'seen on that page, the receipts leave with it as any others');
});

test('a batch cut by leaving the page leaves nothing for another sign-in', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  await h.leave();
  h.changeSession();
  release(json(kb.approve(BEEF))); await h.flush();
  await h.comeBack();
  assert.deepEqual(h.outcomes(), [], 'no receipt of the batch crosses into the next sign-in, the cut one included');
});

// ---- the second review of 04 ----------------------------------------------------------------------------------------

test('a receipt read that fails after the person moved on sends nothing from what they left, whether they searched or changed the language', async () => {
  for (const move of ['search', 'language']) {
    let release;
    const held = new Promise(resolve => release = resolve);
    const kb = knowledge(drafts(1, 2, 3));
    // What hangs is the read before the first save. Of that save, nothing was sent yet. It then fails.
    kb.interceptor = call => call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF) ? held : undefined;
    const h = await setup(kb);
    await h.mount();
    h.check(BEEF); h.check(BEANS);
    h.click('存为菜谱（2）'); await h.flush();
    assert.deepEqual(reads(kb), [BEEF], `${move}: the receipt read of the first save is out`);
    if (move === 'search') await h.search('醋'); else await h.mount('drafts', 'en');
    release(json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503)); await h.flush();
    assert.deepEqual(writes(kb), [], `${move}: a read that fails sends nothing from the page or the list that was left`);
    assert.deepEqual(h.outcomes(), [[BEEF, 'skipped'], [BEANS, 'skipped']], `${move}: both say they were not sent`);
    assert.equal(kb.candidates.get(BEEF)?.status ?? 'needs_review', 'needs_review');
    assert.equal(kb.candidates.get(BEANS)?.status ?? 'needs_review', 'needs_review');
  }
});

test('after another search ends a batch, the list that is on can still save: its button is not left grey', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  await h.search('醋');                     // the search leaves only the third dish on the page
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the row behind the save that was out is not sent from the list that was left');
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']]);
  h.check(EGG);
  const button = h.all('button').find(node => node.textContent === '存为菜谱（1）');
  assert.equal(button.disabled, false, 'the batch that was ended released the controls of the list that is on');
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, EGG], 'the next batch saves on the list that is on');
});

test('after another search ends a batch, the retry of the row that was refused as it ended is not left grey either', async () => {
  let release, first = true;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && first ? (first = false, held) : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  await h.search('醋');                     // the search leaves only the third dish on the page
  release(json({ error: { code: 'FORBIDDEN', message: 'refused' } }, 403)); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed'], [BEANS, 'skipped']]);
  const retry = h.item(BEEF).querySelector('button');
  assert.equal(retry.textContent, '重试');
  assert.equal(retry.disabled, false, 'the batch that was ended released the retry of the row it refused, as it released the save button');
  h.click('重试'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']], 'and that retry saves the row on the list that is on');
});

test('a receipt that says a batch did not send a dish does not hide the single save of that dish made afterwards', async () => {
  let phase = 'batch', release, lost = true;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => {
    if (call.init.method !== 'POST') return undefined;
    if (phase === 'batch' && call.path.endsWith(BEEF + '/review')) return held;
    // The single save lands once; only its first answer is lost, and the same request then gets its receipt.
    if (phase === 'single' && call.path.endsWith(BEANS + '/review') && lost) { lost = false; kb.approve(BEANS); return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); }
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  h.click('取消选择');                     // the second dish is taken back while the first is still being written
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']]);
  // Saved on its own afterwards: it lands, and only its answer is lost.
  phase = 'single';
  await h.open(BEANS);
  h.click('存为菜谱'); await h.flush();
  const entry = () => h.el.querySelector('.kb-inbox-recovery');
  assert.match(entry()?.textContent ?? '', /保存结果尚未确认/, 'the single save has its own entry: the batch’s "not sent" receipt does not stand in for it');
  assert.deepEqual(entry().querySelectorAll('button').map(node => node.textContent), ['确认或重试原请求']);
  assert.match(h.item(BEANS).textContent, /没有发送/, 'what the batch did, or did not do, is still said');
  const sent = kb.calls.filter(call => call.init.method === 'POST' && call.path.endsWith(BEANS + '/review'));
  h.click('确认或重试原请求'); await h.flush();
  const again = kb.calls.filter(call => call.init.method === 'POST' && call.path.endsWith(BEANS + '/review'));
  assert.equal(location.hash, pinned(recipeId(2), 1), 'the way on confirms the save on its own receipt');
  assert.equal(again.length, sent.length + 1);
  assert.equal(new Headers(sent[0].init.headers).get('Idempotency-Key'), new Headers(again.at(-1).init.headers).get('Idempotency-Key'), 'replayed under the key of its first attempt, so it lands no second time');
  assert.equal(kb.candidates.get(BEANS).recipeId, recipeId(2));
});

test('a single save that answers after the language changed shows its receipt on the page that is on', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  await h.open(BEEF);
  h.click('存为菜谱');
  await h.mount('drafts', 'en');            // the language is changed while the save is out
  release(json(kb.approve(BEEF, undefined, false, { recipeVersion: 1, effectiveRecipeVersion: 2 }))); await h.flush();
  assert.equal(location.hash, '#/admin/knowledge/drafts', 'the answer does not take the person away from the page they are on');
  const line = h.el.querySelectorAll('.kb-full-video')[0]?.parentNode;
  assert.match(line.textContent, /Saved as a recipe · Source v1, organized v2Open this version/, 'the page that is on shows the receipt of the save that owns it');
  assert.equal(line.querySelector('a').getAttribute('href'), pinned(recipeId(1), 2));
});

test('a single save that answers after the language changed, with a receipt naming no usable version, leaves its entry on the page that is on', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  await h.open(BEEF);
  h.click('存为菜谱');
  await h.mount('drafts', 'en');            // the language is changed while the save is out
  release(json(kb.approve(BEEF, undefined, false, { recipeVersion: 3, effectiveRecipeVersion: 2 }))); await h.flush();
  assert.equal(location.hash, '#/admin/knowledge/drafts', 'nothing is opened for a receipt that names no usable version');
  const entry = () => h.el.querySelector('.kb-inbox-recovery');
  assert.match(entry()?.textContent ?? '', /The receipt names no usable version/, 'the page that is on shows the entry of the save that owns it, as it does a usable receipt');
  assert.deepEqual(entry()?.querySelectorAll('button').map(node => node.textContent), ['Read this receipt again'], 'with its one way on');
});

test('a batch save that landed on a receipt naming no usable version leaves its row unconfirmed: not to be chosen again, its way on is the receipt', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? (kb.approve(BEEF), json({ ...kb.candidates.get(BEEF), recipeVersion: 3, effectiveRecipeVersion: 2 })) : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS); h.check(EGG);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed'], [BEANS, 'saved'], [EGG, 'saved']]);
  assert.match(h.row(BEEF).textContent, /尚未确认/);
  assert.equal(h.box(BEEF).disabled, true, 'the row whose save landed unconfirmed cannot be checked into a later batch, as a lost answer cannot');
  h.click('取消选择');
  h.click(h.all('button').find(node => /^全选当前显示的/.test(node.textContent)).textContent);
  assert.equal(h.box(BEEF).checked, false, '"select all" leaves it out as well');
  h.click('重试'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'already'], [BEANS, 'saved'], [EGG, 'saved']], 'its retry reads the receipt first, which settles it');
  assert.equal(writes(kb).length, 3, 'nothing is sent twice');
});

test('a receipt read that answers with another candidate keeps the entry of the single save, and the list as it is', async () => {
  let stage = 'land';
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review')) { kb.approve(BEEF); return json({ ...kb.candidates.get(BEEF), recipeVersion: 3, effectiveRecipeVersion: 2 }); }
    // A well-formed receipt, of another candidate: nothing in its shape says it is wrong.
    if (stage === 'foreign' && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ ...kb.candidates.get(BEEF), id: BEANS });
  };
  const h = await setup(kb);
  await h.mount();
  const address = location.hash, lists = () => kb.calls.filter(call => call.path === '/favorites/items').length;
  await h.open(BEEF);
  h.click('存为菜谱'); await h.flush();
  const entry = () => h.el.querySelector('.kb-inbox-recovery');
  assert.match(entry().textContent, /回执没有可用的版本号/);
  const before = lists();
  stage = 'foreign';
  h.click('重新读取这条回执'); await h.flush();
  assert.match(entry()?.textContent ?? '', /回执没有可用的版本号/, 'an answer that is not this candidate’s receipt settles nothing: the entry stays');
  assert.deepEqual(entry().querySelectorAll('button').map(node => node.textContent), ['重新读取这条回执']);
  assert.equal(lists(), before, 'the list is not read again, so the entry does not go with the row');
  assert.equal(location.hash, address);
  assert.deepEqual(writes(kb), [BEEF]);
});

test('a keyboard that started a batch and was then moved elsewhere is not pulled back when the batch ends', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  const button = h.all('button').find(node => node.textContent === '存为菜谱（2）');
  document.activeElement = button;             // pressed with the keyboard
  button.click(); await h.flush();
  const search = h.all('input').find(node => node.getAttribute('type') !== 'checkbox');
  document.activeElement = search;             // while the saves are out, the person goes to the search
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']]);
  assert.equal(document.activeElement, search, 'the keyboard stays where the person put it');
});

test('a receipt read that is still out at a session change sends nothing under either sign-in and leaves no receipt behind', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEANS) ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  h.changeSession();                      // the person signs out and opens another link
  release(waitingDish()); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the rest is never sent under either sign-in');
  await h.mount('drafts', 'en');
  assert.equal(h.el.querySelector('.kb-batch-receipts'), null, 'the next sign-in sees no receipt from the old one, not even one that was not sent');
  assert.equal(kb.candidates.get(BEANS)?.status ?? 'needs_review', 'needs_review');
});

test('an earlier single save that answers after a batch started reports in place, and does not take the person away from that batch', async () => {
  for (const [when, beansOut] of [['while the batch is still saving', true], ['after the batch finished', false]]) {
    let releaseSingle, releaseBeans;
    const single = new Promise(resolve => releaseSingle = resolve), beans = new Promise(resolve => releaseBeans = resolve);
    const kb = knowledge(drafts(1, 2, 3, 4));
    kb.interceptor = call => {
      if (call.init.method !== 'POST') return;
      if (call.path.endsWith(BEEF + '/review')) return single;
      if (beansOut && call.path.endsWith(BEANS + '/review')) return beans;
    };
    const h = await setup(kb);
    await h.mount();
    const address = location.hash;
    await h.open(BEEF);
    h.click('存为菜谱');                   // the single save of the first dish is still out
    h.check(BEANS); h.check(EGG);
    h.click('存为菜谱（2）'); await h.flush();   // a newer batch starts meanwhile
    releaseSingle(json(kb.approve(BEEF, undefined, false, { recipeVersion: 1, effectiveRecipeVersion: 2 }))); await h.flush();
    assert.equal(location.hash, address, `${when}: the page stays on the list`);
    const line = h.el.querySelector('.kb-full-video').parentNode;
    assert.match(line.textContent, /已存为菜谱 · 原文第 1 版，整理后第 2 版打开这一版/, `${when}: the same receipt line as a batch, where the person is`);
    assert.equal(line.querySelector('a').getAttribute('href'), pinned(recipeId(1), 2));
    assert.equal(h.row(BEEF).querySelector('a').getAttribute('href'), pinned(recipeId(1), 2), `${when}: the row says it is saved, where it sits`);
    assert.equal(h.box(BEEF).disabled, true);
    if (beansOut) { releaseBeans(json(kb.approve(BEANS))); await h.flush(); }
    assert.deepEqual(writes(kb), [BEEF, BEANS, EGG], `${when}: the batch is not cut short`);
    assert.deepEqual(h.outcomes(), [[BEANS, 'saved'], [EGG, 'saved']], `${when}: the single save has its own line, not a place in the batch`);
  }
});

test('a row whose save is unconfirmed cannot be checked into a later batch; its receipt is the only way on', async () => {
  const kb = knowledge(drafts(1, 2, 3, 4));
  // The second dish reaches the base, and only its answer disappears.
  kb.interceptor = call => { if (call.init.method === 'POST' && call.path.endsWith(BEANS + '/review')) { kb.approve(BEANS); return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); } };
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'unknown']]);
  assert.equal(h.box(BEANS).disabled, true, 'an unconfirmed row cannot be checked, as one already saved cannot');
  assert.throws(() => h.check(BEANS), /can be changed/);
  // A change that reaches the box anyway changes nothing: "select all" and the queue go by the same rule.
  const box = h.box(BEANS); box.checked = true; box.dispatchEvent({ type: 'change' });
  assert.match(h.el.textContent, /已选 1 条/, 'only the dish the batch never reached is still selected');
  h.click('全选当前显示的 2 条');           // the third and the fourth dish, not the unconfirmed one
  assert.match(h.el.textContent, /已选 2 条/);
  assert.equal(h.box(BEANS).checked, false);
  h.click('存为菜谱（2）'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG, NOODLES], 'the unconfirmed save is not replayed inside another batch');
  assert.deepEqual(h.outcomes(), [[BEANS, 'unknown'], [EGG, 'saved'], [NOODLES, 'saved']]);
  // Its own receipt reads it back, and writes nothing twice.
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEANS, 'saved'], [EGG, 'saved'], [NOODLES, 'saved']]);
  assert.deepEqual(writes(kb), [BEEF, BEANS, EGG, NOODLES]);
  assert.equal(kb.candidates.get(BEANS).status, 'approved');
});

test('a single save that landed but answered with no usable version keeps a way to read that receipt, across a list read', async () => {
  let stage = 'list';
  const unusable = { recipeVersion: 3, effectiveRecipeVersion: 2 };     // organized before its source: never a version to open
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review')) { kb.approve(BEEF); return json({ ...kb.candidates.get(BEEF), ...unusable }); }
    if (stage === 'unreadable' && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ ...kb.candidates.get(BEEF), ...unusable });
  };
  const h = await setup(kb);
  await h.mount();
  const address = location.hash;
  await h.open(BEEF);
  h.click('存为菜谱'); await h.flush();
  stage = 'unreadable';
  const entry = () => h.el.querySelector('.kb-inbox-recovery');
  assert.match(entry().textContent, /回执没有可用的版本号，未打开任何版本。/, 'the page says what is wrong with the receipt');
  assert.doesNotMatch(entry().textContent, /未能完成操作，请重试。|重试/, 'not a generic failure, and no retry that only rereads the list');
  assert.deepEqual(entry().querySelectorAll('button').map(node => node.textContent), ['重新读取这条回执'], 'one way on: read this receipt');
  assert.equal(location.hash, address, 'nothing is opened from a receipt that names no usable version');
  // Reading it again while it is still unusable keeps the entry: the way on is not spent by using it.
  h.click('重新读取这条回执'); await h.flush();
  assert.match(entry().textContent, /回执没有可用的版本号/);
  assert.deepEqual(entry().querySelectorAll('button').map(node => node.textContent), ['重新读取这条回执']);
  assert.deepEqual(writes(kb), [BEEF], 'reading a receipt sends nothing');
  // The dish left the list, as anything saved does. The entry stays with it.
  await h.search('');
  assert.equal(h.row(BEEF), null, 'what was saved is no longer to organize');
  assert.ok(entry(), 'the way on outlives the list it was on');
  stage = 'ready';                        // the receipt can be read as v1, the version that save made usable
  h.click('重新读取这条回执'); await h.flush();
  assert.equal(location.hash, pinned(recipeId(1), 1), 'the read opens the version its receipt names, as a fixed version');
  assert.equal(h.el.querySelector('.kb-inbox-recovery'), null, 'nothing is left to recover');
  assert.deepEqual(writes(kb), [BEEF], 'the save is not sent twice');
  assert.equal(kb.calls.some(call => /^\/recipes\/[^/]+$/.test(call.path)), false, 'nothing asked which version is current');
});

test('a dish with only its card text is refused for that reason in each language; it did not change, and it stays a row to organize', async () => {
  for (const [lang, said, retry, notSaved, changed, saveOne, saveMany] of [
    ['zh', '这条做法只有卡片文字。先核对作品正文或字幕，才能存为菜谱。', '重试', '没有存上', '已变更', '存为菜谱', '存为菜谱（2）'],
    ['en', 'This dish has only its card text. Check the original post or its subtitles before saving it as a recipe.', 'Retry', 'Not saved', 'Changed', 'Save as recipe', 'Save as recipes (2)'],
    ['uk', 'Ця страва має лише текст картки. Перевірте допис або субтитри, перш ніж зберегти її як рецепт.', 'Повторити', 'Не збережено', 'Змінено', 'Зберегти як рецепт', 'Зберегти як рецепти (2)'],
  ]) {
    let left = 2;
    const kb = knowledge(drafts(1, 2, 3));
    // The knowledge base refuses it as 05 does: the words are Chinese only, so the list has its own. Once from a batch,
    // once from the single save of another such dish.
    const cardOnly = [BEANS, EGG];
    kb.interceptor = call => call.init.method === 'POST' && cardOnly.some(id => call.path.endsWith(id + '/review')) && left-- > 0
      ? json({ error: { code: 'ORIGINAL_POST_REQUIRED', message: '必须先核对作品正文或字幕，卡片文字不能直接批准成菜谱。' } }, 409) : undefined;
    const h = await setup(kb);
    await h.mount('drafts', lang);
    h.check(BEEF); h.check(BEANS);
    h.click(saveMany); await h.flush();
    assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'failed']], `${lang}: refused, which is not a conflict`);
    assert.ok(h.item(BEANS).textContent.includes(said), `${lang}: the receipt says what this dish needs`);
    assert.equal(h.item(BEANS).textContent.includes(changed), false, `${lang}: the dish did not change`);
    assert.deepEqual(h.item(BEANS).querySelectorAll('button').map(node => node.textContent), [retry], `${lang}: it keeps a way to try again once its original post is verified`);
    assert.ok(h.row(BEANS).textContent.includes(notSaved), `${lang}: the row says it where it sits`);
    assert.equal(h.box(BEANS).disabled, false, `${lang}: not locked, as a row read from a replaced version is`);
    assert.equal(kb.candidates.get(BEANS).status, 'needs_review', `${lang}: the search still shows this very candidate`);
    // The single save says the same, and does not lock the row either.
    await h.open(EGG);
    h.click(saveOne); await h.flush();
    const notice = h.el.querySelector('.kb-inbox-recovery');
    assert.ok(notice.textContent.includes(said), `${lang}: the single save says what this dish needs`);
    assert.equal(notice.textContent.includes(changed), false, `${lang}: the single save does not call it changed either`);
    assert.deepEqual(notice.querySelectorAll('button').map(node => node.textContent), [retry], `${lang}: and no promise that sending again would help`);
    assert.equal(h.box(EGG).disabled, false, `${lang}: its row is not locked`);
    assert.equal(h.row(EGG).textContent.includes(changed), false, `${lang}: nor does its row say it changed`);
    assert.equal(kb.candidates.get(EGG).status, 'needs_review');
    assert.equal(writes(kb).length, 3, `${lang}: each refusal was one request`);
  }
});

test('a save that landed and lost its answer opens its own effective version after the same source got a newer version', async () => {
  // v1 is the source text; this save organizes it into v2, and only its answer is lost. Then the same source gets a new version.
  for (const [path, start, opened] of [
    ['the single save', async h => { await h.open(BEEF); h.click('存为菜谱'); }, h => location.hash],
    ['a batch', async h => { h.check(BEEF); h.click('存为菜谱（1）'); }, h => h.item(BEEF).querySelector('a')?.getAttribute('href') ?? null],
  ]) {
    let lost = true;
    const kb = knowledge(versioned(1, 2, 3));
    kb.interceptor = call => {
      if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && lost) { lost = false; kb.approve(BEEF, undefined, true, { recipeVersion: 1, effectiveRecipeVersion: 2 }); return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); }
    };
    const h = await setup(kb);
    await h.mount();
    const address = location.hash;
    await start(h); await h.flush();
    assert.deepEqual(writes(kb), [BEEF], `${path}: sent once, and it landed`);
    assert.match(h.el.textContent, /保存结果尚未确认/, `${path}: nothing is claimed while the answer is out`);
    assert.equal(opened(h), path === 'the single save' ? address : null, `${path}: nothing is opened from an unconfirmed save`);
    const newer = candidateId(101);
    kb.supersede(BEEF, digestOf(9));      // the same source gets a new version, as another candidate
    h.click('确认或重试原请求'); await h.flush();
    assert.equal(opened(h), pinned(recipeId(1), 2), `${path}: the effective version of that save, as a fixed version`);
    // The single save replays its own keyed request and gets its first receipt back; a batch only reads that receipt.
    assert.deepEqual(writes(kb), path === 'the single save' ? [BEEF, BEEF] : [BEEF], `${path}: nothing is written twice, and the newer version is not written by that receipt`);
    assert.equal(kb.latest.get(BEEF).id, newer, `${path}: the newer version is the one the base holds now`);
    assert.equal(kb.candidates.get(BEEF).recipeId, recipeId(1));
    assert.equal(kb.candidates.get(newer).status, 'needs_review', `${path}: the newer version is not what that receipt saved`);
    assert.equal(kb.calls.some(call => /^\/recipes\/[^/]+$/.test(call.path)), false, `${path}: nothing asked which version is current`);
    if (path === 'a batch') assert.match(h.item(BEEF).textContent, /原文第 1 版，整理后第 2 版/, 'both versions stay beside the receipt');
  }
});

test('the selection styles stay inside the knowledge scope and keep a touch-sized target', async () => {
  const css = await readFile(join(here, '../src/pages/admin/knowledge/catalog-table.css'), 'utf8');
  const start = css.indexOf('/* Batch selection');
  assert(start >= 0, 'the batch styles are declared with the catalog table');
  const rules = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, '');
  // Split a selector list on its own commas, not on those inside :is().
  const parts = selector => { const list = []; let depth = 0, last = 0; for (let i = 0; i < selector.length; i++) { if (selector[i] === '(') depth++; else if (selector[i] === ')') depth--; else if (selector[i] === ',' && !depth) { list.push(selector.slice(last, i)); last = i + 1; } } return [...list, selector.slice(last)]; };
  for (const rule of rules.split('}')) {
    const selector = rule.split('{')[0].trim();
    if (!selector || selector.startsWith('@')) continue;
    for (const part of parts(selector)) assert.match(part.trim(), /^\.kb\b/, `${part.trim()} only matches inside .kb`);
  }
  assert.match(rules, /\.kb-batch-pick\{[^}]*min-width:44px[^}]*min-height:44px/, 'the checkbox has a 44px target');
  assert.match(rules, /\.kb-batch-bar :is\(button\)\{[^}]*min-height:44px/, 'the bar buttons have a 44px target');
  assert.match(rules, /\.kb-batch-receipts a\{[^}]*min-height:44px/, 'the links in a receipt have a 44px target, like its buttons');
  assert.match(rules, /\.kb a\.kb-catalog-badge::before\{[^}]*height:44px/, 'the row status keeps its size and still gives a finger 44px');
  assert.match(rules, /@media\(max-width:700px\)\{[\s\S]*\.kb-batch-pick\{margin-left:-8px/, 'narrow screens get their own spacing');
});

// ---- the third review of 04 ----------------------------------------------------------------------------------------
// One candidate, one reading of what it is now, wherever its row sits: what became of it in this sign-in is kept for every
// list, the write that is not confirmed owns the way on, and a retry reads before it sends.

const unavailable = () => json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503);
const keys = kb => kb.calls.filter(call => call.init.method === 'POST').map(call => new Headers(call.init.headers).get('Idempotency-Key'));

test('a single save that lost its answer owns the way on over an earlier refusal of the same dish in a batch, and its row is not a dish to organize', async () => {
  let phase = 'batch', lost = true;
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => {
    if (call.init.method !== 'POST') return undefined;
    // The batch's write of the first dish is refused outright: nothing of it landed.
    if (phase === 'batch' && call.path.endsWith(BEEF + '/review')) return json({ error: { code: 'FORBIDDEN', message: 'refused' } }, 403);
    // Saved on its own afterwards: it lands, and only its answer is lost.
    if (phase === 'single' && call.path.endsWith(BEEF + '/review') && lost) { lost = false; kb.approve(BEEF); return unavailable(); }
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']]);
  phase = 'single';
  await h.open(BEEF);
  h.click('存为菜谱'); await h.flush();
  const entry = () => h.el.querySelector('.kb-inbox-recovery');
  assert.match(entry()?.textContent ?? '', /保存结果尚未确认/, 'the write that is not confirmed now is the single one, and it has its own entry');
  assert.deepEqual(entry().querySelectorAll('button').map(node => node.textContent), ['确认或重试原请求']);
  assert.equal(h.item(BEEF).querySelectorAll('button').length, 0, 'the refused batch receipt says what became of it, and no longer offers a way on for a dish whose later save is the one not confirmed');
  assert.equal(h.box(BEEF).disabled, true, 'its row cannot be checked into a batch while its save is not confirmed');
  h.click('取消选择');
  h.click(h.all('button').find(node => /^全选当前显示的/.test(node.textContent)).textContent);
  assert.equal(h.box(BEEF).checked, false, '"select all" leaves it out');
  const sent = keys(kb);
  h.click('确认或重试原请求'); await h.flush();
  assert.equal(location.hash, pinned(recipeId(1), 1), 'its own entry confirms it on its own receipt');
  assert.equal(keys(kb).length, sent.length + 1);
  assert.equal(keys(kb).at(-1), sent.at(-1), 'replayed under the key of its first attempt, so it lands no second time');
  assert.equal(kb.candidates.get(BEEF).recipeId, recipeId(1));
});

test('a single save that lost its answer keeps its row out of the next batch on either list, with no batch receipt of that dish at all', async () => {
  for (const rest of ['drafts', '']) {
    let lost = true;
    const kb = knowledge(drafts(1, 2, 3, 4));
    // The answer is lost, and the service's own receipt does not say the dish became a recipe: nothing of it is confirmed.
    kb.interceptor = call => { if (call.init.method === 'POST' && call.path.endsWith(BEANS + '/review') && lost) { lost = false; return unavailable(); } };
    const h = await setup(kb);
    await h.mount(rest);
    await h.open(BEANS);
    h.click('存为菜谱'); await h.flush();
    assert.equal(h.box(BEANS).disabled, true, `${rest}: a dish whose single save is not confirmed cannot be checked, as one whose batch save is not`);
    assert.match(h.row(BEANS).textContent, /尚未确认/, `${rest}: the row says so where it sits`);
    assert.ok(h.el.querySelector('.kb-inbox-recovery'), `${rest}: and its entry is below the list`);
    assert.match(h.row(BEANS).textContent, /尚未确认/, `${rest}: the row says so where it sits`);
    h.check(BEEF);
    h.click(h.all('button').find(node => /^全选当前显示的/.test(node.textContent)).textContent);
    assert.equal(h.box(BEANS).checked, false, `${rest}: "select all" leaves it out`);
    h.click('存为菜谱（3）'); await h.flush();
    assert.deepEqual(writes(kb), [BEANS, BEEF, EGG, NOODLES], `${rest}: the unconfirmed save is not sent again inside another batch`);
    h.click('确认或重试原请求'); await h.flush();
    assert.equal(kb.candidates.get(BEANS).recipeId, recipeId(2), `${rest}: its own entry is what lands it`);
    const again = kb.calls.filter(call => call.init.method === 'POST' && call.path.endsWith(BEANS + '/review')).map(call => new Headers(call.init.headers).get('Idempotency-Key'));
    assert.equal(again.length, 2);
    assert.equal(again[0], again[1], `${rest}: replayed under the key of its first attempt, so it lands no second time`);
  }
});

test('a single save that lands after the language changed keeps its row saved on the list that is on, through the next batch', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  await h.open(BEEF);
  h.click('存为菜谱');
  await h.mount('drafts', 'en');            // the language is changed while the save is out, and the new list loads the dish
  release(json(kb.approve(BEEF, undefined, false, { recipeVersion: 1, effectiveRecipeVersion: 2 }))); await h.flush();
  const line = h.el.querySelectorAll('.kb-full-video')[0]?.parentNode;
  assert.match(line.textContent, /Saved as a recipe · Source v1, organized v2Open this version/);
  assert.equal(h.box(BEEF).disabled, true, 'what became of the dish is kept for the list that is on: its row is not a dish to organize');
  assert.match(h.row(BEEF).textContent, /Saved as a recipe/);
  h.check(BEANS);
  h.click('Save as recipes (1)'); await h.flush();   // the next batch replaces the finished receipts
  assert.deepEqual(h.outcomes(), [[BEANS, 'saved']]);
  assert.equal(h.box(BEEF).disabled, true, 'replacing the receipts does not open a saved row again');
  assert.deepEqual(writes(kb), [BEEF, BEANS], 'the saved dish is not sent again');
});

test('a batch save that lands after the language changed keeps its row saved on the list that is on, through the next batch', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  await h.mount('drafts', 'en');
  assert.equal(h.box(BEEF).disabled, true, 'the list that is on knows the dish is out of the batch');
  release(json(kb.approve(BEEF))); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved']]);
  assert.equal(h.box(BEEF).disabled, true, 'and that it is saved');
  h.check(BEANS);
  h.click('Save as recipes (1)'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEANS, 'saved']], 'the next batch replaces the finished receipt of the one before');
  assert.equal(h.box(BEEF).disabled, true, 'which does not open the saved row again');
  assert.deepEqual(writes(kb), [BEEF, BEANS]);
});

test('the retry of a batch receipt that landed without a usable version only reads: a receipt read that fails sends nothing', async () => {
  let unreadable = false;
  const kb = knowledge(drafts(1, 2));
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review')) { kb.approve(BEEF); return json({ ...kb.candidates.get(BEEF), recipeVersion: 3, effectiveRecipeVersion: 2 }); }
    if (unreadable && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return unavailable();
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']]);
  unreadable = true;
  h.click('重试'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'a write that landed is never sent again from a retry that could not read its receipt');
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']], 'the receipt stays, as unconfirmed');
  assert.match(h.item(BEEF).textContent, /尚未确认/);
  assert.match(h.item(BEEF).textContent, /回执没有可用的版本号，未打开任何版本。未能完成操作，请重试。/, 'and says, on its own line, that the read did not go through');
  assert.equal(h.box(BEEF).disabled, true);
  const retry = h.item(BEEF).querySelector('button');
  assert.equal(retry.disabled, false, 'its way on is not spent, and not left grey');
  unreadable = false;
  h.click('重试'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'already']], 'read again with nothing in the way, the receipt settles it');
  assert.deepEqual(writes(kb), [BEEF], 'and the save is not sent a second time');
});

test('a lost batch save whose receipt cannot be read on its retry sends nothing: it waits for a readable receipt, whatever refused the read', async () => {
  let lost = true, refused = false;
  const kb = knowledge(drafts(1, 2));
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && lost) { lost = false; kb.approve(BEEF); return unavailable(); }
    if (refused && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ error: { code: 'FORBIDDEN', message: 'refused' } }, 403);
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']]);
  refused = true;
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'the retained request is replayed only once the receipt says the dish is still to organize');
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']], 'until then nothing is settled');
  assert.equal(h.box(BEEF).disabled, true);
  refused = false;
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved']], 'a readable receipt settles it without a second landing');
  assert.deepEqual(writes(kb), [BEEF]);
});

test('a lost batch save whose receipt read answers 404 on its retry is not called changed: nothing is sent, the receipt and its way on stay, and the next readable receipt settles it', async () => {
  let lost = true, gone;
  const kb = knowledge(drafts(1, 2));
  kb.interceptor = call => {
    // It reached the base and landed: the source text is version 1, and what this save made usable is version 2. Only its
    // answer is lost.
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && lost) { lost = false; kb.approve(BEEF, recipeId(1), true, { recipeVersion: 1, effectiveRecipeVersion: 2 }); return unavailable(); }
    // The service's own word for a candidate that is not there, and a gateway's for anything it did not find. Neither says
    // what became of the write that was sent: the service keeps a candidate readable once a newer version of its dish exists.
    if (gone && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ error: { code: gone, message: '没有这条候选。' } }, 404);
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']]);
  for (const code of ['CANDIDATE_NOT_FOUND', 'not_found']) {
    gone = code;
    h.click('确认或重试原请求'); await h.flush();
    assert.deepEqual(writes(kb), [BEEF], `${code}: a 404 of the receipt read sends nothing`);
    assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']], `${code}: one 404 proves nothing of the write that was sent, so nothing is settled and the row stays unconfirmed`);
    assert.match(h.item(BEEF).textContent, /尚未确认/);
    assert.equal(h.box(BEEF).disabled, true);
    const retry = h.item(BEEF).querySelector('button');
    assert.equal(retry.textContent, '确认或重试原请求', 'its way on is still there');
    assert.equal(retry.disabled, false, 'and not spent, nor left grey');
  }
  gone = undefined;
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved']], 'a receipt that can be read says what became of that save, and nothing is sent again');
  assert.deepEqual(writes(kb), [BEEF]);
  assert.equal(h.item(BEEF).querySelector('a').getAttribute('href'), pinned(recipeId(1), 2), 'and opens the version that save made');
});

test('a lost batch save that never reached the base, whose receipt read answers 404 on its retry: nothing is sent, and the retained request is kept whole for the read that says the dish is still to organize', async () => {
  let lost = true, gone = false;
  const kb = knowledge(drafts(1, 2));
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && lost) { lost = false; return unavailable(); }
    if (gone && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ error: { code: 'CANDIDATE_NOT_FOUND', message: '没有这条候选。' } }, 404);
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']]);
  const sent = () => kb.calls.filter(call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review'));
  assert.equal(sent().length, 1);
  gone = true;
  h.click('确认或重试原请求'); await h.flush();
  assert.equal(sent().length, 1, 'a 404 of the receipt read sends nothing');
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']], 'and settles nothing: the receipt stays unconfirmed, with its way on');
  assert.equal(h.item(BEEF).querySelector('button').disabled, false);
  gone = false;
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved']], 'the receipt says the dish is still to organize: the retained request goes out again, and lands');
  const again = sent();
  assert.equal(again.length, 2);
  assert.equal(new Headers(again[1].init.headers).get('Idempotency-Key'), new Headers(again[0].init.headers).get('Idempotency-Key'), 'under the key of its first attempt, so the 404 spent nothing of it');
  assert.equal(again[1].init.body, again[0].init.body, 'and as the body it was first sent with');
});

test('a batch whose first save loses its answer after the person left ends with a receipt for every row: that one unconfirmed, the rest not sent', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  await h.leave();
  release(unavailable()); await h.flush();  // it reached the base; only its answer is lost
  await h.comeBack();
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown'], [BEANS, 'skipped'], [EGG, 'skipped']], 'the batch ends whole where the person is told');
  assert.deepEqual(writes(kb), [BEEF]);
  h.changeSession();
  await h.leave(); await h.comeBack();
  assert.deepEqual(h.outcomes(), [], 'none of it crosses into another sign-in');
});

test('a batch whose first save loses its answer while the person stays leaves the rest selected, with no receipt for them', async () => {
  let release, lost = true;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && lost ? (lost = false, held) : undefined;
  const h = await setup(kb);
  await h.mount();
  for (const id of [BEEF, BEANS, EGG]) h.check(id);
  h.click('存为菜谱（3）'); await h.flush();
  release(unavailable()); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']], 'the list that is still on says nothing was decided about the rest');
  assert.match(h.el.textContent, /已选 2 条/, 'which stays selected for the next click');
  assert.equal(h.all('button').find(node => node.textContent === '存为菜谱（2）').disabled, false);
});

test('a batch cut by leaving the page is told once on the shared library too: its finished receipts then leave with that page', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') ? held : undefined;
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF); h.check(BEANS);
  h.click('存为菜谱（2）'); await h.flush();
  await h.leave();                          // left while the first save was out
  release(json(kb.approve(BEEF))); await h.flush();
  await h.mount('');                        // the shared library is where the person comes back
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'skipped']], 'the shared library says what was sent and what was not');
  await h.leave(); await h.mount('');
  assert.deepEqual(h.outcomes(), [], 'seen there, the receipts of finished saves leave with the page as any others');
});

test('a row kept as saved whose own receipt, read again, says the dish is back to organize can be saved again', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved']]);
  assert.equal(h.box(BEEF).disabled, true);
  // The dish is opened for organizing again in the service; its own receipt says so from now on.
  Object.assign(kb.candidates.get(BEEF), { status: 'needs_review', recipeId: undefined });
  await h.open(BEEF); await h.flush();
  assert.equal(h.box(BEEF).disabled, false, 'the row follows the receipt of its own candidate, not what an earlier save of this sign-in made of it');
  h.click('存为菜谱'); await h.flush();
  assert.equal(kb.candidates.get(BEEF).recipeId, recipeId(1));
  assert.equal(location.hash, pinned(recipeId(1), 1));
});

test('a single save that landed without a usable version owns the way on over an earlier refusal of the same dish in a batch', async () => {
  let phase = 'batch';
  const kb = knowledge(drafts(1, 2, 3));
  kb.interceptor = call => {
    if (call.init.method !== 'POST' || !call.path.endsWith(BEEF + '/review')) return undefined;
    if (phase === 'batch') return json({ error: { code: 'FORBIDDEN', message: 'refused' } }, 403);
    kb.approve(BEEF);
    return json({ ...kb.candidates.get(BEEF), recipeVersion: 3, effectiveRecipeVersion: 2 });
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']]);
  phase = 'single';
  await h.open(BEEF);
  h.click('存为菜谱'); await h.flush();
  const entry = () => h.el.querySelector('.kb-inbox-recovery');
  assert.match(entry()?.textContent ?? '', /回执没有可用的版本号/, 'the entry is the single save\'s, as its write is the one not confirmed');
  assert.deepEqual(entry().querySelectorAll('button').map(node => node.textContent), ['重新读取这条回执']);
  assert.equal(h.item(BEEF).querySelectorAll('button').length, 0, 'the refused batch receipt offers no way on of its own');
  assert.equal(h.box(BEEF).disabled, true, 'and the row is not a dish to organize');
  assert.deepEqual(writes(kb), [BEEF, BEEF]);
});

test('a receipt that is only read, saying its dish is still to organize, becomes one of a save that did not land: the row can be saved again', async () => {
  let stage = 'land';
  const kb = knowledge(drafts(1, 2));
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review')) return stage === 'land' ? (stage = 'read', kb.approve(BEEF), json({ ...kb.candidates.get(BEEF), recipeVersion: 3, effectiveRecipeVersion: 2 })) : json(kb.approve(BEEF));
    // The candidate's own receipt, read afterwards: the dish is waiting to be organized, and is no recipe.
    if (stage === 'read' && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) {
      stage = 'again';
      const own = kb.candidates.get(BEEF);
      Object.assign(own, { status: 'needs_review', recipeId: undefined, recipeVersion: undefined, effectiveRecipeVersion: undefined });
      return json(own);
    }
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']]);
  h.click('重试'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'that retry only read');
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']]);
  assert.match(h.item(BEEF).textContent, /没有存上：读回这条做法：它还不是菜谱/, 'said as what the receipt says: nothing of that save is there');
  assert.equal(h.box(BEEF).disabled, false, 'the row is a dish to organize again');
  assert.equal(h.item(BEEF).querySelector('button').textContent, '重试', 'and its receipt is retried as any save that did not land');
  h.click('重试'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved']], 'that retry is a new save, and it lands');
  assert.equal(writes(kb).length, 2);
  assert.notEqual(keys(kb)[0], keys(kb)[1], 'under a key of its own: the first write left nothing to replay');
});

test('a lost batch save whose receipt read answers with another candidate settles nothing and sends nothing', async () => {
  let lost = true, foreign = false;
  const kb = knowledge(drafts(1, 2));
  kb.interceptor = call => {
    if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review') && lost) { lost = false; kb.approve(BEEF); return unavailable(); }
    // A well-formed receipt, of another candidate: it does not say this dish is still to organize.
    if (foreign && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ ...kb.candidates.get(BEEF), id: BEANS });
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']]);
  foreign = true;
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'nothing is replayed on the word of another candidate\'s receipt');
  assert.deepEqual(h.outcomes(), [[BEEF, 'unknown']], 'and nothing is settled');
  assert.equal(h.box(BEEF).disabled, true);
  foreign = false;
  h.click('确认或重试原请求'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'saved']], 'this candidate\'s own receipt settles it without a second landing');
  assert.deepEqual(writes(kb), [BEEF]);
});

// Found in the eighth joint test, on the real page: the row of a dish someone else had decided meanwhile said nothing and
// could still be chosen, because a single save was no state of its row and its open preview did not follow a refusal.
test('a single save the service refuses, its candidate decided otherwise meanwhile: the open preview follows, and the row says it changed and is no dish to organize', async () => {
  const kb = knowledge(drafts(1, 2, 3));
  const h = await setup(kb);
  await h.mount();
  await h.open(BEANS);
  // Another person decides this candidate while its preview is open.
  kb.candidates.set(BEANS, { id: BEANS, status: 'rejected', recipe: { title: titles(2), ingredients: [], steps: [] } });
  h.click('存为菜谱'); await h.flush();
  assert.deepEqual(writes(kb), [BEANS], 'the save was sent once, and refused');
  assert.match(h.el.querySelector('.kb-inbox-recovery')?.textContent ?? '', /这条做法已有别的审核决定，没有再保存。/, 'the entry says why nothing was saved');
  assert.equal(h.box(BEANS).disabled, true, 'the row, read again, is no dish to organize: it cannot be chosen into a batch');
  assert.match(h.row(BEANS).textContent, /已变更/, 'and it says so where it sits');
  assert.equal(h.box(BEEF).disabled, false, 'the rows behind it are as before');
});

// Found in the fourth review, on the page's real entry with synthesized answers: the retry that only reads, of a batch save
// that landed without a usable version, spent the way on when the read said nothing of this dish. Another candidate's answer
// left the receipt "checking" for good, with no button left; a 404 closed it as a conflict, as if the dish had changed.
const landedWithoutVersion = kb => call => {
  if (call.init.method === 'POST' && call.path.endsWith(BEEF + '/review')) { kb.approve(BEEF); return json({ ...kb.candidates.get(BEEF), recipeVersion: 3, effectiveRecipeVersion: 2 }); }
};
test('the retry of a batch receipt that landed without a usable version keeps its way on when the read answers with another candidate', async () => {
  let foreign = false;
  const kb = knowledge(drafts(1, 2));
  const landed = landedWithoutVersion(kb);
  kb.interceptor = call => {
    const first = landed(call); if (first) return first;
    // A well-formed receipt, of another candidate: it says nothing of this dish, whose write landed.
    if (foreign && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ ...kb.candidates.get(BEEF), id: BEANS });
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']]);
  foreign = true;
  h.click('重试'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'a write that landed is never sent again on the word of another candidate\'s receipt');
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']], 'nothing is settled and nothing is left checking: the receipt stays, as unconfirmed');
  assert.match(h.item(BEEF).textContent, /尚未确认/);
  const retry = h.item(BEEF).querySelector('button');
  assert(retry, 'its way on is still there');
  assert.equal(retry.disabled, false, 'and not left grey');
  assert.equal(h.box(BEEF).disabled, true);
  foreign = false;
  h.click('重试'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'already']], 'read again, this candidate\'s own receipt names the version to open, and settles it');
  assert.deepEqual(writes(kb), [BEEF], 'with no write beyond the first');
});
test('the retry of a batch receipt that landed without a usable version keeps its way on when the read answers 404, and calls nothing changed', async () => {
  let gone = false;
  const kb = knowledge(drafts(1, 2));
  const landed = landedWithoutVersion(kb);
  kb.interceptor = call => {
    const first = landed(call); if (first) return first;
    if (gone && call.init.method !== 'POST' && call.path.endsWith('/favorites/candidates/' + BEEF)) return json({ error: { code: 'NOT_FOUND', message: '没有这条候选。' } }, 404);
  };
  const h = await setup(kb);
  await h.mount();
  h.check(BEEF);
  h.click('存为菜谱（1）'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']]);
  gone = true;
  h.click('重试'); await h.flush();
  assert.deepEqual(writes(kb), [BEEF], 'a write that landed is never sent again after a read that found nothing');
  assert.deepEqual(h.outcomes(), [[BEEF, 'failed']], 'a read that came back with no receipt settled nothing: the dish is not called changed, and the receipt stays, as unconfirmed');
  assert.match(h.item(BEEF).textContent, /尚未确认/);
  assert.match(h.item(BEEF).textContent, /回执没有可用的版本号，未打开任何版本。/, 'and it still says why nothing was opened');
  const retry = h.item(BEEF).querySelector('button');
  assert(retry, 'its way on is still there');
  assert.equal(retry.disabled, false, 'and not left grey');
  gone = false;
  h.click('重试'); await h.flush();
  assert.deepEqual(h.outcomes(), [[BEEF, 'already']], 'read again with the candidate there, the receipt names the version to open, and settles it');
  assert.deepEqual(writes(kb), [BEEF], 'with no write beyond the first');
});
// Found in the fourth review, on the page's real entry with synthesized answers: two single saves that answered after the
// person had searched both dishes away each had a receipt to show, and the second took the first one's place.
test('two single saves that answer late, after the person moved on, each keep their own receipt in place until the page is left', async () => {
  const held = new Set([BEEF, BEANS]), release = new Map();
  const kb = knowledge(drafts(1, 2, 3));
  // Both writes are held by the service until the person has moved on to another search.
  kb.interceptor = call => {
    const review = call.init.method === 'POST' && /^\/favorites\/candidates\/([^/]+)\/review$/.exec(call.path);
    return review && held.has(review[1]) ? new Promise(resolve => release.set(review[1], resolve)) : undefined;
  };
  const h = await setup(kb);
  await h.mount();
  const address = location.hash;
  // The save button of one row's own preview: the first preview's is grey while its save is out.
  const saveFrom = async id => { await h.open(id); const panel = h.all(`[id="candidate-${id}"]`)[0]; assert(panel, `the preview of ${id}`); const control = [...panel.querySelectorAll('button')].find(node => node.textContent === '存为菜谱'); assert(control, `the save button of ${id}`); assert.equal(control.disabled, false, `the save button of ${id} is enabled`); control.click(); await h.flush(); };
  await saveFrom(BEEF); await saveFrom(BEANS);
  await h.search('醋');                     // the person moves on before either answer arrives: both dishes leave the list
  const link = id => h.all('a').find(node => node.getAttribute('data-key') === 'open:' + id);
  release.get(BEEF)(json(kb.approve(BEEF, undefined, false, { recipeVersion: 1, effectiveRecipeVersion: 2 }))); await h.flush();
  assert(link(BEEF), 'the first answer has its receipt where the person is');
  assert.equal(link(BEEF).getAttribute('href'), pinned(recipeId(1), 2));
  assert.match(link(BEEF).parentNode.textContent, /已存为菜谱 · 原文第 1 版，整理后第 2 版打开这一版/);
  release.get(BEANS)(json(kb.approve(BEANS, undefined, false, { recipeVersion: 1, effectiveRecipeVersion: 3 }))); await h.flush();
  assert.equal(location.hash, address, 'neither late answer pulls the person away from the new search');
  assert(link(BEANS), 'the second answer has its receipt too');
  assert.equal(link(BEANS).getAttribute('href'), pinned(recipeId(2), 3));
  assert(link(BEEF), 'and the first one keeps its own: no batch started that could replace it');
  assert.equal(link(BEEF).getAttribute('href'), pinned(recipeId(1), 2));
  assert.deepEqual(writes(kb), [BEEF, BEANS], 'each was written once');
  await h.leave(); await h.comeBack();
  assert.equal(link(BEEF), undefined, 'the receipts leave with the page, as any receipt of a finished save');
  assert.equal(link(BEANS), undefined);
});

// 10 combined trial (06 over 04): a candidate recorded in Chinese only, whose English and Ukrainian titles are machine
// translations beside it (ADR-0013 §3). Its row shows them; the receipts of a batch must name the dish as its row does.
test('in English or Ukrainian a batch receipt names each dish as its row does, machine title included', async () => {
  const machineRow = n => ({ candidateSummary: { candidateId: candidateId(n), title: { zh: DISHES[n - 1][0] }, status: 'needs_review', ingredientCount: 4, stepCount: 2,
    translations: { title: { en: { text: DISHES[n - 1][1], origin: 'machine' }, uk: { text: DISHES[n - 1][2], origin: 'machine' } } } } });
  for (const [lang, column, save] of [['en', 1, 'Save as recipes (2)'], ['uk', 2, 'Зберегти як рецепти (2)']]) {
    const h = await setup(knowledge([1, 2, 3].map(machineRow)));
    await h.mount('drafts', lang);
    const shown = id => DISHES[Number(id.slice(0, 8)) - 1][column];
    for (const id of [BEEF, BEANS]) assert.equal(h.row(id).querySelector('strong').textContent, shown(id), `${lang}: the row shows the machine title`);
    h.check(BEEF); h.check(BEANS);
    h.click(save); await h.flush();
    assert.deepEqual(h.outcomes(), [[BEEF, 'saved'], [BEANS, 'saved']]);
    for (const id of [BEEF, BEANS]) assert.equal(h.item(id).querySelector('strong').textContent, shown(id), `${lang}: the receipt names the dish as its row does`);
  }
});

// 10 combined trial, from Sol's independent rerun of e778960 (thread_mxrzrludvw4ebupe, sol-e778960-walk): a name with no
// translation for the page language is shown as recorded and marked so in its row (06). Its receipts carry the same mark,
// whether a batch saved it or a single save of it waits for confirmation.
test('in English or Ukrainian a receipt marks an untranslated dish name as its row does, for a batch and for a single save', async () => {
  const read = node => ({ text: node.textContent, lang: node.getAttribute('lang') ?? null, hint: node.getAttribute('title') ?? null, untranslated: node.getAttribute('data-untranslated') != null });
  const recorded = n => ({ candidateSummary: { candidateId: candidateId(n), title: { zh: DISHES[n - 1][0] }, status: 'needs_review', ingredientCount: 4, stepCount: 2 } });
  for (const [lang, batch, single] of [['en', 'Save as recipes (1)', 'Save as recipe'], ['uk', 'Зберегти як рецепти (1)', 'Зберегти як рецепт']]) {
    const kb = knowledge([1, 2].map(recorded));
    // The candidates themselves have no other language either, and no machine translation beside them.
    for (const n of [1, 2]) kb.candidates.set(candidateId(n), { id: candidateId(n), status: 'needs_review', recipe: { title: { zh: DISHES[n - 1][0] }, ingredients: [], steps: [] } });
    // The single save of the second dish reaches the knowledge base; only its answer is lost.
    kb.interceptor = call => { if (call.init.method === 'POST' && call.path.endsWith(BEANS + '/review')) { kb.approve(BEANS); return json({ error: { code: 'unavailable', message: 'Knowledge service unavailable' } }, 503); } };
    const h = await setup(kb);
    await h.mount('drafts', lang);
    const row = id => read(h.row(id).querySelector('strong'));
    assert.equal(row(BEEF).untranslated, true, `${lang}: the row marks the recorded name as untranslated`);
    h.check(BEEF); h.click(batch); await h.flush();
    assert.deepEqual(h.outcomes(), [[BEEF, 'saved']]);
    assert.deepEqual(read(h.item(BEEF).querySelector('strong')), row(BEEF), `${lang}: the batch receipt marks the name as its row does`);
    await h.open(BEANS);
    h.click(single); await h.flush();
    const entry = h.el.querySelector('.kb-inbox-recovery')?.querySelector('strong');
    assert(entry, `${lang}: the unconfirmed single save keeps its entry`);
    assert.deepEqual(read(entry), row(BEANS), `${lang}: the entry of the single save marks the name as its row does`);
  }
});
