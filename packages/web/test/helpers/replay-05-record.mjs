// Replays 05's counterexample record (../fixtures/05-counterexamples-replay.json, 05's round-9 counterexamples-replay.json
// copied as written; its `head` names the 05 commit it was recorded on) by the record's own `replay` notes, as 05's
// counterexamples-replay.mjs replays it: each step sent as recorded, its answer compared with the record once the library's
// ids are put back as {{name}} and fields ending in At dropped. Both 08 harnesses use it: the function-level one
// (plan-weekly-catalog.test.mjs) and the production page over the real Worker (plan-joint-stack.test.mjs).
// kb: { call(method, path, body, client, headers) with the client always given, reopen() on the same data, dbPath() }.
// input: 05's kitchen-input.mjs (dishInput, inputSize), for a recipe the record makes at an exact input size.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';

const GENERATOR=version=>({name:'kitchen-classify',version,model:'engineering-fixture',instructions:'0'.repeat(64)});

// {{name}}: the id the library gave what was made `as: name`; {{name.digest}} / {{name.capture}}: a candidate's digest and
// capture; {{name.url}}: a source's url; {{name.sourceN}}: the source ids of a saved candidate.
export function recordNames(){
 const values=new Map();
 const get=name=>{if(!values.has(name))throw new Error(`nothing made as ${name}`);return values.get(name);};
 return {values,get,
  set:(name,value)=>{if(value!=null)values.set(name,String(value));},
  resolve:body=>JSON.parse(JSON.stringify(body).replace(/\{\{([^{}]+)\}\}/g,(_,name)=>get(name))),
  tokenize:(value,strip=false)=>{
   let text=JSON.stringify(value??null,(key,v)=>(strip&&/At$/.test(key)?undefined:v));
   for(const [name,v] of [...values].sort((x,y)=>y[1].length-x[1].length))text=text.split(v).join(`{{${name}}}`);
   return JSON.parse(text);
  }};
}

async function subjectOf(kb,n,ref){
 const items=[];
 for(let cursor=null;;){
  const page=await kb.call('GET',`/kitchen/subjects?scope=all&limit=50${cursor?`&cursor=${cursor}`:''}`);
  items.push(...page.items);
  if(!page.nextCursor)break;
  cursor=page.nextCursor;
 }
 const found=ref.recipe?items.find(s=>s.subject.kind==='recipe'&&s.subject.recipeId===n.get(ref.recipe))
  :items.find(s=>s.subject.kind==='candidate'&&s.subject.candidateId===n.get(ref.candidate));
 assert.ok(found,`no kitchen subject for ${JSON.stringify(ref)}`);
 return found;
}

