// 05 → 08 on real code end to end: the production plan page (plan.ts, with the weekly panel it loads) talks to the real
// Worker (packages/worker/dist, menu repository faked as in the Worker tests), which talks to 05's real knowledge base at
// 5b0308a, 05's reviewed commit merged here. Checked: what the page sent, what the Worker fixed and what the plan saved.
// Adding a dish from the inbox: sources, candidates and their classification go through 05's own favorites and batch
// flows (services/knowledge-base/tests/api/kitchen-transfer.test.mjs), for the chef and for the Mac purchase account
// allowed to transfer (the Worker's local-team extension). v1 is saved and v2 classified in the same transaction; the
// first answer is lost; the recipe is edited to v3; the retry with the same request still fixes v2. A candidate
// superseded before its first save is refused and nothing is added.
// The weekly suggestion: dishes judged through 05's batches as 05's engineering tests send them; every placed version is
// checked read-only on the Worker; a standard ingredient renamed between the preview and adopting is refused before
// anything is written, and the week checked again adopts and saves.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test,after} from 'node:test';
const here=dirname(fileURLToPath(import.meta.url)),root=join(here,'../../..'),kb=join(root,'services/knowledge-base');
const require=createRequire(import.meta.url),vr=createRequire(require.resolve('vite/package.json')),esbuild=await import(pathToFileURL(vr.resolve('esbuild')));
const worker=(await import(pathToFileURL(join(root,'packages/worker/dist/index.js')))).default;
const {GitHubClient}=await import(pathToFileURL(join(root,'packages/worker/dist/github.js')));
const {collectIngredientReferences,createShoppingList}=await import(pathToFileURL(join(root,'packages/core/dist/index.js')));
const {replayCase,placeFor,groupsFor}=await import(pathToFileURL(join(here,'helpers/replay-05-record.mjs')));
const kitchenInput=await import(pathToFileURL(join(kb,'apps/api/kitchen-input.mjs')));
// 05's counterexample record (fixtures/05-counterexamples-replay.json); read before any test registers.
const counterexamples=JSON.parse(await readFile(join(here,'fixtures/05-counterexamples-replay.json'),'utf8'));
const {FakeRepo,makeEnv,makeFetch,TOKENS,REPO,API}=await import(pathToFileURL(join(root,'packages/worker/test/helpers.mjs')));
const {buildApp}=await import(pathToFileURL(join(kb,'apps/api/app.mjs')));
const {rowFingerprint}=await import(pathToFileURL(join(kb,'apps/api/kitchen-locator.mjs')));
const dir=await mkdtemp(join(tmpdir(),'plan-add-joint-'));after(()=>rm(dir,{recursive:true,force:true}));
const entry=join(here,'../src/pages/admin/plan.ts'),bundle=await esbuild.build({stdin:{contents:(await readFile(entry,'utf8'))+`
export {createTeamMealsApi} from ${JSON.stringify(join(here,'../src/api/team-meals.ts'))};
export {createKnowledgeApi} from ${JSON.stringify(join(here,'../src/api/knowledge.ts'))};
export {inspectReloadSafety,createPageReloadCoverage} from ${JSON.stringify(join(here,'../src/view-models/reload-safety.ts'))};
export {render as renderImport} from ${JSON.stringify(join(here,'../src/pages/admin/import.ts'))};`,
 resolveDir:dirname(entry),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
const file=join(dir,'page.mjs');await writeFile(file,bundle.outputFiles[0].text);
// 05's official replay record (05's job and the local model on 05's synthetic recipes); read before any test registers.
const samples=JSON.parse(await readFile(join(kb,'tests/fixtures/kitchen-catalog/eligibility-samples.json'),'utf8'));

class Element{
 constructor(tag='',text=''){this.tagName=tag.toUpperCase();this.text=text;this.children=[];this.attrs={};this.listeners={};this.style={};this.value='';this.disabled=false;this.validity={badInput:false};this.parentNode=null;this.classList={add:x=>this.setAttribute('class',`${this.attrs.class??''} ${x}`),remove:x=>this.setAttribute('class',(this.attrs.class??'').split(' ').filter(c=>c!==x).join(' '))};}
 setAttribute(k,v){this.attrs[k]=String(v);if(k==='value')this.value=String(v);if(k==='disabled')this.disabled=true;}getAttribute(k){return this.attrs[k]??null;}removeAttribute(k){delete this.attrs[k];if(k==='disabled')this.disabled=false;}
 get dataset(){return Object.fromEntries(Object.entries(this.attrs).filter(([k])=>k.startsWith('data-')).map(([k,v])=>[k.slice(5),v]));}
 appendChild(c){c.parentNode?.children&&c.parentNode!==this&&(c.parentNode.children=c.parentNode.children.filter(x=>x!==c));c.parentNode=this;this.children.push(c);if(this.tagName==='SELECT'&&c.tagName==='OPTION'&&(this.children.length===1||c.attrs.selected!==undefined))this.value=c.attrs.value??'';return c;}
 append(...cs){cs.forEach(c=>c!==null&&c!==undefined&&c!==false&&this.appendChild(typeof c==='string'?new Element('',c):c));}replaceChildren(...cs){this.children.forEach(c=>c.parentNode=null);this.children=[];this.text='';this.append(...cs);}
 remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(c=>c!==this);this.parentNode=null;}
 insertBefore(c,b){c.parentNode?.children&&c.parentNode!==this&&(c.parentNode.children=c.parentNode.children.filter(x=>x!==c));c.parentNode=this;this.children=this.children.filter(x=>x!==c);const i=this.children.indexOf(b);this.children.splice(i<0?this.children.length:i,0,c);return c;}
 prepend(c){return this.insertBefore(typeof c==='string'?new Element('',c):c,this.children[0]);}scrollIntoView(){}get childElementCount(){return this.children.filter(c=>c.tagName).length;}
 get firstChild(){return this.children[0]??null;}get isConnected(){return this.tagName==='BODY'||!!this.parentNode?.isConnected;}get textContent(){return this.text+this.children.map(c=>c.textContent).join('');}set textContent(s){this.replaceChildren();this.text=String(s);}
 addEventListener(t,f){(this.listeners[t]??=[]).push(f);}dispatch(t){if(t==='click'&&this.disabled)return;for(const fn of this.listeners[t]??[])fn({target:this,preventDefault(){}});}click(){this.dispatch('click');}focus(options){document.activeElement=this;document.focusOptions=options;}
 querySelector(s){return this.querySelectorAll(s)[0]??null;}querySelectorAll(s){return walk(this).slice(1).filter(el=>{const m=s.match(/^\[([^=]+)="([^"]+)"\]$/);return m?el.attrs[m[1]]===m[2]:s.startsWith('.')?(el.attrs.class??'').split(' ').includes(s.slice(1)):el.tagName===s.toUpperCase();});}
}
const walk=n=>[n,...n.children.flatMap(walk)],cls=(n,c)=>walk(n).filter(x=>(x.attrs.class??'').split(' ').includes(c)),focus=(n,key)=>walk(n).find(x=>x.attrs['data-focus']===key),tick=()=>new Promise(r=>setImmediate(r));
const rows=el=>walk(el).filter(x=>x.attrs['data-meal-index']!==undefined),save=el=>cls(el,'tm-actions')[0].querySelector('button');
// The same dish can be present on two dates. Its slot is identified by the group heading.
function soleMealRow(el,date,meal){
 const group=cls(el,'tm-plan-group').find(section=>section.attrs['aria-labelledby']===`meal-${date}-${meal}`);
 assert.ok(group,`expected a group for ${date} ${meal}`);
 const found=rows(group);
 assert.equal(found.length,1,`expected one dish for ${date} ${meal}`);
 return found[0];
}
const addForm=el=>cls(el,'tm-add-form')[0],addButton=el=>addForm(el).children.find(x=>x.tagName==='BUTTON'),notes=el=>cls(el,'tm-plan-add-notes')[0];
const input=(el,key,value,type='input')=>{const node=focus(el,key);node.value=value;node.dispatch(type);};
const press=button=>{if(button.disabled||!button.isConnected)return;let form=button.parentNode;while(form&&form.tagName!=='FORM')form=form.parentNode;form?.dispatch('submit');};
const PLAN='week-2026-51',dishRefOf=(id,version)=>`kb-${id.replaceAll('-','')}-v${version}`;
const GENERATOR={name:'kitchen-classify',version:'1',model:'engineering-fixture',instructions:'0'.repeat(64)};
const row=(zh,preparation)=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'},...(preparation?{preparation:{zh:preparation}}:{})});
const beef=title=>({title:{zh:title},ingredients:[row('牛里脊','切丝'),row('白胡椒粉')],steps:[{id:randomUUID(),text:{zh:'牛里脊切丝，加白胡椒粉炒熟。'}}]});
let serial=0;

/** 05's knowledge base in process: 05's own helpers to make sources and candidates, and the Worker's knowledge-base fetch. */
async function knowledgeBase(t){
 const dataDir=await mkdtemp(join(tmpdir(),'kb-add-joint-'));let app=await buildApp({dataDir});
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const call=async(method,path,payload,headers={})=>{const response=await app.inject({method,url:`/api/v1${path}`,
  headers:{host:'127.0.0.1:4390',...(method==='GET'?{}:{'x-kb-client':'agent','idempotency-key':randomUUID()}),...headers},...(payload===undefined?{}:{payload})});
  assert.ok(response.statusCode<300,`${method} ${path} ${response.statusCode} ${response.body}`);return response.json();};
 const propose=async(item,recipe)=>{const words=recipe.steps.map(s=>s.text.zh).join(''),quote={locator:'正文',quote:words};
  const capture=await call('POST',`/favorites/items/${item.id}/captures`,{method:'manual_post',status:'ready',evidence:{sourceUrl:item.url,text:words,segments:[{kind:'post_text',locator:'正文',text:words}]}});
  return call('POST',`/favorites/items/${item.id}/candidates`,{captureId:capture.id,recipe,fieldEvidence:{title:quote,ingredients:recipe.ingredients.map(()=>quote),steps:recipe.steps.map(()=>quote)},imageCandidates:[]});};
 const source=async(contentId,recipe)=>{
  await call('POST','/favorites/import/apply',{folder:'吃的',claimedCount:1,rows:[{index:'1',folder:'吃的',kind:'note',content_id:contentId,url:`https://www.douyin.com/note/${contentId}`,author:'工程夹具',card_alt:'菜',display_text:'菜'}]});
  const item=(await call('GET','/favorites/items')).items.find(x=>x.contentId===contentId);
  return {item,candidate:await propose(item,recipe)};};
 // 05's job classifies the rows of the exact candidate version a person sees, so its first save also writes v2.
 const classify=c=>call('POST','/kitchen/batches',{batchVersion:'1',generator:GENERATOR,items:[{subject:{kind:'candidate',candidateId:c.id,digest:c.digest},
  rows:c.recipe.ingredients.map((r,i)=>({rowId:r.id,fingerprint:rowFingerprint(c.recipe,r),role:i===0?'main':'seasoning',roleBasis:'按本菜用途',identity:{status:'undetermined',reason:'工程夹具不判身份'}}))}]});
 const fetch=async(input,init={})=>{
  const request=input instanceof Request?input:new Request(String(input),{method:init.method??'GET',headers:init.headers,...(init.body==null?{}:{body:init.body})});
  const u=new URL(request.url),body=request.method==='GET'||request.method==='HEAD'?undefined:Buffer.from(await request.arrayBuffer());
  const response=await app.inject({method:request.method,url:u.pathname+u.search,headers:{...Object.fromEntries(request.headers),host:'127.0.0.1:4390'},...(body&&body.length?{payload:body}:{})});
  const headers=new Headers();for(const [k,v] of Object.entries(response.headers))if(v!==undefined&&!['content-length','transfer-encoding','connection'].includes(k))headers.set(k,Array.isArray(v)?v.join(', '):String(v));
  return new Response([204,304].includes(response.statusCode)?null:response.rawPayload,{status:response.statusCode,headers});};
 // One answer per dish with roles and animal sources per row, sent as 05's engineering tests send it
 // (tests/api/kitchen-eligibility.test.mjs). The job may write a new version with the roles; the latest is returned.
 const judge=async(detail,dish,rows,generator=GENERATOR)=>{
  let view,cursor=null;
  do{const page=await call('GET',`/kitchen/subjects?scope=all&limit=50${cursor?`&cursor=${cursor}`:''}`);view=page.items.find(s=>s.subject.recipeId===detail.id);cursor=page.nextCursor;}while(!view&&cursor);
  await call('POST','/kitchen/batches',{batchVersion:'1',generator,items:[{subject:view.subject,dish:{fingerprint:view.dish.fingerprint,basis:'按同版菜名、用料、用途、预处理和步骤判断',...dish},
   rows:view.rows.map(r=>({rowId:r.rowId,fingerprint:r.fingerprint,roleBasis:'按本菜用途',identity:{status:'undetermined',reason:'本测试不判身份'},...rows[r.name.zh]}))}]});
  return call('GET',`/recipes/${detail.id}`);
 };
 // An upgrade (05's record restarts the base on the same data), and where its data lives for history the older job wrote.
 return {call,source,propose,classify,judge,fetch,reopen:async()=>{await app.close();app=await buildApp({dataDir});},dbPath:()=>app.kbConfig.dbPath};
}

/** The plan page as `role`, over the real Worker and 05's knowledge base. `lose` drops one answer after the Worker handled it. */
async function planPage(t,role,k){
 const repo=new FakeRepo();
 // One dish that lives only in the menu repository (no knowledge source), next to the ones fixed from the knowledge base.
 repo.commit({'data/techniques.json':'[]','data/dishes/tomato-egg-stir-fry.json':JSON.stringify({schemaVersion:'3',name:{zh:'番茄炒蛋',en:'Tomato and egg'}}),
  [`data/menu-plans/${PLAN}.json`]:JSON.stringify({schemaVersion:'3',name:{zh:'第 51 周'},dateRange:{start:'2026-12-14',end:'2026-12-20'},meals:[]}),
  'data/menu-plans/week-2026-52.json':JSON.stringify({schemaVersion:'3',name:{zh:'第 52 周'},dateRange:{start:'2026-12-21',end:'2026-12-27'},meals:[]})});
 // The Mac binding: the local repository enables the purchase account's local-team extension; it is the same fake repository.
 const local=new GitHubClient({repo:REPO,branch:'main',apiBase:API,token:'pat-not-a-real-token',fetch:makeFetch(repo)});
 const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:k.fetch,LOCAL_REPOSITORY:local});
 const sent=[],reads=[],answers=[];let lose=null,drop=null,before=null,held=null,inflight=0;
 const transport=async(url,init={})=>{
  inflight++;try{
   const u=new URL(String(url)),method=init.method??'GET';
   if(method!=='GET')sent.push({path:u.pathname,key:new Headers(init.headers).get('Idempotency-Key'),body:init.body?JSON.parse(init.body):undefined});
   else reads.push(u.pathname+u.search);
   // Lost on the way out: the Worker never sees it.
   if(drop?.(u,method,init)){drop=null;throw new TypeError('Failed to fetch');}
   // Held on the way out (the Worker has not seen it) until released, then lost; not counted as in flight meanwhile.
   if(held?.match(u,method,init)){const h=held;held=null;inflight--;try{await h.gate;}finally{inflight++;}throw new TypeError('Failed to fetch');}
   // Something happens elsewhere just before this request reaches the Worker (one shot, once it acted).
   if(before&&await before(u,method,init))before=null;
   const response=await worker.fetch(new Request(`https://worker.example${u.pathname}${u.search}`,{method,headers:init.headers,...(init.body==null?{}:{body:init.body})}),env);
   if(u.pathname.startsWith('/knowledge-materializations/'))answers.push({method,path:u.pathname,status:response.status,body:await response.clone().json().catch(()=>null)});
   if(lose?.(u,method)){lose=null;throw new TypeError('Failed to fetch');}
   return response;
  }finally{inflight--;}
 };
 globalThis.HTMLElement=Element;globalThis.MutationObserver=class{observe(){}disconnect(){}};const timers=new Set();t.after(()=>{for(const id of timers)clearTimeout(id);});
 globalThis.window={addEventListener(){},removeEventListener(){},confirm:()=>true,setTimeout(fn,ms){const id=setTimeout(()=>{timers.delete(id);fn();},ms);timers.add(id);return id;},clearTimeout(id){timers.delete(id);clearTimeout(id);}};globalThis.location={hash:`#/admin/plan/${PLAN}`};
 globalThis.document={body:new Element('body'),createElement:t=>new Element(t),createTextNode:t=>new Element('',t),activeElement:null};
 const storage=new Map();globalThis.localStorage=globalThis.sessionStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const page=await import(`${pathToFileURL(file)}?case=${++serial}`);
 const api=page.createTeamMealsApi('https://plan-add-joint.invalid',{mode:'mock',token:()=>TOKENS[role],identity:()=>1,fetch:transport});
 const knowledge=page.createKnowledgeApi({base:'https://plan-add-joint.invalid',token:()=>TOKENS[role],session:()=>1,fetch:transport});
 const render=page.createPlanRenderer(api,()=>knowledge);
 t.after(()=>{api.dispose();document.body.replaceChildren();});
 // Until every request the page started has its answer, and the page has drawn it.
 const flush=async()=>{let quiet=0;for(let i=0;i<20000&&quiet<40;i++){await tick();quiet=inflight===0?quiet+1:0;}};
 const coverage=page.createPageReloadCoverage();
 const mount=async(planId=PLAN)=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);globalThis.location.hash=`#/admin/plan/${planId}`;
  await render(el,{lang:'en',planId,route:'admin',rest:planId,setReloadCoverage:coverage.beginRender('admin',`plan/${planId}`)},planId);await flush();return el;};
 // The production import page: paste, parse, import; it hands the rows to the plan page like a cook's import.
 const importRows=async(text,planId=PLAN)=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);globalThis.location.hash=`#/admin/plan/${planId}/import`;
  await page.renderImport(el,{lang:'zh',route:'admin',rest:planId,planId,setReloadCoverage:coverage.beginRender('admin',`plan/${planId}/import`)},planId,api);await flush();
  const area=cls(el,'adm-import-ta')[0];area.value=text;area.dispatch('input');cls(el,'adm-import-parse')[0].click();await flush();
  const submit=cls(el,'adm-import-submit')[0];assert.ok(submit&&!submit.disabled,`import ready: ${el.textContent.slice(0,300)}`);submit.click();await flush();return el;};
 return {repo,env,sent,reads,answers,mount,importRows,flush,lose(fn){lose=fn;},drop(fn){drop=fn;},before(fn){before=fn;},hold(match){let open;const gate=new Promise(ok=>open=ok);held={match,gate};return ()=>open();},page,json:path=>JSON.parse(repo.fileText(path)),has:path=>repo.fileText(path)!==undefined&&repo.fileText(path)!==null,
  // Another page or account acting on the same Worker.
  worker:(method,path,body,role='chef')=>worker.fetch(new Request(`https://worker.example${path}`,{method,headers:{Authorization:`Bearer ${TOKENS[role]}`,'Content-Type':'application/json','Idempotency-Key':randomUUID()},...(body?{body:JSON.stringify(body)}:{})}),env)};
}

