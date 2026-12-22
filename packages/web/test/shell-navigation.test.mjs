/** Actual shell + i18n + published reader with a small DOM boundary; native focus is checked separately. */
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {publishedFixture} from './published-fixture.mjs';
const web=dirname(fileURLToPath(new URL('../package.json',import.meta.url))),require=createRequire(import.meta.url);
const esbuild=await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')).href);
const {loadConfigFromFile}=await import('vite');
const config=(await loadConfigFromFile({command:'build',mode:'production'},join(web,'vite.config.ts'))).config;
const packageVersion=JSON.parse(await readFile(join(web,'package.json'),'utf8')).version;
const dir=await mkdtemp(join(tmpdir(),'c2b-shell-navigation-')),normal=publishedFixture(),empty=publishedFixture('no-plans');
after(async()=>{normal.cleanup();empty.cleanup();await rm(dir,{recursive:true,force:true});});
const bundle=await esbuild.build({stdin:{contents:"export * from './src/shell';export * from './src/i18n';export {createPublishedData} from './src/view-models/published';export {createEditSession} from './src/view-models/edit-session';export {inspectReloadSafety} from './src/view-models/reload-safety';",resolveDir:web},bundle:true,write:false,format:'esm',platform:'browser',define:config.define,logLevel:'silent'});
const file=join(dir,'shell.mjs');await writeFile(file,bundle.outputFiles[0].text);
const macFile=join(dir,'mac.mjs');
const mac=await esbuild.build({stdin:{contents:"export * from './src/shell';export * from './src/pages/chef-only';export {ensureKitchenAccess} from './src/admin/local-access';export {clearToken} from './src/admin/token';",resolveDir:web},
 bundle:true,write:false,format:'esm',platform:'browser',define:{...config.define,'import.meta.env.VITE_LOCAL_MODE':'"1"','import.meta.env.VITE_WORKER_URL':'"http://127.0.0.1:8787"'},logLevel:'silent'});
