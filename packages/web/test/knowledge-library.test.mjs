import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { Element } from './team-meals-pages-unload-dom.mjs';
const here = dirname(fileURLToPath(import.meta.url)), require = createRequire(import.meta.url);
const viteRequire = createRequire(require.resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(viteRequire.resolve('esbuild')));
const dir = await mkdtemp(join(tmpdir(), 'knowledge-web-'));
after(() => rm(dir, { recursive: true, force: true }));
const output = join(dir, 'knowledge.mjs');
const bundle = await esbuild.build({ stdin: { contents: `export {render} from './pages/admin/knowledge';export {ensureKitchenAccess} from './admin/local-access'; export * from './api/knowledge'; export * from './pages/admin/knowledge/model'; export {inspectReloadSafety} from './view-models/reload-safety';`, loader: 'ts', resolveDir: join(here, '../src') }, bundle: true, write: false, format: 'esm', platform: 'browser', loader: { '.css': 'empty' }, define: { 'import.meta.env.VITE_LOCAL_MODE': 'globalThis.fixture.localMode', 'import.meta.env.VITE_WORKER_URL': '"/worker"' }, logLevel: 'silent', plugins: [{ name: 'auth-boundary', setup(build) {
  build.onResolve({ filter: /(?:\/admin\/token|^\.\/token)$/ }, () => ({ path: 'token', namespace: 'test' }));
  build.onResolve({ filter: /\/router$/ }, () => ({ path: 'router', namespace: 'test' }));
  build.onResolve({ filter: /\/api\/team-meals$/ }, () => ({ path: 'team-meals', namespace: 'test' }));
  build.onLoad({ filter: /.*/, namespace: 'test' }, args => ({ contents: args.path === 'token' ? `export const getToken=()=>globalThis.fixture.token; export const clearToken=()=>{}; export const renderLockScreen=()=>{}; export const peekToken=getToken; export const getAuthSessionVersion=()=>globalThis.fixture.auth; export const peekAuthSessionVersion=getAuthSessionVersion; export const stripTokenFromRest=x=>x; export const onAuthSessionChange=fn=>{globalThis.fixture.authHooks.push(fn);return()=>{};};` : args.path === 'team-meals' ? `export const getTeamMealsApi=()=>globalThis.fixture.teamApi;` : `export const onRoute=fn=>{globalThis.fixture.routeHooks.push(fn);return()=>{};}; export const hrefOf=(page,rest="")=>"#/"+page+(rest?"/"+rest:""); export const parseHash=hash=>{const [page,...rest]=hash.replace(/^#\\//,"").split("/");return {page,rest:rest.join("/")};};`, loader: 'js' }));
} }] });
await writeFile(output, bundle.outputFiles[0].text);
const id = '10000000-0000-4000-8000-000000000001';
const id2 = '10000000-0000-4000-8000-000000000002';
const assetId = '20000000-0000-4000-8000-000000000001';
const detail = (overrides = {}) => ({ id, version: 1, createdAt: '2026-09-19T00:00:00.000Z', recipe: { title: { zh: '红烧肉', en: 'Braised pork', uk: 'Тушкована свинина' }, ingredients: [{ id: id2, ingredientId: id2, name: { zh: '盐', en: 'Salt' }, amount: { kind: 'unknown', raw: '未写明' }, role: 'seasoning', preparation: { uk: 'Підготувати' } }], steps: [], sources: [], assets: [] }, media: [], sourceRecords: [], ...overrides });
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', etag: '"v1"', ...headers } });
const defer = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; };
let serial = 0;
async function setup(handler = () => json(detail()), plans = {}, localMode = '0') {
  globalThis.fixture = { localMode, token: 'test-only-token', auth: 1, authHooks: [], routeHooks: [], calls: [], handler, teamApi: { sessionKey: () => 1, getPlan: async id => plans[id] ? { content: plans[id] } : null } };
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  globalThis.window = { addEventListener() {}, confirm: () => true };
  globalThis.location = { hash: '#/admin/knowledge' };
  globalThis.document = { createElement: tag => new Element(tag), createTextNode: text => new Element('', String(text)), activeElement: null };
  const body = new Element('body'), el = new Element('main'); body.append(el);
  globalThis.fetch = async (url, init = {}) => { fixture.calls.push({ url: String(url), init }); return fixture.handler(String(url), init); };
  const m = await import(pathToFileURL(output).href + `?run=${++serial}`);
  const flush = async () => { for (let i=0;i<15;i++) await new Promise(resolve => setImmediate(resolve)); };
  const mount = async (rest = id, lang = 'zh', planId = 'week-2026-40') => { if(localMode==='1')await m.ensureKitchenAccess(); await m.render(el, { lang, planId, setReloadCoverage() {} }, rest); await flush(); };
  const all = selector => el.querySelectorAll(selector);
  const click = text => { const control = all('button').find(b => b.textContent === text); assert(control, `button ${text}`); control.click(); };
  const field = (legend, language) => {
    const container = all('fieldset').find(f => f.children[0]?.tagName === 'LEGEND' && f.children[0].textContent === legend);
    assert(container, `fieldset ${legend}`);
    const label = container.querySelectorAll('label').find(f => f.children[0]?.textContent === language);
    return label.querySelector('input,textarea');
  };
  const set = (control, value) => { control.value=value; control.dispatchEvent({ type: 'input' }); };
  return { m, el, body, flush, mount, all, click, field, set, leave() { el.replaceChildren(); location.hash='#/admin/plan'; fixture.routeHooks.forEach(fn=>fn()); } };
}

test('transport keeps ETag, replay header, new API errors and authenticated gateway path', async () => {
  const h = await setup();
  const api = h.m.createKnowledgeApi({ base: '/gateway', token: () => 'private', session: () => 1, fetch: async (url, init) => { assert.equal(url, '/gateway/knowledge/recipes'); assert.equal(new Headers(init.headers).get('authorization'), 'Bearer private'); assert.equal(init.redirect, 'error'); return json({items:[]}, 200, {etag:'"v7"','idempotency-replayed':'true'}); } });
  const reply = await api.request('/recipes'); assert.equal(reply.etag, '"v7"'); assert.equal(reply.replayed, 'true');
  const denied = h.m.createKnowledgeApi({ base: '/gateway', token: () => 'private', session: () => 1, fetch: async()=>json({error:{code:'FORBIDDEN',message:'denied',details:{role:'buyer'}}},403) });
  await assert.rejects(denied.request('/recipes'), error=>error.status===403 && error.code==='FORBIDDEN' && error.details.role==='buyer');
});
test('a provenance link reads exactly the historical KB version without an editable draft',async()=>{
 const h=await setup(url=>{
   assert.match(url, new RegExp(`/recipes/${id}/revisions/1$`));
   return json(detail({sourceRecords:[{id:'source-1',kind:'web',url:'https://example.org/post',textContent:'original v1'}]}));
 });
 await h.mount(`${id}/revisions/1`);
 assert.match(h.el.textContent,/菜谱固定版本 v1/);
 assert.match(h.el.textContent,/original v1/);
 assert.equal(h.all('textarea').length,0);
 assert.equal(fixture.calls.length,1);
});
test('formal recipe editor keeps a long source behind a short, expandable evidence summary',async()=>{
  const original='00:01 羊腩五斤，油炸后入煲。\n'.repeat(120);
  const recipe={...detail().recipe,sources:[{sourceId:id2}]};
  const h=await setup(()=>json(detail({recipe,sourceRecords:[{id:id2,kind:'web',title:'原收藏视频',author:'原作者',url:'https://example.org/video',textContent:original}]})));
  await h.mount();
  const evidence=h.all('.kb-source-evidence')[0];
  assert(evidence,'long source is placed behind a disclosure');
  assert.equal(evidence.getAttribute('open'),null,'raw source starts collapsed');
  assert.match(evidence.querySelector('summary').textContent,/展开查看原始证据/);
  const excerpt=h.all('.kb-source-excerpt')[0];
  assert(excerpt&&excerpt.textContent.length<140,'chef sees a short source preview');
  assert.equal(evidence.querySelector('p').textContent,original,'full source is available unchanged on expansion');
  assert.deepEqual(recipe.sources,[{sourceId:id2}],'presentation does not alter recipe source references');
});
const recipeLanguages = h => h.all('[data-testid="recipe-language"]')[0]?.querySelectorAll('button') ?? [];
const activeLanguage = h => recipeLanguages(h).find(b => b.getAttribute('aria-pressed') === 'true')?.getAttribute('lang');

