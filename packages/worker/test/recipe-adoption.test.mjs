import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeRepo, makeEnv, bearer, call, WORKER } from './helpers.mjs';
// The fixture's former approval record is only used here as the KB's ingredient and technique revisions.
const { detail, approval } = JSON.parse(readFileSync(new URL('./fixtures/adoption-contract.json',import.meta.url)));
const dependencies = approval.dependencies;
const materialization = await import('../dist/knowledge-materialization.js');
const { validateEntity } = await import('../dist/validate.js');
const worker = (await import(WORKER)).default;

test('a saved revision freezes with the canonical ingredient and technique revisions it uses, without any approval',async()=>{
  const fixed=await materialization.recipeMaterializationFiles(detail,dependencies);
  const dish=JSON.parse(fixed.files.find(f=>f.path===`data/dishes/${fixed.dishRef}.json`).text);
  const mapped=JSON.parse(fixed.files.find(f=>f.path.startsWith('data/ingredients/kbi-52d195')).text);
  assert.equal(mapped.schemaVersion,'3');assert.equal(mapped.baseUnit,undefined);
  assert.equal(mapped.canonicalIngredientId,dependencies.ingredients[0].id);
  assert.equal(dish.components[0].canonicalIngredientId,mapped.canonicalIngredientId);
  assert.match(dish.components[0].prep.techniqueRef,/^kbt-/);
  assert.equal(dish.components[0].prep.timing,'before-service');
  assert.equal(dish.components[1].qty,undefined);assert.equal(dish.components[1].prep,undefined);
  // ADR-0011: nothing about review or approval is published with the dish.
  for(const key of ['candidateId','approvalHash','originKind','originalRecipeVersion','review','sourceGapCount'])assert.equal(dish.provenance[key],undefined,key);
  assert.equal(validateEntity('dish',dish).valid,true);
  assert.equal(validateEntity('ingredient',mapped).valid,true);
  assert(!fixed.files.map(f=>f.text).join('').includes('PRIVATE_TEST_NOTE'));
  assert.deepEqual(await materialization.recipeMaterializationFiles(detail,dependencies),fixed,'same inputs, same files');
  // The dependencies must be exactly the ones the revision uses, unchanged.
  await assert.rejects(()=>materialization.recipeMaterializationFiles(detail,{...dependencies,ingredients:[]}));
  await assert.rejects(()=>materialization.recipeMaterializationFiles(detail,{...dependencies,techniques:dependencies.techniques.map(t=>({...t,technique:{...t.technique,name:{zh:'changed'}}}))}));
});

const CANDIDATE='3c1f5b2e-7d4a-4e8b-9f60-1a2b3c4d5e6f';
/**
 * The KB answers each revision by its number: the fixture's ingredient revision, and after rename() a renamed next
 * one, like 生姜 → 鲜姜. A recipe revision exists up to the current one. `missingHistory` models a KB that can no
 * longer return an older ingredient revision.
 */
