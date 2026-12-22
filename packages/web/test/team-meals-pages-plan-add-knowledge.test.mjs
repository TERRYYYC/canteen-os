// #202: the plan page's Add form offers catalog, saved and inbox dishes, fixes the last two with the existing
// knowledge calls, and keeps the same button in place when a dish is chosen. Same production page as the other
// plan tests: only the transports (team API and knowledge API fetch) are fixtures.
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test,after} from 'node:test';
const here=dirname(fileURLToPath(import.meta.url)),require=createRequire(import.meta.url),vr=createRequire(require.resolve('vite/package.json')),esbuild=await import(pathToFileURL(vr.resolve('esbuild')));
const dir=await mkdtemp(join(tmpdir(),'plan-add-knowledge-'));after(()=>rm(dir,{recursive:true,force:true}));
const entry=join(here,'../src/pages/admin/plan.ts'),bundle=await esbuild.build({stdin:{contents:(await readFile(entry,'utf8'))+`
export {createTeamMealsApi} from ${JSON.stringify(join(here,'../src/api/team-meals.ts'))};
export {createKnowledgeApi} from ${JSON.stringify(join(here,'../src/api/knowledge.ts'))};
export {inspectReloadSafety,createPageReloadCoverage} from ${JSON.stringify(join(here,'../src/view-models/reload-safety.ts'))};
export {applyPlanImport} from ${JSON.stringify(join(here,'../src/pages/admin/plan-import.ts'))};`,
 resolveDir:dirname(entry),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
const file=join(dir,'page.mjs');await writeFile(file,bundle.outputFiles[0].text);
// The import page's own merge, exposed as team-meals-pages-import.test.mjs exposes it: its source with an export added.
const importEntry=join(here,'../src/pages/admin/import.ts'),importBundle=await esbuild.build({stdin:{contents:(await readFile(importEntry,'utf8'))+'\nexport { mergePlan };',
 resolveDir:dirname(importEntry),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
await writeFile(join(dir,'import.mjs'),importBundle.outputFiles[0].text);
const {mergePlan}=await import(pathToFileURL(join(dir,'import.mjs')));

class Element{
 constructor(tag='',text=''){this.tagName=tag.toUpperCase();this.text=text;this.children=[];this.attrs={};this.listeners={};this.style={};this.value='';this.disabled=false;this.validity={badInput:false};this.parentNode=null;this.classList={add:x=>this.setAttribute('class',`${this.attrs.class??''} ${x}`),remove:x=>this.setAttribute('class',(this.attrs.class??'').split(' ').filter(c=>c!==x).join(' '))};}
 setAttribute(k,v){this.attrs[k]=String(v);if(k==='value')this.value=String(v);if(k==='disabled')this.disabled=true;}getAttribute(k){return this.attrs[k]??null;}removeAttribute(k){delete this.attrs[k];}
 get dataset(){return Object.fromEntries(Object.entries(this.attrs).filter(([k])=>k.startsWith('data-')).map(([k,v])=>[k.slice(5),v]));}
 appendChild(c){c.parentNode?.children&&c.parentNode!==this&&(c.parentNode.children=c.parentNode.children.filter(x=>x!==c));c.parentNode=this;this.children.push(c);if(this.tagName==='SELECT'&&c.tagName==='OPTION'&&(this.children.length===1||c.attrs.selected!==undefined))this.value=c.attrs.value??'';return c;}
 append(...cs){cs.forEach(c=>this.appendChild(c));}replaceChildren(...cs){this.children.forEach(c=>c.parentNode=null);this.children=[];this.text='';this.append(...cs);}
 remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(c=>c!==this);this.parentNode=null;}
 get firstChild(){return this.children[0]??null;}get isConnected(){return this.tagName==='BODY'||!!this.parentNode?.isConnected;}get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}set textContent(s){this.replaceChildren();this.text=String(s);}
 addEventListener(t,f){(this.listeners[t]??=[]).push(f);}dispatch(t){if(t==='click'&&this.disabled)return;for(const fn of this.listeners[t]??[])fn({target:this,preventDefault(){}});}click(){this.dispatch('click');}focus(options){document.activeElement=this;document.focusOptions=options;}
 querySelector(s){return this.querySelectorAll(s)[0]??null;}querySelectorAll(s){return walk(this).slice(1).filter(el=>{const m=s.match(/^\[([^=]+)="([^"]+)"\]$/);return m?el.attrs[m[1]]===m[2]:s.startsWith('.')?(el.attrs.class??'').split(' ').includes(s.slice(1)):el.tagName===s.toUpperCase();});}
}
const walk=n=>[n,...n.children.flatMap(walk)],cls=(n,c)=>walk(n).filter(x=>(x.attrs.class??'').split(' ').includes(c)),focus=(n,key)=>walk(n).find(x=>x.attrs['data-focus']===key),tick=()=>new Promise(r=>setImmediate(r));
const save=el=>cls(el,'tm-actions')[0].querySelector('button'),rows=el=>walk(el).filter(x=>x.attrs['data-meal-index']!==undefined);
const addForm=el=>cls(el,'tm-add-form')[0],addButton=el=>addForm(el).children.find(x=>x.tagName==='BUTTON');
const input=(el,key,value,type='input')=>{const node=focus(el,key);node.value=value;node.dispatch(type);};
// A browser click on a submit button submits its form, but only while the button is still in the page.
const press=button=>{if(button.disabled||!button.isConnected)return;let form=button.parentNode;while(form&&form.tagName!=='FORM')form=form.parentNode;form?.dispatch('submit');};
const notes=el=>cls(el,'tm-plan-add-notes')[0];
const A='a'.repeat(40),C='c'.repeat(40);
const FIXED='11111111-1111-4111-8111-111111111111',SAVED='22222222-2222-4222-8222-222222222222',NEW='33333333-3333-4333-8333-333333333333',CANDIDATE='44444444-4444-4444-8444-444444444444',DONE='55555555-5555-4555-8555-555555555555';
const dishRefOf=(id,version)=>`kb-${id.replaceAll('-','')}-v${version}`;
const seed=()=>({schemaVersion:'3',meals:[{date:'2026-09-14',mealType:'lunch',dishRef:'soup',plannedServings:8},{date:'2026-09-15',mealType:'dinner',dishRef:'stew',plannedServings:12},{date:'2026-09-16',mealType:'lunch',dishRef:'soup'}]});
const REVIEWER='CanteenOS：直接存为菜谱（复核在 app 外，ADR-0011）',NOTE='app 里没有人审核来源；复核在 app 外进行。';
const QUANTITY={zh:'份数按每份记的菜，每个用量都要写明出处：盐',en:'For a dish counted per serving, every amount needs its source: salt',uk:'Для страви на порцію кожна кількість потребує джерела: сіль'};
const UNCLASSIFIED={zh:'这一版有还没分类的「视频里没说清」条目，分完类再排进菜单',en:'This version has unsorted unclear items; sort them before putting it on a menu',uk:'У цій версії є несортовані неясні пункти; відсортуйте їх перед додаванням у меню'};
let serial=0;

async function setup({knowledge=true,kbRead,review,materialize,teamRead,teamWrite,archived=new Set()}={}){
 globalThis.HTMLElement=Element;globalThis.MutationObserver=class{observe(){}disconnect(){}};globalThis.window={addEventListener(){}};globalThis.location={hash:'#/admin/plan/week-a'};
 globalThis.document={body:new Element('body'),createElement:t=>new Element(t),createTextNode:t=>new Element('',t),activeElement:null};
 const storage=new Map();globalThis.localStorage=globalThis.sessionStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const page=await import(`${pathToFileURL(file)}?case=${++serial}`),writes=[],kbWrites=[];
 // The controlled repository: one dish fixed from the knowledge base, plus two Git dishes.
 const head={commit:A,dishes:{soup:{schemaVersion:'3',name:{en:'Soup',zh:'汤'},components:[]},stew:{schemaVersion:'3',name:{en:'Stew',zh:'炖菜'},components:[]},
  [dishRefOf(FIXED,1)]:{schemaVersion:'3',name:{en:'Fixed omelette',zh:'固定蛋饼'},components:[],provenance:{source:'knowledge',recipeId:FIXED,recipeVersion:1,snapshotHash:'h'}}}};
 const recipes=[{id:FIXED,title:{en:'Fixed omelette'},version:1},{id:SAVED,title:{en:'Tomato and egg',zh:'番茄炒蛋'},version:2}];
 const inbox=[{id:'item-1',candidateSummary:{candidateId:CANDIDATE,title:{en:'Tomato and egg soup',zh:'番茄蛋汤'},status:'needs_review'}},{id:'item-2',candidateSummary:null},{id:'item-3',candidateSummary:{candidateId:DONE,title:{en:'Old'},status:'approved'}}];
 const fix=(id,version)=>{const dishRef=dishRefOf(id,version);head.commit=C;head.dishes[dishRef]={schemaVersion:'3',name:{en:`Recipe ${id.slice(0,4)}`},components:[],provenance:{source:'knowledge',recipeId:id,recipeVersion:version,snapshotHash:'h'}};return {dishRef,recipeId:id,recipeVersion:version,commit:C,unchanged:false};};
 const api=page.createTeamMealsApi('https://plan-add-fixture.invalid',{mode:'mock',token:()=>'explicit-local-fixture',identity:()=>1,fetch:async(url,init)=>{const u=new URL(url);
  if(init.method==='POST'){const body=JSON.parse(init.body);if(teamWrite){const response=await teamWrite(u,body);if(response)return response;}
   writes.push({id:u.pathname,body});return Response.json({ok:true,commit:'b'.repeat(40),blobSha:'after',unchanged:false,warnings:[]});}
  if(teamRead){const response=await teamRead(u);if(response)return response;}
  if(u.pathname==='/catalog')return Response.json({commit:u.searchParams.get('revision')??head.commit,dishes:{...head.dishes},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}});
  return Response.json({content:seed(),commit:A,blobSha:'before'});}});
 const kb=page.createKnowledgeApi({base:'https://plan-add-fixture.invalid',token:()=>'explicit-local-fixture',session:()=>1,fetch:async(url,init={})=>{const u=new URL(url),method=init.method??'GET';
  if(method==='GET'){
   if(kbRead){const response=await kbRead(u);if(response)return response;}
   // Archive state of one version (both roles may read it).
   const adoption=/^\/knowledge\/recipes\/([0-9a-f-]{36})\/revisions\/(\d+)\/adoption$/.exec(u.pathname);
   if(adoption)return Response.json({recipeId:adoption[1],recipeVersion:Number(adoption[2]),current:{version:Number(adoption[2]),archived:archived.has(adoption[1])},kitchenApproval:null});
   if(u.pathname==='/knowledge/recipes')return Response.json({items:recipes,nextCursor:null});
   if(u.pathname==='/knowledge/favorites/items'&&u.searchParams.get('state')==='needs_review')return Response.json({items:inbox,nextCursor:null});
   return Response.json({error:{code:'not_found',message:'no'}},{status:404});
  }
  const write={path:u.pathname,key:new Headers(init.headers).get('Idempotency-Key'),body:JSON.parse(init.body)};kbWrites.push(write);
  const reviewed=/^\/knowledge\/favorites\/candidates\/([0-9a-f-]{36})\/review$/.exec(u.pathname);
  if(reviewed){
   if(review){const response=await review(write);if(response)return response;}
   // The KB turns the candidate into a saved recipe; the inbox no longer lists it.
   inbox.splice(inbox.findIndex(item=>item.candidateSummary?.candidateId===reviewed[1]),1);recipes.push({id:NEW,title:{en:'Tomato and egg soup'},version:1});
   return Response.json({id:reviewed[1],status:'approved',recipeId:NEW,recipeVersion:1,reviewer:write.body.reviewer});
  }
  const fixed=/^\/knowledge-materializations\/recipes\/([0-9a-f-]{36})$/.exec(u.pathname);
  if(fixed){if(materialize){const response=await materialize(write,{fix});if(response)return response;}return Response.json(fix(fixed[1],write.body.recipeVersion));}
  return Response.json({error:{code:'not_found',message:'no'}},{status:404});}});
 const render=page.createPlanRenderer(api,knowledge?()=>kb:undefined),coverage=page.createPageReloadCoverage();
 const flush=async()=>{for(let i=0;i<20;i++)await tick();};
 const mount=async(id='week-a',lang='en',local=false)=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);await render(el,{lang,planId:id,route:'admin',rest:id,refreshLocalPublication:local?async()=>{}:undefined,setReloadCoverage:coverage.beginRender('admin',`plan/${id}`)},id);await flush();return el;};
 return{page,api,render,writes,kbWrites,head,mount,flush,fix,archived,cleanup(){api.dispose();document.body.replaceChildren();}};
}
const groups=el=>focus(el,'add-dish').children.filter(n=>n.tagName==='OPTGROUP').map(g=>[g.attrs.label,g.children.map(o=>o.attrs.value)]);

test('Add lists dishes ready for menus, saved recipes and inbox candidates in labelled groups; a fixed version is listed once',async()=>{
 const f=await setup();try{
  const el=await f.mount();
  assert.deepEqual(groups(el),[
   ['Ready for menus',['soup','stew',dishRefOf(FIXED,1)]],
   ['Saved recipes · not on a menu yet',[`recipe:${SAVED}:2`]],
   ['Inbox · not saved as a recipe yet',[`candidate:${CANDIDATE}`]],
  ]);
  assert.match(focus(el,'add-dish').textContent,/Tomato and egg · KB v2 · 22222222/);
  const zh=await f.mount('week-a','zh');
  assert.deepEqual(groups(zh).map(([label])=>label),['可排菜品 · 已固定版本','已存菜谱 · 添加时固定版本','收藏草稿 · 添加时存为菜谱']);
  assert.match(focus(zh,'add-dish').textContent,/番茄炒蛋 · KB v2/);
  assert.equal(f.kbWrites.length,0,'listing writes nothing');
 }finally{f.cleanup();}
});

test('an inbox candidate is saved, fixed and added in order, and the plan can be saved with it',async()=>{
 const f=await setup();try{
  const el=await f.mount();
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
  assert.match(notes(el).textContent,/saves it as a recipe, puts this version on a menu, then adds it to the plan/);
  press(addButton(el));await f.flush();
  assert.deepEqual(f.kbWrites.map(w=>w.path),[`/knowledge/favorites/candidates/${CANDIDATE}/review`,`/knowledge-materializations/recipes/${NEW}`]);
  assert.deepEqual(f.kbWrites[0].body,{decision:'approve',reviewer:REVIEWER,note:NOTE},'the same fixed system label as the inbox (ADR-0011)');
  assert.deepEqual(f.kbWrites[1].body,{recipeVersion:1});
  assert.equal(rows(el).length,4);
  assert.equal(focus(el,'add-dish').value,dishRefOf(NEW,1),'the choice now points at the fixed dish');
  assert.equal(f.render.readAuxiliary('week-a').dirty,false,'nothing is left pending in the Add form');
  assert.deepEqual(groups(el).map(([label,values])=>[label,values.includes(dishRefOf(NEW,1))]),[['Ready for menus',true],['Saved recipes · not on a menu yet',false]],'the inbox is re-read: the candidate left it');
  assert.equal(save(el).disabled,false);save(el).click();await f.flush();
  assert.deepEqual(f.writes.at(-1).body.meals.at(-1),{date:'2026-09-14',mealType:'lunch',dishRef:dishRefOf(NEW,1),plannedServings:1});
  const publish=()=>walk(cls(el,'tm-actions')[0]).find(node=>node.attrs.href==='#/admin/publish?plan=week-a');
  assert.ok(publish(),'the saved plan has a direct publish action for this week');
  input(el,'servings-0','6');
  assert.equal(publish(),undefined,'do not offer to publish unsaved changes');
 }finally{f.cleanup();}
});

test('a saved recipe is fixed at its listed version and added, without saving it again',async()=>{
 const f=await setup();try{
  const el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  assert.match(notes(el).textContent,/puts this version on a menu, then adds it to the plan/);
  press(addButton(el));await f.flush();
  assert.deepEqual(f.kbWrites.map(w=>[w.path,w.body]),[[`/knowledge-materializations/recipes/${SAVED}`,{recipeVersion:2}]]);
  assert.equal(rows(el).at(-1).textContent.includes('Recipe 2222'),true);
  assert.equal(focus(el,'servings-3').value,'1');
  assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

test('a Worker refusal shows the registered words beside Add, adds nothing and keeps the choice',async()=>{
 const f=await setup({materialize:()=>Response.json({errors:[{path:'/recipe/ingredients/0',code:'quantity_source_required',message:QUANTITY.zh,messages:QUANTITY}]},{status:422})});try{
  const el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  const alert=cls(addForm(el),'tm-plan-add-result')[0];
  assert.equal(alert.attrs.role,'alert');
  assert.match(alert.textContent,/^For a dish counted per serving, every amount needs its source\. Add the source to each amount/,'the kit wording comes first');
  assert.match(alert.textContent,/every amount needs its source: salt/,'the Worker line with its detail follows');
  assert.match(alert.textContent,/The dish was not added; the plan is unchanged\./);
  assert.equal(alert.querySelectorAll('a')[0].attrs.href,`#/admin/knowledge/${SAVED}`);
  assert.equal(rows(el).length,3);assert.equal(save(el).disabled,true);assert.equal(f.writes.length,0);
  assert.equal(focus(el,'add-dish').value,`recipe:${SAVED}:2`);
  assert.equal(f.page.inspectReloadSafety().records.some(r=>r.phase==='unknown'),false,'a definite refusal leaves nothing unconfirmed');
  const zh=await f.mount('week-a','zh');press(addButton(zh));await f.flush();
  assert.match(cls(addForm(zh),'tm-plan-add-result')[0].textContent,/^份数按每份记的菜，每个用量都要写明出处。在材料里补上出处/);
 }finally{f.cleanup();}
});

test('a candidate whose fixing is refused stays saved once: the retry continues from the recipe and the Worker words are shown',async()=>{
 const f=await setup({materialize:()=>Response.json({errors:[{path:'/recipe/unknowns/0',code:'recipe_unknowns_unclassified',message:UNCLASSIFIED.zh,messages:UNCLASSIFIED}]},{status:422})});try{
  const el=await f.mount('week-a','uk');
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');press(addButton(el));await f.flush();
  assert.match(cls(addForm(el),'tm-plan-add-result')[0].textContent,new RegExp(`^${UNCLASSIFIED.uk}`),'an unregistered code shows the Worker’s own sentence in the page language');
  assert.equal(focus(el,'add-dish').value,`recipe:${NEW}:1`,'the choice moved to the saved recipe');
  assert.ok(groups(el).find(([label])=>label.startsWith('Збережені рецепти'))[1].includes(`recipe:${NEW}:1`));
  press(addButton(el));await f.flush();
  assert.deepEqual(f.kbWrites.map(w=>w.path.split('/')[2]),['favorites','recipes','recipes'],'reviewed once, fixing tried twice');
  assert.notEqual(f.kbWrites[1].key,f.kbWrites[2].key,'a definite refusal wrote nothing, so the next try is a new request');
  assert.equal(rows(el).length,3);assert.equal(f.writes.length,0);
 }finally{f.cleanup();}
});

test('repeated clicks while fixing write once; an unconfirmed result is checked with the same request before anything is added',async()=>{
 let release,calls=0;
 const f=await setup({materialize:()=>++calls===1?new Promise(resolve=>release=resolve):undefined});try{
  const el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  const button=addButton(el);
  press(button);await f.flush();
  assert.equal(button.disabled,true);assert.equal(focus(el,'add-dish').disabled,true);
  press(button);addForm(el).dispatch('submit');await f.flush();
  assert.equal(f.kbWrites.length,1,'clicks and Enter while busy send nothing');
  assert.equal(f.page.inspectReloadSafety().reason,'saving');
  release(Response.json({error:{code:'upstream_error',message:'lost'}},{status:502}));await f.flush();
  assert.equal(rows(el).length,3);
  assert.match(notes(el).textContent,/The result is not confirmed yet\. Use Add a dish again to check it with the original request/);
  assert.equal(f.page.inspectReloadSafety().reason,'unknown','leaving the page now warns');
  assert.equal(addButton(el),button);assert.equal(button.disabled,false);
  press(button);await f.flush();
  assert.equal(f.kbWrites.length,2);
  assert.equal(f.kbWrites[1].key,f.kbWrites[0].key,'the same Idempotency-Key');
  assert.deepEqual(f.kbWrites[1].body,f.kbWrites[0].body);
  assert.equal(rows(el).length,4,'added exactly once');
  assert.notEqual(f.page.inspectReloadSafety().reason,'unknown');
 }finally{f.cleanup();}
});

test('when the knowledge base cannot be read, Add still lists and adds dishes ready for menus, and can read again',async()=>{
 let down=true;
 const f=await setup({kbRead:()=>down?Response.json({error:{code:'upstream_error',message:'down'}},{status:502}):undefined});try{
  const el=await f.mount();
  assert.deepEqual(groups(el),[['Ready for menus',['soup','stew',dishRefOf(FIXED,1)]]]);
  assert.match(notes(el).textContent,/The inbox and recipe library could not be read; only dishes ready for menus are listed\./);
  input(el,'add-dish','stew','change');press(addButton(el));
  assert.equal(rows(el).length,4);assert.equal(f.kbWrites.length,0);
  down=false;notes(el).querySelector('button').click();await f.flush();
  assert.equal(groups(el).length,3);
 }finally{f.cleanup();}
});

test('choosing a dish keeps the same Add button in place and the date and meal folded; pressing it right away adds the dish',async()=>{
 // The field trial: choose a dish, then press where the button was. Catalog only, as on that day.
 const f=await setup({knowledge:false});try{
  const el=await f.mount();
  const form=addForm(el),button=addButton(el),extra=cls(el,'tm-plan-add-extra')[0];
  // Everything laid out before the button in document order; the date and meal fields come after it.
  // Tags only: the status line's text and class may change, but no box may be added or removed above the button.
  const before=node=>{const all=walk(el);return all.slice(0,all.indexOf(node)).map(n=>n.tagName);};
  const layout=before(button);
  // The user's pointer and focus are on the list when the choice lands; the page then repaints.
  focus(el,'add-dish').focus();
  input(el,'add-dish','stew','change');
  assert.equal(addForm(el),form,'the same form');
  assert.equal(addButton(el),button,'the same button element');
  assert.equal(button.isConnected,true);
  assert.equal(Object.hasOwn(extra.attrs,'open'),false,'choosing a dish does not unfold the date and meal');
  assert.deepEqual(before(button),layout,'nothing above or before the button was added or removed');
  assert.match(notes(el).textContent,/The Add choices have not been added to the plan/,'the reminder is below the button');
  assert.equal(cls(el,'tm-plan-unsaved').length,0,'no bar sticks to the bottom over the button for a choice alone');
  assert.equal(document.activeElement,focus(el,'add-dish'),'focus stays on the list');
  assert.deepEqual(document.focusOptions,{preventScroll:true},'and restoring it does not scroll the page under the pointer');
  assert.equal(save(el).disabled,true);
  press(button);
  assert.equal(rows(el).length,4);
  assert.equal(rows(el).at(-1).textContent.includes('Stew'),true);
  assert.equal(save(el).disabled,false,'Save plan is available right away');
  assert.equal(cls(el,'tm-plan-unsaved').length,1,'the plan itself changed, so the unsaved bar shows now');
  input(el,'add-date','2026-09-16');
  assert.equal(Object.hasOwn(extra.attrs,'open'),true,'changing the date still shows the date and meal');
  assert.equal(addButton(el),button);
 }finally{f.cleanup();}
});

// #203 review: R1–R3 are the reviewer's counterexamples, each failing before the fix.
const CONFLICT={errors:[{path:'',code:'conflict',message:'此菜谱版本已写入不同内容，不能覆盖固定快照'}]};
const latestCatalog=u=>u.pathname==='/catalog'&&!u.searchParams.get('revision');

test('R1: a fix that ends after leaving the plan updates the plan page opened since; that page adds with its own click',async()=>{
 let release;const f=await setup({materialize:()=>new Promise(resolve=>release=resolve)});try{
  let el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1);
  await f.mount('week-b');el=await f.mount();
  assert.equal(addButton(el).disabled,true,'still fixing when the user is back');
  release(Response.json(f.fix(SAVED,2)));await f.flush();
  assert.equal(addButton(el).disabled,false,'the page in front hears that the fix ended');
  assert.equal(focus(el,'add-dish').disabled,false);
  assert.doesNotMatch(notes(el).textContent,/Putting it on a menu/);
  assert.match(notes(el).textContent,/This version is on a menu now but not in the plan yet/);
  assert.equal(rows(el).length,3,'the page that was left writes nothing into this one');
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1,'not fixed a second time');
  assert.equal(rows(el).length,4);assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

test('R2: an unconfirmed fix is confirmed by repeating the same request: a write that landed is answered unchanged and added once',async()=>{
 let calls=0;
 const f=await setup({materialize:(write,{fix})=>{
  // The first try lands but its answer is lost; the Worker answers the same request again as unchanged (08).
  if(++calls===1){fix(SAVED,2);return Response.json({error:{code:'upstream_error',message:'lost'}},{status:502});}
  return Response.json({...fix(SAVED,2),unchanged:true});}});try{
  const el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  assert.match(notes(el).textContent,/The result is not confirmed yet/);assert.equal(rows(el).length,3);
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,2);assert.equal(f.kbWrites[1].key,f.kbWrites[0].key,'the same request first');
  assert.equal(rows(el).length,4,'the confirmed version is added');
  assert.notEqual(f.page.inspectReloadSafety().reason,'unknown');
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,2,'never a new key for a version already fixed');
 }finally{f.cleanup();}
});

test('R2: a refusal after an unconfirmed fix stands, even when the version shows up in the dish list; presence is never taken as success',async()=>{
 let calls=0;
 const f=await setup({materialize:(write,{fix})=>{
  // The first try lands but its answer is lost; the Worker then cannot verify it against its first dependencies.
  if(++calls===1){fix(SAVED,2);return Response.json({error:{code:'upstream_error',message:'lost'}},{status:502});}
  return Response.json(CONFLICT,{status:409});}});try{
  const el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  press(addButton(el));await f.flush();
  assert.deepEqual(f.kbWrites.map(w=>w.key),[f.kbWrites[0].key,f.kbWrites[0].key],'the check reuses the original request');
  assert.match(cls(addForm(el),'tm-plan-add-result')[0].textContent,/The dish was not added; the plan is unchanged\./);
  assert.equal(rows(el).length,3,'the dish is in the list but not verified, so it is not added');
  assert.notEqual(f.page.inspectReloadSafety().reason,'unknown');
 }finally{f.cleanup();}
});

test('R3: after a confirmed fix, a failed dish-list read is what Add retries; it never adds a dish the list has not confirmed',async()=>{
 let failNext=false,reads=0;
 const f=await setup({materialize:(write,{fix})=>{failNext=true;return Response.json(fix(SAVED,2));},
  teamRead:u=>{if(!latestCatalog(u))return;reads++;if(failNext){failNext=false;return Response.json({ok:false,errors:[{path:'',code:'upstream_error',message:'down'}]},{status:502});}}});try{
  const el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,3,'nothing is added before the dish list has the fixed dish');
  assert.match(notes(el).textContent,/This version is on a menu now but not in the plan yet/);
  assert.equal(focus(el,'add-dish').value,`recipe:${SAVED}:2`,'the choice stays at the fixed stage');
  const before=reads;
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1,'not fixed again');
  assert.equal(reads>before,true,'Add read the dish list again');
  assert.equal(rows(el).length,4);
  assert.equal(rows(el).at(-1).textContent.includes('Recipe 2222'),true,'the row shows the dish name, not a raw id');
 }finally{f.cleanup();}
});

test('Mac Add finds recorded names across languages, including fixed versions, saved recipes and candidates',async()=>{
 const f=await setup();try{
  f.head.dishes.soup.name.uk='Суп';
  const el=await f.mount('week-a','zh',true);
  const options=()=>groups(el).flatMap(([,vs])=>vs);
  input(el,'add-search','суп');
  assert.deepEqual(options(),['soup']);
  assert.match(focus(el,'add-dish').textContent,/Суп/);
  input(el,'add-search','OMELETTE');
  assert.deepEqual(options(),[dishRefOf(FIXED,1)]);
  input(el,'add-search','Tomato');
  assert.deepEqual(options(),[`recipe:${SAVED}:2`,`candidate:${CANDIDATE}`]);
  assert.match(focus(el,'add-dish').textContent,/Tomato and egg/);
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  assert.equal(addButton(el).disabled,false,'a matching translation can be selected');
  input(el,'add-search','soup');
  assert.equal(addButton(el).disabled,true,'selection outside the new filter remains protected');
  assert.equal(focus(el,'add-dish').value,`recipe:${SAVED}:2`);
  input(el,'add-search','');
  assert.doesNotMatch(focus(el,'add-dish').textContent,/Tomato/);
  const en=await f.mount('week-b','en',true);
  input(en,'add-search','番茄炒蛋');
  assert.deepEqual(groups(en).flatMap(([,vs])=>vs),[`recipe:${SAVED}:2`]);
  assert.equal(f.writes.length+f.kbWrites.length,0);
 }finally{f.cleanup();}
});

test('tag facets compose with name search, preserve the existing selection, and follow exact dish versions',async()=>{
 const digest='a'.repeat(64);
 const make=(id,version,heat,category,methods)=>({kind:typeof version==='number'?'recipe':'candidate',id,title:{zh:'测试'},version,
   origin:'curated',revision:1,tags:{cuisine:'chinese',heat,category,methods}});
 const items=[make(SAVED,2,'optional','hot',['stir_fry']),make(CANDIDATE,digest,'none','soup',['boil']),make(FIXED,2,'none','hot',['pan_fry'])];
 const f=await setup({kbRead:u=>{
  if(u.pathname==='/knowledge/kitchen/dish-tags')return Response.json({items,total:items.length,nextCursor:null});
  if(u.pathname==='/knowledge/favorites/items')return Response.json({items:[{id:'item-1',candidateSummary:{
   candidateId:CANDIDATE,digest,status:'needs_review',title:{zh:'番茄蛋汤',en:'Tomato and egg soup'}}}],nextCursor:null});
 }});
 try{
  const el=await f.mount('week-a','zh',true);
  const options=()=>groups(el).flatMap(([,entries])=>entries);
  assert.ok(focus(el,'facet-heat'));
  input(el,'facet-heat','optional','change');
  assert.match(addForm(el).textContent,/蘸料/);
  input(el,'facet-heat','none','change');
  assert.doesNotMatch(addForm(el).textContent,/蘸料/);
  assert.deepEqual(options(),[`candidate:${CANDIDATE}`],'an older fixed version is not tagged by name or latest recipe ID');
  input(el,'facet-category','soup','change');
  input(el,'add-search','番茄');
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
  assert.match(notes(el).textContent,/不辣/);
  assert.equal(addButton(el).disabled,false);
  focus(el,'facet-reset').click();
  input(el,'facet-methods','stir_fry','change');
  assert.equal(addButton(el).disabled,true);
  assert.equal(focus(el,'add-dish').value,`candidate:${CANDIDATE}`);
  press(addButton(el));assert.equal(f.writes.length+f.kbWrites.length,0);
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  assert.equal(addButton(el).disabled,false);
  press(addButton(el));await f.flush();
  assert.match(rows(el).find(row=>row.attrs['data-meal-index']==='3').textContent,/小炒/);
  assert.equal(focus(el,'servings-3').value,'1');
 }finally{f.cleanup();}
});

test('tag filter counts follow the name search, excluding a retained nonmatching selection',async()=>{
 const tags={cuisine:'chinese',heat:'none',category:'hot',methods:['pan_fry']};
 const item={kind:'recipe',id:FIXED,version:1,title:{zh:'固定蛋饼'},tags,revision:1,origin:'chef'};
 const items=[item,{...item,id:SAVED,version:2,tags:{...tags,heat:'spicy'}}];
 const f=await setup({kbRead:u=>u.pathname==='/knowledge/kitchen/dish-tags'?Response.json({items,total:2,nextCursor:null}):undefined});
 try{
  const el=await f.mount('week-a','zh',true);
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  input(el,'add-search','蛋饼');
  assert.deepEqual(focus(el,'facet-heat').children.map(o=>o.attrs.value),['','none']);
  assert.equal(addButton(el).disabled,true);
  input(el,'add-search','');
  assert.deepEqual(focus(el,'facet-heat').children.map(o=>o.attrs.value),['','none','spicy']);
 }finally{f.cleanup();}
});

test('a late inbox page cannot swap the digest of a candidate already filtered in another language',async()=>{
 const fresh='b'.repeat(64),stale='a'.repeat(64);
 const item={kind:'candidate',id:CANDIDATE,version:fresh,title:{en:'Fresh soup'},revision:1,origin:'curated',
  tags:{cuisine:'chinese',heat:'none',category:'soup',methods:['boil']}};
 const inbox=digest=>Response.json({items:[{id:'item',candidateSummary:{candidateId:CANDIDATE,digest,
  title:{en:digest===fresh?'Fresh soup':'Old dish'},status:'needs_review'}}],nextCursor:null});
 let resolveOld;
 const f=await setup({kbRead:u=>{
  if(u.pathname==='/knowledge/kitchen/dish-tags')return Response.json({items:[item],total:1,nextCursor:null});
  if(u.pathname==='/knowledge/favorites/items')return resolveOld?inbox(fresh):new Promise(resolve=>{resolveOld=resolve;});
 }});
 try{
  await f.mount('week-a','zh',true);
  const en=await f.mount('week-a','en',true);
  input(en,'facet-heat','none','change');
  input(en,'add-dish',`candidate:${CANDIDATE}`,'change');
  resolveOld(inbox(stale));await f.flush();
  assert.match(focus(en,'add-dish').textContent,/Fresh soup/);
  press(addButton(en));await f.flush();
  assert.equal(f.kbWrites[0].body.digest,fresh);
 }finally{f.cleanup();}
});

test('filtering by title never adds, saves or replaces an unfinished choice',async()=>{
 const f=await setup();try{
  const el=await f.mount();
  input(el,'add-search','tomato');
  assert.deepEqual(groups(el).flatMap(([,vs])=>vs),[`recipe:${SAVED}:2`,`candidate:${CANDIDATE}`]);
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
  input(el,'add-search','Stew');
  assert.equal(focus(el,'add-dish').value,`candidate:${CANDIDATE}`);
  assert.ok(groups(el).flatMap(([,vs])=>vs).includes('stew'));
  assert.equal(addButton(el).disabled,true,'a previous choice outside the filter cannot be added by mistake');
  assert.equal(f.writes.length+f.kbWrites.length,0);
 }finally{f.cleanup();}
});

// Review of ae3babf (thread_mxrzrludvw4ebupe#0001797543902568-000186-081c137c, reproduced by plan-add-race.inc in
// astra-ae3babf/): Save was available while a second dish was still being added, and wrote the plan without it.
// Adding holds the page from the first request until the dish is in the plan (fixing it, then reading the dish list again);
// Save waits for exactly that, and a definite refusal gives it back. Each case below failed before the fix but the last.
for(const [held,early] of [['fixing',true],['fixing',false],['catalog',true],['catalog',false]])
test(`while a second dish is being added (held while ${held}) Save waits${early?' and a click meanwhile writes nothing':''}; the plan is then saved once with both dishes`,async()=>{
 let armed=false,release;
 const hold=()=>new Promise(resolve=>release=resolve);
 const f=await setup({materialize:()=>held==='fixing'?hold():undefined,teamRead:u=>{if(armed&&latestCatalog(u)){armed=false;return hold();}}});try{
  const el=await f.mount('week-a','en',true);
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,4);assert.equal(save(el).disabled,false,'the first dish can be saved');
  armed=held==='catalog';
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  assert.equal(typeof release,'function',`held while ${held}`);
  assert.equal(addButton(el).disabled,true);assert.equal(rows(el).length,4);
  assert.equal(save(el).disabled,true,'Save waits until the dish is in the plan');
  if(early)save(el).click();
  await f.flush();
  assert.equal(f.writes.length,0,'nothing is written while the dish is being added');
  release();await f.flush();
  assert.equal(rows(el).length,5);assert.equal(save(el).disabled,false);
  save(el).click();await f.flush();
  assert.deepEqual(f.writes.map(w=>w.body.meals.map(m=>m.dishRef)),[['soup','stew','soup','stew',dishRefOf(SAVED,2)]]);
 }finally{release?.();f.cleanup();}
});

test('the save itself refuses while a dish is being added: a Save button painted just before writes nothing',async()=>{
 let release;
 const f=await setup({materialize:()=>new Promise(resolve=>release=resolve)});try{
  const el=await f.mount('week-a','en',true);
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  const earlier=save(el);assert.equal(earlier.disabled,false);
  press(addButton(el));await f.flush();
  assert.notEqual(save(el),earlier,'the page was painted again');
  earlier.click();await f.flush();
  assert.equal(f.writes.length,0,'not only the button: the save it calls waits too');
  release();await f.flush();
  save(el).click();await f.flush();
  assert.deepEqual(f.writes.map(w=>w.body.meals.map(m=>m.dishRef)),[['soup','stew','soup','stew',dishRefOf(SAVED,2)]]);
 }finally{release?.();f.cleanup();}
});

test('a definite refusal ends the add: Save is available again and saves the plan as shown, with the refusal still beside Add',async()=>{
 const f=await setup({materialize:()=>Response.json({errors:[{path:'/recipe/ingredients/0',code:'quantity_source_required',message:QUANTITY.zh,messages:QUANTITY}]},{status:422})});try{
  const el=await f.mount('week-a','en',true);
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  assert.match(cls(addForm(el),'tm-plan-add-result')[0].textContent,/The dish was not added; the plan is unchanged\./);
  assert.equal(rows(el).length,4);assert.equal(save(el).disabled,false);
  save(el).click();await f.flush();
  assert.deepEqual(f.writes.map(w=>w.body.meals.map(m=>m.dishRef)),[['soup','stew','soup','stew']]);
 }finally{f.cleanup();}
});
test('08: a candidate saved as v1 and organized as v2 is fixed at v2; after a lost answer the retry still sends v2 with the same key',async()=>{
 // The KB keeps the source as v1 and the organized revision as v2 in one transaction; the recipe is edited to v3 later,
 // which the client never asks for: the retry repeats the recorded request.
 let lose=true;
 const f=await setup({review:()=>Response.json({id:CANDIDATE,status:'approved',recipeId:NEW,recipeVersion:1,effectiveRecipeVersion:2,reviewer:REVIEWER}),
  materialize:()=>{if(!lose)return undefined;lose=false;return Response.json({error:{code:'upstream_error',message:'lost'}},{status:502});}});
 try{
  const el=await f.mount();
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
  press(addButton(el));await f.flush();
  assert.deepEqual(f.kbWrites.map(w=>[w.path,w.body]).slice(1),[[`/knowledge-materializations/recipes/${NEW}`,{recipeVersion:2}]]);
  assert.match(notes(el).textContent,/The result is not confirmed yet/);
  assert.equal(rows(el).length,3);
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,3,'the candidate is not saved twice');
  assert.equal(f.kbWrites[2].key,f.kbWrites[1].key,'the same Idempotency-Key');
  assert.deepEqual(f.kbWrites[2].body,{recipeVersion:2});
  assert.equal(rows(el).length,4);
  save(el).click();await f.flush();
  assert.deepEqual(f.writes.at(-1).body.meals.at(-1),{date:'2026-09-14',mealType:'lunch',dishRef:dishRefOf(NEW,2),plannedServings:1});
 }finally{f.cleanup();}
});

test('08: a receipt whose organized version is not a valid version fixes nothing and adds nothing; it is never replaced by a guess',async()=>{
 for(const bad of ['2',0,1.5]){
  const f=await setup({review:()=>Response.json({id:CANDIDATE,status:'approved',recipeId:NEW,recipeVersion:1,effectiveRecipeVersion:bad,reviewer:REVIEWER})});
  try{
   const el=await f.mount();
   input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
   press(addButton(el));await f.flush();
   assert.deepEqual(f.kbWrites.map(w=>w.path),[`/knowledge/favorites/candidates/${CANDIDATE}/review`],JSON.stringify(bad));
   assert.equal(rows(el).length,3);
   assert.match(notes(el).textContent,/not confirmed yet/);
  }finally{f.cleanup();}
 }
});

test('08: the candidate digest the cook saw goes with the save; a lost answer is repeated with the same key and still fixes the organized v2; a changed candidate is refused and nothing is added',async()=>{
 const DIGEST='d'.repeat(64),receipt={id:CANDIDATE,status:'approved',recipeId:NEW,recipeVersion:1,effectiveRecipeVersion:2,reviewer:REVIEWER};
 const summary=u=>u.pathname==='/knowledge/favorites/items'&&u.searchParams.get('state')==='needs_review'?Response.json({items:[{id:'item-1',candidateSummary:{candidateId:CANDIDATE,title:{en:'Tomato and egg soup'},status:'needs_review',digest:DIGEST}}],nextCursor:null}):undefined;
 // The save answer is lost once; the knowledge base answers the same key with the original receipt, though v3 exists by now.
 let first=true;
 const f=await setup({kbRead:summary,review:()=>{if(first){first=false;return Response.json({error:{code:'upstream_error',message:'lost'}},{status:502});}return Response.json(receipt);}});
 try{
  const el=await f.mount();
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');press(addButton(el));await f.flush();
  assert.deepEqual(f.kbWrites[0].body,{decision:'approve',reviewer:REVIEWER,note:NOTE,digest:DIGEST});
  assert.match(notes(el).textContent,/The result is not confirmed yet/);
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites[1].key,f.kbWrites[0].key,'the save is repeated with its key, not sent again');
  assert.deepEqual(f.kbWrites.slice(2).map(w=>[w.path,w.body]),[[`/knowledge-materializations/recipes/${NEW}`,{recipeVersion:2}]]);
  assert.equal(rows(el).length,4);
  save(el).click();await f.flush();
  assert.equal(f.writes.at(-1).body.meals.at(-1).dishRef,dishRefOf(NEW,2));
 }finally{f.cleanup();}
 // The candidate changed after the list was read: the first save is refused and nothing is fixed or added.
 const g=await setup({kbRead:summary,review:()=>Response.json({error:{code:'CANDIDATE_CHANGED',message:'候选已更新，请重新选择'}},{status:409})});
 try{
  const el=await g.mount();
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');press(addButton(el));await g.flush();
  assert.deepEqual(g.kbWrites.map(w=>w.path),[`/knowledge/favorites/candidates/${CANDIDATE}/review`]);
  assert.equal(rows(el).length,3);
  assert.match(cls(addForm(el),'tm-plan-add-result')[0].textContent,/候选已更新|not added/);
 }finally{g.cleanup();}
});

// Sol's reviews of 08 (d5354a6 supplement, 7f94377): an archived recipe only replays its history and never goes into a
// new plan; a candidate superseded before its first save is refused, and the newer one is offered in place.
test('a saved version fixed and archived elsewhere after the page listed it replays as history, but is not added to the plan',async()=>{
 const f=await setup({materialize:()=>Response.json({dishRef:dishRefOf(SAVED,2),recipeId:SAVED,recipeVersion:2,commit:C,unchanged:true,snapshotHash:'a'.repeat(64),archived:true})});try{
  const el=await f.mount();
  // Another page fixed v2 and the recipe was then archived: the catalog already lists the fixed dish.
  f.head.dishes[dishRefOf(SAVED,2)]={schemaVersion:'3',name:{en:'Tomato and egg'},components:[],provenance:{source:'knowledge',recipeId:SAVED,recipeVersion:2,snapshotHash:'a'.repeat(64)}};
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1,'the Worker answered with the replay');
  assert.equal(rows(el).length,3,'nothing added');
  assert.match(notes(el).textContent,/archived/);
  assert.match(notes(el).textContent,/The dish was not added; the plan is unchanged/);
 }finally{f.cleanup();}
});

