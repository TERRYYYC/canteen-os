import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test,after} from 'node:test';
const here=dirname(fileURLToPath(import.meta.url)),require=createRequire(import.meta.url),vr=createRequire(require.resolve('vite/package.json')),esbuild=await import(pathToFileURL(vr.resolve('esbuild')));
const dir=await mkdtemp(join(tmpdir(),'plan-raw-owner-'));after(()=>rm(dir,{recursive:true,force:true}));
const entry=join(here,'../src/pages/admin/plan.ts'),bundle=await esbuild.build({stdin:{contents:(await readFile(entry,'utf8')).replace("await import('./plan-preview')","await (globalThis.__planPreviewModuleGate ? globalThis.__planPreviewModuleGate(() => import('./plan-preview')) : import('./plan-preview'))")+`\nexport {createTeamMealsApi} from ${JSON.stringify(join(here,'../src/api/team-meals.ts'))};\nexport {clearToken as changeAuth} from ${JSON.stringify(join(here,'../src/admin/token.ts'))};\nexport {inspectReloadSafety,createPageReloadCoverage} from ${JSON.stringify(join(here,'../src/view-models/reload-safety.ts'))};`,resolveDir:dirname(entry),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
const file=join(dir,'page.mjs');await writeFile(file,bundle.outputFiles[0].text);
class Element{
 constructor(tag='',text=''){this.tagName=tag.toUpperCase();this.text=text;this.children=[];this.attrs={};this.listeners={};this.style={};this.value='';this.disabled=false;this.validity={badInput:false};this.parentNode=null;this.classList={add:x=>this.setAttribute('class',`${this.attrs.class??''} ${x}`)};}
 setAttribute(k,v){this.attrs[k]=String(v);if(k==='value')this.value=String(v);if(k==='disabled')this.disabled=true;}getAttribute(k){return this.attrs[k]??null;}removeAttribute(k){delete this.attrs[k];}
 get dataset(){return Object.fromEntries(Object.entries(this.attrs).filter(([k])=>k.startsWith('data-')).map(([k,v])=>[k.slice(5),v]));}
 appendChild(c){c.parentNode=this;this.children.push(c);if(this.tagName==='SELECT'&&c.tagName==='OPTION'&&(this.children.length===1||c.attrs.selected!==undefined))this.value=c.attrs.value??'';return c;}append(...cs){cs.forEach(c=>this.appendChild(c));}replaceChildren(...cs){this.children.forEach(c=>c.parentNode=null);this.children=[];this.text='';this.append(...cs);}remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(c=>c!==this);this.parentNode=null;}
 get firstChild(){return this.children[0]??null;}get isConnected(){return this.tagName==='BODY'||!!this.parentNode?.isConnected;}get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}set textContent(s){this.replaceChildren();this.text=String(s);}
 addEventListener(t,f){(this.listeners[t]??=[]).push(f);}dispatch(t){if(t==='click'&&this.disabled)return;for(const fn of this.listeners[t]??[])fn({target:this,preventDefault(){}});}click(){this.dispatch('click');}focus(){document.activeElement=this;}
 querySelector(s){return this.querySelectorAll(s)[0]??null;}querySelectorAll(s){return walk(this).slice(1).filter(el=>{const m=s.match(/^\[([^=]+)="([^"]+)"\]$/);return m?el.attrs[m[1]]===m[2]:s.startsWith('.')?(el.attrs.class??'').split(' ').includes(s.slice(1)):el.tagName===s.toUpperCase();});}
}
const walk=n=>[n,...n.children.flatMap(walk)],cls=(n,c)=>walk(n).filter(x=>(x.attrs.class??'').split(' ').includes(c)),focus=(n,key)=>walk(n).find(x=>x.attrs['data-focus']===key),tick=()=>new Promise(r=>setImmediate(r));
const save=el=>cls(el,'tm-actions')[0].querySelector('button'),remove=(el,index)=>walk(el).find(x=>x.attrs['data-meal-index']===String(index)).querySelector('button');
const input=(el,key,value,type='input')=>{const node=focus(el,key);node.value=value;node.dispatch(type);};
const mealButton=(el,key)=>el.querySelector(`[data-add-meal="${key}"]`);
const shownDates=el=>el.querySelectorAll('time').map(day=>day.getAttribute('datetime'));
const A='a'.repeat(40),B='b'.repeat(40),raw='2.0000000000000001';
const frozenDishRef=`kb-${'1'.repeat(32)}-v1`;
const seed=()=>({schemaVersion:'3',margin:1.13,meals:[{date:'2026-09-14',mealType:'lunch',dishRef:'soup',plannedServings:8},{date:'2026-09-15',mealType:'dinner',dishRef:'stew',plannedServings:12,serviceWindow:'18:00-19:00'},{date:'2026-09-16',mealType:'lunch',dishRef:'soup'}]});
let serial=0;
async function setup({post,read,image=false,previewLoad}={}){
 globalThis.__planPreviewModuleGate=previewLoad;
 globalThis.HTMLElement=Element;globalThis.MutationObserver=class{observe(){}disconnect(){}};const events={};globalThis.window={addEventListener:(k,f)=>(events[k]??=[]).push(f)};globalThis.location={hash:'#/admin/plan/week-a'};globalThis.document={body:new Element('body'),createElement:t=>new Element(t),createTextNode:t=>new Element('',t),activeElement:null};
 const storage=new Map();globalThis.localStorage=globalThis.sessionStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const page=await import(`${pathToFileURL(file)}?case=${++serial}`),writes=[];let identity=1;
 const api=page.createTeamMealsApi('https://plan-raw-fixture.invalid',{mode:'mock',token:()=>'explicit-local-fixture',identity:()=>identity,fetch:async(url,init)=>{const u=new URL(url);if(init.method==='GET'&&read){const response=await read(u,identity);if(response)return response;}if(init.method==='POST'){const body=JSON.parse(init.body);writes.push({id:u.pathname,body});if(post)return post(body);return Response.json({ok:true,commit:B,blobSha:'after',unchanged:false,warnings:[]});}if(u.pathname==='/catalog')return Response.json({commit:u.searchParams.get('revision')??A,dishes:{soup:{schemaVersion:'3',name:{en:'Soup'},...(image?{image:{path:'soup.jpg',license:'CC0'}}:{}),components:[]},stew:{schemaVersion:'3',name:{en:'Stew'},components:[]},[frozenDishRef]:{schemaVersion:'3',name:{en:'Frozen dish'},components:[]}},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}});return Response.json({content:seed(),commit:A,blobSha:'before'});}});
 const render=page.createPlanRenderer(api),coverage=page.createPageReloadCoverage(),start=(id='week-a',lang='en')=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);const promise=render(el,{lang,planId:id,route:'admin',rest:id,setReloadCoverage:coverage.beginRender('admin',`plan/${id}`)},id);return{el,promise};},mount=async(id='week-a',lang='en')=>{const {el,promise}=start(id,lang);await promise;return el;};
 return{page,api,render,writes,mount,start,events,auth(){identity++;page.changeAuth();},async flush(){for(let i=0;i<5;i++)await tick();},cleanup(){api.dispose();document.body.replaceChildren();delete globalThis.__planPreviewModuleGate;}};
}

test('Mac planning leaves navigation and import to the shell without losing draft input',async()=>{
 const f=await setup();
 try{
  const web=await f.mount();
  assert.ok(web.querySelector('[href="#/admin"]'));
  assert.ok(web.querySelector('[href="#/admin/plan/week-a/import"]'));
  input(web,'servings-1',raw);
  const local=new Element('main');document.body.replaceChildren(local);
  await f.render(local,{lang:'zh',planId:'week-a',route:'admin',rest:'week-a',refreshLocalPublication:async()=>{}},'week-a');
  assert.ok(!local.querySelector('[href="#/admin"]'));
  assert.ok(!local.querySelector('[href="#/admin/plan/week-a/import"]'));
  assert.equal(focus(local,'servings-1').value,raw);
  assert.equal(f.writes.length,0);
 }finally{f.cleanup();}
});

test('deleting row 0 preserves the precise invalid raw text on original row 1 as remaining row 0 and blocks save',async()=>{
 const f=await setup();try{let el=await f.mount();input(el,'servings-1',raw);assert.equal(focus(el,'servings-1').value,raw);remove(el,0).click();assert.equal(focus(el,'servings-0').value,raw);assert.equal(focus(el,'servings-0').getAttribute('aria-invalid'),'true');assert.equal(save(el).disabled,true);el=await f.mount('week-a','uk');assert.equal(focus(el,'servings-0').value,raw);assert.equal(save(el).disabled,true);assert.equal(f.writes.length,0);}finally{f.cleanup();}
});
test('raw metadata is stable per document through language/plan return; read-only filters do not dirty it',async()=>{
 const f=await setup();try{let el=await f.mount();assert.equal(typeof f.render.readAuxiliary,'function');const initial=f.render.readAuxiliary('week-a');assert.equal(initial.dirty,false);input(el,'filter-date','2026-09-16','change');input(el,'range','day','change');assert.deepEqual(f.render.readAuxiliary('week-a'),initial);input(el,'range','all','change');input(el,'servings-1',raw);const edited=f.render.readAuxiliary('week-a');assert.equal(edited.dirty,true);assert.equal(edited.generation>initial.generation,true);await f.mount('week-b');assert.equal(f.render.readAuxiliary('week-a').dirty,true);assert.equal(f.render.readAuxiliary('week-b').dirty,false);el=await f.mount('week-a','uk');assert.equal(focus(el,'servings-1').value,raw);assert.deepEqual(f.render.readAuxiliary('week-a'),edited);}finally{f.cleanup();}
});
test('unapplied Add date/meal/dish survive language and plan return, and only a successful Add consumes pending',async()=>{
 const f=await setup();try{
  let el=await f.mount();
  input(el,'add-date','2026-10-03');mealButton(el,'dinner').click();input(el,'add-dish','stew','change');
  el=await f.mount('week-a','uk');
  assert.equal(focus(el,'add-date').value,'2026-10-03');
  assert.equal(mealButton(el,'dinner').getAttribute('aria-pressed'),'true');
  assert.equal(focus(el,'add-dish').value,'stew');
  assert.equal(f.render.readAuxiliary('week-a').dirty,true);
  await f.mount('week-b');el=await f.mount();
  assert.equal(focus(el,'add-date').value,'2026-10-03');
  assert.equal(mealButton(el,'dinner').getAttribute('aria-pressed'),'true');
  input(el,'add-date','');cls(el,'tm-add-form')[0].dispatch('submit');
  assert.equal(f.render.readAuxiliary('week-a').dirty,true);
  assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,3);
  input(el,'add-date','2026-10-03');cls(el,'tm-add-form')[0].dispatch('submit');
  assert.equal(f.render.readAuxiliary('week-a').dirty,false);
  save(el).click();await f.flush();assert.equal(f.writes.length,1);
  assert.deepEqual(f.writes[0].body.meals[3],{date:'2026-10-03',mealType:'dinner',dishRef:'stew',plannedServings:1});
 }finally{f.cleanup();}
});