for(const role of ['chef','buyer']){
 test(`${role}: an inbox candidate saved as v1 and classified as v2 is fixed at v2; after a lost answer and an edit to v3 the retry still fixes v2 and the plan saves it`,async t=>{
  const k=await knowledgeBase(t);
  const {candidate}=await k.source('7000000000000000301',beef('工程夹具·胡椒牛肉'));
  await k.classify(candidate);
  const f=await planPage(t,role,k),el=await f.mount();
  assert.equal(rows(el).length,0);
  input(el,'add-date','2026-12-14');input(el,'add-dish',`candidate:${candidate.id}`,'change');
  f.lose((u,method)=>method==='POST'&&u.pathname.endsWith('/review'));
  press(addButton(el));await f.flush();
  assert.equal(rows(el).length,0,'nothing is added while the save is unconfirmed');
  assert.match(notes(el).textContent,/not confirmed/);
  t.diagnostic(`${role} unconfirmed: ${notes(el).textContent}`);
  // The save did happen: v1 as saved, v2 written in the same transaction. Someone edits the recipe to v3 meanwhile.
  const receipt=await k.call('GET',`/favorites/candidates/${candidate.id}`);
  assert.deepEqual([receipt.recipeVersion,receipt.effectiveRecipeVersion,receipt.digest],[1,2,candidate.digest]);
  const v2=await k.call('GET',`/recipes/${receipt.recipeId}`);
  await k.call('PUT',`/recipes/${receipt.recipeId}`,{...v2.recipe,title:{zh:'工程夹具·胡椒牛肉（改）'}},{'x-kb-client':'web','if-match':`"v${v2.version}"`});
  assert.equal((await k.call('GET',`/recipes/${receipt.recipeId}`)).version,3);
  press(addButton(el));await f.flush();
  const [first,retry,fix]=f.sent;
  assert.equal(first.path,`/knowledge/favorites/candidates/${candidate.id}/review`);
  assert.equal(first.body.digest,candidate.digest,'the save names the candidate version the cook saw');
  assert.deepEqual([retry.path,retry.key,retry.body],[first.path,first.key,first.body],'the retry is the same request');
  assert.deepEqual([fix.path,fix.body],[`/knowledge-materializations/recipes/${receipt.recipeId}`,{recipeVersion:2}],'the effective version, not v1 and not the latest v3');
  assert.equal(f.sent.length,3);
  assert.equal(rows(el).length,1);
  save(el).click();await f.flush();
  const dishRef=dishRefOf(receipt.recipeId,2);
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals,[{date:'2026-12-14',mealType:'lunch',dishRef,plannedServings:1}],'the plan saves the v2 dish with one planned serving');
  const dish=f.json(`data/dishes/${dishRef}.json`);
  assert.deepEqual([dish.provenance.source,dish.provenance.recipeId,dish.provenance.recipeVersion],['knowledge',receipt.recipeId,2]);
  assert.deepEqual(dish.components.map(c=>c.originalPreparation??null),[{zh:'切丝'},null],'each row keeps its own cut');
  // The candidate route without a version, as the inbox calls it: 05's effective version, already fixed, so unchanged.
  const inbox=await worker.fetch(new Request(`https://worker.example/knowledge-materializations/${candidate.id}`,{method:'POST',
   headers:{Authorization:`Bearer ${TOKENS[role]}`,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:'{}'}),f.env);
  const answer=await inbox.json();
  assert.equal(inbox.status,200,JSON.stringify(answer));
  assert.deepEqual([answer.dishRef,answer.recipeVersion,answer.unchanged],[dishRef,2,true]);
 });

 test(`${role}: a candidate superseded before its first save is refused by 05; nothing is fixed or added`,async t=>{
  const k=await knowledgeBase(t);
  const {item,candidate}=await k.source('7000000000000000302',beef('工程夹具·黑椒牛柳'));
  const f=await planPage(t,role,k),el=await f.mount();
  // The cook sees this candidate; a newer one for the same source arrives before the cook adds it.
  await k.propose(item,beef('工程夹具·黑椒牛柳（新版）'));
  input(el,'add-date','2026-12-15');input(el,'add-dish',`candidate:${candidate.id}`,'change');
  press(addButton(el));await f.flush();
  assert.deepEqual(f.sent.map(w=>w.path),[`/knowledge/favorites/candidates/${candidate.id}/review`],'no fix after the refusal');
  assert.equal(f.sent[0].body.digest,candidate.digest);
  assert.equal(rows(el).length,0,'nothing added');
  assert.ok(notes(el).textContent.length>0,'the refusal is shown beside Add');
  t.diagnostic(`${role} refused: ${notes(el).textContent}`);
  assert.notEqual((await k.call('GET',`/favorites/candidates/${candidate.id}`)).status,'approved','05 did not save it');
  const newer=(await k.call('GET','/favorites/items')).items.find(x=>x.id===item.id).candidateSummary.candidateId;
  assert.notEqual(newer,candidate.id);
  assert.equal(focus(el,'add-dish').value,`candidate:${newer}`,'the list was read again and the newer candidate is selected in place');
  assert.equal(f.repo.fileText(`data/menu-plans/${PLAN}.json`)!==undefined,true);
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals,[]);
 });
}