test('a candidate superseded before its first save: the refusal stands, the list is read again and the newer candidate is selected in place',async()=>{
 const NEWER='66666666-6666-4666-8666-666666666666';let superseded=false;
 const f=await setup({
  review:()=>{superseded=true;return Response.json({error:{code:'CANDIDATE_SUPERSEDED',message:'这条做法已有新版本，请重新选择后再保存。',details:{currentCandidateId:NEWER,currentDigest:'d'.repeat(64)}}},{status:409});},
  kbRead:u=>superseded&&u.pathname==='/knowledge/favorites/items'?Response.json({items:[{id:'item-1',candidateSummary:{candidateId:NEWER,title:{en:'Tomato and egg soup (newer)',zh:'番茄蛋汤（新版）'},status:'needs_review',digest:'d'.repeat(64)}}],nextCursor:null}):undefined});try{
  const el=await f.mount();
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1,'only the refused save; nothing fixed');
  assert.equal(rows(el).length,3);
  assert.ok(groups(el).some(([,values])=>values.includes(`candidate:${NEWER}`)),'the list was read again');
  assert.equal(focus(el,'add-dish').value,`candidate:${NEWER}`,'the newer candidate is selected in place');
  assert.match(notes(el).textContent,/newer version/);
 }finally{f.cleanup();}
});