test('removal shifts only later raw indices, preserves earlier ones, and consumes only the explicitly removed row',async()=>{
 const f=await setup();try{const el=await f.mount();input(el,'servings-0','1.5');input(el,'servings-1',raw);input(el,'servings-2','9007199254740993');remove(el,1).click();assert.equal(focus(el,'servings-0').value,'1.5');assert.equal(focus(el,'servings-1').value,'9007199254740993');assert.equal(f.render.readAuxiliary('week-a').dirty,true);input(el,'servings-0','4');assert.equal(f.render.readAuxiliary('week-a').dirty,true);remove(el,1).click();assert.equal(f.render.readAuxiliary('week-a').dirty,false);save(el).click();await f.flush();assert.deepEqual(f.writes[0].body.meals,[{date:'2026-09-14',mealType:'lunch',dishRef:'soup',plannedServings:4}]);assert.equal(f.writes[0].body.margin,1.13);}finally{f.cleanup();}
});
test('unrelated later row removal never consumes an earlier invalid raw value',async()=>{
 const f=await setup();try{const el=await f.mount();input(el,'servings-0',raw);const before=f.render.readAuxiliary('week-a');remove(el,2).click();assert.equal(focus(el,'servings-0').value,raw);assert.equal(save(el).disabled,true);assert.deepEqual(f.render.readAuxiliary('week-a'),before);}finally{f.cleanup();}
});
test('stale Add/Remove handlers cannot consume the prior document raw buffer after changing plans',async()=>{
 const f=await setup();try{let el=await f.mount();input(el,'servings-1',raw);input(el,'add-dish','stew','change');const oldRemove=remove(el,0),oldAdd=cls(el,'tm-add-form')[0],before=f.render.readAuxiliary('week-a');await f.mount('week-b');oldRemove.click();oldAdd.dispatch('submit');assert.deepEqual(f.render.readAuxiliary('week-a'),before);el=await f.mount();assert.equal(focus(el,'servings-1').value,raw);assert.equal(focus(el,'add-dish').value,'stew');assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,3);}finally{f.cleanup();}
});
test('saving existing JSON does not consume unapplied Add choices, including unknown result and route return',async()=>{
 const f=await setup({post:async()=>{throw new Error('lost response');}});try{let el=await f.mount();input(el,'servings-0','9');input(el,'add-date','2026-10-03');input(el,'add-dish','stew','change');const before=f.render.readAuxiliary('week-a');save(el).click();await f.flush();assert.equal(f.writes.length,1);assert.equal(f.writes[0].body.meals.length,3);assert.deepEqual(f.render.readAuxiliary('week-a'),before);await f.mount('week-b');el=await f.mount('week-a','uk');assert.equal(focus(el,'add-date').value,'2026-10-03');assert.equal(focus(el,'add-dish').value,'stew');assert.equal(f.render.readAuxiliary('week-a').dirty,true);assert.equal(walk(el).some(x=>x.attrs['data-phase']==='outcome-unknown'),true);}finally{f.cleanup();}
});
test('acknowledging an earlier save does not erase newer invalid input; correcting it serializes only through C1',async()=>{
 let release;const f=await setup({post:()=>new Promise(r=>release=r)});try{let el=await f.mount();input(el,'servings-0','9');save(el).click();await f.flush();input(el,'servings-1',raw);const before=f.render.readAuxiliary('week-a');release(Response.json({ok:true,commit:B,blobSha:'after',unchanged:false,warnings:[]}));await f.flush();assert.equal(focus(el,'servings-1').value,raw);const after=f.render.readAuxiliary('week-a');assert.deepEqual({...after,generation:before.generation},before);assert(after.generation>before.generation,'the acknowledged source causes a new catalog read with its own generation');assert.equal(save(el).disabled,true);el=await f.mount('week-a','zh');input(el,'servings-1','13');assert.equal(f.render.readAuxiliary('week-a').dirty,false);assert.equal(save(el).disabled,false);assert.equal(f.writes[0].body.meals[1].plannedServings,12);}finally{f.cleanup();}
});
test('Add defaults are clean, reverting an input makes it clean with newer generation, and successful Add does not leave a false pending flag',async()=>{
 const f=await setup();try{const el=await f.mount(),initial=f.render.readAuxiliary('week-a'),date=focus(el,'add-date').value;assert.equal(f.render.readAuxiliary('unvisited'),null);input(el,'add-date','2026-10-03');input(el,'add-date',date);const reverted=f.render.readAuxiliary('week-a');assert.equal(reverted.dirty,false);assert.equal(reverted.generation>initial.generation,true);input(el,'add-dish','stew','change');cls(el,'tm-add-form')[0].dispatch('submit');const consumed=f.render.readAuxiliary('week-a');assert.equal(consumed.dirty,false);assert.equal(consumed.ownerId,initial.ownerId);assert.equal(consumed.identity.id,'week-a');assert(Object.isFrozen(consumed));assert(Object.isFrozen(consumed.identity));assert.equal(f.writes.length,0);}finally{f.cleanup();}
});

