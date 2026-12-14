// 08: weekly suggestions on the production plan page. Only the transports are fixtures: the team API (Git plan and
// catalog) and the knowledge fetch (saved recipes, paged, and the existing materialization endpoint).
// Preview never writes; adoption fixes the exact versions with the existing call, then fills the unsaved draft once.
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test,after} from 'node:test';
const here=dirname(fileURLToPath(import.meta.url)),require=createRequire(import.meta.url),vr=createRequire(require.resolve('vite/package.json')),esbuild=await import(pathToFileURL(vr.resolve('esbuild')));
const dir=await mkdtemp(join(tmpdir(),'plan-weekly-'));after(()=>rm(dir,{recursive:true,force:true}));
const entry=join(here,'../src/pages/admin/plan.ts'),bundle=await esbuild.build({stdin:{contents:(await readFile(entry,'utf8'))+`
export {createTeamMealsApi} from ${JSON.stringify(join(here,'../src/api/team-meals.ts'))};
export {createKnowledgeApi} from ${JSON.stringify(join(here,'../src/api/knowledge.ts'))};`,
 resolveDir:dirname(entry),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
const file=join(dir,'page.mjs');await writeFile(file,bundle.outputFiles[0].text);
const fixture=JSON.parse(await readFile(join(here,'../../core/test/fixtures/weekly-synthetic.json'),'utf8'));
/**
 * One item of 05's GET /knowledge/kitchen/catalog (977f0c4 shape) for a recipe in 08's internal model. The three
 * eligibility fields sit at the top level under the contract names until 05's handoff gives their path; `incomplete`
 * leaves them out, as 05's interface commit does today.
 */
const field=(value,judged)=>judged?{value,status:value===null?'unknown':'classified',origin:'ai'}:{value:null,status:'missing',origin:null};
const catalogItem=(r,{incomplete=false}={})=>({recipeId:r.id,version:r.version,title:r.title,course:r.judgment?.course??null,composition:r.judgment?.composition??null,
 classification:{fingerprint:r.judgment?.fingerprint??'0'.repeat(64),course:field(r.judgment?.course??null,!!r.judgment),composition:field(r.judgment?.composition??null,!!r.judgment)},
 ingredientCount:r.ingredientCount??3,stepCount:2,updatedAt:'2026-12-13T00:00:00.000Z',
 ...(r.judgment&&!incomplete?{standalone:r.judgment.standalone,containsAnimalIngredients:r.judgment.containsAnimalIngredients,meatSlotEligible:r.judgment.meatSlotEligible}:{})});

class Element{
 constructor(tag='',text=''){this.tagName=tag.toUpperCase();this.text=text;this.children=[];this.attrs={};this.listeners={};this.style={};this.value='';this.disabled=false;this.validity={badInput:false};this.parentNode=null;this.classList={add:x=>this.setAttribute('class',`${this.attrs.class??''} ${x}`),remove:x=>this.setAttribute('class',(this.attrs.class??'').split(' ').filter(c=>c!==x).join(' '))};}
 setAttribute(k,v){this.attrs[k]=String(v);if(k==='value')this.value=String(v);if(k==='disabled')this.disabled=true;}getAttribute(k){return this.attrs[k]??null;}removeAttribute(k){delete this.attrs[k];if(k==='disabled')this.disabled=false;}
 get dataset(){return Object.fromEntries(Object.entries(this.attrs).filter(([k])=>k.startsWith('data-')).map(([k,v])=>[k.slice(5),v]));}
 appendChild(c){c.parentNode?.children&&c.parentNode!==this&&(c.parentNode.children=c.parentNode.children.filter(x=>x!==c));c.parentNode=this;this.children.push(c);if(this.tagName==='SELECT'&&c.tagName==='OPTION'&&(this.children.length===1||c.attrs.selected!==undefined))this.value=c.attrs.value??'';return c;}
 append(...cs){cs.forEach(c=>c!==null&&c!==undefined&&c!==false&&this.appendChild(typeof c==='string'?new Element('',c):c));}replaceChildren(...cs){this.children.forEach(c=>c.parentNode=null);this.children=[];this.text='';this.append(...cs);}
 remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(c=>c!==this);this.parentNode=null;}
 get firstChild(){return this.children[0]??null;}get isConnected(){return this.tagName==='BODY'||!!this.parentNode?.isConnected;}get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}set textContent(s){this.replaceChildren();this.text=String(s);}
 addEventListener(t,f){(this.listeners[t]??=[]).push(f);}dispatch(t){if(t==='click'&&this.disabled)return;for(const fn of this.listeners[t]??[])fn({target:this,preventDefault(){}});}click(){this.dispatch('click');}focus(options){document.activeElement=this;document.focusOptions=options;}
 querySelector(s){return this.querySelectorAll(s)[0]??null;}querySelectorAll(s){return walk(this).slice(1).filter(el=>{const m=s.match(/^\[([^=]+)="([^"]+)"\]$/);return m?el.attrs[m[1]]===m[2]:s.startsWith('.')?(el.attrs.class??'').split(' ').includes(s.slice(1)):el.tagName===s.toUpperCase();});}
}
const walk=n=>[n,...n.children.flatMap(walk)],tick=()=>new Promise(r=>setImmediate(r));
const by=(el,attr,value)=>walk(el).find(x=>value===undefined?x.attrs[attr]!==undefined:x.attrs[attr]===value);
const all=(el,attr,value)=>walk(el).filter(x=>value===undefined?x.attrs[attr]!==undefined:x.attrs[attr]===value);
const focus=(el,key)=>by(el,'data-focus',key);
const panel=el=>by(el,'data-weekly','panel');
const items=el=>all(el,'data-weekly-key').map(x=>({role:x.attrs['data-weekly-item'],key:x.attrs['data-weekly-key'],source:x.attrs['data-weekly-source'],slot:x.parentNode?.attrs?.['data-weekly-slot']??walkUp(x,'data-weekly-slot')}));
const walkUp=(node,attr)=>{let n=node;while(n&&n.attrs?.[attr]===undefined)n=n.parentNode;return n?.attrs?.[attr];};
const save=el=>walk(el).find(x=>(x.attrs.class??'').split(' ').includes('tm-actions')).querySelector('button');
const A='a'.repeat(40);
const recipeKey=id=>`recipe:${id}`,dishRefOf=(id,version)=>`kb-${id.replaceAll('-','')}-v${version}`;
const R=zh=>fixture.recipes.find(r=>r.title.zh===zh);
const MEAT05=R('合成荤菜 05');
let serial=0;

/** A controlled week: plan week-2026-51 (or another id), one fixed knowledge dish on Monday, a paged recipe list. */
async function setup({planId='week-2026-51',dateRange={start:'2026-12-14',end:'2026-12-20'},meals,recipes=fixture.recipes,materialize,pageSize=15,incomplete=false}={}){
 globalThis.HTMLElement=Element;globalThis.MutationObserver=class{observe(){}disconnect(){}};globalThis.window={addEventListener(){}};globalThis.location={hash:`#/admin/plan/${planId}`};
 globalThis.document={body:new Element('body'),createElement:t=>new Element(t),createTextNode:t=>new Element('',t),activeElement:null};
 const storage=new Map();globalThis.localStorage=globalThis.sessionStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 // Seeds come from crypto.getRandomValues: make them a known sequence.
 let seedTick=0;Object.defineProperty(globalThis.crypto,'getRandomValues',{value:a=>{seedTick++;for(let i=0;i<a.length;i++)a[i]=(seedTick*37+i*11)&255;return a;},configurable:true,writable:true});
 let page=await import(`${pathToFileURL(file)}?case=${++serial}`);const teamWrites=[],kbWrites=[],kbReads=[];
 const fixedDish=(id,version,name)=>({schemaVersion:'3',name,components:[],provenance:{source:'knowledge',recipeId:id,recipeVersion:version,snapshotHash:'h'.repeat(64)}});
 const head={commit:A,dishes:{[dishRefOf(MEAT05.id,1)]:fixedDish(MEAT05.id,1,MEAT05.title),'tomato-egg-stir-fry':{schemaVersion:'3',name:{zh:'番茄炒蛋',en:'Tomato and egg'},components:[]}}};
 let saved={content:{schemaVersion:'3',name:{zh:'本周'},dateRange,meals:meals??[{date:dateRange.start,mealType:'lunch',dishRef:dishRefOf(MEAT05.id,1)}]},commit:A,blobSha:'before'};
 let commits=0;const nextCommit=()=>(++commits).toString(16).padStart(40,'c');
 const fix=(id,version)=>{const r=recipes.find(x=>x.id===id);const dishRef=dishRefOf(id,version);head.commit=nextCommit();head.dishes[dishRef]=fixedDish(id,version,r?.title??{en:id});return {dishRef,recipeId:id,recipeVersion:version,commit:head.commit,unchanged:false};};
 const teamFetch=async(url,init)=>{const u=new URL(url);
  if(init.method==='POST'){const body=JSON.parse(init.body);teamWrites.push({path:u.pathname,body});const commit=nextCommit();saved={content:body,commit,blobSha:`after-${commit}`};head.commit=commit;return Response.json({ok:true,commit,blobSha:saved.blobSha,unchanged:false,warnings:[]});}
  if(u.pathname==='/catalog')return Response.json({commit:u.searchParams.get('revision')??head.commit,dishes:{...head.dishes},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}});
  return Response.json(structuredClone(saved));};
 const kbFetch=async(url,init={})=>{const u=new URL(url),method=init.method??'GET';
  if(method==='GET'){
   kbReads.push(u.pathname+u.search);
   // The service may return fewer than asked: the page must follow every cursor.
   const page=list=>{const start=Number(u.searchParams.get('cursor')?.slice(1)??0);return {list:list.slice(start,start+pageSize),nextCursor:start+pageSize<list.length?`p${start+pageSize}`:null};};
   if(u.pathname==='/knowledge/recipes'){const {list,nextCursor}=page(recipes);return Response.json({items:list.map(r=>({id:r.id,title:r.title,tags:[],version:r.version,updatedAt:'2026-12-13T00:00:00.000Z'})),nextCursor});}
   if(u.pathname==='/knowledge/kitchen/catalog'){const {list,nextCursor}=page([...recipes].sort((a,b)=>a.id<b.id?-1:1));return Response.json({items:list.map(r=>catalogItem(r,{incomplete})),nextCursor});}
   if(u.pathname==='/knowledge/favorites/items')return Response.json({items:[{id:'item-1',candidateSummary:{candidateId:'44444444-4444-4444-8444-444444444444',title:{zh:'候选汤',en:'Candidate soup'},status:'needs_review'}}],nextCursor:null});
   return Response.json({error:{code:'not_found',message:'no'}},{status:404});
  }
  const write={path:u.pathname,key:new Headers(init.headers).get('Idempotency-Key'),body:JSON.parse(init.body)};kbWrites.push(write);
  const fixed=/^\/knowledge-materializations\/recipes\/([0-9a-f-]{36})$/.exec(u.pathname);
  if(fixed){if(materialize){const response=await materialize(write,{fix});if(response)return response;}return Response.json(fix(fixed[1],write.body.recipeVersion));}
  return Response.json({error:{code:'not_found',message:'no'}},{status:404});};
 let api,kb,render;
 const instance=()=>{
  api=page.createTeamMealsApi('https://plan-weekly-fixture.invalid',{mode:'mock',token:()=>'explicit-local-fixture',identity:()=>1,fetch:teamFetch});
  kb=page.createKnowledgeApi({base:'https://plan-weekly-fixture.invalid',token:()=>'explicit-local-fixture',session:()=>1,fetch:kbFetch});
  render=page.createPlanRenderer(api,()=>kb);
 };
 instance();
 const mount=async(lang='en')=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);await render(el,{lang,planId,route:'admin',rest:planId,setReloadCoverage(){}},planId);await flush();return el;};
 const flush=async()=>{for(let i=0;i<12;i++)await tick();};
 return {head,teamWrites,kbWrites,kbReads,mount,flush,saved:()=>saved,
  // Reopening is a fresh page load: a new module instance, API and renderer over the same saved state.
  async reopen(){api.dispose();document.body.replaceChildren();page=await import(`${pathToFileURL(file)}?case=${++serial}`);instance();},
  recipes,cleanup(){api.dispose();document.body.replaceChildren();delete globalThis.crypto.getRandomValues;}};
}
async function openWeekly(f,el){focus(el,'weekly-open').click();await f.flush();assert.ok(panel(el),'the weekly panel opens');}
async function generate(f,el){focus(el,'weekly-generate').click();await f.flush();}
const suggested=el=>items(el).filter(item=>item.source!=='existing');

test('the plan page offers weekly suggestions: Monday to Friday lunch, three dishes and a soup, read from every saved recipe without writing',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  const p=panel(el);
  assert.deepEqual(all(p,'data-weekly-day').filter(x=>x.attrs['aria-pressed']==='true').map(x=>x.attrs['data-weekly-day']),['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18']);
  assert.deepEqual(all(p,'data-weekly-meal').filter(x=>x.attrs['aria-pressed']==='true').map(x=>x.attrs['data-weekly-meal']),['lunch']);
  assert.equal(by(p,'data-weekly-template','3').attrs['aria-pressed'],'true');
  const before=f.kbReads.length;
  await generate(f,el);
  // Every page of saved recipes was read for the suggestion; candidates are never offered.
  assert.deepEqual(f.kbReads.slice(before).map(r=>[r.split('?')[0],new URL(`https://x${r}`).searchParams.get('cursor'),new URL(`https://x${r}`).searchParams.get('limit')]),
   [['/knowledge/kitchen/catalog',null,'100'],['/knowledge/kitchen/catalog','p15','100'],['/knowledge/kitchen/catalog','p30','100']]);
  const list=items(el);
  assert.equal(list.length,20,'Monday keeps its fixed dish and four meals of four are suggested, plus three on Monday');
  assert.equal(list.filter(item=>item.source==='existing').length,1);
  assert.equal(new Set(list.map(item=>item.key)).size,20,'no dish twice');
  assert.ok(!list.some(item=>item.key===recipeKey('44444444-4444-4444-8444-444444444444')));
  assert.equal(all(el,'data-weekly-gap').length,0);
  assert.equal(by(el,'data-weekly-excluded','judgment').attrs['data-weekly-count'],'3');
  assert.deepEqual(all(by(el,'data-weekly-excluded','judgment'),'data-weekly-reason').map(x=>x.attrs['data-weekly-reason']),['missing','missing','missing']);
  assert.equal(by(el,'data-weekly-excluded','unsuitable').attrs['data-weekly-count'],'4');
  assert.deepEqual(f.teamWrites,[],'preview never writes the plan');
  assert.deepEqual(f.kbWrites,[],'preview never fixes or saves recipes');
  assert.equal(save(el).disabled,true,'preview leaves the draft unchanged');
 }finally{f.cleanup();}
});

