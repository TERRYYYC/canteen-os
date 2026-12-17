import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as core from '../../core/dist/index.js';
import {stableSerialize} from '../dist/serialize.js';
import {FakeRepo,WORKER,bearer,call,gitBlobSha,makeEnv} from './helpers.mjs';
const worker=(await import(WORKER)).default;

/** A kitchen-shaped repository: two knowledge recipes for one lunch, so rows carry real snapshot keys. */
const hex=id=>id.replaceAll('-','');
const R1='11111111-1111-4111-8111-111111111111',R2='22222222-2222-4222-8222-222222222222';
const LAMB='羊腩（备注为带筋整块）',GARLIC='蒜（备注为青蒜）';
const LIST='shop-2026-12-14-fixture-lunch',PATH=`data/shopping-lists/${LIST}.json`,BASE=`/shopping-list/${LIST}`;
const SELECTION=[{menuPlanRef:'menu-week-fixture',date:'2026-12-14',mealType:'lunch'}];
const REQUEST='req-000001';
/** Knowledge rows are UUIDs; the list key of an unbound row is the recipe plus the row without hyphens. */
let serial=0;
const rowId=()=>{const n=(++serial).toString(16).padStart(8,'0');return `${n}-0000-4000-8000-${n.padStart(12,'0')}`;};
/** With `dinner` the first dish is also that day's dinner: each of its rows is one row standing for two meals.
 *  With `mondays` it is also the next Monday's lunch (2026-12-21): each of its rows stands for two Mondays. */
function kitchen(repo,{sharedGarlic=false,dinner=false,mondays=false}={}){
  const files={'data/techniques.json':'[]'},dishes={},ingredients={};
  const recipe=(id,name,rows)=>{
    const components=rows.map(([zh,originalAmount])=>{
      const row=rowId(),ref=`kbi-${hex(id)}-v1-${hex(row)}`;
      ingredients[ref]={schemaVersion:'3',name:{zh},trackStock:false,
        ...(sharedGarlic&&zh.startsWith('蒜')?{canonicalIngredientId:'c4a7d1b0-6b2e-4a5b-9f3f-2d1e0a9b7c66',canonicalIngredientVersion:1}:{})};
      files[`data/ingredients/${ref}.json`]=JSON.stringify(ingredients[ref]);
      return {ingredientRef:ref,knowledgeIngredientId:row,...(originalAmount?{originalAmount,qty:{value:1,unit:'g'},qtySource:{kind:'specified',by:'chef',date:'2026-12-01'}}:{})};
    });
    const dishRef=`kb-${hex(id)}-v1`;
    dishes[dishRef]={schemaVersion:'3',name:{zh:name},status:'active',provenance:{source:'knowledge',recipeId:id,recipeVersion:1,snapshotHash:'a'.repeat(64)},components,steps:[{text:{zh:'按原片的做法'}}]};
    files[`data/dishes/${dishRef}.json`]=JSON.stringify(dishes[dishRef]);
    return dishRef;
  };
  const first=recipe(R1,'古法羊腩煲',[['冬菇（厨师称香菇）','100克'],[GARLIC,undefined],[LAMB,'4斤'],['萝卜','750克']]);
  const second=recipe(R2,'土豆咖喱鸡',[['鸡腿肉','按原片配比'],['姜','姜片若干'],['蒜','蒜末若干']]);
  const plan='menu-week-fixture';
  const meals=[{date:'2026-12-14',mealType:'lunch',dishRef:first},{date:'2026-12-14',mealType:'lunch',dishRef:second}];
  if(dinner)meals.push({date:'2026-12-14',mealType:'dinner',dishRef:first});
  if(mondays)meals.push({date:'2026-12-21',mealType:'lunch',dishRef:first});
  files[`data/menu-plans/${plan}.json`]=JSON.stringify({schemaVersion:'3',meals});
  const revision=repo.commit(files);
  const selection=dinner?[...SELECTION,{menuPlanRef:plan,date:'2026-12-14',mealType:'dinner'}]
    :mondays?[...SELECTION,{menuPlanRef:plan,date:'2026-12-21',mealType:'lunch'}]:SELECTION;
  return {files,inputs:{menuPlans:{[plan]:JSON.parse(files[`data/menu-plans/${plan}.json`])},dishes,ingredients,techniques:[]},basis:{sourceRevision:revision,selection}};
}
/** A saved list created the way the page creates one, with the three reference routes within reach. */
async function opened({version='2',sharedGarlic=false,dinner=false,mondays=false}={}){
  const repo=new FakeRepo(),kitchenFiles=kitchen(repo,{sharedGarlic,dinner,mondays}),{env,logs}=makeEnv(repo);
  const list=core.createShoppingList(LIST,kitchenFiles.basis,kitchenFiles.inputs,version);
  const created=await call(worker,env,'POST',BASE,{headers:{...bearer('buyer'),'If-None-Match':'*'},body:list});
  assert.equal(created.status,200,JSON.stringify(created.body));
  const get=(role='buyer',sub='')=>call(worker,env,'GET',`${BASE}${sub}`,{headers:bearer(role)});
  const post=(role='buyer',sub,body,headers={})=>call(worker,env,'POST',`${BASE}${sub}`,{headers:{...bearer(role),...headers},body});
  const stored=()=>JSON.parse(repo.fileText(PATH));
  return {repo,env,logs,files:kitchenFiles.files,list,created,get,post,stored};
}
const rowOf=(template,label)=>template.items.find(item=>item.label===label);
const gitBlob=text=>gitBlobSha(Buffer.from(text,'utf8'));
/** A save is blob, tree, commit and one ref update; only the ref update changes what is saved. */
const heads=w=>w.repo.calls.filter(call=>call.method==='PATCH').length;
/** Preview the drill sentence against a freshly exported template. */
async function drill(w,{text='这次午餐羊腩参考三公斤',role='buyer'}={}){
  const fetched=await w.get(role,'/reference-template');
  assert.equal(fetched.status,200,JSON.stringify(fetched.body));
  const preview=await w.post(role,'/reference/preview',{template:fetched.body.template,transcript:text});
  return {template:fetched.body.template,preview};
}
/** The confirm body a page or the Skill sends: only the previewed, ready rows, each as the sheet's four fields. */
function confirmBody(template,previewBody,requestId=REQUEST){
  assert.equal(previewBody.ok,true,JSON.stringify(previewBody));
  return {listId:LIST,shoppingListVersion:template.shoppingListVersion,expectedBlobSha:template.expectedBlobSha,basis:template.basis,requestId,
    previewDigest:previewBody.previewDigest,
    changes:previewBody.preview.changes.filter(change=>change.status==='ready')
      .map(({ingredientRef,snapshotRefs,operation,quantity})=>({ingredientRef,...(snapshotRefs?{snapshotRefs}:{}),operation,...(quantity?{quantity}:{})}))};
}
const locked=(blobSha,extra={})=>({'If-Match':blobSha,...extra});
/** The digest of rows nobody previewed through the endpoint, computed the way the endpoint computes it. */
const digestOf=(stored,changes,expectedBlobSha)=>createHash('sha256').update(core.referenceConfirmBinding(stored,changes,expectedBlobSha),'utf8').digest('hex');

test('reference template: every list role reads it, nothing is written, rows read like the saved list',async()=>{
  const w=await opened(),writes=w.repo.writeCalls().length;
  for(const role of ['chef','buyer','admin']){
    const r=await w.get(role,'/reference-template');
    assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.ok,true);assert.equal(r.body.commit,w.repo.head);
    assert.equal(r.body.template.format,'shopping-reference-draft/1');assert.equal(r.body.template.listId,LIST);
    assert.equal(r.body.template.expectedBlobSha,w.created.body.blobSha);assert.equal(r.body.template.requestId,null);
    assert.deepEqual(r.body.template.items.map(item=>item.ingredientRef),w.list.items.map(item=>item.ingredientRef));
  }
  const template=(await w.get('buyer','/reference-template')).body.template;
  assert.equal(template.items.length,7);assert.equal(template.shoppingListVersion,'2');
  const lamb=rowOf(template,LAMB);
  assert.deepEqual([lamb.row,lamb.dish,lamb.original,lamb.operation,lamb.quantity],[3,'古法羊腩煲','4斤','keep',null]);
  assert.deepEqual(lamb.snapshotRefs,w.list.items.find(item=>item.ingredientRef===lamb.ingredientRef).snapshotRefs);
  assert.equal(template.items.some(item=>item.operation!=='keep'||item.quantity!==null),false);
  assert.equal(w.repo.writeCalls().length,writes,'reading the template writes nothing');
  assert.deepEqual(w.stored(),w.list,'the saved list is untouched');
  const anonymous=await call(worker,w.env,'GET',`${BASE}/reference-template`,{});assert.equal(anonymous.status,401);
  const missing=await opened();const gone=await call(worker,missing.env,'GET','/shopping-list/not-there/reference-template',{headers:bearer('chef')});
  assert.equal(gone.status,404);assert.equal(gone.body.errors[0].code,'not_found');
  const bad=await call(worker,missing.env,'GET','/shopping-list/Not_There/reference-template',{headers:bearer('chef')});assert.equal(bad.status,400);
});