await writeFile(macFile,mac.outputFiles[0].text);
class Element {
 constructor(tag,value=''){this.tag=tag;this.value=value;this.children=[];this.attrs={};this.events={};this.hidden=false;this.classList={add:x=>this.attrs.class=((this.attrs.class??'')+' '+x).trim(),remove:x=>this.attrs.class=(this.attrs.class??'').split(' ').filter(c=>c!==x).join(' ')};}
 setAttribute(k,v){this.attrs[k]=String(v);}
 getAttribute(k){return this.attrs[k]??null;}
 hasAttribute(k){return k in this.attrs;}
 removeAttribute(k){delete this.attrs[k];}
 get dataset(){return {themeValue:this.attrs['data-theme-value']};}
 get textContent(){return this.value+this.children.map(c=>c.textContent).join('');}
 set textContent(v){this.value=String(v);this.replaceChildren();}
 appendChild(c){this.children.push(c);c.parent=this;return c;}
 append(...cs){cs.forEach(c=>this.appendChild(c));}
 replaceChildren(...cs){for(const c of this.children)c.parent=null;this.children=[];this.append(...cs);}
 contains(el){return el===this||this.children.some(c=>c.contains(el));}
 matches(selector){return selector.split(',').some(s=>{
  s=s.trim();let match=true;
  s=s.replace(/:not\(([^)]+)\)/g,(_all,inner)=>{if(this.matches(inner))match=false;return '';});
  const tag=/^[a-z]+/.exec(s)?.[0];if(tag&&tag!==this.tag)return false;
  const cls=/\.([\w-]+)/.exec(s)?.[1];if(cls&&!(this.attrs.class??'').split(' ').includes(cls))return false;
  for(const [,key,,value] of s.matchAll(/\[([^\]=]+)(=(?:"([^"]*)"))?\]/g))if(!(key in this.attrs)||(value!==undefined&&this.attrs[key]!==value))return false;
  return match;
 });}
 querySelectorAll(s){return this.children.flatMap(c=>[...(c.matches(s)?[c]:[]),...c.querySelectorAll(s)]);}
 querySelector(s){return this.querySelectorAll(s)[0]??null;}
 closest(s){return this.matches(s)?this:this.parent?.closest(s)??null;}
 focus(){document.activeElement=this;}
 addEventListener(type,fn){(this.events[type]??=[]).push(fn);}
 fire(type,extra={}){const e={target:this,preventDefault(){this.prevented=true;},...extra};for(const fn of this.events[type]??[])fn(e);return e;}
}
let sequence=0;
async function setup(lang='en',token=null,local=false,source=file){
 const root=new Element('root'),storage=new Map([['canteenos.lang',lang]]),session=new Map(token?[['canteenos.token',token]]:[]);
 globalThis.document={documentElement:new Element('html'),activeElement:null,createElement:tag=>new Element(tag),createTextNode:t=>new Element('#text',t)};
 globalThis.window={addEventListener(){},matchMedia:()=>({matches:false})};
 globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
 globalThis.sessionStorage={getItem:k=>session.get(k)??null,removeItem:k=>session.delete(k)};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:true,languages:[lang]}});
 const m=await import(`${pathToFileURL(source).href}?case=${++sequence}`),shell=m.mountShell(root,local);
 const publication=async manifest=>m.createPublishedData({baseUrl:'https://example.invalid/data/',fetch:async()=>new Response(JSON.stringify(manifest),{headers:{'Content-Type':'application/json'}})}).loadPublication();
 const drawer=root.querySelector('[role="dialog"]');
 return {m,shell,root,drawer,session,publication,links:()=>drawer.querySelectorAll('a.di'),byHref:href=>drawer.querySelectorAll('a.di').find(a=>a.getAttribute('href')===href)};
}
test('Vite derives the application version from the Web package',()=>{
 assert.equal(config.define?.__APP_VERSION__,JSON.stringify(packageVersion));
});
const copy={zh:{menu:'用餐安排',role:'团队查看',plan:'排每天的菜',chef:'师傅后台',chefRole:'收藏',oldChefRole:'抖音',guest:'顾客'},en:{menu:'Meals',role:'For the team',plan:'Plan meals',chef:'Chef back office',chefRole:'Favorites',oldChefRole:'Douyin',guest:'for guests'},uk:{menu:'Харчування',role:'Для команди',plan:'Планування меню',chef:'Кабінет шефа',chefRole:'Обране · 收藏',oldChefRole:'Douyin',guest:'для гостей'}};
test('chef recipe inbox is reachable from the drawer independently of a published menu plan',async()=>{
 const e=await setup('zh'),p=await e.publication(empty.manifest);e.shell.setBuild(p.manifest,p.kind);e.shell.openDrawer();
 const inbox=e.byHref('#/admin/knowledge/inbox');
 assert.ok(inbox,'The drawer must link to the chef inbox');
 assert.ok(inbox.textContent.includes('师傅后台'));
 assert.ok(inbox.textContent.includes('收藏'));
 assert.equal(inbox.textContent.includes('抖音'),false,'the entry is not tied to one platform (#164)');
 assert.equal(inbox.textContent.includes('复核菜谱'),false,'recipe review is outside the app (ADR-0011)');
 e.shell.setActive('admin','knowledge/inbox');
 assert.equal(e.byHref('#/admin/knowledge/inbox').getAttribute('aria-current'),'page');
 e.shell.setBuild(null);
 assert.ok(e.byHref('#/admin/knowledge/inbox'),'Knowledge navigation must not depend on publication availability');
 e.byHref('#/admin/knowledge/inbox').focus();e.drawer.fire('click',{target:document.activeElement});
 assert.equal(e.shell.isDrawerOpen(),false);
});
for(const lang of ['zh','en','uk']){
 test(`drawer version remains distinct from publication time and survives refresh (${lang})`,async()=>{
  const plain=await setup(lang),pp=await plain.publication(normal.manifest);plain.shell.setBuild(pp.manifest,pp.kind);plain.shell.openDrawer();
  assert.equal(plain.drawer.querySelector('.app-version'),null,'no token: no app version');
  assert.equal(plain.drawer.textContent.includes(packageVersion),false);
  // Opened with the chef link: the app version is back-office information.
  const e=await setup(lang);globalThis.sessionStorage={getItem:k=>k==='canteenos.token'?'A'.repeat(43):null};
  const p=await e.publication(normal.manifest);e.shell.setBuild(p.manifest,p.kind);e.shell.openDrawer();
  const expected=({zh:'应用版本',en:'App version',uk:'Версія застосунку'})[lang]+` ${packageVersion}`;
  assert.equal(e.drawer.querySelector('.app-version')?.textContent,expected);
  assert.equal(e.root.querySelector('main').textContent.includes(packageVersion),false);
  assert.ok(e.drawer.querySelector('.foot').children[0].textContent.includes(e.m.formatBuiltAt(p.manifest.builtAt,lang)));
  e.shell.setBuild(null);e.shell.refresh();
  assert.equal(e.drawer.querySelector('.app-version')?.textContent,expected);
  assert.ok(e.drawer.querySelector('.foot').children[0].textContent.includes(e.m.t('foot.updated.unknown')));
 });
 test(`formal team publication has team navigation and its real protected plan link (${lang})`,async()=>{
  const e=await setup(lang),p=await e.publication(normal.manifest);e.shell.setBuild(p.manifest,p.kind);e.shell.openDrawer();
  assert.equal(e.drawer.textContent.includes(copy[lang].guest),false);
  assert.ok(e.byHref('#/menu').textContent.includes(copy[lang].menu));assert.ok(e.byHref('#/menu').textContent.includes(copy[lang].role));
  const inbox=e.byHref('#/admin/knowledge/inbox');assert.ok(inbox.textContent.includes(copy[lang].chef));assert.ok(inbox.textContent.includes(copy[lang].chefRole));assert.equal(inbox.textContent.includes(copy[lang].oldChefRole),false);
  const plan=e.byHref('#/admin/plan/week-41');assert.ok(plan,'Published plan must be reachable through the existing admin route');
  assert.ok(plan.textContent.includes(copy[lang].plan));assert.equal(plan.hasAttribute('aria-disabled'),false);assert.equal(e.drawer.textContent.includes('2-й етап'),false);
  assert.deepEqual(e.links().map(a=>a.getAttribute('href')),['#/prep','#/purchase','#/menu','#/dishes','#/admin/knowledge/inbox','#/admin/plan/week-41']);
 });
 test(`empty and failed publication do not invent or retain an editable target (${lang})`,async()=>{
  const e=await setup(lang),p=await e.publication(normal.manifest);e.shell.setBuild(p.manifest,p.kind);
  const noPlans=await e.publication(empty.manifest);e.shell.setBuild(noPlans.manifest,noPlans.kind);
  assert.equal(e.links().some(a=>a.getAttribute('href').startsWith('#/admin/plan/')),false);
  assert.ok(e.byHref('#/admin/knowledge/inbox'));
  assert.ok(e.byHref('#/menu').textContent.includes(copy[lang].role));assert.equal(e.drawer.textContent.includes('2-й етап'),false);
  e.shell.setBuild(null);assert.equal(e.links().some(a=>a.getAttribute('href').startsWith('#/admin/plan/')),false);
  assert.ok(e.byHref('#/admin/knowledge/inbox'));
  assert.equal(e.drawer.textContent.includes(copy[lang].guest),false);assert.equal(e.drawer.textContent.includes(copy[lang].role),false);
 });
 test(`legacy keeps reader meaning and opens only the listed plan (${lang})`,async()=>{
  const e=await setup(lang),legacy=await e.publication({builtAt:normal.manifest.builtAt,commit:'local',plans:['old-week']});
  e.shell.setBuild(legacy.manifest,legacy.kind);assert.ok(e.byHref('#/menu').textContent.includes(copy[lang].guest));
  assert.ok(e.byHref('#/admin/plan/old-week'));assert.equal(e.byHref('#/admin/plan/week-41'),undefined);
  e.shell.setBuild({...legacy.manifest,plans:[]},legacy.kind);assert.equal(e.links().some(a=>a.getAttribute('href').startsWith('#/admin/plan/')),false);
 });
}
test('open drawer keeps equivalent focus across language and publication changes, and closes on the plan link',async()=>{
 const e=await setup(),p=await e.publication(normal.manifest);e.shell.setBuild(p.manifest,p.kind);e.shell.setActive('admin','plan/week-41');e.shell.openDrawer();
 assert.equal(document.activeElement,e.byHref('#/admin/plan/week-41'));assert.equal(document.activeElement.getAttribute('aria-current'),'page');
 e.m.setLang('uk');e.shell.refresh();assert.equal(document.activeElement,e.byHref('#/admin/plan/week-41'));
 e.shell.setBuild(p.manifest,p.kind);assert.equal(document.activeElement,e.byHref('#/admin/plan/week-41'));
 e.shell.setActive('admin','publish');assert.equal(e.byHref('#/admin/plan/week-41').hasAttribute('aria-current'),false);
 e.byHref('#/admin/plan/week-41').focus();e.drawer.fire('click',{target:document.activeElement});
 assert.equal(e.shell.isDrawerOpen(),false);assert.equal(document.activeElement.getAttribute('aria-controls'),'drawer');
 e.shell.openDrawer();e.byHref('#/admin/plan/week-41').focus();e.shell.setBuild(null);
 assert.equal(e.drawer.contains(document.activeElement),true);assert.ok(document.activeElement.getAttribute('href'));
});
test('navigation publication refresh leaves the existing editor outlet and pending save untouched',async()=>{
 const e=await setup(),p=await e.publication(normal.manifest),outlet=e.shell.newOutlet();let resolve,writes=0;
 const editor=e.m.createEditSession({mode:()=> 'mock',save:()=>{writes++;return new Promise(r=>resolve=r);},read:async()=>null});
 editor.open({kind:'plan',id:'old-plan'},{name:'Unsaved'});const saving=editor.save(),before=editor.getState();
 e.shell.setBuild(p.manifest,p.kind);e.shell.refresh();e.shell.setBuild(null);
 assert.equal(e.root.contains(outlet),true);assert.deepEqual(editor.getState(),before);assert.equal(e.m.inspectReloadSafety().reason,'saving');assert.equal(writes,1);
 resolve({commit:'b'.repeat(40),blobSha:'lock',unchanged:false,warnings:[]});await saving;editor.dispose();
});

