import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const vr = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(vr.resolve('esbuild')));
const temp = await mkdtemp(join(tmpdir(), 'team-saved-'));
after(() => rm(temp, { recursive: true, force: true }));
const bundle = await esbuild.build({
  stdin: { contents: `export {render as menu} from './src/pages/menu';
    export {mountShell} from './src/shell';
    export {render as login} from './src/pages/admin';
    export {createPlanSelection} from './src/plan-selection';
    export {getTeamMealsApi} from './src/api/team-meals';
    export {projectTeamMeals} from '@canteenos/core';
    export {renderTeamDetails} from './src/pages/team-details';
    export {render as prep} from './src/pages/prep';
    export {render as dishes} from './src/pages/dishes';
    export {ensureKitchenAccess} from './src/admin/local-access';
    export {clearToken} from './src/admin/token';`, resolveDir: new URL('..', import.meta.url).pathname },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: {'.css':'empty'},
  define: { __APP_VERSION__:'"test"', 'import.meta.env': JSON.stringify({BASE_URL: '/', VITE_LOCAL_MODE: '1', VITE_WORKER_URL: 'https://fixture.invalid'}) },
});
await writeFile(join(temp, 'pages.mjs'), bundle.outputFiles[0].text);
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:true,languages:['zh']}});
const pages = await import(pathToFileURL(join(temp, 'pages.mjs')));
const session = new Map();
globalThis.sessionStorage = { getItem: k => session.get(k) ?? null, removeItem: k => session.delete(k) };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.document = { documentElement:new Element('html'), body: new Element('body'), createElement: t => new Element(t), createTextNode: t => new Element('',t) };
globalThis.window = { addEventListener(){}, removeEventListener(){} };
globalThis.location = { hash:'#/menu' };
const revision = 'a'.repeat(40), planId = 'week-new';

test('Mac menu and prep login links only forward the validated plan after sign-in', async t => {
  const oldLocation = globalThis.location, oldHistory = globalThis.history;
  const seen = [];
  t.after(() => {
    globalThis.location = oldLocation;
    globalThis.history = oldHistory;
    delete sessionStorage.setItem;
    pages.clearToken();
  });
  sessionStorage.setItem = (k, v) => session.set(k, v);
  globalThis.history = { replaceState(_, __, url) { location.hash = url; } };
  for (const page of ['menu', 'prep', 'prep/2026-12-24/dinner']) {
    pages.clearToken();
    const rest = 't/' + 'T'.repeat(43) + '/' + page;
    globalThis.location = { hash: '#/admin/' + rest, replace(url) { seen.push(url); } };
    const el = new Element('section');
    await pages.login(el, { rest, lang: 'zh', planId, refreshLocalPublication: async () => {} });
    assert.equal(seen.at(-1), '#/' + page + '?plan=' + planId);
    assert.equal(location.hash, '#/admin/' + page);
    assert.equal(el.textContent, '');
  }
  assert.equal(seen.length, 3);
});

const meals = ['2026-12-14', '2026-12-15'].map(date => ({ date, mealType:'lunch', dishRef:'cabbage' }));
const plan = { schemaVersion:'3', name:{zh:'团队菜单'}, meals };
const catalog = {
  commit:revision, techniques:[], suppliers:[], translations:{machine:0,human:0,stale:0},
  dishes:{cabbage:{schemaVersion:'3', name:{zh:'酸辣白菜'}, components:[{ingredientRef:'leaf'}], image:{src:'../images/leaf.png'}}},
  ingredients:{leaf:{schemaVersion:'3', name:{zh:'白菜叶'}}},
};