test('preview is read-only and answers with a digest; a stale or foreign template stops with a reason',async()=>{
  const w=await opened(),before=w.repo.head,writes=w.repo.writeCalls().length;
  const {template,preview}=await drill(w);
  assert.equal(preview.status,200,JSON.stringify(preview.body));assert.equal(preview.body.ok,true);
  assert.equal(preview.body.preview.format,'shopping-reference-preview/1');assert.equal(preview.body.preview.ready,true);
  assert.deepEqual(preview.body.preview.changes.map(change=>[change.label,change.quantity,change.origin]),[[LAMB,{value:3,unit:'kg'},'dictation']]);
  assert.match(preview.body.previewDigest,/^[0-9a-f]{64}$/);
  assert.equal(w.repo.writeCalls().length,writes);assert.equal(w.repo.head,before);assert.deepEqual(w.stored(),w.list);
  // A blank transcript and an untouched sheet are an empty preview, not an error.
  const empty=await w.post('buyer','/reference/preview',{template});
  assert.equal(empty.status,200);assert.deepEqual([empty.body.preview.ready,empty.body.preview.changes,empty.body.preview.notes],[false,[],[]]);
  // The typed path arrives in the sheet's own three columns; labels, dishes and originals are read from the saved list.
  const typed=structuredClone(template);Object.assign(rowOf(typed,LAMB),{operation:'set',quantity:{value:2,unit:'kg'},label:'伪造的名字',original:'999斤'});
  const typedPreview=await w.post('chef','/reference/preview',{template:typed});
  assert.equal(typedPreview.status,200,JSON.stringify(typedPreview.body));
  assert.deepEqual(typedPreview.body.preview.changes.map(change=>[change.label,change.quantity,change.origin]),[[LAMB,{value:2,unit:'kg'},'manual']]);
  assert.equal(w.repo.writeCalls().length,writes);
  // Stale blob, another list, another basis: nothing is previewed against a list that is no longer there.
  for(const [mutate,status,code,path] of [
    [t=>{t.expectedBlobSha='f'.repeat(40);},409,'stale_template',''],
    [t=>{t.listId='another-list';},400,'invalid_selection','/template/listId'],
    [t=>{t.basis={...t.basis,sourceRevision:'e'.repeat(40)};},409,'stale_template',''],
    [t=>{t.basis={...t.basis,selection:[{...t.basis.selection[0],mealType:'dinner'}]};},409,'stale_template',''],
    [t=>{t.shoppingListVersion='1';},409,'stale_template',''],
  ]){
    const stale=structuredClone(template);mutate(stale);
    const r=await w.post('buyer','/reference/preview',{template:stale,transcript:'羊腩参考三公斤'});
    assert.equal(r.status,status,JSON.stringify(r.body));assert.equal(r.body.errors[0].code,code);
    if(path)assert.equal(r.body.errors[0].path,path);assert.ok(!('reviewRequired' in r.body));
  }
  // A typed row that is not in the saved list was split or merged since the sheet was cut.
  const moved=structuredClone(template);Object.assign(rowOf(moved,LAMB),{operation:'set',quantity:{value:2,unit:'kg'},snapshotRefs:[...rowOf(moved,LAMB).snapshotRefs,rowOf(moved,'萝卜').snapshotRefs[0]]});
  const split=await w.post('buyer','/reference/preview',{template:moved});
  assert.equal(split.status,409);assert.equal(split.body.errors[0].code,'row_changed');
  const foreign=structuredClone(template);Object.assign(rowOf(foreign,LAMB),{operation:'set',quantity:{value:2,unit:'kg'},ingredientRef:'kbri-not-in-this-list'});
  assert.equal((await w.post('buyer','/reference/preview',{template:foreign})).body.errors[0].code,'row_changed');
  assert.equal((await w.post('buyer','/reference/preview',{transcript:'羊腩参考三公斤'})).status,400,'a template is required');
  const limit=(await w.post('buyer','/reference/preview',{template,transcript:'好'.repeat(4000)})).status;assert.equal(limit,200,'the limit itself is accepted');
  assert.equal((await w.post('buyer','/reference/preview',{template,transcript:'羊腩参考三公斤'.repeat(800)})).status,413);
  assert.equal(w.repo.writeCalls().length,writes);assert.deepEqual(w.stored(),w.list);
});

test('a row merged across meals and spoken for one meal is opened up and held; it saves whole only once the cook types that amount',async()=>{
  const w=await opened({dinner:true}),writes=w.repo.writeCalls().length;
  const {template,preview}=await drill(w);
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  const [held]=preview.body.preview.changes;
  // The route reads where the row is used from the revision the list was saved against.
  assert.deepEqual([preview.body.preview.ready,held.status,held.reasons,held.quantity,held.uses],
    [false,'needs-input',['row-scope-wider'],{value:3,unit:'kg'},
      [{date:'2026-12-14',mealType:'lunch',dish:'古法羊腩煲',covered:true},{date:'2026-12-14',mealType:'dinner',dish:'古法羊腩煲',covered:false}]]);
  assert.equal(w.repo.writeCalls().length,writes,'a held row writes nothing');
  // A held preview has nothing a confirm may send.
  const nothing=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(nothing.status,400,JSON.stringify(nothing.body));
  assert.equal(w.repo.writeCalls().length,writes);
  // The cook's confirmation is that row typed with the amount that was heard; the explanation never travels with it.
  const taken=structuredClone(template);Object.assign(rowOf(taken,LAMB),{operation:'set',quantity:held.quantity});
  const whole=await w.post('buyer','/reference/preview',{template:taken,transcript:'这次午餐羊腩参考三公斤'});
  assert.equal(whole.status,200,JSON.stringify(whole.body));
  assert.deepEqual([whole.body.preview.ready,whole.body.preview.changes.map(change=>[change.origin,change.quantity,change.uses])],[true,[['manual',{value:3,unit:'kg'},undefined]]]);
  const r=await w.post('buyer','/reference',confirmBody(template,whole.body,'req-whole-row-1'),locked(template.expectedBlobSha,{'Idempotency-Key':'req-whole-row-1'}));
  assert.equal(r.status,200,JSON.stringify(r.body));
  const lamb=w.stored().items.find(item=>item.ingredientRef===held.ingredientRef);
  assert.deepEqual([r.body.replayed,lamb.reference],[false,{revision:1,requestId:'req-whole-row-1',quantity:{value:3,unit:'kg'}}]);
  // Both meals named: the row is taken as heard. Clearing one meal is held to the same rule as setting it.
  const both=await drill(w,{text:'这次午餐和晚餐羊腩参考五公斤'});
  assert.deepEqual([both.preview.body.preview.ready,both.preview.body.preview.changes[0].quantity,both.preview.body.preview.changes[0].uses],[true,{value:5,unit:'kg'},undefined]);
  const clear=await drill(w,{text:'清除午餐羊腩本次参考量'});
  assert.deepEqual([clear.preview.body.preview.ready,clear.preview.body.preview.changes.map(change=>[change.operation,change.reasons,change.uses.length])],
    [false,[['clear',['row-scope-wider'],2]]]);
  assert.deepEqual(w.stored().items.find(item=>item.ingredientRef===held.ingredientRef).reference,lamb.reference,'the later previews wrote nothing');
});

test('confirm writes exactly the previewed rows under the same lock and reports one commit',async()=>{
  const w=await opened(),{template,preview}=await drill(w);
  const r=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.deepEqual([r.body.ok,r.body.unchanged,r.body.replayed,r.body.warnings],[true,false,false,[]]);
  assert.equal(r.body.commit,w.repo.head);assert.notEqual(r.body.blobSha,template.expectedBlobSha);
  const commit=w.repo.commits.get(r.body.commit);
  assert.equal(commit.parents.length,1);assert.equal(commit.parents[0],w.created.body.commit);
  assert.match(commit.message,/\[skip ci\]/);assert.match(commit.message,new RegExp(`X-CanteenOS-Endpoint: POST ${BASE}/reference$`));
  const lamb=rowOf(template,LAMB),saved=w.stored();
  const expected=w.list.items.map(item=>item.ingredientRef===lamb.ingredientRef
    ?{...item,reference:{revision:1,requestId:REQUEST,quantity:{value:3,unit:'kg'}}}:item);
  assert.deepEqual(saved.items,expected,'only the named row gains a reference; basis, snapshots and decisions are the same');
  // The saved file is the list with that one row and, beside it, the receipt of the request that wrote it: the key
  // and the digest of the whole request, taken the way the endpoint takes it. It keeps no rows.
  const requestDigest=createHash('sha256').update(core.referenceRequestBinding(confirmBody(template,preview.body)),'utf8').digest('hex');
  assert.equal(w.repo.fileText(PATH),stableSerialize({...w.list,items:expected,referenceReceipts:[{requestId:REQUEST,requestDigest}]}),
    'untouched rows keep their exact bytes');
  assert.ok(Buffer.byteLength(JSON.stringify(saved.referenceReceipts))<200,'the receipt is a key and one digest');
  for(const [path,text] of Object.entries(w.files))assert.equal(w.repo.fileText(path),text,'no knowledge source changes');
  // The row is back in the next template only as a stored value; the fill columns stay blank.
  const again=(await w.get('buyer','/reference-template')).body.template;
  assert.equal(again.expectedBlobSha,r.body.blobSha);assert.deepEqual(rowOf(again,LAMB).quantity,null);
});

