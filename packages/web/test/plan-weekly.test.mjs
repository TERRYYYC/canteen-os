// 08: weekly suggestions on the production plan page. Only the transports are fixtures: the team API (Git plan and
// catalog) and the knowledge fetch (05's catalog, paged, 05's exact-version judgments, and the materialization endpoint).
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
export {createKnowledgeApi} from ${JSON.stringify(join(here,'../src/api/knowledge.ts'))};
export {inspectReloadSafety,createPageReloadCoverage} from ${JSON.stringify(join(here,'../src/view-models/reload-safety.ts'))};`,
 resolveDir:dirname(entry),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
const file=join(dir,'page.mjs');await writeFile(file,bundle.outputFiles[0].text);
const fixture=JSON.parse(await readFile(join(here,'../../core/test/fixtures/weekly-synthetic.json'),'utf8'));
/**
 * One item of 05's GET /knowledge/kitchen/catalog (849f083 shape) for a recipe in 08's internal model: course and
 * composition on top, 05's judgment block under `eligibility` with `r.judgment.fingerprint` as the basis fingerprint.
 * `r.status` gives 05's stale answer; `incomplete` leaves the block out, as 05's interface commit 977f0c4 did.
 */
const field=(value,judged)=>judged?{value,status:value===null?'unknown':'classified',origin:'ai'}:{value:null,status:'missing',origin:null};
const eligibilityOf=(j,status='valid')=>j&&status==='valid'
 ?{basisFingerprint:j.fingerprint,status,standalone:j.standalone,containsAnimalIngredients:j.containsAnimalIngredients,meatSlotEligible:j.meatSlotEligible,conflicts:j.conflicts??[]}
 :{basisFingerprint:j?.fingerprint??'0'.repeat(64),status:j?status:'missing',standalone:null,containsAnimalIngredients:null,meatSlotEligible:null,conflicts:[]};
const catalogItem=(r,{incomplete=false}={})=>({recipeId:r.id,version:r.version,title:r.title,course:r.judgment?.course??null,composition:r.judgment?.composition??null,
 classification:{fingerprint:r.judgment?.fingerprint??'0'.repeat(64),course:field(r.judgment?.course??null,!!r.judgment),composition:field(r.judgment?.composition??null,!!r.judgment)},
 ...(incomplete?{}:{eligibility:eligibilityOf(r.judgment,r.status)}),
 ingredientCount:r.ingredientCount??3,stepCount:2,updatedAt:'2026-12-13T00:00:00.000Z'});
/** 05's answer for one exact version, built as 05 builds it from the same view: the listed version, or `r.history[version]`. */
const answerFor=(r,version)=>{
 const entry=version===r.version?{judgment:r.judgment,status:r.status}:r.history?.[version];
 if(!entry)return null;
 const {eligibility,course,composition,classification}=catalogItem({...r,version,judgment:entry.judgment,status:entry.status});
 return {recipeId:r.id,version,...eligibility,course,composition,classification};
};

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
const words=(code,zh,en,uk)=>({ok:false,errors:[{path:'',code,message:zh,messages:{zh,en,uk}}]});
const SNAPSHOT_CHANGED=words('snapshot_changed','这一版要固定的内容和你核对时不同（标准食材、技法或已固定的快照变了），没有写入；请重新核对后再采用',
 'What this version would be fixed with is not what was checked (a standard ingredient, a technique or the fixed snapshot changed); nothing was written; check it again before adopting','Те, з чим цю версію було б додано, не збігається з перевіреним');
let serial=0;

/** A controlled week: plan week-2026-51 (or another id), one fixed knowledge dish on Monday, a paged recipe list. */
async function setup({planId='week-2026-51',dateRange={start:'2026-12-14',end:'2026-12-20'},meals,recipes=fixture.recipes,materialize,check,eligibility,teamRead,pageSize=15,incomplete=false,packs}={}){
 globalThis.HTMLElement=Element;globalThis.MutationObserver=class{observe(){}disconnect(){}};globalThis.window={addEventListener(){}};globalThis.location={hash:`#/admin/plan/${planId}`};
 globalThis.document={body:new Element('body'),createElement:t=>new Element(t),createTextNode:t=>new Element('',t),activeElement:null};
 const storage=new Map();globalThis.localStorage=globalThis.sessionStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 // Seeds come from crypto.getRandomValues: make them a known sequence.
 let seedTick=0;Object.defineProperty(globalThis.crypto,'getRandomValues',{value:a=>{seedTick++;for(let i=0;i<a.length;i++)a[i]=(seedTick*37+i*11)&255;return a;},configurable:true,writable:true});
 let page=await import(`${pathToFileURL(file)}?case=${++serial}`);const teamWrites=[],kbWrites=[],kbReads=[];
 // A snapshot is fixed by the recipe version and the ingredient and technique revisions it pins: `deps` stands for those.
 let deps='0';
 const snap=(id,version)=>`${id.replaceAll('-','')}${String(version).padStart(16,'0')}${deps.padStart(16,'0')}`;
 const fixedDish=(id,version,name,hash=snap(id,version))=>({schemaVersion:'3',name,components:[],provenance:{source:'knowledge',recipeId:id,recipeVersion:version,snapshotHash:hash}});
 const head={commit:A,dishes:{[dishRefOf(MEAT05.id,1)]:fixedDish(MEAT05.id,1,(recipes.find(r=>r.id===MEAT05.id)??MEAT05).title),'tomato-egg-stir-fry':{schemaVersion:'3',name:{zh:'番茄炒蛋',en:'Tomato and egg'},components:[]}}};
 let saved={content:{schemaVersion:'3',name:{zh:'本周'},dateRange,meals:meals??[{date:dateRange.start,mealType:'lunch',dishRef:dishRefOf(MEAT05.id,1)}]},commit:A,blobSha:'before'};
 let commits=0;const nextCommit=()=>(++commits).toString(16).padStart(40,'c');
 // The Worker's rule: a version fixed before is answered unchanged with its original snapshot; a new one is fixed now.
 // A fix naming the snapshot it was shown is refused before writing when it would fix anything else (null here).
 const fix=(id,version,expected)=>{const r=recipes.find(x=>x.id===id),dishRef=dishRefOf(id,version),known=head.dishes[dishRef];
  if(expected!==undefined&&(known?known.provenance.snapshotHash:snap(id,version))!==expected)return null;
  // A version fixed before replays even when the recipe is archived (full history); the answer says it is archived.
  if(known)return {dishRef,recipeId:id,recipeVersion:version,commit:head.commit,unchanged:true,snapshotHash:known.provenance.snapshotHash,archived:!!r?.archived};
  head.commit=nextCommit();head.dishes[dishRef]=fixedDish(id,version,r?.title??{en:id});return {dishRef,recipeId:id,recipeVersion:version,commit:head.commit,unchanged:false,snapshotHash:snap(id,version),archived:false};};
 const teamFetch=async(url,init)=>{const u=new URL(url);
  if(init.method==='POST'){const body=JSON.parse(init.body);teamWrites.push({path:u.pathname,body});const commit=nextCommit();saved={content:body,commit,blobSha:`after-${commit}`};head.commit=commit;return Response.json({ok:true,commit,blobSha:saved.blobSha,unchanged:false,warnings:[]});}
  if(teamRead){const response=await teamRead(u);if(response)return response;}
  // 06's same-version packs: a name for each fixed knowledge dish the case names, keyed to that dish's own snapshot.
  if(u.pathname==='/translation-packs'&&packs)return Response.json({commit:u.searchParams.get('revision'),packs:Object.fromEntries(u.searchParams.getAll('dish').flatMap(ref=>{
   const dish=head.dishes[ref],named=dish?.provenance&&packs(ref,dish);
   return named?[[ref,{schemaVersion:'1',dishRef:ref,snapshotHash:dish.provenance.snapshotHash,recipeId:dish.provenance.recipeId,recipeVersion:dish.provenance.recipeVersion,entries:[{path:'/name',source:dish.name.zh,...named}]}]]:[];}))});
  if(u.pathname==='/catalog')return Response.json({commit:u.searchParams.get('revision')??head.commit,dishes:{...head.dishes},ingredients:{},techniques:[],suppliers:[],translations:{machine:0,human:0,stale:0}});
  return Response.json(structuredClone(saved));};
 const kbFetch=async(url,init={})=>{const u=new URL(url),method=init.method??'GET';
  if(method==='GET'){
   kbReads.push(u.pathname+u.search);
   // The service may return fewer than asked: the page must follow every cursor.
   const page=list=>{const start=Number(u.searchParams.get('cursor')?.slice(1)??0);return {list:list.slice(start,start+pageSize),nextCursor:start+pageSize<list.length?`p${start+pageSize}`:null};};
   if(u.pathname==='/knowledge/recipes'){const {list,nextCursor}=page(recipes);return Response.json({items:list.map(r=>({id:r.id,title:r.title,tags:[],version:r.listedVersion??r.version,updatedAt:'2026-12-13T00:00:00.000Z',
    // As the Worker asks for them (translations=1): the KB's machine title of the version listed, beside the document.
    ...(r.machine?{translations:{title:{en:{text:r.machine.en,origin:'machine'},uk:{text:r.machine.uk,origin:'machine'}}}}:{})})),nextCursor});}
   if(u.pathname==='/knowledge/kitchen/catalog'){const {list,nextCursor}=page([...recipes].sort((a,b)=>a.id<b.id?-1:1));return Response.json({items:list.map(r=>catalogItem(r,{incomplete})),nextCursor});}
   const checked=/^\/knowledge-materializations\/recipes\/([0-9a-f-]{36})\/versions\/(\d+)$/.exec(u.pathname);
   if(checked){
    const id=checked[1],version=Number(checked[2]);
    if(check){const response=await check(id,version);if(response)return response;}
    const dishRef=dishRefOf(id,version),known=head.dishes[dishRef],archived=!!recipes.find(x=>x.id===id)?.archived;
    return Response.json({ok:true,check:true,state:known?'fixed':'new',dishRef,recipeId:id,recipeVersion:version,snapshotHash:known?known.provenance.snapshotHash:snap(id,version),commit:head.commit,archived});
   }
   // Archive state of one version, as both roles may read it: a dish is added or swapped in only while not archived.
   const adoption=/^\/knowledge\/recipes\/([0-9a-f-]{36})\/revisions\/(\d+)\/adoption$/.exec(u.pathname);
   if(adoption){const r=recipes.find(x=>x.id===adoption[1]),v=Number(adoption[2]);
    return Response.json({recipeId:adoption[1],recipeVersion:v,current:{version:r?.version??v,archived:!!r?.archived},kitchenApproval:null});}
   const exact=/^\/knowledge\/recipes\/([0-9a-f-]{36})\/revisions\/(\d+)\/eligibility$/.exec(u.pathname);
   if(exact){
    if(eligibility){const response=await eligibility(exact[1],Number(exact[2]));if(response)return response;}
    const r=recipes.find(x=>x.id===exact[1]),answer=r&&answerFor(r,Number(exact[2]));
    return answer?Response.json(answer):Response.json({error:{code:'REVISION_NOT_FOUND',message:'历史版本不存在。'}},{status:404});
   }
   if(u.pathname==='/knowledge/favorites/items')return Response.json({items:[{id:'item-1',candidateSummary:{candidateId:'44444444-4444-4444-8444-444444444444',title:{zh:'候选汤',en:'Candidate soup'},status:'needs_review'}}],nextCursor:null});
   return Response.json({error:{code:'not_found',message:'no'}},{status:404});
  }
  const write={path:u.pathname,key:new Headers(init.headers).get('Idempotency-Key'),body:JSON.parse(init.body)};kbWrites.push(write);
  const fixed=/^\/knowledge-materializations\/recipes\/([0-9a-f-]{36})$/.exec(u.pathname);
  if(fixed){if(materialize){const response=await materialize(write,{fix,snap});if(response)return response;}
   const done=fix(fixed[1],write.body.recipeVersion,write.body.expectedSnapshotHash);return done?Response.json(done):Response.json(SNAPSHOT_CHANGED,{status:409});}
  return Response.json({error:{code:'not_found',message:'no'}},{status:404});};
 let api,kb,render;
 const instance=()=>{
  api=page.createTeamMealsApi('https://plan-weekly-fixture.invalid',{mode:'mock',token:()=>'explicit-local-fixture',identity:()=>1,fetch:teamFetch});
  kb=page.createKnowledgeApi({base:'https://plan-weekly-fixture.invalid',token:()=>'explicit-local-fixture',session:()=>1,fetch:kbFetch});
  render=page.createPlanRenderer(api,()=>kb);
 };
 instance();
 let coverage=page.createPageReloadCoverage();
 const mount=async(lang='en')=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);await render(el,{lang,planId,route:'admin',rest:planId,setReloadCoverage:coverage.beginRender('admin',`plan/${planId}`)},planId);await flush();return el;};
 // Until the panel has finished checking and adopting (each check and fix is its own request).
 const busy=()=>walk(document.body).some(x=>x.attrs['data-weekly-verifying']!==undefined||x.attrs['aria-busy']==='true');
 const flush=async()=>{for(let i=0;i<12;i++)await tick();for(let i=0;i<2000&&busy();i++)await tick();for(let i=0;i<6;i++)await tick();};
 return {head,teamWrites,kbWrites,kbReads,mount,flush,saved:()=>saved,snap,setDeps(value){deps=value;},fixedDish,
  // Reopening is a fresh page load: a new module instance, API and renderer over the same saved state.
  async reopen(){api.dispose();document.body.replaceChildren();page=await import(`${pathToFileURL(file)}?case=${++serial}`);coverage=page.createPageReloadCoverage();instance();},
  get page(){return page;},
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
  assert.deepEqual(f.kbReads.slice(before).filter(r=>r.startsWith('/knowledge/kitchen/catalog')).map(r=>[r.split('?')[0],new URL(`https://x${r}`).searchParams.get('cursor'),new URL(`https://x${r}`).searchParams.get('limit')]),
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
  // Every placed version was checked read-only, once, and so was Monday's planned meat dish, which fills a place.
  const checks=f.kbReads.filter(r=>r.startsWith('/knowledge-materializations/'));
  assert.equal(checks.length,20);assert.equal(new Set(checks).size,20);
  assert.ok(checks.includes(`/knowledge-materializations/recipes/${MEAT05.id}/versions/1`));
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

test('the code shown after one swap replays the swapped week, every dish at its version, and writes nothing',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const first=suggested(el);
  const soup=first.find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const after=suggested(el);
  // One place changed: the soup drawn in place of the first one. The other dishes are kept where they were.
  const place=item=>item.slot===soup.slot&&item.role===soup.role;
  assert.notEqual(after.find(place).key,soup.key);
  assert.deepEqual(after.filter(item=>!place(item)).map(item=>[item.slot,item.role,item.key]),first.filter(item=>item!==soup).map(item=>[item.slot,item.role,item.key]));
  const code=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
  const shown=all(el,'data-weekly-key').map(x=>[x.attrs,x.textContent]);
  // The code the page shows now, typed straight back in.
  const input=focus(el,'weekly-seed-input');input.value=code;input.dispatch('input');
  focus(el,'weekly-replay').click();await f.flush();
  assert.equal(by(el,'data-weekly-seed').attrs['data-weekly-seed'],code);
  assert.deepEqual(suggested(el),after);
  assert.deepEqual(all(el,'data-weekly-key').map(x=>[x.attrs,x.textContent]),shown);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('two swaps in one slot, a reroll after them and a restore all go into the code, and the code replays them as they happened',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const first=suggested(el);
  const soup=first.find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  // The dish drawn in place of the soup is swapped too: the same day and meal, its own line.
  const drawn=suggested(el).find(item=>item.slot===soup.slot&&item.role===soup.role);
  by(el,'data-weekly-swap',drawn.key).click();await f.flush();
  const twice=suggested(el);
  assert.notEqual(twice.find(item=>item.slot===soup.slot&&item.role===soup.role).key,drawn.key);
  assert.ok(!twice.some(item=>item.key===soup.key||item.key===drawn.key));
  const shown=()=>all(el,'data-weekly-key').map(x=>[x.attrs,x.textContent]);
  const replay=async()=>{const code=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
   const input=focus(el,'weekly-seed-input');input.value=code;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();};
  let before=shown();
  await replay();
  assert.match(by(el,'data-weekly-seed').attrs['data-weekly-seed'],/^[0-9a-f]{6}\.[0-9a-z]{4}$/);
  assert.deepEqual(shown(),before);
  focus(el,'weekly-reroll').click();await f.flush();
  // Dishes turned down stay out of the new version, and the code carries them into it.
  assert.ok(!suggested(el).some(item=>item.key===soup.key||item.key===drawn.key));
  assert.match(by(el,'data-weekly-seed').attrs['data-weekly-seed'],/^[0-9a-f]{6}\.[0-9a-z]{4}~[0-9a-f]{6}$/);
  before=shown();
  await replay();
  assert.deepEqual(shown(),before);
  focus(el,'weekly-restore').click();await f.flush();
  assert.equal(focus(el,'weekly-restore'),undefined);
  assert.match(by(el,'data-weekly-seed').attrs['data-weekly-seed'],/R$/);
  before=shown();
  await replay();
  assert.deepEqual(shown(),before);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

/** Types the code the page shows now back in. */
const replayShown=async(f,el)=>{const code=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
 const input=focus(el,'weekly-seed-input');input.value=code;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();};
const shownKeys=el=>all(el,'data-weekly-key').map(x=>[x.attrs,x.textContent]);
/** A fresh page with a generated week and its Wednesday lunch soup swapped; `seed` is the seed of that draw. */
async function swappedSoup(){const f=await setup();const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
 const soup=suggested(el).find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');by(el,'data-weekly-swap',soup.key).click();await f.flush();
 return {f,el,soup,seed:by(el,'data-weekly-seed').attrs['data-weekly-seed'].slice(0,6)};}

test('a changed setting after one swap starts the code again at the seed of the last draw, turns the soup down again where it lands, and the code shown replays that week',async()=>{
 for(const [setting,change,back] of [
  ['another template',el=>by(el,'data-weekly-template','4').click(),el=>by(el,'data-weekly-template','3').click()],
  ['a day switched off',el=>by(el,'data-weekly-day','2026-12-18').click(),el=>by(el,'data-weekly-day','2026-12-18').click()],
 ]){
  const {f,el,soup,seed}=await swappedSoup();try{
   const before=suggested(el);
   change(el);await f.flush();
   const after=suggested(el),code=by(el,'data-weekly-seed').attrs['data-weekly-seed'],shown=shownKeys(el);
   // The soup came out in the new draw and was turned down again where it landed: one step after the same seed.
   assert.match(code,new RegExp(`^${seed}\\.[0-9a-z]{2}$`),setting);
   assert.ok(!after.some(item=>item.key===soup.key),setting);assert.ok(focus(el,'weekly-restore'),setting);
   await replayShown(f,el);
   assert.deepEqual(suggested(el),after,setting);assert.deepEqual(shownKeys(el),shown,setting);
   // The setting as it was again: the week as it was.
   back(el);await f.flush();
   assert.equal(by(el,'data-weekly-seed').attrs['data-weekly-seed'],`${seed}.23`,setting);
   assert.deepEqual(suggested(el),before,setting);
   assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]],setting);
  }finally{f.cleanup();}
 }
});

test('two changes made one after the other, before the checks of the first have run, still turn the soup down again and leave a code that replays the week',async()=>{
 const {f,el,soup,seed}=await swappedSoup();try{
  by(el,'data-weekly-day','2026-12-18').click();by(el,'data-weekly-template','4').click();await f.flush();
  const after=suggested(el),code=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
  assert.match(code,new RegExp(`^${seed}\\.[0-9a-z]{2}$`));
  assert.ok(!after.some(item=>item.key===soup.key));
  await replayShown(f,el);
  assert.deepEqual(suggested(el),after);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('two dishes turned down before a changed setting both stay out of the new draw, each turned down again where it lands, and the code replays it',async()=>{
 const {f,el,soup,seed}=await swappedSoup();try{
  // Thursday's soup as the seed drew it: the new draw puts it on the week again, as it does Wednesday's.
  const other=suggested(el).find(item=>item.slot==='2026-12-17|lunch'&&item.role==='soup');
  by(el,'data-weekly-swap',other.key).click();await f.flush();
  by(el,'data-weekly-template','4').click();await f.flush();
  const after=suggested(el),code=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
  assert.match(code,new RegExp(`^${seed}\\.[0-9a-z]{4}$`));
  assert.ok(!after.some(item=>item.key===soup.key||item.key===other.key));
  await replayShown(f,el);
  assert.deepEqual(suggested(el),after);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('a dish turned down that the draw after a changed setting does not put on the week is not held any more: the code shown is that draw’s seed alone, and it replays the week',async()=>{
 const {f,el,soup}=await swappedSoup();try{
  focus(el,'weekly-reroll').click();await f.flush();
  const rerolled=by(el,'data-weekly-seed').attrs['data-weekly-seed'],seed=rerolled.slice(rerolled.lastIndexOf('~')+1);
  by(el,'data-weekly-template','4').click();await f.flush();
  // The steps before the reroll were made on the other template: they are not carried over.
  assert.equal(by(el,'data-weekly-seed').attrs['data-weekly-seed'],seed);
  assert.equal(focus(el,'weekly-restore'),undefined);
  assert.ok(!suggested(el).some(item=>item.key===soup.key));
  const after=suggested(el),shown=shownKeys(el);
  await replayShown(f,el);
  assert.deepEqual(suggested(el),after);assert.deepEqual(shownKeys(el),shown);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

/** The page draws again from `seed`, so that a week under test is the same at every run. */
const replayCode=async(f,el,seed)=>{const input=focus(el,'weekly-seed-input');input.value=seed;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();};
/** Whether the seed drew the two free dishes of at least one meal the other way round from their keys: kept by key alone they change places. */
const freeDishesTurnRound=week=>{const slots=[...new Set(week.map(item=>item.slot))];
 return slots.some(slot=>{const pair=week.filter(item=>item.slot===slot&&item.role==='any');return pair.length===2&&pair[0].key>pair[1].key;});};
const SEED='a1b2c3',placesOf=(list,skip)=>list.map((item,i)=>i===skip?null:[item.slot,item.role,item.key]);
// Monday lunch already holds one planned dish, which fills a place of its own: 24 of the 25 places, and 19 of the 20, are suggested.
const SOUP_AT='2026-12-16|lunch';

test('four dishes and a soup: one swap changes that place alone, and the two free dishes of each meal keep their places; the code shown replays the week',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);
  by(el,'data-weekly-template','4').click();await f.flush();await generate(f,el);await replayCode(f,el,SEED);
  const first=suggested(el);assert.equal(first.length,24);
  assert.ok(freeDishesTurnRound(first),'the seed draws the free dishes of a meal the other way round from their keys');
  const soup=first.find(item=>item.role==='soup'&&item.slot===SOUP_AT),at=first.indexOf(soup);
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const after=suggested(el);assert.equal(after.length,24);assert.notEqual(after[at].key,soup.key);
  // Every other place shows the dish it showed, in the order the seed drew them.
  assert.deepEqual(placesOf(after,at),placesOf(first,at));
  const shown=shownKeys(el);await replayShown(f,el);
  assert.deepEqual(suggested(el),after);assert.deepEqual(shownKeys(el),shown);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('three dishes and a soup, one soup swapped, then four dishes and a soup: the week shown is the clean four-dish draw of the seed, with only the swapped soup’s place drawn again where it lands; the code shown replays it',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);await replayCode(f,el,SEED);
  const three=suggested(el);assert.equal(three.length,19);
  const soup=three.find(item=>item.role==='soup'&&item.slot===SOUP_AT);
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  by(el,'data-weekly-template','4').click();await f.flush();
  const after=suggested(el),code=by(el,'data-weekly-seed').attrs['data-weekly-seed'],shown=shownKeys(el);assert.equal(after.length,24);
  // The clean four-dish draw of the same seed, typed in.
  await replayCode(f,el,SEED);
  const clean=suggested(el);assert.equal(clean.length,24);
  assert.ok(freeDishesTurnRound(clean),'the seed draws the free dishes of a meal the other way round from their keys');
  const landed=clean.findIndex(item=>item.key===soup.key);
  // Place by place the week shown is that draw; where the soup turned down before landed, another dish was drawn in its place.
  assert.deepEqual(placesOf(after,landed),placesOf(clean,landed));
  if(landed<0)assert.equal(code,SEED);
  else{assert.notEqual(after[landed].key,soup.key);assert.match(code,new RegExp(`^${SEED}\\.[0-9a-z]{2}$`));}
  await replayCode(f,el,code);
  assert.deepEqual(suggested(el),after);assert.deepEqual(shownKeys(el),shown);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('after 「换掉这些菜」 the code shown still draws the week shown: the refused dish leaves with the seed as it is',async()=>{
 const blocked=R('合成素菜 03').id;
 const f=await setup({materialize:async write=>write.path.endsWith(blocked)?Response.json(UNVERIFIABLE,{status:409}):undefined});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  let seed=0,first;
  do{const input=focus(el,'weekly-seed-input');input.value=`s${++seed}`;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();first=suggested(el);}
  while(!first.some(item=>item.key===recipeKey(blocked))&&seed<60);
  focus(el,'weekly-adopt').click();await f.flush();
  focus(el,'weekly-replace-failed').click();await f.flush();
  const second=suggested(el),code=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
  const input=focus(el,'weekly-seed-input');input.value=code;input.dispatch('input');
  focus(el,'weekly-replay').click();await f.flush();
  assert.deepEqual(suggested(el),second);
  assert.ok(!suggested(el).some(item=>item.key===recipeKey(blocked)));
 }finally{f.cleanup();}
});

test('a version the read-only check refused stays out, and a swap made after that still has a code that replays the week',async()=>{
 const blocked=R('合成素菜 03').id;
 const f=await setup({check:id=>id===blocked?Response.json(REFUSAL,{status:422}):undefined});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  let seed=0,first;
  do{const input=focus(el,'weekly-seed-input');input.value=`s${++seed}`;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();first=suggested(el);}
  while(!f.kbReads.some(r=>r.includes(`/recipes/${blocked}/versions/1`))&&seed<60);
  assert.ok(!first.some(item=>item.key===recipeKey(blocked)));
  const soup=first.find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const after=suggested(el),code=by(el,'data-weekly-seed').attrs['data-weekly-seed'];
  const input=focus(el,'weekly-seed-input');input.value=code;input.dispatch('input');
  focus(el,'weekly-replay').click();await f.flush();
  assert.deepEqual(suggested(el),after);
  assert.ok(!suggested(el).some(item=>item.key===recipeKey(blocked)));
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
  assert.equal(Object.hasOwn(plan.meals[0],'plannedServings'),false,'the existing meal stays unspecified');
  assert.ok(plan.meals.slice(1).every(m=>m.plannedServings===1),'all newly adopted dishes start at one serving');
  assert.equal(new Set(plan.meals.map(m=>m.dishRef.replace(/-v\d+$/,''))).size,20);
  assert.deepEqual([...new Set(plan.meals.map(m=>m.date))].sort(),['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18']);
  // Reopen: a fresh page reads the saved plan. A new suggestion for the weekend keeps all 20 and repeats none.
  await f.reopen();el=await f.mount('zh');
  assert.equal(focus(el,'servings-0').value,'');
  assert.equal(focus(el,'servings-1').value,'1');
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

const REFUSAL={errors:[{code:'recipe_unknowns_unclassified',path:'/unknowns/0',message:'unsorted',messages:{zh:'这一版有还没分类的「视频里没说清」条目，分完类再排进菜单',en:'This version has unsorted unclear items; sort them before putting it on a menu',uk:'У цій версії є несортовані неясні пункти'}}]};
const UNVERIFIABLE={ok:false,errors:[{code:'fixed_snapshot_unverifiable',path:'',message:'这一版菜谱已经排进过菜单，但核实不了当时用的食材或技法，不能再次固定',
 messages:{zh:'这一版菜谱已经排进过菜单，但核实不了当时用的食材或技法，不能再次固定',en:'This recipe version is already on a menu, but the ingredients or techniques it was fixed with cannot be verified',uk:'Ця версія рецепта вже є в меню, але продукти чи техніки не вдається перевірити'}}]};

test('a version the read-only check refuses never shows in the week; it is listed with the Worker’s words and the rest adopts',async()=>{
 const blocked=R('合成素菜 03').id;
 const f=await setup({check:id=>id===blocked?Response.json(REFUSAL,{status:422}):undefined});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  let seed=0;
  // Whatever the draw, the refused version never stays in it.
  do{const input=focus(el,'weekly-seed-input');input.value=`s${++seed}`;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();}
  while(!f.kbReads.some(r=>r.includes(`/recipes/${blocked}/versions/1`))&&seed<60);
  assert.ok(f.kbReads.some(r=>r.includes(`/recipes/${blocked}/versions/1`)),'the version was placed and checked');
  assert.ok(!suggested(el).some(item=>item.key===recipeKey(blocked)));
  assert.match(by(el,'data-weekly-excluded','unfixable').textContent,/unsorted unclear items/);
  assert.equal(suggested(el).length,19);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  assert.ok(!f.kbWrites.some(w=>w.path.endsWith(blocked)),'a refused version is never sent to be fixed');
  assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

test('an explicit 409 at adoption keeps the draft; only that version is replaced, and the versions fixed meanwhile are verified again without being written twice',async()=>{
 const blocked=R('合成素菜 03').id;
 const f=await setup({materialize:async write=>write.path.endsWith(blocked)?Response.json(UNVERIFIABLE,{status:409}):undefined});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  let seed=0,first;
  do{const input=focus(el,'weekly-seed-input');input.value=`s${++seed}`;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();first=suggested(el);}
  while(!first.some(item=>item.key===recipeKey(blocked))&&seed<60);
  assert.ok(first.some(item=>item.key===recipeKey(blocked)));
  focus(el,'weekly-adopt').click();await f.flush();
  assert.ok(panel(el),'the panel stays open');
  assert.equal(save(el).disabled,true,'the draft is unchanged');
  assert.match(by(el,'data-weekly-result').textContent,/cannot be verified/);
  focus(el,'weekly-replace-failed').click();await f.flush();
  const second=suggested(el);
  assert.ok(!second.some(item=>item.key===recipeKey(blocked)));
  assert.equal(second.filter((item,i)=>item.key!==first[i].key).length,1,'only the refused dish is drawn again');
  const fixedBefore=Object.keys(f.head.dishes).length;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  // Every version goes through the Worker again; only the replacement is newly fixed.
  assert.equal(Object.keys(f.head.dishes).length-fixedBefore,1);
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
  // Every version was fixed once in total: the held one landed with the first press and was only verified again.
  assert.equal(Object.keys(f.head.dishes).length,2+total,'two dishes of the setup plus each chosen version once');
  assert.equal(new Set(f.kbWrites.map(w=>w.path)).size,total);
  assert.equal(f.kbWrites.length,total+writes,'the second press sends every version, the landed one answered unchanged');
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

test('a catalog without 05’s eligibility block (interface commit 977f0c4) places nothing: course and composition alone never fill a place',async()=>{
 const f=await setup({incomplete:true});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(suggested(el).length,0);
  assert.equal(all(el,'data-weekly-gap').length,20,'Monday’s planned dish has no judgment of its version either, so all four places stay open');
  const judged=by(el,'data-weekly-excluded','judgment');
  assert.equal(judged.attrs['data-weekly-count'],'40');
  assert.deepEqual([...new Set(all(judged,'data-weekly-reason').map(x=>x.attrs['data-weekly-reason']))],['incomplete'],'without the block, never judged and judged alike are incomplete');
  assert.equal(focus(el,'weekly-adopt').disabled,true);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('a first fix whose ingredient revisions changed after the preview is refused before anything is written; the version is checked again and then adopts what is shown',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const shown=new Map([...f.kbReads].filter(r=>r.startsWith('/knowledge-materializations/')).map(r=>[r,true]));
  const fixedBefore=Object.keys(f.head.dishes).length,commitBefore=f.head.commit;
  // After the preview a standard ingredient is renamed: fixing now would pin its new revision, another snapshot.
  f.setDeps('1');
  focus(el,'weekly-adopt').click();await f.flush();
  const sent=f.kbWrites.filter(w=>w.path.startsWith('/knowledge-materializations/'));
  assert.ok(sent.length>0&&sent.every(w=>/^[0-9a-f]{64}$/.test(w.body.expectedSnapshotHash)),'each fix names the snapshot the preview checked');
  assert.deepEqual([Object.keys(f.head.dishes).length,f.head.commit],[fixedBefore,commitBefore],'the Worker refused before writing: nothing was fixed');
  assert.equal(save(el).disabled,true,'the draft is unchanged');
  assert.ok(all(el,'data-weekly-change').length>0&&all(el,'data-weekly-change').every(x=>x.attrs['data-weekly-change']==='basis'));
  assert.ok(shown.size>0);
  // Checked again: the new snapshot is what the preview shows now, and adopting fixes exactly that.
  const writes=f.kbWrites.length;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  assert.equal(f.kbWrites.length-writes,19,'each version fixed once, with the snapshot checked again');
  assert.ok(Object.keys(f.head.dishes).length>fixedBefore);
  assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

test('a version fixed before the preview still goes through the Worker at adoption; a snapshot that differs from the check stops it',async()=>{
 const target=R('合成汤 02');
 const f=await setup({materialize:async(write,{snap})=>write.path.endsWith(target.id)?Response.json({dishRef:dishRefOf(target.id,1),recipeId:target.id,recipeVersion:1,commit:'c'.repeat(40),unchanged:true,snapshotHash:'9'.repeat(64)}):undefined});
 try{
  f.head.dishes[dishRefOf(target.id,1)]=f.fixedDish(target.id,1,target.title);
  const el=await f.mount('en');
  await openWeekly(f,el);
  let seed=0;
  do{const input=focus(el,'weekly-seed-input');input.value=`t${++seed}`;input.dispatch('input');focus(el,'weekly-replay').click();await f.flush();}
  while(!suggested(el).some(item=>item.key===recipeKey(target.id))&&seed<60);
  assert.ok(suggested(el).some(item=>item.key===recipeKey(target.id)));
  focus(el,'weekly-adopt').click();await f.flush();
  assert.ok(f.kbWrites.some(w=>w.path.endsWith(target.id)),'a fixed version is verified, not taken from the catalog');
  assert.equal(save(el).disabled,true);
  assert.deepEqual(all(el,'data-weekly-change').map(x=>x.attrs['data-weekly-change']),['basis']);
 }finally{f.cleanup();}
});

test('a fix that landed but whose answer was lost is confirmed by the same request on the next press, then adopts',async()=>{
 let lost=true;
 const f=await setup({materialize:async(write,{fix})=>{if(!lost)return undefined;lost=false;fix(/\/recipes\/([0-9a-f-]{36})$/.exec(write.path)[1],write.body.recipeVersion,write.body.expectedSnapshotHash);return Response.json({error:{code:'upstream_error',message:'lost'}},{status:502});}});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.match(by(el,'data-weekly-result').textContent,/result not confirmed yet/);
  assert.equal(save(el).disabled,true);
  const firstKey=f.kbWrites[0].key;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  assert.equal(f.kbWrites.filter(w=>w.key===firstKey).length,2,'the lost request was repeated with its key');
  assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

test('a planned row re-judged after the preview changes the week: adoption stops before any fix and the gap is recomputed',async()=>{
 const recipes=structuredClone(fixture.recipes);
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(items(el).find(item=>item.key===recipeKey(MEAT05.id)).role,'meat');
  // The planned meat dish is corrected on the same version: it no longer holds Monday's meat place.
  const meat=f.recipes.find(r=>r.id===MEAT05.id);meat.judgment={...meat.judgment,meatSlotEligible:false,fingerprint:'b'.repeat(64)};
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(f.kbWrites,[],'nothing is fixed');
  assert.equal(save(el).disabled,true);
  assert.ok(by(el,'data-weekly-change-existing'),'the change names the planned dish');
  assert.notEqual(items(el).find(item=>item.key===recipeKey(MEAT05.id)).role,'meat');
 }finally{f.cleanup();}
});

test('an edit of the draft while a fix is pending (servings) keeps the plan as it is: nothing is appended',async()=>{
 let open;const gate=new Promise(resolve=>{open=resolve;});let held=false;
 const f=await setup({materialize:async()=>{if(!held){held=true;await gate;}return undefined;}});
 try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  focus(el,'weekly-adopt').click();await f.flush();
  const servings=focus(el,'servings-0');servings.value='3';servings.dispatch('input');await f.flush();
  open();await f.flush();
  assert.ok(by(el,'data-weekly-stale'),'the draft moved on while fixing');
  assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,1,'only the planned row; nothing appended');
  assert.ok(panel(el));
 }finally{f.cleanup();}
});

test('a locked soup whose library moved to v2 is held: adoption never sends v2 until the cook locks v2',async()=>{
 const soups=fixture.recipes.filter(r=>r.judgment?.course==='soup');
 const recipes=structuredClone(fixture.recipes.filter(r=>r.judgment?.course!=='soup').concat(soups.slice(0,1)));
 const soup=recipes.find(r=>r.judgment?.course==='soup');
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const locked=suggested(el).find(item=>item.key===recipeKey(soup.id));
  by(el,'data-weekly-lock',locked.key).click();await f.flush();
  soup.version=2;soup.judgment={...soup.judgment};
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(f.kbWrites,[]);
  assert.ok(by(el,'data-weekly-conflict','lock-version'));
  assert.ok(!items(el).some(item=>item.key===recipeKey(soup.id)),'neither version takes a place while the lock stands');
  // Adopting this redrawn week sends nothing for the soup.
  focus(el,'weekly-adopt').click();await f.flush();
  assert.ok(!f.kbWrites.some(w=>w.path.endsWith(soup.id)));
 }finally{f.cleanup();}
 // The cook chooses the new version explicitly: then v2 is placed, checked and fixed.
 const g=await setup({recipes:structuredClone(recipes.map(r=>r.id===soup.id?{...r,version:1}:r))});try{
  const el=await g.mount('en');
  await openWeekly(g,el);await generate(g,el);
  by(el,'data-weekly-lock',recipeKey(soup.id)).click();await g.flush();
  g.recipes.find(r=>r.id===soup.id).version=2;
  focus(el,'weekly-adopt').click();await g.flush();
  by(el,'data-weekly-relock',recipeKey(soup.id)).click();await g.flush();
  assert.equal(items(el).find(item=>item.key===recipeKey(soup.id)).source,'locked');
  focus(el,'weekly-adopt').click();await g.flush();
  assert.deepEqual(g.kbWrites.filter(w=>w.path.endsWith(soup.id)).map(w=>w.body.recipeVersion),[2]);
  assert.match(g.kbWrites.filter(w=>w.path.endsWith(soup.id))[0].body.expectedSnapshotHash,/^[0-9a-f]{64}$/,'with the snapshot checked for v2');
 }finally{g.cleanup();}
});

test('a version the Worker refused does not shut out a newer version of the same dish',async()=>{
 const soups=fixture.recipes.filter(r=>r.judgment?.course==='soup');
 const recipes=structuredClone(fixture.recipes.filter(r=>r.judgment?.course!=='soup').concat(soups.slice(0,1)));
 const soup=recipes.find(r=>r.judgment?.course==='soup');
 const f=await setup({recipes,check:(id,version)=>id===soup.id&&version===1?Response.json(REFUSAL,{status:422}):undefined});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.ok(!suggested(el).some(item=>item.key===recipeKey(soup.id)),'v1 cannot be fixed');
  // The chef sorts the unclear items and saves v2; a new suggestion uses it.
  soup.version=2;
  await generate(f,el);
  assert.equal(suggested(el).find(item=>item.key===recipeKey(soup.id))?.role,'soup');
 }finally{f.cleanup();}
});

// 05's exact-version judgments (849f083): a planned dish fixed at another version than the catalog lists is judged at
// the version it fixed, read from 05, never from the newer version.
const vegOf=recipes=>recipes.find(r=>r.judgment?.composition==='vegetable'&&r.judgment.containsAnimalIngredients===false&&r.judgment.standalone===true&&['main','side'].includes(r.judgment.course));
const judgmentReads=f=>f.kbReads.filter(path=>path.endsWith('/eligibility'));
const monday=el=>all(el,'data-weekly-slot','2026-12-14|lunch')[0];

test('a dish planned at an older version counts at that version: 05’s judgment of v1 is read while the catalog lists v2, and Monday gets no second meat dish',async()=>{
 const recipes=structuredClone(fixture.recipes),meat=recipes.find(r=>r.id===MEAT05.id);
 meat.history={1:{judgment:{...meat.judgment}}};meat.version=2;
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.deepEqual(judgmentReads(f),[`/knowledge/recipes/${MEAT05.id}/revisions/1/eligibility`]);
  assert.deepEqual(items(monday(el)).filter(item=>item.key===recipeKey(MEAT05.id)).map(item=>[item.source,item.role]),[['existing','meat']]);
  assert.equal(items(monday(el)).filter(item=>item.role==='meat').length,1,'the planned v1 holds the meat place');
  assert.equal(by(monday(el),'data-weekly-uncounted'),undefined);
  assert.deepEqual([f.teamWrites,f.kbWrites],[[],[]]);
 }finally{f.cleanup();}
});

test('an older planned version that 05 judged on other content, or never, stays in the plan and is not counted in a place',async()=>{
 for(const history of [{1:{judgment:{...MEAT05.judgment},status:'stale'}},undefined]){
  const recipes=structuredClone(fixture.recipes),meat=recipes.find(r=>r.id===MEAT05.id);
  meat.version=2;if(history)meat.history=history;
  const f=await setup({recipes});try{
   const el=await f.mount('en');
   await openWeekly(f,el);await generate(f,el);
   assert.deepEqual(judgmentReads(f),[`/knowledge/recipes/${MEAT05.id}/revisions/1/eligibility`]);
   assert.deepEqual(items(monday(el)).filter(item=>item.key===recipeKey(MEAT05.id)).map(item=>[item.source,item.role]),[['existing','extra']]);
   assert.equal(by(monday(el),'data-weekly-uncounted').attrs['data-weekly-uncounted'],'1');
   assert.equal(items(monday(el)).filter(item=>item.role==='meat'&&item.source==='suggested').length,1,'the meat place goes to a suggestion');
  }finally{f.cleanup();}
 }
});

test('a dish added to the draft at an older version after the preview is judged at that version before adopting is possible',async()=>{
 const recipes=structuredClone(fixture.recipes),veg=vegOf(recipes);
 veg.history={1:{judgment:{...veg.judgment}}};veg.version=2;
 let open;const gate=new Promise(resolve=>{open=resolve;});
 const f=await setup({recipes,eligibility:async()=>{await gate;return undefined;}});try{
  f.head.dishes[dishRefOf(veg.id,1)]=f.fixedDish(veg.id,1,veg.title);
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.deepEqual(judgmentReads(f),[]);
  // The cook adds the fixed v1 from the team catalog to Monday lunch while the preview is open.
  const date=focus(el,'add-date');date.value='2026-12-14';date.dispatch('input');await f.flush();
  const dish=focus(el,'add-dish');dish.value=dishRefOf(veg.id,1);dish.dispatch('change');await f.flush();
  walk(el).find(x=>(x.attrs.class??'').split(' ').includes('tm-add-form')).dispatch('submit');await f.flush();
  assert.deepEqual(judgmentReads(f),[`/knowledge/recipes/${veg.id}/revisions/1/eligibility`]);
  assert.equal(by(el,'data-weekly-verifying').attrs['data-weekly-verifying'],'reading');
  assert.equal(focus(el,'weekly-adopt').disabled,true,'no adopting while a planned version is being read');
  open();await f.flush();
  assert.deepEqual(items(monday(el)).filter(item=>item.key===recipeKey(veg.id)).map(item=>[item.source,item.role]),[['existing','vegetable']]);
  assert.equal(items(monday(el)).filter(item=>item.role==='vegetable').length,1,'no second vegetable dish on Monday');
  assert.equal(focus(el,'weekly-adopt').disabled,false);
 }finally{f.cleanup();}
});

test('at adoption, 05’s judgment of a planned older version is read again: a changed answer stops it before any fix',async()=>{
 const recipes=structuredClone(fixture.recipes),meat=recipes.find(r=>r.id===MEAT05.id);
 meat.history={1:{judgment:{...meat.judgment}}};meat.version=2;
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(items(el).find(item=>item.key===recipeKey(MEAT05.id)).role,'meat');
  // v1 is judged again after the preview: the meat only seasons it.
  meat.history[1].judgment={...meat.history[1].judgment,meatSlotEligible:false,fingerprint:'d'.repeat(64)};
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(f.kbWrites,[],'nothing is fixed');
  assert.equal(save(el).disabled,true,'the draft is unchanged');
  assert.ok(by(el,'data-weekly-change-existing'),'the change names the planned dish');
  assert.notEqual(items(el).find(item=>item.key===recipeKey(MEAT05.id)).role,'meat');
 }finally{f.cleanup();}
});

test('a person’s label that contradicts the ingredients pauses the dish: listed with that reason, never placed',async()=>{
 const recipes=structuredClone(fixture.recipes),veg=vegOf(recipes);
 veg.judgment={...veg.judgment,conflicts:['composition']};
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.ok(!items(el).some(item=>item.key===recipeKey(veg.id)));
  const listed=all(el,'data-weekly-reason','conflict');
  assert.equal(listed.length,1);
  assert.match(listed[0].textContent,/contradicts the ingredients; automatic placement is paused/);
 }finally{f.cleanup();}
});

test('the same version relabelled after it was locked holds the lock: a person’s new label is a new judgment even on the same content',async()=>{
 const recipes=structuredClone(fixture.recipes);
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const meat=suggested(el).find(item=>item.role==='meat');
  by(el,'data-weekly-lock',meat.key).click();await f.flush();
  // Same content, so 05's basis fingerprint stays; a person labels the dish mixed, which takes away the meat slot.
  const recipe=f.recipes.find(r=>recipeKey(r.id)===meat.key);recipe.judgment={...recipe.judgment,composition:'mixed',meatSlotEligible:false};
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(f.kbWrites,[]);
  assert.ok(by(el,'data-weekly-conflict','lock-judgment'));
  assert.ok(!items(el).some(item=>item.key===meat.key),'held out of the week until the cook decides');
 }finally{f.cleanup();}
});

// Sol's second review of d5354a6: the snapshot shown is a precondition of fixing; rows that count are checked; the final
// catalog read must succeed; a meal may hold the same dish twice.
test('a version someone else fixed first, with another ingredient revision, is refused for this adoption: nothing is written for it, and the redrawn week adopts',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const target=suggested(el)[0],r=f.recipes.find(x=>recipeKey(x.id)===target.key);
  // Another page fixes that version after a standard ingredient changed.
  f.setDeps('2');f.head.dishes[dishRefOf(r.id,r.version)]=f.fixedDish(r.id,r.version,r.title);f.setDeps('0');
  const theirs=f.head.dishes[dishRefOf(r.id,r.version)].provenance.snapshotHash;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(save(el).disabled,true,'the draft is unchanged');
  assert.deepEqual(all(el,'data-weekly-change').map(x=>x.attrs['data-weekly-change']),['basis']);
  assert.equal(f.head.dishes[dishRefOf(r.id,r.version)].provenance.snapshotHash,theirs,'their fix stands, never rewritten');
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined,'checked again, the week shows their snapshot and adopts');
  assert.equal(f.kbWrites.filter(w=>w.path.endsWith(r.id)).at(-1).body.expectedSnapshotHash,theirs);
 }finally{f.cleanup();}
});

test('a planned dish that counts toward a place is checked like a new one: when its fixed snapshot cannot be verified it stays, its place is a gap or a suggestion, and the rest adopts',async()=>{
 const f=await setup({check:(id,version)=>id===MEAT05.id&&version===1?Response.json(UNVERIFIABLE,{status:409}):undefined});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.ok(f.kbReads.includes(`/knowledge-materializations/recipes/${MEAT05.id}/versions/1`),'the planned version was checked');
  assert.deepEqual(items(monday(el)).filter(item=>item.key===recipeKey(MEAT05.id)).map(item=>[item.source,item.role]),[['existing','extra']]);
  const note=by(monday(el),'data-weekly-unverified');
  assert.equal(note.attrs['data-weekly-unverified'],'1');
  assert.match(note.textContent,/cannot be verified/);
  assert.equal(items(monday(el)).filter(item=>item.role==='meat'&&item.source==='suggested').length,1,'the meat place goes to a checked suggestion');
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  assert.ok(!f.kbWrites.some(w=>w.path.endsWith(MEAT05.id)),'the planned dish is never fixed again');
  assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).filter(x=>x.textContent.includes('05')).length>=1,true,'the planned row is still in the plan');
 }finally{f.cleanup();}
});

test('a planned dish whose menu snapshot is not the one the Worker verifies does not count toward a place',async()=>{
 const f=await setup({check:(id,version)=>id===MEAT05.id&&version===1?Response.json({ok:true,check:true,state:'fixed',dishRef:dishRefOf(id,1),recipeId:id,recipeVersion:1,snapshotHash:'8'.repeat(64),commit:'a'.repeat(40)}):undefined});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.deepEqual(items(monday(el)).filter(item=>item.key===recipeKey(MEAT05.id)).map(item=>[item.source,item.role]),[['existing','extra']]);
  assert.equal(by(monday(el),'data-weekly-unverified').attrs['data-weekly-unverified'],'1');
 }finally{f.cleanup();}
});

test('the final team catalog read must succeed: when it fails nothing goes into the draft, and adopting again finishes without writing twice',async()=>{
 const soup=fixture.recipes.find(r=>r.judgment?.course==='soup');
 let failing=false;
 const f=await setup({recipes:structuredClone([soup]),meals:[],teamRead:u=>failing&&u.pathname==='/catalog'?Response.json({error:{code:'upstream_error',message:'down'}},{status:502}):undefined});try{
  // The only suggestion is a version fixed before, so the catalog shown already lists it.
  f.head.dishes[dishRefOf(soup.id,soup.version)]=f.fixedDish(soup.id,soup.version,soup.title);
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(suggested(el).length,1);
  failing=true;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.ok(panel(el),'the preview stays');
  assert.equal(save(el).disabled,true,'nothing went into the draft');
  assert.ok(by(el,'data-weekly-catalog-error'),'the failed read is said');
  failing=false;
  const fixedBefore=Object.keys(f.head.dishes).length;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined);
  assert.equal(save(el).disabled,false);
  assert.equal(Object.keys(f.head.dishes).length,fixedBefore,'verified again, nothing written');
 }finally{f.cleanup();}
});

test('a meal that already holds the same dish twice, one with its own servings, adopts when the draft has not changed',async()=>{
 const f=await setup({meals:[{date:'2026-12-14',mealType:'lunch',dishRef:dishRefOf(MEAT05.id,1)},{date:'2026-12-14',mealType:'lunch',dishRef:dishRefOf(MEAT05.id,1),plannedServings:30}]});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(items(monday(el)).filter(item=>item.key===recipeKey(MEAT05.id)).length,2,'both rows stay');
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(all(el,'data-weekly-change'),[],'no change is reported for an unchanged draft');
  assert.equal(panel(el),undefined,'adopted');
  assert.equal(save(el).disabled,false);
 }finally{f.cleanup();}
});

// Sol's third review of 7f94377: a fix keeps the identity of the operation that sent it; planned dishes that count are
// checked again when adopting; an archived recipe only replays its history and never goes into a new plan.
const addForm=async(f,el,choice,date='2026-12-14')=>{const d=focus(el,'add-date');d.value=date;d.dispatch('input');await f.flush();
 const dish=focus(el,'add-dish');dish.value=choice;dish.dispatch('change');await f.flush();
 walk(el).find(x=>(x.attrs.class??'').split(' ').includes('tm-add-form')).dispatch('submit');await f.flush();};
const SOUP=fixture.recipes.find(r=>r.judgment?.course==='soup');

test('a fix Add left unconfirmed is not reused by the weekly adoption: the weekly request names this preview’s snapshot, and a changed snapshot writes nothing',async()=>{
 let drop=true;
 const f=await setup({recipes:structuredClone([SOUP]),meals:[],materialize:async write=>{if(drop&&write.body.expectedSnapshotHash===undefined){drop=false;throw new TypeError('Failed to fetch');}return undefined;}});try{
  const el=await f.mount('en');
  // Add picks the saved soup v1; its request never reaches the Worker, so its result is unknown.
  await addForm(f,el,`recipe:${SOUP.id}:${SOUP.version}`);
  const added=f.kbWrites.at(-1);
  assert.deepEqual(added.body,{recipeVersion:SOUP.version});
  await openWeekly(f,el);await generate(f,el);
  assert.equal(suggested(el).length,1);
  // After the preview the standard ingredient changes: this version would now be fixed with another snapshot.
  f.setDeps('1');
  focus(el,'weekly-adopt').click();await f.flush();
  const weekly=f.kbWrites.filter(w=>w.path.endsWith(SOUP.id)).at(-1);
  assert.match(weekly.body.expectedSnapshotHash??'',/^[0-9a-f]{64}$/,'the weekly request names the snapshot of this preview');
  assert.notEqual(weekly.key,added.key,'its own request and key, not the one Add left');
  assert.equal(f.head.dishes[dishRefOf(SOUP.id,SOUP.version)],undefined,'refused before writing');
  assert.equal(save(el).disabled,true,'the draft is unchanged');
 }finally{f.cleanup();}
});

test('a weekly fix left unconfirmed is not reused by Add: Add sends its own request and adds the dish',async()=>{
 let drop=true;
 const f=await setup({recipes:structuredClone([SOUP]),meals:[],materialize:async write=>{if(drop&&write.body.expectedSnapshotHash!==undefined){drop=false;throw new TypeError('Failed to fetch');}return undefined;}});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  focus(el,'weekly-adopt').click();await f.flush();
  const weekly=f.kbWrites.filter(w=>w.path.endsWith(SOUP.id)).at(-1);
  assert.ok(weekly.body.expectedSnapshotHash,'the weekly request named its snapshot');
  assert.equal(save(el).disabled,true,'unconfirmed: nothing adopted');
  await addForm(f,el,`recipe:${SOUP.id}:${SOUP.version}`);
  const added=f.kbWrites.at(-1);
  assert.deepEqual(added.body,{recipeVersion:SOUP.version},'Add sends its own request');
  assert.notEqual(added.key,weekly.key);
  assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,1,'Add put the dish in the plan');
 }finally{f.cleanup();}
});

