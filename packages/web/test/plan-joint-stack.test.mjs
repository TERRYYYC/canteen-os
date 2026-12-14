// 05 → 08 on real code end to end: the production plan page (plan.ts, with the weekly panel it loads) talks to the real
// Worker (packages/worker/dist, menu repository faked as in the Worker tests), which talks to 05's real knowledge base at
// 849f083 (merged here). Checked: what the page sent, what the Worker fixed and what the plan saved.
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
 // One answer per dish with roles and animal sources per row, sent as 05's engineering tests send it
 // (tests/api/kitchen-eligibility.test.mjs). The job may write a new version with the roles; the latest is returned.
 const judge=async(detail,dish,rows)=>{
  let view,cursor=null;
  do{const page=await call('GET',`/kitchen/subjects?scope=all&limit=50${cursor?`&cursor=${cursor}`:''}`);view=page.items.find(s=>s.subject.recipeId===detail.id);cursor=page.nextCursor;}while(!view&&cursor);
  await call('POST','/kitchen/batches',{batchVersion:'1',generator:GENERATOR,items:[{subject:view.subject,dish:{fingerprint:view.dish.fingerprint,basis:'按同版菜名、用料、用途、预处理和步骤判断',...dish},
   rows:view.rows.map(r=>({rowId:r.rowId,fingerprint:r.fingerprint,roleBasis:'按本菜用途',identity:{status:'undetermined',reason:'本测试不判身份'},...rows[r.name.zh]}))}]});
  return call('GET',`/recipes/${detail.id}`);
 };
 return {call,source,propose,classify,judge,fetch};
}

/** The plan page as `role`, over the real Worker and 05's knowledge base. `lose` drops one answer after the Worker handled it. */
async function planPage(t,role,k){
 const repo=new FakeRepo();
 repo.commit({'data/techniques.json':'[]',[`data/menu-plans/${PLAN}.json`]:JSON.stringify({schemaVersion:'3',name:{zh:'第 51 周'},dateRange:{start:'2026-12-14',end:'2026-12-20'},meals:[]})});
 // The Mac binding: the local repository enables the purchase account's local-team extension; it is the same fake repository.
 const local=new GitHubClient({repo:REPO,branch:'main',apiBase:API,token:'pat-not-a-real-token',fetch:makeFetch(repo)});
 const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:k.fetch,LOCAL_REPOSITORY:local});
 const sent=[],reads=[],answers=[];let lose=null,drop=null,inflight=0;
 const transport=async(url,init={})=>{
  inflight++;try{
   const u=new URL(String(url)),method=init.method??'GET';
   if(method!=='GET')sent.push({path:u.pathname,key:new Headers(init.headers).get('Idempotency-Key'),body:init.body?JSON.parse(init.body):undefined});
   else reads.push(u.pathname+u.search);
   // Lost on the way out: the Worker never sees it.
   if(drop?.(u,method,init)){drop=null;throw new TypeError('Failed to fetch');}
   const response=await worker.fetch(new Request(`https://worker.example${u.pathname}${u.search}`,{method,headers:init.headers,...(init.body==null?{}:{body:init.body})}),env);
   if(u.pathname.startsWith('/knowledge-materializations/'))answers.push({method,path:u.pathname,status:response.status,body:await response.clone().json().catch(()=>null)});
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
 return {repo,env,sent,reads,answers,mount,flush,lose(fn){lose=fn;},drop(fn){drop=fn;},json:path=>JSON.parse(repo.fileText(path)),has:path=>repo.fileText(path)!==undefined&&repo.fileText(path)!==null,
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