test('clean C1 JSON with pending raw input is visibly unsaved without changing the C1 phase or document',async()=>{
 const f=await setup();try{const el=await f.mount();input(el,'add-dish','stew','change');assert.match(el.textContent,/Unsaved changes/);assert.doesNotMatch(el.textContent,/Loaded; unchanged/);assert.equal(walk(el).some(x=>x.attrs['data-phase']==='clean'),true);assert.equal(f.render.readAuxiliary('week-a').dirty,true);assert.equal(f.writes.length,0);}finally{f.cleanup();}
});


test('registered raw Plan input protects offscreen updates while C1 stays the only JSON owner',async()=>{
 const f=await setup();try{let el=await f.mount();assert.equal(f.page.inspectReloadSafety().reason,'clear');input(el,'add-dish','stew','change');let snapshot=f.page.inspectReloadSafety();assert.equal(snapshot.reason,'dirty');assert(snapshot.records.some(r=>r.kind==='plan'&&r.id==='week-a'&&r.dirty&&r.ownerId.startsWith('auxiliary-')));await f.mount('week-b');assert.equal(f.page.inspectReloadSafety().reason,'dirty');el=await f.mount();input(el,'add-dish','','change');assert.equal(f.page.inspectReloadSafety().reason,'clear');}finally{f.cleanup();}
});
test('initial Source and catalog reads each register before awaiting and finish their original coverage',async()=>{
 let release;const f=await setup({read:u=>u.pathname.startsWith('/source/plan')?new Promise(r=>release=r):undefined});try{const pending=f.start();await f.flush();assert.equal(f.page.inspectReloadSafety().reason,'saving');assert(f.page.inspectReloadSafety().records.some(r=>r.ownerId.startsWith('auxiliary-')&&r.phase==='busy'));release(Response.json({content:seed(),commit:A,blobSha:'before'}));await pending.promise;assert.equal(f.page.inspectReloadSafety().reason,'clear');assert.equal(f.render.readAuxiliary('week-a').phase,'idle');}finally{f.cleanup();}
});
test('old initialization result closes only old scope while B same-page read remains protected',async()=>{
 const releases=new Map();const f=await setup({read:(u,identity)=>u.pathname.startsWith('/source/plan')?new Promise(r=>releases.set(identity,r)):undefined});try{const a=f.start('private-plan-a');await f.flush();f.auth();const b=f.start('private-plan-a','uk');await f.flush();const before=f.page.inspectReloadSafety();assert.equal(before.reason,'unknown');assert(before.records.some(r=>r.ownerId.startsWith('previous-page-')));releases.get(1)(Response.json({content:seed(),commit:A,blobSha:'old'}));await a.promise;const during=f.page.inspectReloadSafety();assert.equal(during.reason,'saving');assert(during.records.some(r=>r.phase==='untracked'));releases.get(2)(Response.json({content:seed(),commit:A,blobSha:'new'}));await b.promise;assert.equal(f.page.inspectReloadSafety().reason,'clear');assert.equal(focus(b.el,'servings-0').value,'8');}finally{f.cleanup();}
});
test('a known Source error releases its read and page coverage without clearing existing raw input',async()=>{
 let fail=true;const f=await setup({read:u=>u.pathname.startsWith('/source/plan')&&fail?Response.json({ok:false,errors:[{path:'',code:'upstream_unavailable',message:''}]},{status:503}):undefined});try{const el=await f.mount();assert.equal(f.page.inspectReloadSafety().reason,'clear');fail=false;walk(el).find(e=>e.tagName==='BUTTON'&&e.textContent==='Read again').click();await f.flush();input(el,'servings-1',raw);assert.equal(f.page.inspectReloadSafety().reason,'dirty');}finally{f.cleanup();}
});