test('at adoption a planned dish that fills a place is checked again: when its snapshot no longer verifies nothing is fixed, its place is redrawn, and the cook adopts after looking',async()=>{
 let refuse=false;
 const f=await setup({check:(id,version)=>refuse&&id===MEAT05.id&&version===1?Response.json(UNVERIFIABLE,{status:409}):undefined});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.equal(items(monday(el)).find(item=>item.key===recipeKey(MEAT05.id)).role,'meat');
  // After the preview its first dependencies can no longer be verified; 05's judgment of the version is unchanged.
  refuse=true;
  focus(el,'weekly-adopt').click();await f.flush();
  assert.deepEqual(f.kbWrites,[],'nothing fixed');
  assert.equal(save(el).disabled,true,'the draft is unchanged');
  assert.deepEqual(items(monday(el)).filter(item=>item.key===recipeKey(MEAT05.id)).map(item=>[item.source,item.role]),[['existing','extra']],'kept, no longer counted');
  assert.ok(by(el,'data-weekly-change-existing'),'the change names the planned dish');
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined,'after looking, the redrawn week adopts');
 }finally{f.cleanup();}
});

test('right before the rows go in, the planned dishes that fill places are checked once more: one that stopped verifying keeps the draft as it is',async()=>{
 let calls=0;
 // The third check of Monday's planned dish is the one right before the rows go in (preview, before fixing, before adding).
 const f=await setup({check:(id,version)=>id===MEAT05.id&&version===1&&++calls>=3?Response.json(UNVERIFIABLE,{status:409}):undefined});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.ok(calls>=3,'checked in the preview, before fixing and before adding');
  assert.equal(save(el).disabled,true,'nothing went into the draft');
  assert.ok(by(el,'data-weekly-change-existing'));
 }finally{f.cleanup();}
});

