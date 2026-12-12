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
    export {render as prep} from './src/pages/prep';
    export {render as dishes} from './src/pages/dishes';
    export {ensureKitchenAccess} from './src/admin/local-access';
    export {clearToken} from './src/admin/token';`, resolveDir: new URL('..', import.meta.url).pathname },
  bundle: true, write: false, format: 'esm', platform: 'browser', loader: {'.css':'empty'},
  define: { 'import.meta.env': JSON.stringify({BASE_URL: '/', VITE_LOCAL_MODE: '1', VITE_WORKER_URL: 'https://fixture.invalid'}) },
});
await writeFile(join(temp, 'pages.mjs'), bundle.outputFiles[0].text);
const pages = await import(pathToFileURL(join(temp, 'pages.mjs')));
const session = new Map();
globalThis.sessionStorage = { getItem: k => session.get(k) ?? null, removeItem: k => session.delete(k) };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.document = { body: new Element('body'), createElement: t => new Element(t), createTextNode: t => new Element('',t) };
globalThis.window = { addEventListener(){}, removeEventListener(){} };
globalThis.location = { hash:'#/menu' };
const revision = 'a'.repeat(40), planId = 'week-new';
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
  serve = async raw => {
    const url = new URL(raw);
    if (url.pathname === '/local/capabilities') return Response.json({canManageKitchen:true,canAccessFavorites:false});
    calls.push(url);
    if (url.pathname === '/source/plan/'+planId) {
      await options.waitForPlan?.();
      if (options.expired) return Response.json({ok:false},{status:401});
      return Response.json({commit:revision, blobSha:'b'.repeat(40), content:options.plan ?? plan});
    }
    if (url.pathname === '/catalog') return Response.json(options.catalog ?? catalog);
    if (url.pathname.startsWith('/knowledge/') && options.knowledge) return options.knowledge(url);
    if (url.pathname === '/asset') return new Response('image',{headers:{'X-Source-Revision':revision,'Content-Type':'image/png'}});
    return Response.json({}, {status:404});
  };
  if (!options.guest) {
    session.set('canteenos.token', 'T'.repeat(43));
    await pages.ensureKitchenAccess();
  }
  const el = new Element('section');
  document.body.append(el);
  const ctx = {
    lang:'zh', t:k=>k, route, rest:options.rest ?? (route === 'dishes' ? '' : '2026-12-15'), planId,
    refreshLocalPublication:async()=>{}, publication:options.publication ?? null, publicationError:null,
    planSelection:{id:planId,teamRevision:revision,teamPlans:options.choices ?? [{id:planId,pending:options.pending ?? true}],href:(page,rest)=>'#/'+page+'/'+rest},
    data:{loadPublishedTeamPlan(){calls.push('publication'); throw new Error('unexpected publication read');}},
  };
  return {el,calls,done:pages[route](el,ctx)};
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
  const {el,done}=await open('menu',{plan:{...plan,meals:[]}});
  await done;
  assert.match(el.textContent,/团队菜单/);
  assert.match(el.textContent,/没有已录餐食/);
  assert.equal(el.querySelector('[data-date]'),null);
  el.remove();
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
  const {el,done}=await open('menu',{pending:false});
  await done;
  assert.match(el.textContent,/已确定/);
  assert.equal(el.querySelector('[data-saved-plan]').getAttribute('data-saved-plan'),planId);
  assert.equal(el.querySelector('[data-published-plan]'),null);
  el.remove();
});

test('a saved menu has an edit shortcut even when no publication manifest is available', async()=>{
  const {el,done}=await open('menu');
  await done;
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(el.querySelector('.local-pending-menus')?.textContent ?? '',/继续排菜/);
  pages.clearToken();
  assert.doesNotMatch(el.textContent,/白菜|继续排菜/);
  el.remove();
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