// Reference-v3 presentation: these checks use the existing renderer and real TeamMealsApi.
test('compact Plan shows the dated rows and Add destination before Save, with filters read-only',async()=>{
 const f=await setup();try{
  const el=await f.mount();
  assert.equal(cls(el,'tm-plan').length,1);assert.equal(cls(el,'tm-plan-day').length,7);
  assert.equal(cls(el,'tm-plan-row-main').length,3);assert.equal(focus(el,'servings-2').value,'');
  assert.equal(cls(el,'tm-plan-edit').length,3);
  assert.deepEqual(shownDates(el),['2026-09-14','2026-09-15','2026-09-16']);
  const nodes=walk(el),add=cls(el,'tm-add-form')[0];
  assert.ok(nodes.indexOf(focus(el,'servings-2'))<nodes.indexOf(add));
  assert.ok(nodes.indexOf(add)<nodes.indexOf(save(el)));
  const before=f.render.readAuxiliary('week-a');cls(el,'tm-plan-day')[1].click();
  assert.deepEqual(shownDates(el),['2026-09-15']);
  assert.equal(cls(el,'tm-plan-row-main').length,1);assert.equal(focus(el,'servings-1').value,'12');
  assert.deepEqual(f.render.readAuxiliary('week-a'),before);assert.equal(f.writes.length,0);
 }finally{f.cleanup();}
});
test('inbox selection opens the newly frozen version in an already visited plan',async()=>{
 const recipeId='12345678-1234-4234-8234-123456789abc',dishRef=`kb-${recipeId.replaceAll('-','')}-v2`;
 // A is the old plan. Both latest and the post-save read pinned to B include this dish.
 const f=await setup({read:u=>u.pathname==='/catalog'?Response.json({commit:u.searchParams.get('revision')??B,
   dishes:{soup:{schemaVersion:'3',name:{en:'Soup'},components:[]},...(u.searchParams.get('revision')===A?{}:{[dishRef]:{schemaVersion:'3',name:{en:'Soup'},components:[],provenance:{source:'knowledge',recipeId,recipeVersion:2,candidateId:recipeId,snapshotHash:'e'.repeat(64)}}})},
   ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}}):undefined});
 const previousHistory=globalThis.history;
 globalThis.history={state:null,replaceState(_state,_title,url){location.hash=url;}};
 try{
   await f.mount();
   document.body.replaceChildren();const el=new Element('main');document.body.append(el);
   const rest=`week-a/select/${dishRef}`;
   location.hash=`#/admin/plan/${rest}`;
   await f.render(el,{lang:'en',planId:'week-a',route:'admin',rest,setReloadCoverage(){}},rest);
   assert.equal(focus(el,'add-dish').value,dishRef);
   assert.match(focus(el,'add-dish').textContent,/KB v2 · 12345678/);
   cls(el,'tm-add-form')[0].dispatch('submit');save(el).click();await f.flush();
   assert.equal(f.writes[0].body.meals.at(-1).dishRef,dishRef);
   assert.match(el.textContent,/Image pending/);
   assert(cls(el,'tm-plan-photo').some(node=>/Source frames are chef-only/.test(node.getAttribute('aria-label')??'')));
   assert.equal(location.hash,'#/admin/plan/week-a','saved one-time selection must not repeat after reload');
 }finally{f.cleanup();if(previousHistory===undefined)delete globalThis.history;else globalThis.history=previousHistory;}
});
test('reopening a plan preserves freshly selected dishes until save, then adopts the saved revision without a repaint loop',async()=>{
 const C='c'.repeat(40),rest='week-a/select/'+frozenDishRef,reads=[];
 const f=await setup({post:()=>Response.json({ok:true,commit:C,blobSha:'after',unchanged:false,warnings:[]}),
   read:u=>{
    if(u.pathname!=='/catalog')return;
    const revision=u.searchParams.get('revision')??B;
    reads.push(revision);
    return Response.json({commit:revision,dishes:{soup:{schemaVersion:'3',name:{en:'Soup'},components:[]},
      ...(revision===A?{}:{[frozenDishRef]:{schemaVersion:'3',name:{en:revision===B?'Newly frozen':'Saved cabbage'},components:[]}})},
      ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}});
   }});
 async function reopen(path){
  let paints=0;
  const el=new Element('main');document.body.replaceChildren(el);
  await f.render(el,{lang:'en',planId:'week-a',route:'admin',rest:path,
   // Disconnect runaway renders so the regression fails instead of hanging the test runner.
   planSelection:{select(){if(++paints>15)el.remove();}},setReloadCoverage(){}},path);
  await f.flush();assert.ok(el.isConnected,'catalog resolution must settle after navigation');return el;
 }
 try{
   const initial=await reopen(rest);cls(initial,'tm-add-form')[0].dispatch('submit');
   const pending=await reopen('week-a');
   assert.match(pending.textContent,/Newly frozen/);assert.equal(f.writes.length,0);
   save(pending).click();await f.flush();
   assert.equal(f.writes[0].body.meals.at(-1).dishRef,frozenDishRef);
   const saved=await reopen('week-a');
   assert.match(saved.textContent,/Saved cabbage/);assert.doesNotMatch(saved.textContent,/Newly frozen/);
   assert.deepEqual(reads,[A,B,C]);
 }finally{f.cleanup();}
});
test('a frozen knowledge dish explains private source images without claiming no image was recorded',async()=>{
 const recipeId='12345678-1234-4234-8234-123456789abc';
 const f=await setup({read:u=>u.pathname==='/catalog'?Response.json({commit:A,dishes:{
   soup:{schemaVersion:'3',name:{zh:'陈皮排骨'},components:[],provenance:{source:'knowledge',recipeId,recipeVersion:2,candidateId:recipeId,snapshotHash:'e'.repeat(64)}},
   stew:{schemaVersion:'3',name:{zh:'炖菜'},components:[]}},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}}):undefined});
 try{
   const el=await f.mount('week-a','zh');const photos=cls(el,'tm-plan-photo');
   assert.match(photos[0].getAttribute('aria-label'),/原片参考图仅师傅可见/);
   assert.match(photos[0].textContent,/待授权/);
   assert.equal(photos[1].getAttribute('aria-label'),'图片未录');
 }finally{f.cleanup();}
});
test('adding a selected inbox dish consumes the deep link so a fresh load is clean',async()=>{
 const recipeId='12345678-1234-4234-8234-123456789abc',dishRef=`kb-${recipeId.replaceAll('-','')}-v2`;
 let saved=null,reloaded;const previousHistory=globalThis.history;
 const read=u=>u.pathname.startsWith('/source/plan')&&saved?Response.json({content:saved,commit:B,blobSha:'after'}):u.pathname==='/catalog'?Response.json({commit:A,dishes:{[dishRef]:{schemaVersion:'3',name:{en:'Soup'},components:[]}},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}}):undefined;
 const f=await setup({post:body=>{saved=body;return Response.json({ok:true,commit:B,blobSha:'after',unchanged:false,warnings:[]});},read});
 try{
   location.hash=`#/admin/plan/week-a/select/${dishRef}?plan=week-a`;
   globalThis.history={replaceState(_state,_title,url){location.hash=url.slice(url.indexOf('#'));}};
   const rest=`week-a/select/${dishRef}`;document.body.replaceChildren();const el=new Element('main');document.body.append(el);
   await f.render(el,{lang:'en',planId:'week-a',route:'admin',rest,setReloadCoverage(){}},rest);
   cls(el,'tm-add-form')[0].dispatch('submit');save(el).click();await f.flush();
   assert.equal(location.hash,'#/admin/plan/week-a','the consumed preselection must not replay on reload');
   f.cleanup();reloaded=await setup({read});const next=await reloaded.mount('week-a');
   assert.equal(reloaded.render.readAuxiliary('week-a').dirty,false);
   assert.equal(saved.meals.at(-1)?.dishRef,dishRef);
   assert.equal(walk(next).filter(x=>x.attrs['data-meal-index']!==undefined).length,saved.meals.length);
 }finally{f.cleanup();reloaded?.cleanup();globalThis.history=previousHistory;}
});
test('selected dish in an expired plan requires an explicit old date and cannot add an out-of-range meal',async()=>{
 const dishRef=`kb-${'1'.repeat(32)}-v1`;
 const f=await setup({read:u=>u.pathname.startsWith('/source/plan')?Response.json({content:{schemaVersion:'3',dateRange:{start:'2026-09-12',end:'2026-09-13'},meals:[]},commit:A,blobSha:'before'}):u.pathname==='/catalog'?Response.json({commit:A,dishes:{[dishRef]:{schemaVersion:'3',name:{zh:'陈皮排骨'},components:[]}},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}}):undefined});
 try{
   const rest=`team-week/select/${dishRef}`;
   document.body.replaceChildren();const el=new Element('main');document.body.append(el);
   await f.render(el,{lang:'zh',planId:'team-week',route:'admin',rest,setReloadCoverage(){}},rest);
   assert.equal(focus(el,'add-dish').value,dishRef);
   assert.equal(el.querySelector('.tm-plan-heading').querySelector('h2').textContent,'9月12日–13日');
   const date=focus(el,'add-date');assert.equal(date.value,'','an expired plan must not silently schedule the dish in the past');
   assert.equal(date.getAttribute('min'),'2026-09-12');assert.equal(date.getAttribute('max'),'2026-09-13');
   assert.match(el.textContent,/已过期.*手动选择/);
   input(el,'add-date','2026-10-04');cls(el,'tm-add-form')[0].dispatch('submit');
   assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,0);
   assert.equal(f.writes.length,0);
   input(el,'add-date','2026-09-13');cls(el,'tm-add-form')[0].dispatch('submit');
   assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,1);
   assert.deepEqual(shownDates(el),['2026-09-13']);
   save(el).click();await f.flush();assert.equal(f.writes[0].body.meals[0].date,'2026-09-13');
 }finally{f.cleanup();}
});
test('new year-specific current-week plan preselects the frozen dish for today and saves its bounded range',async()=>{
 const RealDate=Date;globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:['2026-10-04T12:00:00Z']));}static now(){return RealDate.parse('2026-10-04T12:00:00Z');}};
 const dishRef=`kb-${'2'.repeat(32)}-v1`;
 let f;
 try{
   f=await setup({read:u=>u.pathname.startsWith('/source/plan')?Response.json({ok:false,errors:[{code:'not_found',path:'',message:''}]},{status:404}):u.pathname==='/catalog'?Response.json({commit:A,dishes:{[dishRef]:{schemaVersion:'3',name:{zh:'陈皮排骨'},components:[]}},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}}):undefined});
   const rest=`week-2026-40/select/${dishRef}`;
   document.body.replaceChildren();const el=new Element('main');document.body.append(el);
   await f.render(el,{lang:'zh',planId:'week-2026-40',route:'admin',rest,setReloadCoverage(){}},rest);
   assert.equal(focus(el,'add-dish').value,dishRef);
   const date=focus(el,'add-date');
   assert.equal(date.value,'2026-10-04');
   assert.equal(date.getAttribute('min'),'2026-09-28');assert.equal(date.getAttribute('max'),'2026-10-04');
   assert.equal(el.querySelector('.tm-plan-heading').querySelector('h2').textContent,'9月28日–10月4日');
   assert.equal(f.writes.length,0,'navigation and preselection do not create a plan');
   cls(el,'tm-add-form')[0].dispatch('submit');save(el).click();await f.flush();
   assert.equal(f.writes.length,1);assert.equal(f.writes[0].id,'/plan/week-2026-40');
   assert.deepEqual(f.writes[0].body.dateRange,{start:'2026-09-28',end:'2026-10-04'});
   assert.deepEqual(f.writes[0].body.meals,[{date:'2026-10-04',mealType:'lunch',dishRef,plannedServings:1}]);
 }finally{f?.cleanup();globalThis.Date=RealDate;}
});
test('current-week preselection uses the chef browser date across UTC midnight',async()=>{
 const RealDate=Date,oldTimezone=process.env.TZ;process.env.TZ='America/Los_Angeles';
 globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:['2026-10-05T00:30:00Z']));}static now(){return RealDate.parse('2026-10-05T00:30:00Z');}};
 const dishRef=`kb-${'3'.repeat(32)}-v1`;let f;
 try{
   f=await setup({read:u=>u.pathname.startsWith('/source/plan')?Response.json({ok:false,errors:[{code:'not_found',path:'',message:''}]},{status:404}):u.pathname==='/catalog'?Response.json({commit:A,dishes:{[dishRef]:{schemaVersion:'3',name:{zh:'陈皮排骨'},components:[]}},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}}):undefined});
   const rest=`week-2026-40/select/${dishRef}`;document.body.replaceChildren();const el=new Element('main');document.body.append(el);
   await f.render(el,{lang:'zh',planId:'week-2026-40',route:'admin',rest,setReloadCoverage(){}},rest);
   assert.equal(focus(el,'add-date').value,'2026-10-04','local Sunday is still in ISO week 40');
 }finally{f?.cleanup();globalThis.Date=RealDate;if(oldTimezone===undefined)delete process.env.TZ;else process.env.TZ=oldTimezone;}
});
test('controlled Plan images use the bound catalog revision with a real read ticket; late images cannot paint the next page',async()=>{
 let release;const calls=[];const f=await setup({image:true,read:u=>{if(u.pathname==='/asset'){calls.push(u);return new Promise(r=>release=r);}}});try{const el=await f.mount();await f.flush();assert.equal(calls.length,1);assert.equal(calls[0].searchParams.get('revision'),A);assert.equal(calls[0].searchParams.get('owner'),'data/dishes/soup.json');assert.equal(calls[0].searchParams.get('pointer'),'/image');assert.equal(f.render.readAuxiliary('week-a').phase,'busy');document.body.replaceChildren();release(new Response('image',{headers:{'Content-Type':'image/png','X-Source-Revision':A}}));await f.flush();assert.equal(el.querySelectorAll('img').length,0);assert.equal(f.render.readAuxiliary('week-a').phase,'idle');assert.equal(f.writes.length,0);}finally{f.cleanup();}
});
test('same-revision thumbnails survive a language rebind without overwriting raw counts or duplicating HTTP reads',async()=>{
 let release;let reads=0;const f=await setup({image:true,read:u=>u.pathname==='/asset'?(reads++,new Promise(r=>release=r)):undefined});try{let el=await f.mount();input(el,'servings-0',raw);const old=el;el=await f.mount('week-a','uk');release(new Response('image',{headers:{'Content-Type':'image/png','X-Source-Revision':A}}));await f.flush();assert.equal(reads,1);assert.equal(old.querySelectorAll('img').length,0);assert.equal(el.querySelectorAll('img').length,2);assert.match(el.querySelector('img').getAttribute('src'),/^blob:/);assert.equal(focus(el,'servings-0').value,raw);assert.equal(focus(el,'servings-2').value,'');assert.equal(save(el).disabled,true);assert.equal(f.render.readAuxiliary('week-a').phase,'idle');assert.equal(f.writes.length,0);}finally{f.cleanup();}
});
for(const kind of ['unavailable','wrong-revision'])test(`${kind}: a thumbnail failure is visible and releases its read without disabling ordinary Plan editing`,async()=>{
 const f=await setup({image:true,read:u=>u.pathname==='/asset'?(kind==='unavailable'?Response.json({ok:false,errors:[{code:'upstream_unavailable',path:'',message:''}]},{status:503}):new Response('image',{headers:{'Content-Type':'image/png','X-Source-Revision':B}})):undefined});try{const el=await f.mount();await f.flush();assert.equal(el.querySelectorAll('img').length,0);assert.equal(cls(el,'tm-plan-photo')[0].getAttribute('aria-label'),'Image unavailable');assert.equal(f.render.readAuxiliary('week-a').phase,'idle');input(el,'servings-0','9');assert.equal(save(el).disabled,false);save(el).click();await f.flush();assert.equal(f.writes.length,1);assert.equal(f.writes[0].body.meals[0].plannedServings,9);assert.equal(Object.hasOwn(f.writes[0].body.meals[2],'plannedServings'),false);}finally{f.cleanup();}
});
test('selecting another day moves a clean Add default to that day before directly adding a dish',async()=>{
 const f=await setup();try{
  const el=await f.mount();cls(el,'tm-plan-day')[1].click();
  assert.equal(focus(el,'add-date').value,'2026-09-15');assert.equal(f.render.readAuxiliary('week-a').dirty,false);
  input(el,'add-dish','soup','change');cls(el,'tm-add-form')[0].dispatch('submit');
  assert.equal(focus(el,'servings-3').value,'1');
  assert.equal(cls(el,'tm-plan-missing').length,0);
  save(el).click();await f.flush();
  assert.deepEqual(f.writes[0].body.meals,[...seed().meals,{date:'2026-09-15',mealType:'lunch',dishRef:'soup',plannedServings:1}]);
 }finally{f.cleanup();}
});
test('a new serving count can be edited or cleared and stays that way through a swap, another addition and save',async()=>{
 const f=await setup();try{
  const el=await f.mount('week-a','zh');
  input(el,'add-dish','stew','change');
  const add=()=>cls(el,'tm-add-form')[0].dispatch('submit');
  add();assert.equal(focus(el,'servings-3').value,'1');
  input(el,'servings-3','');input(el,'dish-3','soup','change');
  add();input(el,'servings-4','3');
  add();
  assert.deepEqual([2,3,4,5].map(i=>focus(el,`servings-${i}`).value),['','','3','1']);
  assert.equal(f.writes.length,0);
  save(el).click();await f.flush();
  const placement={date:'2026-09-14',mealType:'lunch'};
  assert.deepEqual(f.writes[0].body.meals,[...seed().meals,
   {...placement,dishRef:'soup'}, {...placement,dishRef:'stew',plannedServings:3}, {...placement,dishRef:'stew',plannedServings:1}]);
 }finally{f.cleanup();}
});
test('selecting another day preserves pending Add inputs and visibly identifies their destination',async()=>{
 const f=await setup();try{const el=await f.mount();input(el,'add-date','2026-10-03');input(el,'add-dish','soup','change');cls(el,'tm-plan-day')[1].click();assert.equal(focus(el,'add-date').value,'2026-10-03');assert.equal(focus(el,'add-dish').value,'soup');assert.equal(f.render.readAuxiliary('week-a').dirty,true);assert.match(walk(el).find(n=>n.attrs['data-plan-raw-pending']==='true').textContent,/2026-10-03.*Lunch/);assert.equal(f.writes.length,0);}finally{f.cleanup();}
});
test('retired-auth image completion settles its own ticket while the new identity image read stays busy',async()=>{
 const releases=new Map();const f=await setup({image:true,read:(u,identity)=>u.pathname==='/asset'?new Promise(r=>releases.set(identity,r)):undefined});try{const old=await f.mount();await f.flush();f.auth();const current=await f.mount('week-a','uk');await f.flush();assert.equal(releases.size,2);releases.get(1)(new Response('old image',{headers:{'Content-Type':'image/png','X-Source-Revision':A}}));await f.flush();assert.equal(old.querySelectorAll('img').length,0);assert.equal(current.querySelectorAll('img').length,0);assert.equal(f.render.readAuxiliary('week-a').phase,'busy');releases.get(2)(new Response('current image',{headers:{'Content-Type':'image/png','X-Source-Revision':A}}));await f.flush();assert.equal(current.querySelectorAll('img').length,2);assert.equal(f.render.readAuxiliary('week-a').phase,'idle');assert.equal(f.writes.length,0);}finally{f.cleanup();}
});