test('an archived recipe on the plan replays its fixed history but does not count toward a place',async()=>{
 const recipes=structuredClone(fixture.recipes);recipes.find(r=>r.id===MEAT05.id).archived=true;
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  assert.deepEqual(items(monday(el)).filter(item=>item.key===recipeKey(MEAT05.id)).map(item=>[item.source,item.role]),[['existing','extra']]);
  assert.match(by(monday(el),'data-weekly-unverified').textContent,/archived/);
 }finally{f.cleanup();}
});

// Sol's fourth review of fc62120: the draft revision is checked after the last wait before writing; a weekly request
// left unknown is settled by the Worker's confirmed fix of the same version.
test('an edit of the draft while the planned dishes are checked again (servings, or another dish) sends no fix at all and keeps the edit',async()=>{
 for(const edit of ['servings','dish']){
  let open,calls=0;const gate=new Promise(resolve=>{open=resolve;});
  const f=await setup({check:async(id,version)=>{if(id===MEAT05.id&&version===1&&++calls===2)await gate;return undefined;}});try{
   const el=await f.mount('en');
   await openWeekly(f,el);await generate(f,el);
   focus(el,'weekly-adopt').click();await f.flush();
   // The first re-check of Monday's planned dish is held; the cook edits the draft meanwhile.
   if(edit==='servings'){const input=focus(el,'servings-0');input.value='3';input.dispatch('input');}
   else{const select=focus(el,'dish-0');select.value='tomato-egg-stir-fry';select.dispatch('change');}
   await f.flush();
   open();await f.flush();
   assert.deepEqual(f.kbWrites,[],`${edit}: no fix was sent`);
   assert.ok(by(el,'data-weekly-stale'),`${edit}: the draft moved on`);
   assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,1,`${edit}: nothing appended`);
   if(edit==='servings')assert.equal(focus(el,'servings-0').value,'3','the edit is kept');
   else assert.equal(focus(el,'dish-0').value,'tomato-egg-stir-fry','the edit is kept');
  }finally{f.cleanup();}
 }
});