test('another version keeps locks; the seed shown replays the same week; cancel leaves the plan as it was',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const seed=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
  const first=suggested(el);
  const soup=first.find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');
  by(el,'data-weekly-lock',soup.key).click();await f.flush();
  assert.equal(by(el,'data-weekly-lock',soup.key).attrs['aria-pressed'],'true');
  focus(el,'weekly-reroll').click();await f.flush();
  const second=suggested(el);
  assert.notEqual(by(el,'data-weekly-seed').attrs['data-weekly-seed'],seed);
  assert.notDeepEqual(second.map(item=>item.key),first.map(item=>item.key));
  assert.deepEqual(second.find(item=>item.slot==='2026-12-16|lunch'&&item.role==='soup'),{...soup,source:'locked'});
  // Replay the first seed, with the lock still in place.
  const input=focus(el,'weekly-seed-input');input.value=seed;input.dispatch('input');
  focus(el,'weekly-replay').click();await f.flush();
  assert.deepEqual(suggested(el).map(item=>item.key),first.map(item=>item.key));
  focus(el,'weekly-cancel').click();await f.flush();
  assert.equal(panel(el),undefined);
  assert.equal(save(el).disabled,true);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('adopt fixes each new version once, fills the draft in one change, then save and reopen keep the week without repeats',async()=>{
 const f=await setup();try{
  let el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const chosen=suggested(el);
  assert.equal(chosen.length,19);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined,'the panel closes after adoption');
  assert.deepEqual(f.teamWrites,[],'adoption does not save the plan');
  assert.equal(f.kbWrites.length,19);
  assert.ok(f.kbWrites.every(w=>w.path.startsWith('/knowledge-materializations/recipes/')));
  assert.equal(new Set(f.kbWrites.map(w=>w.key)).size,19);
  assert.match(by(el,'data-weekly-result').textContent,/19/);
  assert.equal(save(el).disabled,false);
  save(el).click();await f.flush();
  assert.equal(f.teamWrites.length,1);
  const plan=f.teamWrites[0].body;
  assert.equal(plan.meals.length,20);
  assert.equal(new Set(plan.meals.map(m=>m.dishRef.replace(/-v\d+$/,''))).size,20);
  assert.deepEqual([...new Set(plan.meals.map(m=>m.date))].sort(),['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18']);
  // Reopen: a fresh page reads the saved plan. A new suggestion for the weekend keeps all 20 and repeats none.
  await f.reopen();el=await f.mount('zh');
  await openWeekly(f,el);
  for(const day of ['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18'])by(el,'data-weekly-day',day).click();
  by(el,'data-weekly-day','2026-12-19').click();by(el,'data-weekly-day','2026-12-20').click();await f.flush();
  await generate(f,el);
  const weekend=suggested(el);
  const savedKeys=new Set(plan.meals.map(m=>`recipe:${m.dishRef.slice(3,35).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5')}`));
  assert.ok(weekend.length>0);
  assert.ok(weekend.every(item=>!savedKeys.has(item.key)),'saved dishes are not suggested again');
 }finally{f.cleanup();}
});