// Explicit module-loading boundary only; renderer, projection and session remain real.
const previewButton=el=>walk(el).find(n=>n.tagName==='BUTTON'&&n.textContent==='Preview ingredients');
test('optional preview module wait keeps raw edits and settles its original page after departure',async()=>{
 let release;const held=new Promise(r=>release=r);const f=await setup({previewLoad:load=>held.then(load)});try{
 const old=await f.mount();assert.equal(old.querySelector('[data-preview="draft"]'),null);previewButton(old).click();
 assert.equal(f.render.readAuxiliary('week-a').phase,'busy');input(old,'servings-0','9');
 const other=await f.mount('week-b');release();await f.flush();
 assert.equal(old.querySelector('[data-preview="draft"]'),null);assert.equal(other.querySelector('[data-preview="draft"]'),null);assert.equal(f.render.readAuxiliary('week-a').phase,'idle');
 const current=await f.mount();await f.flush();assert.equal(focus(current,'servings-0').value,'9');assert.ok(current.querySelector('[data-preview="draft"]'));assert.equal(f.writes.length,0);
 }finally{release();await f.flush();f.cleanup();}
});
test('optional preview module failure releases only its read and keeps Save available for existing edits',async()=>{
 const f=await setup({previewLoad:()=>Promise.reject(new TypeError('controlled module load failure'))});try{const el=await f.mount();input(el,'servings-0','9');previewButton(el).click();await f.flush();
 assert.ok(el.querySelector('[role="alert"]'));assert.equal(f.render.readAuxiliary('week-a').phase,'idle');assert.equal(focus(el,'servings-0').value,'9');assert.equal(save(el).disabled,false);assert.equal(f.writes.length,0);
 }finally{f.cleanup();}
});