test('a weekly request left unconfirmed is settled once the Worker fixed the same version with the snapshot shown now: only that snapshot is written and the saved plan leaves nothing unknown',async()=>{
 let drop=true;
 const f=await setup({recipes:structuredClone([SOUP]),meals:[],materialize:async write=>{if(drop&&write.body.expectedSnapshotHash!==undefined){drop=false;throw new TypeError('Failed to fetch');}return undefined;}});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(f.page.inspectReloadSafety().reason,'unknown','the first request (snapshot A) is unconfirmed');
  // A standard ingredient changes; the cook draws the week again: the version now shows snapshot B.
  f.setDeps('1');
  await generate(f,el);
  focus(el,'weekly-adopt').click();await f.flush();
  assert.equal(panel(el),undefined,'snapshot B adopted');
  const sent=f.kbWrites.filter(w=>w.path.endsWith(SOUP.id));
  assert.equal(new Set(sent.map(w=>w.key)).size,2,'A and B each kept their own key');
  assert.equal(f.head.dishes[dishRefOf(SOUP.id,SOUP.version)].provenance.snapshotHash,sent.at(-1).body.expectedSnapshotHash,'only B is written');
  save(el).click();await f.flush();
  assert.notEqual(f.page.inspectReloadSafety().reason,'unknown','no unknown operation is left behind');
 }finally{f.cleanup();}
});

test('a weekly request left unconfirmed is settled by Add’s confirmed fix of the same version too, with another snapshot or the same one',async()=>{
 for(const deps of ['1','0']){
  let drop=true;
  const f=await setup({recipes:structuredClone([SOUP]),meals:[],materialize:async write=>{if(drop&&write.body.expectedSnapshotHash!==undefined){drop=false;throw new TypeError('Failed to fetch');}return undefined;}});try{
   const el=await f.mount('en');
   await openWeekly(f,el);await generate(f,el);
   focus(el,'weekly-adopt').click();await f.flush();
   assert.equal(f.page.inspectReloadSafety().reason,'unknown','the weekly request is unconfirmed');
   focus(el,'weekly-cancel').click();await f.flush();
   // deps 1: a standard ingredient changed, so Add fixes another snapshot; deps 0: Add fixes the very snapshot.
   f.setDeps(deps);
   await addForm(f,el,`recipe:${SOUP.id}:${SOUP.version}`);
   assert.equal(walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,1,'Add put the dish in the plan');
   save(el).click();await f.flush();
   assert.notEqual(f.page.inspectReloadSafety().reason,'unknown',`deps ${deps}: the weekly request is settled by Add’s fix`);
  }finally{f.cleanup();}
 }
});

// Sol's review of 4ccee00 (thread_mxmm4jyvx7ldlqbu, 0001797330280501-000323-a0e1665d): a lock made after a swap, the
// length of the code, a replay that waits while the cook draws another version, and seeds from before codes carried steps.
const codeShown=el=>by(el,'data-weekly-seed').attrs['data-weekly-seed'];
const lines=list=>list.map(item=>[item.slot,item.role,item.key]);
const typeIn=(el,code)=>{const input=focus(el,'weekly-seed-input');input.value=code;input.dispatch('input');focus(el,'weekly-replay').click();};
/** The fixture's dishes again under other names: 41 dishes do not fill the 45 meals of three weeks, breakfast to dinner, nor leave any over to swap in. */
const dishesAgain=copies=>fixture.recipes.flatMap(r=>Array.from({length:copies},(_,copy)=>({id:`${r.id.slice(0,24)}${String(copy+1).padStart(2,'0')}${r.id.slice(26)}`,version:r.version,
  title:{zh:`${r.title.zh}（${copy+2}）`,en:`${r.title.en} (${copy+2})`,uk:`${r.title.uk} (${copy+2})`},
  ...(r.judgment?{judgment:{...r.judgment,fingerprint:`${r.judgment.fingerprint.slice(0,60)}${String(copy+1).padStart(4,'0')}`}}:{})})));
const soupSwapOffered=el=>suggested(el).filter(item=>item.role==='soup').map(item=>by(el,'data-weekly-swap',item.key)).find(button=>button&&!button.disabled);

test('a soup swapped and then locked: the code shown brings the week back with that soup still locked and the other soups where they were',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const soup=suggested(el).find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const swappedIn=suggested(el).find(item=>item.slot===soup.slot&&item.role==='soup');
  by(el,'data-weekly-lock',swappedIn.key).click();await f.flush();
  const atSoup=item=>item.slot===soup.slot&&item.role==='soup';
  assert.equal(suggested(el).find(atSoup).source,'locked','the swapped-in soup is locked');
  const before=lines(suggested(el)),code=codeShown(el);
  assert.match(code,/^[0-9a-f]{6}\.[0-9a-z]{2}$/);
  typeIn(el,code);await f.flush();
  assert.equal(codeShown(el),code);
  assert.equal(suggested(el).find(atSoup).source,'locked','still locked after the replay');
  assert.deepEqual(lines(suggested(el)),before);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('an earlier replay still waiting for its checks does not undo the version drawn after it',async()=>{
 const hold=heldCheck();
 const f=await setup({check:hold.check});try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const soup=suggested(el).find(item=>item.role==='soup');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  focus(el,'weekly-restore').click();await f.flush();
  // Another code is held at its first check; the cook draws another version of the week on the page meanwhile.
  const pending=hold.arm();typeIn(el,'b2c3d4.13');await pending;
  const draw=focus(el,'weekly-reroll');assert.ok(draw&&!draw.disabled,'another version can be drawn while the replay waits');
  draw.click();await f.flush();
  const latest=codeShown(el);assert.match(latest,/^[0-9a-f]{6}$/);
  const later=lines(suggested(el));
  hold.release();await f.flush();await tick();await f.flush();
  assert.equal(codeShown(el),latest,'the earlier replay does not put its own code back');
  assert.deepEqual(lines(suggested(el)),later);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{hold.release();f.cleanup();}
});

test('on a page freshly opened the replay of a code waits for its checks with no week on the page yet: a suggestion drawn meanwhile stands, and the page says that the week is being drawn',async()=>{
 const hold=heldCheck();
 const f=await setup({check:hold.check});try{
  let el=await f.mount('en');await openWeekly(f,el);
  focus(el,'weekly-template-4').click();focus(el,'weekly-meal-dinner').click();await f.flush();
  await generate(f,el);
  const soup=suggested(el).find(item=>item.role==='soup'&&item.slot==='2026-12-15|dinner');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const code=codeShown(el);
  await f.reopen();el=await f.mount('en');await openWeekly(f,el);
  const pending=hold.arm();typeIn(el,code);await pending;
  assert.equal(suggested(el).length,0,'no week is on the page while the replay waits');
  assert.ok(by(el,'data-weekly-verifying'),'and the page says that a week is being drawn');
  const suggest=focus(el,'weekly-generate');assert.ok(suggest&&!suggest.disabled,'a suggestion can be drawn meanwhile');
  suggest.click();await f.flush();
  const latest=codeShown(el),later=lines(suggested(el));
  assert.match(latest,/^[0-9a-f]{6}$/);assert.ok(later.length>0);
  hold.release();await f.flush();await tick();await f.flush();
  assert.equal(codeShown(el),latest,'the earlier replay does not reach the page');
  assert.deepEqual(lines(suggested(el)),later);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{hold.release();f.cleanup();}
});

test('the code shown never grows past the 64 figures the field takes: a step that would not fit is not offered and said, and the code shown still brings the week back',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  let swaps=0,rerolls=0;
  for(let round=0;round<14;round++){
   assert.ok(codeShown(el).length<=64,`round ${round}: the code shown has ${codeShown(el).length} figures`);
   const swap=soupSwapOffered(el),reroll=focus(el,'weekly-reroll');
   if(!swap&&reroll.disabled)break;
   if(swap){swap.click();swaps++;await f.flush();}
   if(!focus(el,'weekly-reroll').disabled){focus(el,'weekly-reroll').click();rerolls++;await f.flush();}
   else assert.ok(swap,'nothing was drawn in this round');
  }
  assert.ok(swaps>=5&&rerolls>=4,`${swaps} swaps and ${rerolls} rerolls were made before the code was full`);
  assert.ok(codeShown(el).length<=64,`${codeShown(el).length} figures`);
  assert.ok(by(el,'data-weekly-code-limit'),'the page says that the code has no room for more steps');
  const before=lines(suggested(el)),code=codeShown(el);
  typeIn(el,code);await f.flush();
  assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),before);
  // What was turned down can always be let back in: the page's own codes leave one figure for it.
  assert.ok(focus(el,'weekly-restore')&&!focus(el,'weekly-restore').disabled,'restore is still offered');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('a swap on the thirty-seventh meal is written into the code with three figures, and the code brings the week back',async()=>{
 const f=await setup({dateRange:{start:'2026-12-14',end:'2027-01-01'},recipes:dishesAgain(8)});try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  focus(el,'weekly-meal-breakfast').click();focus(el,'weekly-meal-dinner').click();await f.flush();
  await generate(f,el);
  const slots=[...new Set(suggested(el).map(item=>item.slot))];
  assert.ok(slots.length>=37,`${slots.length} meals have a suggestion`);
  // A free place: a dish drawn there again must be one that is not on the week yet.
  const far=suggested(el).find(item=>item.slot===slots[36]&&item.role==='any');assert.ok(far,'a suggested dish on the 37th meal');
  const button=by(el,'data-weekly-swap',far.key);assert.ok(button&&!button.disabled,'the 37th meal offers its swap');
  button.click();await f.flush();
  const code=codeShown(el);assert.match(code,/^[0-9a-f]{6}\.S[0-9a-z]{3}$/,code);
  const after=lines(suggested(el));
  const again=after.find(line=>line[0]===far.slot&&line[1]===far.role);
  assert.ok(again,'the place is still filled');assert.notEqual(again[2],far.key,'the place was drawn again');
  typeIn(el,code);await f.flush();
  assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),after);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('a code typed in longer than the field takes, or one that is no code, is refused and said: nothing is drawn, and the field itself cuts nothing',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const before=lines(suggested(el)),code=codeShown(el);
  assert.equal(focus(el,'weekly-seed-input').attrs.maxlength,undefined,'no length limit on the field');
  // Sixty-eight figures: cut to 64 by a limit on the field, it would be the swapped week of a moment ago.
  typeIn(el,code+'.03'.repeat(20));await f.flush();
  assert.equal(by(el,'data-weekly-code-error')?.attrs['data-weekly-code-error'],'long');
  assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),before);
  // Read as a code (it has the figure before a code's steps in it) and no step: refused, not drawn as a seed.
  typeIn(el,'a1b2c3.x');await f.flush();
  assert.equal(by(el,'data-weekly-code-error')?.attrs['data-weekly-code-error'],'unreadable');
  assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),before);
  typeIn(el,code);await f.flush();
  assert.equal(by(el,'data-weekly-code-error'),undefined,'the words go with a code that can be used');
  assert.deepEqual(lines(suggested(el)),before);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('a seed that is not the page’s own six figures is one whole seed, as before codes carried steps: `legacy_code`, `seed-33` and `monday-friday` draw their own weeks under their own names, and no step is written after them',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);
  const weeks=new Map();
  for(const seed of ['legacy_code','legacy','seed-33','33','monday-friday','mondayfriday']){
   typeIn(el,seed);await f.flush();
   assert.equal(codeShown(el),seed,`${seed}: shown as it was typed`);
   weeks.set(seed,JSON.stringify(lines(suggested(el))));
  }
  for(const [whole,piece] of [['legacy_code','legacy'],['seed-33','33'],['monday-friday','mondayfriday']])
   assert.notEqual(weeks.get(whole),weeks.get(piece),`${whole} is not read as ${piece} and steps`);
  // Nothing can join a seed like that, so on its week no swap is offered, and the page says so.
  assert.ok(suggested(el).filter(item=>item.role==='soup').every(item=>by(el,'data-weekly-swap',item.key).disabled),'no swap is offered on a week drawn from a seed that is not the page’s own');
  assert.ok(by(el,'data-weekly-code-limit'),'the page says why');
  focus(el,'weekly-reroll').click();await f.flush();
  assert.match(codeShown(el),/^[0-9a-f]{6}$/,'another version starts a code of the page’s own');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

// Sol 八审 `d8d6eb8`（`thread_mxmm4jyvx7ldlqbu`，回执 `0001797342187175-000504-4b25987b`）：四条 P2 和一条兼容补核。
/** A check that can be held: the first check after `arm()` waits until `release()`. */
function heldCheck(){
 let armed=false,arrived=()=>{},release=()=>{},pending;
 const gate=new Promise(resolve=>{release=resolve;}),wait=new Promise(resolve=>{arrived=resolve;});
 pending=wait;
 return {check:async()=>{if(armed){armed=false;arrived();await gate;}return undefined;},
  /** Holds the next check the page asks for. */
  arm(){armed=true;return pending;},release};
}
const soupAt=(el,slot)=>suggested(el).find(item=>item.slot===slot&&item.role==='soup');