function knowledgeBase(seen,{missingHistory=false,candidate={},nullHistory=false,nulls={},unknownsAt,patch}={}){
  const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
  const revisions=new Map(dependencies.ingredients.map(d=>[d.id,new Map([[d.version,{ingredient:d.ingredient,createdAt:d.createdAt}]])]));
  const current=new Map(dependencies.ingredients.map(d=>[d.id,d.version]));
  let recipeCurrent=1,archived=false;
  const techniqueCurrent=new Map();
  const fetch=async url=>{
    const path=new URL(String(url)).pathname;seen.push(path);
    const adoption=/\/recipes\/[0-9a-f-]{36}\/revisions\/(\d+)\/adoption$/.exec(path);
    if(adoption)return json(nulls.adoption?null:{recipeId:detail.id,recipeVersion:Number(adoption[1]),current:{version:recipeCurrent,archived},kitchenApproval:null});
    const revision=/\/recipes\/[0-9a-f-]{36}\/revisions\/(\d+)$/.exec(path);
    if(revision){
      const v=Number(revision[1]);if(v>recipeCurrent)return json({error:{code:'REVISION_NOT_FOUND'}},404);
      const own={...structuredClone(detail),version:v};
      // A version with a "not said in the video" item that is not sorted yet cannot be fixed (ADR-0012 §11).
      if(v===unknownsAt)own.recipe.unknowns=[{text:'火候没说清'}];
      patch?.(own);
      return json(own);
    }
    if(path.endsWith(`/favorites/candidates/${CANDIDATE}`))return json(nulls.candidate?null:{id:CANDIDATE,status:'approved',recipeId:detail.id,recipeVersion:1,...candidate});
    const dep=/\/api\/v1\/(ingredients|techniques)\/([0-9a-f-]{36})(?:\/revisions\/(\d+))?$/.exec(path);
    if(dep){
      const [,kind,id,asked]=dep;
      if(kind==='ingredients'){
        const version=asked?Number(asked):current.get(id),found=revisions.get(id)?.get(version);
        if(!asked&&nulls.ingredient)return json(null);
        if(nullHistory&&version!==current.get(id))return json(null);
        if(!found||(missingHistory&&version!==current.get(id)))return json({error:{code:'INGREDIENT_REVISION_NOT_FOUND'}},404);
        return json({id,version,ingredient:found.ingredient,createdAt:found.createdAt});
      }
      const technique=dependencies.techniques.find(x=>x.id===id).technique,latest=techniqueCurrent.get(id)??1,version=asked?Number(asked):latest;
      if(version>latest)return json({error:{code:'TECHNIQUE_REVISION_NOT_FOUND'}},404);
      return json({id,version,technique:version===1?technique:{...technique,name:{zh:'切丝（改名）'}},createdAt:'2026-10-05T00:00:00.000Z'});
    }
    return json(detail);
  };
  return {fetch,
    rename(){const d=dependencies.ingredients[0],next=current.get(d.id)+1;revisions.get(d.id).set(next,{ingredient:{...d.ingredient,name:{zh:'小米辣（改名）'}},createdAt:'2026-12-14T00:00:00.000Z'});current.set(d.id,next);return next;},
    renameTechnique(){const id=dependencies.techniques[0].id;techniqueCurrent.set(id,2);return 2;},
    saveRecipeVersion(){return ++recipeCurrent;},archive(value=true){archived=value;}};
}

test('a chef freezes a saved revision with no stored approval; a buyer cannot; the frozen files are never rewritten',async()=>{
  const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
  const seen=[],kb=knowledgeBase(seen);
  const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
  const route=`/knowledge-materializations/recipes/${detail.id}`;
  assert.equal((await call(worker,env,'POST',route,{headers:bearer('buyer'),body:{recipeVersion:1}})).status,403);
  assert.equal(seen.length,0);
  const fixed=await call(worker,env,'POST',route,{headers:bearer('chef'),body:{recipeVersion:1}});
  assert.equal(fixed.status,200,JSON.stringify(fixed.body));
  assert.equal(fixed.body.recipeId,detail.id);
  const ingredient=dependencies.ingredients[0],technique=dependencies.techniques[0];
  for(const path of [`/api/v1/ingredients/${ingredient.id}`,`/api/v1/ingredients/${ingredient.id}/revisions/${ingredient.version}`,`/api/v1/techniques/${technique.id}`,`/api/v1/techniques/${technique.id}/revisions/1`])
    assert(seen.includes(path),`read ${path}`);
  assert.equal(JSON.parse(repo.fileText('data/techniques.json')).length,1);
  const dish=JSON.parse(repo.fileText(`data/dishes/${fixed.body.dishRef}.json`));
  assert.equal(dish.components[0].canonicalIngredientVersion,ingredient.version);
  assert.equal((await call(worker,env,'POST',route,{headers:bearer('chef'),body:{recipeVersion:1}})).body.unchanged,true);
});