const attr=(el,name,value)=>walk(el).find(x=>value===undefined?x.attrs[name]!==undefined:x.attrs[name]===value);
const weeklyItems=el=>walk(el).filter(x=>x.attrs['data-weekly-key']!==undefined).map(x=>{let n=x;while(n&&n.attrs?.['data-weekly-slot']===undefined)n=n.parentNode;
 return {key:x.attrs['data-weekly-key'],role:x.attrs['data-weekly-item'],source:x.attrs['data-weekly-source'],slot:n?.attrs?.['data-weekly-slot']};});

/**
 * Four dishes judged through 05's batches as 05's engineering tests send them (tests/api/kitchen-eligibility.test.mjs);
 * the beef row is bound to a standard ingredient, so the beef's fixed snapshot depends on that ingredient's revision.
 */
async function weeklyKitchen(k){
 const shank=await k.call('POST','/ingredients',{name:{zh:'牛腱'}},{'x-kb-client':'web'});
 const r=(zh,extra={})=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'},...extra}),step=zh=>({id:randomUUID(),text:{zh}});
 const saveRecipe=recipe=>k.call('POST','/recipes',recipe,{'x-kb-client':'web'});
 const made={
  beef:await saveRecipe({title:{zh:'工程夹具·韭菜土豆拌牛肉'},ingredients:[r('牛腱',{ingredientId:shank.id,preparation:{zh:'卤熟切片'}}),r('土豆'),r('韭菜')],steps:[step('牛腱卤熟切片，与韭菜土豆拌匀。')]}),
  cucumber:await saveRecipe({title:{zh:'工程夹具·凉拌黄瓜'},ingredients:[r('黄瓜'),r('蒜')],steps:[step('黄瓜拍碎，加蒜拌匀。')]}),
  spinach:await saveRecipe({title:{zh:'工程夹具·虾皮拌菠菜'},ingredients:[r('菠菜'),r('虾皮')],steps:[step('菠菜焯水，加虾皮拌匀。')]}),
  soup:await saveRecipe({title:{zh:'工程夹具·番茄蛋花汤'},ingredients:[r('番茄'),r('鸡蛋')],steps:[step('番茄煮开，淋入蛋液。')]}),
 };
 const none={role:'main',animal:'none'};
 const judged={
  beef:await k.judge(made.beef,{course:'side',composition:'meat',standalone:true,containsAnimalIngredients:true,animalBasis:'牛腱为主料'},{牛腱:{role:'main',animal:'flesh'},土豆:none,韭菜:none}),
  cucumber:await k.judge(made.cucumber,{course:'side',composition:'vegetable',standalone:true,containsAnimalIngredients:false,animalBasis:'用料与步骤均无动物配料'},{黄瓜:none,蒜:{role:'seasoning',animal:'none'}}),
  spinach:await k.judge(made.spinach,{course:'side',composition:'mixed',standalone:true,containsAnimalIngredients:true,animalBasis:'虾皮'},{菠菜:none,虾皮:{role:'seasoning',animal:'flesh'}}),
  soup:await k.judge(made.soup,{course:'soup',composition:'mixed',standalone:true,containsAnimalIngredients:true,animalBasis:'鸡蛋'},{番茄:none,鸡蛋:{role:'main',animal:'other'}}),
 };
 return {shank,made,judged};
}
/** The weekly panel for Monday lunch only, generated. */
async function mondayWeek(f,el){
 attr(el,'data-focus','weekly-open').click();await f.flush();
 for(const day of ['2026-12-15','2026-12-16','2026-12-17','2026-12-18'])attr(el,'data-weekly-day',day).click();
 await f.flush();
 attr(el,'data-focus','weekly-generate').click();await f.flush();
}

test('chef: the weekly preview checks each placed version on the Worker; a standard ingredient renamed before adopting is refused before anything is written; checked again, the week adopts and saves',async t=>{
 const k=await knowledgeBase(t);
 const {shank,made,judged}=await weeklyKitchen(k);
 const f=await planPage(t,'chef',k),el=await f.mount();
 await mondayWeek(f,el);
 const key=name=>`recipe:${made[name].id}`,monday=weeklyItems(el).filter(item=>item.slot==='2026-12-14|lunch');
 assert.deepEqual(Object.fromEntries(monday.map(item=>[item.key,item.role])),{[key('beef')]:'meat',[key('cucumber')]:'vegetable',[key('spinach')]:'any',[key('soup')]:'soup'});
 const checks=f.answers.filter(a=>a.method==='GET');
 assert.deepEqual(checks.map(a=>[a.status,a.body.state]).sort(),[[200,'new'],[200,'new'],[200,'new'],[200,'new']],'each placed version checked on the Worker, nothing written');
 assert.equal(f.sent.length,0,'the preview wrote nothing');
 const shown=Object.fromEntries(checks.map(a=>[a.body.recipeId,a.body.snapshotHash]));
 for(const name of Object.keys(made))t.diagnostic(`${name} v${judged[name].version} snapshot ${shown[made[name].id]}`);
 // The standard ingredient is renamed after the preview: fixing the beef now would pin its revision 2.
 const ingredient=await k.call('GET',`/ingredients/${shank.id}`);
 await k.call('PUT',`/ingredients/${shank.id}`,{...ingredient.ingredient,name:{zh:'牛腱子'}},{'x-kb-client':'web','if-match':`"v${ingredient.version}"`});
 attr(el,'data-focus','weekly-adopt').click();await f.flush();
 const beefRef=dishRefOf(made.beef.id,judged.beef.version);
 const refused=f.answers.find(a=>a.method==='POST'&&a.path.endsWith(made.beef.id));
 assert.deepEqual([refused.status,refused.body.errors[0].code],[409,'snapshot_changed']);
 assert.equal(f.sent.find(w=>w.path.endsWith(made.beef.id)).body.expectedSnapshotHash,shown[made.beef.id],'the fix named the snapshot shown');
 assert.equal(f.has(`data/dishes/${beefRef}.json`),false,'nothing was written for the beef');
 assert.ok(['cucumber','spinach','soup'].every(name=>f.has(`data/dishes/${dishRefOf(made[name].id,judged[name].version)}.json`)),'the others were fixed exactly as checked');
 assert.equal(rows(el).length,0,'the draft is unchanged');
 assert.deepEqual(walk(el).filter(x=>x.attrs['data-weekly-change']!==undefined).map(x=>x.attrs['data-weekly-change']),['basis']);
 // Checked again, the beef shows the snapshot with the renamed ingredient; adopting now fixes exactly that.
 const recheck=f.answers.filter(a=>a.method==='GET'&&a.path.includes(made.beef.id)).at(-1);
 assert.notEqual(recheck.body.snapshotHash,shown[made.beef.id]);
 attr(el,'data-focus','weekly-adopt').click();await f.flush();
 assert.equal(attr(el,'data-weekly','panel'),undefined,'adopted');
 assert.equal(rows(el).length,4);
 const beef=f.json(`data/dishes/${beefRef}.json`);
 assert.equal(beef.provenance.snapshotHash,recheck.body.snapshotHash);
 assert.equal(beef.components[0].canonicalIngredientVersion,2,'fixed with the ingredient revision the cook saw on the second check');
 save(el).click();await f.flush();
 assert.equal(f.json(`data/menu-plans/${PLAN}.json`).meals.length,4);
 t.diagnostic(`beef fixed ${beefRef} snapshot ${beef.provenance.snapshotHash}`);
});