test('Sol 八审 ①: a soup swapped, let back and drawn at its place again before the cook locks it: the lock holds from after the swap it was made on, and the code brings the week back with it',async()=>{
 // Two days and four soups: a soup comes back to its place within a few swaps.
 const soups=fixture.recipes.filter(r=>r.judgment?.course==='soup');
 const f=await setup({dateRange:{start:'2026-12-14',end:'2026-12-15'},recipes:[...fixture.recipes.filter(r=>r.judgment?.course!=='soup'),...soups.slice(0,4)]});try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const place='2026-12-14|lunch',seen=new Set();let again;
  // Swap and let back until the place holds a soup it held after an earlier swap.
  for(let round=0;round<8&&!again;round++){
   const soup=soupAt(el,place),button=by(el,'data-weekly-swap',soup.key);
   assert.ok(button&&!button.disabled,`round ${round}: the soup can be swapped`);
   button.click();await f.flush();
   const drawn=soupAt(el,place).key;
   if(seen.has(drawn))again=drawn;else{seen.add(drawn);focus(el,'weekly-restore').click();await f.flush();}
  }
  assert.ok(again,'a soup came back to its place after an earlier swap had put it there');
  const before=soupAt(el,place).key;
  by(el,'data-weekly-lock',before).click();await f.flush();
  assert.equal(soupAt(el,place).source,'locked','the soup is locked where it came back');
  focus(el,'weekly-restore').click();await f.flush();
  const tuesday=soupAt(el,'2026-12-15|lunch'),button=by(el,'data-weekly-swap',tuesday.key);
  assert.ok(button&&!button.disabled,'Tuesday’s soup can still be swapped');button.click();await f.flush();
  const week=suggested(el).map(item=>[item.slot,item.role,item.key,item.source]),code=codeShown(el);
  assert.match(code,/^[0-9a-f]{6}\.[0-9a-zR]+$/);
  typeIn(el,code);await f.flush();
  assert.equal(codeShown(el),code,'the code brings its own code back');
  assert.deepEqual(suggested(el).map(item=>[item.slot,item.role,item.key,item.source]),week);
  assert.equal(soupAt(el,place).source,'locked','the soup that came back is locked again, and only there');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 八审 ①: on a page freshly opened the replay of a code makes no step before the checks of the draw before it have answered, so a version the Worker refuses has left and the week is the cook’s',async()=>{
 const blocked=R('合成素菜 03').id;
 const f=await setup({check:id=>id===blocked?Response.json(REFUSAL,{status:422}):undefined});try{
  let el=await f.mount('en');await openWeekly(f,el);
  let draws=0,first;
  // A draw of the page's own that puts the refused version on the week.
  do{await generate(f,el);first=suggested(el);}while(!f.kbReads.some(r=>r.includes(`/recipes/${blocked}/versions/1`))&&++draws<80);
  assert.ok(draws<80,'a draw that contains the refused version');
  assert.ok(!first.some(item=>item.key===recipeKey(blocked)),'the refused version is not on the week shown');
  const soup=first.find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const after=lines(suggested(el)),code=codeShown(el);
  await f.reopen();el=await f.mount('en');await openWeekly(f,el);
  typeIn(el,code);await f.flush();
  assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),after);
  assert.ok(!suggested(el).some(item=>item.key===recipeKey(blocked)));
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 八审 ①: while the checks of the week shown still run no step is offered, so every step is made on the week as it stands once its checks are over',async()=>{
 const hold=heldCheck();
 const f=await setup({check:hold.check});try{
  const el=await f.mount('en');await openWeekly(f,el);
  const pending=hold.arm();focus(el,'weekly-generate').click();await pending;
  const soup=suggested(el).find(item=>item.role==='soup'),swap=soup&&by(el,'data-weekly-swap',soup.key),draw=focus(el,'weekly-reroll');
  assert.ok(soup&&swap&&draw,'the week is shown while its checks run');
  assert.ok(suggested(el).length>=6,'the whole week is on the page before its checks are over');
  assert.ok(swap.disabled&&draw.disabled,'no step is offered until the checks are over');
  hold.release();await f.flush();
  assert.ok(soupSwapOffered(el)&&!focus(el,'weekly-reroll').disabled,'the steps are offered once they are over');
 }finally{hold.release();f.cleanup();}
});

test('Sol 八审 ②: a number typed while a replay waits for its checks is the later turn: the page draws the week of the changed setting from the seed of the code’s last whole draw, and the earlier replay does not put its steps back',async()=>{
 const hold=heldCheck();
 const f=await setup({check:hold.check});try{
  const el=await f.mount('en');await openWeekly(f,el);
  const pending=hold.arm();typeIn(el,'a1b2c3.23');await pending;
  const meat=focus(el,'weekly-meat');assert.ok(meat&&!meat.disabled,'the setting can be changed while the replay waits');
  meat.value='2';meat.dispatch('input');
  hold.release();await f.flush();await tick();await f.flush();
  assert.equal(codeShown(el),'a1b2c3','the week is drawn for the changed setting from the seed alone; the earlier replay does not put its steps back');
  const shown=lines(suggested(el));
  assert.equal(suggested(el).filter(item=>item.slot==='2026-12-15|lunch'&&item.role==='meat').length,2,'the week has two meat dishes a meal')
  // With the week on the page it is the same: the week on the page is drawn again from the seed of its last whole
  // draw, and the code set aside does not reach the page.
  const soup=suggested(el).find(item=>item.role==='soup');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const mine=codeShown(el);assert.match(mine,/^a1b2c3\.[0-9a-z]{2}$/);
  const other=hold.arm();typeIn(el,'b2c3d4.13');await other;
  const more=focus(el,'weekly-meat');more.value='1';more.dispatch('input');
  hold.release();await f.flush();await tick();await f.flush();
  assert.ok(codeShown(el).startsWith('a1b2c3'),`the week on the page is drawn again for the changed setting (${codeShown(el)})`);
  assert.match(codeShown(el),/^a1b2c3(\.[0-9a-z]{2})?$/,'with at most a step for the soup turned down again where it landed; nothing of the code set aside');
  assert.equal(suggested(el).filter(item=>item.slot==='2026-12-15|lunch'&&item.role==='meat').length,1,'one meat dish a meal again');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{hold.release();f.cleanup();}
});

test('Sol 八审 ②: a replay set aside while its checks wait does not put back a lock the cook took off meanwhile',async()=>{
 const hold=heldCheck();
 const f=await setup({check:hold.check});try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const soup=suggested(el).find(item=>item.role==='soup'&&item.slot==='2026-12-16|lunch');
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const swappedIn=suggested(el).find(item=>item.slot===soup.slot&&item.role==='soup');
  by(el,'data-weekly-lock',swappedIn.key).click();await f.flush();
  assert.equal(suggested(el).find(item=>item.slot===soup.slot&&item.role==='soup').source,'locked');
  // Another code with a swap where the lock is: its first check is held.
  const pending=hold.arm();typeIn(el,'abcdef.23');await pending;
  const wednesday=focus(el,'weekly-day-2026-12-16');
  wednesday.click();await f.flush();
  hold.release();await f.flush();await tick();await f.flush();
  wednesday.click();await f.flush();await tick();await f.flush();
  assert.ok(!suggested(el).some(item=>item.source==='locked'),'no lock came back with the day');
  assert.ok(!by(el,'data-weekly-conflict'),'no lock is reported as held back');
  assert.ok(codeShown(el).startsWith('abcdef')===false,'the week on the page is still the cook’s, not the set-aside code');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{hold.release();f.cleanup();}
});

test('Sol 八审 ③: a code that reads but names a place the week has not keeps the week shown and the code shown, and says that it could not be drawn',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const before=lines(suggested(el)),code=codeShown(el);
  typeIn(el,'abcdef.zz');await f.flush();
  assert.equal(by(el,'data-weekly-code-error')?.attrs['data-weekly-code-error'],'unreadable');
  assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),before);
  // The page goes on from the week it kept.
  typeIn(el,code);await f.flush();
  assert.equal(by(el,'data-weekly-code-error'),undefined);assert.deepEqual(lines(suggested(el)),before);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 八审 ④: from a code 56 figures long with dishes turned down another version is not offered, as the restore after it would not fit; from 55 it is, and the restore is offered after it',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  // The free place of Tuesday to Friday: four swaps and the turned-down dishes let back, four times over; then
  // restores, and four swaps more so that dishes are turned down at the end: 56. (Monday's places are one further on:
  // a dish is planned there.)
  const group='12223242';
  typeIn(el,`4a5560.${(group+'R').repeat(4)}RRRRR${group}`);await f.flush();
  assert.equal(codeShown(el).length,56,'the code was drawn');assert.equal(by(el,'data-weekly-code-error'),undefined);
  assert.ok(focus(el,'weekly-restore'),'dishes are turned down');
  const draw=focus(el,'weekly-reroll');
  if(!draw.disabled){draw.click();await f.flush();}
  assert.ok(codeShown(el).length<=64,`${codeShown(el).length} figures`);
  assert.ok(focus(el,'weekly-restore')&&!focus(el,'weekly-restore').disabled,'restore is offered after whatever the page offered');
  // One restore fewer: 55 figures leave room for another version and its restore.
  typeIn(el,`4a5560.${(group+'R').repeat(4)}RRRR${group}`);await f.flush();
  assert.equal(codeShown(el).length,55);
  assert.ok(!focus(el,'weekly-reroll').disabled,'another version is offered from 55 figures');
  focus(el,'weekly-reroll').click();await f.flush();
  assert.equal(codeShown(el).length,62);assert.ok(focus(el,'weekly-restore')&&!focus(el,'weekly-restore').disabled,'and the restore after it');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 八审 ④: a soup turned down on the thirty-seventh meal stays out of the week drawn for a changed setting, and the code shown brings that week back',async()=>{
 const f=await setup({dateRange:{start:'2026-12-14',end:'2027-01-01'},recipes:dishesAgain(8)});try{
  const el=await f.mount('en');
  await openWeekly(f,el);
  focus(el,'weekly-meal-breakfast').click();focus(el,'weekly-meal-dinner').click();await f.flush();
  await generate(f,el);
  const slots=[...new Set(suggested(el).map(item=>item.slot))],far=soupAt(el,slots[36]);
  assert.ok(far,'the thirty-seventh meal has a soup');
  by(el,'data-weekly-swap',far.key).click();await f.flush();
  assert.ok(!suggested(el).some(item=>item.key===far.key),'the soup is turned down');
  focus(el,'weekly-template-4').click();await f.flush();
  assert.ok(!suggested(el).some(item=>item.key===far.key),'the turned-down soup is not drawn again for the changed setting');
  const before=lines(suggested(el)),code=codeShown(el);
  typeIn(el,code);await f.flush();
  assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),before);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 八审 兼容: a seed the field took before codes carried steps is still one whole seed when it begins with six of the page’s figures: `abcdef_03`, `abcdef-oldtrial` and `abcdef_` draw under their own names, apart from `abcdef`',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);
  const weeks=new Map();
  for(const seed of ['abcdef','abcdef_03','abcdef-oldtrial','abcdef_']){
   typeIn(el,seed);await f.flush();
   assert.equal(codeShown(el),seed,`${seed}: shown as it was typed`);
   assert.equal(by(el,'data-weekly-code-error'),undefined,`${seed}: not refused`);
   assert.ok(suggested(el).length,`${seed}: a week is drawn`);
   weeks.set(seed,JSON.stringify(lines(suggested(el))));
  }
  for(const seed of ['abcdef_03','abcdef-oldtrial','abcdef_'])
   assert.notEqual(weeks.get(seed),weeks.get('abcdef'),`${seed} is not read as abcdef and steps`);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

// Sol 九审 `8d86e78`（同帖，回执 `0001797349159895-000535-330e7ede`）：四条 P2。
test('Sol 九审 ①: a lock keeps the point it was made at when another code is drawn: that code’s week has the locked dish from its first draw, and the code the lock was made after brings its own week back with it',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const place='2026-12-14|lunch',soup=soupAt(el,place);
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  const swapped=soupAt(el,place);
  by(el,'data-weekly-lock',swapped.key).click();await f.flush();
  assert.equal(soupAt(el,place).source,'locked');
  const mine=codeShown(el),seed=mine.slice(0,6);
  assert.match(mine,/^[0-9a-f]{6}\.[0-9a-z]{2}$/);
  typeIn(el,mine);await f.flush();
  const week=suggested(el).map(item=>[item.slot,item.role,item.key,item.source]);
  assert.equal(codeShown(el),mine);assert.deepEqual(suggested(el).map(item=>[item.slot,item.role,item.key,item.source]),week);
  // Another code of the same seed: a swap of Tuesday’s soup, then the dishes let back. Its step is read from a swap made on the page, which the first code’s replay then undoes.
  const tuesday=soupAt(el,'2026-12-15|lunch');
  by(el,'data-weekly-swap',tuesday.key).click();await f.flush();
  const step=codeShown(el).slice(mine.length);
  assert.match(step,/^[0-9a-z]{2}$/,'the swap is one more step of the same draw');
  const other=`${seed}.${step}R`;
  typeIn(el,other);await f.flush();
  assert.equal(codeShown(el),other,'the other code was drawn');assert.equal(by(el,'data-weekly-code-error'),undefined);
  assert.equal(soupAt(el,place).key,swapped.key,'the locked soup is on Monday from the first draw of the other code');
  assert.equal(soupAt(el,place).source,'locked');
  // The first code again.
  typeIn(el,mine);await f.flush();
  assert.equal(by(el,'data-weekly-code-error'),undefined,'the code the lock was made after is drawn again');
  assert.equal(codeShown(el),mine);
  assert.deepEqual(suggested(el).map(item=>[item.slot,item.role,item.key,item.source]),week);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 九审 ①: a lock made on a dish whose recipe has moved on to another version holds on a replay as it does on a draw: the new version is not passed off as the one the cook locked, and the lock is reported',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const dish=suggested(el).find(item=>item.role==='soup');
  by(el,'data-weekly-lock',dish.key).click();await f.flush();
  assert.equal(suggested(el).find(item=>item.key===dish.key).source,'locked');
  const mine=codeShown(el);assert.match(mine,/^[0-9a-f]{6}$/,'the lock was made on the first draw');
  // The recipe publishes a second version.
  f.recipes.find(r=>r.id===dish.key.slice('recipe:'.length)).version=2;
  await generate(f,el);
  assert.ok(by(el,'data-weekly-conflict','lock-version'),'a draw says that the lock holds a version that is no longer current');
  typeIn(el,mine);await f.flush();
  assert.equal(codeShown(el),mine);assert.equal(by(el,'data-weekly-code-error'),undefined,'the code was drawn');
  assert.ok(by(el,'data-weekly-conflict','lock-version'),'the replay of the code the lock was made after says it too');
  assert.ok(!suggested(el).some(item=>item.source==='locked'),'no dish is passed off as the one the cook locked');
  assert.ok(!suggested(el).some(item=>item.key===dish.key),'and the dish of that lock is on the week in no version, as on a draw');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 九审 ②: adopt pressed while a replay waits for its checks adopts the week shown and leaves the replay aside: the fixes and the rows written are those of the week the cook saw',async()=>{
 const hold=heldCheck();let asked;const firstFix=new Promise(resolve=>{asked=resolve;});let letFix;const gate=new Promise(resolve=>{letFix=resolve;});
 let held=false;
 const f=await setup({check:hold.check,materialize:async()=>{if(!held){held=true;asked();await gate;}return undefined;}});try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const mine=codeShown(el),rows=suggested(el),shown=lines(suggested(el));
  // Another code, its first check held; the week on the page is the one checked before.
  const waiting=hold.arm();typeIn(el,'b2c3d4.13');await waiting;
  const adopt=focus(el,'weekly-adopt'),total=Number(/\((\d+)\)/.exec(adopt.textContent)[1]);
  assert.ok(!adopt.disabled&&total>1,'adopt is offered while the replay waits for its checks');
  adopt.click();await firstFix;
  // The replay’s checks are let go while the first dish is being fixed.
  hold.release();
  for(let i=0;i<200;i++)await tick();
  assert.equal(codeShown(el),mine,'the panel still shows the week being adopted, not the one the replay drew');
  assert.deepEqual(lines(suggested(el)),shown);
  letFix();await f.flush();
  assert.equal(panel(el),undefined,'the panel closed after adopting');
  assert.equal(f.kbWrites.length,total,'every dish of the week shown was fixed, and no other');
  save(el).click();await f.flush();
  const meals=f.teamWrites.at(-1).body.meals;
  assert.equal(meals.length,1+total,'the plan holds the dish planned before and each dish of the week shown');
  for(const row of rows){
   const [date,mealType]=row.slot.split('|'),id=row.key.slice('recipe:'.length);
   assert.ok(meals.some(meal=>meal.date===date&&meal.mealType===mealType&&meal.dishRef===dishRefOf(id,f.recipes.find(r=>r.id===id).version)),`${row.key} is on the plan`);
  }
 }finally{hold.release();letFix();f.cleanup();}
});