test('same version again after the ingredient is renamed: both routes check the first pinned revisions and replay unchanged',async()=>{
  const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
  const seen=[],kb=knowledgeBase(seen);
  const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
  const route=`/knowledge-materializations/recipes/${detail.id}`,ingredient=dependencies.ingredients[0];
  const first=await call(worker,env,'POST',route,{headers:bearer('chef'),body:{recipeVersion:1}});
  assert.equal(first.status,200,JSON.stringify(first.body));
  const dishPath=`data/dishes/${first.body.dishRef}.json`,dishText=repo.fileText(dishPath);
  const renamed=kb.rename();
  const head=repo.head,writes=repo.writeCalls().length;seen.length=0;
  for(const [path,body] of [[route,{recipeVersion:1}],[`/knowledge-materializations/${CANDIDATE}`,{}]]){
    const again=await call(worker,env,'POST',path,{headers:bearer('chef'),body});
    assert.equal(again.status,200,`${path} ${JSON.stringify(again.body)}`);
    assert.equal(again.body.unchanged,true,path);
    assert.equal(again.body.dishRef,first.body.dishRef);
    assert.equal(again.body.snapshotHash,first.body.snapshotHash,'the original hash, not one built from the renamed ingredient');
    assert.equal(again.body.commit,head);
  }
  assert.equal(repo.head,head,'no commit');
  assert.equal(repo.writeCalls().length,writes,'no write call at all');
  assert.equal(repo.fileText(dishPath),dishText);
  // The first pinned revision was read back by number; the renamed one never became part of this dish.
  assert(seen.includes(`/api/v1/ingredients/${ingredient.id}/revisions/${ingredient.version}`));
  assert(!seen.includes(`/api/v1/ingredients/${ingredient.id}/revisions/${renamed}`));
  // A new recipe revision saved after the rename is frozen for the first time with the renamed ingredient.
  const v2=kb.saveRecipeVersion();
  const next=await call(worker,env,'POST',route,{headers:bearer('chef'),body:{recipeVersion:v2}});
  assert.equal(next.status,200,JSON.stringify(next.body));
  assert.equal(next.body.unchanged,false);
  assert.notEqual(next.body.snapshotHash,first.body.snapshotHash);
  assert.equal(JSON.parse(repo.fileText(`data/dishes/${next.body.dishRef}.json`)).components[0].canonicalIngredientVersion,renamed);
  assert.equal(JSON.parse(repo.fileText(dishPath)).components[0].canonicalIngredientVersion,ingredient.version);
});

test('same version again after a technique is renamed: both routes and the check take the first technique from the dish’s own commit; one that cannot be shown is refused',async()=>{
  const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
  const seen=[],kb=knowledgeBase(seen);
  const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
  const route=`/knowledge-materializations/recipes/${detail.id}`,paths=[[route,{recipeVersion:1}],[`/knowledge-materializations/${CANDIDATE}`,{}]];
  const first=await call(worker,env,'POST',route,{headers:bearer('chef'),body:{recipeVersion:1}});
  assert.equal(first.status,200,JSON.stringify(first.body));
  kb.renameTechnique();
  const head=repo.head,writes=repo.writeCalls().length;seen.length=0;
  for(const [path,body] of paths){
    const again=await call(worker,env,'POST',path,{headers:bearer('chef'),body});
    assert.equal(again.status,200,`${path} ${JSON.stringify(again.body)}`);
    assert.deepEqual([again.body.unchanged,again.body.dishRef,again.body.snapshotHash],[true,first.body.dishRef,first.body.snapshotHash],path);
  }
  const checked=await call(worker,env,'GET',`${route}/versions/1`,{headers:bearer('chef')});
  assert.deepEqual([checked.status,checked.body.state,checked.body.snapshotHash],[200,'fixed',first.body.snapshotHash]);
  assert.deepEqual([repo.head,repo.writeCalls().length],[head,writes],'nothing written');
  assert(!seen.some(path=>path.includes('/techniques/')),'the renamed technique is never read for this version');
  // The technique list at the head no longer holds the first technique: it cannot be shown to be the original.
  const files=Object.fromEntries([...repo.trees.get(repo.commits.get(repo.head).tree).keys()].map(p=>[p,repo.fileText(p)]));
  files['data/techniques.json']='[]';repo.commit(files);
  const before=repo.writeCalls().length;
  for(const [path,body] of paths){
    const refused=await call(worker,env,'POST',path,{headers:bearer('chef'),body});
    assert.equal(refused.status,409,path);assert.equal(refused.body.errors[0].code,'fixed_snapshot_unverifiable');
  }
  assert.equal((await call(worker,env,'GET',`${route}/versions/1`,{headers:bearer('chef')})).status,409);
  assert.equal(repo.writeCalls().length,before,'refused without writing');
});

