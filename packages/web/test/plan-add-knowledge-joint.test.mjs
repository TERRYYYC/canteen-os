// 05 → 08, adding a dish from the inbox on real code end to end. The production plan page (plan.ts) talks to the real
// Worker (packages/worker/dist, menu repository faked as in the Worker tests), which talks to 05's real knowledge base at
// 849f083 (merged here). Sources, candidates and their classification go through 05's own favorites and batch flows
// (services/knowledge-base/tests/api/kitchen-transfer.test.mjs). The same steps run for the chef and for the Mac
// purchase account allowed to transfer (the Worker's local-team extension). Checked: what the page sent, what the Worker
// fixed and what the plan saved. v1 is saved and v2 classified in the same transaction; the first answer is lost; the
// recipe is edited to v3; the retry with the same request still fixes v2. A candidate superseded before its first save
// is refused and nothing is added.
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
const {FakeRepo,makeEnv,makeFetch,TOKENS,REPO,API}=await import(pathToFileURL(join(root,'packages/worker/test/helpers.mjs')));
const {buildApp}=await import(pathToFileURL(join(kb,'apps/api/app.mjs')));
const {rowFingerprint}=await import(pathToFileURL(join(kb,'apps/api/kitchen-locator.mjs')));
const dir=await mkdtemp(join(tmpdir(),'plan-add-joint-'));after(()=>rm(dir,{recursive:true,force:true}));
const entry=join(here,'../src/pages/admin/plan.ts'),bundle=await esbuild.build({stdin:{contents:(await readFile(entry,'utf8'))+`
export {createTeamMealsApi} from ${JSON.stringify(join(here,'../src/api/team-meals.ts'))};
export {createKnowledgeApi} from ${JSON.stringify(join(here,'../src/api/knowledge.ts'))};`,
 resolveDir:dirname(entry),loader:'ts'},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""','import.meta.env.BASE_URL':'"/"'},logLevel:'silent'});
const file=join(dir,'page.mjs');await writeFile(file,bundle.outputFiles[0].text);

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
const walk=n=>[n,...n.children.flatMap(walk)],cls=(n,c)=>walk(n).filter(x=>(x.attrs.class??'').split(' ').includes(c)),focus=(n,key)=>walk(n).find(x=>x.attrs['data-focus']===key),tick=()=>new Promise(r=>setImmediate(r));
const rows=el=>walk(el).filter(x=>x.attrs['data-meal-index']!==undefined),save=el=>cls(el,'tm-actions')[0].querySelector('button');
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
 const dataDir=await mkdtemp(join(tmpdir(),'kb-add-joint-'));const app=await buildApp({dataDir});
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
 return {call,source,propose,classify,fetch};
}

/** The plan page as `role`, over the real Worker and 05's knowledge base. `lose` drops one answer after the Worker handled it. */
async function planPage(t,role,k){
 const repo=new FakeRepo();
 repo.commit({'data/techniques.json':'[]',[`data/menu-plans/${PLAN}.json`]:JSON.stringify({schemaVersion:'3',name:{zh:'第 51 周'},dateRange:{start:'2026-12-14',end:'2026-12-20'},meals:[]})});
 // The Mac binding: the local repository enables the purchase account's local-team extension; it is the same fake repository.
 const local=new GitHubClient({repo:REPO,branch:'main',apiBase:API,token:'pat-not-a-real-token',fetch:makeFetch(repo)});
 const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:k.fetch,LOCAL_REPOSITORY:local});
 const sent=[];let lose=null,inflight=0;
 const transport=async(url,init={})=>{
  inflight++;try{
   const u=new URL(String(url)),method=init.method??'GET';
   if(method!=='GET')sent.push({path:u.pathname,key:new Headers(init.headers).get('Idempotency-Key'),body:init.body?JSON.parse(init.body):undefined});
   const response=await worker.fetch(new Request(`https://worker.example${u.pathname}${u.search}`,{method,headers:init.headers,...(init.body==null?{}:{body:init.body})}),env);
   if(lose?.(u,method)){lose=null;throw new TypeError('Failed to fetch');}
   return response;
  }finally{inflight--;}
 };
 globalThis.HTMLElement=Element;globalThis.MutationObserver=class{observe(){}disconnect(){}};globalThis.window={addEventListener(){}};globalThis.location={hash:`#/admin/plan/${PLAN}`};
 globalThis.document={body:new Element('body'),createElement:t=>new Element(t),createTextNode:t=>new Element('',t),activeElement:null};
 const storage=new Map();globalThis.localStorage=globalThis.sessionStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const page=await import(`${pathToFileURL(file)}?case=${++serial}`);
 const api=page.createTeamMealsApi('https://plan-add-joint.invalid',{mode:'mock',token:()=>TOKENS[role],identity:()=>1,fetch:transport});
 const knowledge=page.createKnowledgeApi({base:'https://plan-add-joint.invalid',token:()=>TOKENS[role],session:()=>1,fetch:transport});
 const render=page.createPlanRenderer(api,()=>knowledge);
 t.after(()=>{api.dispose();document.body.replaceChildren();});
 // Until every request the page started has its answer, and the page has drawn it.
 const flush=async()=>{let quiet=0;for(let i=0;i<20000&&quiet<40;i++){await tick();quiet=inflight===0?quiet+1:0;}};
 const mount=async()=>{document.body.replaceChildren();const el=new Element('main');document.body.append(el);await render(el,{lang:'en',planId:PLAN,route:'admin',rest:PLAN,setReloadCoverage(){}},PLAN);await flush();return el;};
 return {repo,env,sent,mount,flush,lose(fn){lose=fn;},json:path=>JSON.parse(repo.fileText(path))};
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
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals,[{date:'2026-12-14',mealType:'lunch',dishRef}],'the plan saves the v2 dish');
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
  assert.equal(f.repo.fileText(`data/menu-plans/${PLAN}.json`)!==undefined,true);
  assert.deepEqual(f.json(`data/menu-plans/${PLAN}.json`).meals,[]);
 });
}