// Sol's fourth review of fc62120: a dish fixed from the knowledge base is added or swapped in only while its recipe is
// not archived now (394f8d0: 同版再次固定); rows already holding it stay as they are.
test('a fixed dish whose recipe is archived now cannot be added from the dishes ready for menus; a plain dish still can',async()=>{
 const f=await setup({archived:new Set([FIXED])});try{
  const el=await f.mount();
  input(el,'add-dish',dishRefOf(FIXED,1),'change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,3,'not added');
  assert.match(notes(el).textContent,/archived/);
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,4,'a dish from the menu repository goes in as before');
 }finally{f.cleanup();}
});

test('a fixed dish whose recipe is archived now cannot be swapped into a row; the row keeps its dish',async()=>{
 const f=await setup({archived:new Set([FIXED])});try{
  const el=await f.mount();
  input(el,'dish-0',dishRefOf(FIXED,1),'change');await f.flush();
  assert.equal(focus(el,'dish-0').value,'soup','the row keeps its dish');
  assert.match(walk(el).find(x=>x.attrs['data-meal-index']==='0').textContent,/archived/);
  save(el).click();await f.flush();
  assert.equal(f.writes.length,0,'nothing to save: the plan did not change');
 }finally{f.cleanup();}
});

test('a fix that worked while the catalog could not be read is not added later once the recipe was archived meanwhile; it is fixed only once',async()=>{
 let catalogDown=false;
 const f=await setup({teamRead:u=>catalogDown&&u.pathname==='/catalog'&&!u.searchParams.get('revision')?Response.json({error:{code:'upstream_error',message:'down'}},{status:502}):undefined});try{
  const el=await f.mount();
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');
  catalogDown=true;press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1,'fixed');assert.equal(rows(el).length,3,'not added while the catalog cannot be read');
  // Meanwhile the recipe is archived; the catalog reads again.
  f.archived.add(SAVED);catalogDown=false;
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1,'not fixed again');
  assert.equal(rows(el).length,3,'not added: the recipe is archived now');
  assert.match(notes(el).textContent,/archived/);
 }finally{f.cleanup();}
});