test('Sol 九审 ③: a replay whose step draws a dish whose check does not finish keeps the week shown and the code shown, and says that the check did not finish',async()=>{
 let failing;
 const f=await setup({check:id=>failing===id?Response.json({error:{code:'unavailable',message:'later'}},{status:502}):undefined});try{
  // Which dish the step of that code draws, so that only its check fails.
  let el=await f.mount('en');await openWeekly(f,el);
  typeIn(el,'000009.23');await f.flush();
  const drawn=soupAt(el,'2026-12-16|lunch');assert.ok(drawn,'the step draws a soup on Wednesday');
  // A fresh page, and a week without that dish: nothing the step draws is checked yet.
  await f.reopen();el=await f.mount('en');await openWeekly(f,el);
  let draws=0;do{await generate(f,el);}while(suggested(el).some(item=>item.key===drawn.key)&&++draws<200);
  assert.ok(!suggested(el).some(item=>item.key===drawn.key),'a week without the dish the step draws');
  const before=lines(suggested(el)),mine=codeShown(el);
  failing=drawn.key.slice('recipe:'.length);
  typeIn(el,'000009.23');await f.flush();
  assert.ok(f.kbReads.some(path=>path.includes(`/recipes/${failing}/versions/`)),'the dish the step draws was asked for');
  assert.equal(by(el,'data-weekly-code-error')?.attrs['data-weekly-code-error'],'unchecked');
  assert.equal(codeShown(el),mine,'the code shown is the one before');
  assert.deepEqual(lines(suggested(el)),before,'the week shown is the one before');
  assert.equal(by(el,'data-weekly-check-error'),undefined,'the week on the page is the one checked before');
  assert.equal(by(el,'data-weekly-verifying'),undefined,'no replay is still under way');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('Sol 九审 ④: a dish let back by restore is not turned down again by the next changed setting: the week drawn starts at the seed alone, the code shown has no step for it, and it brings the week back',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const seed=codeShown(el),wednesday='2026-12-16|lunch',soup=soupAt(el,wednesday);
  by(el,'data-weekly-swap',soup.key).click();await f.flush();
  assert.ok(!suggested(el).some(item=>item.key===soup.key),'the soup is turned down');
  focus(el,'weekly-template-4').click();await f.flush();
  assert.ok(!suggested(el).some(item=>item.key===soup.key),'and stays out of the four-dish week');
  focus(el,'weekly-restore').click();await f.flush();
  assert.equal(by(el,'weekly-restore'),undefined,'nothing is turned down any more');
  focus(el,'weekly-template-3').click();await f.flush();
  assert.equal(codeShown(el),seed,'the three-dish week is the seed’s alone: no step for the soup let back');
  assert.equal(soupAt(el,wednesday).key,soup.key,'the soup let back is drawn where it was at first');
  const shown=lines(suggested(el));
  typeIn(el,seed);await f.flush();
  assert.deepEqual(lines(suggested(el)),shown,'and the code shown brings the week back');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

/** Waits until no check and no draw is under way on the page. */
const waitForProgress=async el=>{for(let i=0;i<300&&by(el,'data-weekly-verifying');i++)await new Promise(r=>setTimeout(r,1));};
const faultOf=el=>by(el,'data-weekly-code-error')?.attrs['data-weekly-code-error']??null;
const drawn=async(f,el)=>{await f.flush();await waitForProgress(el);await f.flush();};
const WEDNESDAY='2026-12-16|lunch';
const soupSwapped=async(f,el)=>{await openWeekly(f,el);await generate(f,el);const soup=soupAt(el,WEDNESDAY);by(el,'data-weekly-swap',soup.key).click();await f.flush();return soup;};
/** Like `heldCheck`, for as many checks one after another as are armed: each armed check waits for the release. */
function heldChecks(){
 const held=[];let armed=0,arrive;
 return {check:async()=>{if(!armed)return;armed--;const gate={release:()=>{}};held.push(gate);gate.gate=new Promise(resolve=>{gate.release=resolve;});const came=arrive;arrive=undefined;came?.();await gate.gate;},
  /** Holds the next check the page asks for; what it returns is settled when that check is asked for. */
  arm(){armed++;return new Promise(resolve=>{arrive=resolve;});},
  release(){for(const gate of held.splice(0))gate.release();armed=0;}};
}

test('Sol 十审 ①: restore pressed while the week of a changed setting still waits for its first check lets the dishes turned down back into the week drawn for the setting chosen, and the code shown brings that week back',async()=>{
 const hold=heldChecks(),f=await setup({check:hold.check});try{
  const el=await f.mount('en');const soup=await soupSwapped(f,el);
  const seed=codeShown(el).slice(0,6),before=codeShown(el),week=lines(items(el));
  assert.ok(!suggested(el).some(item=>item.key===soup.key),'the soup is turned down');
  const entered=hold.arm();focus(el,'weekly-template-4').click();await entered;
  // While the draw waits, the week shown is the one the cook saw, with the settings it was drawn with; the controls show the setting chosen.
  assert.equal(codeShown(el),before);assert.deepEqual(lines(items(el)),week);
  assert.equal(by(el,'data-weekly-template','4').attrs['aria-pressed'],'true');
  const restore=focus(el,'weekly-restore');assert.ok(restore&&!restore.disabled,'restore stays offered while the draw waits');
  const again=hold.arm();restore.click();await again;await f.flush();
  assert.equal(focus(el,'weekly-restore'),undefined,'nothing is turned down any more');
  assert.deepEqual(lines(items(el)),week,'the restore is made on the week the cook saw, with its settings, and changes nothing on it');
  hold.release();await drawn(f,el);
  assert.equal(items(el).length,25,'the week is then drawn for four dishes and a soup');
  assert.equal(codeShown(el),seed,'the code shown is the seed alone: no step for the soup let back');
  const shown=lines(items(el)),code=codeShown(el);
  typeIn(el,code);await drawn(f,el);
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code,fault:null});
  assert.deepEqual(lines(items(el)),shown,'the code shown brings the week back');
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{hold.release();f.cleanup();}
});

test('Sol 十审 ① (回归): adopt pressed while the week of a changed setting still waits for its checks adopts the week shown, as it was drawn and with its settings',async()=>{
 const hold=heldChecks(),f=await setup({check:hold.check});try{
  const el=await f.mount('en');const soup=await soupSwapped(f,el);
  const writes=suggested(el).length;
  const entered=hold.arm();focus(el,'weekly-template-4').click();await entered;
  const adopt=focus(el,'weekly-adopt');assert.ok(adopt&&!adopt.disabled,'adopt stays offered while the draw waits');
  adopt.click();await f.flush();hold.release();await f.flush();
  assert.equal(panel(el),undefined,'the panel closed on the adoption');
  assert.equal(f.kbWrites.length,writes,'every dish of the week shown was fixed once');
 }finally{hold.release();f.cleanup();}
});

test('Sol 十审 ① (回归): restore pressed before a second setting is changed, while the first draw still waits: the dishes let back stay let back, and the code shown is the seed alone',async()=>{
 const hold=heldChecks(),f=await setup({check:hold.check});try{
  const el=await f.mount('en');const soup=await soupSwapped(f,el);
  const seed=codeShown(el).slice(0,6);
  const entered=hold.arm();focus(el,'weekly-template-4').click();await entered;
  focus(el,'weekly-restore').click();
  focus(el,'weekly-template-3').click();
  hold.release();await drawn(f,el);
  assert.equal(focus(el,'weekly-restore'),undefined);
  assert.equal(by(el,'data-weekly-template','3').attrs['aria-pressed'],'true');
  assert.equal(codeShown(el),seed);
  assert.equal(items(el).length,20);
  assert.ok(suggested(el).some(item=>item.key===soup.key),'the soup let back is drawn again');
  const shown=lines(items(el));
  typeIn(el,seed);await f.flush();
  assert.deepEqual(lines(items(el)),shown);
 }finally{hold.release();f.cleanup();}
});

test('Sol 十审 ②: pressing the template already chosen draws the week again and keeps the point of a lock made after a swap: the code shown before brings its own week back',async()=>{
 const {f,el}=await swappedSoup();try{
  const replacement=soupAt(el,WEDNESDAY);
  by(el,'data-weekly-lock',replacement.key).click();await f.flush();
  const code=codeShown(el),before=lines(suggested(el));
  assert.match(code,/^[0-9a-f]{6}\.[0-9a-z]{2}$/);
  const already=by(el,'data-weekly-template','3');assert.equal(already.attrs['aria-pressed'],'true');
  already.click();await f.flush();
  assert.equal(soupAt(el,WEDNESDAY).key,replacement.key);assert.equal(soupAt(el,WEDNESDAY).source,'locked','the locked soup stays in its meal');
  const after=lines(suggested(el)),again=codeShown(el);
  typeIn(el,again);await f.flush();
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code:again,fault:null},'the week drawn again brings itself back');
  assert.deepEqual(lines(suggested(el)),after);
  typeIn(el,code);await f.flush();
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code,fault:null},'the code the lock was made after brings its own week back');
  assert.deepEqual(lines(suggested(el)),before);
 }finally{f.cleanup();}
});

test('Sol 十审 ②: another template chosen and the first one chosen back keep the point of a lock made after a swap: the code shown before brings its own week back',async()=>{
 const {f,el}=await swappedSoup();try{
  const replacement=soupAt(el,WEDNESDAY);
  by(el,'data-weekly-lock',replacement.key).click();await f.flush();
  const code=codeShown(el),before=lines(suggested(el));
  focus(el,'weekly-template-4').click();await f.flush();
  assert.equal(soupAt(el,WEDNESDAY).key,replacement.key);assert.equal(soupAt(el,WEDNESDAY).source,'locked','the locked soup stays in its meal with four dishes');
  focus(el,'weekly-template-3').click();await f.flush();
  assert.equal(soupAt(el,WEDNESDAY).key,replacement.key);assert.equal(soupAt(el,WEDNESDAY).source,'locked','and with three again');
  const after=lines(suggested(el)),again=codeShown(el);
  typeIn(el,again);await f.flush();
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code:again,fault:null},'the week drawn again brings itself back');
  assert.deepEqual(lines(suggested(el)),after);
  typeIn(el,code);await f.flush();
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code,fault:null},'the code the lock was made after brings its own week back');
  assert.deepEqual(lines(suggested(el)),before);
 }finally{f.cleanup();}
});

test('Sol 十审 ③: an old seed that begins with the figures of another code is not that code’s history: a lock made on its week holds from the first draw of that code, as a lock made on any other week does',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const native=codeShown(el),short=native.slice(0,2);
  // One code for each day's lunch soup: the seed the page drew, then the swap of that soup.
  const codes=[];
  for(const slot of ['2026-12-14|lunch','2026-12-15|lunch',WEDNESDAY,'2026-12-17|lunch','2026-12-18|lunch']){
   typeIn(el,native);await f.flush();
   by(el,'data-weekly-swap',soupAt(el,slot).key).click();await f.flush();
   codes.push(codeShown(el));
  }
  assert.equal(new Set(codes).size,5);assert.ok(codes.every(code=>code.startsWith(short)),'every code begins with the two first figures of the seed');
  // The Wednesday soup of the week drawn from those two figures, a seed the field took before codes carried steps.
  typeIn(el,short);await f.flush();
  const locked=soupAt(el,WEDNESDAY).key;assert.ok(locked);
  // Another such seed that draws the same Wednesday soup, and is no beginning of the codes.
  let other;
  for(let i=0;i<200&&!other;i++){typeIn(el,`unrelated-${i}`);await f.flush();if(soupAt(el,WEDNESDAY).key===locked)other=`unrelated-${i}`;}
  assert.ok(other,'a week drawn from another seed has the same Wednesday soup');
  // The same soup locked on each of the two weeks, each code drawn after it: whether a code is drawn, and where the locked soup then is, do not depend on the seed its lock was made on.
  const afterLock=async seed=>{
   const seen=[];
   for(const code of codes){
    typeIn(el,seed);await f.flush();
    assert.equal(codeShown(el),seed);assert.equal(soupAt(el,WEDNESDAY).key,locked,`${seed} draws the week its lock was made on`);
    by(el,'data-weekly-lock',locked).click();await f.flush();
    typeIn(el,code);await f.flush();
    seen.push({fault:faultOf(el),slot:suggested(el).find(item=>item.key===locked)?.slot??null});
    by(el,'data-weekly-lock',locked).click();await f.flush();
   }
   return seen;
  };
  const onShort=await afterLock(short),onOther=await afterLock(other);
  assert.deepEqual(onShort,onOther);
  // The code that draws Wednesday's soup again is not drawn while the soup it would turn down is locked: as on any other week.
  assert.deepEqual(onOther.map(seen=>seen.fault),[null,null,'unreadable',null,null]);
  assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
 }finally{f.cleanup();}
});

test('a lock made while the week of a changed setting still waits for its checks is made on the week the cook saw and holds in the week drawn for that setting, whose code brings it back',async()=>{
 const hold=heldChecks(),f=await setup({check:hold.check});try{
  const el=await f.mount('en');const soup=await soupSwapped(f,el);await drawn(f,el);
  const tuesday=soupAt(el,'2026-12-15|lunch'),before=codeShown(el);
  const entered=hold.arm();focus(el,'weekly-template-4').click();await entered;
  const again=hold.arm();by(el,'data-weekly-lock',tuesday.key).click();
  // The draw started again for the settings chosen asks for its checks; a page that does not start it again asks for none.
  await Promise.race([again,new Promise(resolve=>setTimeout(resolve,2000))]);await f.flush();
  assert.equal(soupAt(el,'2026-12-15|lunch').source,'locked');
  assert.equal(codeShown(el),before);assert.equal(items(el).length,20,'the week shown is still the one the cook saw, with its settings');
  hold.release();await drawn(f,el);
  assert.equal(items(el).length,25);
  assert.equal(soupAt(el,'2026-12-15|lunch').key,tuesday.key);assert.equal(soupAt(el,'2026-12-15|lunch').source,'locked','the locked soup is in its meal in the week drawn');
  assert.ok(!suggested(el).some(item=>item.key===soup.key),'the soup turned down before stays out');
  const shown=lines(items(el)),code=codeShown(el);
  typeIn(el,code);await drawn(f,el);
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code,fault:null});
  assert.deepEqual(lines(items(el)),shown,'the code shown brings the week back');
 }finally{hold.release();f.cleanup();}
});

test('a swap made while the week of a changed setting still waits for its checks is made on the week the cook saw, and both dishes turned down stay out of the week drawn for that setting, whose code brings it back',async()=>{
 const hold=heldChecks(),f=await setup({check:hold.check});try{
  const el=await f.mount('en');const soup=await soupSwapped(f,el);await drawn(f,el);
  const first=codeShown(el),tuesday=soupAt(el,'2026-12-15|lunch');
  const entered=hold.arm();focus(el,'weekly-template-4').click();await entered;
  const swap=by(el,'data-weekly-swap',tuesday.key);assert.ok(swap&&!swap.disabled,'the swap stays offered while the draw waits');
  const again=hold.arm();swap.click();await again;await f.flush();
  assert.equal(items(el).length,20,'the swap is made on the week the cook saw, with its settings');
  assert.ok(codeShown(el).startsWith(first),'its step is written after the code the cook saw');
  hold.release();await drawn(f,el);
  assert.equal(items(el).length,25);
  assert.ok(!suggested(el).some(item=>item.key===soup.key||item.key===tuesday.key),'both dishes turned down stay out');
  const shown=lines(items(el)),code=codeShown(el);
  typeIn(el,code);await drawn(f,el);
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code,fault:null});
  assert.deepEqual(lines(items(el)),shown,'the code shown brings the week back');
 }finally{hold.release();f.cleanup();}
});

test('another version pressed while the week of a changed setting still waits for its checks is drawn after that week, and the code shown brings the week back',async()=>{
 const hold=heldChecks(),f=await setup({check:hold.check});try{
  const el=await f.mount('en');const soup=await soupSwapped(f,el);
  const entered=hold.arm();focus(el,'weekly-template-4').click();await entered;
  const reroll=focus(el,'weekly-reroll');assert.ok(reroll&&!reroll.disabled,'another version stays offered while the draw waits');
  reroll.click();hold.release();await drawn(f,el);
  assert.equal(items(el).length,25,'the version is drawn for four dishes and a soup');
  assert.ok(!suggested(el).some(item=>item.key===soup.key),'the soup turned down stays out');
  const shown=lines(items(el)),code=codeShown(el);
  assert.match(code,/~[0-9a-f]{6}$/);
  typeIn(el,code);await drawn(f,el);
  assert.deepEqual({code:codeShown(el),fault:faultOf(el)},{code,fault:null});
  assert.deepEqual(lines(items(el)),shown,'the code shown brings the week back');
 }finally{hold.release();f.cleanup();}
});

test('after another version with a dish turned down, a changed setting draws from that version’s seed, and the code shown brings the week back',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');const soup=await soupSwapped(f,el);
  focus(el,'weekly-reroll').click();await f.flush();
  assert.ok(!suggested(el).some(item=>item.key===soup.key),'the soup turned down stays out of the other version');
  focus(el,'weekly-template-4').click();await drawn(f,el);
  assert.equal(items(el).length,25);
  assert.ok(!suggested(el).some(item=>item.key===soup.key),'and out of the week drawn for four dishes and a soup');
  const shown=lines(items(el)),code=codeShown(el);
  typeIn(el,code);await drawn(f,el);
  assert.deepEqual({code:codeShown(el),fault:faultOf(el),same:JSON.stringify(lines(items(el)))===JSON.stringify(shown)},{code,fault:null,same:true});
 }finally{f.cleanup();}
});