test('plan retains its exact source in secondary content after editable meal rows',async()=>{
 const f=await setup();try{const el=await f.mount(),nodes=walk(el),row=walk(el).find(n=>n.attrs['data-meal-index']!==undefined),version=cls(el,'tm-plan-version')[0];assert.ok(row);assert.ok(version,'source remains available after plan content');assert(nodes.indexOf(version)>nodes.indexOf(row));assert.match(version.textContent,new RegExp(A));assert.equal(cls(el,'tm-status')[0].children.some(n=>n.tagName==='DETAILS'),false);assert.equal(save(el).disabled,true);}finally{f.cleanup();}
});

test('a dish chosen before a day follows that day until an Add date is set',async()=>{
 const f=await setup();
 try{
  const el=await f.mount();input(el,'add-dish','stew','change');cls(el,'tm-plan-day')[1].click();
  assert.equal(focus(el,'add-date').value,'2026-09-15');
  cls(el,'tm-add-form')[0].dispatch('submit');save(el).click();await f.flush();
  assert.ok(f.writes[0].body.meals.some(m=>m.date==='2026-09-15'&&m.dishRef==='stew'));
 }finally{f.cleanup();}
});

test('changing language after adding a linked lunch does not preselect it for dinner',async()=>{
 const f=await setup(),calls=[],rest='week-a/select/'+frozenDishRef,visit=Symbol();
 async function mount(lang,navigationId=visit){
  const el=new Element('main');document.body.replaceChildren(el);
  await f.render(el,{lang,planId:'week-a',route:'admin',rest,navigationId,
   planSelection:{select(){},consumeDish(ref){calls.push(ref);}},setReloadCoverage(){}},rest);
  return el;
 }
 try{
  location.hash='#/admin/plan/'+rest+'?plan=week-a';
  const en=await mount('en');
  cls(en,'tm-add-form')[0].dispatch('submit');
  mealButton(en,'dinner').click();
  assert.equal(focus(en,'add-dish').value,'');
  const uk=await mount('uk');
  assert.equal(mealButton(uk,'dinner').getAttribute('aria-pressed'),'true');
  assert.equal(focus(uk,'add-dish').value,'');
  assert.equal(focus(uk,'add-submit').disabled,true);
  save(uk).click();await f.flush();
  assert.equal(f.writes.length,1);
  assert.deepEqual(f.writes[0].body.meals.slice(3).map(m=>[m.mealType,m.dishRef,m.plannedServings]),[['lunch',frozenDishRef,1]]);
  assert.deepEqual(calls,[frozenDishRef]);
  assert.equal(f.render.readAuxiliary('week-a').dirty,false);
  assert.equal(focus(await mount('zh',Symbol()),'add-dish').value,frozenDishRef,'a new visit preselects the recipe');
 }finally{f.cleanup();}
});