test('the refusal names a newer candidate that is itself replaced by the time the list is read: the one listed now for the same source is selected',async()=>{
 const V2='77777777-7777-4777-8777-777777777777',V3='88888888-8888-4888-8888-888888888888';let superseded=false;
 const f=await setup({
  review:()=>{superseded=true;return Response.json({error:{code:'CANDIDATE_SUPERSEDED',message:'这条做法已有新版本，请重新选择后再保存。',details:{currentCandidateId:V2,currentDigest:'d'.repeat(64)}}},{status:409});},
  kbRead:u=>superseded&&u.pathname==='/knowledge/favorites/items'?Response.json({items:[{id:'item-1',candidateSummary:{candidateId:V3,title:{en:'Tomato and egg soup (v3)'},status:'needs_review',digest:'e'.repeat(64)}}],nextCursor:null}):undefined});try{
  const el=await f.mount();
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
  press(addButton(el));await f.flush();
  assert.equal(f.kbWrites.length,1,'only the refused save');
  assert.equal(focus(el,'add-dish').value,`candidate:${V3}`,'the candidate listed now for that source');
 }finally{f.cleanup();}
});

test('where the knowledge base exists but cannot be read now, a fixed dish waits until its archive state can be read; a plain dish goes in',async()=>{
 let down=true;
 const f=await setup({kbRead:u=>down&&u.pathname.endsWith('/adoption')?Response.json({error:{code:'upstream_error',message:'down'}},{status:502}):undefined});try{
  const el=await f.mount();
  input(el,'add-dish',dishRefOf(FIXED,1),'change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,3,'not added while its archive state cannot be read');
  assert.match(notes(el).textContent,/The dish was not added; the plan is unchanged/);
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,4);
  down=false;input(el,'add-dish',dishRefOf(FIXED,1),'change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,5,'read again, not archived: added');
 }finally{f.cleanup();}
});

test('a Worker whose knowledge base is not set up (missing or invalid settings) cannot say a recipe is not archived: a fixed dish waits, a plain dish goes in',async()=>{
 for(const code of ['KNOWLEDGE_NOT_CONFIGURED','not_configured']){
  const f=await setup({kbRead:u=>u.pathname.endsWith('/adoption')?Response.json({error:{code,message:'菜谱知识库尚未连接，请联系管理员'}},{status:503}):undefined});try{
   const el=await f.mount();
   input(el,'add-dish',dishRefOf(FIXED,1),'change');press(addButton(el));await f.flush();
   assert.equal(rows(el).length,3,`${code}: the fixed dish waits`);
   assert.match(notes(el).textContent,/The dish was not added; the plan is unchanged/);
   input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
   assert.equal(rows(el).length,4,`${code}: a dish from the menu repository goes in`);
  }finally{f.cleanup();}
 }
});

test('the list read after a superseded candidate fails: the refusal stays, nothing claims a newer version, and reading again selects it',async()=>{
 const NEWER='99999999-9999-4999-8999-999999999999';let superseded=false,listDown=true;
 const f=await setup({
  // As the Mac purchase view gets it: the refusal carries no details.
  review:()=>{superseded=true;return Response.json({error:{code:'CANDIDATE_SUPERSEDED',message:'这条做法已有新版本，请重新选择后再保存。'}},{status:409});},
  kbRead:u=>{
   if(!superseded||u.pathname!=='/knowledge/favorites/items')return undefined;
   if(listDown)return Response.json({error:{code:'upstream_error',message:'down'}},{status:502});
   return Response.json({items:[{id:'item-1',candidateSummary:{candidateId:NEWER,title:{en:'Tomato and egg soup (newer)'},status:'needs_review',digest:'f'.repeat(64)}}],nextCursor:null});
  }});try{
  const el=await f.mount();
  input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
  press(addButton(el));await f.flush();
  assert.equal(focus(el,'add-dish').value,`candidate:${CANDIDATE}`,'the choice stays where it was');
  assert.equal(walk(el).find(x=>x.attrs['data-plan-add-renewed']!==undefined),undefined,'no claim of a newer version');
  assert.match(notes(el).textContent,/这条做法已有新版本/,'the refusal stays');
  const again=walk(el).find(x=>x.attrs['data-plan-add-reread']!==undefined);
  assert.ok(again,'a way to read the lists again');
  listDown=false;again.click();await f.flush();
  assert.equal(focus(el,'add-dish').value,`candidate:${NEWER}`,'read again: the newer candidate is selected in place');
  assert.ok(walk(el).find(x=>x.attrs['data-plan-add-renewed']!==undefined));
  assert.equal(f.kbWrites.length,1,'no save meanwhile');
 }finally{f.cleanup();}
});

test('a digest mismatch keeps the same candidate only when the list read now shows its digest changed',async()=>{
 for(const changed of [true,false]){
  let refused=false;
  const f=await setup({
   review:()=>{refused=true;return Response.json({error:{code:'CANDIDATE_DIGEST_MISMATCH',message:'候选已更新，请重新选择',details:{currentDigest:'c'.repeat(64)}}},{status:409});},
   kbRead:u=>refused&&u.pathname==='/knowledge/favorites/items'?Response.json({items:[{id:'item-1',candidateSummary:{candidateId:CANDIDATE,title:{en:'Tomato and egg soup'},status:'needs_review',digest:changed?'c'.repeat(64):'0'.repeat(64)}}],nextCursor:null}):
    !refused&&u.pathname==='/knowledge/favorites/items'?Response.json({items:[{id:'item-1',candidateSummary:{candidateId:CANDIDATE,title:{en:'Tomato and egg soup'},status:'needs_review',digest:'0'.repeat(64)}}],nextCursor:null}):undefined});try{
   const el=await f.mount();
   input(el,'add-dish',`candidate:${CANDIDATE}`,'change');
   press(addButton(el));await f.flush();
   assert.equal(!!walk(el).find(x=>x.attrs['data-plan-add-renewed']!==undefined),changed,changed?'its digest changed: renewed in place':'nothing changed in the list: no claim of a newer version');
  }finally{f.cleanup();}
 }
});

// Merged with 08 (51903213): 08 checks, before a save, whether each newly added fixed dish's recipe was archived. That read
// is awaited and Add stays open meanwhile, so the guard of 574cfd0 is asked again after it, right before the write.
test('an add started while the save checks archived recipes is waited for: nothing is written until the dish is in the plan, then both are saved once',async()=>{
 let holdCheck=false,releaseCheck,releaseFix;
 const f=await setup({kbRead:u=>{if(holdCheck&&/\/adoption$/.test(u.pathname)){holdCheck=false;return new Promise(resolve=>{releaseCheck=resolve;});}},
  materialize:()=>new Promise(resolve=>{releaseFix=resolve;})});try{
  const el=await f.mount('week-a','en',true);
  input(el,'add-dish',dishRefOf(FIXED,1),'change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,4,'a dish fixed from the knowledge base is new in the plan');
  holdCheck=true;save(el).click();await f.flush();
  assert.equal(typeof releaseCheck,'function','the save is checking whether that dish’s recipe was archived');
  input(el,'add-dish',`recipe:${SAVED}:2`,'change');press(addButton(el));await f.flush();
  assert.equal(typeof releaseFix,'function','meanwhile a second dish is being added');
  releaseCheck();await f.flush();
  assert.equal(f.writes.length,0,'the check ended while the second dish was still being added: nothing is written');
  releaseFix();await f.flush();
  assert.equal(rows(el).length,5);assert.equal(save(el).disabled,false);
  save(el).click();await f.flush();
  assert.deepEqual(f.writes.map(w=>w.body.meals.map(m=>m.dishRef)),[['soup','stew','soup',dishRefOf(FIXED,1),dishRefOf(SAVED,2)]]);
 }finally{releaseCheck?.();releaseFix?.();f.cleanup();}
});

// Astra, approving 574cfd0 (thread_mxrzrludvw4ebupe#0001797546146090-000255-263275e1): while a dish was being added, the Add
// form said both that it was being added and that the choice was not in the plan yet, use Add a dish to apply it.
for(const phase of ['checking','fixing'])
test(`while a dish is being added (${phase}), the Add form says only that, not also that the choice is not yet in the plan`,async()=>{
 let hold=false,release;
 const held=()=>new Promise(resolve=>{release=resolve;});
 const f=await setup({kbRead:u=>{if(hold&&phase==='checking'&&/\/adoption$/.test(u.pathname)){hold=false;return held();}},
  materialize:()=>phase==='fixing'?held():undefined});try{
  const el=await f.mount('week-a','en',true);
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  const choice=phase==='checking'?dishRefOf(FIXED,1):`recipe:${SAVED}:2`;
  input(el,'add-dish',choice,'change');
  assert.match(notes(el).textContent,/have not been added to the plan/,'before Add, the choice is said to be not yet in the plan');
  hold=true;press(addButton(el));await f.flush();
  assert.equal(typeof release,'function',`held while ${phase}`);
  assert.match(notes(el).textContent,phase==='checking'?/Checking the recipe/:/Putting it on a menu/);
  assert.doesNotMatch(notes(el).textContent,/have not been added to the plan/,'not while it is being added');
  release();await f.flush();
  assert.equal(rows(el).length,5);
  assert.doesNotMatch(notes(el).textContent,/Checking the recipe|Putting it on a menu|have not been added to the plan/);
 }finally{release?.();f.cleanup();}
});

// Astra's review of 7fc818b (thread_mxrzrludvw4ebupe, astra-7fc818b/README.md, P1): a day chosen while the dish list was
// still being read stayed lit in the calendar, but the first read then put the Add day back to the default; the dish was
// saved on the wrong day. Both branches of that first read are covered: a plan with a date range and one without.
for(const ranged of [true,false])
test(`a day chosen while the dish list is still being read stays the Add day, and the dish is saved on it (${ranged?'plan with a date range':'plan without one'})`,async()=>{
 let hold=true,release;
 const plan={schemaVersion:'3',...(ranged?{dateRange:{start:'2027-01-04',end:'2027-01-10'}}:{}),meals:[{date:'2027-01-04',mealType:'lunch',dishRef:'soup'}]};
 const f=await setup({teamRead:u=>{
  if(u.pathname!=='/catalog')return Response.json({content:structuredClone(plan),commit:A,blobSha:'before'});
  // The first read of the dish list, whichever version it asks for.
  if(hold){hold=false;return new Promise(resolve=>{release=resolve;});}
 }});try{
  // ISO week 1 of 2027 is 4–10 January.
  const mounting=f.mount('week-2027-01','en',true);
  for(let i=0;i<10&&typeof release!=='function';i++)await f.flush();
  const el=document.body.children[0];
  assert.equal(typeof release,'function','the first dish-list read is held');
  const day=date=>walk(el).find(n=>n.tagName==='BUTTON'&&n.attrs['aria-label']===date);
  assert.ok(day('2027-01-08'),'the calendar can be used while the dish list is read');
  day('2027-01-08').click();await f.flush();
  release();await mounting;await f.flush();
  assert.equal(day('2027-01-08').attrs['aria-pressed'],'true','the calendar keeps the chosen day');
  assert.equal(focus(el,'add-date').value,'2027-01-08','the Add form takes the chosen day');
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  save(el).click();await f.flush();
  assert.deepEqual(f.writes.at(-1)?.body.meals.at(-1),{date:'2027-01-08',mealType:'lunch',dishRef:'stew',plannedServings:1});
 }finally{release?.();f.cleanup();}
});

// Astra's review of 7fc818b (astra-7fc818b/README.md, P1 换菜): while a swapped-in fixed dish was read for its archive state,
// Save wrote the old dish with the servings edited before; and of two quick choices on one row, the earlier answer could win.
// Each pending choice is held by its own adoption read; release(id) lets one answer through.
const swapSetup=async(options={})=>{
 const held=new Map();
 const f=await setup({...options,kbRead:u=>{const m=/\/recipes\/([0-9a-f-]{36})\/revisions\/\d+\/adoption$/.exec(u.pathname);
  if(m&&f.holding?.has(m[1])){f.holding.delete(m[1]);return new Promise(resolve=>held.set(m[1],resolve));}}});
 f.holding=new Set();f.release=id=>{const go=held.get(id);held.delete(id);go?.();};f.fix(SAVED,2);
 return f;
};
const mealsOf=f=>f.writes.map(w=>w.body.meals.map(m=>[m.dishRef,m.plannedServings??null]));

test('a swap still being checked keeps Save waiting, even a Save painted before; then the new dish is saved with the servings edited first',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','9');await f.flush();
  const earlier=save(el);
  f.holding.add(FIXED);input(el,'dish-0',dishRefOf(FIXED,1),'change');await f.flush();
  assert.equal(focus(el,'dish-0').value,dishRefOf(FIXED,1),'the row shows the dish just chosen');
  assert.equal(save(el).disabled,true,'Save waits while the new dish is checked');
  earlier.click();await f.flush();
  assert.equal(f.writes.length,0,'not the old dish with the new servings');
  f.release(FIXED);await f.flush();
  assert.equal(save(el).disabled,false);save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f)[0][0],[dishRefOf(FIXED,1),9]);
 }finally{f.cleanup();}
});