test('chef: Add leaves a fix unconfirmed before the Worker saw it; the weekly adoption sends its own request with this preview’s snapshot, so a renamed ingredient writes nothing',async t=>{
 const k=await knowledgeBase(t);
 const {shank,made,judged}=await weeklyKitchen(k);
 const f=await planPage(t,'chef',k),el=await f.mount();
 // Add picks the saved beef; its request is lost on the way out.
 f.drop((u,method)=>method==='POST'&&u.pathname.endsWith(made.beef.id));
 input(el,'add-date','2026-12-14');input(el,'add-dish',`recipe:${made.beef.id}:${judged.beef.version}`,'change');
 press(addButton(el));await f.flush();
 const added=f.sent.at(-1);
 assert.deepEqual(added.body,{recipeVersion:judged.beef.version});
 assert.match(notes(el).textContent,/not confirmed/);
 await mondayWeek(f,el);
 const shown=f.answers.find(a=>a.method==='GET'&&a.path.includes(made.beef.id)).body.snapshotHash;
 const ingredient=await k.call('GET',`/ingredients/${shank.id}`);
 await k.call('PUT',`/ingredients/${shank.id}`,{...ingredient.ingredient,name:{zh:'牛腱子'}},{'x-kb-client':'web','if-match':`"v${ingredient.version}"`});
 attr(el,'data-focus','weekly-adopt').click();await f.flush();
 const weekly=f.sent.filter(w=>w.path.endsWith(made.beef.id)).at(-1);
 assert.equal(weekly.body.expectedSnapshotHash,shown,'the weekly request names this preview’s snapshot');
 assert.notEqual(weekly.key,added.key,'its own request and key');
 assert.equal(f.answers.filter(a=>a.method==='POST'&&a.path.endsWith(made.beef.id)).at(-1).status,409);
 assert.equal(f.has(`data/dishes/${dishRefOf(made.beef.id,judged.beef.version)}.json`),false,'nothing written for the beef');
 assert.equal(rows(el).length,0);
});

test('chef: Add on a saved version that another page fixed and then archived replays the history on the Worker but adds nothing',async t=>{
 const k=await knowledgeBase(t);
 const {made,judged}=await weeklyKitchen(k);
 const f=await planPage(t,'chef',k),el=await f.mount();
 const choice=`recipe:${made.cucumber.id}:${judged.cucumber.version}`;
 input(el,'add-date','2026-12-14');input(el,'add-dish',choice,'change');
 // Meanwhile another page fixes that version, and the recipe is archived.
 const fixed=await f.worker('POST',`/knowledge-materializations/recipes/${made.cucumber.id}`,{recipeVersion:judged.cucumber.version});
 assert.equal(fixed.status,200);
 await k.call('POST',`/recipes/${made.cucumber.id}/archive`,{},{'x-kb-client':'web','if-match':`"v${judged.cucumber.version}"`});
 press(addButton(el));await f.flush();
 const replay=f.answers.filter(a=>a.method==='POST').at(-1);
 assert.deepEqual([replay.status,replay.body.unchanged,replay.body.archived],[200,true,true],'the Worker replays the full history and says it is archived');
 assert.equal(rows(el).length,0,'nothing added');
 assert.match(notes(el).textContent,/archived/);
});

for(const role of ['chef','buyer']){
 test(`${role}: a dish fixed from a recipe that is archived now is neither added from the dishes ready for menus nor swapped into a row; an unarchived one is`,async t=>{
  const k=await knowledgeBase(t);
  const r=zh=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'}});
  const make=zh=>k.call('POST','/recipes',{title:{zh},ingredients:[r('土豆'),r('盐')],steps:[{id:randomUUID(),text:{zh:'切丝炒熟。'}}]},{'x-kb-client':'web'});
  const kept=await make('工程夹具·炒土豆丝'),gone=await make('工程夹具·醋溜土豆丝');
  const f=await planPage(t,role,k);
  // Both versions were fixed earlier; then one recipe was archived.
  for(const d of [kept,gone])assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${d.id}`,{recipeVersion:d.version})).status,200);
  await k.call('POST',`/recipes/${gone.id}/archive`,{},{'x-kb-client':'web','if-match':`"v${gone.version}"`});
  const el=await f.mount();
  const keptRef=dishRefOf(kept.id,kept.version),goneRef=dishRefOf(gone.id,gone.version);
  input(el,'add-date','2026-12-14');
  input(el,'add-dish',goneRef,'change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,0,'the archived one is not added');
  assert.match(notes(el).textContent,/archived/);
  assert.ok(f.reads.includes(`/knowledge/recipes/${gone.id}/revisions/${gone.version}/adoption`),'its archive state was read through the Worker with this role');
  input(el,'add-dish',keptRef,'change');press(addButton(el));await f.flush();
  assert.equal(rows(el).length,1,'the unarchived one is added');
  input(el,'dish-0',goneRef,'change');await f.flush();
  assert.equal(focus(el,'dish-0').value,keptRef,'the archived one is not swapped in');
  save(el).click();await f.flush();
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals.map(meal=>meal.dishRef),[keptRef]);
 });
}

test('chef: with the real Worker, a dish fixed from the knowledge base waits whenever the archive state cannot be read (setting missing, address or timeout invalid, base unreachable) and goes in once it can; a dish from the menu repository is never held',async t=>{
 const k=await knowledgeBase(t);
 const r=zh=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'}});
 const kept=await k.call('POST','/recipes',{title:{zh:'工程夹具·炒土豆丝'},ingredients:[r('土豆'),r('盐')],steps:[{id:randomUUID(),text:{zh:'切丝炒熟。'}}]},{'x-kb-client':'web'});
 const f=await planPage(t,'chef',k);
 assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${kept.id}`,{recipeVersion:kept.version})).status,200);
 const el=await f.mount();
 const keptRef=dishRefOf(kept.id,kept.version),real=f.env.__knowledgeFetch;
 input(el,'add-date','2026-12-14');
 const tryKept=async()=>{const before=rows(el).length;input(el,'add-dish',keptRef,'change');press(addButton(el));await f.flush();return rows(el).length-before;};
 const adoptionStatus=()=>{const path=`/knowledge/recipes/${kept.id}/revisions/${kept.version}/adoption`;return f.reads.filter(x=>x===path).length;};
 const cases=[
  ['setting missing',()=>{delete f.env.KNOWLEDGE_BASE_URL;}],
  ['address invalid',()=>{f.env.KNOWLEDGE_BASE_URL='http://127.0.0.1:9999';}],
  ['timeout invalid',()=>{f.env.KNOWLEDGE_BASE_URL='http://127.0.0.1:4390';f.env.KNOWLEDGE_TIMEOUT_MS='5';}],
  ['base unreachable',()=>{delete f.env.KNOWLEDGE_TIMEOUT_MS;f.env.__knowledgeFetch=async()=>{throw new TypeError('connect ECONNREFUSED 127.0.0.1:4390');};}],
 ];
 for(const [label,arrange] of cases){
  arrange();const reads=adoptionStatus();
  assert.equal(await tryKept(),0,`${label}: the fixed dish waits`);
  assert.equal(adoptionStatus(),reads+1,`${label}: its archive state was asked for`);
  assert.match(notes(el).textContent,/The dish was not added; the plan is unchanged/,label);
 }
 // A dish from the menu repository goes in without asking the knowledge base, even now.
 input(el,'add-dish','tomato-egg-stir-fry','change');press(addButton(el));await f.flush();
 assert.equal(rows(el).length,1,'the menu repository dish went in');
 // The base is back: the fixed dish goes in.
 f.env.__knowledgeFetch=real;
 assert.equal(await tryKept(),1,'recovered: added');
 save(el).click();await f.flush();
 assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals.map(meal=>meal.dishRef),['tomato-egg-stir-fry',keptRef]);
});

test('chef: a weekly request lost on the way out is settled once Add fixed the same version with another snapshot; the saved plan leaves nothing unknown',async t=>{
 const k=await knowledgeBase(t);
 const {shank,made,judged}=await weeklyKitchen(k);
 const f=await planPage(t,'chef',k),el=await f.mount();
 await mondayWeek(f,el);
 f.drop((u,method,init)=>method==='POST'&&u.pathname.endsWith(made.beef.id)&&JSON.parse(init.body).expectedSnapshotHash!==undefined);
 attr(el,'data-focus','weekly-adopt').click();await f.flush();
 assert.equal(f.page.inspectReloadSafety().reason,'unknown','the beef’s weekly request is unconfirmed');
 attr(el,'data-focus','weekly-cancel').click();await f.flush();
 const ingredient=await k.call('GET',`/ingredients/${shank.id}`);
 await k.call('PUT',`/ingredients/${shank.id}`,{...ingredient.ingredient,name:{zh:'牛腱子'}},{'x-kb-client':'web','if-match':`"v${ingredient.version}"`});
 input(el,'add-date','2026-12-14');input(el,'add-dish',`recipe:${made.beef.id}:${judged.beef.version}`,'change');
 press(addButton(el));await f.flush();
 assert.equal(rows(el).length,1,'Add fixed the beef with the renamed ingredient and added it');
 save(el).click();await f.flush();
 assert.equal(f.json(`data/menu-plans/${PLAN}.json`).meals.length,1);
 assert.notEqual(f.page.inspectReloadSafety().reason,'unknown','the lost weekly request is settled by the fix Add confirmed');
});