test('same version again when the first pinned ingredient revision cannot be read: refused, nothing written, never rebuilt from the latest',async()=>{
  const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
  const seen=[],kb=knowledgeBase(seen,{missingHistory:true});
  const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
  const route=`/knowledge-materializations/recipes/${detail.id}`;
  const first=await call(worker,env,'POST',route,{headers:bearer('chef'),body:{recipeVersion:1}});
  assert.equal(first.status,200,JSON.stringify(first.body));
  kb.rename();
  const head=repo.head,writes=repo.writeCalls().length;
  for(const [path,body] of [[route,{recipeVersion:1}],[`/knowledge-materializations/${CANDIDATE}`,{}]]){
    const again=await call(worker,env,'POST',path,{headers:bearer('chef'),body});
    assert.equal(again.status,409,`${path} ${JSON.stringify(again.body)}`);
  }
  assert.equal(repo.head,head);
  assert.equal(repo.writeCalls().length,writes);
});

test('the candidate route fixes the organized version saved with the receipt; a named version stays; a bad value is refused',async()=>{
  // Saved as v1 (the source), organized as v2 in the same transaction, then edited to v3.
  const fresh=(candidate)=>{const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});const seen=[],kb=knowledgeBase(seen,{candidate});kb.saveRecipeVersion();kb.saveRecipeVersion();
    return {repo,seen,env:makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch}).env};};
  const dishOf=v=>`kb-${detail.id.replaceAll('-','')}-v${v}`;
  let f=fresh({effectiveRecipeVersion:2});
  const organized=await call(worker,f.env,'POST',`/knowledge-materializations/${CANDIDATE}`,{headers:bearer('chef'),body:{}});
  assert.equal(organized.status,200,JSON.stringify(organized.body));
  assert.equal(organized.body.recipeVersion,2);assert.equal(organized.body.dishRef,dishOf(2));
  assert(f.seen.includes(`/api/v1/recipes/${detail.id}/revisions/2`)&&!f.seen.includes(`/api/v1/recipes/${detail.id}/revisions/3`),'never the latest');
  // The same request again replays; an explicit v1 is respected.
  assert.equal((await call(worker,f.env,'POST',`/knowledge-materializations/${CANDIDATE}`,{headers:bearer('chef'),body:{}})).body.unchanged,true);
  const named=await call(worker,f.env,'POST',`/knowledge-materializations/${CANDIDATE}`,{headers:bearer('chef'),body:{recipeVersion:1}});
  assert.equal(named.status,200);assert.equal(named.body.dishRef,dishOf(1));
  // The recipe route with v2 while v3 is current still fixes v2.
  const direct=await call(worker,f.env,'POST',`/knowledge-materializations/recipes/${detail.id}`,{headers:bearer('chef'),body:{recipeVersion:2}});
  assert.equal(direct.status,200);assert.equal(direct.body.dishRef,dishOf(2));assert.equal(direct.body.unchanged,true);
  // Without the field (an older receipt) the source version is kept.
  f=fresh({});
  assert.equal((await call(worker,f.env,'POST',`/knowledge-materializations/${CANDIDATE}`,{headers:bearer('chef'),body:{}})).body.dishRef,dishOf(1));
  // A bad value is refused before anything is read or written.
  for(const bad of [0,'2',1.5,null]){
    f=fresh({effectiveRecipeVersion:bad});const head=f.repo.head;
    const refused=await call(worker,f.env,'POST',`/knowledge-materializations/${CANDIDATE}`,{headers:bearer('chef'),body:{}});
    assert.equal(refused.status,422,`${JSON.stringify(bad)} ${JSON.stringify(refused.body)}`);
    assert.equal(f.repo.head,head);assert(!f.seen.some(path=>path.includes('/revisions/')),'no revision read');
  }
});