for(const order of ['earlier first','later first'])
test(`of two quick choices on one row, the later one stays (${order} answered)`,async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  f.holding.add(FIXED);f.holding.add(SAVED);
  input(el,'dish-0',dishRefOf(FIXED,1),'change');await f.flush();
  input(el,'dish-0',dishRefOf(SAVED,2),'change');await f.flush();
  for(const id of order==='earlier first'?[FIXED,SAVED]:[SAVED,FIXED]){f.release(id);await f.flush();}
  assert.equal(focus(el,'dish-0').value,dishRefOf(SAVED,2));
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f)[0][0],[dishRefOf(SAVED,2),8]);
 }finally{f.cleanup();}
});

test('swaps on two rows checked at the same time both stay',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  f.holding.add(FIXED);f.holding.add(SAVED);
  input(el,'dish-0',dishRefOf(FIXED,1),'change');await f.flush();
  input(el,'dish-1',dishRefOf(SAVED,2),'change');await f.flush();
  f.release(FIXED);await f.flush();f.release(SAVED);await f.flush();
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f)[0].slice(0,2),[[dishRefOf(FIXED,1),8],[dishRefOf(SAVED,2),12]]);
 }finally{f.cleanup();}
});

test('a refused swap keeps the row as it was, with its servings edited before',async()=>{
 const f=await swapSetup({archived:new Set([FIXED])});try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','9');await f.flush();
  input(el,'dish-0',dishRefOf(FIXED,1),'change');await f.flush();
  assert.equal(focus(el,'dish-0').value,'soup');
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f)[0][0],['soup',9]);
 }finally{f.cleanup();}
});

