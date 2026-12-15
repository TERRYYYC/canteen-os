// 05 → 08 on 05's exact reviewed commit 5b0308a (the second parent of 0a6a9c3, merged into this branch). Nothing is relabelled in 08.
// 1. 05's real model output: eligibility-samples.json is 05's record of GET /knowledge/recipes/:id/revisions/:version/
//    eligibility for synthetic recipes the local model judged through 05's job (make-eligibility-samples.mjs). 08's reader
//    takes each answer as it stands, and as the catalog item 05 builds from the same judgment (part 2 checks that rule on
//    05's knowledge base); 08's algorithm places them.
// 2. 05's real knowledge base: 08 follows 05's own cursors over 05's 36-recipe library classified through 05's batches,
//    reads every eligibility block, and reads an older judged version of a planned dish through 05's exact-version route.
// 3. 05's counterexample record (fixtures/05-counterexamples-replay.json), replayed step by step, at 08's places and shopping list.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {test,after} from 'node:test';
const here=dirname(fileURLToPath(import.meta.url)),require=createRequire(import.meta.url),vr=createRequire(require.resolve('vite/package.json')),esbuild=await import(pathToFileURL(vr.resolve('esbuild')));
const kb=join(here,'../../../services/knowledge-base');
const {buildApp}=await import(pathToFileURL(join(kb,'apps/api/app.mjs')));
const {dishFingerprint}=await import(pathToFileURL(join(kb,'apps/api/kitchen-locator.mjs')));
const {suggestWeeklyMenu,collectIngredientReferences,createShoppingList}=await import(pathToFileURL(join(here,'../../core/dist/index.js')));
const {recipeMaterializationFiles}=await import(pathToFileURL(join(here,'../../worker/dist/knowledge-materialization.js')));
const kitchenInput=await import(pathToFileURL(join(kb,'apps/api/kitchen-input.mjs')));
const {replayCase,placeFor,PLACES,groupsFor}=await import(pathToFileURL(join(here,'helpers/replay-05-record.mjs')));
const library=JSON.parse(await readFile(join(kb,'tests/fixtures/kitchen-catalog/synthetic-library.json'),'utf8'));
const samples=JSON.parse(await readFile(join(kb,'tests/fixtures/kitchen-catalog/eligibility-samples.json'),'utf8'));
const dir=await mkdtemp(join(tmpdir(),'plan-weekly-catalog-'));after(()=>rm(dir,{recursive:true,force:true}));
const source=join(here,'../src/pages/admin/weekly-catalog.ts');
const bundle=await esbuild.build({stdin:{contents:`export * from ${JSON.stringify(source)};export {KnowledgeError} from ${JSON.stringify(join(here,'../src/api/knowledge.ts'))};`,resolveDir:dirname(source),loader:'ts'},
 bundle:true,write:false,format:'esm',platform:'node',define:{'import.meta.env.VITE_WORKER_URL':'""'},logLevel:'silent'});
const file=join(dir,'catalog.mjs');await writeFile(file,bundle.outputFiles[0].text);
const {readKitchenCatalog,candidateOf,readVersionJudgment,KnowledgeError}=await import(pathToFileURL(file));

// 05 answers an exact version as {recipeId, version, ...eligibility, course, composition, classification}
// (kitchen-catalog.mjs versionEligibility); its catalog item carries the same parts under their own keys.
const itemOf=(answer,title)=>{const {recipeId,version,course,composition,classification,...eligibility}=answer;return {recipeId,version,title,course,composition,classification,eligibility};};
const answering=answer=>async path=>{assert.equal(path,`/recipes/${answer.recipeId}/revisions/${answer.version}/eligibility`);return {data:structuredClone(answer)};};
const C=samples.cases,lunch=[{date:'2026-12-14',mealType:'lunch'}],template={dishes:3,soups:1,meat:1,vegetable:1};
const candidate=name=>candidateOf(itemOf(C[name].eligibility,C[name].title));
const rolesOf=(result,key)=>result.slots.flatMap(slot=>slot.items.filter(item=>item.key===key).map(item=>item.role));
const values=j=>({version:j.version,course:j.course,composition:j.composition,standalone:j.standalone,containsAnimalIngredients:j.containsAnimalIngredients,meatSlotEligible:j.meatSlotEligible});