// 05's official replay record (services/knowledge-base/tests/fixtures/kitchen-catalog/eligibility-samples.json, sample
// version 2, from 05's 3c5c868 and 8ad0cc0): 05's job and the local model on 05's synthetic recipes. Replayed without a
// model exactly as the record's note and make-eligibility-samples.mjs --replay do it: the documents as created (row and
// step ids kept), a person's labels with If-Match on the version made, then each run's recorded items, one batch each,
// with this base's recipe ids; edits are the recorded documents. 08 reads every exact version through the real Worker,
// checks every placed version read-only and places the week. Expectations come from the contract's eligibility table
// applied to 05's recorded answers, never from 08's code; versions, basis fingerprints and snapshots are reported.
function replay05(k){
 const ids=new Map(),entries=[...Object.values(samples.cases).flatMap(c=>c.replay.batches),...samples.rowSwap.rejudgeBatches,...samples.cucumberDerived.flatMap(d=>d.replay.batches)];
 const id=key=>ids.get(samples.cases[key].recipeId);
 let runs=0;
 return {id,
  /** 05's answer as recorded, with this base's recipe id. */
  recorded:answer=>({...answer,recipeId:ids.get(answer.recipeId)}),
  read:(key,version)=>k.call('GET',`/recipes/${id(key)}/revisions/${version}/eligibility`),
  async cases(){
   const made={};
   for(const [key,c] of Object.entries(samples.cases)){made[key]=await k.call('POST','/recipes',c.replay.created,{'x-kb-client':'web'});ids.set(c.recipeId,made[key].id);}
   for(const [key,c] of Object.entries(samples.cases))if(c.replay.labels)await k.call('PUT',`/recipes/${made[key].id}/classification`,c.replay.labels,{'x-kb-client':'web','if-match':`"v${made[key].version}"`});
  },
  async edit(key,document){const now=await k.call('GET',`/recipes/${id(key)}`);return k.call('PUT',`/recipes/${id(key)}`,document,{'x-kb-client':'web','if-match':`"v${now.version}"`});},
  /** The next run's recorded items, as the job sent them; `vary` changes an item before it is sent (the regression below). */
  async judge(vary=item=>item){
   runs++;
   for(const {generator,item} of entries.filter(e=>e.run===runs))
    await k.call('POST','/kitchen/batches',{batchVersion:'1',generator,items:[vary({...item,subject:{...item.subject,recipeId:ids.get(item.subject.recipeId)}})]},{'x-kb-client':'agent'});
  }};
}
// The contract's table (weekly-menu-eligibility c760e06 §08.2), applied to one recorded answer.
const fits={
 meat:e=>e.status==='valid'&&e.standalone===true&&['main','side'].includes(e.course)&&e.meatSlotEligible===true&&e.composition==='meat'&&e.containsAnimalIngredients===true&&!e.conflicts.length,
 vegetable:e=>e.status==='valid'&&e.standalone===true&&['main','side'].includes(e.course)&&e.composition==='vegetable'&&e.containsAnimalIngredients===false&&!e.conflicts.length,
 any:e=>e.status==='valid'&&e.standalone===true&&['main','side'].includes(e.course)&&!e.conflicts.length,
 soup:e=>e.status==='valid'&&e.standalone===true&&e.course==='soup'&&!e.conflicts.length,
};
const brief=e=>`${e.status} basis ${e.basisFingerprint} course ${e.course} (${e.classification?.course?.origin??'-'}) composition ${e.composition} (${e.classification?.composition?.origin??'-'}) standalone ${e.standalone} animal ${e.containsAnimalIngredients} meatSlot ${e.meatSlotEligible}`;

test('05’s official replay record, read through the real Worker: each placed version is checked read-only, the week follows 05’s answers, and after 丙’s row swap and the derived cucumber versions every planned version still counts by its own judgment',async t=>{
 const k=await knowledgeBase(t),r=replay05(k),swap=samples.rowSwap;
 // 1. The seven dishes, a person's labels and 05's first judgment: the base answers each exact version as recorded.
 await r.cases();await r.judge();
 const keyOf=new Map(Object.keys(samples.cases).map(key=>[`recipe:${r.id(key)}`,key]));
 for(const [key,c] of Object.entries(samples.cases)){
  assert.deepEqual(await r.read(key,c.version),r.recorded(c.eligibility),`${key} v${c.version}: 05 answers as recorded`);
  t.diagnostic(`05 ${key} v${c.version} ${brief(c.eligibility)}`);
 }
 // 2. The plan page through the real Worker: Monday lunch, three dishes and a soup.
 const f=await planPage(t,'chef',k),el=await f.mount();
 await mondayWeek(f,el);
 const monday=weeklyItems(el).filter(item=>item.slot==='2026-12-14|lunch');
 const checks=f.answers.filter(a=>a.method==='GET');
 for(const item of monday.filter(item=>item.source==='suggested')){
  const key=keyOf.get(item.key);
  assert.ok(fits[item.role](samples.cases[key].eligibility),`${key} takes the ${item.role} place only as 05’s answer allows`);
  const check=checks.find(a=>a.path.includes(r.id(key)));
  assert.equal(check?.status,200,`${key} was checked on the Worker`);
  t.diagnostic(`placed ${item.role} ${key} v${check.body.recipeVersion} state ${check.body.state} snapshot ${check.body.snapshotHash}`);
 }
 for(const [key,c] of Object.entries(samples.cases)){
  const roles=monday.filter(item=>keyOf.get(item.key)===key).map(item=>item.role);
  for(const role of roles)assert.ok(fits[role](c.eligibility),`${key} never sits where 05’s answer does not allow (${role})`);
  if(!fits.any(c.eligibility)&&!fits.soup(c.eligibility))assert.deepEqual(roles,[],`${key} takes no place`);
 }
 for(const gap of walk(el).filter(x=>x.attrs['data-weekly-gap']!==undefined))t.diagnostic(`gap ${gap.attrs['data-weekly-gap']}`);
 attr(el,'data-focus','weekly-adopt').click();await f.flush();
 assert.equal(attr(el,'data-weekly','panel'),undefined,'adopted');
 save(el).click();await f.flush();
 const planned=f.json(`data/menu-plans/${PLAN}.json`).meals;
 assert.equal(planned.length,monday.filter(item=>item.source==='suggested').length);
 for(const meal of planned)t.diagnostic(`saved ${meal.date} ${meal.mealType} ${meal.dishRef} snapshot ${f.json(`data/dishes/${meal.dishRef}.json`).provenance.snapshotHash}`);
 // 3. The rest of the record, in 05's order. 丙: only two rows' ids are swapped, so the new version waits for its own
 // judgment while the judged one keeps its own. The cucumber's derived versions: the original keeps its vegetable judgment.
 await r.edit('bing',swap.swappedDocument);
 assert.deepEqual(await r.read('bing',swap.swappedVersion),r.recorded(swap.beforeRejudge),'丙 swapped: waits for its own judgment');
 await r.judge();
 assert.deepEqual(await r.read('bing',swap.rejudgedVersion),r.recorded(swap.afterRejudge),'丙 swapped: judged as recorded');
 assert.deepEqual(await r.read('bing',swap.judgedVersion),r.recorded(swap.judgedStillValid),'丙 judged version keeps its own');
 t.diagnostic(`05 bing ${swap.change}: v${swap.swappedVersion} ${swap.beforeRejudge.status} -> v${swap.rejudgedVersion} ${brief(swap.afterRejudge)}; judged v${swap.judgedVersion} ${brief(swap.judgedStillValid)}`);
 const original=samples.cases.cucumber.version;
 for(const d of samples.cucumberDerived){
  await r.edit('cucumber',d.replay.derivedDocument);
  assert.deepEqual(await r.read('cucumber',d.derivedVersion),r.recorded(d.beforeRejudge),`${d.change}: waits for its own judgment`);
  await r.judge();
  assert.deepEqual(await r.read('cucumber',d.judgedVersion),r.recorded(d.afterRejudge),`${d.change}: judged as recorded`);
  assert.deepEqual(await r.read('cucumber',original),r.recorded(d.originalStillValid),`${d.change}: the original keeps its own`);
  t.diagnostic(`05 cucumber ${d.change}: v${d.derivedVersion} ${d.beforeRejudge.status} -> v${d.judgedVersion} ${brief(d.afterRejudge)}; original v${original} ${brief(d.originalStillValid)}`);
 }
 // 4. Generated again: every planned version counts by its own judgment; the versions 05 moved on from are read per exact
 // version through the Worker. No derived cucumber version takes the vegetable place.
 const again=await f.mount();
 await mondayWeek(f,again);
 const now=weeklyItems(again).filter(item=>item.slot==='2026-12-14|lunch');
 const own={...Object.fromEntries(Object.entries(samples.cases).map(([key,c])=>[key,c.eligibility])),bing:swap.judgedStillValid,cucumber:samples.cucumberDerived.at(-1).originalStillValid};
 for(const meal of planned){
  const key=Object.keys(samples.cases).find(key=>meal.dishRef===dishRefOf(r.id(key),samples.cases[key].version));
  const counted=now.filter(item=>item.source==='existing'&&keyOf.get(item.key)===key).map(item=>item.role);
  assert.equal(counted.length,1,`${key} is still planned`);
  assert.ok(fits[counted[0]](own[key]),`${key} v${samples.cases[key].version} still counts by its own judgment (${counted[0]})`);
  if(key==='bing'||key==='cucumber')assert.ok(f.reads.includes(`/knowledge/recipes/${r.id(key)}/revisions/${samples.cases[key].version}/eligibility`),`${key}: read per exact version through the Worker`);
  t.diagnostic(`planned ${key} v${samples.cases[key].version} counts as ${counted[0]}`);
 }
 assert.equal(attr(again,'data-weekly-uncounted'),undefined,'every planned version counts');
 assert.ok(!now.some(item=>item.source==='suggested'&&keyOf.get(item.key)==='cucumber'&&item.role==='vegetable'),'no derived cucumber version takes the vegetable place');
});