const chefToken='A'.repeat(43);
test('core navigation remains visible, uses verified plan, and preserves current route after refresh',async()=>{
 const e=await setup('zh',chefToken),p=await e.publication(normal.manifest);e.shell.setBuild(p.manifest,p.kind);
 const nav=e.root.querySelector('.core-nav');assert.ok(nav,'persistent core navigation is present');
 assert.deepEqual(nav.querySelectorAll('a').map(a=>a.getAttribute('href')),['#/prep','#/menu','#/purchase','#/dishes','#/admin/plan/week-41']);
 e.shell.setActive('admin','plan/week-41');e.shell.setTitle('师傅后台');
 assert.equal(nav.querySelector('[aria-current="page"]').getAttribute('href'),'#/admin/plan/week-41');
 assert.equal(e.root.querySelector('.t').textContent,'菜单计划');
 assert.equal(e.root.querySelector('.plan-import').getAttribute('href'),'#/admin/plan/week-41/import');
 e.shell.refresh();assert.equal(nav.querySelector('[aria-current="page"]').getAttribute('href'),'#/admin/plan/week-41');
 e.shell.setActive('menu');assert.equal(e.root.querySelector('.plan-import').hidden,true);assert.equal(e.root.querySelector('.plan-import').hasAttribute('href'),false);
 e.shell.openDrawer();assert.equal(nav.hasAttribute('inert'),true);e.shell.closeDrawer();assert.equal(nav.hasAttribute('inert'),false);
 e.shell.setBuild(null);assert.equal(nav.querySelectorAll('a').some(a=>a.getAttribute('href').startsWith('#/admin/plan')),false);
});