test('05’s model output, read per exact version and from the catalog item: every valid answer is 08’s judgment as 05 gave it, a stale one is no judgment',async()=>{
 assert.equal(samples.sampleVersion,'2');
 assert.match(samples.generator.job,/kitchen-classify/,'answers from 05’s job, not written by hand');
 for(const [name,c] of Object.entries(C)){
  const e=c.eligibility,want={version:c.version,course:e.course,composition:e.composition,standalone:e.standalone,containsAnimalIngredients:e.containsAnimalIngredients,meatSlotEligible:e.meatSlotEligible};
  assert.equal(e.status,'valid',name);
  const read=await readVersionJudgment(answering(e),c.recipeId,c.version);
  assert.deepEqual(values(read.judgment),want,`${name} per exact version`);
  assert.ok(read.judgment.fingerprint.startsWith(e.basisFingerprint),'kept with 05’s basis fingerprint');
  const listed=candidateOf(itemOf(e,c.title));
  assert.deepEqual(values(listed.judgment),want,`${name} from the catalog item`);
  assert.equal(listed.judgment.fingerprint,read.judgment.fingerprint);
 }
 for(const d of samples.cucumberDerived){
  assert.deepEqual(await readVersionJudgment(answering(d.beforeRejudge),d.beforeRejudge.recipeId,d.derivedVersion),{withheld:'stale'},d.change);
  assert.equal(candidateOf(itemOf(d.beforeRejudge,C.cucumber.title)).withheld,'stale');
 }
 // 丙 with only two rows' ids swapped: the new version waits for its own judgment; judged again, and the judged version
 // still, each is 08's judgment of its own version.
 const s=samples.rowSwap;
 assert.deepEqual(await readVersionJudgment(answering(s.beforeRejudge),s.beforeRejudge.recipeId,s.swappedVersion),{withheld:'stale'},s.change);
 for(const e of [s.afterRejudge,s.judgedStillValid])
  assert.deepEqual(values((await readVersionJudgment(answering(e),e.recipeId,e.version)).judgment),{version:e.version,course:e.course,composition:e.composition,standalone:e.standalone,containsAnimalIngredients:e.containsAnimalIngredients,meatSlotEligible:e.meatSlotEligible},`丙 v${e.version}`);
});

test('one lunch from 05’s seven judged dishes: beef as the main takes the meat place, the cucumber the vegetable place, the unclear stock the soup; seasoning shrimp only a free place, even labelled meat by a person; the semi-finished skin none',()=>{
 const pool=Object.keys(C).map(candidate),key=name=>candidate(name).key;
 for(const seed of ['joint-849f083','second','third','fourth','fifth']){
  const r=suggestWeeklyMenu({slots:lunch,template,candidates:pool,plan:[],seed});
  assert.deepEqual(rolesOf(r,key('yi')),['meat'],'乙: beef shank as the main');
  assert.deepEqual(rolesOf(r,key('cucumber')),['vegetable'],'凉拌黄瓜: vegetable, no animal ingredients');
  assert.deepEqual(rolesOf(r,key('unclearSoup')),['soup'],'清汤萝卜: a soup, whatever its stock');
  for(const name of ['jia','shrimpSide','bing'])assert.ok(rolesOf(r,key(name)).every(role=>role==='any'),`${name}: never a meat or vegetable place`);
  assert.equal(['jia','shrimpSide','bing'].map(name=>rolesOf(r,key(name)).length).reduce((a,b)=>a+b),1,'one of them takes the free place');
  assert.deepEqual(r.exclusions.map(e=>[e.candidate.key,e.reason]),[[key('skin'),'not-standalone']],'麻糍皮');
  assert.deepEqual([r.counts.filled,r.gaps.length],[4,0]);
 }
});

test('seasoning shrimp is not a meat dish: without the beef, the meat place stays a gap',()=>{
 const pool=Object.keys(C).map(candidate);
 const r=suggestWeeklyMenu({slots:lunch,template,candidates:pool,plan:[],exclude:[candidate('yi').key],seed:'joint-849f083'});
 assert.deepEqual(r.gaps.map(gap=>gap.role),['meat']);
 for(const name of ['jia','bing'])assert.ok(rolesOf(r,candidate(name).key).every(role=>role==='any'),`${name} labelled meat by a person, shrimp only to season`);
});