test('Mac new recipe offers all three entry languages together and keeps the selected language across save and navigation', async () => {
  let saved;
  const h = await setup((url, init) => {
    if (url.endsWith('/local/capabilities')) return json({ canManageKitchen: true, canAccessFavorites: false });
    if (url.includes('?limit=')) return json({ items: [], nextCursor: null });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: 1, origin: { originalRecipeVersion: 1 }, current: {} });
    if (init.method === 'POST') saved = JSON.parse(init.body);
    return json(detail({ recipe: saved }), init.method === 'POST' ? 201 : 200);
  }, {}, '1');
  await h.mount('new');
  assert.deepEqual(recipeLanguages(h).map(b => b.textContent), ['中文', 'English', 'Українська']);
  assert.equal(activeLanguage(h), 'zh');
  assert.doesNotMatch(h.el.textContent, /内容已保存/);
  const title = () => h.all('.kb-edit-basics')[0].querySelector('input[lang]');
  const ingredient = () => h.all('.kb-ingredient-name')[0].querySelector('input');
  const step = () => h.all('.kb-step-line')[0].querySelector('textarea');
  h.set(title(), '白菜汤');
  h.click('＋ 添加食材或调料');
  h.set(ingredient(), '白菜');
  h.click('＋ 添加步骤');
  h.set(step(), '煮开');
  h.click('English');
  assert.equal(activeLanguage(h), 'en');
  assert.equal(document.activeElement.textContent, 'English');
  assert.deepEqual([title(), ingredient(), step()].map(el => el.value), ['', '', '']);
  assert.deepEqual([title(), ingredient(), step()].map(el => el.getAttribute('placeholder')), ['白菜汤', '白菜', '煮开']);
  h.set(title(), 'Cabbage soup');
  h.set(ingredient(), 'Cabbage');
  h.set(step(), 'Bring to a boil');
  h.click('Українська');
  h.set(title(), 'Капусняк');
  h.click('English');
  await h.mount('new', 'uk');
  assert.equal(activeLanguage(h), 'en', 'switching the interface does not redirect input to another language');
  assert.deepEqual([title(), ingredient(), step()].map(el => el.value), ['Cabbage soup', 'Cabbage', 'Bring to a boil']);
  h.click('Зберегти рецепт');
  await h.flush();
  assert.deepEqual(saved.title, { zh: '白菜汤', en: 'Cabbage soup', uk: 'Капусняк' });
  assert.deepEqual(saved.ingredients[0].name, { zh: '白菜', en: 'Cabbage' });
  assert.deepEqual(saved.ingredients[0].amount, { kind: 'unknown' });
  assert.deepEqual(saved.steps[0].text, { zh: '煮开', en: 'Bring to a boil' });
  assert.equal(saved.baseServings, undefined);
  assert.equal(location.hash, '#/admin/knowledge/' + id);
  h.leave();
  await h.mount(id);
  assert.equal(activeLanguage(h), 'en');
  assert.equal(title().value, 'Cabbage soup');
  h.click('中文');
  assert.equal(step().value, '煮开');
  assert.equal(h.all('button').find(b => b.textContent === '保存菜谱').disabled, true, 'changing entry language alone does not dirty a recipe');
  await h.mount('new', 'uk');
  assert.equal(activeLanguage(h), 'uk', 'a different draft starts in its own UI language');
  assert.equal(title().value, '');
});
test('Mac ingredient unit choices survive language changes without inventing a quantity or lead time', async () => {
  let saved;
  const h = await setup((url, init) => {
    if (url.endsWith('/local/capabilities')) return json({ canManageKitchen: true, canAccessFavorites: false });
    if (url.includes('?limit=')) return json({ items: [], nextCursor: null });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: 1, origin: { originalRecipeVersion: 1 }, current: {} });
    if (init.method === 'PUT') saved = JSON.parse(init.body);
    return json(detail(saved ? { recipe: saved } : {}));
  }, {}, '1');
  await h.mount();
  h.click('详情');
  const unit = () => h.all('.kb-canteen')[0].querySelector('select');
  const time = () => h.all('select[aria-label="时间单位"]')[0];
  const choose = (control, value) => { control.value = value; control.dispatchEvent({ type: 'change' }); };
  choose(unit(), 'ml');
  choose(time(), 'h');
  h.click('English');
  assert.equal(unit().value, 'ml');
  assert.equal(time().value, 'h');
  assert.equal(h.all('button').find(b => b.textContent === '保存菜谱').disabled, true);
  h.set(h.field('食材名称', 'English'), 'Sea salt');
  h.click('保存菜谱');
  await h.flush();
  const expected = detail().recipe;
  expected.ingredients[0].name.en = 'Sea salt';
  assert.deepEqual(saved, expected);
});
test('Mac editor uses one language per table row, retains translations and keeps unknown quantities unknown', async () => {
  const recipe = {
    ...detail().recipe,
    ingredients: [
      { id: id2, name: { zh: '盐', en: 'Salt' }, amount: { kind: 'unknown' }, kitchenPrep: { note: { zh: '另放' } } },
      { id: assetId, name: { zh: '白菜' }, amount: { kind: 'exact', value: '2.50', unit: '斤' } },
    ],
    steps: [{ id: assetId, text: { zh: '焯水', uk: 'Бланшувати' } }],
  };
  let saved;
  const h = await setup((url, init) => {
    if (url.endsWith('/local/capabilities')) return json({ canManageKitchen: true, canAccessFavorites: false });
    if (init.method === 'PUT') { saved = JSON.parse(init.body); return json(detail({ version: 2, recipe: saved })); }
    if (url.includes('?limit=')) return json({ items: [], nextCursor: null });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: saved ? 2 : 1, origin: { originalRecipeVersion: 1 }, current: {} });
    return json(detail({ recipe }));
  }, {}, '1');
  const rows = () => h.all('tr.kb-row');
  const names = () => rows().map(row => row.querySelector('.kb-languages').querySelector('input,textarea'));
  await h.mount();
  assert.equal(h.all('table.kb-ingredients-table').length, 1);
  assert.equal(rows().length, 2);
  assert(h.all('th[scope="col"]').some(th => th.textContent.includes('原方')));
  assert.match(rows()[1].textContent, /2\.50 斤/);
  assert.equal(h.all('.kb-step-line').length, 1);
  assert(h.all('.kb-languages').every(group => group.querySelectorAll('input,textarea').length === 1));
  assert.equal(activeLanguage(h), 'zh');
  h.set(names()[0], '海盐');
  h.click('English');
  assert.equal(names()[0].value, 'Salt');
  assert.equal(names()[1].value, '', 'missing translation never copies the original into the form');
  assert.match(names()[1].getAttribute('placeholder'), /白菜/);
  h.set(names()[0], 'Sea salt');
  h.set(h.field('步骤说明', 'English'), 'Blanch');
  h.click('中文');
  assert.equal(names()[0].value, '海盐');
  const more = rows()[0].querySelector('button[aria-expanded]');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  more.click();
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  h.set(h.field('厨房准备补充说明', '中文'), '另放一碗');
  h.click('保存菜谱');
  await h.flush();
  assert.deepEqual(saved.ingredients[0].name, { zh: '海盐', en: 'Sea salt' });
  assert.deepEqual(saved.ingredients[0].kitchenPrep.note, { zh: '另放一碗' });
  assert.deepEqual(saved.ingredients[0].amount, { kind: 'unknown' });
  assert.deepEqual(saved.ingredients[1], recipe.ingredients[1]);
  assert.deepEqual(saved.steps[0].text, { zh: '焯水', uk: 'Бланшувати', en: 'Blanch' });
  assert.deepEqual(saved.title, recipe.title);
});
test('Mac sheet reuses a finished source frame privately and keeps original and net amounts separate', async () => {
  const recipe = { ...detail().recipe, recipeFormatVersion: '3', unknowns: [], ingredients: [{
    id: id2, name: { zh: '白菜' }, originalAmount: '两斤', originalQty: { value: '1000', unit: 'g' },
    qty: { value: '20.50', unit: 'g' }, qtySource: { kind: 'rule', ruleId: 'example' },
  }] };
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return json({ canManageKitchen: true, canAccessFavorites: true });
    if (url.endsWith('/source-illustrations?version=1')) return json({ recipeId: id, recipeVersion: 1, candidateId: id2, stepLinks: [],
      illustrations: [{ assetId, role: 'finished', rightsState: 'pending' }] });
    if (url.includes('/assets/')) return new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } });
    if (url.includes('?limit=')) return json({ items: [], nextCursor: null });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: 1, origin: { originalRecipeVersion: 1 }, current: {} });
    return json(detail({ recipe }));
  }, {}, '1');
  await h.mount(id, 'uk');
  assert.equal(activeLanguage(h), 'uk');
  assert.equal(h.all('.kb-original-qty')[0].textContent, '两斤');
  assert.equal(h.all('.kb-net-qty')[0].textContent, '20.50 g');
  assert.match(h.all('.kb-header')[0].querySelector('img')?.getAttribute('alt') || '', /кадр/i);
  assert.equal(fixture.calls.filter(call => call.url.includes('/assets/')).length, 1);
  assert.equal(fixture.calls.filter(call => call.url.includes('/source-illustrations')).length, 1);
  assert.equal(h.all('.kb-source-reference-card').length, 1);
  assert.equal(h.all('button').find(button => button.textContent === 'Зберегти рецепт').disabled, true);
  h.leave();
});
test('formal editor shows private candidate frames by explicit step link without publishing them',async()=>{
  const otherStep='10000000-0000-4000-8000-000000000003';
  const assets=[1,2,3,4].map(n=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`);
  const recipe={...detail().recipe,steps:[{id:id2,text:{zh:'皮朝下放入煲中'}}],assets:[]};
  const linked={recipeId:id,recipeVersion:1,candidateId:id2,approvedCandidateVersion:1,
    illustrations:[
      {assetId:assets[0],role:'ingredient',sourceStepId:null,caption:{zh:'配料盘'},rightsState:'pending'},
      {assetId:assets[1],role:'step',sourceStepId:id2,caption:{zh:'皮朝下'},rightsState:'pending'},
      {assetId:assets[2],role:'step',sourceStepId:otherStep,caption:{zh:'旧步骤'},rightsState:'pending'},
      {assetId:assets[3],role:'finished',sourceStepId:null,caption:{zh:'成品'},rightsState:'verified'}],
    stepLinks:[{sourceStepId:id2,recipeStepId:id2},{sourceStepId:otherStep,recipeStepId:null}]};
  const create=URL.createObjectURL,revoke=URL.revokeObjectURL;
  URL.createObjectURL=blob=>`blob:private-${blob.size}`;URL.revokeObjectURL=()=>{};
  try{
    const h=await setup(url=>url.includes('/source-illustrations?version=1')?json(linked):url.includes('/assets/')?new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}}):json(detail({recipe})));
    await h.mount();await h.flush();
    const panel=h.all('.kb-source-reference-panel')[0];assert(panel);
    assert.equal(h.all('.kb-form')[0].querySelector('.kb-source-reference-panel'),null,'reference panel is outside the editable recipe form');
    const groups=h.all('.kb-source-reference-group');
    assert(groups.some(group=>group.getAttribute('data-kind')==='ingredient'&&group.textContent.includes('配料盘')));
    assert(groups.some(group=>group.getAttribute('data-kind')==='finished'&&group.textContent.includes('成品')));
    const stepGroup=groups.find(group=>group.getAttribute('data-kind')==='step');
    const steps=stepGroup.querySelectorAll('.kb-source-reference-card');
    assert(steps.some(card=>card.getAttribute('data-linked-step-id')===id2&&card.textContent.includes('皮朝下')));
    assert(steps.some(card=>card.getAttribute('data-linked-step-id')===null&&card.textContent.includes('未关联到当前步骤')));
    const linkedStep=steps.find(card=>card.getAttribute('data-linked-step-id')===id2);
    const stepInput=h.field('步骤说明','中文');
    h.set(stepInput,'改成先焯水再入煲');
    assert.equal(linkedStep.getAttribute('data-linked-step-id'),null,'an unsaved text change unlinks the old frame immediately');
    assert.match(linkedStep.textContent,/未关联到当前步骤/);
    assert.doesNotMatch(linkedStep.textContent,/当前步骤 1 · 改成先焯水再入煲/);
    h.set(stepInput,'皮朝下放入煲中');
    assert.equal(linkedStep.getAttribute('data-linked-step-id'),id2,'restoring saved text restores the explicit link');
    assert.match(panel.textContent,/使用权待核实/);
    assert.deepEqual(recipe.assets,[]);
    assert.equal(fixture.calls.filter(call=>call.url.includes('/assets/')).length,4,'frames load through authenticated asset route');
    assert(fixture.calls.some(call=>call.url.endsWith(`/recipes/${id}/source-illustrations?version=1`)));
  }finally{URL.createObjectURL=create;URL.revokeObjectURL=revoke;}
});
test('saving a new recipe revision rereads its fixed source illustration mapping',async()=>{
  const recipe={...detail().recipe,steps:[{id:id2,text:{zh:'焖煮'}}],assets:[]};
  let saved;
  const h=await setup((url,init)=>{
    if(url.endsWith(`/recipes/${id}/source-illustrations?version=1`))return json({recipeId:id,recipeVersion:1,candidateId:id2,approvedCandidateVersion:1,illustrations:[],stepLinks:[]});
    if(url.endsWith(`/recipes/${id}/source-illustrations?version=2`))return json({recipeId:id,recipeVersion:2,candidateId:id2,approvedCandidateVersion:1,illustrations:[{assetId,role:'step',sourceStepId:id2,caption:{zh:'旧步骤图'},rightsState:'pending'}],stepLinks:[{sourceStepId:id2,recipeStepId:null}]});
    if(url.includes('/assets/'))return new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}});
    if(init.method==='PUT'){saved=JSON.parse(init.body);return json(detail({version:2,recipe:saved}),200,{etag:'"v2"'});}
    return json(detail({recipe}));
  });
  await h.mount();h.set(h.field('菜名（至少一种语言）','中文'),'新版本');h.click('保存菜谱');await h.flush();
  assert(fixture.calls.some(call=>call.url.endsWith(`/recipes/${id}/source-illustrations?version=2`)));
  assert.match(h.el.textContent,/旧步骤图.*未关联到当前步骤/);
  assert.deepEqual(saved.assets,[],'source reference frames never enter publishable recipe assets');
});
test('a saved candidate links only to normal Recipe editing, with no approval wording, revision link or menu write',async()=>{
  const candidateId='e2068014-7d9e-4e74-b24d-32f12554e7c4',itemId='c829d4a8-837c-47d0-b62c-7f10d829bb51',captureId='2a132a7d-1835-484e-a270-2617fb124379';
  const item={id:itemId,contentId:'7676372301671218289',kind:'note',url:'https://www.douyin.com/note/7676372301671218289',index:44,author:'test',cardAlt:'test card',displayText:'test card',state:'approved'};
  const candidate={id:candidateId,captureId,status:'approved',recipe:{title:{zh:'测试菜'},ingredients:[],steps:[]},fieldEvidence:{},imageCandidates:[],recipeId:id,recipeVersion:1,reviewer:'test source reviewer'};
  const h=await setup(url=>{
    if(url.endsWith('/favorites/imports'))return json({items:[]});
    if(url.includes('/favorites/items?'))return json({items:[item],nextCursor:null});
    if(url.endsWith(`/favorites/items/${itemId}`))return json(item);
    if(url.endsWith(`/favorites/items/${itemId}/captures`))return json({items:[{id:captureId,status:'ready',method:'manual_post',capturedAt:'2026-09-27',sha256:'e'.repeat(64),evidence:{sourceUrl:item.url,text:'测试菜原文'}}]});
    if(url.endsWith(`/favorites/items/${itemId}/candidates`))return json({items:[candidate]});
    throw Error(`unexpected ${url}`);
  });
  await h.mount('inbox');const source=h.all('.kb-inbox-item')[0];source.open=true;source.dispatchEvent({type:'toggle'});await h.flush();
  const next=source.querySelector('.kb-inbox-next');assert(next,'saved candidate shows its recipe section');
  assert.equal(next.children[0].tagName,'H4');assert.equal(next.children[0].textContent,'已存为菜谱');assert.match(next.textContent,/打开菜谱可以修改用量和切法，再排进菜单。/);
  assert.deepEqual(next.querySelectorAll('a').map(link=>[link.textContent,link.getAttribute('href')]),[['打开菜谱',`#/admin/knowledge/${id}`]]);
  assert(!h.all('a').some(link=>link.getAttribute('href')?.includes('/revisions/')),'no link to the version at source confirmation');
  assert.doesNotMatch(source.textContent,/查看来源确认时的原方|厨房条件请在正式菜谱中核对/);assert.doesNotMatch(next.textContent,/核定/);
  assert.equal(source.querySelector('.kb-inbox-source-review'),null);assert(!h.all('button').some(button=>button.textContent==='存为菜谱'));
  assert(!h.all('button').some(button=>/固定|检查菜谱新版本/.test(button.textContent)));
  assert(!fixture.calls.some(call=>call.init.method==='POST'||call.url.includes('materializations')));
});

test('favorites are not tied to one platform: each item carries a platform tag, and a platform filter reads every page (#164)',async()=>{
  const item=(n,platform)=>({id:`c829d4a8-837c-47d0-b62c-${String(n).padStart(12,'0')}`,platform,contentId:String(7000000000000000000+n),kind:'video',url:`https://example.invalid/${n}`,index:n,author:`作者${n}`,cardAlt:'',displayText:'',state:'evidence_pending'});
  // Two KB pages: the Bilibili favorite and an unknown platform only appear on the second one.
  const first=Array.from({length:100},(_,i)=>item(i+1,'douyin')),second=[item(101,'bilibili'),item(102,'kuaishou'),item(103,'douyin')];
  const h=await setup(url=>{
    if(url.endsWith('/favorites/imports'))return json({items:[]});
    if(url.includes('/favorites/items?')){const q=new URL(url,'http://local.test').searchParams;
      if(q.get('cursor')==='p2')return json({items:second,nextCursor:null});
      return json({items:q.get('limit')==='50'?first.slice(0,50):first,nextCursor:q.get('limit')==='50'?'p50':'p2'});}
    throw Error(`unexpected ${url}`);
  });
  await h.mount('inbox');
  const lists=()=>fixture.calls.filter(call=>call.url.includes('/favorites/items?')).map(call=>new URL(call.url,'http://local.test').searchParams);
  assert.equal(lists()[0].get('folder'),null,'no collection folder is hard-coded');assert.equal(lists()[0].get('limit'),'50');
  const tags=()=>h.all('.kb-inbox-platform').map(tag=>tag.textContent);
  assert.equal(tags().length,50);assert(tags().every(tag=>tag==='抖音'));
  const chip=code=>h.all('button').find(b=>b.getAttribute('data-platform')===code);
  assert.deepEqual(['all','douyin','bilibili','xiaohongshu','wechat_channels'].map(code=>chip(code)?.textContent),['全部','抖音','B站','小红书','视频号']);
  assert.equal(chip('all').getAttribute('aria-pressed'),'true');
  h.click('B站');await h.flush();
  assert.deepEqual(lists().slice(1).map(q=>[q.get('limit'),q.get('cursor')]),[['100',null],['100','p2']],'every page is read, since the KB cannot filter by platform');
  assert.deepEqual(tags(),['B站']);assert.equal(chip('bilibili').getAttribute('aria-pressed'),'true');assert.equal(chip('all').getAttribute('aria-pressed'),'false');
  assert.equal(h.all('button').find(b=>b.textContent==='继续加载').hidden,true,'a filtered list is complete, not paged');
  h.click('小红书');await h.flush();
  assert.deepEqual(tags(),[]);assert.match(h.el.textContent,/这个平台还没有收藏。/);
  h.click('全部');await h.flush();h.click('继续加载');await h.flush();
  assert.equal(new URL(fixture.calls.at(-1).url,'http://local.test').searchParams.get('cursor'),'p50');
  assert.equal(tags().length,100);
  // An unknown platform code is shown as recorded, never guessed.
  const unknown=await setup(url=>url.endsWith('/favorites/imports')?json({items:[]}):json({items:[item(102,'kuaishou'),item(104,undefined)],nextCursor:null}));
  await unknown.mount('inbox');
  assert.deepEqual(unknown.all('.kb-inbox-platform').map(tag=>tag.textContent),['kuaishou','平台未记录']);
});

test('a platform filter that stops at 3000 favorites never says the whole platform is empty (#166 review)',async()=>{
  const item=(n,platform)=>({id:`c829d4a8-837c-47d0-b62c-${String(n).padStart(12,'0')}`,platform,contentId:String(7000000000000000000+n),kind:'video',url:`https://example.invalid/${n}`,index:n,author:`作者${n}`,cardAlt:'',displayText:'',state:'evidence_pending'});
  const words={
    zh:{chip:'B站',partialEmpty:'已筛的前 3000 条里没有这个平台的收藏，后面的还没筛。',empty:'这个平台还没有收藏。'},
    en:{chip:'Bilibili',partialEmpty:'None of the first 3000 favorites is from this platform; the rest were not filtered.',empty:'No favorites from this platform yet.'},
    uk:{chip:'Bilibili',partialEmpty:'Серед перших 3000 обраних немає жодного з цієї платформи; решту не фільтрували.',empty:'З цієї платформи ще немає обраного.'},
  };
  for(const lang of ['zh','en','uk']){
    // Thirty full pages of Douyin; the first Bilibili favorite is on page 31, which is never read.
    const truncated=await setup(url=>{
      if(url.endsWith('/favorites/imports'))return json({items:[]});
      const q=new URL(url,'http://local.test').searchParams,page=Number(q.get('cursor')??'0');
      if(page===30)return json({items:[item(3001,'bilibili')],nextCursor:null});
      return json({items:Array.from({length:Number(q.get('limit'))},(_,i)=>item(page*100+i+1,'douyin')),nextCursor:String(page+1)});
    });
    await truncated.mount('inbox',lang);
    const before=fixture.calls.length;
    truncated.click(words[lang].chip);await truncated.flush();
    assert.equal(fixture.calls.slice(before).filter(call=>call.url.includes('/favorites/items?')).length,30,`${lang}: the 30-page limit stays`);
    assert.equal(truncated.all('.kb-inbox-platform').length,0);
    assert(truncated.el.textContent.includes(words[lang].partialEmpty),`${lang}: says only the first 3000 were filtered`);
    assert(!truncated.el.textContent.includes(words[lang].empty),`${lang}: never claims the platform has no favorites`);
    // A scan that reaches the end (nextCursor null) with nothing found is the only real empty platform.
    const complete=await setup(url=>url.endsWith('/favorites/imports')?json({items:[]}):json({items:[item(1,'douyin')],nextCursor:null}));
    await complete.mount('inbox',lang);
    complete.click(words[lang].chip);await complete.flush();
    assert(complete.el.textContent.includes(words[lang].empty),`${lang}: a full scan with no match is empty`);
    assert(!complete.el.textContent.includes(words[lang].partialEmpty));
  }
});

test('inbox searches candidate names and shows a source-only preview before opening a video',async()=>{
  const itemId='c829d4a8-837c-47d0-b62c-7f10d829bb51';
  const thumb='30000000-0000-4000-8000-000000000001';
  const candidateId='e2068014-7d9e-4e74-b24d-32f12554e7c4';
  const item={id:itemId,contentId:'7688940752160196770',kind:'video',url:'https://www.douyin.com/video/7688940752160196770',index:1,author:'原片作者',cardAlt:'',displayText:'',state:'needs_review',candidateSummary:{candidateId,title:{zh:'陈皮排骨',en:'Tangerine peel ribs'},status:'needs_review',ingredientCount:12,stepCount:8,illustrationCount:5,thumbnailAssetId:thumb,unresolvedCount:3}};
  const oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
  URL.createObjectURL=()=> 'blob:inbox-preview';URL.revokeObjectURL=()=>{};
  try{
    const h=await setup(url=>{
      if(url.endsWith('/favorites/imports'))return json({items:[]});
      if(url.includes('/favorites/items?'))return json({items:[item],nextCursor:null});
      if(url.endsWith(`/assets/${thumb}/content`))return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/jpeg'}});
      throw Error(`unexpected ${url}`);
    });
    await h.mount('inbox');
    const search=h.all('input').find(input=>input.getAttribute('type')==='search');
    assert(search,'chef can search by candidate name');
    h.set(search,'陈皮排骨');h.click('搜索菜名');await h.flush();
    const query=fixture.calls.filter(call=>call.url.includes('/favorites/items?')).at(-1).url;
    assert.equal(new URL(query,'http://local.test').searchParams.get('q'),'陈皮排骨');
    const summary=h.all('.kb-inbox-item')[0].querySelector('summary');
    assert.match(summary.textContent,/陈皮排骨/);assert.match(summary.textContent,/12 项食材/);assert.match(summary.textContent,/8 步做法/);assert.match(summary.textContent,/5 张原片参考图/);
    assert.match(summary.textContent,/还没存成菜谱/);assert.doesNotMatch(summary.textContent,/审核/);
    assert(h.all('label').some(label=>label.children[0]?.textContent==='按菜名搜索'&&label.querySelector('input')===search),'search is labelled by recipe name only');
    assert.equal(summary.querySelectorAll('img').length,1);
    assert.equal(h.all('.kb-inbox-candidate').length,0,'detail is not requested until the item opens');
    await h.mount('inbox','en');
    assert.match(h.all('.kb-inbox-item')[0].querySelector('summary').textContent,/Tangerine peel ribs/);
    assert.match(h.all('.kb-inbox-item')[0].querySelector('summary').textContent,/Not saved as a recipe yet/);
  }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
});
test('a late previous name search cannot replace the chef’s current results',async()=>{
  const old=defer(),base={kind:'video',url:'https://www.douyin.com/video/7688940752160196770',author:'原片作者',cardAlt:'',displayText:'',state:'needs_review'};
  const item=(name,index)=>({...base,id:`c829d4a8-837c-47d0-b62c-7f10d829bb5${index}`,contentId:`768894075216019677${index}`,index,candidateSummary:{candidateId:`e2068014-7d9e-4e74-b24d-32f12554e7c${index}`,title:{zh:name},status:'needs_review',ingredientCount:1,stepCount:1,illustrationCount:0,thumbnailAssetId:null,unresolvedCount:0}});
  const h=await setup(url=>{
    if(url.endsWith('/favorites/imports'))return json({items:[]});
    if(url.includes('/favorites/items?')){
      const q=new URL(url,'http://local.test').searchParams.get('q');
      return q==='旧菜'?old.promise:json({items:q==='新菜'?[item('新菜',2)]:[],nextCursor:null});
    }
    throw Error(`unexpected ${url}`);
  });
  await h.mount('inbox');
  const search=h.all('input').find(input=>input.getAttribute('type')==='search');
  h.set(search,'旧菜');h.click('搜索菜名');await h.flush();
  h.set(search,'新菜');h.click('搜索菜名');await h.flush();
  old.resolve(json({items:[item('旧菜',1)],nextCursor:null}));await h.flush();
  assert.equal(h.all('.kb-inbox-item').length,1);
  assert.match(h.all('.kb-inbox-item')[0].textContent,/新菜/);
  assert.doesNotMatch(h.all('.kb-inbox-item')[0].textContent,/旧菜/);
});
test('inbox reference thumbnails wait until visible and are released on route departure',async()=>{
  const previousObserver=globalThis.IntersectionObserver,oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
  const seen=[],revoked=[];let observer;
  globalThis.IntersectionObserver=class{constructor(callback){this.callback=callback;observer=this;}observe(element){seen.push(element);}unobserve(){}disconnect(){}};
  URL.createObjectURL=()=> 'blob:visible-source-frame';URL.revokeObjectURL=url=>revoked.push(url);
  try{
    const thumb='30000000-0000-4000-8000-000000000001';
    const h=await setup(url=>{
      if(url.endsWith('/favorites/imports'))return json({items:[]});
      if(url.includes('/favorites/items?'))return json({items:[{id:'c829d4a8-837c-47d0-b62c-7f10d829bb51',contentId:'7688940752160196770',kind:'video',url:'https://www.douyin.com/video/7688940752160196770',index:1,author:'作者',cardAlt:'',displayText:'',state:'needs_review',candidateSummary:{candidateId:'e2068014-7d9e-4e74-b24d-32f12554e7c4',title:{zh:'陈皮排骨'},status:'needs_review',ingredientCount:12,stepCount:8,illustrationCount:5,thumbnailAssetId:thumb,unresolvedCount:0}}],nextCursor:null});
      if(url.endsWith(`/assets/${thumb}/content`))return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/jpeg'}});
      throw Error(`unexpected ${url}`);
    });
    await h.mount('inbox');
    assert.equal(fixture.calls.filter(call=>call.url.includes('/assets/')).length,0,'offscreen images do not fetch');
    assert.equal(seen.length,1);
    observer.callback([{target:seen[0],isIntersecting:true}]);await h.flush();
    assert.equal(fixture.calls.filter(call=>call.url.includes('/assets/')).length,1);
    h.leave();assert.deepEqual(revoked,['blob:visible-source-frame']);
  }finally{globalThis.IntersectionObserver=previousObserver;URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
});
test('the inbox labels CSV coverage as source-card intake, not recipe-analysis progress',async()=>{
  const h=await setup(url=>{
    if(url.endsWith('/favorites/imports'))return json({items:[{id:'batch',claimedCount:264,validCount:257,coverageGap:7,rejectedCount:0}]});
    if(url.includes('/favorites/items?'))return json({items:[],nextCursor:null});
    throw Error(`unexpected ${url}`);
  });
  await h.mount('inbox');
  assert.match(h.el.textContent,/收藏卡片入箱/);
  assert.match(h.el.textContent,/不是已解析菜谱数/);
});
test('chef reading order is search, source list, then collapsed CSV administration',async()=>{
  const h=await setup(url=>url.endsWith('/favorites/imports')?json({items:[]}):json({items:[],nextCursor:null}));
  await h.mount('inbox');
  const sections=h.all('.kb-panel');
  const search=sections.find(section=>section.querySelector('.kb-inbox-search'));
  const list=sections.find(section=>section.querySelector('.kb-inbox-list'));
  const csv=h.all('.kb-inbox-import')[0];
  assert(search&&list&&csv,'all three areas remain accessible');
  assert(sections.indexOf(search)<sections.indexOf(list));
  assert(sections.indexOf(list)<sections.indexOf(csv));
  assert.equal(csv.getAttribute('open'),null,'management import starts closed');
  assert.match(csv.querySelector('summary').textContent,/导入抖音收藏 CSV/,'the importer reads the Douyin export format');
  assert(csv.querySelectorAll('input').some(input=>input.getAttribute('type')==='file'),'CSV file control remains available after opening');
});
for(const decision of ['approve','reject'])test(`inbox summary reflects ${decision} immediately after save-as-recipe or set-aside`,async()=>{
  const itemId='c829d4a8-837c-47d0-b62c-7f10d829bb51',captureId='2a132a7d-1835-484e-a270-2617fb124379',candidateId='e2068014-7d9e-4e74-b24d-32f12554e7c4';
  let state='needs_review';
  const recipe={title:{zh:'陈皮排骨'},ingredients:[{id:id2,name:{zh:'排骨'},amount:{kind:'unknown'}}],steps:[{id,text:{zh:'焖煮'}}]};
  const candidate=()=>({id:candidateId,captureId,status:state,recipe,fieldEvidence:{},imageCandidates:[],illustrations:[],...(state==='approved'?{recipeId:id,recipeVersion:1}:{} )});
  const item=()=>({id:itemId,contentId:'7688940752160196770',kind:'video',url:'https://www.douyin.com/video/7688940752160196770',index:1,author:'作者',cardAlt:'',displayText:'',state,candidateSummary:{candidateId,title:recipe.title,status:'needs_review',ingredientCount:1,stepCount:1,illustrationCount:0,thumbnailAssetId:null,unresolvedCount:0}});
  const h=await setup((url,init)=>{
    if(url.endsWith('/favorites/imports'))return json({items:[]});
    if(url.includes('/favorites/items?'))return json({items:[item()],nextCursor:null});
    if(url.endsWith(`/favorites/items/${itemId}`))return json(item());
    if(url.endsWith(`/favorites/items/${itemId}/captures`))return json({items:[{id:captureId,status:'ready',method:'manual_post',capturedAt:'2026-09-27',sha256:'e'.repeat(64),evidence:{sourceUrl:item().url,text:'陈皮排骨'}}]});
    if(url.endsWith(`/favorites/items/${itemId}/candidates`))return json({items:[candidate()]});
    if(url.endsWith(`/favorites/candidates/${candidateId}/review`)&&init.method==='POST'){state=decision==='approve'?'approved':'rejected';return json(candidate());}
    throw Error(`unexpected ${url}`);
  });
  await h.mount('inbox');const source=h.all('.kb-inbox-item')[0];
  source.open=true;source.dispatchEvent({type:'toggle'});await h.flush();
  assert.match(source.querySelector('summary').textContent,/还没存成菜谱/);
  assert.equal(source.querySelector('.kb-inbox-source-review').querySelectorAll('input,textarea,select').length,0,'no reviewer or note inputs');
  h.click(decision==='approve'?'存为菜谱':'不要这条');await h.flush();
  const write=fixture.calls.filter(call=>call.url.endsWith(`/favorites/candidates/${candidateId}/review`));assert.equal(write.length,1);
  assert.deepEqual(JSON.parse(write[0].init.body),{decision,reviewer:'CanteenOS：直接存为菜谱（复核在 app 外，ADR-0011）',note:'app 里没有人审核来源；复核在 app 外进行。'});
  assert.match(source.querySelector('summary').textContent,decision==='approve'?/已存为菜谱/:/不要了/);
  assert.doesNotMatch(source.querySelector('summary').textContent,/还没存成菜谱/);
});
test('an empty formal library points the chef to favorites to save recipes directly',async()=>{
  const h=await setup(url=>{assert.match(url,/\/recipes\?limit=20$/);return json({items:[],nextCursor:null});});
  await h.mount('');
  assert(h.all('a').some(link=>link.getAttribute('href')==='#/admin/knowledge/inbox'&&link.textContent==='打开收藏'));
  assert.match(h.el.textContent,/这里还没有符合条件的菜谱。收藏里的做法可以直接存为菜谱。/);assert.doesNotMatch(h.el.textContent,/审核|抖音/);
});

test('video inbox presents the whole recipe and complete source video before technical evidence',async()=>{
  const itemId='c829d4a8-837c-47d0-b62c-7f10d829bb51',captureId='2a132a7d-1835-484e-a270-2617fb124379';
  const item={id:itemId,contentId:'7688143729379205275',kind:'video',url:'https://www.douyin.com/video/7688143729379205275',index:2,author:'test',cardAlt:'羊腩煲',displayText:'羊腩煲',state:'needs_review'};
  const capture={id:captureId,status:'ready',method:'video_analysis',capturedAt:'2026-09-28',sha256:'e'.repeat(64),evidence:{sourceUrl:item.url,
    media:{sha256:'a'.repeat(64),durationMs:263848,byteCount:21000000,sourceMethod:'browser_playback'},segments:[{id:'one',kind:'subtitle',locator:'00:12',text:'羊腩5斤',startMs:12000,endMs:13000}]}};
  const candidate={id:'e2068014-7d9e-4e74-b24d-32f12554e7c4',captureId,status:'needs_review',recipe:{title:{zh:'古法羊腩煲'},ingredients:[
    {id:id2,name:{zh:'羊腩'},amount:{kind:'exact',value:'5',unit:'斤',raw:'5斤'},preparation:{zh:'带皮带骨'}},
    {id:assetId,name:{zh:'高汤'},amount:{kind:'unknown'}}],steps:[{id,name:'',text:{zh:'炸至表面金黄'}},{id:id2,text:{zh:'放入煲锅煲熟'}}]},
    fieldEvidence:{},imageCandidates:[],unresolved:['煲煮火力和时长未说明']};
  const h=await setup(url=>{
    if(url.endsWith('/favorites/imports'))return json({items:[]});
    if(url.includes('/favorites/items?'))return json({items:[item],nextCursor:null});
    if(url.endsWith(`/favorites/items/${itemId}`))return json(item);
    if(url.endsWith(`/favorites/items/${itemId}/captures`))return json({items:[capture]});
    if(url.endsWith(`/favorites/items/${itemId}/candidates`))return json({items:[candidate]});
    throw Error(`unexpected ${url}`);
  });
  await h.mount('inbox');
  const source=h.all('.kb-inbox-item')[0];source.open=true;source.dispatchEvent({type:'toggle'});await h.flush();
  assert.equal(h.all('.kb-recipe-ingredient').length,2);
  assert.equal(h.all('.kb-recipe-step').length,2);
  assert.match(h.el.textContent,/煲煮火力和时长未说明/);
  assert(h.all('a').some(link=>link.textContent.includes('完整原视频')&&link.getAttribute('href')===item.url));
  assert(h.all('details').some(detail=>detail.textContent.includes('AI 提取依据')));
  assert.equal(h.all('.kb-inbox-candidate')[0].getAttribute('open'),'');
  assert(source.textContent.indexOf('完整做法')<source.textContent.indexOf('作品正文或字幕'));
});
test('transport refuses missing configuration/auth and discards a late prior-session body', async () => {
  const h=await setup(); let calls=0;
  await assert.rejects(h.m.createKnowledgeApi({base:'',fetch:async()=>{calls++;}}).request('/recipes'),e=>e.status===503);
  await assert.rejects(h.m.createKnowledgeApi({base:'/w',token:()=>null,fetch:async()=>{calls++;}}).request('/recipes'),e=>e.status===401); assert.equal(calls,0);
  const held=defer();let session=1;
  const api=h.m.createKnowledgeApi({base:'/w',session:()=>session,token:()=> 'same',fetch:async()=>{await held.promise;return json(detail());}});
  const request=api.request('/recipes');session=2;held.resolve();await assert.rejects(request,e=>e.code==='session_changed');
});
test('Mac library lists saved and unsaved recipes in a single table with one submitted search', async () => {
  const h=await setup(url=>{
    if(url.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:false});
    const saved={id,title:{zh:'白菜汤',en:'Cabbage soup'},version:2,updatedAt:'2026-09-19T00:00:00.000Z'};
    const pending={candidateSummary:{candidateId:id2,title:saved.title,status:'needs_review',ingredientCount:3,stepCount:5}};
    return json({items:url.includes('/recipes?')?[saved]:[{...pending,author:'PRIVATE'},pending],nextCursor:null});
  },{},'1');
  await h.mount('');
  assert.equal(h.all('table').length,1);
  assert.equal(h.all('th[scope="col"]').length,3);
  assert.equal(h.all('th[scope="row"]').length,2);
  assert.equal(h.all('a[data-recipe-id]')[0].getAttribute('href'),'#/admin/knowledge/'+id);
  assert.equal(h.all('.kb-inbox-item').length,1);
  assert.match(h.el.textContent,/已入库/);
  assert.match(h.el.textContent,/待整理/);
  assert.doesNotMatch(h.el.textContent,/PRIVATE|菜谱草稿|Cabbage soup|未录图片/);
  h.set(h.all('input[type="search"]')[0],' 白菜 ');
  h.all('form')[0].dispatchEvent({type:'submit',preventDefault(){}});await h.flush();
  const listCalls=fixture.calls.filter(c=>/\/(recipes|items)\?/.test(c.url)).slice(-2);
  assert.equal(listCalls.length,2);
  for(const call of listCalls)assert.equal(new URL(call.url,'http://local.test').searchParams.get('q'),'白菜');
  assert(!h.all('a').some(a=>decodeURIComponent(a.getAttribute('href')).includes('白菜')));
  await h.mount('drafts');
  assert.equal(h.all('th[scope="row"]').length,1);
  assert.equal(h.all('a[data-recipe-id]').length,0);
  assert.deepEqual(h.all('th[scope="col"]').map(cell=>cell.textContent),['菜名','食材','步骤']);
});
test('Mac tag-only search excludes untagged incoming recipes and retires a late combined result', async () => {
  const old=defer();
  const h=await setup(url=>{
    if(url.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:false});
    const {pathname,searchParams}=new URL(url,'http://local.test');
    if(pathname.endsWith('/favorites/items')&&searchParams.has('q'))return old.promise;
    const saved={id,title:{zh:'白菜汤'},version:2};
    return json({items:searchParams.has('tag')?[saved]:[],nextCursor:null});
  },{},'1');
  await h.mount('');
  const submit=async()=>{h.all('form')[0].dispatchEvent({type:'submit',preventDefault(){}});await h.flush();};
  h.set(h.all('input')[0],'白菜');await submit();
  h.set(h.all('input')[1],'清汤');await submit();
  old.resolve(json({items:[{candidateSummary:{candidateId:id2,title:{zh:'旧结果'},status:'needs_review',ingredientCount:1,stepCount:1}}],nextCursor:null}));
  await h.flush();
  assert.equal(h.all('a[data-recipe-id]').length,1);
  assert.equal(h.all('.kb-inbox-item').length,0);
  assert.equal(fixture.calls.filter(call=>call.url.includes('/favorites/')).length,2);
  assert.doesNotMatch(h.el.textContent,/旧结果|没找到符合条件/);
});
test('Mac recipe tabs share the submitted search without putting private terms in links or retaining them across sessions', async () => {
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return json({canManageKitchen:true,canAccessFavorites:true});
    if (url.endsWith('/favorites/processing')) return json({configured:false});
    return json({items:[],nextCursor:null});
  }, {}, '1');
  const search = () => h.all('input[type="search"]')[0];
  const params = () => new URL(fixture.calls.filter(c => c.url.includes('/favorites/items?')).at(-1).url, 'http://local.test').searchParams;
  const visit = async rest => {
    fixture.routeHooks.forEach(fn => fn('admin', rest ? 'knowledge/'+rest : 'knowledge'));
    await h.mount(rest);
  };
  await visit('');
  h.set(search(),' 白菜 ');
  assert(h.all('button[type="submit"]').some(b => b.textContent==='搜索'), 'two inputs need a real submit button for Enter');
  h.all('form')[0].dispatchEvent({type:'submit',preventDefault(){}}); await h.flush();
  assert.equal(params().get('state'),'needs_review');
  assert.equal(params().get('scope'),'recipe');
  assert.equal(params().get('q'),'白菜');
  assert(!h.all('a').some(a=>decodeURIComponent(a.getAttribute('href')).includes('白菜')));
  assert.match(h.el.textContent,/没找到符合条件的菜谱/);
  assert(h.all('a').some(a => a.textContent === '＋ 新建菜谱' && a.getAttribute('href') === '#/admin/knowledge/new'));
  h.set(search(),'尚未搜索');
  await visit('drafts');
  assert.equal(search().value,'白菜');
  assert.equal(params().get('scope'),'recipe');
  assert(h.all('a').some(a=>a.getAttribute('href')==='#/admin/knowledge/inbox'));
  await visit('inbox');
  assert.equal(search().value, '白菜');
  assert.equal(params().get('q'),'白菜'); assert.equal(params().get('scope'),'source');
  assert(!h.all('a').some(a => a.textContent.includes('返回菜谱库')));
  h.click('待整理'); await h.flush();
  assert.equal(params().get('state'),'needs_review'); assert.equal(params().get('q'),'白菜');
  h.set(search(),'排骨'); h.click('搜索收藏'); await h.flush(); await visit('');
  assert.equal(search().value, '排骨');
  fixture.auth++; fixture.authHooks.forEach(fn => fn()); await visit('inbox');
  assert.equal(search().value, ''); assert.equal(params().get('q'), null);
  h.set(search(),'香菜'); h.click('搜索收藏'); await h.flush(); h.leave(); await visit('');
  assert.equal(search().value, '');
});