test('dated shared links retain active navigation in the core bar and refreshed drawer',async()=>{
 const e=await setup(),id='week-2026-41';
 e.shell.setPlanSelection({id,choices:[],href:(route,rest='')=>`#/${route}${rest?'/'+rest:route==='prep'?'/2026-10-06/dinner':route==='menu'?'/2026-10-06':''}?plan=${id}&meal=dinner`,select(){}},()=>{});
 for(const route of ['menu','prep']){
  e.shell.setActive(route,route==='prep'?'2026-10-06/dinner':'2026-10-06');
  assert.equal(e.root.querySelector('.core-nav').querySelector('[aria-current="page"]')?.getAttribute('href').split('/')[1],route);
  e.shell.openDrawer();e.shell.refresh();
  assert.equal(e.drawer.querySelector('[aria-current="page"]')?.getAttribute('href').split('/')[1],route);
  e.shell.closeDrawer();
 }
});

test('shared plan controls become inert while the drawer is modal',async()=>{
 const e=await setup();
 e.shell.setPlanSelection({id:'week-2026-41',choices:[],href:route=>`#/${route}?plan=week-2026-41`,select(){}},()=>{});
 const selection=e.root.querySelector('.plan-selection');
 e.shell.openDrawer();assert.equal(selection.hasAttribute('inert'),true);
 e.shell.refresh();assert.equal(selection.hasAttribute('inert'),true);
 e.shell.closeDrawer();assert.equal(selection.hasAttribute('inert'),false);
});