test('the cucumber with shrimp added in a preparation, minced meat added in a step, or a new pork row: 05’s answers keep each derived version out of the vegetable place; a row planned at the judged original still fills it; a lock on the original holds',async()=>{
 const others=['yi','unclearSoup','jia','shrimpSide','skin'].map(candidate);
 for(const d of samples.cucumberDerived){
  const original=d.originalStillValid;
  // 05 lists the derived version before judging it again: stale, so no place, and the vegetable place is a gap.
  const before=candidateOf(itemOf(d.beforeRejudge,C.cucumber.title));
  let r=suggestWeeklyMenu({slots:lunch,template,candidates:[before,...others],plan:[],seed:'joint-849f083'});
  assert.equal(r.exclusions.find(e=>e.candidate.key===before.key)?.reason,'stale',d.change);
  assert.deepEqual(r.gaps.map(gap=>gap.role),['vegetable'],d.change);
  // Judged again: animal ingredients, so never the vegetable place.
  const judged=candidateOf(itemOf(d.afterRejudge,C.cucumber.title));
  assert.equal(judged.judgment.containsAnimalIngredients,true,d.change);
  r=suggestWeeklyMenu({slots:lunch,template,candidates:[judged,...others],plan:[],seed:'joint-849f083'});
  assert.ok(rolesOf(r,judged.key).every(role=>role==='any'),d.change);
  assert.deepEqual(r.gaps.map(gap=>gap.role),['vegetable'],d.change);
  // A row planned at the original: 08 reads that exact version from 05, and it is still the vegetable dish it was.
  const read=await readVersionJudgment(answering(original),original.recipeId,original.version);
  const row={date:'2026-12-14',mealType:'lunch',dishRef:`kb-${original.recipeId.replaceAll('-','')}-v${original.version}`,key:judged.key,index:0,version:original.version,judgment:read.judgment};
  r=suggestWeeklyMenu({slots:lunch,template,candidates:[judged,...others],plan:[row],seed:'joint-849f083'});
  assert.deepEqual(r.slots[0].items.filter(item=>item.key===judged.key).map(item=>[item.source,item.role]),[['existing','vegetable']],d.change);
  assert.deepEqual(r.gaps,[],d.change);
  // A lock on the original while 05 lists a derived version: reported, and the dish stays out of the week.
  r=suggestWeeklyMenu({slots:lunch,template,candidates:[judged,...others],plan:[],seed:'joint-849f083',
   locks:[{date:'2026-12-14',mealType:'lunch',key:judged.key,version:original.version,fingerprint:read.judgment.fingerprint,role:'vegetable'}]});
  assert.deepEqual(r.conflicts.map(c=>[c.kind,c.current]),[['lock-version',judged.version]],d.change);
  assert.deepEqual(rolesOf(r,judged.key),[],d.change);
 }
});