test('list search and cursor paging preserve same-name independent UUIDs', async () => {
  const h=await setup(url=>json({items:[{id:url.includes('cursor=')?id2:id,title:{zh:'红烧肉'},version:1}],nextCursor:url.includes('cursor=')?null:'cursor-safe'}));
  await h.mount(''); assert.equal(h.all('.kb-card').length,1);h.click('继续加载');await h.flush();assert.equal(h.all('.kb-card').length,2);
  const search=h.all('input')[0];h.set(search,'红烧肉');h.click('搜索');await h.flush();assert(fixture.calls.at(-1).url.includes('q='));
});
test('recipe list shows an authenticated cover and an honest missing-image state', async () => {
  const revoked=[], originalCreate=URL.createObjectURL, originalRevoke=URL.revokeObjectURL;
  URL.createObjectURL=()=> 'blob:recipe-cover'; URL.revokeObjectURL=url=>revoked.push(url);
  try {
    const h=await setup(url=>url.includes('/assets/')
      ? new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}})
      : json({items:[
        {id,title:{zh:'红烧肉'},version:2,cover:{assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready'}},
        {id:id2,title:{zh:'无图菜'},version:1},
      ],nextCursor:null}));
    await h.mount('');
    assert.equal(h.all('.kb-card').length,2);
    assert.equal(h.all('.kb-card')[0].querySelectorAll('img').length,1);
    assert.equal(h.all('.kb-card')[0].querySelectorAll('img')[0].getAttribute('src'),'blob:recipe-cover');
    assert.equal(h.all('.kb-card')[0].querySelector('.kb-card-cover').getAttribute('data-asset-state'),'loading');
    h.all('.kb-card')[0].querySelector('img').dispatchEvent({type:'error'});
    assert.match(h.all('.kb-card')[0].textContent,/图片未载入/);
    assert.deepEqual(revoked,['blob:recipe-cover']);
    assert.equal(h.all('.kb-card')[1].querySelectorAll('img').length,0);
    assert.match(h.all('.kb-card')[1].textContent,/未录图片/);
    assert.equal(fixture.calls.filter(c=>c.url.includes('/assets/')).length,1);
    h.leave();assert.deepEqual(revoked,['blob:recipe-cover']);
  } finally { URL.createObjectURL=originalCreate; URL.revokeObjectURL=originalRevoke; }
});
test('external image covers render with no referrer and local covers load only when visible, two at a time', async () => {
  const previous=globalThis.IntersectionObserver, held=[], observers=[];
  globalThis.IntersectionObserver=class { constructor(callback){this.callback=callback;observers.push(this);} observe(){} disconnect(){} };
  try {
    const h=await setup(url=>url.includes('/assets/') ? new Promise(resolve=>held.push(resolve)) : json({items:[
      {id,title:{zh:'一'},version:1,cover:{assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready'}},
      {id:id2,title:{zh:'二'},version:1,cover:{assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready'}},
      {id:'10000000-0000-4000-8000-000000000003',title:{zh:'三'},version:1,cover:{assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready'}},
      {id:'10000000-0000-4000-8000-000000000004',title:{zh:'四'},version:1,cover:{assetId,kind:'image',url:'https://example.test/cover.jpg',status:'ready'}},
    ],nextCursor:null}));
    await h.mount('');
    assert.equal(held.length,0,'offscreen local image requests must not start');
    const covers=h.all('.kb-card-cover');
    assert.equal(covers[3].querySelector('img')?.getAttribute('referrerpolicy'),'no-referrer');
    assert.equal(covers[3].querySelector('img')?.getAttribute('src'),'https://example.test/cover.jpg');
    observers[0].callback(covers.slice(0,3).map(target=>({target,isIntersecting:true})));
    await h.flush();assert.equal(held.length,2,'visible authenticated image requests are bounded');
    held.shift()(new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}}));
    await h.flush();assert.equal(held.length,2,'the third image starts after a slot is released');
    covers[0].querySelector('img').dispatchEvent({type:'load'});
    assert.equal(covers[0].getAttribute('data-asset-state'),'available');
    observers[0].callback([{target:covers[0],isIntersecting:false}]);
    assert.equal(covers[0].getAttribute('data-asset-state'),'deferred');
    assert.equal(covers[0].querySelectorAll('img').length,0);
    observers[0].callback([{target:covers[1],isIntersecting:false}]);
    assert.equal(fixture.calls.filter(c=>c.url.includes('/assets/'))[1].init.signal.aborted,true,'offscreen image request is cancelled');
    h.leave();
    while(held.length)held.shift()(new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}}));
    await h.flush();
  } finally { if(previous===undefined)delete globalThis.IntersectionObserver;else globalThis.IntersectionObserver=previous; }
});
test('loading another page keeps earlier cover reads alive and releases slots for later covers', async () => {
  const previous=globalThis.IntersectionObserver, held=[], observers=[];
  globalThis.IntersectionObserver=class { constructor(callback){this.callback=callback;observers.push(this);} observe(){} disconnect(){} };
  const card=(key,name)=>({id:key,title:{zh:name},version:1,cover:{assetId,kind:'image',url:`/api/v1/assets/${key}/content`,status:'ready'}});
  const picture=()=>new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}});
  try {
    const h=await setup(url=>url.includes('/assets/') ? new Promise(resolve=>held.push(resolve)) : json(url.includes('cursor=')
      ? {items:[card('10000000-0000-4000-8000-000000000003','三')],nextCursor:null}
      : {items:[card(id,'一'),card(id2,'二')],nextCursor:'next-page'}));
    await h.mount('');
    let covers=h.all('.kb-card-cover');
    observers[0].callback(covers.map(target=>({target,isIntersecting:true})));
    await h.flush(); assert.equal(held.length,2);
    h.click('继续加载'); await h.flush();
    covers=h.all('.kb-card-cover'); assert.equal(covers.length,3);
    observers[0].callback([{target:covers[2],isIntersecting:true}]);
    await h.flush(); assert.equal(held.length,2,'third read waits for an active slot');
    held.shift()(picture()); await h.flush();
    assert.equal(covers[0].querySelectorAll('img').length,1,'first-page cover still renders');
    assert.equal(held.length,2,'second-page cover starts when the first read completes');
    const oldImage=covers[0].querySelector('img');
    observers[0].callback([{target:covers[0],isIntersecting:false}]);
    oldImage.dispatchEvent({type:'load'});
    assert.equal(covers[0].getAttribute('data-asset-state'),'deferred','late image event cannot change offscreen state');
    assert.equal(covers[0].querySelectorAll('img').length,0);
    held.shift()(picture()); held.shift()(picture()); await h.flush();
    observers[0].callback([{target:covers[0],isIntersecting:true}]);
    await h.flush(); assert.equal(held.length,1,'offscreen cover fetches again after reentry');
    h.leave(); held.shift()(picture()); await h.flush();
  } finally { if(previous===undefined)delete globalThis.IntersectionObserver;else globalThis.IntersectionObserver=previous; }
});
test('save preserves untouched languages, UUIDs, ingredient references and unknown quantities', async () => {
  let saved;
  const h=await setup((url,init)=>{if(init.method==='PUT'){saved=JSON.parse(init.body);assert.equal(new Headers(init.headers).get('if-match'),'"v1"');assert(new Headers(init.headers).get('idempotency-key'));return json(detail({version:2,recipe:saved}),200,{etag:'"v2"'});}return json(detail());});
  await h.mount();h.set(h.field('菜名（至少一种语言）','中文'),'红烧肉第二种');h.click('保存菜谱');await h.flush();
  assert.equal(saved.title.en,'Braised pork');assert.equal(saved.title.uk,'Тушкована свинина');assert.equal(saved.ingredients[0].id,id2);assert.equal(saved.ingredients[0].ingredientId,id2);assert.deepEqual(saved.ingredients[0].amount,{kind:'unknown',raw:'未写明'});assert.equal(saved.ingredients[0].preparation.uk,'Підготувати');assert.match(h.el.textContent,/已保存，每次修改/);
});
test('conflict retains input, history is read-only and newest selection wins', async () => {
  const a=defer(),b=defer();
  const h=await setup((url,init)=>{if(init.method==='PUT')return json({error:{code:'VERSION_CONFLICT',message:'changed'}},409);if(url.endsWith('/revisions'))return json({items:[{version:1,createdAt:'old'},{version:2,createdAt:'new'}]});if(url.endsWith('/revisions/1'))return a.promise;if(url.endsWith('/revisions/2'))return b.promise;return json(detail());});
  await h.mount();h.set(h.field('菜名（至少一种语言）','中文'),'保留草稿');h.click('保存菜谱');await h.flush();assert.equal(h.field('菜名（至少一种语言）','中文').value,'保留草稿');assert.match(h.el.textContent,/已有更新/);
  h.click('历史版本');await h.flush();h.click('v1 · old');h.click('v2 · new');b.resolve(json(detail({version:2,recipe:{title:{zh:'latest-only'}}})));await h.flush();a.resolve(json(detail({recipe:{title:{zh:'stale-only'}}})));await h.flush();assert.match(h.el.textContent,/latest-only/);assert.doesNotMatch(h.el.textContent,/stale-only/);assert.equal(h.field('菜名（至少一种语言）','中文').value,'保留草稿');
});
test('unknown new-save retries exact request/key and does not create duplicate recipe', async () => {
  let writes=0, first;
  const h=await setup((url,init)=>{if(init.method==='POST'){writes++;if(writes===1){first=init;throw new TypeError('lost response');}assert.equal(init.body,first.body);assert.equal(new Headers(init.headers).get('idempotency-key'),new Headers(first.headers).get('idempotency-key'));return json(detail({recipe:JSON.parse(init.body)}),201);}return json(detail());});
  await h.mount('new');h.set(h.field('菜名（至少一种语言）','中文'),'同名');h.click('保存菜谱');await h.flush();assert.match(h.el.textContent,/保存结果暂时无法确认/);assert.equal(h.m.inspectReloadSafety().reason,'unknown');h.click('核对保存结果');await h.flush();assert.equal(writes,2);assert.equal(location.hash,`#/admin/knowledge/${id}`);assert.equal(h.m.inspectReloadSafety().reason,'clear');
  await h.mount('new');assert.equal(h.field('菜名（至少一种语言）','中文').value,'','another independent new draft is supported');
});
test('late create completion updates cached draft but does not navigate away from another task', async () => {
  const held=defer();const h=await setup(()=>held.promise);await h.mount('new');h.set(h.field('菜名（至少一种语言）','中文'),'晚到');h.click('保存菜谱');await h.flush();h.leave();held.resolve(json(detail(),201));await h.flush();assert.equal(location.hash,'#/admin/plan');await h.mount(id);assert.equal(fixture.calls.filter(call=>call.url.endsWith(`/recipes/${id}`)).length,0,'cached draft avoids a redundant recipe read');assert.equal(fixture.calls.filter(call=>call.url.endsWith(`/recipes/${id}/source-illustrations?version=1`)).length,1);assert.equal(h.field('菜名（至少一种语言）','中文').value,'红烧肉');
});
test('language change while saving preserves inputs and refreshes the current editor on completion',async()=>{
  const held=defer();const h=await setup((url,init)=>init.method==='PUT'?held.promise:json(detail()));await h.mount();h.set(h.field('菜名（至少一种语言）','中文'),'语言切换草稿');h.click('保存菜谱');await h.flush();await h.mount(id,'en');assert.equal(h.field('Title (at least one language)','中文').value,'语言切换草稿');held.resolve(json(detail({version:2,recipe:{...detail().recipe,title:{zh:'语言切换草稿',en:'Braised pork',uk:'Тушкована свинина'}}}),200,{etag:'"v2"'}));await h.flush();assert.match(h.el.textContent,/Saved\. Each edit/);assert.equal(h.m.inspectReloadSafety().reason,'clear');
});
test('source/external image uploads are references and draft save omits top-level imported evidence',async()=>{
  let saved;const h=await setup((url,init)=>{if(url.endsWith('/sources'))return json({id:id2,kind:'text',textContent:'original source'},201);if(url.endsWith('/assets/external'))return json({id:assetId,kind:'image',url:'https://example.invalid/picture.jpg',status:'ready'},201);if(init.method==='PUT'){saved=JSON.parse(init.body);return json(detail({recipe:saved}));}return json(detail({legacy:{rawText:'original protected'}}));});
  await h.mount();const sourceLabel=h.all('label').find(l=>l.children[0]?.textContent==='来源原文');h.set(sourceLabel.querySelector('textarea'),'original source');h.click('添加这份资料');await h.flush();const assetLabel=h.all('label').find(l=>l.children[0]?.textContent==='外部素材网址');h.set(assetLabel.querySelector('input'),'https://example.invalid/picture.jpg');h.click('添加外链素材');await h.flush();h.click('保存菜谱');await h.flush();assert.deepEqual(saved.sources,[{sourceId:id2}]);assert.deepEqual(saved.assets,[{assetId,role:'reference'}]);assert(!('legacy' in saved));
});
test('authenticated image reads remap through gateway and object URLs are revoked on leaving', async()=>{
  const revoked=[],created=[],originalCreate=URL.createObjectURL,originalRevoke=URL.revokeObjectURL;
  URL.createObjectURL=()=>{created.push('blob:fixture');return 'blob:fixture';};URL.revokeObjectURL=url=>revoked.push(url);
  try{const h=await setup(url=>url.includes('/assets/')?new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}}):json(detail({recipe:{...detail().recipe,assets:[{assetId,role:'cover'}]},media:[{assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready'}]})));await h.mount();assert.equal(created.length,1);const call=fixture.calls.find(c=>c.url.includes('/assets/'));assert.equal(call.url,`/worker/knowledge/assets/${assetId}/content`);assert.equal(new Headers(call.init.headers).get('authorization'),'Bearer test-only-token');assert.equal(h.all('img')[0].getAttribute('src'),'blob:fixture');h.leave();assert(revoked.includes('blob:fixture'));}finally{URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;}
});
test('a local KB image requires an explicit rights record before the edited recipe is saved',async()=>{
  let rightsBody;
  const h=await setup((url,init)=>{
    if(url.endsWith(`/assets/${assetId}/rights`)){rightsBody=JSON.parse(init.body);return json({id:assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready',rights:rightsBody});}
    if(url.endsWith(`/assets/${assetId}/content`))return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}});
    return json(detail({recipe:{...detail().recipe,assets:[{assetId,role:'cover'}]},media:[{assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready'}]}));
  });
  await h.mount();
  assert.match(h.el.textContent,/确认图片使用许可/);
  const license=h.all('input').find(input=>input.getAttribute('placeholder')==='own 或许可名称');
  const author=h.all('input').find(input=>input.getAttribute('placeholder')==='图片作者');
  assert(license&&author);h.set(license,'own');h.set(author,'test-chef');
  h.click('确认图片使用许可');await h.flush();
  assert.deepEqual(rightsBody,{license:'own',author:'test-chef'});
  assert.match(h.el.textContent,/许可资料已固定.*保存菜谱/);
});
test('a legacy local image with only a license can complete its missing author in the editor',async()=>{
  let rightsBody;
  const h=await setup((url,init)=>{
    if(url.endsWith(`/assets/${assetId}/rights`)){rightsBody=JSON.parse(init.body);return json({id:assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready',rights:rightsBody});}
    if(url.endsWith(`/assets/${assetId}/content`))return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/png'}});
    return json(detail({recipe:{...detail().recipe,assets:[{assetId,role:'cover'}]},media:[{assetId,kind:'image',url:`/api/v1/assets/${assetId}/content`,status:'ready',rights:{license:'own',sourceUrl:'images/old-photo.png'}}]}));
  });
  await h.mount();
  const license=h.all('input').find(input=>input.getAttribute('placeholder')==='own 或许可名称');
  const author=h.all('input').find(input=>input.getAttribute('placeholder')==='图片作者');
  assert(license&&author,'incomplete legacy rights need an editable completion path');
  assert.equal(license.value,'own');h.set(author,'legacy photographer');
  h.click('确认图片使用许可');await h.flush();
  assert.deepEqual(rightsBody,{license:'own',author:'legacy photographer',sourceUrl:'images/old-photo.png'});
});
test('legacy evidence is displayed without entering editable recipe and unavailable errors are explicit',async()=>{
  const h=await setup(url=>url.endsWith('/legacy')?json({recipeId:id,version:1,evidence:{rawText:'untouched original',warnings:[{message:'unverified'}]}}):json(detail()));await h.mount();h.click('导入原文');await h.flush();assert.match(h.el.textContent,/untouched original/);assert.match(h.el.textContent,/unverified/);
  h.leave();fixture.handler=()=>json({error:{code:'KB_UNAVAILABLE',message:'offline'}},503);await h.mount(id2);assert.match(h.el.textContent,/菜谱知识库暂时无法连接/);
});
test('auth replacement immediately removes old private draft and its late read is discarded',async()=>{
  const h=await setup();await h.mount();h.set(h.field('菜名（至少一种语言）','中文'),'private draft');fixture.auth++;fixture.authHooks.forEach(fn=>fn());assert.equal(h.el.textContent,'');await h.mount();assert.equal(h.field('菜名（至少一种语言）','中文').value,'红烧肉');
});
test('decimal precision stays textual and deleting a step converts links to references',async()=>{
  const h=await setup();const recipe=detail().recipe;recipe.ingredients[0].amount={kind:'exact',value:'0.12345678901234567890123456789',unit:'g'};assert.equal(h.m.validate(recipe),null);assert.equal(h.m.editable(recipe).ingredients[0].amount.value,'0.12345678901234567890123456789');recipe.steps=[{id:id2,text:{zh:'切'}}];recipe.assets=[{assetId,role:'step',stepId:id2,clip:{start:0,end:2}}];h.m.removeStep(recipe,id2);assert.deepEqual(recipe.assets,[{assetId,role:'reference',clip:{start:0,end:2}}]);
});
test('a pre-save history list cannot cache an obsolete version after save succeeds', async()=>{
  const oldList=defer();let listReads=0;
  const h=await setup((url,init)=>{
    if(url.endsWith('/revisions')){listReads++;return listReads===1?oldList.promise:json({items:[{version:1,createdAt:'old'},{version:2,createdAt:'new'}]});}
    if(init.method==='PUT')return json(detail({version:2,recipe:JSON.parse(init.body)}),200,{etag:'"v2"'});
    return json(detail());
  });
  await h.mount();h.set(h.field('菜名（至少一种语言）','中文'),'新版本');h.click('历史版本');await h.flush();h.click('保存菜谱');await h.flush();
  oldList.resolve(json({items:[{version:1,createdAt:'old'}]}));await h.flush();h.click('历史版本');h.click('历史版本');await h.flush();
  assert(listReads>=2,'saving must invalidate the older in-flight history list');assert(h.all('button').some(b=>b.textContent==='v2 · new'));
});
test('save completion invalidates history loaded by a newer language render',async()=>{
  const write=defer();let version=1,listReads=0;
  const h=await setup((url,init)=>{if(init.method==='PUT')return write.promise;if(url.endsWith('/revisions')){listReads++;return json({items:[{version,createdAt:version===1?'old':'new'}]});}return json(detail());});
  await h.mount();h.set(h.field('菜名（至少一种语言）','中文'),'跨语言保存');h.click('保存菜谱');await h.flush();await h.mount(id,'en');h.click('Revision history');await h.flush();assert(h.all('button').some(b=>b.textContent==='v1 · old'));
  version=2;write.resolve(json(detail({version:2}),200,{etag:'"v2"'}));await h.flush();
  assert(listReads>=2,'the currently mounted language render must invalidate its cached history');assert(h.all('button').some(b=>b.textContent==='v2 · new'));assert(!h.all('button').some(b=>b.textContent==='v1 · old'));
});

function inboxPictureFixture(imageHandler){
 const itemId='c829d4a8-837c-47d0-b62c-7f10d829bb51',captureId='2a132a7d-1835-484e-a270-2617fb124379',stepId='49e04de3-bdc5-4b8b-9760-423dad360b5a';
 const item={id:itemId,contentId:'7688940752160196770',kind:'video',url:'https://www.douyin.com/video/7688940752160196770',index:1,author:'原片作者',cardAlt:'原片',displayText:'原片',state:'needs_review'};
 const illustration=role=>({id:role,assetId,url:`/api/v1/assets/${assetId}/content`,imageSha256:'b'.repeat(64),sourceMediaSha256:'a'.repeat(64),frameMs:1500,role,stepId,caption:{zh:`${role}原片图`,uk:`${role} оригінал`},sourceUrl:item.url,author:item.author,rightsState:'unknown'});
 const candidate={id:'e2068014-7d9e-4e74-b24d-32f12554e7c4',captureId,status:'needs_review',recipe:{title:{zh:'陈皮排骨'},ingredients:[{id:id2,name:{zh:'排骨'},amount:{kind:'text',raw:'两斤'}}],steps:[{id:stepId,text:{zh:'煸排骨'}}]},fieldEvidence:{},imageCandidates:[],illustrations:['ingredient','step','finished'].map(illustration)};
 return (url,init)=>{
  if(url.endsWith('/favorites/imports'))return json({items:[]});
  if(url.includes('/favorites/items?'))return json({items:[item],nextCursor:null});
  if(url.endsWith(`/favorites/items/${itemId}`))return json(item);
  if(url.endsWith(`/favorites/items/${itemId}/captures`))return json({items:[{id:captureId,status:'ready',method:'video_analysis',capturedAt:'2026-10-01',sha256:'c'.repeat(64),evidence:{sourceUrl:item.url,media:{sha256:'a'.repeat(64),durationMs:10000,byteCount:10000,sourceMethod:'f2'},segments:[]}}]});
  if(url.endsWith(`/favorites/items/${itemId}/candidates`))return json({items:[candidate]});
  if(url.endsWith(`/assets/${assetId}/content`))return imageHandler(url,init);
  throw Error(`unexpected ${url}`);
 };
}
async function openPictureInbox(h){await h.mount('inbox');const item=h.all('.kb-inbox-item')[0];item.open=true;item.dispatchEvent({type:'toggle'});await h.flush();}
test('inbox shows source images by ingredient, actual step and final output; access change revokes blobs',async()=>{
 const created=[],revoked=[];const oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
 URL.createObjectURL=()=>{const url=`blob:inbox-${created.length}`;created.push(url);return url;};URL.revokeObjectURL=url=>revoked.push(url);
 try{
  const h=await setup(inboxPictureFixture((url,init)=>{assert.equal(new Headers(init.headers).get('authorization'),'Bearer test-only-token');return new Response('image',{headers:{'Content-Type':'image/png'}});}));
  await openPictureInbox(h);
  assert.equal(h.all('.kb-reference-image').length,3);assert.equal(h.all('img').length,3);
  assert.equal(h.all('.kb-recipe-ingredients').length,1);
  const step=h.all('.kb-recipe-step')[0];assert.equal(step.querySelectorAll('.kb-reference-image').length,1);assert.equal(step.querySelectorAll('img').length,1);
  assert.match(h.el.textContent,/原片参考图/);assert.match(h.el.textContent,/使用权待核实/);
  fixture.auth++;fixture.authHooks.forEach(fn=>fn());assert.equal(revoked.length,3);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
});
test('inbox aborts pending source-image requests on route departure and discards late blobs',async()=>{
 const pending=defer(),signals=[];let created=0;const oldCreate=URL.createObjectURL;URL.createObjectURL=()=>{created++;return 'blob:late';};
 try{
  const h=await setup(inboxPictureFixture((url,init)=>{signals.push(init.signal);return pending.promise;}));await openPictureInbox(h);assert.equal(signals.length,3);
  h.leave();assert(signals.every(signal=>signal.aborted));pending.resolve(new Response('image',{headers:{'Content-Type':'image/png'}}));await h.flush();assert.equal(created,0);assert.equal(h.all('img').length,0);
 }finally{URL.createObjectURL=oldCreate;}
});
test('inbox source-image failure offers a retry and decode failure releases its blob',async()=>{
 let reads=0;const revoked=[];const oldRevoke=URL.revokeObjectURL;URL.revokeObjectURL=url=>revoked.push(url);
 try{
  const h=await setup(inboxPictureFixture(()=>{reads++;return reads<=3?json({error:{message:'failed'}},503):new Response('image',{headers:{'Content-Type':'image/png'}});}));
  await openPictureInbox(h);assert.match(h.el.textContent,/图片未加载/);h.click('重试图片');await h.flush();assert.equal(h.all('img').length,1);
  h.all('img')[0].dispatchEvent({type:'error'});assert.equal(revoked.length,1);assert.match(h.el.textContent,/图片未加载/);h.leave();
 }finally{URL.revokeObjectURL=oldRevoke;}
});

test('inbox releases only refreshed item image blobs before replacing its detail',async()=>{
 const created=[],revoked=[];const oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
 URL.createObjectURL=()=>{const url=`blob:refresh-${created.length}`;created.push(url);return url;};URL.revokeObjectURL=url=>revoked.push(url);
 try{
  const h=await setup(inboxPictureFixture(()=>new Response('image',{headers:{'Content-Type':'image/png'}})));await openPictureInbox(h);assert.equal(created.length,3);
  h.click('记录卡片为待核验线索');await h.flush();assert.equal(created.length,6);assert.equal(h.all('img').length,3);assert.equal(revoked.length,3);h.leave();assert.equal(revoked.length,6);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
});
test('inbox detail refresh aborts old image reads while retaining new reads in the same route',async()=>{
 const signals=[],ready=defer();let created=0;const oldCreate=URL.createObjectURL;URL.createObjectURL=()=>`blob:pending-refresh-${created++}`;
 try{
  const h=await setup(inboxPictureFixture((url,init)=>{signals.push(init.signal);return ready.promise.then(()=>new Response('image',{headers:{'Content-Type':'image/png'}}));}));await openPictureInbox(h);assert.equal(signals.length,3);
  h.click('记录卡片为待核验线索');await h.flush();assert.equal(signals.length,6);assert(signals.slice(0,3).every(x=>x.aborted));assert(signals.slice(3).every(x=>!x.aborted));
  ready.resolve();await h.flush();assert.equal(created,3);assert.equal(h.all('img').length,3);h.leave();
 }finally{URL.createObjectURL=oldCreate;}
});
test('Mac shared recipe search passes the ingredient to team drafts without querying personal favorites', async () => {
  const h=await setup(url=>url.endsWith('/local/capabilities')?json({canManageKitchen:true,canAccessFavorites:false}):json({items:[],nextCursor:null}),{},'1');
  await h.mount('');
  h.set(h.all('input[type="search"]')[0],'白菜');
  h.all('form')[0].dispatchEvent({type:'submit',preventDefault(){}}); await h.flush();
  assert(!h.all('a').some(a=>a.getAttribute('href')==='#/admin/knowledge/inbox'));
  const initialCalls=fixture.calls.filter(c=>c.url.includes('/favorites/'));
  assert.equal(initialCalls.length,2);
  assert.equal(new URL(initialCalls[1].url,'http://local.test').searchParams.get('q'),'白菜');
  await h.mount('drafts');
  assert(!h.all('a').some(a=>a.getAttribute('href')==='#/admin/knowledge/inbox'));
  const calls=fixture.calls.filter(c=>c.url.includes('/favorites/'));
  assert.equal(calls.length,3);
  const url=new URL(calls[2].url,'http://local.test');
  assert.ok(url.pathname.endsWith('/favorites/items'));
  assert.deepEqual(Object.fromEntries(url.searchParams),{state:'needs_review',scope:'recipe',q:'白菜'});
});

test('Mac language change keeps a cleared ingredient’s saved unit and the newly selected lead time unit on refill', async () => {
  const recipe = detail().recipe;
  Object.assign(recipe, { recipeFormatVersion: '3', baseServings: 1, unknowns: [] });
  const row = recipe.ingredients[0];
  delete row.amount;
  row.qty = { value: '20.50', unit: 'kg' };
  row.qtySource = { kind: 'rule', ruleId: 'chef-test' };
  row.kitchenPrep = { leadTime: { value: '2', unit: 'h' } };
  let saved;
  const h = await setup((url, init) => {
    if (url.endsWith('/local/capabilities')) return json({ canManageKitchen: true, canAccessFavorites: false });
    if (url.includes('?limit=')) return json({ items: [], nextCursor: null });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: 1, origin: { originalRecipeVersion: 1 }, current: {} });
    if (init.method === 'PUT') saved = JSON.parse(init.body);
    return json(detail({ recipe: saved ?? recipe }));
  }, {}, '1');
  await h.mount();
  h.click('详情');
  const qty = () => h.all('.kb-canteen')[0].querySelector('input');
  const unit = () => h.all('.kb-canteen')[0].querySelector('select');
  const duration = () => h.all('input[aria-label="提前多久（腌、泡、醒；不知道就留空）"]')[0];
  const time = () => h.all('select[aria-label="时间单位"]')[0];
  time().value = 'd';
  time().dispatchEvent({ type: 'change' });
  h.set(qty(), '');
  h.set(duration(), '');
  h.click('English');
  assert.deepEqual([qty().value, unit().value, duration().value, time().value], ['', 'kg', '', 'd']);
  assert([...unit().children].some(option => option.textContent === 'kg'));
  h.set(qty(), '12.50');
  h.set(duration(), '3');
  h.click('保存菜谱');
  await h.flush();
  assert.deepEqual(saved.ingredients[0].qty, { value: '12.50', unit: 'kg' });
  assert.deepEqual(saved.ingredients[0].kitchenPrep.leadTime, { value: '3', unit: 'd' });
});

test('Mac editor and historical recipe open their own original work, without bringing private evidence to a buyer',async()=>{
  const current='https://www.douyin.com/note/7000000000000196002', old='https://www.douyin.com/video/7000000000000196001';
  const h=await setup(url=>{
    if(url.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:false});
    if(url.endsWith('/revisions/1'))return json(detail({sourceRecords:undefined,douyinUrl:old}));
    if(url.includes('?limit='))return json({items:[],nextCursor:null});
    return json(detail({version:2,sourceRecords:undefined,douyinUrl:current}));
  },{},'1');
  await h.mount();
  const work=()=>h.el.querySelector('a.douyin-work');
  assert.equal(work()?.getAttribute('href'),current);
  assert.match(work().textContent,/抖音原图文/);
  assert.equal(work().getAttribute('target'),'_blank');
  assert.equal(work().getAttribute('rel'),'noopener noreferrer');
  await h.mount(id+'/revisions/1','en');
  assert.equal(work()?.getAttribute('href'),old);
  assert.match(work().textContent,/Douyin/);
  assert.ok(!fixture.calls.some(r=>/favorites|source-illustrations|legacy/.test(r.url)));
  fixture.auth++; fixture.authHooks.forEach(fn=>fn());
  assert.equal(work(),null);
});

test('Mac chef reads only the attached work, never a URL in the transcript or an unrelated source record',async()=>{
  const contentId='7000000000000196001', url='https://www.douyin.com/video/'+contentId;
  const record={id:id2,kind:'video',url,metadata:{platform:'douyin',contentId},textContent:'PRIVATE'};
  const h=await setup(path=>{
    if(path.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:true});
    if(path.includes('?limit='))return json({items:[],nextCursor:null});
    if(path.endsWith('/revisions/1'))return json(detail({sourceRecords:[record]}));
    return json(detail({version:2,recipe:{...detail().recipe,sources:[{sourceId:id2}]},sourceRecords:[record]}));
  },{},'1');
  await h.mount();
  assert.equal(h.el.querySelector('a.douyin-work')?.getAttribute('href'),url);
  await h.mount(id+'/revisions/1');
  assert.equal(h.el.querySelector('a.douyin-work'),null);
  await h.mount('new');
  assert.equal(h.el.querySelector('a.douyin-work'),null);
});

test('selecting another revision removes the previous work even while loading or after a mismatch',async()=>{
  const read=defer(),url='https://www.douyin.com/video/7000000000000196001';
  const h=await setup(path=>{
    if(path.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:false});
    if(path.endsWith('/revisions'))return json({items:[{version:1,createdAt:'old'},{version:2,createdAt:'new'}]});
    if(path.endsWith('/revisions/1'))return json(detail({sourceRecords:undefined,douyinUrl:url}));
    if(path.endsWith('/revisions/2'))return read.promise;
    if(path.includes('?limit='))return json({items:[],nextCursor:null});
    return json(detail({version:3}));
  },{},'1');
  await h.mount();h.click('历史版本');await h.flush();h.click('v1 · old');await h.flush();
  assert.equal(h.el.querySelector('a.douyin-work')?.getAttribute('href'),url);
  h.click('v2 · new');await h.flush();
  assert.equal(h.el.querySelector('a.douyin-work'),null);
  read.resolve(json(detail({version:1,sourceRecords:undefined,douyinUrl:url})));await h.flush();
  assert.equal(h.el.querySelector('a.douyin-work'),null);
  assert.ok(h.el.querySelector('[role="alert"]'));
});

test('an invalid recorded Douyin URL cannot bypass the shortcut through the private sources section',async()=>{
  const url='https://www.douyin.com/video/7000000000000196001?token=PRIVATE';
  const recipe={...detail().recipe,sources:[{sourceId:id2}]};
  const source={id:id2,kind:'video',url,title:'作品证据',metadata:{platform:'douyin',contentId:'7000000000000196001'}};
  const h=await setup(path=>{
    if(path.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:true});
    if(path.includes('?limit='))return json({items:[],nextCursor:null});
    return json(detail({recipe,sourceRecords:[source]}));
  },{},'1');
  await h.mount();
  assert.match(h.el.textContent,/作品证据/);
  assert.ok(!h.all('a').some(a=>a.getAttribute('href')===url));
  assert.equal(h.el.querySelector('a.douyin-work'),null);
});

test('video attachments cannot turn tracking URLs or clips into work links on current and historical recipes',async()=>{
  const work='https://www.douyin.com/video/7000000000000196001', other='https://example.invalid/video';
  for (const [url,clip,expected] of [[work+'?token=PRIVATE',undefined,[]],[work,{start:1,end:3},[]],
    [work,undefined,[work]],[other,{start:1,end:3},[other]]]){
    const recipe={...detail().recipe,assets:[{assetId,role:'reference',clip}]};
    const h=await setup(path=>{
      if(path.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:true});
      if(path.includes('?limit='))return json({items:[],nextCursor:null});
      return json(detail({recipe,media:[{assetId,kind:'video',url,clip,status:'ready'}]}));
    },{},'1');
    for(const rest of [id,id+'/revisions/1']){
      await h.mount(rest);
      assert.equal(h.el.querySelector('a.douyin-work'),null,'an attachment is not the recipe origin');
      if(clip)assert.match(h.el.textContent,/1–3 s/);
      assert.deepEqual(h.all('a').map(a=>a.getAttribute('href')).filter(href=>href?.startsWith('http')),expected);
      h.leave();
    }
  }
});

test('explicit web sources accept only clean Douyin works and cannot fall back to an unvalidated source link',async()=>{
  const work='https://www.douyin.com/video/7000000000000196001';
  for(const url of [work,work+'?token=PRIVATE',work.replace('www','v'),work.replace('www','www:password@www')]){
    const recipe={...detail().recipe,sources:[{sourceId:id2}]};
    const h=await setup(path=>{
      if(path.endsWith('/local/capabilities'))return json({canManageKitchen:true,canAccessFavorites:true});
      if(path.includes('?limit='))return json({items:[],nextCursor:null});
      return json(detail({recipe,sourceRecords:[{id:id2,kind:'web',url}]}));
    },{},'1');
    await h.mount();
    assert.equal(h.el.querySelector('a.douyin-work')?.getAttribute('href'),url===work?work:undefined);
    if(url!==work)assert.ok(!h.all('a').some(a=>a.getAttribute('href')?.includes('douyin.com')));
  }
});

test('a saved recipe title still in Chinese is marked in English; a translated one is not (ADR-0013 §3, Sol review 3)',async()=>{
  const items=[{id,title:{zh:'汤咖喱'},version:1,updatedAt:'2026-12-14T00:00:00.000Z',translations:{title:{en:{text:'Soup curry',origin:'machine'}}}},
    {id:'2b0a1c3d-0000-4000-8000-000000000002',title:{zh:'葱油面'},version:1,updatedAt:'2026-12-14T00:00:00.000Z'}];
  const h=await setup(url=>{assert.match(url,/\/recipes\?limit=20$/);return json({items,nextCursor:null});});
  await h.mount('','en');
  const walk=n=>[n,...(n.children??[]).flatMap(walk)];
  const titles=walk(h.el).filter(n=>n.tagName==='H3').map(n=>[n.textContent,n.getAttribute('data-untranslated')!==null,n.getAttribute('lang')]);
  assert.deepEqual(titles,[['Soup curry',false,null],['葱油面',true,'zh-Hans']]);
});

// The kitchen tags are read-only display hints. Exercise the real lazy page, requests and editor.
const ingredientsOf = names => names.map(zh => ({ name: { zh } }));
const kitchenRecipe = () => ({
  title: { zh: '厨房样例' },
  ingredients: [
    { id, name: { zh: '一把蒜' }, amount: { kind: 'unknown' } },
    { id: id2, name: { zh: '洋葱', en: 'My onion', uk: 'Моя цибуля' }, amount: { kind: 'exact', value: '3.20', unit: '克', raw: '一小块' }, preparation: { zh: '切片' } },
    { id: assetId, name: { zh: '不详配料' }, amount: { kind: 'unknown' } },
    { id: '30000000-0000-4000-8000-000000000001', name: { zh: '辣椒' }, amount: { kind: 'text', raw: '适量' } },
  ],
  steps: [{ id, text: { zh: '全部步骤仍在' } }, { id: id2, text: { zh: '最后拌匀' } }],
});
const caps = canAccessFavorites => json({ canManageKitchen: true, canAccessFavorites });

test('readable recipe keeps the original, amount, steps, hand translations and missing indicators with multilingual suggestions', async () => {
  for (const [lang, group, sub, owner, onion] of [
    ['zh', '葱姜蒜与香草', '蒜头与蒜瓣', '建议主厨', '洋葱'],
    ['en', 'Aromatics and herbs', 'Garlic bulbs and cloves', 'Chef', 'My onion'],
    ['uk', 'Ароматичні овочі й трави', 'Головки й зубчики часнику', 'Шеф', 'Моя цибуля'],
  ]) {
    const recipe = kitchenRecipe(), before = structuredClone(recipe);
    const h = await setup(url => {
      if (url.endsWith('/local/capabilities')) return caps(true);
      if (url.endsWith('/recipes/' + id + '/revisions/3')) return json(detail({ recipe, version: 3,
        translations: { ingredients: { [id2]: { name: { en: { text: 'OVERRIDE' } } } } } }));
      if (url.includes('/kitchen/ingredient-index?')) {
        const entries = recipe.ingredients.map(({ name }) => ({ name }));
        entries[3] = { ...entries[3], state: 'bound', standard: { zh: '干辣椒' } };
        return json({ items: [{ id, kind: 'recipe', version: 3, title: recipe.title, ingredients: entries }], total: 1, nextCursor: null });
      }
      throw Error(url);
    }, {}, '1');
    await h.mount(id + '/revisions/3', lang);
    const rows = h.all('.kb-recipe-ingredient');
    assert.equal(rows.length, 4);
    assert.equal(h.all('.kb-recipe-step').length, 2);
    assert.match(h.all('.kb-recipe-step')[0].textContent, /全部步骤仍在/);
    assert(rows[0].textContent.includes(group) && rows[0].textContent.includes(sub) && rows[0].textContent.includes(owner), rows[0].textContent);
    assert.equal(rows[0].querySelector('[data-kitchen-owner]').getAttribute('data-kitchen-owner'), 'chef');
    assert.equal(rows[1].querySelector('strong').textContent, onion);
    assert.equal(rows[1].querySelector('[data-kitchen-owner]').getAttribute('data-kitchen-owner'), 'helper');
    assert.match(rows[1].textContent, /3\.20/);
    assert.match(rows[1].textContent, /一小块/);
    assert.match(rows[1].textContent, /切片/);
    assert.equal(rows[2].querySelector('[data-kitchen-owner]').getAttribute('data-kitchen-owner'), 'ask');
    assert.equal(rows[3].querySelector('[data-kitchen-subcategory]').getAttribute('data-kitchen-subcategory'), 'dried-chilies');
    if (lang === 'zh') {
      assert.equal(rows[0].querySelector('strong').textContent, '大蒜');
      assert.equal(rows[0].querySelector('.kb-recipe-amount').textContent, '一把');
      assert.match(rows[0].querySelector('.kb-original-name').textContent, /一把蒜/);
    } else {
      assert.match(rows[2].querySelector('[data-untranslated]').textContent, /不详配料/);
    }
    assert.equal(fixture.calls.filter(call => call.url.includes('/kitchen/ingredient-index?')).length, 1);
    assert.deepEqual(recipe, before);
  }
});

test('editor hints follow renames and entry language without modifying name or binding controls', async () => {
  const recipe = kitchenRecipe();
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(false);
    if (url.includes('?limit=')) return json({ items: [], nextCursor: null });
    if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: 1, origin: { originalRecipeVersion: 1 }, current: {} });
    return json(detail({ recipe }));
  }, {}, '1');
  await h.mount();
  const first = () => h.all('.kb-ingredient-name')[0];
  const text = () => first().querySelector('input');
  assert.equal(text().value, '一把蒜');
  assert.match(first().textContent, /大蒜.*一把/);
  h.set(text(), '洋葱'); await h.flush();
  assert.equal(first().querySelector('[data-kitchen-subcategory]').getAttribute('data-kitchen-subcategory'), 'onion');
  h.click('English'); await h.flush();
  assert.equal(text().value, '');
  assert.match(first().textContent, /Vegetables/);
  h.click('中文'); await h.flush();
  assert.equal(text().value, '洋葱');
  assert.equal(fixture.calls.some(c => c.url.includes('/ingredient-index')), false);
  assert.equal(fixture.calls.some(c => c.init.method === 'PUT'), false);
});

const indexSaved = { kind: 'recipe', id, version: 4, title: { zh: '甲菜', uk: 'Перша' },
  ingredients: ingredientsOf(['羊排', '洋葱', '一把蒜', '洋葱']) };
const indexDraft = { kind: 'candidate', id: id2, version: 'd'.repeat(64), title: { zh: '乙菜' }, translatedTitle: { uk: 'Друга' },
  ingredients: ingredientsOf(['羊腩', '葱', '蒜苗', '不明原料']) };
const indexPage = second => ({ items: [second ? indexDraft : indexSaved], total: 2, nextCursor: second ? null : 'c'.repeat(64) + '_1' });
const focusPath = ({ kind, id, version }) => `/kitchen/ingredient-index?kind=${kind}&id=${id}&version=${version}`;
const focusedPage = dish => ({ items: [dish], total: 1, nextCursor: null });
function openFinder(h, open = true) {
  const panel = h.el.querySelector('.kb-ingredient-index');
  assert(panel);
  panel.open = open;
  panel.dispatchEvent({ type: 'toggle' });
  return panel;
}

test('Mac kitchen finder is lazy, reads pages once and distinguishes kinds, cuts and cooks without changing the list search', async () => {
  let stale = false;
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    for (const dish of [indexSaved, indexDraft]) if (url.endsWith(focusPath(dish))) return json(focusedPage(dish));
    if (url.includes('/kitchen/ingredient-index?')) return json(indexPage(url.includes('cursor=')));
    if (url.endsWith('/recipes/' + id + '/revisions/4')) return json(detail({ version: 4, recipe: {
      ...indexSaved, steps: [{ id, text: { zh: '查看完整步骤' } }] } }));
    if (url.endsWith('/favorites/candidates/' + id2)) return json({ id: id2, digest: stale ? 'e'.repeat(64) : indexDraft.version,
      status: 'needs_review', translations: { title: { uk: { text: 'Друга', origin: 'machine' } } },
      recipe: { ...indexDraft, steps: [{ id, text: { zh: '待整理步骤' } }] }, fieldEvidence: 'PRIVATE' });
    if (url.includes('/recipes?') || url.includes('/favorites/items?')) return json({ items: [], nextCursor: null });
    throw Error(url);
  }, {}, '1');
  await h.mount('');
  const indexReads = () => fixture.calls.filter(c => c.url.includes('/kitchen/ingredient-index?'));
  assert.equal(indexReads().length, 0);
  const mainQuery = h.all('input[type="search"]')[0];
  h.set(mainQuery, '原来的词');
  const panel = openFinder(h); await h.flush();
  assert.equal(indexReads().length, 2);
  assert.equal(fixture.calls.filter(c => c.url.includes('/revisions/') || c.url.includes('/candidates/')).length, 0);
  const rows = () => panel.querySelectorAll('.kb-index-result');
  const query = q => h.set(panel.querySelector('.kb-index-query'), q);
  const select = (cls, value) => {
    const el = panel.querySelector('.kb-index-' + cls);
    el.value = value;
    el.dispatchEvent({ type: 'change' });
  };
  assert.match(panel.textContent, /已入库.*待整理/);
  query('羊肉'); assert.equal(rows().length, 2);
  select('group', 'meat');
  select('sub', 'lamb-ribs'); assert.equal(rows().length, 1); assert.match(rows()[0].textContent, /甲菜/);
  select('group', ''); assert.equal(rows().length, 2);
  for (const [q, dish] of [['蒜', '甲菜'], ['葱', '乙菜'], ['洋葱', '甲菜'], ['蒜苗', '乙菜'], ['часник', '甲菜']]) {
    query(q);
    assert.equal(rows().length, 1, q);
    assert(rows()[0].textContent.includes(dish), q);
  }
  query('洋葱'); assert.equal(rows()[0].querySelectorAll('.kb-index-row').length, 2);
  query('蒜'); select('owner', 'helper'); assert.equal(rows().length, 0);
  select('owner', 'chef'); assert.equal(rows().length, 1);
  assert.equal(indexReads().length, 2);
  rows()[0].querySelector('.kb-index-open').click(); await h.flush();
  assert.match(rows()[0].textContent, /查看完整步骤/);
  assert.equal(rows()[0].querySelectorAll('.kb-recipe-ingredient').length, 4);
  select('owner', ''); query('葱');
  rows()[0].querySelector('.kb-index-open').click(); await h.flush();
  assert.match(rows()[0].textContent, /待整理步骤/);
  assert.doesNotMatch(rows()[0].textContent, /PRIVATE/);
  stale = true; query('蒜苗');
  rows()[0].querySelector('.kb-index-open').click(); await h.flush();
  assert.doesNotMatch(rows()[0].textContent, /待整理步骤/);
  assert(rows()[0].querySelector('[role="alert"]'));
  assert.deepEqual(indexReads().slice(2).map(c => c.url.slice(c.url.indexOf('/kitchen/'))),
    [indexSaved, indexDraft, indexDraft].map(focusPath));
  assert.equal(mainQuery.value, '原来的词');
  openFinder(h, false); await h.flush();
  assert.equal(rows().length, 0);
});

test('English finder counts use singular for a single draft, recipe and ingredient row', async () => {
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    if (url.includes('/kitchen/ingredient-index?')) return json(focusedPage({ ...indexDraft, ingredients: ingredientsOf(['葱']) }));
    return json({ items: [], nextCursor: null });
  }, {}, '1');
  await h.mount('', 'en');
  const panel = openFinder(h); await h.flush();
  assert.equal(panel.querySelector('.kb-index-status').querySelector('strong').textContent, '0 saved · 1 draft · 1 ingredient row');
  assert.equal(panel.querySelector('.kb-index-count').textContent, '1 recipe · 1 matching row');
});