test('a retried confirm replays without writing, even behind a stale lock; the same key with other content is refused',async()=>{
  const w=await opened(),{template,preview}=await drill(w),body=confirmBody(template,preview.body);
  const first=await w.post('buyer','/reference',body,locked(template.expectedBlobSha));
  assert.equal(first.status,200,JSON.stringify(first.body));
  const writes=heads(w);
  // The client never saw the first answer and sends the same request again: same key, same rows, old lock.
  const retry=await w.post('buyer','/reference',body,locked(template.expectedBlobSha));
  assert.equal(retry.status,200,JSON.stringify(retry.body));
  assert.deepEqual([retry.body.unchanged,retry.body.replayed,retry.body.commit,retry.body.blobSha],[true,true,first.body.commit,first.body.blobSha]);
  assert.equal(retry.res.headers.get('Idempotency-Replayed'),'true');
  const otherRole=await w.post('admin','/reference',body,locked(template.expectedBlobSha));
  assert.deepEqual([otherRole.status,otherRole.body.replayed],[200,true]);
  const mismatched=await w.post('admin','/reference',body,locked(first.body.blobSha));
  assert.deepEqual([mismatched.status,mismatched.body.errors[0].path],[400,'/expectedBlobSha'],'the lock and the sheet are one version');
  // Someone else saved a decision in between: the key still answers from what is saved.
  const next={...w.stored(),items:w.stored().items.map(item=>item.ingredientRef===rowOf(template,'萝卜').ingredientRef?{...item,decision:'available'}:item)};
  const decision=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':first.body.blobSha},body:next});
  assert.equal(decision.status,200,JSON.stringify(decision.body));
  const later=await w.post('buyer','/reference',body,locked(template.expectedBlobSha));
  assert.deepEqual([later.status,later.body.replayed,later.body.blobSha],[200,true,decision.body.blobSha]);
  assert.equal(heads(w),writes+1,'only the decision was written');
  const writesBeforeSecond=heads(w);
  // The same key cannot carry another value, another operation or another row.
  for(const mutate of [
    b=>{b.changes[0].quantity={value:4,unit:'kg'};},
    b=>{b.changes[0].operation='clear';delete b.changes[0].quantity;},
    b=>{const radish=rowOf(template,'萝卜');b.changes=[{ingredientRef:radish.ingredientRef,snapshotRefs:radish.snapshotRefs,operation:'set',quantity:{value:1,unit:'kg'}}];},
  ]){
    // Same key, another content, a consistent lock: the key is judged first.
    const other=structuredClone(body);mutate(other);other.expectedBlobSha=later.body.blobSha;
    const r=await w.post('buyer','/reference',other,locked(later.body.blobSha));
    assert.equal(r.status,409,JSON.stringify(r.body));assert.equal(r.body.errors[0].code,'request_mismatch');
  }
  assert.equal(heads(w),writes+1,'the refused keys wrote nothing');
  // Same key, digest, blob and rows; only the basis or the list version is another one. Sent behind the lock of the
  // first answer, the way a lost answer is retried: the key is the whole request's, so this is refused too.
  for(const mutate of [
    b=>{b.basis={...b.basis,selection:[...b.basis.selection,{menuPlanRef:'menu-week-fixture',date:'2026-12-14',mealType:'dinner'}]};},
    b=>{b.shoppingListVersion='1';},
  ]){
    const other=structuredClone(body);mutate(other);
    const r=await w.post('buyer','/reference',other,locked(template.expectedBlobSha));
    assert.deepEqual([r.status,r.body.errors?.[0]?.code],[409,'request_mismatch'],JSON.stringify(r.body));
  }
  assert.equal(heads(w),writes+1,'the refused keys wrote nothing');
  // A new key on the same row is a new request: its own preview, a new value and a revision that moves on.
  const fresh=(await w.get('buyer','/reference-template')).body.template;
  const four=await w.post('buyer','/reference/preview',{template:fresh,transcript:'羊腩参考四公斤'});
  const second=await w.post('buyer','/reference',confirmBody(fresh,four.body,'req-000002'),locked(fresh.expectedBlobSha));
  assert.equal(second.status,200,JSON.stringify(second.body));assert.equal(heads(w),writesBeforeSecond+1);
  assert.deepEqual(four.body.preview.changes[0].before,{revision:1,requestId:REQUEST,quantity:{value:3,unit:'kg'}},'a reopened preview shows what is saved');
  const lambRef=body.changes[0].ingredientRef;
  assert.deepEqual(w.stored().items.find(item=>item.ingredientRef===lambRef).reference,{revision:2,requestId:'req-000002',quantity:{value:4,unit:'kg'}});
  // Asking again under a new key for the value that is already saved is not a change, even with a matching digest.
  const currentBlob=second.body.blobSha,againRow=confirmBody(fresh,four.body).changes[0];
  const repeated=await w.post('buyer','/reference',{...body,listId:LIST,expectedBlobSha:currentBlob,basis:fresh.basis,requestId:'req-000003',changes:[againRow],previewDigest:digestOf(w.stored(),[againRow],currentBlob)},locked(currentBlob));
  assert.deepEqual([repeated.status,repeated.body.errors[0].path],[400,'/changes/0'],JSON.stringify(repeated.body));
  assert.equal(heads(w),writesBeforeSecond+1);
});

test('confirm checks the lock, the digest and the request shape before any write',async()=>{
  const w=await opened(),{template,preview}=await drill(w),body=confirmBody(template,preview.body),sha=template.expectedBlobSha,writes=w.repo.writeCalls().length;
  const refused=async(label,sent,headers,status,code,path)=>{
    const r=await w.post('buyer','/reference',sent,headers);
    assert.equal(r.status,status,`${label}: ${JSON.stringify(r.body)}`);assert.equal(r.body.errors[0].code,code,label);
    if(path)assert.equal(r.body.errors[0].path,path,label);assert.equal(w.repo.writeCalls().length,writes,label);assert.deepEqual(w.stored(),w.list,label);
  };
  await refused('no lock',body,{},428,'precondition_required');
  await refused('create lock',body,{'If-None-Match':'*'},400,'invalid_precondition');
  await refused('lock differs from the sheet',body,locked('f'.repeat(40)),400,'invalid_selection','/expectedBlobSha');
  await refused('key header differs',body,locked(sha,{'Idempotency-Key':'req-other'}),400,'invalid_selection','/requestId');
  await refused('another list',{...body,listId:'another-list'},locked(sha),400,'invalid_selection','/listId');
  await refused('no digest',{...body,previewDigest:undefined},locked(sha),400,'invalid_selection','/previewDigest');
  await refused('another digest',{...body,previewDigest:'0'.repeat(64)},locked(sha),400,'invalid_selection','/previewDigest');
  const stale=await w.post('buyer','/reference',{...body,expectedBlobSha:'f'.repeat(40)},locked('f'.repeat(40)));
  assert.deepEqual([stale.status,stale.body.errors[0].code],[409,'conflict'],'a lock that matches its own sheet but not the saved list is a conflict');assert.equal(w.repo.writeCalls().length,writes);
  await refused('no rows',{...body,changes:[]},locked(sha),400,'invalid_selection','/changes');
  await refused('short key',{...body,requestId:'short'},locked(sha),400,'invalid_selection','/requestId');
  await refused('unknown field',{...body,changes:[{...body.changes[0],decision:'buy'}]},locked(sha),400,'invalid_selection','/changes/0/decision');
  await refused('a row nobody previewed',{...body,changes:[...body.changes,{ingredientRef:rowOf(template,'萝卜').ingredientRef,snapshotRefs:rowOf(template,'萝卜').snapshotRefs,operation:'set',quantity:{value:1,unit:'kg'}}]},locked(sha),400,'invalid_selection','/previewDigest');
  const radish=rowOf(template,'萝卜'),blank={ingredientRef:radish.ingredientRef,snapshotRefs:radish.snapshotRefs,operation:'clear'};
  await refused('clearing a blank row',{...body,changes:[blank],previewDigest:digestOf(w.list,[blank],sha)},locked(sha),400,'invalid_selection','/changes/0');
  assert.equal((await call(worker,w.env,'POST',`${BASE}/reference`,{body})).status,401,'authentication comes first');
});