test('a version that cannot be fixed leaves the plan unchanged; replacing it swaps only that dish',async()=>{
 const blocked=R('合成素菜 03').id;
 const f=await setup({materialize:async write=>/\/recipes\/([0-9a-f-]{36})$/.exec(write.path)[1]===blocked?Response.json({errors:[{code:'recipe_unknowns_unclassified',path:'/unknowns/0',message:'unsorted',messages:{zh:'这一版有还没分类的「视频里没说清」条目，分完类再排进菜单',en:'This version has unsorted unclear items; sort them before putting it on a menu',uk:'У цій версії є несортовані неясні пункти'}}]},{status:422}):undefined});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  // Replay a seed that places the blocked recipe.
  let seed=0,first;
  do{const input=focus(el,'weekly-seed-input');input.value=`s${++seed}`;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();first=suggested(el);}
  while(!first.some(item=>item.key===recipeKey(blocked))&&seed<60);
  assert.ok(first.some(item=>item.key===recipeKey(blocked)));
  focus(el,'weekly-adopt').click();await f.flush();
  assert.ok(panel(el),'the panel stays open');
  assert.equal(save(el).disabled,true,'the draft is unchanged');
  assert.match(by(el,'data-weekly-result').textContent,/unsorted unclear items/);
  focus(el,'weekly-replace-failed').click();await f.flush();
  const second=suggested(el);
  assert.ok(!second.some(item=>item.key===recipeKey(blocked)));
  const changed=second.filter((item,i)=>item.key!==first[i].key);
  assert.equal(changed.length,1,'only the blocked dish is drawn again');
  const writes=f.kbWrites.length;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  // Versions fixed by the first try are in the catalog now: only the replacement is fixed.
  assert.equal(f.kbWrites.length-writes,1);
  assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

test('a week across the new year: week-2026-53 suggests 28 December to 1 January and adopts rows inside the plan dates',async()=>{
 const f=await setup({planId:'week-2026-53',dateRange:{start:'2026-12-28',end:'2027-01-03'},meals:[]});try{
  const el=await f.mount('uk');
  await openWeekly(f,el);
  assert.deepEqual(all(el,'data-weekly-day').filter(x=>x.attrs['aria-pressed']==='true').map(x=>x.attrs['data-weekly-day']),['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01']);
  by(el,'data-weekly-template','4').click();await f.flush();
  await generate(f,el);
  assert.equal(suggested(el).length,25);
  assert.deepEqual([...new Set(items(el).map(item=>item.slot))],['2026-12-28|lunch','2026-12-29|lunch','2026-12-30|lunch','2026-12-31|lunch','2027-01-01|lunch']);
  focus(el,'weekly-adopt').click();await f.flush();
  save(el).click();await f.flush();
  const plan=f.teamWrites.at(-1).body;
  assert.equal(plan.meals.length,25);
  assert.ok(plan.meals.every(m=>m.date>='2026-12-28'&&m.date<='2027-01-01'));
 }finally{f.cleanup();}
});

test('a lock that the draft now repeats is reported, not placed twice; an older version in the plan is never suggested',async()=>{
 // MEAT05 is in the plan at v1 while the library lists v3 of it.
 const recipes=fixture.recipes.map(r=>r.id===MEAT05.id?{...r,version:3}:r);
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.ok(!suggested(el).some(item=>item.key===recipeKey(MEAT05.id)),'v1 in the plan and v3 in the library are one dish');
  assert.ok(items(el).some(item=>item.key===recipeKey(MEAT05.id)&&item.source==='existing'));
  const target=suggested(el).find(item=>item.slot==='2026-12-17|lunch'&&item.role==='vegetable');
  by(el,'data-weekly-lock',target.key).click();await f.flush();
  // While the preview is open the cook changes Monday's dish to the locked one.
  const id=target.key.slice('recipe:'.length);
  const select=focus(el,'dish-0');select.value=dishRefOf(id,1);select.dispatch('change');await f.flush();
  assert.ok(by(el,'data-weekly-conflict','lock-repeat'),'the lock conflict is shown');
  const list=items(el);
  assert.equal(list.filter(item=>item.key===target.key).length,1,'the dish is in the week once');
  assert.equal(list.find(item=>item.key===target.key).source,'existing');
  assert.ok(list.find(item=>item.slot==='2026-12-17|lunch'&&item.role==='vegetable'&&item.key!==target.key),'Thursday gets another vegetable dish');
  assert.equal(new Set(list.map(item=>item.key)).size,list.length);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('six saved recipes: the gaps name the day, meal and kind, and adoption adds only what was placed',async()=>{
 const six=[['陈皮排骨','main','meat'],['烧椒豆花牛肉','main','meat'],['古法羊腩煲','main','meat'],['汤咖喱','soup'],['芒果、草莓及奥利奥糯米糍','dessert'],['游龙戏凤饺子馅','staple']]
  .map(([zh,course,composition],i)=>({id:`6a000000-0000-4000-8000-00000000000${i+1}`,version:1,title:{zh},
   judgment:{fingerprint:String(i+1).padStart(64,'6'),course,composition:composition??null,standalone:course!=='staple',containsAnimalIngredients:composition==='meat'?true:null,meatSlotEligible:composition==='meat'}}));
 const f=await setup({recipes:six,meals:[]});try{
  const el=await f.mount('zh');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(suggested(el).length,4);
  assert.equal(all(el,'data-weekly-gap').length,16);
  const thursday=all(el,'data-weekly-slot','2026-12-17|lunch')[0];
  assert.deepEqual(all(thursday,'data-weekly-gap').map(x=>x.attrs['data-weekly-gap']),['meat','vegetable','any','soup']);
  assert.match(by(el,'data-weekly-shortage','vegetable').textContent,/5/);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(f.kbWrites.length,4);
  save(el).click();await f.flush();
  assert.equal(f.teamWrites.at(-1).body.meals.length,4);
 }finally{f.cleanup();}
});

test('adoption waits while Add is fixing a dish: the Add write finishes first and adoption only starts after it',async()=>{
 const target=R('合成未判断 01').id;let open;const gate=new Promise(resolve=>{open=resolve;});
 const f=await setup({materialize:async write=>{if(write.path.endsWith(target))await gate;return undefined;}});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(focus(el,'weekly-adopt').disabled,false);
  // Add starts fixing a saved recipe; its write is held open.
  // An explicit date inside the plan: the default follows today and is empty once the plan has passed.
  const date=focus(el,'add-date');date.value='2026-12-14';date.dispatch('input');await f.flush();
  const dish=focus(el,'add-dish');dish.value=`recipe:${target}:1`;dish.dispatch('change');await f.flush();
  walk(el).find(x=>(x.attrs.class??'').split(' ').includes('tm-add-form')).dispatch('submit');await f.flush();
  assert.equal(f.kbWrites.length,1);
  assert.equal(focus(el,'weekly-adopt').disabled,true,'adoption cannot start while Add holds the fix lane');
  focus(el,'weekly-adopt').dispatch('click');await f.flush();
  assert.equal(f.kbWrites.length,1,'no adoption write was sent');
  open();await f.flush();
  // Add put that dish in the draft: the preview keeps what still fits around it.
  assert.ok(items(el).some(item=>item.key===recipeKey(target)&&item.source==='existing'));
  assert.equal(new Set(items(el).map(item=>item.key)).size,items(el).length);
  const count=Number(/\((\d+)\)/.exec(focus(el,'weekly-adopt').textContent)[1]);
  assert.ok(count>=18);
  assert.equal(focus(el,'weekly-adopt').disabled,false);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  assert.equal(f.kbWrites.length,1+count);
  assert.deepEqual(f.teamWrites,[]);
 }finally{f.cleanup();}
});

test('a redraw during adoption (another language) leaves the draft alone; adopting again finishes without writing anything twice',async()=>{
 let open,held;const gate=new Promise(resolve=>{open=resolve;});
 const f=await setup({materialize:async write=>{if(!held){held=write.path;await gate;}return undefined;}});
 try{
  let el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const total=Number(/\((\d+)\)/.exec(focus(el,'weekly-adopt').textContent)[1]);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(f.kbWrites.length,1,'the first fix is held open');
  // The cook switches language: the page is drawn again by a new render.
  el=await f.mount('zh');
  open();await f.flush();
  assert.equal(save(el).disabled,true,'nothing reached the draft');
  assert.ok(panel(el),'the preview is still there');
  assert.match(by(el,'data-weekly-result').textContent,/上次采用没有完成/);
  const writes=f.kbWrites.length;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  // Every version was fixed once in total: the held one was confirmed by the first press, the rest by the second.
  assert.equal(f.kbWrites.length,total);
  assert.equal(new Set(f.kbWrites.map(w=>w.path)).size,total);
  assert.ok(writes>=1);
  save(el).click();await f.flush();
  assert.equal(f.teamWrites.at(-1).body.meals.length,1+total);
 }finally{f.cleanup();}
});

test('before adopting, every chosen version and judgment is read again: a meat verdict that turned to no stops it, nothing is fixed and the draft stays',async()=>{
 const recipes=structuredClone(fixture.recipes);
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const meat=suggested(el).find(item=>item.role==='meat');
  const recipe=f.recipes.find(r=>recipeKey(r.id)===meat.key);
  // A person corrects the same version after the preview: seasoning only, not a meat dish.
  recipe.judgment={...recipe.judgment,meatSlotEligible:false,fingerprint:'e'.repeat(64)};
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(f.kbWrites,[],'nothing is fixed');
  assert.equal(save(el).disabled,true,'the draft is unchanged');
  assert.ok(panel(el),'the preview stays open');
  assert.deepEqual(all(el,'data-weekly-change').map(x=>x.attrs['data-weekly-change']),['judgment']);
  // The preview is drawn again with the new verdict: that dish no longer holds a meat place.
  assert.notEqual(items(el).find(item=>item.key===meat.key)?.role,'meat');
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined,'once looked at, the redrawn week adopts');
  assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

test('a new recipe version after the preview is not taken silently: adoption stops and the week is drawn again',async()=>{
 const recipes=structuredClone(fixture.recipes);
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const soup=suggested(el).find(item=>item.role==='soup');
  const recipe=f.recipes.find(r=>recipeKey(r.id)===soup.key);
  recipe.version=2;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(f.kbWrites,[]);
  assert.deepEqual(all(el,'data-weekly-change').map(x=>x.attrs['data-weekly-change']),['version']);
  assert.equal(save(el).disabled,true);
 }finally{f.cleanup();}
});

test('05’s catalog without the eligibility fields places nothing: course and composition alone never fill a place',async()=>{
 const f=await setup({incomplete:true});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(suggested(el).length,0);
  assert.equal(all(el,'data-weekly-gap').length,20,'Monday’s planned dish has no judgment of its version either, so all four places stay open');
  const judged=by(el,'data-weekly-excluded','judgment');
  assert.equal(judged.attrs['data-weekly-count'],'40');
  assert.deepEqual([...new Set(all(judged,'data-weekly-reason').map(x=>x.attrs['data-weekly-reason']))].sort(),['incomplete','missing']);
  assert.equal(focus(el,'weekly-adopt').disabled,true);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});