// The KB client keeps a stable fetch reference for the life of the app.
let serve;
globalThis.fetch = (...args) => serve(...args);
async function open(route, options={}) {
  pages.clearToken();
  const calls = [];
  serve = async (raw, init) => {
    const url = new URL(raw);
    if (url.pathname === '/local/capabilities') return Response.json({canManageKitchen:true,canAccessFavorites:false});
    calls.push(url);
    if (url.pathname === '/source/plan/'+planId) {
      await options.waitForPlan?.();
      if (options.expired) return Response.json({ok:false},{status:401});
      return Response.json({commit:revision, blobSha:'b'.repeat(40), content:options.plan ?? plan});
    }
    if (url.pathname === '/catalog') return Response.json(options.catalog ?? catalog);
    if (url.pathname.startsWith('/knowledge/') && options.knowledge) return options.knowledge(url, init);
    if (url.pathname === '/asset') return new Response('image',{headers:{'X-Source-Revision':revision,'Content-Type':'image/png'}});
    return Response.json({}, {status:404});
  };
  if (!options.guest) {
    session.set('canteenos.token', 'T'.repeat(43));
    await pages.ensureKitchenAccess();
  }
  const root = new Element('section');
  document.body.append(root);
  const ctx = {
    lang:'zh', t:k=>k, route, rest:options.rest ?? (route === 'dishes' ? '' : '2026-12-15'), planId,
    refreshLocalPublication:async()=>{}, publication:options.publication ?? null, publicationError:null,
    planSelection:{id:planId,teamRevision:revision,teamPlans:options.choices ?? [{id:planId,name:(options.plan??plan).name,pending:options.pending ?? true}],href:(page,rest)=>'#/'+page+'/'+rest},
    data:{loadPrep:options.loadPrep,loadPublishedTeamPlan(){
      calls.push('publication');
      if (options.publishedPlan) return options.publishedPlan;
      throw new Error('unexpected publication read');
    }},
  };
  const shell = options.withShell ? pages.mountShell(root,true) : null;
  if (shell) {
    const selection = pages.createPlanSelection();
    selection.setTeamPlans({revision,plans:ctx.planSelection.teamPlans});
    selection.select(planId);
    ctx.planSelection = selection.snapshot();
    shell.setPlanSelection(ctx.planSelection,assert.fail);
    shell.setActive(route,ctx.rest);
  }
  const el = shell?.newOutlet() ?? root;
  return {el,root,calls,done:pages[route](el,ctx)};
}

function selectedPlanLabel(root) {
  const picker=root.querySelector('#plan-selection');
  assert.equal(picker.value,planId);
  return picker.querySelector(`option[value="${planId}"]`).textContent;
}

for (const route of ['menu','prep','dishes']) {
  test(route+' uses saved meals at the selected team revision before any publication and clears on logout', async()=>{
    const {el,calls,done} = await open(route);
    await done;
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(el.textContent,/酸辣白菜/);
    assert.doesNotMatch(el.textContent,/已发布|没有发布/);
    if (route === 'prep') assert.match(el.textContent,/白菜叶/);
    if (route !== 'dishes') assert.equal(el.querySelector('[aria-current="date"]').getAttribute('data-date'),'2026-12-15');
    assert.equal(calls.filter(url => url.pathname === '/source/plan/'+planId).length,1);
    assert.equal(calls.filter(url => url.pathname === '/catalog').length,1);
    if (route !== 'prep') assert.ok(el.querySelector('img'));
    assert.ok(calls.every(url=>url.searchParams.get('revision')===revision));
    pages.clearToken();
    assert.doesNotMatch(el.textContent,/白菜|团队菜单/);
    el.remove();
  });

  test(route+' offers other saved weeks without a publication when the selected week is missing',async()=>{
    const {el,calls,done} = await open(route,{choices:[{id:'next',name:{zh:'团队下周菜单'},pending:true}]});
    await done;
    assert.match(el.textContent,/团队下周菜单/);
    assert.equal(el.querySelector('a').getAttribute('href'),'#/'+route+'?plan=next');
    assert.deepEqual(calls,[]);
    pages.clearToken();
    assert.doesNotMatch(el.textContent,/团队下周菜单/);
    el.remove();
  });

  test(route+' does not use the private plan index after a session ends',async()=>{
    const {el,calls,done} = await open(route,{guest:true,publication:{kind:'team-meals',manifest:{plans:[]}}});
    await done;
    assert.deepEqual(calls,[]);
    assert.match(el.textContent,/没有发布计划/);
    el.remove();
  });
}

test('late saved menu reads cannot repopulate the outlet after logout',async()=>{
  let release, notify;
  const pending = new Promise(resolve=>{release=resolve;});
  const started = new Promise(resolve=>{notify=resolve;});
  const {el,calls,done}=await open('menu',{waitForPlan(){notify();return pending;}});
  await Promise.race([started,done]);
  pages.clearToken();
  release();
  await done;
  assert.equal(calls.length,1);
  assert.doesNotMatch(el.textContent,/白菜|团队菜单/);
  el.remove();
});

test('a mismatched saved revision never silently reverts to a prior public menu', async()=>{
  const {el,calls,done}=await open('menu',{
    publication:{kind:'team-meals',manifest:{plans:[planId],commit:'c'.repeat(40)}},
    catalog:{...catalog,commit:'c'.repeat(40)},
  });
  await done;
  assert.equal(calls.includes('publication'),false);
  assert.match(el.textContent,/无法读取/);
  assert.doesNotMatch(el.textContent,/白菜|团队菜单/);
  el.remove();
});