/** Whether every lunch of the week holds a dish of every role, so that each step below has a dish to act on. */
const gapped=el=>['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18'].some(day=>['meat','vegetable','any','soup'].some(role=>!items(el).some(item=>item.slot===`${day}|lunch`&&item.role===role)));
const dishAt=(el,slot,role)=>suggested(el).find(item=>item.slot===slot&&item.role===role);
const sameWeek=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
test('a lock made on the week as it stands, right after a first draw or another version, holds on a replay as the cook’s press held: its dish is the lock’s and not kept, over many weeks',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);
  const off={first:0,whole:0};let weeks=0;
  for(let i=0;i<300;i++){
   // Every lock of the week before is taken off, so that the week generated is drawn with none: a press on a locked dish would take its lock off.
   for(const node of all(el,'aria-pressed','true'))if(node.attrs['data-weekly-lock']){node.click();await f.flush();}
   await generate(f,el);await drawn(f,el);
   if(gapped(el))continue;weeks++;
   by(el,'data-weekly-lock',dishAt(el,'2026-12-15|lunch','meat').key).click();await f.flush();
   by(el,'data-weekly-swap',dishAt(el,'2026-12-16|lunch','any').key).click();await drawn(f,el);
   const first=codeShown(el),shownFirst=lines(suggested(el));
   typeIn(el,first);await drawn(f,el);
   if(faultOf(el)||!sameWeek(lines(suggested(el)),shownFirst))off.first++;
   focus(el,'weekly-reroll').click();await drawn(f,el);
   if(gapped(el))continue;
   const vegetable=dishAt(el,'2026-12-15|lunch','vegetable');if(!vegetable)continue;
   by(el,'data-weekly-lock',vegetable.key).click();await f.flush();
   by(el,'data-weekly-swap',dishAt(el,'2026-12-17|lunch','any').key).click();await drawn(f,el);
   const whole=codeShown(el),shownWhole=lines(suggested(el));
   typeIn(el,whole);await drawn(f,el);
   if(faultOf(el)||!sameWeek(lines(suggested(el)),shownWhole))off.whole++;
  }
  assert.ok(weeks>200,`only ${weeks} whole weeks were drawn`);
  assert.deepEqual(off,{first:0,whole:0},`weeks ${weeks}: a replay unlike the week shown`);
 }finally{f.cleanup();}
});

// Sol 十一审（回执 0001797357350152-000615-61497bbc，对 d74f87c 请求修订三条 P2）。他仓外副本里的五条失败反例照原写法移植：
// /tmp/canteenos-08-r10-review.qJccaC/packages/web/test/r10-review-extra.test.mjs（1892 行起三条）、
// /tmp/canteen-08-d74-audit.L2VPSO/packages/web/test/plan-weekly.audit.mjs（2102、2120 两条）；其余是同根因的同类和守卫。
for(const badCode of ['.', 'abcdef.zz']) {
 test(`Sol 十一审 ①: a code refused while the week of four dishes is still being drawn leaves the controls on the settings the week shown was drawn with (${badCode})`, async t=>{
  const hold=heldChecks(),f=await setup({check:hold.check});try{
   const el=await f.mount('en');await soupSwapped(f,el);await drawn(f,el);
   const previous=codeShown(el),before=lines(items(el));
   assert.equal(before.length,20);
   const entered=hold.arm();focus(el,'weekly-template-4').click();await entered;
   assert.equal(by(el,'data-weekly-template','4').attrs['aria-pressed'],'true');
   assert.equal(codeShown(el),previous);assert.deepEqual(lines(items(el)),before);
   typeIn(el,badCode);hold.release();await drawn(f,el);await new Promise(r=>setTimeout(r,15));await f.flush();
   const state={selected:all(el,'data-weekly-template').find(x=>x.attrs['aria-pressed']==='true').attrs['data-weekly-template'],code:codeShown(el),fault:faultOf(el),rows:items(el).length,pending:!!by(el,'data-weekly-verifying'),adoptDisabled:focus(el,'weekly-adopt')?.disabled,writes:[f.teamWrites.length,f.kbWrites.length]};
   const wasShown=lines(items(el));typeIn(el,state.code);await drawn(f,el);
   const differences=wasShown.filter((row,i)=>JSON.stringify(row)!==JSON.stringify(lines(items(el))[i])).length;
   t.diagnostic(JSON.stringify({previous,state,afterCopy:{code:codeShown(el),rows:items(el).length,differences,fault:faultOf(el)}}));
   assert.equal(state.fault,'unreadable');
   assert.equal(state.rows,(Number(state.selected)+1)*5,'settled selection agrees with the visible week');
   assert.deepEqual(lines(items(el)),wasShown,'copying the shown code with the same settings reproduces the week');
  }finally{hold.release();f.cleanup();}
 });
}

test('Sol 十一审 ①: a code refused while the week of a changed setting is under way leaves the week shown as it was, with its settings, and the cook adopts that week',async()=>{
 const hold=heldChecks(),f=await setup({check:hold.check});try{
  const el=await f.mount('en');await soupSwapped(f,el);
  const old=lines(suggested(el)),before=codeShown(el);
  const entered=hold.arm();by(el,'data-weekly-template','4').click();await entered;
  assert.equal(codeShown(el),before);
  typeIn(el,'abcdef.x');
  hold.release();await drawn(f,el);
  assert.deepEqual(lines(suggested(el)),old);
  assert.equal(faultOf(el),'unreadable');
  const adopt=focus(el,'weekly-adopt');assert.ok(adopt&&!adopt.disabled);
  const available=by(el,'data-weekly-template','3').attrs['aria-pressed'];
  adopt.click();await drawn(f,el);
  const observed={available,fixed:f.kbWrites.length,rows:walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,panel:!!panel(el)};
  assert.deepEqual(observed,{available:'true',fixed:19,rows:20,panel:false});
 }finally{hold.release();f.cleanup();}
});

test('Sol 十一审 ②: a code of another seed drawn in between does not take from a lock the point it was made at on the week before the settings changed: the code the lock was made after brings its own week back',async t=>{
 const {f,el}=await swappedSoup();try{
  const locked=soupAt(el,WEDNESDAY);
  by(el,'data-weekly-lock',locked.key).click();await f.flush();
  const original=codeShown(el),positions=lines(items(el)),survives=()=>soupAt(el,WEDNESDAY).key===locked.key&&soupAt(el,WEDNESDAY).source==='locked';
  focus(el,'weekly-template-4').click();await drawn(f,el);
  focus(el,'weekly-template-3').click();await drawn(f,el);
  const newCode=codeShown(el);
  assert.ok(survives());
  typeIn(el,'unrelated-r11');await drawn(f,el);
  assert.equal(faultOf(el),null);assert.equal(codeShown(el),'unrelated-r11');
  assert.ok(survives());
  typeIn(el,original);await drawn(f,el);
  const restored=codeShown(el),fault=faultOf(el),same=JSON.stringify(positions)===JSON.stringify(lines(items(el)));
  t.diagnostic(JSON.stringify({original,newCode,trial:'unrelated-r11',restored,fault,same,lockStillHere:survives(),writes:[f.teamWrites.length,f.kbWrites.length]}));
  assert.deepEqual({restored,fault,same},{restored:original,fault:null,same:true});
 }finally{f.cleanup();}
});

test('Sol 十一审 ② (同类): a settings change made from the week of another seed does not take from a lock the point it was made at before either: under the first settings again, the code the lock was made after brings its own week back',async()=>{
 const {f,el}=await swappedSoup();try{
  const locked=soupAt(el,WEDNESDAY);
  by(el,'data-weekly-lock',locked.key).click();await f.flush();
  const original=codeShown(el),positions=lines(items(el));
  focus(el,'weekly-template-4').click();await drawn(f,el);
  focus(el,'weekly-template-3').click();await drawn(f,el);
  typeIn(el,'unrelated-r11');await drawn(f,el);assert.equal(codeShown(el),'unrelated-r11');
  focus(el,'weekly-template-4').click();await drawn(f,el);
  focus(el,'weekly-template-3').click();await drawn(f,el);
  typeIn(el,original);await drawn(f,el);
  assert.deepEqual({code:codeShown(el),fault:faultOf(el),same:JSON.stringify(positions)===JSON.stringify(lines(items(el)))},{code:original,fault:null,same:true});
 }finally{f.cleanup();}
});

test('Sol 十一审 ③: a day turned off while its week still shows a lock takes the lock out only with the week drawn without that day: adopt pressed meanwhile adopts the week shown, its lock held',async t=>{
 const f=await setup({recipes:dishesAgain(3)});try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const soup=soupAt(el,WEDNESDAY);assert.ok(soup);
  by(el,'data-weekly-lock',soup.key).click();await f.flush();
  focus(el,'weekly-reroll').click();await drawn(f,el);
  const other=soupAt(el,'2026-12-15|lunch');by(el,'data-weekly-swap',other.key).click();await drawn(f,el);
  const before=lines(suggested(el)),locked=soupAt(el,WEDNESDAY);assert.equal(locked.source,'locked');const old=codeShown(el);
  by(el,'data-weekly-day','2026-12-16').click();
  assert.equal(soupAt(el,WEDNESDAY).source,'locked');
  const selected=by(el,'data-weekly-day','2026-12-16').attrs['aria-pressed'],atPress=soupAt(el,WEDNESDAY);assert.equal(atPress.key,locked.key);
  focus(el,'weekly-adopt').click();await drawn(f,el);
  const writes=f.kbWrites.length,rows=walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length;
  // 采用成功后面板会关上：诊断行在面板关着时也要读得出来。
  t.diagnostic(JSON.stringify({atPress:{code:old,visibleWednesday:atPress,dayControl:selected,suggestions:before.length},after:{code:by(el,'data-weekly-seed')?.attrs['data-weekly-seed']??null,wednesday:soupAt(el)??null,dayControl:by(el,'data-weekly-day','2026-12-16')?.attrs['aria-pressed']??null,rows,writes,saveWrites:f.teamWrites.length,panel:!!panel(el)}}));
  assert.deepEqual({writes,rows,panel:!!panel(el)},{writes:before.length,rows:before.length+1,panel:false},'the week shown could still be adopted');
 }finally{f.cleanup();}
});

// 午餐是夹具里唯一的餐次：关掉它就没有餐次可选，一周里没有菜可排、也就不请求核验，所以这条走自然窗口，点完立刻采用。
test('Sol 十一审 ③ (同类): a meal turned off while its week still shows a lock takes the lock out only with the week drawn without that meal: adopt pressed meanwhile adopts the week shown, its lock held',async()=>{
 const f=await setup({recipes:dishesAgain(3)});try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);
  const soup=soupAt(el,WEDNESDAY);assert.ok(soup);
  by(el,'data-weekly-lock',soup.key).click();await f.flush();
  focus(el,'weekly-reroll').click();await drawn(f,el);
  const other=soupAt(el,'2026-12-15|lunch');by(el,'data-weekly-swap',other.key).click();await drawn(f,el);
  const before=lines(suggested(el)),locked=soupAt(el,WEDNESDAY);assert.equal(locked.source,'locked');
  by(el,'data-weekly-meal','lunch').click();
  assert.equal(soupAt(el,WEDNESDAY).source,'locked');
  focus(el,'weekly-adopt').click();await drawn(f,el);
  assert.deepEqual({writes:f.kbWrites.length,rows:walk(el).filter(x=>x.attrs['data-meal-index']!==undefined).length,panel:!!panel(el)},{writes:before.length,rows:before.length+1,panel:false});
 }finally{f.cleanup();}
});

// 关掉一天后的那一周只有已经核对过的版本，页面不请求核验；两次按键之间没有让出，关掉那天的重画来不及落回。
// 编号里要先有一步（这里是一次换一道；没有换掉过菜的换一版只留新种子），改设置才是画完才放上页面；只有种子的编号是当场就改。
test('a day turned off and on again before the week without it is put on the page keeps its locks: the week shown after that still has the lock where the cook made it',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);await drawn(f,el);
  by(el,'data-weekly-swap',soupAt(el,'2026-12-15|lunch').key).click();await f.flush();
  assert.match(codeShown(el),/^[0-9a-f]{6}\.[0-9a-z]{2}$/);
  const soup=soupAt(el,WEDNESDAY);by(el,'data-weekly-lock',soup.key).click();await f.flush();
  assert.equal(soupAt(el,WEDNESDAY).source,'locked');
  by(el,'data-weekly-day','2026-12-16').click();
  assert.ok(by(el,'data-weekly-verifying'),'the week without that day is still being drawn');
  assert.equal(soupAt(el,WEDNESDAY).source,'locked');
  by(el,'data-weekly-day','2026-12-16').click();await drawn(f,el);
  assert.deepEqual({rows:items(el).length,key:soupAt(el,WEDNESDAY)?.key,source:soupAt(el,WEDNESDAY)?.source},{rows:20,key:soup.key,source:'locked'});
 }finally{f.cleanup();}
});

test('a lock of a day turned off goes out with the week drawn without that day: the day turned back on later, the lock does not come back（守卫）',async()=>{
 const f=await setup();try{
  const el=await f.mount('en');await openWeekly(f,el);await generate(f,el);await drawn(f,el);
  const soup=soupAt(el,WEDNESDAY);by(el,'data-weekly-lock',soup.key).click();await f.flush();
  assert.equal(soupAt(el,WEDNESDAY).source,'locked');
  by(el,'data-weekly-day','2026-12-16').click();await drawn(f,el);
  assert.equal(items(el).length,16);
  by(el,'data-weekly-day','2026-12-16').click();await drawn(f,el);
  assert.deepEqual({rows:items(el).length,locked:suggested(el).find(item=>item.key===soup.key&&item.source==='locked')?.key??null},{rows:20,locked:null});
 }finally{f.cleanup();}
});

// Sol's review of 67a6df4 (thread_mxmm4jyvx7ldlqbu, 0001797360609011-000652-54d63061), with Astra's handover
// (verification/2026-12-14/kitchen/10-kitchen-integration/weekly-67a6df4-sol/): 「换一版」 or 「生成建议」 pressed while the
// week of another template was still being drawn was let through on the code before it, and joined another whole draw
// after the code that week was drawn with: 63 figures, 70 with the draw, more than the field takes. Both are judged on the
// code of the week they draw from, when they draw.
// Astra's review of 8460b89 (same thread, her report verification/2026-12-14/kitchen/08-weekly/review-8460b89-astra/): with
// the 24 dishes of Sol's case turned down, the week drawn for three dishes turned only 19 of them down again (the code had
// no room for the twentieth) and put the other five back on the menu before 「恢复」. A changed setting is now made whole or
// not at all.
/**
 * Sol's 45 meals: three weeks of breakfast, lunch and dinner, four dishes and a soup, and `swaps` dishes turned down,
 * each one that the week of three dishes has from its thirty-seventh meal on where it can, so that going back to three
 * dishes writes its swap in four figures. Twenty-four make the code shown 55 figures; going back to three dishes then has
 * room to turn nineteen of them down again (63 figures), so nineteen just fit.
 */