// Sol's sixth review of 2c9e8a6, item 3: 丙 judged a side dish, its two rows' ids swapped, and the new version judged a
// soup. The judged version keeps its own AI course and eligibility and the person's composition label; in the week, the
// planned old version takes the place its own judgment allows and never the soup place, while the new version is offered
// as the soup. The rejudge is 05's recorded item with only the course changed, as 05's own test of 8ad0cc0 does
// (services/knowledge-base/tests/api/kitchen-eligibility.test.mjs).
test('05’s official record with 丙’s swapped version judged a soup: the planned old version keeps its own course, eligibility and the person’s label and takes its own place in the week, never the soup place; the new version is offered as the soup',async t=>{
 const k=await knowledgeBase(t),r=replay05(k),swap=samples.rowSwap;
 await r.cases();await r.judge();
 const name=key=>Object.keys(samples.cases).find(c=>`recipe:${r.id(c)}`===key)??key;
 // The chef has 丙 v2 planned for Monday lunch, fixed on the Worker.
 const f=await planPage(t,'chef',k);
 assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${r.id('bing')}`,{recipeVersion:swap.judgedVersion})).status,200);
 const oldRef=dishRefOf(r.id('bing'),swap.judgedVersion);
 let el=await f.mount();
 input(el,'add-date','2026-12-14');input(el,'add-dish',oldRef,'change');press(addButton(el));await f.flush();
 save(el).click();await f.flush();
 assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals,[{date:'2026-12-14',mealType:'lunch',dishRef:oldRef,plannedServings:1}]);
 // Two rows' ids swapped, then the recorded rejudge with the course changed to soup.
 await r.edit('bing',swap.swappedDocument);
 await r.judge(item=>({...item,dish:{...item.dish,course:'soup'}}));
 const oldNow=await r.read('bing',swap.judgedVersion),newNow=await r.read('bing',swap.rejudgedVersion);
 t.diagnostic(`05 bing old v${swap.judgedVersion} ${brief(oldNow)}`);
 t.diagnostic(`05 bing new v${swap.rejudgedVersion} ${brief(newNow)}`);
 // Week 51 generated: 丙 v2 is read per exact version through the Worker and counts in its own place.
 el=await f.mount();
 await mondayWeek(f,el);
 const monday=weeklyItems(el).filter(item=>item.slot==='2026-12-14|lunch');
 t.diagnostic(`week 51 Monday lunch: ${monday.map(item=>`${item.source} ${item.role} ${name(item.key)}`).join('; ')}`);
 assert.deepEqual(monday.filter(item=>name(item.key)==='bing').map(item=>[item.source,item.role]),[['existing','any']],'丙 v2 counts in the open place by its own judgment, not as the soup');
 assert.ok(f.reads.includes(`/knowledge/recipes/${r.id('bing')}/revisions/${swap.judgedVersion}/eligibility`),'read per exact version through the Worker');
 assert.deepEqual(monday.filter(item=>item.role==='soup').map(item=>[item.source,name(item.key)]),[['suggested','unclearSoup']],'the soup place goes to 05’s soup');
 assert.equal(attr(el,'data-weekly-uncounted'),undefined,'丙 v2 counts');
 // 05's answers behind it: the judged version exactly as recorded; the new version is the soup, with the person's label.
 assert.deepEqual(oldNow,r.recorded(swap.judgedStillValid),'the judged version keeps its own AI course and eligibility and the person’s composition label');
 assert.deepEqual([newNow.status,newNow.course,newNow.classification.course.origin,newNow.composition,newNow.classification.composition.origin,newNow.meatSlotEligible],
  ['valid','soup','ai','meat','human',false],'the new version is a soup by its own judgment; the person’s label stays');
 // Week 52, without 丙 planned: the current version is offered only as the soup it was judged to be, checked at that version.
 const next=await f.mount('week-2026-52');
 attr(next,'data-focus','weekly-open').click();await f.flush();
 attr(next,'data-focus','weekly-generate').click();await f.flush();
 const offered=weeklyItems(next).filter(item=>name(item.key)==='bing');
 t.diagnostic(`week 52: 丙 ${offered.map(item=>`${item.source} ${item.role} ${item.slot}`).join('; ')}`);
 assert.deepEqual(offered.map(item=>[item.source,item.role]),[['suggested','soup']],'the new version is offered as the soup');
 assert.ok(f.answers.some(a=>a.method==='GET'&&a.path===`/knowledge-materializations/recipes/${r.id('bing')}/versions/${swap.rejudgedVersion}`),'checked read-only at the new version');
});

// Sol's sixth review of 2c9e8a6: every new reference to a dish fixed from the knowledge base meets at the save, so an
// import is held like Add; a fixed version confirmed in one plan settles unknown weekly requests left in another.
for(const role of ['chef','buyer']){
 test(`${role}: an import that brings in a dish fixed from a recipe archived now is not saved; one with an unarchived dish is; a plan already holding the archived dish still saves its other edits`,async t=>{
  const k=await knowledgeBase(t);
  const r=zh=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'}});
  const make=zh=>k.call('POST','/recipes',{title:{zh},ingredients:[r('土豆'),r('醋')],steps:[{id:randomUUID(),text:{zh:'切丝炒熟。'}}]},{'x-kb-client':'web'});
  const kept=await make('炒土豆丝'),gone=await make('醋溜土豆丝');
  const f=await planPage(t,role,k);
  for(const d of [kept,gone])assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${d.id}`,{recipeVersion:d.version})).status,200);
  const keptRef=dishRefOf(kept.id,kept.version),goneRef=dishRefOf(gone.id,gone.version);
  // Before the archive, a plan already holds the dish; it was saved then.
  let el=await f.mount();
  input(el,'add-date','2026-12-15');input(el,'add-dish',goneRef,'change');press(addButton(el));await f.flush();
  save(el).click();await f.flush();
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals.map(meal=>meal.dishRef),[goneRef]);
  await k.call('POST',`/recipes/${gone.id}/archive`,{},{'x-kb-client':'web','if-match':`"v${gone.version}"`});
  // The import brings the archived dish in once more: held at the save, with the reason; nothing written.
  await f.importRows('2026-12-14 午 醋溜土豆丝 20');
  el=await f.mount();
  assert.equal(rows(el).length,2,'the import put the row in the draft');
  const writes=f.sent.filter(w=>w.path.startsWith('/plan/')).length;
  save(el).click();await f.flush();
  assert.equal(f.sent.filter(w=>w.path.startsWith('/plan/')).length,writes,'not saved');
  const held=attr(el,'data-plan-save-held');
  assert.ok(held,'the held dishes are listed');assert.match(held.textContent,/醋溜土豆丝/);assert.match(held.textContent,/archived/);
  assert.ok(f.reads.includes(`/knowledge/recipes/${gone.id}/revisions/${gone.version}/adoption`),'read through the Worker with this role');
  // Removing the imported row, the plan with its earlier archived row saves other edits.
  const removeImported=soleMealRow(el,'2026-12-14','lunch');
  walk(removeImported).find(x=>x.tagName==='BUTTON'&&/Remove|删除|Видалити/.test(x.textContent)).click();await f.flush();
  input(el,'servings-0','30');save(el).click();await f.flush();
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals.map(meal=>[meal.dishRef,meal.plannedServings??null]),[[goneRef,30]],'the archived row stays and its servings are saved');
  // An import with an unarchived dish saves.
  await f.importRows('2026-12-16 午 炒土豆丝 20');
  el=await f.mount();save(el).click();await f.flush();
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals.map(meal=>meal.dishRef).sort(),[goneRef,keptRef].sort());
 });
}

test('chef: a weekly request lost in week 51 is settled when Add in week 52 fixes the same version with another snapshot; nothing unknown is left',async t=>{
 const k=await knowledgeBase(t);
 const {shank,made,judged}=await weeklyKitchen(k);
 const f=await planPage(t,'chef',k);
 let el=await f.mount();
 await mondayWeek(f,el);
 f.drop((u,method,init)=>method==='POST'&&u.pathname.endsWith(made.beef.id)&&JSON.parse(init.body).expectedSnapshotHash!==undefined);
 attr(el,'data-focus','weekly-adopt').click();await f.flush();
 assert.equal(f.page.inspectReloadSafety().reason,'unknown','week 51: the beef’s weekly request is unconfirmed');
 const ingredient=await k.call('GET',`/ingredients/${shank.id}`);
 await k.call('PUT',`/ingredients/${shank.id}`,{...ingredient.ingredient,name:{zh:'牛腱子'}},{'x-kb-client':'web','if-match':`"v${ingredient.version}"`});
 el=await f.mount('week-2026-52');
 input(el,'add-date','2026-12-21');input(el,'add-dish',`recipe:${made.beef.id}:${judged.beef.version}`,'change');
 press(addButton(el));await f.flush();
 assert.equal(rows(el).length,1,'week 52: Add fixed the beef with the renamed ingredient');
 save(el).click();await f.flush();
 assert.equal(f.json('data/menu-plans/week-2026-52.json').meals.length,1);
 assert.notEqual(f.page.inspectReloadSafety().reason,'unknown','the week 51 request is settled by the version fixed in week 52');
});