test('a swap started while the save checks archived recipes is waited for: nothing is written until it is settled',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'add-dish',dishRefOf(FIXED,1),'change');press(addButton(el));await f.flush();
  f.holding.add(FIXED);save(el).click();await f.flush();
  f.holding.add(SAVED);input(el,'dish-1',dishRefOf(SAVED,2),'change');await f.flush();
  f.release(FIXED);await f.flush();
  assert.equal(f.writes.length,0,'the save check ended while the swap was still checked');
  f.release(SAVED);await f.flush();
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).map(m=>m.map(([d])=>d)),[['soup',dishRefOf(SAVED,2),'soup',dishRefOf(FIXED,1)]]);
 }finally{f.cleanup();}
});

// Astra's review of 9a33aa4 (astra-9a33aa4/README.md, P1 ×2 and P2): a swap waiting for its archive check was held by row
// number and was laid only when the plan still had as many rows, so adding or removing another row dropped it without a
// word; a plain choice made after it left that check standing, so its late answer replaced the choice made last; and an
// answer reaching a page left behind by a language switch was dropped, the new page still saying it was checking. A pending
// choice follows its own row, is that row's latest choice whatever else is edited, and is laid on the same draft whichever
// page is in front when the answer comes.
const removeRow=(el,index)=>{const row=rows(el).find(r=>r.attrs['data-meal-index']===String(index)),button=row&&walk(row).find(x=>x.tagName==='BUTTON'&&x.textContent==='Remove');
 assert.ok(button,`Remove on row ${index}`);button.click();};