test('finder waits for current index eligibility even when the old candidate detail still says needs_review', async () => {
  const focused = defer();
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    if (url.endsWith(focusPath(indexDraft))) return focused.promise;
    if (url.includes('/kitchen/ingredient-index?limit=')) return json(focusedPage(indexDraft));
    if (url.endsWith('/favorites/candidates/' + id2)) return json({ id: id2, digest: indexDraft.version,
      status: 'needs_review', recipe: { ...indexDraft, steps: [{ id, text: { zh: '已过期的步骤' } }] } });
    return json({ items: [], nextCursor: null });
  }, {}, '1');
  await h.mount('');
  const panel = openFinder(h); await h.flush();
  panel.querySelector('.kb-index-open').click(); await h.flush();
  assert.doesNotMatch(panel.textContent, /已过期的步骤/);
  focused.resolve(json({ error: { code: 'INDEX_CHANGED', message: 'PRIVATE' } }, 409));
  await h.flush();
  assert.match(panel.querySelector('[role="alert"]').textContent, /重新读取/);
  assert.doesNotMatch(panel.textContent, /已过期的步骤|PRIVATE/);
});

test('a rate-limited finder or detail gives a localized wait instead of a stale-recipe message',async()=>{
  for(const [lang,note] of [['zh',/读取过于频繁.*2 分钟/],['en',/Too many requests.*2 min/],['uk',/Забагато запитів.*2 хв/]]){
    for(const step of ['library','detail','check']){
      const refused=()=>json({errors:[{code:'rate_limited',message:'private text'}]},429,{'Retry-After':'79'});
      const h=await setup(url=>{
        if(url.endsWith('/local/capabilities'))return caps(true);
        if(url.includes('/kitchen/ingredient-index?limit='))return step==='library'?refused():json(focusedPage(indexSaved));
        if(url.endsWith(focusPath(indexSaved)))return step==='check'?refused():json(focusedPage(indexSaved));
        if(url.endsWith('/recipes/'+id+'/revisions/4'))return step==='detail'?refused():json(detail({version:4,recipe:indexSaved}));
        return json({items:[],nextCursor:null});
      },{},'1');
      await h.mount('',lang);
      const panel=openFinder(h);await h.flush();
      if(step!=='library'){panel.querySelector('.kb-index-open').click();await h.flush()}
      const alert=panel.querySelector('[role="alert"]');
      assert.match(alert.textContent,note,step+' '+lang);
      assert.doesNotMatch(alert.textContent,/private text/);
      assert.equal(panel.querySelectorAll('.kb-recipe-ingredient').length,0);
    }
  }
});
test('finder rejects a changed binding even when recipe version and raw ingredient names still match', async () => {
  const changed = { ...indexSaved, ingredients: indexSaved.ingredients.map(row =>
    row.name.zh === '洋葱' ? { ...row, state: 'undetermined' } : row) };
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    if (url.endsWith(focusPath(indexSaved))) return json(focusedPage(changed));
    if (url.includes('/kitchen/ingredient-index?limit=')) return json(focusedPage(indexSaved));
    if (url.endsWith('/recipes/' + id + '/revisions/4')) return json(detail({ version: 4, recipe: indexSaved }));
    return json({ items: [], nextCursor: null });
  }, {}, '1');
  await h.mount('');
  const panel = openFinder(h); await h.flush();
  panel.querySelector('.kb-index-open').click(); await h.flush();
  assert.equal(panel.querySelectorAll('.kb-recipe-ingredient').length, 0);
  assert.match(panel.querySelector('[role="alert"]').textContent, /重新读取/);
});