test('two confirms on one lock produce one winner; a stale lock writes nothing',async()=>{
  const w=await opened(),{template}=await drill(w);
  const one=await w.post('buyer','/reference/preview',{template,transcript:'羊腩参考三公斤'});
  const two=await w.post('buyer','/reference/preview',{template,transcript:'萝卜参考一千克'});
  const a=confirmBody(template,one.body,'req-000001'),b=confirmBody(template,two.body,'req-000002');
  const both=await Promise.all([w.post('buyer','/reference',a,locked(template.expectedBlobSha)),w.post('buyer','/reference',b,locked(template.expectedBlobSha))]);
  assert.deepEqual(both.map(r=>r.status).sort(),[200,409]);
  const loser=both.find(r=>r.status===409);assert.equal(loser.body.errors[0].code,'conflict');assert.ok(!('reviewRequired' in loser.body));
  const saved=w.stored();
  assert.equal(saved.items.filter(item=>item.reference).length,1,'exactly one of the two requests landed');
  // The loser re-exports the template from what is saved now and confirms against the new blob.
  const fresh=(await w.get('buyer','/reference-template')).body.template;
  assert.equal(fresh.expectedBlobSha,both.find(r=>r.status===200).body.blobSha);
  const again=await w.post('buyer','/reference/preview',{template:fresh,transcript:'萝卜参考一千克'});
  // The same confirm delivered twice while both are in flight: one new head, two acknowledgements.
  const before=w.repo.head;
  const body=confirmBody(fresh,again.body,'req-000002');
  const twice=await Promise.all([w.post('buyer','/reference',body,locked(fresh.expectedBlobSha)),w.post('buyer','/reference',body,locked(fresh.expectedBlobSha))]);
  assert.deepEqual(twice.map(r=>[r.status,r.body.replayed]).sort(),[[200,false],[200,true]]);
  assert.deepEqual([w.repo.commits.get(w.repo.head).parents,[twice[0].body.blobSha,twice[1].body.blobSha]],[[before],[w.repo.fileText(PATH)&&gitBlob(w.repo.fileText(PATH)),gitBlob(w.repo.fileText(PATH))]]);
  assert.equal(w.stored().items.filter(item=>item.reference).length,2);
});