test('a frozen dish or a historical revision that is not an object is refused as unverifiable on both routes, never a server error',async()=>{
  for(const broken of ['dish','history']){
    const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
    const seen=[],kb=knowledgeBase(seen,{nullHistory:broken==='history'});
    const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
    const route=`/knowledge-materializations/recipes/${detail.id}`;
    const first=await call(worker,env,'POST',route,{headers:bearer('chef'),body:{recipeVersion:1}});
    assert.equal(first.status,200,JSON.stringify(first.body));
    if(broken==='dish'){
      const files=Object.fromEntries([...repo.trees.get(repo.commits.get(repo.head).tree).keys()].map(p=>[p,repo.fileText(p)]));
      repo.commit({...files,[`data/dishes/${first.body.dishRef}.json`]:'null'});
    }else kb.rename();
    const head=repo.head,writes=repo.writeCalls().length;
    for(const [path,body] of [[route,{recipeVersion:1}],[`/knowledge-materializations/${CANDIDATE}`,{}]]){
      const again=await call(worker,env,'POST',path,{headers:bearer('chef'),body});
      assert.equal(again.status,409,`${broken} ${path} ${JSON.stringify(again.body)}`);
    }
    const checked=await call(worker,env,'GET',`/knowledge-materializations/recipes/${detail.id}/versions/1`,{headers:bearer('chef')});
    assert.equal(checked.status,409,`${broken} check ${JSON.stringify(checked.body)}`);
    assert.equal(repo.head,head);assert.equal(repo.writeCalls().length,writes);
  }
});

test('answers from the knowledge base that are not objects are refused as incomplete, never a server error',async()=>{
  for(const key of ['adoption','candidate','ingredient']){
    const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
    const kb=knowledgeBase([],{nulls:{[key]:true}});
    const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
    const path=key==='candidate'?`/knowledge-materializations/${CANDIDATE}`:`/knowledge-materializations/recipes/${detail.id}`;
    const response=await call(worker,env,'POST',path,{headers:bearer('chef'),body:key==='candidate'?{}:{recipeVersion:1}});
    assert.equal(response.status,422,`${key} ${JSON.stringify(response.body)}`);
    assert.equal(repo.writeCalls().length,0);
  }
});