async function fullFour(f,el,swaps=24){
 await openWeekly(f,el);
 focus(el,'weekly-meal-breakfast').click();focus(el,'weekly-meal-dinner').click();await f.flush();await generate(f,el);
 const slots=all(el,'data-weekly-slot').map(node=>node.attrs['data-weekly-slot']);assert.equal(slots.length,45);
 const three=suggested(el),far=new Set(three.filter(item=>slots.indexOf(item.slot)>=36).map(item=>item.key));
 by(el,'data-weekly-template','4').click();await drawn(f,el);
 const early=suggested(el).filter(item=>slots.indexOf(item.slot)<36);
 const move=early.filter(item=>far.has(item.key)),also=early.filter(item=>!far.has(item.key)&&three.some(dish=>dish.key===item.key));
 const targets=[...move,...also].slice(0,swaps);assert.equal(targets.length,swaps);
 for(const target of targets){const button=by(el,'data-weekly-swap',target.key);assert.ok(button&&!button.disabled,target.key);button.click();await drawn(f,el);}
 return {moved:move.length,keys:targets.map(target=>target.key)};
}
const lockedLines=el=>lines(suggested(el).filter(item=>item.source==='locked'));
/** How many dishes the page says are turned down for this preview. */
const turnedDown=el=>Number(el.textContent.match(/(\d+) turned down for this preview/)?.[1]??0);
/** The dishes of `keys` on the week shown: a dish the cook turned down must not be there before 「恢复」. */
const back=(el,keys)=>suggested(el).filter(item=>keys.includes(item.key)).map(item=>item.key);
const PATHS=[['template-only','only the template'],['weekly-reroll','the template and 「换一版」 at once'],['weekly-generate','the template and 「生成建议」 at once']];
const pressedName={'weekly-reroll':'reroll','weekly-generate':'generate'};
for(const [entry,pressed] of PATHS){
 test(`Astra 十二审复验: 24 dishes turned down and ${pressed} pressed while the week of three dishes is being drawn: that week would put back five of them, with no room in the code to turn them down again, so the setting is not changed and the page says so; the week, its four dishes, its lock, its code and the 24 turned-down dishes stay as they were, typed back the code brings them back, and so does the code after 「恢复」, after which three dishes can be chosen; nothing is written`,async t=>{
  const f=await setup({dateRange:{start:'2026-12-14',end:'2027-01-01'},recipes:dishesAgain(10),meals:[]});try{
   const el=await f.mount('en');
   const {keys}=await fullFour(f,el,24);
   const soup=suggested(el).find(item=>item.role==='soup');by(el,'data-weekly-lock',soup.key).click();await f.flush();
   const before=codeShown(el),places=lines(suggested(el)),locks=lockedLines(el);
   assert.equal(before.length,55);assert.equal(turnedDown(el),24);assert.deepEqual(back(el,keys),[]);assert.equal(locks.length,1);
   by(el,'data-weekly-template','3').click();
   assert.equal(codeShown(el),before,'the week of three dishes is still being drawn');
   if(entry!=='template-only'){const button=focus(el,entry);assert.ok(!button.disabled);button.click();}
   await drawn(f,el);
   t.diagnostic(JSON.stringify({entry,code:codeShown(el),turnedDown:turnedDown(el),back:back(el,keys).length,four:by(el,'data-weekly-template','4').attrs['aria-pressed']}));
   assert.deepEqual(back(el,keys),[],'no dish turned down is back before 「恢复」');
   assert.equal(turnedDown(el),24,'all 24 are still turned down');
   assert.equal(by(el,'data-weekly-template','4').attrs['aria-pressed'],'true','the setting is not changed');
   assert.equal(by(el,'data-weekly-template','3').attrs['aria-pressed'],'false');
   assert.equal(codeShown(el),before);assert.deepEqual(lines(suggested(el)),places,'the week as it was');assert.deepEqual(lockedLines(el),locks,'and its lock');
   assert.equal(by(el,'data-weekly-not-changed')?.attrs['data-weekly-not-changed'],pressedName[entry]??'setting','the page says the setting was not changed, and what was not made with it');
   assert.equal(by(el,'data-weekly-not-drawn'),undefined);
   const restore=focus(el,'weekly-restore');assert.ok(restore&&!restore.disabled,'restore is offered');
   // The code shown, typed back as it is.
   typeIn(el,before);await drawn(f,el);
   assert.equal(faultOf(el),null);assert.equal(codeShown(el),before);
   assert.deepEqual(lines(suggested(el)),places);assert.deepEqual(lockedLines(el),locks);assert.deepEqual(back(el,keys),[]);
   assert.equal(by(el,'data-weekly-not-changed'),undefined,'the note goes with the next press');
   // 「恢复」, then the code after it typed back as it is.
   focus(el,'weekly-restore').click();await drawn(f,el);
   const restored=codeShown(el);assert.equal(restored,`${before}R`);
   const placesRestored=lines(suggested(el)),locksRestored=lockedLines(el);
   typeIn(el,restored);await drawn(f,el);
   assert.equal(faultOf(el),null);assert.equal(codeShown(el),restored);
   assert.deepEqual(lines(suggested(el)),placesRestored);assert.deepEqual(lockedLines(el),locksRestored);
   // With nothing turned down, three dishes can be chosen.
   by(el,'data-weekly-template','3').click();await drawn(f,el);
   assert.equal(by(el,'data-weekly-template','3').attrs['aria-pressed'],'true');assert.equal(by(el,'data-weekly-not-changed'),undefined);
   assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0],'the preview writes nothing');
  }finally{f.cleanup();}
 });
 test(`Sol 十二审: 19 dishes turned down and ${pressed} pressed while the week of three dishes is being drawn: that week has just the room to turn all 19 down again (63 figures), so the setting is made${entry==='template-only'?'':', and the press is judged on that code: no room for another whole draw and the restore after it, so it is not made and the page says so'}; the code shown, and the code after 「恢复」, each typed back as they are, bring back every place and lock; nothing is written`,async t=>{
  const f=await setup({dateRange:{start:'2026-12-14',end:'2027-01-01'},recipes:dishesAgain(10),meals:[]});try{
   const el=await f.mount('en');
   const {moved,keys}=await fullFour(f,el,19);assert.ok(moved>=4,`${moved} turned-down dishes go from two figures to four`);
   const before=codeShown(el);assert.equal(before.length,45);assert.equal(turnedDown(el),19);
   if(entry!=='template-only')assert.ok(!focus(el,entry).disabled,'the code shown has room for another whole draw');
   by(el,'data-weekly-template','3').click();
   assert.equal(codeShown(el),before,'the week of three dishes is still being drawn');
   if(entry!=='template-only')focus(el,entry).click();
   await drawn(f,el);
   const code=codeShown(el);
   t.diagnostic(JSON.stringify({entry,before:before.length,after:code.length,code,turnedDown:turnedDown(el)}));
   assert.equal(by(el,'data-weekly-template','3').attrs['aria-pressed'],'true','the changed setting came with its week');
   assert.equal(code.length,63,`${code.length} figures`);assert.ok(!code.includes('~'),'no other whole draw is joined');
   assert.equal(turnedDown(el),19,'all 19 are turned down again');assert.deepEqual(back(el,keys),[],'none is back');
   assert.equal(by(el,'data-weekly-not-changed'),undefined);
   assert.equal(by(el,'data-weekly-not-drawn')?.attrs['data-weekly-not-drawn'],pressedName[entry],entry==='template-only'?'nothing else was pressed':'the page says the press was not made');
   assert.ok(focus(el,'weekly-reroll').disabled&&focus(el,'weekly-generate').disabled,'neither is offered on this code');
   const restore=focus(el,'weekly-restore');assert.ok(restore&&!restore.disabled,'restore is offered');
   // A lock on the week shown; then the code shown, copied and typed back as it is.
   const soup=suggested(el).find(item=>item.role==='soup');by(el,'data-weekly-lock',soup.key).click();await f.flush();
   const places=lines(suggested(el)),locks=lockedLines(el);assert.equal(locks.length,1);
   typeIn(el,code);await drawn(f,el);
   assert.equal(faultOf(el),null);assert.equal(codeShown(el),code);
   assert.deepEqual(lines(suggested(el)),places,'every place as it was');assert.deepEqual(lockedLines(el),locks,'and the lock');
   // 「恢复」, then the code after it typed back as it is.
   focus(el,'weekly-restore').click();await drawn(f,el);
   const restored=codeShown(el);assert.equal(restored,`${code}R`);assert.equal(restored.length,64);
   const placesRestored=lines(suggested(el)),locksRestored=lockedLines(el);
   typeIn(el,restored);await drawn(f,el);
   assert.equal(faultOf(el),null);assert.equal(codeShown(el),restored);
   assert.deepEqual(lines(suggested(el)),placesRestored,'every place after the restore');assert.deepEqual(lockedLines(el),locksRestored,'and the lock');
   assert.ok(!focus(el,'weekly-reroll').disabled&&!focus(el,'weekly-generate').disabled,'with nothing turned down both are offered again');
   assert.equal(by(el,'data-weekly-not-drawn'),undefined,'the note goes with the next press');
   assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0],'the preview writes nothing');
  }finally{f.cleanup();}
 });
}
for(const [entry,name] of [['weekly-reroll','「换一版」'],['weekly-generate','「生成建议」']]){
 test(`Sol 十二审 (对照): with room on the week of three dishes, ${name} pressed while it is still being drawn is made on it: another whole draw joins its code, no dish turned down comes back, and that code typed back as it is brings the week back; nothing is written`,async()=>{
  const f=await setup({dateRange:{start:'2026-12-14',end:'2027-01-01'},recipes:dishesAgain(10),meals:[]});try{
   const el=await f.mount('en');const {keys}=await fullFour(f,el,8);
   const before=codeShown(el);
   by(el,'data-weekly-template','3').click();
   assert.equal(codeShown(el),before,'the week of three dishes is still being drawn');
   focus(el,entry).click();await drawn(f,el);
   const code=codeShown(el);
   assert.match(code,/~[0-9a-f]{6}$/,`another whole draw joined: ${code}`);assert.ok(code.length<=64);
   assert.equal(by(el,'data-weekly-not-drawn'),undefined);assert.equal(by(el,'data-weekly-not-changed'),undefined);
   assert.deepEqual(back(el,keys),[],'no dish turned down comes back');
   const restore=focus(el,'weekly-restore');assert.ok(restore&&!restore.disabled,'restore is offered after it');
   const places=lines(suggested(el));
   typeIn(el,code);await drawn(f,el);
   assert.equal(faultOf(el),null);assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),places);
   assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
  }finally{f.cleanup();}
 });
}

// Astra's review of 82ba9ab (thread_mxmm4jyvx7ldlqbu, 0001797540254301-000066-377b9d89; report and fixtures in
// verification/2026-12-14/kitchen/08-weekly/review-82ba9ab-astra/): five lunches, four dishes and a soup, 「合成荤菜 06」
// turned down on Thursday and then 「合成荤菜 08」 on Monday; going back to three dishes, the redraw passed 06 over as not on
// the week, then drew it into the place it drew again for 08, and 06 was back before 「恢复」. The whole week is now looked
// at again after each dish turned down again. Her four pair cases and her walk over the pairs are kept here under titles
// of their own, so that her fixtures, appended to this file as her scripts append them, still run alone.
const synthMeat=n=>recipeKey(fixture.recipes.find(d=>d.title.zh===`合成荤菜 ${String(n).padStart(2,'0')}`).id);
for(const pair of [[6,8],[8,6],[6],[8]]){
 test(`Astra 十三审复验: five lunches, ${pair.map(n=>`合成荤菜 ${String(n).padStart(2,'0')}`).join(' then ')} turned down on four dishes and a soup, then three dishes: no dish turned down is on the week before 「恢复」, the page turns down again just what the code does (a dish the week of three dishes does not draw takes no step), and the code typed back as it is brings that week back; nothing is written`,async t=>{
  const f=await setup({meals:[]});try{
   const el=await f.mount('en');const keys=pair.map(synthMeat);
   await openWeekly(f,el);await generate(f,el);
   by(el,'data-weekly-template','4').click();await drawn(f,el);
   assert.equal(suggested(el).length,25);assert.deepEqual(back(el,keys).sort(),[...keys].sort(),'each is on the week of four dishes');
   for(const key of keys){const button=by(el,'data-weekly-swap',key);assert.ok(button&&!button.disabled,key);button.click();await drawn(f,el);}
   assert.deepEqual(back(el,keys),[]);assert.equal(turnedDown(el),keys.length);
   const before=codeShown(el);
   by(el,'data-weekly-template','3').click();await drawn(f,el);
   const code=codeShown(el),places=lines(suggested(el));
   t.diagnostic(JSON.stringify({pair,before,code,turnedDown:turnedDown(el),back:back(el,keys)}));
   assert.equal(by(el,'data-weekly-template','3').attrs['aria-pressed'],'true','the setting is made');
   assert.equal(by(el,'data-weekly-not-changed'),undefined);
   assert.deepEqual(back(el,keys),[],'no dish turned down is back before 「恢复」');
   // Five lunches: every swap is two figures, and the week of a changed setting has no 「恢复」 and no other draw yet.
   assert.match(code,/^4a5560(?:\.(?:[0-9a-z]{2})+)?$/);
   assert.equal(turnedDown(el),(code.split('.')[1]??'').length/2,'turned down again: one swap in the code each');
   typeIn(el,code);await drawn(f,el);
   assert.equal(faultOf(el),null);assert.equal(codeShown(el),code);assert.deepEqual(lines(suggested(el)),places);assert.deepEqual(back(el,keys),[]);
   assert.deepEqual([f.teamWrites.length,f.kbWrites.length],[0,0]);
  }finally{f.cleanup();}
 });
}
// Her walk (order.fixture.mjs.txt, the body as she wrote it, the title changed): every pair of a dish only the week of four
// dishes has and one both weeks have, in both orders, each from the week of four dishes drawn again from its seed.
test('Astra 十三审复验 (her walk over the pairs): recheck all previously rejected keys after each replacement during one template change',async t=>{
 const f=await setup({meals:[]});
 try{
  const el=await f.mount('zh');await openWeekly(f,el);await generate(f,el);await drawn(f,el);
  const stamp=()=>suggested(el).map(d=>d.key);
  const three=new Set(stamp()),change=async n=>{by(el,'data-weekly-template',String(n)).click();await drawn(f,el);};
  await change(4);
  const seed=codeShown(el),four=stamp(),initial=lines(suggested(el)),absent=four.filter(x=>!three.has(x)),both=four.filter(x=>three.has(x));
  assert.equal(seed,'4a5560');assert.equal(four.length,25);assert.equal(three.size,20);
  assert.ok(absent.length&&both.length);
  let ran=0;const failures=[];
  for(const a of absent)for(const b of both)for(const pair of [[a,b],[b,a]]){
    if(ran){
      await change(4);
      typeIn(el,seed);await drawn(f,el);
      assert.equal(faultOf(el),null);assert.deepEqual(lines(suggested(el)),initial);
    }
    for(const key of pair){
      const swap=by(el,'data-weekly-swap',key);assert.ok(swap&&!swap.disabled);
      swap.click();await drawn(f,el);
    }
    assert.ok(pair.every(k=>!stamp().includes(k)));
    const before=codeShown(el);
    await change(3);
    assert.equal(by(el,'data-weekly-template','3').attrs['aria-pressed'],'true');
    const back=stamp().filter(k=>pair.includes(k));
    if(back.length)failures.push({pair,before,after:codeShown(el),back});
    ran++;
  }
  const writes=[f.teamWrites.length,f.kbWrites.length];
  t.diagnostic(JSON.stringify({seed,absent:absent.length,shared:both.length,ran,writes,failures}));
  assert.equal(ran,absent.length*both.length*2);assert.deepEqual(writes,[0,0]);assert.equal(failures.length,0,'returned dish in the newly displayed menu');
 }finally{f.cleanup();}
});

// Astra's review of 7fc818b, P2 (thread_mxrzrludvw4ebupe, verification/2026-12-14/kitchen/10-kitchen-integration/astra-7fc818b/README.md):
// in English and Ukrainian the panel showed 05's recorded titles and the catalog's recorded names, unmarked, while the plan
// above it showed translations. A suggestion is named by the machine title of exactly its version; a planned dish by its
// same-version name (06). Anything else is shown as recorded and marked. Display only: keys, versions and the draw stay.
test('in English and Ukrainian the weekly panel names a suggestion by the machine title of exactly its version and a planned dish by its same-version name; anything else is shown as recorded and marked',async()=>{
 const tag=r=>r.id.slice(-6),HAN=/\p{Script=Han}/u;
 // Recorded titles in Chinese only, as 05 lists them; the KB's machine titles beside the listed version, one recipe listed at another.
 const served=other=>fixture.recipes.map(r=>({...r,title:{zh:r.title.zh},machine:{en:`Machine dish ${tag(r)}`,uk:`Машинна страва ${tag(r)}`},...(r.id===other?{listedVersion:r.version+1}:{})}));
 const packs=(ref,dish)=>({en:`Fixed dish ${dish.provenance.recipeId.slice(-6)}`,uk:`Зафіксована страва ${dish.provenance.recipeId.slice(-6)}`});
 const nameIn=row=>walk(row).find(x=>x.attrs.class==='tm-weekly-name').children[0];
 const marked=n=>walk(n).filter(x=>x.attrs['data-untranslated']!==undefined);
 for(const lang of ['en','uk']){
  const machine=r=>lang==='en'?`Machine dish ${tag(r)}`:`Машинна страва ${tag(r)}`,fixed=lang==='en'?`Fixed dish ${tag(MEAT05)}`:`Зафіксована страва ${tag(MEAT05)}`;
  let first,keys;
  {const f=await setup({recipes:served(),packs});try{
   const el=await f.mount(lang);await openWeekly(f,el);await generate(f,el);
   const rows=all(el,'data-weekly-key');keys=rows.map(row=>row.attrs['data-weekly-key']);
   assert.equal(rows.length,20,lang);
   for(const row of rows){
    const key=row.attrs['data-weekly-key'],r=f.recipes.find(x=>recipeKey(x.id)===key),existing=row.attrs['data-weekly-source']==='existing';
    assert.equal(nameIn(row).textContent,existing?fixed:machine(r),`${lang}: ${key}`);
    const lock=by(row,'data-weekly-lock',key);
    if(lock)assert.ok(lock.attrs['aria-label'].endsWith(`: ${machine(r)}`),`${lang}: the lock says which dish (${lock.attrs['aria-label']})`);
   }
   const excluded=all(el,'data-weekly-reason');
   assert.ok(excluded.length>0&&excluded.every(li=>!HAN.test(li.textContent)),`${lang}: dishes not used are named too: ${excluded.map(li=>li.textContent).join(' | ')}`);
   assert.deepEqual(marked(panel(el)).map(x=>x.textContent),[],`${lang}: nothing is marked when every name has its translation`);
   first=rows.find(row=>row.attrs['data-weekly-source']==='suggested').attrs['data-weekly-key'];
  }finally{f.cleanup();}}
  // The same week, with the first suggestion's recipe listed at another version than 05's, and no pack for Monday's dish.
  {const other=fixture.recipes.find(r=>recipeKey(r.id)===first),f=await setup({recipes:served(other.id)});try{
   const el=await f.mount(lang);await openWeekly(f,el);await generate(f,el);
   assert.deepEqual(all(el,'data-weekly-key').map(row=>row.attrs['data-weekly-key']),keys,`${lang}: the same week is drawn`);
   const name=nameIn(by(el,'data-weekly-key',first));
   assert.deepEqual([name.textContent,name.attrs['data-untranslated'],name.attrs.lang],[other.title.zh,'','zh-Hans'],`${lang}: a machine title of another version is not used`);
   const monday=nameIn(by(el,'data-weekly-source','existing'));
   assert.deepEqual([monday.textContent,monday.attrs['data-untranslated'],monday.attrs.lang],[MEAT05.title.zh,'','zh-Hans'],`${lang}: a planned dish without its same-version name`);
   assert.deepEqual(marked(panel(el)).map(x=>x.textContent).sort(),[MEAT05.title.zh,other.title.zh].sort(),`${lang}: only those two are marked`);
  }finally{f.cleanup();}}
 }
});

test('a lock conflict names the dish inside its sentence by the same title as its row, in a node of its own',async()=>{
 // The sentence is built around the name; the name is its own node, so it can carry a mark when it is still recorded Chinese.
 const tag=r=>r.id.slice(-6);
 const recipes=fixture.recipes.map(r=>({...(r.id===MEAT05.id?{...r,version:3}:r),title:{zh:r.title.zh},machine:{en:`Machine dish ${tag(r)}`,uk:`Машинна страва ${tag(r)}`}}));
 const f=await setup({recipes});try{
  const el=await f.mount('en');
  await openWeekly(f,el);await generate(f,el);
  const target=suggested(el).find(item=>item.slot==='2026-12-17|lunch'&&item.role==='vegetable');
  by(el,'data-weekly-lock',target.key).click();await f.flush();
  const id=target.key.slice('recipe:'.length);
  const select=focus(el,'dish-0');select.value=dishRefOf(id,1);select.dispatch('change');await f.flush();
  const sentence=by(el,'data-weekly-conflict','lock-repeat')?.children[0];
  assert.ok(sentence,'the lock conflict is shown');
  assert.match(sentence.textContent,new RegExp(`^Locked “Machine dish ${tag({id})}” is already planned on .+; it was not added again\\.$`));
  assert.deepEqual(sentence.children.filter(x=>x.tagName==='SPAN').map(x=>x.textContent),[`Machine dish ${tag({id})}`]);
  assert.equal(walk(sentence).some(x=>x.attrs['data-untranslated']!==undefined),false);
 }finally{f.cleanup();}
});