test('rows that were split, merged or left out are refused by identity, never guessed',async()=>{
  const w=await opened(),{template,preview}=await drill(w),body=confirmBody(template,preview.body),lamb=rowOf(template,LAMB),radish=rowOf(template,'萝卜'),writes=w.repo.writeCalls().length;
  for(const [label,change,code] of [
    ['merged snapshots',{...body.changes[0],snapshotRefs:[...lamb.snapshotRefs,radish.snapshotRefs[0]]},'row_changed'],
    ['dropped snapshot',{...body.changes[0],snapshotRefs:[]},'row_changed'],
    ['unknown row',{...body.changes[0],ingredientRef:'kbri-gone'},'row_changed'],
    ['same row twice',[body.changes[0],{...body.changes[0]}],'invalid_selection'],
    // How the amount was entered is the preview's to show: a confirm row has the four fields of the sheet and no more.
    ['an origin on a row',{...body.changes[0],origin:'dictation'},'invalid_selection'],
    ['value not a number',[{...body.changes[0],quantity:{value:'3',unit:'kg'}}],'invalid_selection'],
    ['to taste',[{...body.changes[0],quantity:{unit:'to-taste'}}],'invalid_selection'],
  ]){
    const changes=Array.isArray(change)?change:[change];
    const r=await w.post('buyer','/reference',{...body,changes},locked(template.expectedBlobSha));
    assert.equal(r.status,code==='row_changed'?409:400,`${label}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.errors[0].code,code,label);assert.equal(w.repo.writeCalls().length,writes,label);assert.deepEqual(w.stored(),w.list,label);
  }
});

test('a version 1 list takes references by its row key alone',async()=>{
  const w=await opened({version:'1'});
  const template=(await w.get('buyer','/reference-template')).body.template;
  assert.equal(template.shoppingListVersion,'1');assert.equal(template.items.some(item=>'snapshotRefs' in item),false);
  const preview=await w.post('buyer','/reference/preview',{template,transcript:'十二月十四日午餐，古法羊腩煲的羊腩，这次参考三公斤。'});
  assert.equal(preview.status,200,JSON.stringify(preview.body));assert.equal(preview.body.preview.ready,true);
  const body=confirmBody(template,preview.body);
  assert.equal('snapshotRefs' in body.changes[0],false);
  const r=await w.post('buyer','/reference',body,locked(template.expectedBlobSha));
  assert.equal(r.status,200,JSON.stringify(r.body));
  const lamb=rowOf(template,LAMB);
  assert.deepEqual(w.stored().items.find(item=>item.ingredientRef===lamb.ingredientRef).reference,{revision:1,requestId:REQUEST,quantity:{value:3,unit:'kg'}});
  // Clearing is the same route with no quantity: the revision moves on and the value is gone.
  const fresh=(await w.get('buyer','/reference-template')).body.template;
  const cleared=await w.post('buyer','/reference/preview',{template:fresh,transcript:'清除羊腩本次参考量'});
  assert.equal(cleared.body.preview.ready,true);
  const done=await w.post('buyer','/reference',confirmBody(fresh,cleared.body,'req-000002'),locked(fresh.expectedBlobSha));
  assert.equal(done.status,200,JSON.stringify(done.body));
  assert.deepEqual(w.stored().items.find(item=>item.ingredientRef===lamb.ingredientRef).reference,{revision:2,requestId:'req-000002'});
  const reopened=(await w.get('buyer','/reference-template')).body.template;
  assert.equal((await w.post('buyer','/reference/preview',{template:reopened,transcript:'清除羊腩本次参考量'})).body.preview.changes.length,0,'a blank row is not cleared twice');
});

test('the whole-list endpoint never creates, forges or drops a reference',async()=>{
  const w=await opened(),{template,preview}=await drill(w),lamb=rowOf(template,LAMB);
  // A new list cannot arrive with a reference: no one confirmed it.
  const forgedCreate=structuredClone(w.list);forgedCreate.items.find(item=>item.ingredientRef===lamb.ingredientRef).reference={revision:1,requestId:REQUEST,quantity:{value:3,unit:'kg'}};
  const refused=await call(worker,w.env,'POST','/shopping-list/another',{headers:{...bearer('buyer'),'If-None-Match':'*'},body:{...forgedCreate,id:'another'}});
  assert.equal(refused.status,400);assert.equal(refused.body.errors[0].path,'/items/2/reference');
  const saved=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  // Decisions saved without the field keep what was confirmed: an older page cannot erase it by omission.
  const omitted={...w.stored(),items:w.stored().items.map(({reference,...item})=>item.ingredientRef===rowOf(template,'萝卜').ingredientRef?{...item,decision:'available'}:item)};
  const kept=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':saved.body.blobSha},body:omitted});
  assert.equal(kept.status,200,JSON.stringify(kept.body));
  const after=w.stored();
  assert.deepEqual(after.items.find(item=>item.ingredientRef===lamb.ingredientRef).reference,{revision:1,requestId:REQUEST,quantity:{value:3,unit:'kg'}});
  assert.equal(after.items.find(item=>item.ingredientRef===rowOf(template,'萝卜').ingredientRef).decision,'available');
  assert.equal(w.repo.fileText(PATH),stableSerialize({...after}),'the stored bytes are the normalized list with the reference kept');
  // The same document sent back with its reference is a no-op.
  const writes=w.repo.writeCalls().length;
  const same=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':kept.body.blobSha},body:after});
  assert.equal(same.status,200);assert.equal(same.body.unchanged,true);assert.equal(w.repo.writeCalls().length,writes);
  // A changed reference is refused on that row's own path.
  for(const reference of [
    {revision:1,requestId:REQUEST,quantity:{value:9,unit:'kg'}},
    {revision:2,requestId:'req-000009',quantity:{value:3,unit:'kg'}},
    {revision:2,requestId:'req-000009'},
  ]){
    const forged={...after,items:after.items.map(item=>item.ingredientRef===lamb.ingredientRef?{...item,reference}:item)};
    const r=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':kept.body.blobSha},body:forged});
    assert.equal(r.status,400,JSON.stringify(r.body));assert.equal(r.body.errors[0].code,'invalid_selection');
    assert.equal(r.body.errors[0].path,`/items/${after.items.findIndex(item=>item.ingredientRef===lamb.ingredientRef)}/reference`);
    assert.equal(w.repo.writeCalls().length,writes);assert.deepEqual(w.stored(),after);
  }
});

test('a reference saved before receipts existed is kept by a document that leaves the field out',async()=>{
  const w=await opened(),{template,preview}=await drill(w),lamb=rowOf(template,LAMB);
  const saved=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  // The list as an earlier save left it: the reference on its row, and no receipts saved with the list.
  const head=w.repo.commits.get(w.repo.head),tree=new Map(w.repo.trees.get(head.tree));
  const {referenceReceipts:_receipts,...older}=w.stored(),olderBytes=stableSerialize(older);
  tree.set(PATH,w.repo.addBlob(Buffer.from(olderBytes,'utf8')));
  w.repo.commitTree(w.repo.registerTree(tree),'a save from before receipts');
  const omitted={...older,items:older.items.map(({reference,...item})=>item.ingredientRef===lamb.ingredientRef?{...item,decision:'available'}:item)};
  const kept=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':gitBlob(olderBytes)},body:omitted});
  assert.equal(kept.status,200,JSON.stringify(kept.body));
  const after=w.stored(),row=after.items.find(item=>item.ingredientRef===lamb.ingredientRef);
  assert.deepEqual(row.reference,{revision:1,requestId:REQUEST,quantity:{value:3,unit:'kg'}});
  assert.equal(row.decision,'available');
  assert.equal('referenceReceipts' in after,false);
  assert.equal(w.repo.fileText(PATH),stableSerialize(after),'the stored bytes carry the reference the check put back');
});

test('receipts stay small however many rows and confirms a list has seen, and a document saved without them keeps every one',async()=>{
  const w=await opened();
  for(let round=1;round<=23;round++){
    const template=(await w.get('buyer','/reference-template')).body.template;
    // The whole sheet filled in again, as a cook does who weighs everything once more: every row gets a new amount.
    const sheet={...template,items:template.items.map((item,index)=>({...item,operation:'set',quantity:{value:round+index/100,unit:'kg'}}))};
    const preview=await w.post('buyer','/reference/preview',{template:sheet});
    const confirmed=await w.post('buyer','/reference',confirmBody(template,preview.body,`req-sheet-${String(round).padStart(4,'0')}`),locked(template.expectedBlobSha));
    assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  }
  const stored=w.stored(),receipts=Buffer.byteLength(JSON.stringify(stored.referenceReceipts));
  assert.equal(stored.referenceReceipts.length,23);
  // A receipt is a key and one digest: it does not grow with the rows of its request.
  assert.ok(receipts<23*160,`${receipts} bytes of receipts`);
  // The page saves the list as it holds it without the receipts; the service keeps them itself.
  const {referenceReceipts:_kept,...document}=stored;
  const saved=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':gitBlob(w.repo.fileText(PATH))},body:document});
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.deepEqual(w.stored().referenceReceipts,stored.referenceReceipts);
});

/** What the service answers to `text` on `w`, with the rows the cook picked; the words go as they are. */
async function judged(w,text,picks){
  const {template,preview}=await drill(w,{text});
  const answered=picks?await w.post('buyer','/reference/preview',{template,transcript:text,picks}):preview;
  assert.equal(answered.status,200,JSON.stringify(answered.body));return answered.body.preview;
}

test('the words are judged clause by clause: what each clause names, the scope of that clause, and the row picked for a shared name',async()=>{
  const w=await opened(),writes=heads(w);
  // Sol's first sentence: the row said to stay is not what the next clause is about, and beef is not in the list.
  const beef=await judged(w,'羊腩先不改，牛肉参考三公斤');
  assert.deepEqual([beef.ready,beef.changes.map(c=>[c.label,c.reasons,c.quantity]),beef.notes.map(n=>n.code)],
    [false,[['牛肉',['unknown-ingredient'],{value:3,unit:'kg'}]],['keep']]);
  for(const text of ['羊腩，第99行参考三公斤','清除','羊腩参考三公斤或五公斤'])assert.equal((await judged(w,text)).ready,false,text);
  // "买三公斤羊腩" is a purchase instruction; it never sets what this list refers to.
  const bought=await judged(w,'买三公斤羊腩');
  assert.deepEqual([bought.ready,bought.changes,bought.notes.map(n=>n.code)],[false,[],['purchase-status']]);
  // None of that can be confirmed: only a preview ready throughout has rows to send.
  const {template,preview}=await drill(w,{text:'羊腩先不改，牛肉参考三公斤'});
  const refused=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(refused.status,400);assert.equal(heads(w),writes,'nothing was written');

  // Sol's second sentence, on a list where the first dish is lunch and dinner: each clause keeps its own meal.
  const both=await opened({dinner:true}),writesBefore=heads(both);
  const two=await judged(both,'午餐羊腩参考九公斤，晚餐萝卜参考九公斤');
  assert.deepEqual([two.ready,two.changes.map(c=>[c.label,c.reasons,c.uses.map(u=>[u.mealType,u.covered])])],
    [false,[[LAMB,['row-scope-wider'],[['lunch',true],['dinner',false]]],['萝卜',['row-scope-wider'],[['lunch',false],['dinner',true]]]]]);
  // Two rows are called 蒜, and the first dish's stands for two meals. Picking it keeps the dinner that was said.
  const asked=await judged(both,'晚餐蒜参考三公斤');
  assert.deepEqual(asked.changes[0].reasons,['ambiguous-row']);
  const candidates=asked.changes[0].candidates;
  const [wide,oneMeal]=['古法羊腩煲','土豆咖喱鸡'].map(dish=>candidates.find(candidate=>candidate.dish===dish).row);
  const picked=await judged(both,'晚餐蒜参考三公斤',{蒜:wide});
  assert.deepEqual([picked.ready,picked.changes[0].reasons,picked.changes[0].uses.map(u=>[u.mealType,u.covered])],[false,['row-scope-wider'],[['lunch',false],['dinner',true]]]);
  assert.deepEqual((await judged(both,'晚餐蒜参考三公斤',{蒜:oneMeal})).changes[0].reasons,['scope-mismatch'],'the row of one meal only is asked about');
  assert.deepEqual((await judged(both,'晚餐蒜参考三公斤',{姜:wide})).changes[0].reasons,['ambiguous-row'],'a pick for another name settles nothing');
  assert.deepEqual((await judged(both,'午餐和晚餐蒜参考三公斤',{蒜:wide})).ready,true,'both meals named: the picked row is taken whole');
  // The pick must be a row of this sheet; whether it is one of the rows offered is the parser's to say.
  const {template:sheet}=await drill(both,{text:'晚餐蒜参考三公斤'});
  for(const picks of [{蒜:0},{蒜:999},{蒜:1.5},{蒜:'3'},{蒜:null},[],'蒜']){const r=await both.post('buyer','/reference/preview',{template:sheet,transcript:'晚餐蒜参考三公斤',picks});
    assert.deepEqual([r.status,r.body.errors[0].path],[400,'/picks'],JSON.stringify(picks));}
  assert.equal(heads(both),writesBefore,'a preview writes nothing, picked or not');
});

test("Sol's fourth review, item 2, through the route: a row found by an alias is judged whole by that alias, and a refusal said with a breath or an object in between asks nothing",async()=>{
  const w=await opened(),writes=heads(w);
  // The kitchen's word for 冬菇 is 香菇. "香菇粉" is not in the list, and is not read as that row by the alias inside it.
  const sheet=(await w.get('buyer','/reference-template')).body.template,mushroom=rowOf(sheet,'冬菇（厨师称香菇）').ingredientRef;
  const alias=await judged(w,'香菇参考三公斤');
  assert.deepEqual([alias.ready,alias.changes.map(c=>[c.label,c.ingredientRef===mushroom,c.quantity])],[true,[['冬菇（厨师称香菇）',true,{value:3,unit:'kg'}]]]);
  const powder=await judged(w,'香菇粉参考三公斤');
  assert.deepEqual([powder.ready,powder.changes.map(c=>[c.label,c.status,c.reasons,c.ingredientRef])],[false,[['香菇粉','needs-input',['unknown-ingredient'],'']]]);
  assert.equal(heads(w),writes,'previews write nothing');
  // A reference of 4 kg is saved on the lamb. A refusal of its clearing, with a breath or with what it is said of between
  // the negation and the clearing, leaves it alone, and has nothing to confirm.
  const set=await drill(w,{text:'羊腩参考四公斤'}),lamb=rowOf(set.template,LAMB).ingredientRef;
  const saved=await w.post('buyer','/reference',confirmBody(set.template,set.preview.body),locked(set.template.expectedBlobSha));
  assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(heads(w),writes+1);
  for(const text of ['羊腩不要把本次参考量清除','羊腩先别 清除']){
    const refused=await judged(w,text);
    assert.deepEqual([refused.ready,refused.changes,refused.notes.map(n=>[n.code,n.ingredientRef])],[false,[],[['keep',lamb]]],text);
  }
  // A negation and a change with something else between them is the cook's to say again: it waits, and is never confirmed.
  const {template,preview}=await drill(w,{text:'羊腩不要改清除参考量'}),waiting=preview.body.preview;
  assert.deepEqual([waiting.ready,waiting.changes.map(c=>[c.label,c.status,c.reasons,c.ingredientRef])],[false,[[LAMB,'needs-input',['unclear-request'],lamb]]]);
  const refused=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(refused.status,400);
  assert.deepEqual([w.stored().items.find(item=>item.ingredientRef===lamb).reference.quantity,heads(w)],[{value:4,unit:'kg'},writes+1],'the saved reference is as it was, and nothing more was written');
});

test("Sol's fourth review, item 3: a sheet sent to the preview route with a contradiction in its fill columns is refused whole, before anything is merged",async()=>{
  const w=await opened(),writes=heads(w);
  const {template}=(await w.get('buyer','/reference-template')).body,fill=(row,operation,quantity)=>Object.assign(row,{operation,quantity});
  // A row left on keep that carries an amount. The amount is not dropped for the cook, and the other row's set is not let through.
  const kept=structuredClone(template);
  fill(rowOf(kept,LAMB),'set',{value:3,unit:'kg'});rowOf(kept,'萝卜').quantity={value:2,unit:'kg'};
  const first=await w.post('buyer','/reference/preview',{template:kept});
  assert.deepEqual([first.status,first.body.ok,first.body.errors?.map(e=>[e.path,e.code])],[400,false,[[`/template/items/${template.items.indexOf(rowOf(template,'萝卜'))}/quantity`,'invalid_selection']]]);
  assert.match(first.body.errors[0].message,/保持 keep 的行不要带数量/);
  assert.match(first.body.errors[0].messages.en,/A row on keep carries no amount/);
  // One row of the list filled twice: neither filling is kept.
  const twice=structuredClone(template);
  fill(rowOf(twice,LAMB),'set',{value:3,unit:'kg'});twice.items.push({...rowOf(twice,LAMB),quantity:{value:5,unit:'kg'}});
  const second=await w.post('buyer','/reference/preview',{template:twice});
  assert.deepEqual([second.status,second.body.ok,second.body.errors?.map(e=>[e.path,e.code]),second.body.errors[0].message],
    [400,false,[[`/template/items/${twice.items.length-1}/ingredientRef`,'invalid_selection']],'录入表里有一行出现了两次，留一个']);
  // The same row on keep twice is still one row filled twice.
  const idle=structuredClone(template);idle.items.push({...rowOf(idle,LAMB)});
  assert.equal((await w.post('buyer','/reference/preview',{template:idle})).status,400);
  assert.equal(heads(w),writes,'a refused sheet writes nothing');
  // The same key with other snapshots is another row, not this one twice. Filled, and not in the list, the list says so.
  const other=structuredClone(template),member=Object.assign({...rowOf(other,LAMB),snapshotRefs:[...(rowOf(other,LAMB).snapshotRefs??[]),'kb-not-a-member']},{operation:'set',quantity:{value:5,unit:'kg'}});
  other.items.push(member);
  const foreign=await w.post('buyer','/reference/preview',{template:other});
  assert.deepEqual([foreign.status,foreign.body.errors?.[0]?.code,foreign.body.errors?.[0]?.path],[409,'row_changed',`/template/items/${other.items.length-1}/ingredientRef`]);
  // A clearing with an amount beside it is the judge's to refuse, row by row, as before: the other row's set is shown, and nothing is ready.
  const cleared=structuredClone(template);
  fill(rowOf(cleared,LAMB),'set',{value:3,unit:'kg'});fill(rowOf(cleared,'萝卜'),'clear',{value:2,unit:'kg'});
  const third=await w.post('buyer','/reference/preview',{template:cleared});
  assert.deepEqual([third.status,third.body.preview.ready,third.body.preview.changes.map(c=>[c.label,c.status,c.reasons])],
    [200,false,[[LAMB,'ready',[]],['萝卜','rejected',['invalid-quantity']]]]);
  // Two rows of one key that differ in their snapshots are two rows, as before.
  const sheet=(await w.get('buyer','/reference-template')).body.template;
  const sound=structuredClone(sheet);fill(rowOf(sound,LAMB),'set',{value:3,unit:'kg'});
  const fourth=await w.post('buyer','/reference/preview',{template:sound});
  assert.deepEqual([fourth.status,fourth.body.preview.ready,fourth.body.preview.changes.map(c=>[c.label,c.operation,c.quantity])],[200,true,[[LAMB,'set',{value:3,unit:'kg'}]]]);
});

test('a weekday the list has more than once is the cook\'s to settle: asked for the date unless "every Monday" is said, and nothing is written meanwhile',async()=>{
  // The third-review table of dictation.md, row 6: 2026-12-14 and 2026-12-21 are both Mondays, and the first dish is both lunches.
  const w=await opened({mondays:true}),writes=heads(w);
  const asked=await judged(w,'周一的萝卜参考三公斤');
  assert.deepEqual([asked.ready,asked.changes.map(c=>[c.label,c.status,c.reasons,c.quantity,c.uses.map(u=>[u.date,u.mealType,u.covered])])],
    [false,[['萝卜','needs-input',['ambiguous-day'],{value:3,unit:'kg'},[['2026-12-14','lunch',false],['2026-12-21','lunch',false]]]]]);
  // A row used on one of the two Mondays only is that row whole; the date said is held as narrower, not saved.
  assert.deepEqual((await judged(w,'周一的鸡腿肉参考三公斤')).ready,true);
  assert.deepEqual((await judged(w,'十二月十四日的萝卜参考三公斤')).changes[0].reasons,['row-scope-wider']);
  // "Every Monday" names both and is not a per-serving quantity; a per-serving quantity still is one.
  const every=await judged(w,'每个周一的萝卜参考三公斤');
  assert.deepEqual([every.ready,every.notes.length,every.changes[0].uses],[true,0,undefined]);
  assert.deepEqual((await judged(w,'每份净料三公斤')).notes.map(n=>n.code),['recipe-quantity']);
  assert.equal(heads(w),writes,'no preview wrote anything');
  // A confirm repeats only a preview that was ready throughout.
  const {template:heldSheet,preview:heldAnswer}=await drill(w,{text:'周一的萝卜参考三公斤'});
  const refused=await w.post('buyer','/reference',confirmBody(heldSheet,heldAnswer.body),locked(heldSheet.expectedBlobSha));
  assert.equal(refused.status,400);assert.equal(heads(w),writes,'a held row saves nothing');
  const {template,preview}=await drill(w,{text:'每个周一的萝卜参考三公斤'});
  const saved=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const radish=rowOf(template,'萝卜');
  assert.deepEqual(w.stored().items.find(item=>item.ingredientRef===radish.ingredientRef).reference.quantity,{value:3,unit:'kg'});
});

test('a receipt outlives a later edit of its row, its clearing and a basis change; only what it recorded replays',async()=>{
  const w=await opened();
  /** Preview, confirm under `key`, and keep exactly what was sent. */
  const save=async(text,key)=>{
    const {template,preview}=await drill(w,{text}),body=confirmBody(template,preview.body,key),headers=locked(template.expectedBlobSha);
    const res=await w.post('buyer','/reference',body,headers);
    assert.equal(res.status,200,JSON.stringify(res.body));return {body,headers,res};
  };
  const send=sent=>w.post('buyer','/reference',sent.body,sent.headers);
  const keys=['req-lamb-three-01','req-lamb-four-002','req-lamb-clear-03'];
  const three=await save('羊腩参考三公斤',keys[0]),four=await save('羊腩参考四公斤',keys[1]);
  const lambRef=three.body.changes[0].ingredientRef;
  assert.deepEqual(w.stored().items.find(item=>item.ingredientRef===lambRef).reference,{revision:2,requestId:keys[1],quantity:{value:4,unit:'kg'}});
  const writes=heads(w);
  const lost=await send(three);
  assert.deepEqual([lost.status,lost.body.replayed,lost.body.unchanged],[200,true,true],'the first answer was lost; it comes back after the row was edited again');
  const clear=await save('清除羊腩本次参考量',keys[2]);
  for(const sent of [three,four]){const again=await send(sent);assert.deepEqual([again.status,again.body.replayed],[200,true],JSON.stringify(again.body));}
  // A new basis: the value goes, the receipt stays with the list.
  const revision=w.repo.commit({...w.files,[PATH]:w.repo.fileText(PATH),'data/notes/later.txt':'later head'});
  const moved=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':clear.res.body.blobSha},
    body:{...w.stored(),items:w.stored().items.map(({reference,...item})=>item),basis:{sourceRevision:revision,selection:SELECTION}}});
  assert.equal(moved.status,200,JSON.stringify(moved.body));
  assert.deepEqual([w.stored().items.some(item=>'reference' in item),w.stored().referenceReceipts.map(receipt=>receipt.requestId)],[false,keys]);
  for(const sent of [three,four,clear]){const again=await send(sent);assert.deepEqual([again.status,again.body.replayed],[200,true],'after the basis change');}
  assert.equal(heads(w),writes+2,'only the clearing and the basis change were written');
  // The key may repeat only what it recorded. Another digest or another blob is the key's own conflict, judged before the lock.
  const now=moved.body.blobSha;
  const otherDigest=await w.post('buyer','/reference',{...three.body,previewDigest:'0'.repeat(64),expectedBlobSha:now},locked(now));
  assert.deepEqual([otherDigest.status,otherDigest.body.errors[0].code],[409,'request_mismatch']);
  const otherBlob=await w.post('buyer','/reference',{...three.body,expectedBlobSha:now},locked(now));
  assert.deepEqual([otherBlob.status,otherBlob.body.errors[0].code],[409,'request_mismatch']);
  assert.equal(heads(w),writes+2,'the refused keys wrote nothing');
  // The whole-list route never takes receipts from the document: one that leaves them out keeps what is saved, another's is refused.
  const {referenceReceipts,...bare}=w.stored();
  const decision=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':now},body:{...bare,items:bare.items.map((item,index)=>index?item:{...item,decision:'available'})}});
  assert.equal(decision.status,200,JSON.stringify(decision.body));
  assert.deepEqual(w.stored().referenceReceipts.map(receipt=>receipt.requestId),keys,'a document without the receipts keeps them');
  const forged=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':decision.body.blobSha},body:{...w.stored(),referenceReceipts:[]}});
  assert.deepEqual([forged.status,forged.body.errors[0].code,forged.body.errors[0].path],[400,'invalid_selection','/referenceReceipts']);
  assert.deepEqual(w.stored().referenceReceipts.map(receipt=>receipt.requestId),keys);
  const again=await send(three);
  assert.deepEqual([again.status,again.body.replayed],[200,true],'the decision did not touch the receipt');
  // A list that does not exist yet has no receipt to carry.
  const repo=new FakeRepo(),kitchenFiles=kitchen(repo),{env}=makeEnv(repo);
  const created=await call(worker,env,'POST',BASE,{headers:{...bearer('buyer'),'If-None-Match':'*'},
    body:{...core.createShoppingList(LIST,kitchenFiles.basis,kitchenFiles.inputs,'2'),referenceReceipts:w.stored().referenceReceipts}});
  assert.deepEqual([created.status,created.body.errors[0].code,created.body.errors[0].path],[400,'invalid_selection','/referenceReceipts']);
  assert.equal(repo.writeCalls().length,0);
});

test('a basis change does not carry references: the old value is named, and the reviewed list saves without it',async()=>{
  const w=await opened(),{template,preview}=await drill(w),lamb=rowOf(template,LAMB);
  const saved=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const writes=w.repo.writeCalls().length;
  const revision=w.repo.commit({...w.files,[PATH]:w.repo.fileText(PATH),'data/notes/later.txt':'later head'});
  const stale={...w.stored(),basis:{sourceRevision:revision,selection:SELECTION}};
  const r=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':saved.body.blobSha},body:stale});
  assert.equal(r.status,409,JSON.stringify(r.body));assert.equal(r.body.errors[0].code,'reference_stale');
  assert.equal(r.body.errors[0].path,`/items/${stale.items.findIndex(item=>item.ingredientRef===lamb.ingredientRef)}/reference`);
  assert.equal(w.repo.writeCalls().length,writes,'nothing was written');assert.deepEqual(w.stored().items.find(item=>item.ingredientRef===lamb.ingredientRef).reference.quantity,{value:3,unit:'kg'});
  // The page reviews the new basis first and saves that result: no reference, everything else the same.
  const reviewed={...stale,items:stale.items.map(({reference,...item})=>item)};
  const done=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':saved.body.blobSha},body:reviewed});
  assert.equal(done.status,200,JSON.stringify(done.body));
  assert.equal(w.stored().items.some(item=>'reference' in item),false);assert.equal(w.stored().basis.sourceRevision,revision);
  // The same basis saved again is not a basis change.
  const again=await call(worker,w.env,'POST',BASE,{headers:{...bearer('buyer'),'If-Match':done.body.blobSha},body:{...reviewed,basis:{...reviewed.basis,selection:[...SELECTION].reverse()}}});
  assert.equal(again.status,200);assert.equal(again.body.unchanged,true);
});

test('each reference request fits the Free subrequest cap, including a retried ref update',async(t)=>{
  const w=await opened();const realFetch=w.env.__fetch;let fetches=0,armed=false;
  w.env.__fetch=async(input,init)=>{if(armed&&++fetches>50)throw new Error('Free subrequest cap exceeded');return realFetch(input,init);};
  async function capped(run){fetches=0;armed=true;try{const r=await run();assert.ok(fetches<=50,`${fetches} fetches`);return fetches;}finally{armed=false;}}
  const counts=[];
  counts.push(await capped(()=>w.get('buyer','/reference-template')));
  let state={};
  counts.push(await capped(async()=>{const template=(await w.get('buyer','/reference-template')).body.template;
    const preview=await w.post('buyer','/reference/preview',{template,transcript:'羊腩参考三公斤'});state={template,preview};return preview.status;}));
  counts.push(await capped(async()=>{const r=await w.post('buyer','/reference',confirmBody(state.template,state.preview.body),locked(state.template.expectedBlobSha));assert.equal(r.status,200,JSON.stringify(r.body));return r.status;}));
  w.repo.commit({...w.files,[PATH]:w.repo.fileText(PATH),'data/notes/later.txt':'later head'});
  const template=(await w.get('buyer','/reference-template')).body.template;
  const preview=await w.post('buyer','/reference/preview',{template,transcript:'羊腩参考四公斤'});
  // The first ref update is refused once, so the confirm re-reads at the new head and writes on its second attempt.
  w.repo.refUpdateFailures=1;
  counts.push(await capped(async()=>{
    const r=await w.post('buyer','/reference',confirmBody(template,preview.body,'req-000002'),locked(template.expectedBlobSha));
    assert.equal(r.status,200,JSON.stringify(r.body));return r.status;}));
  assert.equal(w.repo.commits.get(w.repo.head).parents.length,1);
  t.diagnostic(`fetch counts template/preview/confirm/confirm-after-unrelated-head: ${counts.join('/')}`);
});

test('the spoken words never reach the log or the commit',async()=>{
  const w=await opened(),{template}=await drill(w),logged=w.logs.length;
  const secret='羊腩参考三公斤，萝卜先不改';
  const preview=await w.post('buyer','/reference/preview',{template,transcript:secret});
  const r=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(r.status,200);
  const logText=JSON.stringify(w.logs.slice(logged)),message=w.repo.commits.get(r.body.commit).message,saved=w.repo.fileText(PATH);
  for(const [label,text] of [['log',logText],['commit message',message],['saved list',saved]])assert.equal(text.includes('萝卜先不改'),false,label);
  for(const entry of w.logs)assert.deepEqual(Object.keys(entry).sort(),['endpoint','role','status','time']);
  assert.deepEqual([...new Set(w.logs.slice(logged).map(entry=>entry.endpoint))].sort(),['POST /shopping-list/:id/reference','POST /shopping-list/:id/reference/preview']);
});

test('reference confirm: a preview with a waiting row is refused in part, and nothing is written',async()=>{
  const w=await opened(),writes=w.repo.writeCalls().length,refs=heads(w);
  const {template,preview}=await drill(w,{text:'这次午餐羊腩参考三公斤。羊腩 3'});
  assert.equal(preview.status,200,JSON.stringify(preview.body));assert.equal(preview.body.preview.ready,false);
  assert.ok(preview.body.preview.changes.some(change=>change.status==='ready'),'one row did come out ready');
  const part=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(part.status,400,JSON.stringify(part.body));assert.equal(part.body.errors[0].code,'invalid_selection');
  assert.equal(w.repo.writeCalls().length,writes,'nothing is written');assert.equal(heads(w),refs,'no ref update');
});

test('the same amount said or typed again is no change: the preview offers nothing that a confirm would refuse',async()=>{
  const w=await opened(),{template,preview}=await drill(w);
  const r=await w.post('buyer','/reference',confirmBody(template,preview.body),locked(template.expectedBlobSha));
  assert.equal(r.status,200,JSON.stringify(r.body));
  // The saved amount comes back from the file with its keys in the file's order; the same words are still the same amount.
  const {template:again,preview:same}=await drill(w),writes=w.repo.writeCalls().length;
  assert.deepEqual([same.body.preview.ready,same.body.preview.changes,same.body.preview.notes.map(note=>note.code)],[false,[],['unchanged']]);
  const typed=structuredClone(again);Object.assign(rowOf(typed,LAMB),{operation:'set',quantity:{value:3,unit:'kg'}});
  const repeated=await w.post('buyer','/reference/preview',{template:typed});
  assert.deepEqual([repeated.body.preview.changes,repeated.body.preview.notes.map(note=>note.code)],[[],['unchanged']]);
  // Another amount is a change as before, and a clear has something to take away.
  const other=await drill(w,{text:'这次午餐羊腩参考五公斤'}),clear=await drill(w,{text:'清除羊腩本次参考量'});
  assert.deepEqual([other.preview.body.preview.ready,other.preview.body.preview.changes[0].quantity,clear.preview.body.preview.changes[0].operation],[true,{value:5,unit:'kg'},'clear']);
  assert.equal(w.repo.writeCalls().length,writes,'previewing wrote nothing');
});

test("Sol's eighth review, through the route: a withdrawal of a garlic is read by the row it names; what is left is all a confirm can write, the other garlic keeps its saved amount, and a withdrawal not said of one row confirms nothing",async()=>{
  const w=await opened();
  // The curry's garlic has a reference of its own already.
  const seed=await drill(w,{text:'土豆咖喱鸡的蒜参考一公斤'});
  assert.equal(seed.preview.body.preview.ready,true,JSON.stringify(seed.preview.body));
  const seeded=await w.post('buyer','/reference',confirmBody(seed.template,seed.preview.body,'req-r9-seed'),locked(seed.template.expectedBlobSha));
  assert.equal(seeded.status,200,JSON.stringify(seeded.body));
  const lambGarlic=rowOf(seed.template,GARLIC),curryGarlic=rowOf(seed.template,'蒜');
  const amountOf=row=>w.stored().items.find(item=>item.ingredientRef===row.ingredientRef).reference?.quantity??null;
  const writes=w.repo.writeCalls().length,refs=heads(w);
  // The draft's one garlic taken back by the bare name, by the row picked, or by its row number: nothing is left to confirm,
  // and a confirm of the 3 kg the withdrawal took back, bound to that preview, is refused before anything is written.
  for(const [text,picks] of [['土豆咖喱鸡的蒜参考三公斤，蒜不要'],['土豆咖喱鸡的蒜参考三公斤，蒜不要',{蒜:curryGarlic.row}],[`第${curryGarlic.row}行参考三公斤，不要第${curryGarlic.row}行`]]){
    const {template}=await drill(w,{text:'蒜'});
    const r=await w.post('buyer','/reference/preview',{template,transcript:text,...(picks?{picks}:{})});
    assert.equal(r.status,200,JSON.stringify(r.body));
    assert.deepEqual([r.body.preview.ready,r.body.preview.changes,r.body.preview.notes.map(note=>[note.code,note.ingredientRef])],[false,[],[['keep',curryGarlic.ingredientRef]]],text);
    const forged={...confirmBody(template,r.body,'req-r9-forged'),changes:[{ingredientRef:curryGarlic.ingredientRef,...(curryGarlic.snapshotRefs?{snapshotRefs:curryGarlic.snapshotRefs}:{}),operation:'set',quantity:{value:3,unit:'kg'}}]};
    const refused=await w.post('buyer','/reference',forged,locked(template.expectedBlobSha));
    assert.deepEqual([refused.status,refused.body.errors?.[0]?.code,refused.body.errors?.[0]?.path],[400,'invalid_selection','/previewDigest'],text);
  }
  // Both garlics asked for and only the bare name taken back: nothing is ready, and neither the whole nor a part of it can be confirmed.
  const both=await drill(w,{text:'古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，蒜不要'});
  assert.deepEqual([both.preview.body.preview.ready,both.preview.body.preview.changes.map(change=>[change.ingredientRef,change.status,change.reasons])],
    [false,[[lambGarlic.ingredientRef,'needs-input',['unclear-request']],[curryGarlic.ingredientRef,'needs-input',['unclear-request']]]]);
  const none=await w.post('buyer','/reference',confirmBody(both.template,both.preview.body,'req-r9-none'),locked(both.template.expectedBlobSha));
  assert.deepEqual([none.status,none.body.errors?.[0]?.code],[400,'invalid_selection']);
  const part={...confirmBody(both.template,both.preview.body,'req-r9-part'),changes:[{ingredientRef:lambGarlic.ingredientRef,...(lambGarlic.snapshotRefs?{snapshotRefs:lambGarlic.snapshotRefs}:{}),operation:'set',quantity:{value:2,unit:'kg'}}]};
  const partly=await w.post('buyer','/reference',part,locked(both.template.expectedBlobSha));
  assert.deepEqual([partly.status,partly.body.errors?.[0]?.code],[400,'invalid_selection']);
  assert.deepEqual([w.repo.writeCalls().length,heads(w),amountOf(lambGarlic),amountOf(curryGarlic)],[writes,refs,null,{value:1,unit:'kg'}],'nothing was written');
  // Said with its dish: only the lamb dish's 2 kg is ready; the confirm writes that row alone, and read back the curry's garlic keeps its 1 kg.
  const named=await drill(w,{text:'古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，土豆咖喱鸡的蒜不要'});
  assert.deepEqual([named.preview.body.preview.ready,named.preview.body.preview.changes.map(change=>[change.ingredientRef,change.status,change.quantity])],
    [true,[[lambGarlic.ingredientRef,'ready',{value:2,unit:'kg'}]]]);
  const saved=await w.post('buyer','/reference',confirmBody(named.template,named.preview.body,'req-r9-named'),locked(named.template.expectedBlobSha));
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.deepEqual([heads(w)-refs,amountOf(lambGarlic),amountOf(curryGarlic)],[1,{value:2,unit:'kg'},{value:1,unit:'kg'}]);
  const reopened=await w.get('buyer','/reference-template');
  assert.equal(reopened.status,200,JSON.stringify(reopened.body));
  const again=await w.post('buyer','/reference/preview',{template:reopened.body.template,transcript:'古法羊腩煲的蒜参考两公斤'});
  assert.deepEqual([again.body.preview.changes,again.body.preview.notes.map(note=>[note.code,note.ingredientRef])],[[],[['unchanged',lambGarlic.ingredientRef]]],'read back, the lamb dish garlic is the 2 kg confirmed');
});

test("Astra's ninth review, through the route: a garlic named in a withdrawal with a breath around 的, or with the withdrawal said first, is taken back; the confirm of that preview writes the other garlic only, and the one taken back keeps its saved amount",async()=>{
  const seeded=async()=>{
    const w=await opened();
    const seed=await drill(w,{text:'土豆咖喱鸡的蒜参考一公斤'});
    const r=await w.post('buyer','/reference',confirmBody(seed.template,seed.preview.body,'req-r10-seed'),locked(seed.template.expectedBlobSha));
    assert.equal(r.status,200,JSON.stringify(r.body));
    const amountOf=row=>w.stored().items.find(item=>item.ingredientRef===row.ingredientRef).reference?.quantity??null;
    return {w,lamb:rowOf(seed.template,GARLIC),curry:rowOf(seed.template,'蒜'),amountOf};
  };
  for(const last of ['土豆咖喱鸡的 蒜不要','土豆咖喱鸡 的蒜不要','撤回土豆咖喱鸡的蒜']){
    const {w,lamb,curry,amountOf}=await seeded(),refs=heads(w);
    const {template,preview}=await drill(w,{text:`古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考三公斤，${last}`});
    assert.deepEqual([preview.body.preview.ready,preview.body.preview.changes.map(change=>[change.ingredientRef,change.status,change.quantity])],[true,[[lamb.ingredientRef,'ready',{value:2,unit:'kg'}]]],last);
    const r=await w.post('buyer','/reference',confirmBody(template,preview.body,'req-r10-confirm'),locked(template.expectedBlobSha));
    assert.equal(r.status,200,JSON.stringify(r.body));
    assert.deepEqual([heads(w)-refs,amountOf(lamb),amountOf(curry)],[1,{value:2,unit:'kg'},{value:1,unit:'kg'}],last);
    const again=await drill(w,{text:'古法羊腩煲的蒜参考两公斤，土豆咖喱鸡的蒜参考一公斤'});
    assert.deepEqual([again.preview.body.preview.changes,again.preview.body.preview.notes.map(note=>note.code)],[[],['unchanged','unchanged']],`${last}: read back`);
  }
  // Only the curry's garlic asked for and taken back with a breath: nothing to confirm, and its 3 kg bound to that preview is refused unwritten.
  const {w,curry,amountOf}=await seeded(),writes=w.repo.writeCalls().length;
  const {template,preview}=await drill(w,{text:'土豆咖喱鸡的蒜参考三公斤，土豆咖喱鸡 的 蒜不要'});
  assert.deepEqual([preview.body.preview.ready,preview.body.preview.changes,preview.body.preview.notes.map(note=>[note.code,note.ingredientRef])],[false,[],[['keep',curry.ingredientRef]]]);
  const forged={...confirmBody(template,preview.body,'req-r10-forged'),changes:[{ingredientRef:curry.ingredientRef,...(curry.snapshotRefs?{snapshotRefs:curry.snapshotRefs}:{}),operation:'set',quantity:{value:3,unit:'kg'}}]};
  const refused=await w.post('buyer','/reference',forged,locked(template.expectedBlobSha));
  assert.deepEqual([refused.status,refused.body.errors?.[0]?.code,refused.body.errors?.[0]?.path,w.repo.writeCalls().length-writes,amountOf(curry)],[400,'invalid_selection','/previewDigest',0,{value:1,unit:'kg'}]);
});

test("Astra's tenth review, through the route: a withdrawal of the whole draft with a breath inside its words leaves nothing to confirm; a confirm of either row or of both, bound to that preview, is refused, and the saved amount reads back as it was",async()=>{
  for(const last of ['重新 说','算 了','不要这 些']){
    const w=await opened();
    const seed=await drill(w,{text:'土豆咖喱鸡的蒜参考一公斤'});
    const seeded=await w.post('buyer','/reference',confirmBody(seed.template,seed.preview.body,'req-r11-seed'),locked(seed.template.expectedBlobSha));
    assert.equal(seeded.status,200,JSON.stringify(seeded.body));
    const lamb=rowOf(seed.template,GARLIC),curry=rowOf(seed.template,'蒜');
    const amountOf=row=>w.stored().items.find(item=>item.ingredientRef===row.ingredientRef).reference?.quantity??null;
    const writes=w.repo.writeCalls().length,refs=heads(w);
    const {template,preview}=await drill(w,{text:`土豆咖喱鸡的蒜参考三公斤，古法羊腩煲的蒜参考两公斤，${last}`});
    assert.deepEqual([preview.status,preview.body.preview.ready,preview.body.preview.changes.filter(change=>change.status==='ready')],[200,false,[]],last);
    const set=(row,value)=>({ingredientRef:row.ingredientRef,...(row.snapshotRefs?{snapshotRefs:row.snapshotRefs}:{}),operation:'set',quantity:{value,unit:'kg'}});
    for(const [which,changes] of [['the lamb dish garlic',[set(lamb,2)]],['the curry garlic',[set(curry,3)]],['both',[set(curry,3),set(lamb,2)]]]){
      const r=await w.post('buyer','/reference',{...confirmBody(template,preview.body,`req-r11-${which.replaceAll(' ','-')}`),changes},locked(template.expectedBlobSha));
      assert.deepEqual([r.status,r.body.errors?.[0]?.code,r.body.errors?.[0]?.path],[400,'invalid_selection','/previewDigest'],`${last}: ${which}`);
    }
    assert.deepEqual([w.repo.writeCalls().length-writes,heads(w)-refs,amountOf(lamb),amountOf(curry)],[0,0,null,{value:1,unit:'kg'}],`${last}: nothing written`);
    const reopened=await w.get('buyer','/reference-template');
    assert.equal(reopened.status,200,JSON.stringify(reopened.body));
    const again=await w.post('buyer','/reference/preview',{template:reopened.body.template,transcript:'土豆咖喱鸡的蒜参考一公斤'});
    assert.deepEqual(again.body.preview.notes.map(note=>[note.code,note.ingredientRef]),[['unchanged',curry.ingredientRef]],`${last}: read back`);
  }
});