test('a weekly fix names the snapshot it was shown: a renamed ingredient or technique, or a first fix made meanwhile, is refused before anything is written; the same request after a lost answer replays',async()=>{
  const route=`/knowledge-materializations/recipes/${detail.id}`;
  const fresh=()=>{const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});const kb=knowledgeBase([]);
    return {repo,kb,env:makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch}).env};};
  const check=env=>call(worker,env,'GET',`${route}/versions/1`,{headers:bearer('chef')});
  const fix=(env,body)=>call(worker,env,'POST',route,{headers:bearer('chef'),body});
  for(const change of ['rename','renameTechnique']){
    const {repo,kb,env}=fresh();
    const shown=(await check(env)).body;
    assert.equal(shown.state,'new');
    kb[change]();
    const head=repo.head,writes=repo.writeCalls().length;
    const refused=await fix(env,{recipeVersion:1,expectedSnapshotHash:shown.snapshotHash});
    assert.equal(refused.status,409,`${change} ${JSON.stringify(refused.body)}`);
    assert.equal(refused.body.errors[0].code,'snapshot_changed');
    assert.ok(refused.body.errors[0].messages.en&&refused.body.errors[0].messages.uk,'worded in three languages');
    assert.deepEqual([repo.head,repo.writeCalls().length],[head,writes],`${change}: nothing written`);
    const now=(await check(env)).body;
    assert.equal(now.state,'new','the version is still not fixed');assert.notEqual(now.snapshotHash,shown.snapshotHash);
    const fixed=await fix(env,{recipeVersion:1,expectedSnapshotHash:now.snapshotHash});
    assert.deepEqual([fixed.status,fixed.body.snapshotHash,fixed.body.unchanged],[200,now.snapshotHash,false],'what is checked now can be fixed');
  }
  {// Someone fixes the version first, after the ingredient changed: the snapshot shown is not the one fixed.
    const {repo,kb,env}=fresh();
    const shown=(await check(env)).body;kb.rename();
    assert.equal((await fix(env,{recipeVersion:1})).status,200);
    const writes=repo.writeCalls().length;
    const refused=await fix(env,{recipeVersion:1,expectedSnapshotHash:shown.snapshotHash});
    assert.deepEqual([refused.status,refused.body.errors[0].code],[409,'snapshot_changed']);
    assert.equal(repo.writeCalls().length,writes);
  }
  {// The answer to a successful fix is lost: the same request again is answered unchanged with the same snapshot.
    const {repo,env}=fresh();
    const shown=(await check(env)).body;
    assert.equal((await fix(env,{recipeVersion:1,expectedSnapshotHash:shown.snapshotHash})).status,200);
    const writes=repo.writeCalls().length;
    const again=await fix(env,{recipeVersion:1,expectedSnapshotHash:shown.snapshotHash});
    assert.deepEqual([again.status,again.body.unchanged,again.body.snapshotHash],[200,true,shown.snapshotHash]);
    assert.equal(repo.writeCalls().length,writes);
  }
  {const {env}=fresh();assert.equal((await fix(env,{recipeVersion:1,expectedSnapshotHash:'abc'})).status,400,'a malformed snapshot is a bad request');}
});

test('a null inside media, assets, ingredients or steps, or an image address that is not text, is refused as incomplete on the check and on both fixing routes, never a server error',async()=>{
  const asset='11111111-1111-4111-8111-111111111111';
  for(const [name,patch] of [['media',d=>{d.media=[null];}],['assets',d=>{d.recipe.assets=[null];}],['ingredients',d=>{d.recipe.ingredients=[null];}],
    ['steps',d=>{d.recipe.steps=[null];}],['image url',d=>{d.recipe.assets=[{assetId:asset,role:'cover'}];d.media=[{assetId:asset,kind:'image',status:'ready',url:7}];}]]){
    const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
    const kb=knowledgeBase([],{patch});
    const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
    const route=`/knowledge-materializations/recipes/${detail.id}`,writes=repo.writeCalls().length;
    for(const [method,path,body] of [['GET',`${route}/versions/1`],['POST',route,{recipeVersion:1}],['POST',`/knowledge-materializations/${CANDIDATE}`,{}]]){
      const res=await call(worker,env,method,path,{headers:bearer('chef'),...(body?{body}:{})});
      assert.equal(res.status,422,`${name}: ${method} ${path} ${res.status} ${JSON.stringify(res.body)}`);
      assert.equal(res.body.errors[0].code,'invalid_source',name);
    }
    assert.equal(repo.writeCalls().length,writes,`${name}: nothing written`);
  }
});