// Sol's sixth review of 2c9e8a6, the supplement to item 1: rows are new by date, meal and dish against the saved plan, and
// the Worker's plan write applies the same rule to every client, so what the page did not see is still refused there.
test('chef: a dish added while its recipe was in use is held at the save once the recipe is archived; nothing is written',async t=>{
 const k=await knowledgeBase(t);
 const r=zh=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'}});
 const made=await k.call('POST','/recipes',{title:{zh:'醋溜白菜'},ingredients:[r('白菜'),r('醋')],steps:[{id:randomUUID(),text:{zh:'白菜切片，加醋炒熟。'}}]},{'x-kb-client':'web'});
 const f=await planPage(t,'chef',k);
 assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${made.id}`,{recipeVersion:made.version})).status,200);
 const ref=dishRefOf(made.id,made.version);
 const el=await f.mount();
 input(el,'add-date','2026-12-15');input(el,'add-dish',ref,'change');press(addButton(el));await f.flush();
 assert.equal(rows(el).length,1,'added while the recipe is in use');
 await k.call('POST',`/recipes/${made.id}/archive`,{},{'x-kb-client':'web','if-match':`"v${made.version}"`});
 const writes=f.sent.filter(w=>w.path.startsWith('/plan/')).length;
 save(el).click();await f.flush();
 assert.equal(f.sent.filter(w=>w.path.startsWith('/plan/')).length,writes,'not saved');
 const held=attr(el,'data-plan-save-held');
 assert.ok(held,'listed');assert.match(held.textContent,/醋溜白菜/);assert.match(held.textContent,/archived/);
 assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals,[]);
});

test('chef: an archived dish kept in its saved row cannot move to another day; the Worker refuses a new row the page did not see (archived after the page read it, or sent by another client) as a definite 422, listed on the page',async t=>{
 const k=await knowledgeBase(t);
 const r=zh=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'}});
 const make=zh=>k.call('POST','/recipes',{title:{zh},ingredients:[r('土豆'),r('醋')],steps:[{id:randomUUID(),text:{zh:'切丝炒熟。'}}]},{'x-kb-client':'web'});
 const gone=await make('醋溜土豆丝'),late=await make('炒土豆丝');
 const f=await planPage(t,'chef',k);
 for(const d of [gone,late])assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${d.id}`,{recipeVersion:d.version})).status,200);
 const goneRef=dishRefOf(gone.id,gone.version),lateRef=dishRefOf(late.id,late.version),file=`data/menu-plans/${PLAN}.json`;
 let el=await f.mount();
 input(el,'add-date','2026-12-15');input(el,'add-dish',goneRef,'change');press(addButton(el));await f.flush();
 save(el).click();await f.flush();
 assert.deepEqual(f.json(file).meals.map(m=>[m.date,m.dishRef]),[['2026-12-15',goneRef]]);
 await k.call('POST',`/recipes/${gone.id}/archive`,{},{'x-kb-client':'web','if-match':`"v${gone.version}"`});
 const keep=f.repo.fileText(file);
 // 1. Thursday gets the other dish; the page reads it in use, then it is archived before the write reaches the Worker.
 input(el,'add-date','2026-12-17');input(el,'add-dish',lateRef,'change');press(addButton(el));await f.flush();
 f.before(async(u,method)=>{if(method!=='POST'||!u.pathname.startsWith('/plan/'))return false;
  await k.call('POST',`/recipes/${late.id}/archive`,{},{'x-kb-client':'web','if-match':`"v${late.version}"`});return true;});
 let writes=f.sent.filter(w=>w.path.startsWith('/plan/')).length;
 save(el).click();await f.flush();
 assert.equal(f.sent.filter(w=>w.path.startsWith('/plan/')).length,writes+1,'sent once');
 assert.equal(f.repo.fileText(file),keep,'the Worker wrote nothing');
 let held=attr(el,'data-plan-save-held');
 assert.ok(held,'the Worker’s refusal is listed');assert.match(held.textContent,/炒土豆丝/);assert.match(held.textContent,/archived/);
 assert.notEqual(f.page.inspectReloadSafety().reason,'unknown','a definite refusal, not an unknown outcome');
 assert.ok(!/someone|有人刚改过/i.test(el.textContent),'not shown as someone else’s edit');
 const thursday=soleMealRow(el,'2026-12-17','lunch');
 walk(thursday).find(x=>x.tagName==='BUTTON'&&/Remove|删除|Видалити/.test(x.textContent)).click();await f.flush();
 // 2. Moved: the archived dish imported for Wednesday and its saved Tuesday row removed. Held by the page, nothing sent.
 await f.importRows('2026-12-16 午 醋溜土豆丝 20');
 el=await f.mount();
 const tuesday=soleMealRow(el,'2026-12-15','lunch');
 walk(tuesday).find(x=>x.tagName==='BUTTON'&&/Remove|删除|Видалити/.test(x.textContent)).click();await f.flush();
 assert.equal(rows(el).length,1,'only the moved row is left');
 assert.equal(rows(el)[0],soleMealRow(el,'2026-12-16','lunch'));
 writes=f.sent.filter(w=>w.path.startsWith('/plan/')).length;
 save(el).click();await f.flush();
 assert.equal(f.sent.filter(w=>w.path.startsWith('/plan/')).length,writes,'the move is not sent');
 held=attr(el,'data-plan-save-held');
 assert.ok(held);assert.match(held.textContent,/醋溜土豆丝/);
 assert.deepEqual(f.json(file).meals.map(m=>[m.date,m.dishRef]),[['2026-12-15',goneRef]],'the saved row stays where it was');
 // 3. Another client sends a new Friday row of the archived dish straight to the Worker: refused, nothing written.
 const sha=f.repo.trees.get(f.repo.commits.get(f.repo.head).tree).get(file);
 const direct=await worker.fetch(new Request(`https://worker.example/plan/${PLAN}`,{method:'POST',headers:{Authorization:`Bearer ${TOKENS.chef}`,'Content-Type':'application/json','Idempotency-Key':randomUUID(),'If-Match':`"${sha}"`},
  body:JSON.stringify({...f.json(file),meals:[...f.json(file).meals,{date:'2026-12-18',mealType:'lunch',dishRef:goneRef}]})}),f.env);
 const refused=await direct.json();
 assert.equal(direct.status,422,JSON.stringify(refused));
 assert.deepEqual(refused.errors.map(e=>[e.code,e.path]),[['recipe_archived','/meals/1/dishRef']]);
 assert.equal(f.repo.fileText(file),keep);
});

// Sol's seventh review of 8959e64, item 2: the confirmation can come first and the loss later. Week 51's weekly request is
// still on its way when Add in week 52 confirms the same version with another snapshot; it settles the moment it fails.
test('chef: a weekly request still on its way when Add in week 52 confirms the same version with another snapshot is settled the moment it fails; nothing unknown is left',async t=>{
 const k=await knowledgeBase(t);
 const {shank,made,judged}=await weeklyKitchen(k);
 const f=await planPage(t,'chef',k);
 let el=await f.mount();
 await mondayWeek(f,el);
 const weekly=(u,method,init)=>method==='POST'&&u.pathname.endsWith(made.beef.id)&&JSON.parse(init.body).expectedSnapshotHash!==undefined;
 const release=f.hold(weekly);
 attr(el,'data-focus','weekly-adopt').click();await f.flush();
 // Week 52 meanwhile: the standard ingredient renamed, Add fixes the beef with it and the plan saves one row.
 const ingredient=await k.call('GET',`/ingredients/${shank.id}`);
 await k.call('PUT',`/ingredients/${shank.id}`,{...ingredient.ingredient,name:{zh:'牛腱子'}},{'x-kb-client':'web','if-match':`"v${ingredient.version}"`});
 el=await f.mount('week-2026-52');
 input(el,'add-date','2026-12-21');input(el,'add-dish',`recipe:${made.beef.id}:${judged.beef.version}`,'change');
 press(addButton(el));await f.flush();
 assert.equal(rows(el).length,1,'week 52: Add fixed the beef with the renamed ingredient');
 save(el).click();await f.flush();
 assert.equal(f.json('data/menu-plans/week-2026-52.json').meals.length,1);
 // Only now does week 51's request come back, as a network failure.
 release();await f.flush();
 assert.notEqual(f.page.inspectReloadSafety().reason,'unknown','settled from the version Add confirmed: the earlier snapshot can never land');
 assert.equal(f.sent.filter(w=>w.path===`/knowledge-materializations/recipes/${made.beef.id}`&&w.body?.expectedSnapshotHash).length,1,'sent once, never repeated');
 assert.equal(f.answers.filter(a=>a.method==='POST'&&a.path===`/knowledge-materializations/recipes/${made.beef.id}`).length,1,'only Add’s fix reached the Worker');
});