async function finderWithDetail(dish, recipe, translations, lang) {
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    if (url.includes('/kitchen/ingredient-index?')) return json(focusedPage(dish));
    if (url.endsWith('/recipes/' + id + '/revisions/4')) return json(detail({ version: 4, recipe, translations }));
    return json({ items: [], nextCursor: null });
  }, {}, '1');
  await h.mount('', lang);
  const panel = openFinder(h); await h.flush();
  return { ...h, panel, async expand() {
    const start = fixture.calls.length;
    panel.querySelector('.kb-index-open').click(); await h.flush();
    assert.deepEqual(fixture.calls.slice(start).map(c => [c.init.method ?? 'GET', c.url.split('/knowledge')[1]]).sort(),
      [['GET', '/recipes/' + id + '/revisions/4'], ['GET', focusPath(dish)]].sort());
  } };
}

test('only explicit review filters also search substrings of recorded and translated ingredient names', async () => {
  const dish = { ...indexSaved, ingredients: [
    { name: { zh: '疑似蒜瓣' }, translatedName: { en: 'Possibly a garlic clove', uk: 'Можливо, зубчик часнику' } },
    { name: { zh: '青蒜', en: 'Green garlic', uk: 'Молодий часник' }, state: 'bound', standard: { zh: '蒜薹' } },
    ...ingredientsOf(['大蒜', '洋葱', '羊腩（示例用整扇羊排）', '羊排']),
  ] };
  const { panel, set, click } = await finderWithDetail(dish, undefined, undefined, 'zh');
  const reads = fixture.calls.length;
  const select = (key, value) => {
    const control = panel.querySelector('.kb-index-' + key);
    control.value = value; control.dispatchEvent({ type: 'change' });
  };
  const results = text => {
    set(panel.querySelector('.kb-index-query'), text);
    return panel.querySelectorAll('.kb-index-row').map(row => row.querySelector('strong').textContent);
  };
  const queries = ['蒜', ' GARLIC ', 'Часник'];
  for (const text of queries) assert.deepEqual(results(text), ['大蒜'], text);
  select('owner', 'ask');
  assert.deepEqual(results('蒜'), []);
  select('sub', '?');
  for (const text of queries) assert.deepEqual(results(text), ['疑似蒜瓣', '蒜苗'], text);
  assert.match(panel.querySelector('.kb-index-count').textContent, /原称.*译名/);
  assert.match(panel.querySelector('.kb-index-results').textContent, /食材待辨认.*先问主厨.*青蒜.*子类待核.*先问主厨/);
  assert.deepEqual(results('蒜薹'), []);
  select('group', '?');
  for (const text of queries) assert.deepEqual(results(text), ['疑似蒜瓣'], text);
  click('蒜');
  assert.equal(panel.querySelector('.kb-index-group').value, '?');
  assert.equal(panel.querySelectorAll('.kb-index-row').length, 1);
  assert.deepEqual(results('蒜头'), []);
  click('改查“蒜”');
  assert.equal(panel.querySelector('.kb-index-group').value, '?');
  assert.equal(panel.querySelector('.kb-index-row').querySelector('strong').textContent, '疑似蒜瓣');
  select('owner', 'helper');
  assert.deepEqual(results('蒜头'), []);
  assert.equal(panel.querySelector('.kb-index-results').querySelector('button'), null);
  click('清空筛选');
  assert.doesNotMatch(panel.querySelector('.kb-index-count').textContent, /原称/);
  assert.deepEqual(results('葱'), []);
  assert.deepEqual(results('羊排'), ['羊排']);
  assert.equal(fixture.calls.length, reads);
});