test('the read-only check runs the same verdict as fixing and never writes: new, fixed, renamed, refused, archived, repair',async()=>{
  const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]'});
  const seen=[],kb=knowledgeBase(seen,{unknownsAt:3});
  const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch});
  const check=(v,role='chef')=>call(worker,env,'GET',`/knowledge-materializations/recipes/${detail.id}/versions/${v}`,{headers:bearer(role)});
  const fix=v=>call(worker,env,'POST',`/knowledge-materializations/recipes/${detail.id}`,{headers:bearer('chef'),body:{recipeVersion:v}});
  assert.equal((await check(1,'buyer')).status,403);
  const head0=repo.head;
  const fresh=await check(1);
  assert.equal(fresh.status,200,JSON.stringify(fresh.body));
  assert.equal(fresh.body.state,'new');assert.match(fresh.body.snapshotHash,/^[0-9a-f]{64}$/);
  assert.equal(repo.head,head0);assert.equal(repo.writeCalls().length,0,'checking writes nothing');
  // Fixing gives the hash the check announced; checking again finds it fixed.
  const fixed=await fix(1);
  assert.equal(fixed.body.snapshotHash,fresh.body.snapshotHash);
  const writes=repo.writeCalls().length,head1=repo.head;
  const again=await check(1);
  assert.deepEqual([again.body.state,again.body.snapshotHash,again.body.dishRef],['fixed',fresh.body.snapshotHash,fixed.body.dishRef]);
  // After the ingredient is renamed the fixed version still checks out with its first revisions.
  kb.rename();
  const renamed=await check(1);
  assert.deepEqual([renamed.status,renamed.body.state,renamed.body.snapshotHash],[200,'fixed',fresh.body.snapshotHash]);
  // A new version is checked against today's ingredient: a different basis than v1.
  kb.saveRecipeVersion();
  const v2=await check(2);
  assert.equal(v2.body.state,'new');assert.notEqual(v2.body.snapshotHash,fresh.body.snapshotHash);
  // A version with an unsorted "not said" item is refused by the check exactly as fixing refuses it.
  kb.saveRecipeVersion();
  const refused=await check(3);
  assert.equal(refused.status,422);assert.equal(refused.body.errors[0].code,'recipe_unknowns_unclassified');
  assert.equal((await fix(3)).status,422);
  // Archived: a new version is refused, the complete fixed one still checks out, a missing part cannot be repaired.
  kb.archive();
  assert.equal((await check(2)).status,409);
  assert.equal((await check(1)).body.state,'fixed');
  // The full history still replays on both the check and the fix, and the answer says the recipe is archived.
  assert.equal((await check(1)).body.archived,true);
  const archivedReplay=await fix(1);
  assert.deepEqual([archivedReplay.status,archivedReplay.body.unchanged,archivedReplay.body.archived],[200,true,true]);
  const files=Object.fromEntries([...repo.trees.get(repo.commits.get(repo.head).tree).keys()].map(p=>[p,repo.fileText(p)]));
  const ingredientFile=Object.keys(files).find(p=>p.startsWith('data/ingredients/kbi-'));
  delete files[ingredientFile];repo.commit(files);
  assert.equal((await check(1)).status,409);
  kb.archive(false);
  const repair=await check(1);
  assert.deepEqual([repair.status,repair.body.state,repair.body.snapshotHash],[200,'repair',fresh.body.snapshotHash]);
  assert.equal(repo.writeCalls().length,writes,'no check wrote anything');
  assert.notEqual(head1,undefined);
});