test('05’s knowledge base: 08 follows 05’s cursors, reads every eligibility block as 05 answers the same version, and reads an older judged version of a planned dish through 05’s exact-version route',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'kb-weekly-'));
 const app=await buildApp({dataDir});
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const call=async(method,path,payload,client='agent',headers={})=>{const response=await app.inject({method,url:`/api/v1${path}`,
  headers:{host:'127.0.0.1:4390',...(method==='GET'?{}:{'x-kb-client':client,'idempotency-key':randomUUID()}),...headers},...(payload===undefined?{}:{payload})});
  assert.ok(response.statusCode<300,`${method} ${path} ${response.statusCode} ${response.body}`);return response.json();};
 // 05's own loading path (tests/api/kitchen-catalog.test.mjs): save each recipe, then classify through batches.
 const saved=[];
 for(const entry of library.recipes)saved.push([entry,await call('POST','/recipes',{title:entry.title,ingredients:entry.ingredients.map(name=>({id:randomUUID(),name:{zh:name},amount:{kind:'unknown'}})),steps:[{id:randomUUID(),text:{zh:'按常规做法烹制。'}}]},'web')]);
 const generator={name:'kitchen-classify',version:'1',model:'engineering-fixture',instructions:'0'.repeat(64)};
 const item=([entry,detail])=>({subject:{kind:'recipe',recipeId:detail.id,version:detail.version},dish:{fingerprint:dishFingerprint(detail.recipe),course:entry.course,composition:entry.composition,basis:'按菜名与主料判断'}});
 for(const part of [saved.slice(0,30),saved.slice(30)])await call('POST','/kitchen/batches',{batchVersion:'1',generator,items:part.map(item)});
 // 08 asks for 100 a page; 05 is asked for 10 so that 08 has to follow 05's own cursors. Errors arrive as the page sees them.
 const asked=[];
 const request=async path=>{const url=new URL(`http://kb${path}`);
  if(url.pathname==='/kitchen/catalog'){asked.push(url.searchParams.get('cursor'));url.searchParams.set('limit','10');}
  const response=await app.inject({method:'GET',url:`/api/v1${url.pathname}${url.search}`,headers:{host:'127.0.0.1:4390'}});
  if(response.statusCode!==200)throw new KnowledgeError(response.json().error?.message??'failed',response.statusCode,response.json().error?.code);
  return {data:response.json()};};
 const candidates=await readKitchenCatalog(request);
 assert.equal(asked.length,4,'36 recipes at 10 a page');
 assert.equal(asked[0],null);assert.ok(asked.slice(1).every(cursor=>typeof cursor==='string'&&cursor.length>0));
 assert.equal(candidates.length,library.expectedCounts.recipes);
 const ids=new Map(saved.map(([,detail])=>[detail.id,detail.version]));
 for(const c of candidates)assert.equal(c.version,ids.get(c.recipeId),'the version 05 lists');
 // The rule part 1 relies on: each catalog item's eligibility block is 05's exact-version answer for the same version.
 for(const listed of (await call('GET','/kitchen/catalog?limit=100')).items){
  const {recipeId,version,course,composition,classification,...eligibility}=await call('GET',`/recipes/${listed.recipeId}/revisions/${listed.version}/eligibility`);
  assert.deepEqual(listed.eligibility,eligibility);assert.deepEqual([listed.course,listed.composition,listed.classification],[course,composition,classification]);
 }
 // Course and composition only, as 05's library is classified: valid judgments that do not say whether a dish stands
 // on its own, so no soup, main or side takes a place; staples, desserts and others never do; the one dish 05 left
 // unknown is reported as unknown.
 const week=['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18'].map(date=>({date,mealType:'lunch'}));
 const result=suggestWeeklyMenu({slots:week,template:{dishes:4,soups:1,meat:1,vegetable:1},candidates,plan:[],seed:'joint-849f083'});
 assert.deepEqual([result.counts.filled,result.gaps.length],[0,25]);
 const course=library.expectedCounts.course;
 assert.deepEqual(result.exclusions.reduce((acc,e)=>({...acc,[e.reason]:(acc[e.reason]??0)+1}),{}),
  {'standalone-unknown':course.soup+course.main+course.side,unsuitable:course.staple+course.dessert+course.other,unknown:library.expectedCounts.unknown});
 assert.equal(course.soup+course.main+course.side+course.staple+course.dessert+course.other,library.expectedCounts.classified);

 // A planned dish judged at v1 (05's engineering answers, tests/api/kitchen-eligibility.test.mjs), then edited to v2.
 const row=(zh,extra={})=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'},...extra});
 const v1=await call('POST','/recipes',{title:{zh:'工程夹具·凉拌黄瓜'},ingredients:[row('黄瓜'),row('蒜',{preparation:{zh:'拍碎'}}),row('调味料',{preparation:{zh:'盐、醋、香油调匀'}})],steps:[{id:randomUUID(),text:{zh:'黄瓜拍碎。'}},{id:randomUUID(),text:{zh:'加蒜和调味料拌匀。'}}]},'web');
 let view,cursor=null;
 do{const page=await call('GET',`/kitchen/subjects?scope=all&limit=50${cursor?`&cursor=${cursor}`:''}`);view=page.items.find(s=>s.subject.recipeId===v1.id);cursor=page.nextCursor;}while(!view&&cursor);
 const answers={黄瓜:{role:'main',animal:'none'},蒜:{role:'seasoning',animal:'none'},调味料:{role:'seasoning',animal:'none'}};
 await call('POST','/kitchen/batches',{batchVersion:'1',generator,items:[{subject:view.subject,
  dish:{fingerprint:view.dish.fingerprint,basis:'按同版菜名、用料、用途、预处理和步骤判断',course:'side',composition:'vegetable',standalone:true,containsAnimalIngredients:false,animalBasis:'用料与步骤均无动物配料'},
  rows:view.rows.map(r=>({rowId:r.rowId,fingerprint:r.fingerprint,roleBasis:'按本菜用途',identity:{status:'undetermined',reason:'本测试不判身份'},...answers[r.name.zh]}))}]});
 const judged=await call('GET',`/recipes/${v1.id}`);
 const edited=await call('PUT',`/recipes/${v1.id}`,{...judged.recipe,steps:[...judged.recipe.steps,{id:randomUUID(),text:{zh:'装盘。'}}]},'web',{'if-match':`"v${judged.version}"`});
 const now=(await readKitchenCatalog(request)).find(c=>c.recipeId===v1.id);
 assert.deepEqual([now.version,now.withheld],[edited.version,'stale'],'05 lists the edited version, not judged yet');
 const planned=await readVersionJudgment(request,v1.id,judged.version);
 assert.deepEqual(values(planned.judgment),{version:judged.version,course:'side',composition:'vegetable',standalone:true,containsAnimalIngredients:false,meatSlotEligible:false});
 const plan=[{date:'2026-12-14',mealType:'lunch',dishRef:`kb-${v1.id.replaceAll('-','')}-v${judged.version}`,key:now.key,index:0,version:judged.version,judgment:planned.judgment}];
 const monday=suggestWeeklyMenu({slots:[week[0]],template:{dishes:3,soups:1,meat:1,vegetable:1},candidates:[now],plan,seed:'joint-849f083'});
 assert.deepEqual(monday.slots[0].items.map(item=>[item.source,item.role]),[['existing','vegetable']],'the row counts at the version it fixed');
 assert.deepEqual(await readVersionJudgment(request,v1.id,99),{withheld:'missing'},'a version 05 does not have is never judged');
});