test('contradictory translations cannot override a catalog search and remain visible for review', async () => {
  const dish = { ...indexSaved, ingredients: [
    { name: { zh: '羊前腿肉' }, translatedName: { en: 'Hind leg of lamb or mutton' } },
    { name: { zh: '羊肚菌' }, translatedName: { en: 'Lamb' } },
    { name: { zh: '羊腩（示范羊排）' }, translatedName: { en: 'Lamb ribs' } },
    { name: { zh: '生抽' }, translatedName: { en: 'Dark soy sauce' } },
    { name: { zh: '蒜瓣' }, translatedName: { en: 'Garlic bulb' } },
    { name: { zh: '未注明香草' }, translatedName: { en: 'Unnamed herb' } },
  ] };
  const { panel, set } = await finderWithDetail(dish, undefined, undefined, 'en');
  const rows = text => {
    set(panel.querySelector('.kb-index-query'), text);
    return panel.querySelectorAll('.kb-index-row').map(row => row.querySelector('strong').textContent);
  };
  for (const q of ['Hind leg of lamb or mutton', 'Lamb ribs', 'Dark soy sauce', 'Garlic bulb']) assert.deepEqual(rows(q), [], q);
  assert.deepEqual(rows('Lamb'), ['Lamb or mutton foreleg meat', '羊腩（示范羊排）']);
  assert.deepEqual(rows('羊肚菌'), ['Morels']);
  assert.deepEqual(rows('生抽'), ['Light soy sauce']);
  assert.deepEqual(rows('蒜瓣'), ['Garlic cloves']);
  assert.deepEqual(rows('Unnamed herb'), ['Unnamed herb']);
  const sub = panel.querySelector('.kb-index-sub');
  sub.value = '?'; sub.dispatchEvent({ type: 'change' });
  assert.deepEqual(rows('Lamb ribs'), ['羊腩（示范羊排）']);
  assert.match(panel.querySelector('.kb-index-row').textContent, /Lamb ribs.*Check subtype.*Ask the chef/);
  assert.deepEqual(rows('Hind leg'), ['Lamb or mutton foreleg meat']);
});