// Sol's seventh review of 8959e64, item 1, with 05 9b8d138 (53c5adc): the older job sent at most 30 steps of 240 characters,
// so its judgment counts only on a version inside that cut. A cucumber whose 31st step adds minced meat, or whose one step
// names the meat past 240 characters, judged vegetable by that job, takes no place and gets no read-only check; the planned
// original of 30 steps keeps the vegetable place. Judged by a job that sends every step, the same dish counts as it is.
// 9b8d138 kept such an answer and read it stale; since 17c1ae5 (c62c651) 05 does not record it at all, so the version
// reads missing. Either way there is no usable judgment, and that is what 08 relies on.
test('05 since 9b8d138: a vegetable judgment from the older job that saw only 30 steps of 240 characters places nothing; the planned 30-step original keeps the vegetable place; judged with every step the dish counts as what it is',async t=>{
 const k=await knowledgeBase(t);
 const r=zh=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'}}),step=zh=>({id:randomUUID(),text:{zh}});
 const thirty=()=>Array.from({length:30},(_,i)=>step(`第 ${i+1} 步：黄瓜拍碎，加蒜和醋拌匀。`));
 const saveRecipe=recipe=>k.call('POST','/recipes',recipe,{'x-kb-client':'web'});
 const vegetable={course:'side',composition:'vegetable',standalone:true,containsAnimalIngredients:false,animalBasis:'看到的用料与步骤都没有动物配料'};
 const rows={黄瓜:{role:'main',animal:'none'},蒜:{role:'seasoning',animal:'none'}};
 const original=await saveRecipe({title:{zh:'工程夹具·三十步凉拌黄瓜'},ingredients:[r('黄瓜'),r('蒜')],steps:thirty()});
 const longer=await saveRecipe({title:{zh:'工程夹具·三十一步凉拌黄瓜'},ingredients:[r('黄瓜'),r('蒜')],steps:[...thirty(),step('第 31 步：加入炒熟的猪肉末拌匀。')]});
 const wordy=await saveRecipe({title:{zh:'工程夹具·长步骤凉拌黄瓜'},ingredients:[r('黄瓜'),r('蒜')],steps:[step(`${'黄瓜拍碎，加蒜和醋拌匀，'.repeat(20)}最后加入炒熟的猪肉末。`)]});
 const judged={original:await k.judge(original,vegetable,rows),longer:await k.judge(longer,vegetable,rows),wordy:await k.judge(wordy,vegetable,rows)};
 const answer=async key=>k.call('GET',`/recipes/${judged[key].id}/revisions/${judged[key].version}/eligibility`);
 assert.equal((await answer('original')).status,'valid','30 short steps fit the older job’s cut');
 for(const key of ['longer','wordy']){
  const {status}=await answer(key);t.diagnostic(`${key}: 05 reads ${status}`);
  assert.ok(['stale','missing'].includes(status),`${key}: 05 does not count a judgment made on a cut input (${status})`);
 }
 // The original planned for Monday, fixed on the Worker.
 const f=await planPage(t,'chef',k);
 assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${original.id}`,{recipeVersion:judged.original.version})).status,200);
 let el=await f.mount();
 input(el,'add-date','2026-12-14');input(el,'add-dish',dishRefOf(original.id,judged.original.version),'change');press(addButton(el));await f.flush();
 save(el).click();await f.flush();
 // Monday and Tuesday generated.
 const twoDays=async el=>{attr(el,'data-focus','weekly-open').click();await f.flush();
  for(const day of ['2026-12-16','2026-12-17','2026-12-18'])attr(el,'data-weekly-day',day).click();await f.flush();
  attr(el,'data-focus','weekly-generate').click();await f.flush();};
 await twoDays(el);
 const key=name=>`recipe:${judged[name].id}`,items=weeklyItems(el);
 t.diagnostic(`cut judgments: ${items.map(item=>`${item.slot} ${item.source} ${item.role} ${Object.keys(judged).find(name=>key(name)===item.key)??item.key}`).join('; ')}`);
 assert.deepEqual(items.filter(item=>item.key===key('original')).map(item=>[item.slot,item.source,item.role]),[['2026-12-14|lunch','existing','vegetable']],'the planned original keeps the vegetable place');
 assert.ok(!items.some(item=>item.key===key('longer')||item.key===key('wordy')),'neither cut judgment takes any place');
 const tuesday=walk(el).find(x=>x.attrs['data-weekly-slot']==='2026-12-15|lunch');
 assert.ok(walk(tuesday).some(x=>x.attrs['data-weekly-gap']==='vegetable'),'Tuesday’s vegetable place stays open');
 const unused=walk(el).filter(x=>['stale','missing'].includes(x.attrs['data-weekly-reason'])).map(x=>x.textContent).join(' ');
 for(const title of ['三十一步凉拌黄瓜','长步骤凉拌黄瓜'])assert.match(unused,new RegExp(title),`${title} is listed as having no usable judgment`);
 assert.ok(!f.answers.some(a=>a.method==='GET'&&(a.path.includes(longer.id)||a.path.includes(wordy.id))),'no read-only check for them');
 // Judged again by a job that sends every step: the minced meat is seen, so it counts, but never as the vegetable dish.
 judged.longer=await k.judge(longer,{course:'side',composition:'mixed',standalone:true,containsAnimalIngredients:true,animalBasis:'第 31 步加入猪肉末'},
  {黄瓜:{role:'main',animal:'none'},蒜:{role:'seasoning',animal:'none'}},{...GENERATOR,version:'2'});
 assert.deepEqual([(await answer('longer')).status,(await answer('longer')).composition],['valid','mixed']);
 attr(el,'data-focus','weekly-cancel').click();await f.flush();
 el=await f.mount();
 await twoDays(el);
 const again=weeklyItems(el).filter(item=>item.key===key('longer'));
 t.diagnostic(`full input: ${again.map(item=>`${item.slot} ${item.source} ${item.role}`).join('; ')}`);
 assert.deepEqual(again.map(item=>[item.source,item.role]),[['suggested','any']],'counted as what it is: an open place, never the vegetable one');
});

// 05's counterexample record (fixtures/05-counterexamples-replay.json, 05's round-9 record on the reviewed 5b0308a), through
// the production page and the real Worker, as Sol asks of 08 for 05's reviewed commit (cut inputs and long steps, late old
// answers, the original's place, oversize recipes, old adoptions, adoptions in one batch). Each case is replayed into 05's
// knowledge base step by step (helpers/replay-05-record.mjs). Week 51, Monday lunch generated with nothing planned: the dish
// goes where 05's answer for its current version puts it and that version is checked read-only on the Worker; a dish with
// no usable judgment is listed as such, never checked. Adopted and saved, the plan's purchase list (v2), built from the
// files the Worker wrote, has one row per standard ingredient with exactly the recipe rows bound to it and every unbound row
// on its own, and each frozen dish binds what its revision binds. A version 05 judged before the dish moved on is fixed and
// planned in week 52 and counts there by its own judgment.
const uuidOf=hex=>`${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
/** One saved plan's Monday lunch as the purchase list (v2) builds it from the files in the menu repository. */
async function savedList(f,k,planId,date){
 const plan=f.json(`data/menu-plans/${planId}.json`),dishes={},ingredients={},revisions=[];
 for(const meal of plan.meals.filter(meal=>meal.date===date)){
  const dish=f.json(`data/dishes/${meal.dishRef}.json`);dishes[meal.dishRef]=dish;
  for(const component of dish.components??[])ingredients[component.ingredientRef]=f.json(`data/ingredients/${component.ingredientRef}.json`);
  const [,hex,v]=meal.dishRef.match(/^kb-([0-9a-f]{32})-v(\d+)$/);
  const revision=await k.call('GET',`/recipes/${uuidOf(hex)}/revisions/${v}`);
  assert.deepEqual(dish.components.map(component=>component.canonicalIngredientId??null),revision.recipe.ingredients.map(row=>row.ingredientId??null),`${meal.dishRef}: frozen with the revision's bindings`);
  revisions.push({dishRef:meal.dishRef,recipeId:uuidOf(hex),revision});
 }
 const inputs={menuPlans:{[planId]:plan},dishes,ingredients,techniques:[]},selection=[{menuPlanRef:planId,date,mealType:'lunch'}];
 const list=createShoppingList('joint',{sourceRevision:'0'.repeat(40),selection},inputs,'2'),{items,issues}=collectIngredientReferences(inputs,selection,'canonical');
 assert.deepEqual(list.items.map(item=>item.ingredientRef),items.map(item=>item.ingredientRef));
 return {revisions,items:items.map(item=>({ref:item.ingredientRef,sources:item.sources.map(s=>`${s.dishRef}#${s.componentIndex+1}`)})).sort((x,y)=>x.ref.localeCompare(y.ref)),issues:issues.map(i=>i.code)};
}
for(const [key,c] of Object.entries(counterexamples.cases))test(`05 counterexample ${key} (${counterexamples.head.slice(0,7)}) through the production page and the real Worker: the dish goes where 05's answer puts it, checked on the Worker; adopted and saved, the purchase list follows 05's bindings; a version judged before the dish moved on counts by its own judgment when planned`,async t=>{
 const k=await knowledgeBase(t);
 const kbCall=(method,path,body,client,headers={})=>k.call(method,path,body,{...(method==='GET'?{}:{'x-kb-client':client}),...headers});
 const n=await replayCase({call:kbCall,reopen:k.reopen,dbPath:k.dbPath},key,c,kitchenInput);
 const finalOp=c.ops.find(op=>op.final),id=n.get(finalOp.recipe),detail=await k.call('GET',`/recipes/${id}`),version=detail.version;
 const answer=await k.call('GET',`/recipes/${id}/revisions/${version}/eligibility`),want=placeFor(answer),title=detail.recipe.title.zh;
 const f=await planPage(t,'chef',k);let el=await f.mount();
 await mondayWeek(f,el);
 const items=weeklyItems(el),mine=items.filter(item=>item.key===`recipe:${id}`);
 t.diagnostic(`${key} · v${version} 05 ${answer.status} ${answer.course??'-'}/${answer.composition??'-'} meat ${answer.meatSlotEligible} · Monday: ${items.map(item=>`${item.role} ${item.key===`recipe:${id}`?'the dish':item.key}`).join('; ')||'nothing placed'}`);
 assert.deepEqual(mine.map(item=>[item.slot,item.source,item.role]),want.map(role=>['2026-12-14|lunch','suggested',role]),`${key}: where 05's answer puts it`);
 const checks=f.answers.filter(a=>a.method==='GET'&&a.path.includes(id));
 if(!want.length){
  assert.equal(checks.length,0,`${key}: no read-only check for a dish with no place`);
  assert.ok(walk(el).some(x=>['missing','stale'].includes(x.attrs['data-weekly-reason'])&&x.textContent.includes(title)),`${key}: listed as having no usable judgment`);
 }else{
  assert.deepEqual(checks.map(a=>[a.status,a.body.recipeVersion]),[[200,version]],`${key}: v${version} checked read-only on the Worker`);
  attr(el,'data-focus','weekly-adopt').click();await f.flush();
  assert.equal(attr(el,'data-weekly','panel'),undefined,`${key}: adopted`);
  save(el).click();await f.flush();
  assert.ok(f.json(`data/menu-plans/${PLAN}.json`).meals.some(meal=>meal.date==='2026-12-14'&&meal.dishRef===dishRefOf(id,version)),`${key}: the plan saved v${version}`);
  const list=await savedList(f,k,PLAN,'2026-12-14');
  assert.deepEqual(list.items,groupsFor(list.revisions),`${key}: the purchase list follows 05's bindings`);
  assert.deepEqual(list.issues,[],key);
  const named=ref=>[...n.values].find(([,v])=>ref===`kbci-${v.replaceAll('-','')}`)?.[0]??'unbound';
  t.diagnostic(`${key} · saved ${list.revisions.map(r=>r.dishRef===dishRefOf(id,version)?`the dish v${version}`:r.dishRef).join(', ')} · list ${list.items.map(item=>`${named(item.ref)} ← ${item.sources.map(s=>s.split('#')[1]).join(',')}`).join('; ')}`);
 }
 const originals=[...new Set(c.ops.filter(op=>op.op==='read'&&op.what==='eligibility'&&op.recipe===finalOp.recipe&&op.version<version&&op.expect.status==='valid').map(op=>op.version))];
 for(const v of originals){
  const own=await k.call('GET',`/recipes/${id}/revisions/${v}/eligibility`);
  assert.equal((await f.worker('POST',`/knowledge-materializations/recipes/${id}`,{recipeVersion:v})).status,200,`v${v} fixed`);
  el=await f.mount('week-2026-52');
  input(el,'add-date','2026-12-21');input(el,'add-dish',dishRefOf(id,v),'change');press(addButton(el));await f.flush();
  save(el).click();await f.flush();
  attr(el,'data-focus','weekly-open').click();await f.flush();
  attr(el,'data-focus','weekly-generate').click();await f.flush();
  const placed=weeklyItems(el).filter(item=>item.key===`recipe:${id}`);
  t.diagnostic(`${key} · week 52 with v${v} planned (05 ${own.status} meat ${own.meatSlotEligible}): ${placed.map(item=>`${item.slot} ${item.source} ${item.role}`).join('; ')}`);
  assert.deepEqual(placed.map(item=>[item.slot,item.source,item.role]),placeFor(own).map(role=>['2026-12-21|lunch','existing',role]),`${key}: planned at v${v} it counts by its own judgment`);
  const list=await savedList(f,k,'week-2026-52','2026-12-21');
  assert.deepEqual(list.items,groupsFor(list.revisions),`${key}: v${v} lists by its own bindings`);
 }
});