const checking=el=>/Checking the recipe|Перевіряємо рецепт|正在核对这道菜谱/.test(el.textContent);
const KG=dishRefOf(FIXED,1);

test('a swap being checked follows its row while another dish is added to the plan, and is laid on that row',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','9');await f.flush();
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  input(el,'add-dish','stew','change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,4,'the added dish is in the plan');
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,save(el).disabled,checking(el)],[KG,false,false]);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1).slice(0,3),[[KG,9],['stew',12],['soup',null]],'what is sent: the new dish on its own row, the others as they were');
  assert.equal(mealsOf(f).at(-1).length,4);
  const again=await f.mount('week-a','en',true);
  assert.equal(focus(again,'dish-0').value,KG,'reopened, the row holds the new dish');
 }finally{f.cleanup();}
});

for(const [label,swapAt,removeAt,expected] of [
 ['an earlier row is removed: the row moves up and keeps its choice',1,0,[[KG,9],['soup',null]]],
 ['a later row is removed',0,2,[[KG,9],['stew',12]]],
])
test(`a swap being checked follows its row when ${label}`,async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,`servings-${swapAt}`,'9');await f.flush();
  f.holding.add(FIXED);input(el,`dish-${swapAt}`,KG,'change');await f.flush();
  removeRow(el,removeAt);await f.flush();
  const moved=swapAt>removeAt?swapAt-1:swapAt;
  assert.equal(focus(el,`dish-${moved}`).value,KG,'the row shows its pending choice where it now is');
  assert.ok(checking(rows(el).find(r=>r.attrs['data-meal-index']===String(moved))),'the checking note is on that row');
  assert.equal(save(el).disabled,true,'Save still waits for the check');
  f.release(FIXED);await f.flush();
  assert.deepEqual([save(el).disabled,checking(el)],[false,false]);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1),expected);
 }finally{f.cleanup();}
});

test('the row whose swap is being checked is removed: the check is dropped with it, and the row that takes its place keeps its own dish',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','9');await f.flush();
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  removeRow(el,0);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,save(el).disabled,checking(el)],['stew',false,false],'nothing waits for a row that is gone');
  f.release(FIXED);await f.flush();
  assert.equal(focus(el,'dish-0').value,'stew','the late answer goes nowhere');
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1),[['stew',12],['soup',null]]);
 }finally{f.cleanup();}
});

for(const [label,back] of [['the plain dish the row had','soup'],['another plain dish','stew']])
test(`a swap being checked, then ${label} chosen on the same row: that last choice stays, and the late answer changes nothing`,async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','9');await f.flush();
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  input(el,'dish-0',back,'change');await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,save(el).disabled,checking(el)],[back,false,false],'a plain choice ends the check of the one before');
  f.release(FIXED);await f.flush();
  assert.equal(focus(el,'dish-0').value,back);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],[back,9]);
 }finally{f.cleanup();}
});

test('a swap being checked, then the fixed dish the row already holds chosen again: the row keeps it, and the late answer changes nothing',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'dish-0',dishRefOf(SAVED,2),'change');await f.flush();
  assert.equal(focus(el,'dish-0').value,dishRefOf(SAVED,2),'the first swap is laid');
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  input(el,'dish-0',dishRefOf(SAVED,2),'change');await f.flush();
  assert.deepEqual([save(el).disabled,checking(el)],[false,false],'choosing the dish the row holds ends the pending check');
  f.release(FIXED);await f.flush();
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],[dishRefOf(SAVED,2),8]);
 }finally{f.cleanup();}
});

test('a swap being checked when the language is switched is laid on the same draft, and the page now in front says so',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','9');await f.flush();
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  const uk=await f.mount('week-a','uk',true);
  assert.deepEqual([focus(uk,'dish-0').value,save(uk).disabled,checking(uk)],[KG,true,true],'the new page shows the check still running');
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(uk,'dish-0').value,save(uk).disabled,checking(uk)],[KG,false,false],'the answer is laid and the page in front is painted again');
  save(uk).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],[KG,9]);
 }finally{f.cleanup();}
});