// Sol's second review of 08 (P1-2): 05's basis fingerprint left out row ids while its meat-slot verdict read the animal
// evidence by row id, so swapping two existing rows' ids handed the seasoning shrimp's evidence to the pepper. 05 binds
// the evidence to the rows it was made on (01968b2, merged with 8497df9): the swapped version is stale until judged again.
test('05’s knowledge base: a person labels a side meat; pepper is the main, shrimp only seasons it; a new version that only swaps the two rows’ ids is not a meat dish before it is judged again, and beef as the main still is',
 async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'kb-weekly-swap-'));
 const app=await buildApp({dataDir});
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const call=async(method,path,payload,client='agent',headers={})=>{const response=await app.inject({method,url:`/api/v1${path}`,
  headers:{host:'127.0.0.1:4390',...(method==='GET'?{}:{'x-kb-client':client,'idempotency-key':randomUUID()}),...headers},...(payload===undefined?{}:{payload})});
  assert.ok(response.statusCode<300,`${method} ${path} ${response.statusCode} ${response.body}`);return response.json();};
 const request=async path=>{const response=await app.inject({method:'GET',url:`/api/v1${path}`,headers:{host:'127.0.0.1:4390'}});
  if(response.statusCode!==200)throw new KnowledgeError('failed',response.statusCode);return {data:response.json()};};
 const generator={name:'kitchen-classify',version:'1',model:'engineering-fixture',instructions:'0'.repeat(64)};
 const row=(zh,extra={})=>({id:randomUUID(),name:{zh},amount:{kind:'unknown'},...extra});
 const judge=async(detail,dish,rows)=>{
  let view,cursor=null;
  do{const page=await call('GET',`/kitchen/subjects?scope=all&limit=50${cursor?`&cursor=${cursor}`:''}`);view=page.items.find(s=>s.subject.recipeId===detail.id);cursor=page.nextCursor;}while(!view&&cursor);
  await call('POST','/kitchen/batches',{batchVersion:'1',generator,items:[{subject:view.subject,dish:{fingerprint:view.dish.fingerprint,basis:'按同版菜名、用料、用途、预处理和步骤判断',...dish},
   rows:view.rows.map(r=>({rowId:r.rowId,fingerprint:r.fingerprint,roleBasis:'按本菜用途',identity:{status:'undetermined',reason:'本测试不判身份'},...rows[r.name.zh]}))}]});
  return call('GET',`/recipes/${detail.id}`);
 };
 const side=await call('POST','/recipes',{title:{zh:'工程夹具·甲·芥末老虎菜'},ingredients:[row('青椒'),row('虾皮',{preparation:{zh:'少许，提鲜'}})],steps:[{id:randomUUID(),text:{zh:'拌匀。'}}]},'web');
 const beef=await call('POST','/recipes',{title:{zh:'工程夹具·乙·韭菜土豆拌牛肉'},ingredients:[row('牛腱'),row('土豆')],steps:[{id:randomUUID(),text:{zh:'牛腱卤熟切片，与土豆拌匀。'}}]},'web');
 for(const detail of [side,beef])await call('PUT',`/recipes/${detail.id}/classification`,{composition:'meat',note:'师傅原标签'},'web',{'if-match':'"v1"'});
 const v1=await judge(side,{course:'side',composition:'mixed',standalone:true,containsAnimalIngredients:true,animalBasis:'只有虾皮且仅提鲜'},{青椒:{role:'main',animal:'none'},虾皮:{role:'seasoning',animal:'flesh'}});
 const judgedBeef=await judge(beef,{course:'side',composition:'meat',standalone:true,containsAnimalIngredients:true,animalBasis:'牛腱为主料'},{牛腱:{role:'main',animal:'flesh'},土豆:{role:'main',animal:'none'}});
 assert.equal((await readVersionJudgment(request,side.id,v1.version)).judgment.meatSlotEligible,false,'v1: shrimp only seasons it');
 // Save a version that only swaps the two rows' ids: names, roles and order stay.
 const swapped=structuredClone(v1.recipe);const [a,b]=swapped.ingredients;[a.id,b.id]=[b.id,a.id];
 const v2=await call('PUT',`/recipes/${side.id}`,swapped,'web',{'if-match':`"v${v1.version}"`});
 const read=await readVersionJudgment(request,side.id,v2.version);
 t.diagnostic(`v${v2.version}: ${JSON.stringify(read)}`);
 assert.ok(!('judgment' in read)||read.judgment.meatSlotEligible!==true,'the swapped version is never a meat dish on the old evidence');
 const lunch=[{date:'2026-12-14',mealType:'lunch'}];
 const listed=(await readKitchenCatalog(request)).filter(c=>c.recipeId===side.id);
 const r=suggestWeeklyMenu({slots:lunch,template:{dishes:1,soups:0,meat:1,vegetable:0},candidates:listed,plan:[],seed:'swap'});
 assert.deepEqual(r.gaps.map(gap=>gap.role),['meat'],'the meat place stays a gap');
 const withBeef=suggestWeeklyMenu({slots:lunch,template:{dishes:1,soups:0,meat:1,vegetable:0},candidates:(await readKitchenCatalog(request)),plan:[],seed:'swap'});
 assert.deepEqual(withBeef.slots[0].items.map(item=>[item.key,item.role]),[[`recipe:${beef.id}`,'meat']],`beef as the main is still the meat dish (v${judgedBeef.version})`);
});