// Shared QR links (#/prep, #/menu, #/purchase) carry no token. Plan editing opens only behind the chef link,
// so the shared bars leave it out; the drawer keeps the chef's way in and the admin page explains the lock.
const planCopy={zh:{nav:'菜单计划',edit:'排菜 / 编辑',create:'创建本周计划'},en:{nav:'Plan',edit:'Plan / edit',create:'Create this week’s plan'},uk:{nav:'План',edit:'Планувати / редагувати',create:'Створити план на цей тиждень'}};
const sharedPlan=id=>({id,choices:[],href:(route,rest='')=>`#/${route}${rest?'/'+rest:''}${id?'?plan='+id:''}`,select(){}});
test('readers can choose a published plan but cannot select an uncreated week; an incoming draft stays explicit',async()=>{
 const e=await setup('zh'), draft='week-2026-50', published='week-2026-43';
 e.shell.setBuild({plans:[published]},'team-meals');
 const show=()=>e.shell.setPlanSelection({...sharedPlan(draft),choices:[{id:published,start:'2026-10-19',end:'2026-10-25'}]},()=>{});
 const values=()=>e.root.querySelector('.plan-selection').querySelector('select').children.filter(o=>!o.hasAttribute('disabled')).map(o=>o.getAttribute('value'));
 show();
 assert.deepEqual(values(),[published]);
 assert.equal(e.root.querySelector('.plan-selection').querySelector('select').value,draft);
 assert.doesNotMatch(e.root.querySelector('.plan-selection').textContent,/创建/);
 e.session.set('canteenos.token',chefToken);show();
 assert.ok(values().includes('@current')&&values().includes('@next'));
 e.session.clear();show();assert.deepEqual(values(),[published]);
});
for(const lang of ['zh','en','uk']){
 test(`shared links without a token keep plan editing out of the core and plan bars (${lang})`,async()=>{
  const e=await setup(lang),p=await e.publication(normal.manifest);e.shell.setBuild(p.manifest,p.kind);e.shell.setPlanSelection(sharedPlan('week-41'),()=>{});
  const nav=e.root.querySelector('.core-nav'),bar=e.root.querySelector('.plan-selection');
  assert.deepEqual(nav.children.map(item=>[item.tag,item.getAttribute('href')]),[['a','#/prep?plan=week-41'],['a','#/menu?plan=week-41'],['a','#/purchase?plan=week-41'],['a','#/dishes?plan=week-41']]);
  assert.equal(nav.textContent.includes(planCopy[lang].nav),false);
  assert.ok(nav.textContent.includes(({zh:'菜品',en:'Dishes',uk:'Страви'})[lang]),'Dishes stays in the shared nav without a token');
  assert.equal(bar.hidden,false);assert.ok(bar.querySelector('select'),'Everyone still chooses which plan to read');
  assert.equal(bar.querySelector('.plan-selection-create'),null);assert.equal(bar.textContent.includes(planCopy[lang].edit),false);
  e.shell.setPlanSelection(sharedPlan(null),()=>{});
  assert.equal(e.root.querySelector('.plan-selection-create'),null);assert.equal(e.root.querySelector('.plan-selection').textContent.includes(planCopy[lang].create),false);
  e.shell.setPlanSelection(sharedPlan('week-41'),()=>{});e.shell.setActive('admin','plan/week-41');
  assert.equal(e.root.querySelector('.plan-import').hidden,true);assert.equal(e.root.querySelector('.plan-import').hasAttribute('href'),false);
  assert.ok(e.byHref('#/admin/knowledge/inbox'));assert.ok(e.byHref('#/admin/plan/week-41?plan=week-41'),'The drawer keeps the chef entry; the page shows the lock screen');
 });
 test(`the chef link keeps plan editing in the core and plan bars (${lang})`,async()=>{
  const e=await setup(lang,chefToken),p=await e.publication(normal.manifest);e.shell.setBuild(p.manifest,p.kind);e.shell.setPlanSelection(sharedPlan('week-41'),()=>{});
  const nav=e.root.querySelector('.core-nav');
  assert.deepEqual(nav.children.map(item=>[item.tag,item.getAttribute('href')]),[['a','#/prep?plan=week-41'],['a','#/menu?plan=week-41'],['a','#/purchase?plan=week-41'],['a','#/dishes?plan=week-41'],['a','#/admin/plan/week-41?plan=week-41']]);
  assert.equal(nav.children[4].textContent,planCopy[lang].nav);
  const edit=e.root.querySelector('.plan-selection-create');
  assert.equal(edit.getAttribute('href'),'#/admin/plan/week-41?plan=week-41');assert.equal(edit.textContent,planCopy[lang].edit);
  e.shell.setPlanSelection(sharedPlan(null),()=>{});
  const create=e.root.querySelector('.plan-selection-create');
  assert.equal(create.textContent,planCopy[lang].create);assert.match(create.getAttribute('href'),/^#\/admin\/plan\/(week-\d{4}-\d{1,2})\?plan=\1$/);
  e.shell.setPlanSelection(sharedPlan('week-41'),()=>{});e.shell.setActive('admin','plan/week-41');
  assert.equal(e.root.querySelector('.plan-import').hidden,false);assert.equal(e.root.querySelector('.plan-import').getAttribute('href'),'#/admin/plan/week-41/import');
 });
}
test('plan editing entries follow the session in and out without a reload',async()=>{
 const e=await setup('zh'),plan=sharedPlan('week-41');e.shell.setPlanSelection(plan,()=>{});
 const count=()=>e.root.querySelector('.core-nav').children.length,edit=()=>e.root.querySelector('.plan-selection-create');
 assert.equal(count(),4);assert.equal(edit(),null);
 e.session.set('canteenos.token','not-a-token');e.shell.setPlanSelection(plan,()=>{});
 assert.equal(count(),4,'A malformed value is not a token');assert.equal(edit(),null);
 // main redraws through setPlanSelection whenever the auth session changes (main-plan-selection test).
 e.session.set('canteenos.token',chefToken);e.shell.setPlanSelection(plan,()=>{});
 assert.equal(count(),5);assert.ok(edit());
 e.session.delete('canteenos.token');e.shell.setActive('menu');
 assert.equal(count(),4,'A route change re-reads the session');
 e.shell.setPlanSelection(plan,()=>{});assert.equal(edit(),null);
});

test('Mac shared and locked pages keep every private action out of the entire navigation',async()=>{
 const e=await setup('zh',null,true),plan=sharedPlan(null),bar=e.root.querySelector('.plan-selection');
 e.shell.setActive('dishes');e.shell.setPlanSelection(plan,()=>{});
 assert.match(bar.textContent,/只读/);
 assert.doesNotMatch(e.root.textContent,/后台/);
 assert.equal(bar.querySelectorAll('a').length,0);
 assert.deepEqual(e.root.querySelector('.core-nav').children.map(c=>c.textContent),['菜单','菜品','备料','采购','信息']);
 const privateLinks=()=>e.root.querySelectorAll('a').filter(a=>a.getAttribute('href')?.startsWith('#/admin'));
 assert.equal(privateLinks().length,0);
 e.session.set('canteenos.token',chefToken);e.shell.setActive('menu');e.shell.setPlanSelection(plan,()=>{});
 assert.ok(privateLinks().some(a=>/^#\/admin\/plan\/(week-\d{4}-\d+)\?plan=\1$/.test(a.getAttribute('href'))));
 e.session.clear();e.shell.setPlanSelection(plan,()=>{});e.shell.setActive('admin','knowledge/inbox');e.shell.setTitle('师傅后台');
 assert.equal(privateLinks().length,0);assert.doesNotMatch(e.root.textContent,/后台/);
});

test('A limited session keeps shopping and published dishes only, including after a late chef reply',async t=>{
 const e=await setup('zh',chefToken,true,macFile),nav=e.root.querySelector('.core-nav');
 const show=()=>{e.shell.setActive('menu');e.shell.setPlanSelection(sharedPlan('week-41'),assert.fail);};
 const checkReader=()=>{
   show();
   assert.deepEqual(nav.children.map(a=>a.textContent),['菜单','菜品','备料','采购','信息']);
   assert.equal(nav.children[1].getAttribute('href'),'#/dishes?plan=week-41');
   assert.ok(e.byHref('#/dishes?plan=week-41'));
   assert.ok(e.byHref('#/purchase?plan=week-41'));
   assert.equal(e.root.querySelectorAll('a').some(a=>a.getAttribute('href')?.startsWith('#/admin')),false);
   assert.doesNotMatch(e.root.textContent,/选择或创建|编辑请/);
   assert.equal(e.m.chefOnly(()=>new Element('a')),null);
 };
 checkReader();
 const pending=Promise.withResolvers(),started=Promise.withResolvers(),calls=[];
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   calls.push([url,init.cache]);started.resolve();
   return calls.length===1?pending.promise:Response.json({canManageKitchen:calls.length>2});
 });
 const chef=e.m.ensureKitchenAccess();await started.promise;
 e.m.clearToken();e.session.set('canteenos.token','B'.repeat(43));
 await Promise.all([e.m.ensureKitchenAccess(),e.m.ensureKitchenAccess()]);
 checkReader();
 pending.resolve(Response.json({canManageKitchen:true}));await chef;
 await e.m.ensureKitchenAccess();checkReader();
 assert.equal(calls.length,2);assert.ok(calls.every(([u,c])=>u.endsWith('/local/capabilities')&&c==='no-store'));
 e.m.clearToken();await e.m.ensureKitchenAccess();assert.equal(calls.length,2);
 e.session.set('canteenos.token',chefToken);await e.m.ensureKitchenAccess();show();
 assert.equal(nav.children[1].getAttribute('href'),'#/admin/knowledge');
 assert.ok(e.m.chefOnly(()=>new Element('a')));
 e.session.set('canteenos.token','C'.repeat(43));checkReader();
});

test('Mac kitchen access fails closed and retries transient and invalid replies, clearing only a current 401',async t=>{
 const e=await setup('zh',chefToken,true,macFile);
 const replies=[new Response('',{status:503}),Response.json({canManageKitchen:'yes'}),Response.json({canManageKitchen:true}),new Response('{}',{status:401})];
 t.mock.method(globalThis,'fetch',async()=>replies.shift());
 for(const expected of [false,false,true]){
   await e.m.ensureKitchenAccess();assert.equal(e.m.hasChefToken(),expected);
   assert.equal(e.session.get('canteenos.token'),chefToken);
 }
 e.session.set('canteenos.token','B'.repeat(43));await e.m.ensureKitchenAccess();
 assert.equal(e.m.hasChefToken(),false);assert.equal(e.session.size,0);
});

test('one Mac navigation groups browsing, planning and publishing, preserving the selected week',async()=>{
 const e=await setup('zh',chefToken,true),bar=e.root.querySelector('.plan-selection'),nav=e.root.querySelector('.core-nav');
 e.shell.setPlanSelection(sharedPlan('week-41'),assert.fail);
 const visit=(route,rest,tab,sub)=>{
   e.shell.setActive(route,rest);e.shell.setTitle(route==='admin'?'师傅后台':'用餐安排');
   assert.deepEqual(nav.children.map(a=>a.textContent),['菜单','菜谱','备料','采购','信息']);
   assert.deepEqual(nav.children.map(a=>a.getAttribute('href')),['#/menu?plan=week-41','#/admin/knowledge','#/prep?plan=week-41','#/purchase?plan=week-41','#/guide']);
   assert.equal(nav.querySelector('[aria-current="page"]')?.textContent,tab);
   assert.equal(bar.querySelector('[aria-current="page"]')?.textContent,sub);
   assert.doesNotMatch(e.root.textContent,/后台/);
 };
 visit('admin','knowledge','菜谱','菜谱库');
 assert.equal(bar.querySelector('select'),null);
 assert.equal(e.root.querySelector('.t').textContent,'菜谱');
 assert.ok(bar.querySelector('a[href="#/admin/knowledge/drafts"]'));
 assert.ok(bar.querySelector('a[href="#/dishes?plan=week-41"]'));
 visit('admin','knowledge/drafts','菜谱','待整理');
 visit('admin','knowledge/recipe-id/revisions/1','菜谱','菜谱库');
 visit('dishes','dish-a','菜谱','菜单菜品');
 assert.equal(bar.querySelector('select').value,'week-41');
 visit('menu','','菜单','看菜单');
 assert.ok(bar.querySelector('a[href="#/admin/plan/week-41?plan=week-41"]'));
 assert.ok(bar.querySelector('a[href="#/admin/publish?plan=week-41"]'));
 visit('admin','plan/week-41/select/kb-11111111111111111111111111111111-v1','菜单','排菜');
 assert.equal(e.root.querySelector('.plan-import').getAttribute('href'),'#/admin/plan/week-41/import');
 assert.equal(bar.querySelector('a[aria-current="page"]'),null,'the current step cannot discard a pending selection');
 visit('admin','plan/week-41/import','菜单','排菜');
 assert.equal(e.root.querySelector('.plan-import').hidden,true);
 visit('admin','publish','菜单','发布');
 assert.ok(e.byHref('#/admin'));
 visit('prep','','备料',undefined);
 visit('purchase','','采购',undefined);
 assert.equal(e.root.textContent.includes(chefToken),false);
});

test('Mac kitchen members share the same routes and saved menu selector without personal media access',async t=>{
 const e=await setup('zh',chefToken,true,macFile);
 t.mock.method(globalThis,'fetch',async()=>Response.json({canManageKitchen:true,canAccessFavorites:false}));
 await e.m.ensureKitchenAccess();
 e.shell.setActive('admin','knowledge');
 e.shell.setPlanSelection(sharedPlan('week-41'),assert.fail);
 const nav=e.root.querySelector('.core-nav');
 assert.deepEqual(nav.children.map(a=>a.textContent),['菜单','菜谱','备料','采购','信息']);
 assert.equal(nav.children[1].getAttribute('href'),'#/admin/knowledge');
 assert.equal(e.root.querySelector('a[href="#/admin/knowledge/drafts"]').textContent,'待整理');
 e.shell.setActive('menu');
 assert.ok(e.root.querySelector('a[href="#/admin/plan/week-41?plan=week-41"]'));
});

for(const [lang,title] of Object.entries({zh:'信息',en:'Info',uk:'Довідка'})){
 test('Mac picture guide is public and independent of the selected meal ('+lang+')',async()=>{
   for(const token of [null,chefToken]){
     const e=await setup(lang,token,true);
     e.shell.setPlanSelection(sharedPlan('week-41'),assert.fail);
     e.shell.setActive('guide','meat/lamb-ribs');e.shell.setTitle('title');
     const nav=e.root.querySelector('.core-nav'),bar=e.root.querySelector('.plan-selection');
     assert.equal(nav.children.at(-1).textContent,title);
     assert.equal(nav.querySelector('[aria-current="page"]')?.getAttribute('href'),'#/guide');
     assert.equal(e.byHref('#/guide').textContent,title);
     assert.equal(bar.hidden,true);
     assert.equal(e.root.querySelector('.plan-import').hidden,true);
     assert.equal(nav.children[0].getAttribute('href'),'#/menu?plan=week-41');
     e.shell.setActive('prep');assert.equal(bar.querySelector('select').value,'week-41');
   }
 });
}