test('reopening the same recipe after saving is a fresh choice even on the same date',async()=>{
 const f=await setup(),rest='week-a/select/'+frozenDishRef;
 async function visit(){
  location.hash='#/admin/plan/'+rest+'?plan=week-a';
  const el=new Element('main');document.body.replaceChildren(el);
  await f.render(el,{lang:'en',planId:'week-a',route:'admin',rest,navigationId:Symbol(),
   planSelection:{select(){},consumeDish(){location.hash='#/admin/plan/week-a?plan=week-a';}},setReloadCoverage(){}},rest);
  return el;
 }
 try{
  const first=await visit();
  cls(first,'tm-add-form')[0].dispatch('submit');save(first).click();await f.flush();
  assert.equal(f.render.readAuxiliary('week-a').dirty,false);
  const next=await visit();
  mealButton(next,'dinner').click();
  assert.equal(focus(next,'add-dish').value,frozenDishRef);
  assert.equal(f.render.readAuxiliary('week-a').dirty,true);
  cls(next,'tm-add-form')[0].dispatch('submit');save(next).click();await f.flush();
  assert.deepEqual(f.writes[1].body.meals.slice(3).map(m=>[m.mealType,m.dishRef]),[['lunch',frozenDishRef],['dinner',frozenDishRef]]);
 }finally{f.cleanup();}
});

for(const late of ['catalog','page'])test('a late language '+late+' cannot reapply a link consumed by a successful save',async()=>{
 let releaseSave,releaseRead,hold=false;
 const rest='week-a/select/'+frozenDishRef,navigationId=Symbol(),calls=[];
 const f=await setup({
  post:()=>new Promise(resolve=>{releaseSave=()=>resolve(Response.json({ok:true,commit:B,blobSha:'after',unchanged:false,warnings:[]}));}),
  read:u=>{
   if(hold&&u.pathname==='/catalog'&&!u.searchParams.has('revision')){
    hold=false;return new Promise(resolve=>{releaseRead=()=>resolve(undefined);});
   }
  },
 });
 async function mount(lang){
  const el=new Element('main');document.body.replaceChildren(el);
  await f.render(el,{lang,planId:'week-a',route:'admin',rest,navigationId,
   planSelection:{select(){},consumeDish(ref){calls.push(ref);location.hash='#/admin/plan/week-a?plan=week-a';}},setReloadCoverage(){}},rest);
  return el;
 }
 try{
  location.hash='#/admin/plan/'+rest+'?plan=week-a';
  const en=await mount('en');
  cls(en,'tm-add-form')[0].dispatch('submit');mealButton(en,'dinner').click();
  save(en).click();await f.flush();
  hold=late==='catalog';
  const loading=hold?mount('uk'):null;
  if(loading){await f.flush();assert.ok(releaseRead,'latest catalog requested');}
  releaseSave();await f.flush();assert.deepEqual(calls,[frozenDishRef]);
  releaseRead?.();
  const uk=await (loading??mount('uk'));await f.flush();
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].body.meals.at(-1).mealType,'lunch');
  assert.equal(focus(uk,'add-dish').value,'');
  assert.equal(focus(uk,'add-submit').disabled,true);
  assert.equal(f.render.readAuxiliary('week-a').dirty,false);
  assert.ok(walk(uk).some(n=>n.getAttribute('href')==='#/admin/publish?plan=week-a'));
 }finally{releaseRead?.();f.cleanup();}
});