// Part 3. 05's counterexample record (fixtures/05-counterexamples-replay.json, replayed by helpers/replay-05-record.mjs): each
// case in its own knowledge base, every step compared with the record. At each read of a dish's current version, the dish
// alone in one lunch (2026-12-14, three dishes and a soup, at least one meat and one vegetable, seed engineering: Astra's
// method) goes where 05's answer puts it, the exact version and the catalog item reading alike; a version read after the
// dish moved on is planned there and counts by its own judgment. The dish a case ends with, frozen as the Worker freezes it
// (readDependencies, then recipeMaterializationFiles) and listed for shopping (list v2), gives one row per standard
// ingredient with exactly the recipe rows bound to it, every unbound row on its own. plan-joint-stack.test.mjs runs the same
// record through the production page and the real Worker.
const counterexamples=JSON.parse(await readFile(join(here,'fixtures/05-counterexamples-replay.json'),'utf8'));
async function recordLibrary(t){
 const dataDir=await mkdtemp(join(tmpdir(),'kb-weekly-record-'));
 let app=await buildApp({dataDir});
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const call=async(method,path,body,client='web',extra={})=>{const response=await app.inject({method,url:`/api/v1${path}`,
  headers:{host:'127.0.0.1:4390',...(method==='GET'?{}:{'x-kb-client':client,'idempotency-key':randomUUID()}),...extra},...(body===undefined?{}:{payload:body})});
  assert.ok(response.statusCode<300,`${method} ${path} ${response.statusCode} ${response.body.slice(0,300)}`);return response.json();};
 const request=async path=>{const response=await app.inject({method:'GET',url:`/api/v1${path}`,headers:{host:'127.0.0.1:4390'}});
  if(response.statusCode!==200)throw new KnowledgeError(response.json().error?.message??'failed',response.statusCode,response.json().error?.code);return {data:response.json()};};
 const detail=id=>call('GET',`/recipes/${id}`);
 // What 08 makes of the dish now: 05's answer for its current version, per exact version and from the catalog, and the week.
 const week=async id=>{
  const d=await detail(id),eligibility=await call('GET',`/recipes/${id}/revisions/${d.version}/eligibility`);
  const exact=await readVersionJudgment(request,id,d.version),listed=(await readKitchenCatalog(request)).find(c=>c.recipeId===id);
  const r=suggestWeeklyMenu({slots:lunch,template,candidates:[listed],plan:[],seed:'engineering'});
  return {version:d.version,roles:d.recipe.ingredients.map(row=>row.role??'unspecified'),ingredientIds:d.recipe.ingredients.map(row=>row.ingredientId??null),
   eligibility,listed,exactVsCatalog:listed.version===d.version&&isDeepStrictEqual(exact,listed.judgment?{judgment:listed.judgment}:{withheld:listed.withheld}),
   assigned:rolesOf(r,listed.key),gaps:r.gaps.map(g=>g.role)};
 };
 // The Worker's freeze of one version (readDependencies, then recipeMaterializationFiles) and its one meal listed for shopping.
 const shopping=async(id,version)=>{
  const revision=await call('GET',`/recipes/${id}/revisions/${version}`),ingredients=[];
  for(const ingredientId of [...new Set(revision.recipe.ingredients.map(row=>row.ingredientId).filter(Boolean))].sort()){
   const current=await call('GET',`/ingredients/${ingredientId}`),pinned=await call('GET',`/ingredients/${ingredientId}/revisions/${current.version}`);
   ingredients.push({id:ingredientId,version:pinned.version,ingredient:pinned.ingredient,...(typeof pinned.createdAt==='string'?{createdAt:pinned.createdAt}:{})});
  }
  const frozen=await recipeMaterializationFiles(revision,{ingredients,techniques:[]});
  const inputs={menuPlans:{week:{meals:[{date:'2026-12-14',mealType:'lunch',dishRef:frozen.dishRef}]}},
   dishes:{[frozen.dishRef]:JSON.parse(frozen.files.find(file=>file.path===`data/dishes/${frozen.dishRef}.json`).text)},
   ingredients:Object.fromEntries(frozen.files.filter(file=>file.path.startsWith('data/ingredients/')).map(file=>[file.path.slice(17,-5),JSON.parse(file.text)])),techniques:[]};
  const selection=[{menuPlanRef:'week',date:'2026-12-14',mealType:'lunch'}];
  const list=createShoppingList('engineering',{sourceRevision:'0'.repeat(40),selection},inputs,'2'),{items,issues}=collectIngredientReferences(inputs,selection,'canonical');
  assert.deepEqual(list.items.map(item=>item.ingredientRef),items.map(item=>item.ingredientRef));
  return {revision,items:items.map(item=>({ref:item.ingredientRef,sources:item.sources.map(s=>`${s.dishRef}#${s.componentIndex+1}`)})).sort((x,y)=>x.ref.localeCompare(y.ref)),issues:issues.map(i=>i.code)};
 };
 return {call,request,detail,week,shopping,reopen:async()=>{await app.close();app=await buildApp({dataDir});},dbPath:()=>app.kbConfig.dbPath};
}
const shownList=(items,n)=>items.map(item=>`${[...n.values].find(([,v])=>item.ref===`kbci-${v.replaceAll('-','')}`)?.[0]??'unbound'} ← ${item.sources.map(s=>s.split('#')[1]).join(',')}`).join('; ');