test('empty saved plan remains visible without an invented date or meal', async()=>{
  const {el,root,done}=await open('menu',{withShell:true,plan:{...plan,meals:[]}});
  await done;
  assert.match(selectedPlanLabel(root),/团队菜单/);
  assert.match(el.textContent,/没有已录餐食/);
  assert.equal(el.querySelector('[data-date]'),null);
  root.remove();
});

test('on the prep page the visible plan picker already supplies the week and status',async()=>{
  const {el,root,done}=await open('prep',{withShell:true});
  await done;
  assert.match(selectedPlanLabel(root),/团队菜单.*计划中/);
  assert(!el.querySelector('.menu-plan-context'));
  root.remove();
});

test('a newer save for the same week takes priority over the public menu, including technique assets', async()=>{
  const newer = {
    ...catalog,
    dishes:{cabbage:{...catalog.dishes.cabbage,steps:[{text:{zh:'切丝'},techniqueRef:'cut'}]}},
    techniques:[{id:'unused',name:{zh:'翻炒'}},{id:'cut',name:{zh:'刀工'},image:{src:'../images/cut.png'}}],
  };
  const {el,calls,done}=await open('prep',{
    publication:{kind:'team-meals',manifest:{plans:[planId],commit:'c'.repeat(40)}},
    catalog:newer,
  });
  await done;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.includes('publication'),false);
  assert.match(el.textContent,/计划中/);
  assert.match(el.textContent,/切丝/);
  const image = calls.find(url=>url.searchParams.get('owner')==='data/techniques.json');
  assert.equal(image?.searchParams.get('pointer'),'/1/image');
  assert.equal(image?.searchParams.get('revision'),revision);
  el.remove();
});

test('a plan marked confirmed is still a team read, never a forged publication handle', async()=>{
  const {el,root,done}=await open('menu',{withShell:true,pending:false});
  await done;
  assert.match(selectedPlanLabel(root),/团队菜单.*已确定/);
  assert.doesNotMatch(el.textContent,/团队菜单|已确定/);
  assert.equal(el.querySelector('[data-saved-plan]').getAttribute('data-saved-plan'),planId);
  assert.equal(el.querySelector('[data-published-plan]'),null);
  root.remove();
});

test('the Mac menu keeps one edit link and shows dishes only in the selected day, even before publication', async t=>{
  // The HTTP cache hides duplicate catalog reads by a second, asynchronous menu summary.
  const catalogRead = t.mock.method(pages.getTeamMealsApi(),'getCatalog');
  const {el,root,done}=await open('menu',{withShell:true});
  await done;
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(selectedPlanLabel(root),/团队菜单.*计划中/);
  const editLinks=root.querySelectorAll('a').filter(a=>a.getAttribute('href')===`#/admin/plan/${planId}?plan=${planId}`);
  assert.deepEqual(editLinks.map(a=>a.textContent),['排菜']);
  // Collapsed recipe warnings and version details may also name the dish.
  const dishLinks=root.querySelectorAll('a').filter(a=>a.textContent.includes('酸辣白菜'));
  assert.deepEqual(dishLinks.map(a=>a.getAttribute('data-recipe-link')),['cabbage']);
  assert.doesNotMatch(el.textContent,/团队菜单|计划中|继续排菜/);
  assert.equal(catalogRead.mock.callCount(),1);
  pages.clearToken();
  assert.doesNotMatch(el.textContent,/白菜|继续排菜/);
  root.remove();
});

test('an expired team session is cleared if the plan request fails after discovery', async()=>{
  const {el,done}=await open('menu',{expired:true});
  await done;
  assert.equal(session.has('canteenos.token'),false);
  assert.doesNotMatch(el.textContent,/白菜|团队菜单/);
  el.remove();
});

const recipeId='10000000-0000-4000-8000-000000000001';
const work='https://www.douyin.com/video/7000000000000196001';
const pinned={...catalog,dishes:{cabbage:{...catalog.dishes.cabbage,
  image:{src:'cabbage/images/cover.png',license:'own',author:'Test'},
  provenance:{source:'knowledge',recipeId,recipeVersion:3,snapshotHash:'b'.repeat(64)}}}};
