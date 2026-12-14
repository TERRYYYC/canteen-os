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
function knowledgeBase(seen,{missingHistory=false,candidate={}}={}){
  const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
  const revisions=new Map(dependencies.ingredients.map(d=>[d.id,new Map([[d.version,{ingredient:d.ingredient,createdAt:d.createdAt}]])]));
  const current=new Map(dependencies.ingredients.map(d=>[d.id,d.version]));
  let recipeCurrent=1;
  const fetch=async url=>{
    const path=new URL(String(url)).pathname;seen.push(path);
    const adoption=/\/recipes\/[0-9a-f-]{36}\/revisions\/(\d+)\/adoption$/.exec(path);
    if(adoption)return json({recipeId:detail.id,recipeVersion:Number(adoption[1]),current:{version:recipeCurrent,archived:false},kitchenApproval:null});
    const revision=/\/recipes\/[0-9a-f-]{36}\/revisions\/(\d+)$/.exec(path);
    if(revision)return Number(revision[1])<=recipeCurrent?json({...structuredClone(detail),version:Number(revision[1])}):json({error:{code:'REVISION_NOT_FOUND'}},404);
    if(path.endsWith(`/favorites/candidates/${CANDIDATE}`))return json({id:CANDIDATE,status:'approved',recipeId:detail.id,recipeVersion:1,...candidate});
    const dep=/\/api\/v1\/(ingredients|techniques)\/([0-9a-f-]{36})(?:\/revisions\/(\d+))?$/.exec(path);
    if(dep){
      const [,kind,id,asked]=dep;
      if(kind==='ingredients'){
        const version=asked?Number(asked):current.get(id),found=revisions.get(id)?.get(version);
        if(!found||(missingHistory&&version!==current.get(id)))return json({error:{code:'INGREDIENT_REVISION_NOT_FOUND'}},404);
        return json({id,version,ingredient:found.ingredient,createdAt:found.createdAt});
      }
      return json({id,version:1,technique:dependencies.techniques.find(x=>x.id===id).technique,createdAt:'2026-10-05T00:00:00.000Z'});
    }
    return json(detail);
  };
  return {fetch,
    rename(){const d=dependencies.ingredients[0],next=current.get(d.id)+1;revisions.get(d.id).set(next,{ingredient:{...d.ingredient,name:{zh:'小米辣（改名）'}},createdAt:'2026-12-14T00:00:00.000Z'});current.set(d.id,next);return next;},
    saveRecipeVersion(){return ++recipeCurrent;}};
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