test('a confirmed selection survives a language redraw during save and consumes its link exactly once',async()=>{
 let release;const calls=[],rest='week-a/select/'+frozenDishRef;
 const f=await setup({post:()=>new Promise(resolve=>{release=()=>resolve(Response.json({ok:true,commit:B,blobSha:'after',unchanged:false,warnings:[]}));})});
 const previousHistory=globalThis.history;
 globalThis.history={replaceState(_state,_title,hash){location.hash=hash;}};
 location.hash='#/admin/plan/'+rest+'?plan=week-a';
 async function mount(lang){
  const el=new Element('main');document.body.replaceChildren(el);
  await f.render(el,{lang,planId:'week-a',route:'admin',rest,
   planSelection:{select(){},consumeDish(ref){calls.push(ref);}},setReloadCoverage(){}},rest);
  return el;
 }
 try{
  const en=await mount('en');
  cls(en,'tm-add-form')[0].dispatch('submit');save(en).click();await f.flush();
  assert.equal(f.writes[0].body.meals.at(-1).dishRef,frozenDishRef);
  const redraw=mount('uk');await f.flush();assert.deepEqual(calls,[]);
  release();await redraw;await f.flush();
  assert.deepEqual(calls,[frozenDishRef]);assert.equal(f.writes.length,1);
 }finally{release?.();f.cleanup();globalThis.history=previousHistory;}
});

for(const [scenario,date,edit,expectedDates,consumed] of [
 ['discard the Thursday addition','2026-09-17',el=>remove(el,3).click(),['2026-09-14'],false],
 ['replace the Thursday dish','2026-09-17',el=>input(el,'dish-3','stew','change'),['2026-09-14'],false],
 ['remove the new identical lunch','2026-09-14',el=>remove(el,3).click(),['2026-09-14'],false],
 ['remove the old identical lunch','2026-09-14',el=>remove(el,0).click(),['2026-09-14'],true],
 ['keep only the first of two new lunches','2026-09-17',el=>{
   cls(el,'tm-add-form')[0].dispatch('submit');remove(el,4).click();
 },['2026-09-14','2026-09-17'],true],
]){
 test('selection follows the added row when we '+scenario,async()=>{
  const original=seed(),rest='week-a/select/'+frozenDishRef,link='#/admin/plan/'+rest+'?plan=week-a';
  original.meals[0].dishRef=frozenDishRef;
  original.meals[0].plannedServings=1; // Keep the existing lunch byte-identical to a newly added one.
  const f=await setup({read:u=>u.pathname.startsWith('/source/plan')
   ?Response.json({content:original,commit:A,blobSha:'before'}):undefined});
  const previousHistory=globalThis.history;
  globalThis.history={replaceState(_s,_t,hash){location.hash=hash;}};
  try{
   location.hash=link;
   const el=await f.mount(rest);
   input(el,'add-date',date);mealButton(el,'lunch').click();
   cls(el,'tm-add-form')[0].dispatch('submit');
   edit(el);input(el,'servings-1','15');save(el).click();await f.flush();
   assert.equal(f.writes.length,1);
   const saved=f.writes[0].body.meals.filter(row=>row.dishRef===frozenDishRef);
   assert.deepEqual(saved,expectedDates.map(date=>({date,mealType:'lunch',dishRef:frozenDishRef,plannedServings:1})));
   assert.equal(location.hash,consumed?'#/admin/plan/week-a':link);
  }finally{globalThis.history=previousHistory;f.cleanup();}
 });
}

for(const outcome of ['late','lost','not saved']){
 for(const edit of ['add Friday','add then remove Friday','reopen before adding','reopen before confirmation']){
  test('Thursday selection with '+outcome+' response and '+edit,async()=>{
   const rest='week-a/select/'+frozenDishRef,link='#/admin/plan/'+rest+'?plan=week-a';
   const ack=()=>Response.json({ok:true,commit:B,blobSha:'after',unchanged:false,warnings:[]});
   let stored,release,first=true;
   const f=await setup({
    post:body=>{
     if(!first)return ack();
     first=false;
     if(outcome!=='not saved')stored=structuredClone(body);
     if(outcome==='late')return new Promise(resolve=>{release=()=>resolve(ack());});
     throw new Error('lost acknowledgement');
    },
    read:u=>stored&&u.pathname.startsWith('/source/plan')?Response.json({content:stored,commit:B,blobSha:'after'}):undefined,
   });
   const calls=[];
   async function visit(navigationId){
    const el=new Element('main');document.body.replaceChildren(el);
    await f.render(el,{lang:'en',route:'admin',rest,planId:'week-a',navigationId,
     planSelection:{select(){},consumeDish(ref){calls.push([navigationId,ref]);}},setReloadCoverage(){}},rest);
    return el;
   }
   const add=(el,date)=>{input(el,'add-date',date);cls(el,'tm-add-form')[0].dispatch('submit');};
   const dates=write=>write.body.meals.filter(m=>m.dishRef===frozenDishRef).map(m=>m.date);
   try{
    location.hash=link;
    const original=Symbol(),reopened=Symbol(),thursday='2026-09-17',friday='2026-09-18';
    let el=await visit(original);add(el,thursday);save(el).click();await f.flush();
    assert.deepEqual(dates(f.writes[0]),[thursday]);
    const newVisit=edit.startsWith('reopen');
    if(newVisit)el=await visit(reopened);
    if(edit!=='reopen before confirmation')add(el,friday);
    if(edit==='add then remove Friday')remove(el,4).click();
    assert.deepEqual(calls,[]);
    if(outcome==='late')release();
    else walk(el).find(n=>n.tagName==='BUTTON'&&n.textContent==='Verify save outcome').click();
    await f.flush();
    assert.equal(f.writes.length,1);
    const consumed=!newVisit&&outcome!=='not saved';
    assert.deepEqual(calls,consumed?[[original,frozenDishRef]]:[]);
    if(edit==='reopen before confirmation')add(el,friday);
    assert.equal(save(el).disabled,false,'later edits are still unsaved');
    save(el).click();await f.flush();
    assert.deepEqual(dates(f.writes[1]),edit==='add then remove Friday'?[thursday]:[thursday,friday]);
    assert.deepEqual(calls,[[newVisit?reopened:original,frozenDishRef]],'consume once, on the right visit');
   }finally{release?.();f.cleanup();}
  });
 }
}

test('an uncertain selection keeps its link until the saved meal has been verified',async()=>{
 let saved;const rest='week-a/select/'+frozenDishRef;
 const f=await setup({
  post:async body=>{saved=body;throw new Error('lost acknowledgement');},
  read:u=>saved&&u.pathname.startsWith('/source/plan')?Response.json({content:saved,commit:B,blobSha:'after'}):undefined,
 });
 const previousHistory=globalThis.history;
 globalThis.history={replaceState(_s,_t,hash){location.hash=hash;}};
 try{
  const link='#/admin/plan/'+rest;location.hash=link;
  const el=await f.mount(rest);
  cls(el,'tm-add-form')[0].dispatch('submit');save(el).click();await f.flush();
  assert.equal(location.hash,link);
  // A later local deletion must not rewrite what the server is about to confirm.
  remove(el,3).click();
  const recover=walk(el).find(x=>x.tagName==='BUTTON'&&x.textContent==='Verify save outcome');
  assert.ok(recover);recover.click();await f.flush();
  assert.equal(f.writes.length,1);assert.equal(location.hash,'#/admin/plan/week-a');
 }finally{globalThis.history=previousHistory;f.cleanup();}
});