// Astra's review of 1481f91 (astra-1481f91/README.md, P1): after a save conflict, "Use remote content" replaced the draft,
// but the swaps still checked for the old draft stayed, and a late answer laid the old choice on the remote row (23 servings
// of the old choice were about to be saved). Replacing the draft ends every check made on the one it replaces; keeping the
// local draft keeps them, since its rows are the same.
const REMOTE='c'.repeat(40);
/** A plan saved elsewhere meanwhile: the next save is refused as a conflict, and reading the plan then gives the remote one. */
const conflictSetup=async(options={})=>{
 const held=new Map(),remote={content:{schemaVersion:'3',meals:[{date:'2026-09-14',mealType:'lunch',dishRef:'soup',plannedServings:23},{date:'2026-09-15',mealType:'dinner',dishRef:'stew',plannedServings:12},{date:'2026-09-16',mealType:'lunch',dishRef:'soup'}]},commit:REMOTE,blobSha:'remote'};
 let refuseNext=false,latest=null;
 const f=await setup({...options,
  kbRead:u=>{const m=/\/recipes\/([0-9a-f-]{36})\/revisions\/\d+\/adoption$/.exec(u.pathname);if(m&&f.holding?.has(m[1])){f.holding.delete(m[1]);return new Promise(resolve=>held.set(m[1],resolve));}},
  teamWrite:(u,body)=>{if(refuseNext){refuseNext=false;return Response.json({ok:false,errors:[{path:'',code:'conflict',message:'saved elsewhere'}]},{status:409});}
   latest={content:body,commit:'d'.repeat(40),blobSha:`saved-${f.writes.length+1}`};},
  teamRead:u=>u.pathname==='/catalog'?undefined:latest?Response.json(latest):f.remoteSaved?Response.json(remote):undefined});
 f.holding=new Set();f.release=id=>{const go=held.get(id);held.delete(id);go?.();};f.fix(SAVED,2);
 /** The plan is saved elsewhere; this page's next save meets the conflict and the cook reads the remote plan. */
 f.conflict=async el=>{f.remoteSaved=true;refuseNext=true;save(el).click();await f.flush();
  const compare=walk(el).find(x=>x.tagName==='BUTTON'&&x.textContent==='Read remote and compare');assert.ok(compare,'the conflict offers to compare');compare.click();await f.flush();};
 f.choose=(el,label)=>{const button=walk(el).find(x=>x.tagName==='BUTTON'&&x.textContent===label);assert.ok(button,label);button.click();};
 return f;
};

for(const outcome of ['allowed','refused'])
test(`"Use remote content" ends the swap checked on the replaced draft: its late answer (${outcome}) changes nothing, and Save waits for a new edit`,async()=>{
 const f=await conflictSetup(outcome==='refused'?{archived:new Set([FIXED])}:{});try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','11');await f.flush();
  await f.conflict(el);
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  assert.equal(checking(el),true,'the swap is being checked');
  f.choose(el,'Use remote content');await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el)],['soup','23',false],'the remote row, and nothing being checked for the old draft');
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el),save(el).disabled],['soup','23',false,true],'the late answer changes nothing; nothing to save');
  assert.equal(/could not be|not changed|archived/i.test(rows(el)[0].textContent),false,'no refusal is left on the row');
  input(el,'servings-1','13');await f.flush();save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1),[['soup',23],['stew',13],['soup',null]],'what is sent: the remote row as it is, and the new edit');
  const again=await f.mount('week-a','en',true);
  assert.deepEqual([focus(again,'dish-0').value,focus(again,'servings-0').value],['soup','23'],'reopened, the row is the remote one');
 }finally{f.cleanup();}
});

test('"Use remote content" ends both swaps checked on two rows of the replaced draft, whichever answers first',async()=>{
 const f=await conflictSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','11');await f.flush();
  await f.conflict(el);
  f.holding.add(FIXED);f.holding.add(SAVED);
  input(el,'dish-0',KG,'change');await f.flush();input(el,'dish-1',dishRefOf(SAVED,2),'change');await f.flush();
  f.choose(el,'Use remote content');await f.flush();
  f.release(SAVED);await f.flush();f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'dish-1').value,checking(el),save(el).disabled],['soup','stew',false,true]);
 }finally{f.cleanup();}
});

test('"Keep local draft with new baseline" keeps the swap being checked: its answer is laid on the local row, which is then saved',async()=>{
 const f=await conflictSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','11');await f.flush();
  await f.conflict(el);
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  f.choose(el,'Keep local draft with new baseline');await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,checking(el),save(el).disabled],[KG,true,true],'the local draft keeps its pending choice');
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el),save(el).disabled],[KG,'11',false,false]);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],[KG,11]);
 }finally{f.cleanup();}
});

// Astra's review of fd975c8 (astra-fd975c8/README.md, P1): pasting an import into the plan already open merges it into the
// draft and re-sorts the rows (plan-form.ts, connectPlanImport); the swaps still checked stayed by their old row numbers,
// so a late answer laid the old choice on the row the import had just set (31 servings of the old choice), a late refusal
// left an "archived" note there, and a row moved by an earlier imported meal lost its choice. A swap follows its row through
// the import's own row order; a row the import sets ends the swap on it; a refused import leaves the swaps as they were. And
// whatever else changes a row, a swap is laid only on the row exactly as the cook left it.
// As the import page hands its merge over (import.ts): the rows' places before the import, and which rows its lines name.
const imports=async(f,meals,live=()=>true,clear=new Set())=>f.page.applyPlanImport(f.api,'week-a',base=>{let order=[],named=[];const plan=mergePlan(base,meals,'week-a','2026-09-14',clear,(value,lines)=>{order=value;named=lines;});return {plan,order,named};},live);

for(const outcome of ['allowed','refused'])
test(`an import that sets the row whose swap is being checked ends that swap: its late answer (${outcome}) changes nothing and leaves no note`,async()=>{
 const f=await swapSetup(outcome==='refused'?{archived:new Set([FIXED])}:{});try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','11');await f.flush();
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  assert.equal(await imports(f,[{date:'2026-09-14',mealType:'lunch',dishRef:'soup',plannedServings:31}]),'applied');await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el)],['soup','31',false],'the imported row, and nothing being checked on it');
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el),save(el).disabled],['soup','31',false,false]);
  assert.equal(/archived|could not be|not changed/i.test(rows(el)[0].textContent),false,'no refusal is shown on the row');
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1),[['soup',31],['stew',12],['soup',null]],'what is sent: the imported row');
 }finally{f.cleanup();}
});

// Astra's review of fd975c8 (astra-fd975c8/positions.inc, same-implicit and clear): a line naming a row's own dish with no
// count keeps the row's place, so the servings typed on it stay (mergePlan); the row is still named by the import, and the
// import is the newer choice there. Not the place alone, nor the row's content: the import says which rows it names.
for(const count of ['no count','the count cleared'])
test(`an import line naming the row being checked with the dish it holds (${count}) ends that swap: the import is the newer choice`,async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  assert.equal(await imports(f,[{date:'2026-09-14',mealType:'lunch',dishRef:'soup'}],undefined,new Set(count==='no count'?[]:[0])),'applied');await f.flush();
  const servings=count==='no count'?'8':'';
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el)],['soup',servings,false],'the row the import names, and nothing being checked on it');
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el),save(el).disabled],['soup',servings,false,false]);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],['soup',count==='no count'?8:null],'what is sent: the row as the import names it');
 }finally{f.cleanup();}
});

for(const order of ['the moved row answered first','the row the import set answered first'])
test(`an earlier meal imported moves the rows: a swap being checked follows its row and is laid there, the row the import sets loses its own (${order})`,async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  f.holding.add(SAVED);input(el,'dish-1',dishRefOf(SAVED,2),'change');await f.flush();
  f.holding.add(FIXED);input(el,'dish-2',KG,'change');await f.flush();
  // A breakfast before every row, and the 16 September lunch set to 31 servings.
  assert.equal(await imports(f,[{date:'2026-09-14',mealType:'breakfast',dishRef:'stew',plannedServings:5},{date:'2026-09-16',mealType:'lunch',dishRef:'soup',plannedServings:31}]),'applied');await f.flush();
  assert.deepEqual([focus(el,'dish-2').value,focus(el,'dish-3').value],[dishRefOf(SAVED,2),'soup'],'the moved row shows its pending choice; the row the import set shows the imported dish');
  assert.ok(checking(rows(el).find(r=>r.attrs['data-meal-index']==='2')),'the checking note moved with its row');
  for(const id of order.startsWith('the moved')?[SAVED,FIXED]:[FIXED,SAVED]){f.release(id);await f.flush();}
  assert.deepEqual([checking(el),save(el).disabled],[false,false]);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1),[['stew',5],['soup',8],[dishRefOf(SAVED,2),12],['soup',31]]);
 }finally{f.cleanup();}
});

test('an import that is refused at the last moment leaves the draft and the swaps being checked as they were',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','11');await f.flush();
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  // The page is still live when the import starts and when it merges, and gone when the edit would be made.
  let calls=0;
  assert.equal(await imports(f,[{date:'2026-09-14',mealType:'breakfast',dishRef:'stew',plannedServings:5}],()=>++calls<3),'rejected');await f.flush();
  assert.deepEqual([rows(el).length,focus(el,'dish-0').value,checking(el)],[3,KG,true],'nothing was imported, and the swap is still being checked on its row');
  f.release(FIXED);await f.flush();
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],[KG,11]);
 }finally{f.cleanup();}
});

test('servings the cook edits on the row while its swap is checked are kept, and the swap is laid on that row',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  input(el,'servings-0','35');await f.flush();
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el)],[KG,'35',false]);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],[KG,35]);
 }finally{f.cleanup();}
});

test('a row changed by a path that reports it as the same row still ends the swap on it: a swap is laid only on the row exactly as the cook left it',async()=>{
 const f=await swapSetup();try{
  const el=await f.mount('week-a','en',true);
  input(el,'servings-0','11');await f.flush();
  f.holding.add(FIXED);input(el,'dish-0',KG,'change');await f.flush();
  // A merge that sets the first row's servings and still says every row kept its place.
  assert.equal(await f.page.applyPlanImport(f.api,'week-a',base=>({plan:{...base,schemaVersion:'3',meals:base.meals.map((m,i)=>i===0?{...m,plannedServings:31}:m)},order:base.meals.map((_,i)=>i)}),()=>true),'applied');await f.flush();
  f.release(FIXED);await f.flush();
  assert.deepEqual([focus(el,'dish-0').value,focus(el,'servings-0').value,checking(el),save(el).disabled],['soup','31',false,false]);
  save(el).click();await f.flush();
  assert.deepEqual(mealsOf(f).at(-1)[0],['soup',31]);
 }finally{f.cleanup();}
});