const snapshot={id:recipeId,version:3,douyinUrl:work};
test('a limited Mac purchase view cannot get a Douyin link through generic source or clip links',async()=>{
  pages.clearToken();
  const videoUrl=work+'?token=PRIVATE';
  const dish={name:{zh:'白菜'},provenance:{source:'video',videoUrl},
    steps:[{text:{zh:'切丝'},clip:{start:1,end:5,videoUrl}}]};
  const el=new Element('main');document.body.append(el);
  const stop=pages.renderTeamDetails(el,{lang:'zh',kind:'dish',id:'cabbage',localTeam:false,
    projection:{...catalog,dishes:{cabbage:dish}},href:()=> '#/purchase'});
  await new Promise(r=>setImmediate(r));
  assert.match(el.textContent,/1s–5s/);
  assert.ok(!el.querySelectorAll('a').some(a=>a.getAttribute('href')?.includes('douyin.com')));
  stop();el.remove();
});

test('saved prep only opens the selected revision, including when reached through an ingredient',async()=>{
  for (const [rest,result] of [['2026-12-15',snapshot],['2026-12-15/lunch/leaf',snapshot],['2026-12-15',{...snapshot,version:4}]]){
    const {el,calls,done}=await open('prep',{rest,catalog:pinned,knowledge:()=>Response.json(result)});
    await done;await new Promise(r=>setImmediate(r));
    const record=el.querySelector('.prep-recipe-record');
    assert.match(record.textContent,/第 3 版/);
    assert.deepEqual(calls.filter(u=>u.pathname.startsWith('/knowledge/')).map(u=>u.pathname),
      ['/knowledge/recipes/'+recipeId+'/revisions/3']);
    assert.deepEqual(record.querySelectorAll('a.douyin-work').map(a=>a.getAttribute('href')),result===snapshot?[work]:[]);
    pages.clearToken();el.remove();
  }
});

test('switching dishes and logging out cancel pending prep work without replacing the next dish',async()=>{
  const legacy='https://www.douyin.com/video/7000000000000196002';
  const other={...catalog.dishes.cabbage,name:{zh:'另一道菜'},provenance:{source:'video',videoUrl:legacy},
    steps:[{text:{zh:'切丝'},clip:{start:1,end:5,videoUrl:legacy}}]};
  const pending=[];
  const {el,done}=await open('prep',{
    plan:{...plan,meals:[meals[1],{...meals[1],dishRef:'other'}]},
    catalog:{...pinned,dishes:{...pinned.dishes,other}},
    knowledge:(_,init)=>new Promise(resolve=>pending.push({signal:init.signal,resolve})),
  });
  await done;
  const links=()=>el.querySelectorAll('a').map(a=>a.getAttribute('href')).filter(url=>url?.includes('douyin.com'));
  try {
    assert.equal(pending.length,1);
    el.querySelector('[data-dish-index="1"]').click();
    assert.equal(pending[0].signal.aborted,true);
    pending[0].resolve(Response.json(snapshot));
    await new Promise(r=>setImmediate(r));
    assert.deepEqual(links(),[legacy]);
    el.querySelector('[data-dish-index="0"]').click();
    assert.equal(pending.length,2);
    pages.clearToken();
    assert.equal(pending[1].signal.aborted,true);
    pending[1].resolve(Response.json(snapshot));
    await new Promise(r=>setImmediate(r));
    assert.deepEqual(links(),[]);
  } finally {
    for(const request of pending)request.resolve(Response.json(snapshot));
    el.remove();
  }
});

test('guest prep shows the frozen recipe without requesting the KB or exposing Douyin links',async()=>{
  function freeze(value) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  for(const provenance of [pinned.dishes.cabbage.provenance,{source:'video',videoUrl:work}]){
    const dish={...catalog.dishes.cabbage,provenance,steps:[{text:{zh:'切丝'},clip:{start:1,end:5,videoUrl:work}}]};
    const projection=pages.projectTeamMeals({menuPlans:{[planId]:plan},dishes:{cabbage:dish},ingredients:catalog.ingredients,techniques:[]},
      {sourceRevision:revision,selection:meals.map(({date,mealType})=>({date,mealType,menuPlanRef:planId}))});
    const {el,calls,done}=await open('prep',{guest:true,publication:{kind:'team-meals',manifest:{plans:[planId]}},
      publishedPlan:{kind:'team-meals',planId,sourceRevision:revision,issues:[],projection:freeze(structuredClone(projection))}});
    await done;await new Promise(r=>setImmediate(r));
    assert.match(el.textContent,/切丝/);
    assert.ok(!calls.some(u=>u.pathname?.startsWith('/knowledge/')));
    assert.ok(!el.querySelectorAll('a').some(a=>a.getAttribute('href')?.includes('douyin.com')));
    el.remove();
  }
});