// knowledge-base.md 394f8d0, Sol's sixth review of 08 (item 1 and its supplement): the plan write itself keeps an archived
// recipe in the rows a saved plan already had. New rows are counted by date, meal and dish against the plan saved at that
// head, so a row moved to another day, an extra row in the same meal or another day are new; servings edits are not.
test('a plan keeps a dish whose recipe is archived now only in the rows it already had: a new day, meal or extra row is refused before writing (422) for the chef and the Mac purchase account; servings edits and menu-repository dishes save; an unreadable state holds only new rows',async()=>{
  const { GitHubClient } = await import('../dist/github.js');
  const { makeFetch, REPO, API } = await import('./helpers.mjs');
  const repo=new FakeRepo();repo.commit({'data/techniques.json':'[]','data/dishes/tomato-egg.json':JSON.stringify({schemaVersion:'3',name:{zh:'番茄炒蛋'}})});
  const seen=[],kb=knowledgeBase(seen);
  const LOCAL_REPOSITORY=new GitHubClient({repo:REPO,branch:'main',apiBase:API,token:'pat-not-a-real-token',fetch:makeFetch(repo)});
  const {env}=makeEnv(repo,{KNOWLEDGE_BASE_URL:'http://127.0.0.1:4390',__knowledgeFetch:kb.fetch,LOCAL_REPOSITORY});
  const fixed=await call(worker,env,'POST',`/knowledge-materializations/recipes/${detail.id}`,{headers:bearer('chef'),body:{recipeVersion:1}});
  assert.equal(fixed.status,200,JSON.stringify(fixed.body));
  const ref=fixed.body.dishRef,PATH='data/menu-plans/week-2026-51.json';
  const row=(date,dishRef=ref,extra={})=>({date,mealType:'lunch',dishRef,...extra});
  let sha=null;
  const save=async(meals,{role='chef',to=env}={})=>{
    const r=await call(worker,to,'POST','/plan/week-2026-51',{headers:{...bearer(role),...(sha?{'If-Match':`"${sha}"`}:{'If-None-Match':'*'})},
      body:{schemaVersion:'3',name:{zh:'第 51 周'},dateRange:{start:'2026-12-14',end:'2026-12-20'},meals}});
    if(r.status===200)sha=r.body.blobSha;
    return r;};
  const reads=()=>seen.filter(path=>path.endsWith('/adoption')).length;
  // Placed while the recipe is in use: the new row's recipe is read once.
  let before=reads();
  assert.equal((await save([row('2026-12-14')])).status,200);
  assert.equal(reads(),before+1,'a new row of a fixed dish reads the archive state');
  kb.archive();
  // The saved row stays; its servings change without a read.
  before=reads();
  const kept=await save([row('2026-12-14',ref,{plannedServings:30})]);
  assert.equal(kept.status,200,JSON.stringify(kept.body));
  assert.equal(reads(),before,'rows already saved are not read');
  // Moved to Tuesday, a second Monday row, or Wednesday added by the purchase account: refused, nothing written.
  const text=repo.fileText(PATH);
  for(const [meals,role,index] of [[[row('2026-12-15',ref,{plannedServings:30})],'chef',0],
    [[row('2026-12-14',ref,{plannedServings:30}),row('2026-12-14')],'chef',1],
    [[row('2026-12-14',ref,{plannedServings:30}),row('2026-12-16')],'buyer',1]]){
    const refused=await save(meals,{role});
    assert.equal(refused.status,422,`${role} ${JSON.stringify(refused.body)}`);
    assert.deepEqual(refused.body.errors.map(e=>[e.code,e.path]),[['recipe_archived',`/meals/${index}/dishRef`]]);
    const said=refused.body.errors[0].messages;
    assert.ok(said.zh.includes('已归档')&&said.en.includes('archived')&&said.uk.includes('заархівовано'),'in three languages');
    assert.equal(repo.fileText(PATH),text,'nothing written');
  }
  // A dish from the menu repository goes in as before.
  assert.equal((await save([row('2026-12-14',ref,{plannedServings:30}),row('2026-12-16','tomato-egg')])).status,200);
  // Without a knowledge base to read, only a new row of a fixed dish waits; saved rows and repository dishes save.
  kb.archive(false);
  const {env:bare}=makeEnv(repo,{});
  const unread=await save([row('2026-12-14',ref,{plannedServings:30}),row('2026-12-16','tomato-egg'),row('2026-12-17')],{to:bare});
  assert.equal(unread.status,422,JSON.stringify(unread.body));
  assert.deepEqual(unread.body.errors.map(e=>[e.code,e.path]),[['recipe_archive_unreadable','/meals/2/dishRef']]);
  assert.equal((await save([row('2026-12-14',ref,{plannedServings:25}),row('2026-12-16','tomato-egg')],{to:bare})).status,200);
  // Readable and not archived: the new row saves.
  assert.equal((await save([row('2026-12-14',ref,{plannedServings:25}),row('2026-12-16','tomato-egg'),row('2026-12-17')])).status,200);
});