export async function replayStep(kb,n,op,input){
 const recipe=name=>`/recipes/${n.get(name)}`;
 switch(op.op){
  case 'create':{
   const made=await kb.call('POST','/recipes',n.resolve(op.body),'web');n.set(op.as,made.id);
   if(!op.size)return {version:made.version};
   return {version:made.version,size:input.inputSize(input.dishInput(await subjectOf(kb,n,{recipe:op.as})))};
  }
  case 'label':{
   const d=await kb.call('GET',recipe(op.recipe));
   await kb.call('PUT',`${recipe(op.recipe)}/classification`,op.body,'web',{'if-match':`"v${d.version}"`});
   return {version:(await kb.call('GET',recipe(op.recipe))).version};
  }
  case 'edit':{
   const d=await kb.call('GET',recipe(op.recipe));
   await kb.call('PUT',recipe(op.recipe),n.resolve(op.body),'web',{'if-match':`"v${d.version}"`});
   return {from:d.version,version:(await kb.call('GET',recipe(op.recipe))).version};
  }
  case 'source':{
   await kb.call('POST','/favorites/import/apply',op.body,'agent');
   const item=(await kb.call('GET','/favorites/items')).items.find(x=>x.contentId===op.body.rows[0].content_id);
   n.set(op.as,item.id);n.set(`${op.as}.url`,item.url);
   return {};
  }
  case 'candidate':{
   const capture=await kb.call('POST',`/favorites/items/${n.get(op.item)}/captures`,n.resolve(op.capture),'agent');
   n.set(`${op.as}.capture`,capture.id);
   const made=await kb.call('POST',`/favorites/items/${n.get(op.item)}/candidates`,n.resolve(op.candidate),'agent');
   n.set(op.as,made.id);n.set(`${op.as}.digest`,made.digest);
   return {};
  }
  case 'collect':{
   const view=await subjectOf(kb,n,op.subject);
   return {subject:view.subject,dishFingerprint:view.dish?.fingerprint??null,rows:view.rows.map(r=>({rowId:r.rowId,fingerprint:r.fingerprint}))};
  }
  case 'batch':{
   const receipt=await kb.call('POST','/kitchen/batches',n.resolve(op.body),'agent');
   if(op.as)n.set(op.as,receipt.batchId);
   return Array.isArray(op.from)?receipt.items:receipt.items[0];
  }
  case 'asOldJob':{
   // History the older job wrote before 05 c62c651, kept as 05's own test keeps it (tests/api/kitchen-eligibility.test.mjs).
   const db=new DatabaseSync(kb.dbPath());
   try{
    const guard=db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='kitchen_batches_no_update'").get().sql;
    db.exec('DROP TRIGGER kitchen_batches_no_update');
    db.prepare('UPDATE kitchen_batches SET generator=? WHERE id=?').run(JSON.stringify(GENERATOR('1')),n.get(op.batch));
    db.exec(guard);
   }finally{db.close();}
   return {};
  }
  case 'restart':{await kb.reopen();return {};}
  case 'approve':{
   const saved=await kb.call('POST',`/favorites/candidates/${n.get(op.candidate)}/review`,n.resolve(op.body),'web');
   n.set(op.as,saved.recipeId);
   ((await kb.call('GET',`/recipes/${saved.recipeId}`)).recipe.sources??[]).forEach((source,i)=>n.set(`${op.as}.source${i}`,source.sourceId));
   return saved;
  }
  case 'adoptAll':{
   const preview=await kb.call('GET','/kitchen/proposals');
   const adopted=await kb.call('POST','/kitchen/adoptions',{groups:preview.groups.map(({key,digest})=>({key,digest})),operator:op.operator},'web');
   adopted.created.forEach((made,i)=>n.set(op.names[i],made.ingredientId));
   return {groups:preview.groups.length,created:adopted.created.length,applied:adopted.applied.length};
  }
  case 'read':{
   if(op.what==='eligibility')return kb.call('GET',`${recipe(op.recipe)}/revisions/${op.version}/eligibility`);
   if(op.what==='revision')return kb.call('GET',`${recipe(op.recipe)}/revisions/${op.version}`);
   if(op.what==='ingredients'){
    const doc=(await kb.call('GET',`${recipe(op.recipe)}/revisions/${op.version}`)).recipe;
    const ids=[...new Set((doc.ingredients??[]).map(r=>r.ingredientId).filter(Boolean))].sort(),out=[];
    for(const id of ids){const current=await kb.call('GET',`/ingredients/${id}`);out.push({id,version:current.version,revision:await kb.call('GET',`/ingredients/${id}/revisions/${current.version}`)});}
    return out;
   }
   if(op.what==='catalog')return (await kb.call('GET','/kitchen/catalog?limit=100')).items.find(x=>x.recipeId===n.get(op.recipe))??null;
   if(op.what==='recipe'){const d=await kb.call('GET',recipe(op.recipe));return {version:d.version,rows:d.recipe.ingredients.map(r=>({id:r.id,role:r.role??'unspecified',ingredientId:r.ingredientId??null}))};}
   if(op.what==='roles'){const v=await subjectOf(kb,n,op.subject);return {subject:v.subject,rows:v.rows.map(r=>({rowId:r.rowId,role:r.role,ingredient:r.ingredient})),gaps:v.gaps};}
   throw new Error(`unknown read ${op.what}`);
  }
  default:throw new Error(`unknown step ${op.op}`);
 }
}

/** Every step of one case, compared with the record; `after` sees each step once it matched. Returns the names it made. */
export async function replayCase(kb,key,c,input,after=async()=>{}){
 const n=recordNames();
 for(const [step,op] of c.ops.entries()){
  const label=`${key} step ${step} ${op.op}${op.what?` ${op.what}`:''}${op.note?` · ${op.note}`:''}`;
  const answer=await replayStep(kb,n,op,input);
  assert.deepEqual(n.tokenize(answer,true),op.expect,label);
  await after({step,op,answer,label,n});
 }
 return n;
}

/**
 * Where 08 must put a dish with 05's answer for its current version, alone in one lunch of three dishes and a soup with at
 * least one meat and one vegetable (docs/modules/weekly-suggestions.md): no usable judgment, no place; a soup the soup place;
 * meat-slot eligibility the meat place; a main or side without animal ingredients the vegetable place; any other main or
 * side a free place.
 */
export function placeFor(e){
 if(e.status!=='valid'||e.standalone!==true)return [];
 if(e.course==='soup')return ['soup'];
 if(!['main','side'].includes(e.course))return [];
 if(e.meatSlotEligible===true)return ['meat'];
 return e.containsAnimalIngredients===false?['vegetable']:['any'];
}
export const PLACES=['meat','vegetable','any','soup'];

/** The groups a purchase list must have for dishes frozen from these revisions: one per standard ingredient with exactly its rows, every unbound row on its own. */
export function groupsFor(dishes){
 const groups=new Map();
 for(const {dishRef,recipeId,revision} of dishes)revision.recipe.ingredients.forEach((row,i)=>{
  const ref=row.ingredientId?`kbci-${row.ingredientId.replaceAll('-','')}`:`kbri-${recipeId.replaceAll('-','')}-${row.id.replaceAll('-','')}`;
  groups.set(ref,[...(groups.get(ref)??[]),`${dishRef}#${i+1}`]);
 });
 return [...groups].map(([ref,sources])=>({ref,sources})).sort((x,y)=>x.ref.localeCompare(y.ref));
}