test('legacy guest prep keeps clip times on steps and photos without opening Douyin clip URLs',async()=>{
  for (const rest of ['2026-12-15/lunch','2026-12-15/lunch/leaf']){
    const meal={...meals[1],servings:2,dish:catalog.dishes.cabbage,
      components:[{ingredientRef:'leaf',name:{zh:'白菜叶'},image:{src:'leaf.png'},qty:{value:2,unit:'g'},group:'morning'}],
      steps:[{n:1,text:{zh:'切白菜叶'},clip:{videoUrl:work+'?token=PRIVATE',start:2,end:5}},
        {n:2,text:{zh:'炒白菜叶'},clip:{videoUrl:'https://youtu.be/other',start:6,end:9}}]};
    const {el,done}=await open('prep',{rest,guest:true,publication:{kind:'legacy'},
      loadPrep:async()=>({days:[{date:meal.date,meals:[meal]}],issues:[]})});
    await done;
    assert.match(el.textContent,/00:02–00:05/);
    if(rest.endsWith('leaf'))assert.match(el.querySelector('.src').textContent,/00:02/);
    const urls=el.querySelectorAll('a').map(a=>a.getAttribute('href')).filter(url=>url?.startsWith('http'));
    assert.deepEqual(urls,['https://youtu.be/other?t=6s']);
    el.remove();
  }
});
test('menu details with a formal photo load the pinned work only, and fail closed on a wrong or missing revision',async()=>{
  for(const result of [snapshot,{...snapshot,version:4},{...snapshot,id:'other'},{...snapshot,douyinUrl:work+'?token=PRIVATE'},null]){
    const {el,calls,done}=await open('menu',{rest:'2026-12-15/cabbage',catalog:pinned,
      knowledge:()=>result?Response.json(result):Response.json({},{status:404})});
    await done;await new Promise(r=>setImmediate(r));
    const dialog=el.querySelector('.menu-recipe-dialog');
    assert.match(dialog.textContent,/白菜/);
    assert.ok(dialog.querySelector('img'),'keeps the formal cover');
    assert.deepEqual(calls.filter(u=>u.pathname.startsWith('/knowledge/')).map(u=>u.pathname),
      ['/knowledge/recipes/'+recipeId+'/revisions/3']);
    assert.equal(dialog.querySelector('a.douyin-work')?.getAttribute('href')??null,result===snapshot?work:null);
    pages.clearToken();assert.equal(el.querySelector('a.douyin-work'),null);el.remove();
  }
});

test('logout during a pinned work lookup cannot reinsert the link',async()=>{
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const {el,calls,done}=await open('menu',{rest:'2026-12-15/cabbage',catalog:pinned,knowledge:()=>pending});
  await done;
  assert.ok(calls.some(u=>u.pathname.endsWith('/revisions/3')));
  const dialog=el.querySelector('.menu-recipe-dialog');
  pages.clearToken();release(Response.json(snapshot));await new Promise(r=>setImmediate(r));
  assert.equal(dialog.querySelector('a.douyin-work'),null);
  el.remove();
});

test('a legacy team dish needs its own explicit video provenance and never looks up a namesake',async()=>{
  const other='https://www.bilibili.com/video/BV1abc/';
  for (const [source,videoUrl,expected] of [
    ['video',work,[work]],['manual',work,[]],['video',work+'?share_token=PRIVATE',[]],
    ['video',work.replace('www','v'),[]],['video',other,[other]],
  ]) {
    const dish={...catalog.dishes.cabbage,provenance:{source,videoUrl}};
    const {el,calls,done}=await open('menu',{rest:'2026-12-15/cabbage',catalog:{...catalog,dishes:{cabbage:dish}}});
    await done;await new Promise(r=>setImmediate(r));
    const links=el.querySelector('.menu-recipe-dialog').querySelectorAll('a').map(a=>a.getAttribute('href'));
    assert.deepEqual(links.filter(href=>/^https?:/.test(href)),expected);
    assert.ok(!calls.some(u=>u.pathname.startsWith('/knowledge/')));
    el.remove();
  }
});

test('the saved dishes tab opens only the work on that dish version and removes it on logout',async()=>{
  const {el,calls,done}=await open('dishes',{rest:'cabbage',catalog:pinned,knowledge:()=>Response.json(snapshot)});
  await done;await new Promise(r=>setImmediate(r));
  assert.equal(el.querySelector('a.douyin-work')?.getAttribute('href'),work);
  assert.deepEqual(calls.filter(u=>u.pathname.startsWith('/knowledge/')).map(u=>u.pathname),
    ['/knowledge/recipes/'+recipeId+'/revisions/3']);
  pages.clearToken();assert.equal(el.querySelector('a.douyin-work'),null);el.remove();
});