test('a conflicting translation requires the chef across languages in the finder and the opened recipe', async () => {
  const wrong = 'Hind leg of lamb or mutton';
  for (const handwritten of [true, false]) {
    const name = handwritten ? { zh: '羊前腿肉', en: wrong } : { zh: '羊前腿肉' };
    const dish = { ...indexSaved, ingredients: [{ name, translatedName: handwritten ? undefined : { en: wrong } }] };
    const recipe = { title: dish.title, ingredients: [{ id, name, amount: { kind: 'exact', value: '200', unit: 'g' } }] };
    const translations = handwritten ? undefined : { ingredients: { [id]: { name: { en: { text: wrong, origin: 'machine' } } } } };
    for (const [lang, title, warning] of [['zh', '羊前腿肉', '译名待核'], ['en', 'Lamb or mutton foreleg meat', 'Check translation'],
      ['uk', "М'ясо передньої баранячої ноги", 'Уточнити переклад']]) {
      const { panel, expand } = await finderWithDetail(dish, recipe, translations, lang);
      await expand();
      for (const selector of ['.kb-index-row', '.kb-recipe-ingredient']) {
        const row = panel.querySelector(selector);
        assert.equal(row.querySelector('strong').textContent, title);
        assert(row.querySelector('[data-kitchen-owner="ask"]'), lang);
        assert(row.querySelector('[data-kitchen-subcategory=""]'), lang);
        assert(row.textContent.includes(warning) && row.textContent.includes(wrong), row.textContent);
        assert(row.textContent.includes('羊前腿肉'));
      }
      assert.equal(panel.querySelector('.kb-recipe-amount').textContent, '200 g');
    }
  }
});

test('a recipe without index access checks its own sidecar without guessing a missing translation', async () => {
  const recipe = { title: indexSaved.title, ingredients: [{ id, name: { zh: '羊前腿肉' } }, { id: id2, name: { zh: '洋葱' } }] };
  const translations = { ingredients: { [id]: { name: { uk: { text: 'Задня бараняча нога', origin: 'machine' } } } } };
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(false);
    if (url.endsWith('/revisions/3')) return json(detail({ recipe, version: 3, translations }));
    throw Error(url);
  }, {}, '1');
  await h.mount(id + '/revisions/3', 'uk');
  const [bad, missing] = h.all('.kb-recipe-ingredient');
  assert(bad.querySelector('[data-kitchen-owner="ask"]'));
  assert.equal(bad.querySelector('strong').textContent, "М'ясо передньої баранячої ноги");
  assert.match(bad.textContent, /Уточнити переклад.*Задня бараняча нога/);
  assert.equal(missing.querySelector('strong').textContent, '洋葱');
  assert(missing.querySelector('[data-untranslated]'));
  assert(missing.querySelector('[data-kitchen-owner="helper"]'));
  assert(!fixture.calls.some(call => call.url.includes('/ingredient-index')));
});

test('general labels, compatible specifications and authored names retain their usable bindings', async () => {
  const dish = { ...indexSaved, ingredients: [
    { name: { zh: '羊前腿肉' }, translatedName: { en: 'Lamb' } },
    { name: { zh: '羊腿' }, translatedName: { en: 'Leg of lamb or mutton' }, state: 'bound', standard: { zh: '羊前腿肉' } },
    { name: { zh: '羊前腿', en: 'Foreleg of lamb or mutton' }, translatedName: { en: 'Hind leg of lamb or mutton' } },
    { name: { zh: '葱' }, translatedName: { en: 'Spring onion' } },
    { name: { zh: '辣椒' }, translatedName: { en: 'Dried chilies' }, state: 'bound', standard: { zh: '干辣椒' } },
  ] };
  const { panel, set } = await finderWithDetail(dish, undefined, undefined, 'en');
  set(panel.querySelector('.kb-index-query'), '羊肉');
  assert.equal(panel.querySelectorAll('[data-kitchen-owner="helper"]').length, 3);
  set(panel.querySelector('.kb-index-query'), '葱');
  assert.equal(panel.querySelector('.kb-index-row').querySelector('strong').textContent, 'Spring onion');
  set(panel.querySelector('.kb-index-query'), '干辣椒');
  assert(panel.querySelector('[data-kitchen-subcategory="dried-chilies"]'));
  assert.doesNotMatch(panel.querySelector('.kb-index-results').textContent, /Check translation/);
});

test('a broad translation of a qualified cut is allowed, but lamb cannot become morels', async () => {
  const dish = { ...indexSaved, ingredients: [
    { name: { zh: '羊前腿肉（带皮）' }, translatedName: { en: 'Leg of lamb or mutton' } },
    { name: { uk: 'Баранина' }, translatedName: { en: 'Morels' } },
  ] };
  const { panel } = await finderWithDetail(dish, undefined, undefined, 'en');
  const [leg, sheep] = panel.querySelectorAll('.kb-index-row');
  assert.equal(leg.querySelector('strong').textContent, 'Leg of lamb or mutton');
  assert.doesNotMatch(leg.textContent, /Check translation/);
  assert.equal(sheep.querySelector('strong').textContent, 'Баранина');
  assert.match(sheep.textContent, /Check translation.*Morels.*Ask the chef/);
});

test('a missing garlic bulb offers a separate garlic search without assuming whole bulbs', async () => {
  for (const [lang, bulb, broader] of [
    ['zh', '蒜头', '大蒜'], ['en', 'Garlic bulb', 'Garlic'], ['uk', 'Головка часнику', 'Часник'],
  ]) {
    const { panel, set } = await finderWithDetail(indexSaved, undefined, undefined, lang);
    const input = panel.querySelector('.kb-index-query');
    set(input, bulb);
    assert.equal(panel.querySelectorAll('.kb-index-row').length, 0);
    const action = panel.querySelector('.kb-index-results').querySelector('button');
    assert(action?.textContent.includes(broader), lang);
    action.click();
    assert.equal(input.value, broader);
    assert.equal(panel.querySelectorAll('.kb-index-row').length, 1);
    assert.equal(panel.querySelector('.kb-index-row').querySelector('strong').textContent, broader);
  }
});

test('finder checks the visible title and each row translation against the parallel detail read', async () => {
  const machine = text => ({ text, origin: 'machine' });
  const dish = { ...indexSaved, translatedTitle: { en: 'Broth' }, ingredients: [
    { name: { zh: '葱' }, translatedName: { en: 'Scallion' } },
    { name: { zh: '葱' }, translatedName: { en: 'Spring onion' } },
    { name: { zh: '姜', en: 'My ginger' } },
  ] };
  const recipe = { title: dish.title, ingredients: dish.ingredients.map(({ name }, i) => ({ id: [id, id2, assetId][i], name })) };
  const translations = { title: { en: machine('Broth') }, ingredients: {
    [id2]: { name: { en: machine('Spring onion') } }, [id]: { name: { en: machine('Scallion') } },
    [assetId]: { name: { en: machine('Ignored by the handwritten name') } },
  } };
  for (const change of ['row', 'missing', 'title', 'original title', 'unchanged']) {
    const copy = structuredClone(translations);
    if (change === 'row') copy.ingredients[id2].name.en = machine('Onion');
    if (change === 'missing') delete copy.ingredients[id];
    if (change === 'title') copy.title.en = machine('Soup');
    const saved = change === 'original title' ? { ...recipe, title: { zh: '另一道菜' } } : recipe;
    const { panel, expand } = await finderWithDetail(dish, saved, copy, 'en');
    await expand();
    const preview = panel.querySelector('.kb-index-preview');
    if (change === 'unchanged') assert.deepEqual(preview.querySelectorAll('strong').map(n => n.textContent),
      ['Scallion', 'Spring onion', 'My ginger']);
    else {
      assert.equal(preview.querySelectorAll('.kb-recipe-ingredient').length, 0, change);
      assert.match(preview.querySelector('[role="alert"]').textContent, /Refresh/);
    }
  }
});