for(const [key,c] of Object.entries(counterexamples.cases))test(`05 counterexample ${key}, recorded on ${counterexamples.head.slice(0,7)}: every step reads as 05 recorded it; at each current version the dish goes where 05's answer puts it, a version read after the dish moved on counts by its own judgment, and the final dish lists each standard ingredient once with exactly its rows`,async t=>{
 const k=await recordLibrary(t);
 const n=await replayCase(k,key,c,kitchenInput,async({step,op,answer,label,n})=>{
  if(op.op!=='read'||op.what!=='eligibility')return;
  const id=n.get(op.recipe),current=(await k.detail(id)).version;
  if(op.version===current){
   const w=await k.week(id);
   assert.ok(w.exactVsCatalog,`${label}: the exact version and the catalog read alike`);
   assert.deepEqual(w.assigned,placeFor(answer),`${label}: where 05's answer puts it`);
   t.diagnostic(`${key} · step ${step} · v${op.version} 05 ${answer.status} ${answer.course??'-'}/${answer.composition??'-'} meat ${answer.meatSlotEligible} · 08 placed ${w.assigned.join('/')||'none'}`);
  }else if(answer.status==='valid'){
   const planned=await readVersionJudgment(k.request,id,op.version),listed=(await readKitchenCatalog(k.request)).find(x=>x.recipeId===id);
   const row={date:'2026-12-14',mealType:'lunch',dishRef:`kb-${id.replaceAll('-','')}-v${op.version}`,key:listed.key,index:0,version:op.version,judgment:planned.judgment};
   const placed=suggestWeeklyMenu({slots:lunch,template,candidates:[listed],plan:[row],seed:'engineering'}).slots[0].items.filter(item=>item.key===listed.key).map(item=>[item.source,item.role]);
   assert.deepEqual(placed,placeFor(answer).map(role=>['existing',role]),`${label}: planned at v${op.version} it counts by its own judgment`);
   t.diagnostic(`${key} · step ${step} · planned v${op.version} (now v${current}) 05 ${answer.status} meat ${answer.meatSlotEligible} · 08 ${placed.map(p=>p.join(' ')).join('; ')}`);
  }
 });
 const id=n.get(c.ops.find(op=>op.final).recipe),w=await k.week(id),e=w.eligibility;
 assert.deepEqual(n.tokenize({version:w.version,roles:w.roles,ingredientIds:w.ingredientIds,status:e.status,course:e.course,composition:e.composition,standalone:e.standalone,containsAnimalIngredients:e.containsAnimalIngredients,meatSlotEligible:e.meatSlotEligible}),c.final,`${key}: the final the record names`);
 assert.ok(w.exactVsCatalog,key);
 assert.deepEqual([w.assigned,w.gaps],[placeFor(e),PLACES.filter(p=>!placeFor(e).includes(p))],`${key}: where 05's answer puts it; a person's meat label grants nothing`);
 const list=await k.shopping(id,w.version);
 assert.deepEqual(list.items,groupsFor([{dishRef:`kb-${id.replaceAll('-','')}-v${w.version}`,recipeId:id,revision:list.revision}]),`${key}: the list follows 05's bindings`);
 assert.deepEqual(list.issues,[],key);
 t.diagnostic(`${key} · final v${w.version} 05 ${e.status} ${e.course??'-'}/${e.composition??'-'} meat ${e.meatSlotEligible} · 08 placed ${w.assigned.join('/')||'none'} gaps ${w.gaps.join('/')} · list ${shownList(list.items,n)}`);
});