test('finder and details separate the short name and count from handwritten and translated phrases', async () => {
  const name = { zh: '两瓣蒜', en: 'Two cloves of garlic' };
  const dish = { ...indexSaved, ingredients: [{ name, translatedName: { uk: 'Два зубчики часнику' } }] };
  const recipe = { title: dish.title, ingredients: [{ id, name }] };
  const translations = { ingredients: { [id]: { name: { uk: { text: 'Два зубчики часнику', origin: 'machine' } } } } };
  for (const [lang, short, count, raw] of [
    ['en', 'Garlic', '2 cloves', 'Two cloves of garlic'], ['uk', 'Часник', '2 зубчики', 'Два зубчики часнику'],
  ]) {
    const { panel, expand } = await finderWithDetail(dish, recipe, translations, lang);
    await expand();
    for (const selector of ['.kb-index-row', '.kb-recipe-ingredient']) {
      const row = panel.querySelector(selector);
      assert.equal(row.querySelector('strong').textContent, short);
      assert.equal(row.querySelector('.kb-original-name').querySelector('span').textContent, raw);
      assert.equal(row.textContent.split(count).length, 2);
      assert(!row.textContent.includes(raw + ' · ' + count));
    }
  }
});

test('a short translation and a separate recorded weight do not hide a count in the source name', async () => {
  const name = { zh: '两瓣蒜', en: 'Garlic' };
  const dish = { ...indexSaved, ingredients: [{ name }] };
  const recipe = { title: dish.title, ingredients: [{ id, name, amount: { kind: 'exact', value: '10', unit: 'g' } }] };
  const { panel, expand } = await finderWithDetail(dish, recipe, undefined, 'en');
  await expand();
  const row = panel.querySelector('.kb-recipe-ingredient');
  assert.equal(row.querySelector('.kb-recipe-amount').textContent, '10 g');
  for (const entry of [panel.querySelector('.kb-index-row'), row]) {
    assert.equal(entry.querySelector('strong').textContent, 'Garlic');
    assert.match(entry.textContent, /两瓣蒜/);
    assert.match(entry.textContent, /2 cloves/);
  }
});

test('legacy names keep different cuts in English and Ukrainian details without duplicating explicit preparation', async () => {
  const dish = { ...indexSaved, ingredients: ingredientsOf(['蒜片', '蒜末', '蒜片']) };
  const recipe = { title: dish.title, ingredients: [
    { id, name: { zh: '蒜片' } }, { id: id2, name: { zh: '蒜末' } },
    { id: assetId, name: { zh: '蒜片' }, preparation: { en: 'Slice after steaming', uk: 'Нарізати скибочками після обробки парою' } },
  ] };
  for (const [lang, slice, mince] of [['en', 'Slice', 'Mince'], ['uk', 'Нарізати скибочками', 'Дрібно посікти']]) {
    const { panel, expand } = await finderWithDetail(dish, recipe, undefined, lang);
    await expand();
    const rows = panel.querySelectorAll('.kb-recipe-ingredient');
    for (const [i, form] of [slice, mince].entries()) {
      assert(rows[i].textContent.includes(form), rows[i].textContent);
      assert.equal(rows[i].querySelector('[data-untranslated]').textContent, recipe.ingredients[i].name.zh);
    }
    assert(rows[2].textContent.includes(recipe.ingredients[2].preparation[lang]));
    assert.equal(rows[2].textContent.split(slice).length, 2);
  }
});

test('contradictory historical links keep the recorded ingredient searchable and out of helper suggestions', async () => {
  const bound = (zh, standard) => ({ name: { zh }, state: 'bound', standard: { zh: standard } });
  const dish = { ...indexSaved, ingredients: [bound('葱花', '洋葱'), bound('一把蒜', '蒜薹'), bound('蒜苗', '蒜薹'),
    bound('白胡椒', '白胡椒粒'), bound('辣椒', '干辣椒'), bound('两斤排骨', '猪排骨'),
    bound('排骨（肉种待核）', '猪排骨'), bound('羊前腿肉（可能改用羊排）', '羊腿')] };
  const recipe = { title: dish.title, ingredients: dish.ingredients.map(({ name }, i) => ({ id: String(i), name })) };
  const { panel, set, expand } = await finderWithDetail(dish, recipe, undefined, 'zh');
  const query = text => {
    set(panel.querySelector('.kb-index-query'), text);
    return panel.querySelectorAll('.kb-index-row').map(row => {
      const tag = row.querySelector('[data-kitchen-owner]');
      return [tag.getAttribute('data-kitchen-subcategory'), tag.getAttribute('data-kitchen-owner')];
    });
  };
  for (const term of ['葱花', '葱', 'Scallion', '一把蒜', '蒜', 'Часник', '蒜苗']) assert.deepEqual(query(term), [['', 'ask']], term);
  for (const term of ['洋葱', '蒜薹', '猪排骨', '羊腿', '羊排']) assert.deepEqual(query(term), [], term);
  assert.deepEqual(query('排骨'), [['', 'ask'], ['', 'ask']]);
  assert.deepEqual(query('羊前腿肉'), [['', 'ask']]);
  assert.deepEqual(query('白胡椒粒'), [['whole-spices', 'chef']]);
  assert.deepEqual(query('干辣椒'), [['dried-chilies', 'chef']]);
  await expand();
  const rows = panel.querySelectorAll('.kb-recipe-ingredient');
  for (const row of rows.slice(0, 3)) {
    assert.match(row.textContent, /子类待核.*先问主厨/);
    assert.doesNotMatch(row.textContent, /洋葱|蒜薹/);
  }
});

async function boundSearch(pairs) {
  const ingredients = pairs.map(([zh, standard]) => ({ name: { zh }, state: 'bound', standard: { zh: standard } }));
  const { panel, set } = await finderWithDetail({ ...indexSaved, ingredients }, undefined, undefined, 'zh');
  return text => {
    set(panel.querySelector('.kb-index-query'), text);
    return panel.querySelectorAll('.kb-index-row').map(row => {
      const tag = row.querySelector('[data-kitchen-owner]');
      const recorded = row.querySelector('.kb-original-name')?.querySelector('span') ?? row.querySelector('strong');
      return [recorded.textContent, tag.getAttribute('data-kitchen-subcategory'), tag.getAttribute('data-kitchen-owner')];
    });
  };
}

test('a shared lamb subgroup cannot resolve the alternatives in a recipe or assign them to a helper', async () => {
  const front = '羊前腿或羊前腿肉', either = '羊前腿肉或羊后腿肉';
  const rows = await boundSearch([[front, '羊后腿'], [either, '羊腿']]);
  assert.deepEqual(rows('羊后腿'), [[either, 'lamb-leg', 'ask']]);
  assert.deepEqual(rows('羊前腿'), [[front, 'lamb-leg', 'ask'], [either, 'lamb-leg', 'ask']]);
});

test('opposite soy sauce bindings cannot replace a named sauce but a generic sauce can be specified', async () => {
  const rows = await boundSearch([['生抽', '鸡饭老抽'], ['鸡饭老抽', '海天金标生抽'], ['酱油', '鸡饭老抽'], ['生抽', '海天金标生抽']]);
  for (const q of ['生抽', 'Light soy sauce', 'Світлий соєвий соус']) {
    assert.deepEqual(rows(q), [['生抽', '', 'ask'], ['生抽', 'soy-sauce', 'chef']], q);
  }
  for (const q of ['老抽', 'Dark soy sauce', 'Темний соєвий соус']) {
    assert.deepEqual(rows(q), [['鸡饭老抽', '', 'ask'], ['酱油', 'soy-sauce', 'chef']], q);
  }
  assert.deepEqual(rows('海天金标生抽'), [['生抽', 'soy-sauce', 'chef']]);
});

test('a garlic bulb and cloves conflict in either direction while generic garlic can be specified', async () => {
  const rows = await boundSearch([['蒜头', '蒜瓣'], ['大蒜瓣', '蒜头'], ['大蒜', '蒜瓣']]);
  for (const q of ['蒜头', 'Garlic bulb', 'Головка часнику']) assert.deepEqual(rows(q), [['蒜头', '', 'ask']], q);
  for (const q of ['蒜瓣', 'Garlic cloves', 'Зубчики часнику']) {
    assert.deepEqual(rows(q), [['大蒜瓣', '', 'ask'], ['大蒜', 'garlic', 'chef']], q);
  }
});

test('the same leg subgroup cannot turn a foreleg into a hind leg, but a generic leg may be specified', async () => {
  const rows = await boundSearch([['羊前腿', '羊后腿'], ['羊肉后腿肉', '羊前腿肉'], ['羊腿', '羊前腿肉']]);
  for (const q of ['羊前腿', 'Foreleg of lamb or mutton', 'Передня бараняча нога']) {
    assert.deepEqual(rows(q), [['羊前腿', '', 'ask'], ['羊腿', 'lamb-leg', 'helper']], q);
  }
  for (const q of ['羊后腿', 'Hind leg of lamb or mutton', 'Задня бараняча нога']) {
    assert.deepEqual(rows(q), [['羊肉后腿肉', '', 'ask']], q);
  }
  assert.deepEqual(rows('羊后腿肉'), [['羊肉后腿肉', '', 'ask']]);
  assert.deepEqual(rows('羊前腿肉'), [['羊腿', 'lamb-leg', 'helper']]);
});

test('old purchase bindings cannot settle ambiguous lamb cuts or assign them to a helper', async () => {
  const ambiguous = '羊腩（示例用整扇羊排）';
  const bound = (zh, standard) => ({ name: { zh }, state: 'bound', standard: { zh: standard } });
  const dish = { ...indexSaved, ingredients: [bound(ambiguous, '羊排'), bound(ambiguous, '羊腿'), bound('羊腩', '羊腿'),
    bound('羊排', '羊排'), bound('羊腿', '羊腿')] };
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    if (url.includes('/kitchen/ingredient-index?')) return json(focusedPage(dish));
    return json({ items: [], nextCursor: null });
  }, {}, '1');
  await h.mount('');
  const panel = openFinder(h); await h.flush();
  const rows = text => {
    h.set(panel.querySelector('.kb-index-query'), text);
    return panel.querySelectorAll('.kb-index-row').map(row => {
      const tag = row.querySelector('[data-kitchen-owner]');
      return [tag.getAttribute('data-kitchen-subcategory'), tag.getAttribute('data-kitchen-owner')];
    });
  };
  assert.deepEqual(rows('羊肉'), [['', 'ask'], ['', 'ask'], ['', 'ask'], ['lamb-ribs', 'ask'], ['lamb-leg', 'helper']]);
  for (const text of ['羊腩', 'lamb breast', 'бараняча грудинка']) {
    assert.deepEqual(rows(text), [['', 'ask'], ['', 'ask'], ['', 'ask']], text);
    assert.match(panel.textContent, /羊腩（示例用整扇羊排）.*子类待核.*先问主厨/);
  }
  assert.deepEqual(rows('羊排'), [['lamb-ribs', 'ask']]);
  assert.deepEqual(rows('羊腿'), [['lamb-leg', 'helper']]);
  h.set(panel.querySelector('.kb-index-query'), '');
  const sub = panel.querySelector('.kb-index-sub');
  sub.value = 'lamb-breast'; sub.dispatchEvent({ type: 'change' });
  assert.equal(panel.querySelectorAll('.kb-index-row').length, 0);
  panel.querySelector('.kb-index-check-names').click();
  assert.equal(panel.querySelectorAll('.kb-index-row').length, 3);
});

test('finder protects the buyer boundary and throws away partial results when a version changes or access ends', async () => {
  const buyer = await setup(url => url.endsWith('/local/capabilities') ? caps(false) : json({ items: [], nextCursor: null }), {}, '1');
  await buyer.mount('');
  assert.equal(buyer.all('.kb-ingredient-index').length, 0);
  assert(!fixture.calls.some(c => c.url.includes('ingredient-index')));
  let retry = false;
  const late = defer();
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    if (url.includes('/kitchen/ingredient-index?')) {
      if (retry) return late.promise;
      return url.includes('cursor=') ? json({ error: { code: 'INDEX_CHANGED', message: 'PRIVATE' } }, 409) : json(indexPage(false));
    }
    return json({ items: [], nextCursor: null });
  }, {}, '1');
  await h.mount('');
  const panel = openFinder(h); await h.flush();
  assert.equal(panel.querySelectorAll('.kb-index-result').length, 0);
  assert.doesNotMatch(panel.textContent, /PRIVATE|甲菜/);
  assert.match(panel.querySelector('[role="alert"]').textContent, /更新/);
  retry = true; panel.querySelector('.kb-index-refresh').click(); await h.flush();
  const signal = fixture.calls.at(-1).init.signal;
  fixture.auth++; fixture.authHooks.forEach(fn => fn());
  assert(signal.aborted);
  late.resolve(json({ items: [indexSaved], total: 1, nextCursor: null })); await h.flush();
  assert.doesNotMatch(h.el.textContent, /甲菜/);
});

test('saved editor only uses same-version bindings and drops the suggestion when the source name changes', async () => {
  for (const version of [1, 2]) {
    const recipe = kitchenRecipe();
    recipe.ingredients[3].ingredientId = id;
    const h = await setup(url => {
      if (url.endsWith('/local/capabilities')) return caps(true);
      if (url.endsWith('/ingredients/' + id)) return json({ id, version: 1, ingredient: { name: { zh: '干辣椒' } } });
      if (url.endsWith('/classification')) return json({ recipeId: id, version, rows: [{
        rowId: recipe.ingredients[3].id, binding: { state: 'bound', ingredientId: id, standardName: '干辣椒' },
      }] });
      if (url.includes('?limit=')) return json({ items: [], nextCursor: null });
      if (url.endsWith('/adoption')) return json({ recipeId: id, recipeVersion: 1, origin: { originalRecipeVersion: 1 }, current: {} });
      return json(detail({ recipe }));
    }, {}, '1');
    await h.mount();
    const cell = h.all('.kb-ingredient-name')[3];
    const sub = () => cell.querySelector('[data-kitchen-subcategory]').getAttribute('data-kitchen-subcategory');
    if (version === 1) assert.equal(sub(), 'dried-chilies'); else assert.notEqual(sub(), 'dried-chilies');
    h.set(cell.querySelector('input'), '洋葱'); await h.flush();
    assert.equal(sub(), 'onion');
    assert(cell.querySelector('[data-testid="row-binding"]'));
  }
});

test('buyer opens a draft and a frozen recipe with names only, without extra rows, index requests or private binding data', async () => {
  const recipe = kitchenRecipe(), digest = 'c'.repeat(64);
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(false);
    if (url.includes('/favorites/items?')) return json({ items: [{ candidateSummary: {
      candidateId: id2, digest, status: 'needs_review', ingredientCount: 4, stepCount: 2, title: recipe.title,
    } }], nextCursor: null });
    if (url.includes('/recipes?')) return json({ items: [], nextCursor: null });
    if (url.endsWith('/favorites/candidates/' + id2)) return json({ id: id2, digest, recipe, status: 'needs_review' });
    if (url.endsWith('/recipes/' + id + '/revisions/3')) return json(detail({ recipe, version: 3 }));
    throw Error('unexpected ' + url);
  }, {}, '1');
  await h.mount('');
  const draft = h.el.querySelector('.kb-inbox-item');
  draft.open = true; draft.dispatchEvent({ type: 'toggle' }); await h.flush();
  const check = () => {
    const list = h.el.querySelector('.kb-recipe-ingredients');
    assert.equal(list.querySelectorAll('li').length, 4);
    assert.equal(list.querySelectorAll('[data-kitchen-owner]').length, 4);
    assert.equal(fixture.calls.some(c => c.url.includes('ingredient-index')), false);
    assert(!list.querySelector('[data-kitchen-subcategory="dried-chilies"]'));
  };
  check();
  await h.mount(id + '/revisions/3');
  check();
});

test('finder offers named but unresolved cuts separately and does not present an uncertain species as known', async () => {
  const h = await setup(url => {
    if (url.endsWith('/local/capabilities')) return caps(true);
    if (url.includes('/kitchen/ingredient-index?')) return json({ items: [{ ...indexSaved, ingredients: [
      { name: { zh: '羊腩（部位待核）' }, state: 'undetermined' },
      { name: { zh: '排骨' }, state: 'bound', standard: { zh: '猪排骨' } },
      { name: { zh: '猪排骨' }, state: 'bound', standard: { zh: '猪排骨' } },
    ] }], total: 1, nextCursor: null });
    return json({ items: [], nextCursor: null });
  }, {}, '1');
  await h.mount('');
  const panel = openFinder(h); await h.flush();
  const sub = panel.querySelector('.kb-index-sub');
  sub.value = 'lamb-breast'; sub.dispatchEvent({ type: 'change' });
  assert.equal(panel.querySelectorAll('.kb-index-result').length, 0);
  panel.querySelector('.kb-index-check-names').click();
  assert.match(panel.querySelector('.kb-index-result').textContent, /羊腩.*子类待核/);
  h.set(panel.querySelector('.kb-index-query'), '排骨');
  assert.equal(panel.querySelectorAll('.kb-index-row').length, 2);
  const unverified = panel.querySelector('.kb-index-row');
  assert.match(unverified.textContent, /畜肉.*子类待核/);
  assert.doesNotMatch(unverified.textContent, /猪排/);
});
