/**
 * "This list's reference" on the purchase page: dictate or type a one-off amount for one row, check a preview,
 * confirm, and see it or clear it. The service (core) judges every word; the page only carries the words, never
 * stores them, and never lets a reference into what is copied for suppliers.
 *
 * Component-level evidence over the real renderer and the real API object. The three reference routes are served
 * here by the real core functions; this is not Worker, browser or deployment evidence.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import * as core from '../../core/dist/index.js';
import {A,B,btn,inputs,ribs,selection,setup,walk,flush} from './team-meals-pages-shopping-harness.mjs';

const sha=text=>createHash('sha256').update(text,'utf8').digest('hex');
const basisOf=list=>({sourceRevision:list.basis.sourceRevision,selection:list.basis.selection});
/** The harness list as core builds it from the fixture, with or without a `patch` the harness also applies. */
const buildList=(patch)=>{const data=inputs(A);patch?.(data,A);return core.createShoppingList('team-shop',{sourceRevision:A,selection},data,'2');};
/** The row of the list whose ingredient is called `zh` (first match), in the unpatched fixture. */
const rowNamed=zh=>{
  const list=buildList(),projection=core.projectTeamMeals(inputs(A),basisOf(list),{identity:'canonical'});
  const row=list.items.find(item=>projection.ingredients[item.ingredientRef]?.name?.zh===zh);
  assert.ok(row,`row ${zh}`);return row;
};
const setOn=(list,ref,quantity,requestId='req-seeded-1')=>{const item=list.items.find(i=>i.ingredientRef===ref);
 return core.applyReferenceChanges(list,[{ingredientRef:ref,...(item.snapshotRefs?{snapshotRefs:item.snapshotRefs}:{}),operation:'set',quantity}],requestId,{previewDigest:'0'.repeat(64),expectedBlobSha:'0'.repeat(40),requestDigest:'0'.repeat(64)});};
const decide=(list,decisions)=>decisions.reduce((value,[ref,decision,bought])=>core.applyShoppingDecision(value,ref,decision,bought),list);
/** What the Worker binds a confirm to: the digest of the whole request, over everything the page sent. */
const bindingOf=(id,body)=>({previewDigest:body.previewDigest,expectedBlobSha:body.expectedBlobSha,
 requestDigest:sha(core.referenceRequestBinding({listId:id,shoppingListVersion:body.shoppingListVersion,basis:body.basis,expectedBlobSha:body.expectedBlobSha,
  requestId:body.requestId,previewDigest:body.previewDigest,changes:body.changes}))});

/** Serves the three reference routes with the real core functions against the harness's saved list. */
function referenceService({catalog=()=>inputs(A)}={}){
 const served=[];let behavior=null,seq=0;
 /** A confirm lands as the Worker writes it: one commit with the rows and the receipt of the request. */
 const land=(list,sources,history,id,body,seen=true)=>{
  const commit=(++seq).toString(16).padStart(40,'0'),next={content:core.applyReferenceChanges(list,body.changes,body.requestId,bindingOf(id,body)),commit,blobSha:`reference-${seq}`};
  history.set(`${id}:${commit}`,next);if(seen)sources.set(id,next);return next;
 };
 const serve=async context=>{
  const {url,init}=context;
  const match=/^\/shopping-list\/([a-z0-9-]+)(\/reference-template|\/reference\/preview|\/reference)$/.exec(url.pathname);if(!match)return undefined;
  const [,id,route]=match,saved=context.sources.get(id),list=saved.content;
  const body=init.method==='POST'?JSON.parse(init.body):undefined;
  served.push({route,body,match:new Headers(init.headers).get('If-Match')});
  /** What the Worker answers, judged when the call is answered rather than when it arrived. */
  const normal=()=>{
   const {json,failure,sources,history}=context;
   const projection=core.projectTeamMeals(catalog(),list.basis,{identity:'canonical'});
   if(route==='/reference-template')return json({ok:true,commit:saved.commit,template:core.exportReferenceTemplate(list,projection,saved.blobSha)});
   if(route==='/reference/preview'){
    const preview=core.previewReferenceChanges(body.template,body.transcript??undefined,{uses:core.referenceUses(projection),stored:list},body.picks);
    return json({ok:true,commit:saved.commit,preview,previewDigest:sha(core.referencePreviewBinding(preview))});
   }
   // Judged as the Worker judges it, against the list as it is saved when the answer is made: a request the saved list
   // already knows is answered as a replay before any lock is looked at, and one cut from an older list is a conflict.
   const now=sources.get(id)??saved,binding=bindingOf(id,body);
   if(core.classifyReferenceRequest(now.content,body.changes,body.requestId,binding)==='replay')return json({ok:true,commit:now.commit,blobSha:now.blobSha,unchanged:true,replayed:true,warnings:[]});
   if(new Headers(init.headers).get('If-Match')!==now.blobSha)return failure(409,'conflict');
   if(sha(core.referenceConfirmBinding(now.content,body.changes,body.expectedBlobSha))!==body.previewDigest)return failure(400,'invalid_selection');
   const next=land(now.content,sources,history,id,body);
   return json({ok:true,commit:next.commit,blobSha:next.blobSha,unchanged:false,replayed:false,warnings:[]});
  };
  const reply=behavior?.(route);if(reply)return reply({...context,normal,list,body,id});
  return normal();
 };
 return {serve,served,
  /** The next call to `route` answers with this status and code instead. */
  refuse(route,status,code){behavior=r=>r===route?({failure})=>failure(status,code):null;},
  /** The next call to `route` answers with this status and code instead, once. */
  refuseOnce(route,status,code){let once=true;behavior=r=>r===route&&once?(once=false,({failure})=>failure(status,code)):null;},
  /** The next confirm is saved, but its answer never arrives. */
  loseConfirm(){let once=true;behavior=r=>r==='/reference'&&once?(once=false,({sources,history,id,list,body})=>{land(list,sources,history,id,body);throw new TypeError('lost response');}):null;},
 /** The next confirm never reaches the service: nothing is saved, and no answer comes back. */
 neverConfirm(){let once=true;behavior=r=>r==='/reference'&&once?(once=false,()=>{throw new TypeError('request never reached the service');}):null;},
 /**
  * The next call to `route` is answered only when `release()` is called, so the cook can act while it is on its way.
   * `lose`: the confirm lands, and its answer never arrives. `hide`: the confirm lands where the page cannot read the
   * list back. `landed` is what the confirm saved.
   */
  hold(route,{lose=false,hide=false}={}){
   let release,landed;const gate=new Promise(resolve=>{release=resolve;});
   behavior=r=>r===route?async({normal,json,sources,history,id,list,body})=>{
    behavior=null;await gate;
    if(route!=='/reference')return normal();
    landed=land(list,sources,history,id,body,!hide);
    if(hide)sources.delete(id);
    if(lose)throw new TypeError('lost response');
    return json({ok:true,commit:landed.commit,blobSha:landed.blobSha,unchanged:false,replayed:false,warnings:[]});
   }:null;
   return {release,get landed(){return landed;}};
  },
  /**
   * The next call to `route` is answered only when `release()` is called, and then as the service stands at that moment:
   * the saved list may have been saved again by another window while the call was on its way.
   */
  holdAnswer(route){let release;const gate=new Promise(resolve=>{release=resolve;});behavior=r=>r===route?async({normal})=>{behavior=null;await gate;return normal();}:null;return {release};}};
}

/** A page whose three reference routes are served by the real core functions; `served` is what it was asked. */
const withReference=async (options={})=>{
 // The service sees the same catalog as the page, a `patch` included.
 const catalog=()=>{const data=inputs(A);options.patch?.(data,A);return data;};
 const service=referenceService({catalog}),w=await setup({...options,serve:service.serve});
 w.served=service.served;w.service=service;return w;
};
const node=(el,attr,value)=>walk(el).find(n=>n.attrs[attr]===value);
const action=(el,name,ref)=>walk(el).find(n=>n.tagName==='BUTTON'&&n.attrs['data-reference-action']===name&&(ref===undefined||n.attrs['data-ref']===ref));
const actions=(el,name)=>walk(el).filter(n=>n.tagName==='BUTTON'&&n.attrs['data-reference-action']===name);
const textArea=card=>{const area=card.children.find(n=>n.tagName==='TEXTAREA');assert.ok(area,'copy text');return area.value;};
const typed=async(el,attr,value,event='input')=>{const input=node(el,'data-reference-input',attr);assert.ok(input,`input ${attr}`);input.value=value;input.dispatch(event);await flush();return input;};
const click=async(el,button,label)=>{assert.ok(button,`button ${label}`);assert.equal(button.disabled,false,`button ${label} is enabled`);button.click();await flush();};
const preview=async el=>{await click(el,action(el,'preview'),'preview');};
const textOf=el=>walk(el).map(n=>n.text).join('\n');
const confirms=w=>w.served.filter(s=>s.route==='/reference');
const previews=w=>w.served.filter(s=>s.route==='/reference/preview');

test('a saved reference shows on its own row and in the full record, never in what goes to suppliers',async()=>{
 const tomato=rowNamed('番茄'),rib=rowNamed('排骨'),chili=rowNamed('小米辣');
 const buying=list=>decide(list,[[rib.ingredientRef,'buy'],[tomato.ingredientRef,'buy'],[chili.ingredientRef,'buy',true]]);
 const plain=await setup({lang:'en'});plain.sources.get('team-shop').content=buying(plain.sources.get('team-shop').content);
 const before=await plain.mount();
 assert.equal(walk(before).some(n=>n.attrs['data-reference']!==undefined),false,'no reference node without a saved reference');
 const supplierText=textArea(node(before,'data-copy','suppliers'));
 const sectionText=walk(before).filter(n=>n.tagName==='TEXTAREA'&&n.parentNode?.attrs?.['data-copy']==='section').map(n=>n.value).sort();
 assert.ok(supplierText.includes('Tomato'),'the fixture really lists tomato for the supplier');

 const saved=await setup({lang:'en'});saved.sources.get('team-shop').content=setOn(buying(saved.sources.get('team-shop').content),tomato.ingredientRef,{value:3,unit:'kg'});
 const shown=await saved.mount();
 const line=node(shown,'data-reference',tomato.ingredientRef);
 assert.ok(line,'the row shows its reference');assert.match(line.textContent,/This list’s reference: 3 kg/);
 assert.deepEqual(walk(shown).filter(n=>n.attrs['data-reference']!==undefined).map(n=>n.attrs['data-reference']),[tomato.ingredientRef],'only that row');
 for(const w of [plain,saved])assert.equal(w.calls.filter(c=>c.path.includes('/reference')).length,0,'nothing about references is read until asked');
 const record=textArea(node(shown,'data-copy','record')).split('\n').filter(l=>l.includes('This list’s reference:'));
 assert.equal(record.length,1);assert.match(record[0],new RegExp(`^\\s+Tomato \\[${tomato.ingredientRef}\\] · This list’s reference: 3 kg$`));
 assert.equal(textArea(node(shown,'data-copy','suppliers')),supplierText,'the whole supplier copy is byte for byte the same');
 assert.deepEqual(walk(shown).filter(n=>n.tagName==='TEXTAREA'&&n.parentNode?.attrs?.['data-copy']==='section').map(n=>n.value).sort(),sectionText,'every section copy is byte for byte the same');
 // A cleared row keeps no amount: nothing is shown, nothing is copied.
 const cleared=saved.sources.get('team-shop').content;cleared.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference={revision:2,requestId:'req-seeded-2'};
 await saved.fresh();const after=await saved.mount();
 assert.equal(walk(after).some(n=>n.attrs['data-reference']!==undefined),false);
 assert.equal(textArea(node(after,'data-copy','record')).includes('This list’s reference:'),false);
 saved.cleanup();plain.cleanup();
});

test('dictate, preview, confirm: the named row alone is saved and the words do not stay on the page',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄');
 const untouched=w.sources.get('team-shop').content;
 const stored=[],origins={local:globalThis.localStorage.setItem,session:globalThis.sessionStorage.setItem};
 globalThis.localStorage.setItem=globalThis.sessionStorage.setItem=(k,v)=>{stored.push([k,v]);};
 try{
  const el=await w.mount();
  assert.equal(node(el,'data-reference-input','transcript').value,'','the box starts empty');
  await typed(el,'transcript','这次午餐番茄参考三公斤');await preview(el);
  assert.ok(node(el,'data-reference-preview','ready'),'the preview is ready');
  const row=node(el,'data-reference-change',tomato.ingredientRef);
  assert.equal(row.attrs['data-status'],'ready');assert.match(row.textContent,/本次参考 3 千克/);
  assert.match(el.textContent,/原方、备料、预计采购和购买状态都不变/,'the panel says what a reference does not touch');
  const confirm=action(el,'confirm');assert.match(confirm.textContent,/确认保存 1 行/);
  await click(el,confirm,'confirm');
  const [post]=confirms(w);assert.ok(post,'one confirm');
  assert.equal(post.match,'initial','the lock is the blob the template was cut from');
  assert.match(post.body.requestId,/^ref-[0-9a-f-]{36}$/);
  assert.deepEqual([post.body.listId,post.body.expectedBlobSha,post.body.shoppingListVersion,post.body.basis],['team-shop','initial','2',untouched.basis]);
  assert.deepEqual(post.body.changes,[{ingredientRef:tomato.ingredientRef,snapshotRefs:tomato.snapshotRefs,operation:'set',quantity:{value:3,unit:'kg'}}]);
  const now=w.sources.get('team-shop').content;
  assert.deepEqual(now.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference,{revision:1,requestId:post.body.requestId,quantity:{value:3,unit:'kg'}});
  assert.deepEqual(now.items.filter(item=>item.ingredientRef!==tomato.ingredientRef),untouched.items.filter(item=>item.ingredientRef!==tomato.ingredientRef),'every other row is exactly as it was');
  assert.deepEqual([now.basis,now.id,now.shoppingListVersion],[untouched.basis,untouched.id,untouched.shoppingListVersion]);
  assert.match(node(el,'data-reference',tomato.ingredientRef).textContent,/本次参考 3 千克/,'the row shows what was saved');
  assert.match(node(el,'data-reference-saved','true').textContent,/已保存 1 行/);
  assert.equal(node(el,'data-reference-input','transcript').value,'','the words are gone once confirmed');
  assert.equal(textOf(el).includes('参考三公斤'),false,'the words are nowhere on the page');
  assert.equal(JSON.stringify(now).includes('参考三公斤'),false,'the words are not in the list');
  assert.deepEqual(stored,[],'nothing about the transcript reaches browser storage');
  assert.equal(node(el,'data-reference-preview','ready'),undefined,'nothing is left to confirm');assert.equal(action(el,'confirm').disabled,true);
  assert.equal(confirms(w).length,1,'no second write');
 }finally{Object.assign(globalThis.localStorage,{setItem:origins.local});Object.assign(globalThis.sessionStorage,{setItem:origins.session});}
 w.cleanup();
});

test('a missing unit waits: confirm stays closed until the row is typed, and the typed row is saved as typed',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄');
 const el=await w.mount();
 await typed(el,'transcript','番茄 3');await preview(el);
 const row=node(el,'data-reference-change',tomato.ingredientRef);
 assert.equal(row.attrs['data-status'],'needs-input');assert.match(row.textContent,/缺单位/);
 assert.equal(action(el,'confirm').disabled,true,'nothing is saved while a unit is missing');assert.equal(confirms(w).length,0);
 await click(el,action(el,'type-instead',tomato.ingredientRef),'type instead');
 assert.deepEqual(['row','value','unit','operation'].map(name=>node(el,'data-reference-input',name).value),[tomato.ingredientRef,'3','','set'],'the typed row starts from what was said');
 await typed(el,'unit','kg','change');await click(el,action(el,'fill'),'fill');
 const sent=previews(w).at(-1).body;
 assert.equal(sent.transcript,'番茄 3','the words are still there to be corrected');
 assert.deepEqual(sent.template.items.find(item=>item.ingredientRef===tomato.ingredientRef).quantity,{value:3,unit:'kg'},'the typed amount travels in the sheet’s own columns');
 assert.equal(action(el,'confirm').disabled,false);
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(confirms(w)[0].body.changes,[{ingredientRef:tomato.ingredientRef,snapshotRefs:tomato.snapshotRefs,operation:'set',quantity:{value:3,unit:'kg'}}]);
 assert.equal('origin' in confirms(w)[0].body.changes[0],false,'how the amount was entered is shown in the preview and neither sent nor saved');
 w.cleanup();
});

test('a negation and a change said in one clause wait for the cook, in the words of that language; the row can be typed instead from what was heard',async()=>{
 // Sol's fourth review, item 2. The service judges the words; the page says why the row waits, in its own words in each
 // language, and opens the typed row with the amount that was heard.
 const said={zh:/既说了「不」或「别」，又说了要怎么改/,en:/says both "not" and how to change the row/,uk:/сказано і «ні», і як змінити значення/};
 for(const [lang,words] of Object.entries(said)){
  const w=await withReference({lang}),tomato=rowNamed('番茄'),el=await w.mount();
  await typed(el,'transcript','番茄不是参考三公斤');await preview(el);
  const row=node(el,'data-reference-change',tomato.ingredientRef);
  assert.deepEqual([row.attrs['data-status'],action(el,'confirm').disabled,confirms(w).length],['needs-input',true,0],lang);
  assert.match(row.textContent,words,`${lang}: the reason, in that language`);
  await click(el,action(el,'type-instead',tomato.ingredientRef),'type instead');
  assert.deepEqual(['row','value','unit','operation'].map(name=>node(el,'data-reference-input',name).value),[tomato.ingredientRef,'3','kg','set'],`${lang}: the typed row starts from what was heard`);
  await click(el,action(el,'fill'),'fill');
  assert.deepEqual([node(el,'data-reference-change',tomato.ingredientRef).attrs['data-status'],action(el,'confirm').disabled],['ready',false],`${lang}: the typed answer settles what the words left open`);
  await click(el,action(el,'confirm'),'confirm');
  assert.deepEqual([confirms(w)[0].body.changes,w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity],
   [[{ingredientRef:tomato.ingredientRef,snapshotRefs:tomato.snapshotRefs,operation:'set',quantity:{value:3,unit:'kg'}}],{value:3,unit:'kg'}]);
  w.cleanup();
 }
});

test('a market unit is converted only when the cook accepts the suggestion; a shared name asks which row',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄');
 let el=await w.mount();
 await typed(el,'transcript','番茄三斤');await preview(el);
 assert.equal(action(el,'confirm').disabled,true,'三斤 is not saved as heard');
 assert.match(node(el,'data-reference-change',tomato.ingredientRef).textContent,/1\.5 千克/,'the converted amount is offered');
 await click(el,action(el,'accept-suggestion',tomato.ingredientRef),'suggestion');
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(confirms(w)[0].body.changes[0].quantity,{value:1.5,unit:'kg'});
 w.cleanup();

 // Two rows with one name: the preview offers both and saves only the one the cook picks.
 const twin=await withReference({lang:'zh',patch(data){
  data.ingredients['tomato-twin']={schemaVersion:'2',name:{zh:'番茄'},baseUnit:'g',trackStock:false};
  data.dishes['ribs-dish'].components.push({ingredientRef:'tomato-twin',qty:{value:200,unit:'g'}});
 }});
 el=await twin.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const picks=actions(el,'pick');
 assert.deepEqual(picks.map(n=>n.attrs['data-ref']).sort(),[tomato.ingredientRef,'tomato-twin'].sort(),'both rows are offered');
 assert.equal(action(el,'confirm').disabled,true);
 await click(el,picks.find(n=>n.attrs['data-ref']===tomato.ingredientRef),'pick');
 // The pick is the cook's choice of row, not a typed answer: the words go again with that choice, and the service
 // judges the row under the scope the words stated. Nothing is typed on the cook's behalf.
 const chosen=previews(twin).at(-1).body;
 assert.deepEqual([chosen.transcript,chosen.picks],['番茄参考三公斤',{'番茄':chosen.template.items.find(item=>item.ingredientRef===tomato.ingredientRef).row}]);
 assert.ok(chosen.template.items.every(item=>item.operation==='keep'&&item.quantity===null));
 await click(el,action(el,'unpick'),'choose another row');
 assert.equal(actions(el,'pick').length,2,'the choice of rows is offered again');
 assert.equal(action(el,'confirm').disabled,true);
 await click(el,actions(el,'pick').find(n=>n.attrs['data-ref']===tomato.ingredientRef),'pick');
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(confirms(twin)[0].body.changes.map(c=>c.ingredientRef),[tomato.ingredientRef]);
 assert.equal(twin.sources.get('team-shop').content.items.find(item=>item.ingredientRef==='tomato-twin').reference,undefined);
 twin.cleanup();
});

test('what cannot be applied waits in the preview: no row named, a name the list does not have, two amounts, a purchase instruction',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 const waits=async(text,shown)=>{
  await typed(el,'transcript',text);await preview(el);
  assert.equal(node(el,'data-reference-preview','ready'),undefined,text);
  assert.equal(action(el,'confirm').disabled,true,text);
  assert.match(textOf(node(el,'data-reference-preview').parentNode),shown);
 };
 await waits('清除',/没有说是哪一行/);
 await waits('番茄参考三公斤。牛肉参考两公斤',/牛肉[\s\S]*清单里没有这一项/);
 await waits('番茄参考三公斤或五公斤',/两个数/);
 await waits('买三公斤番茄',/购买状态要在这里另外点选/);
 assert.equal(confirms(w).length,0,'nothing was confirmed');
 w.cleanup();
});

test('clearing goes through the same preview: by the row’s own button, and by voice',async()=>{
 const tomato=rowNamed('番茄');
 const w=await withReference({lang:'zh'});
 w.sources.get('team-shop').content=setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:3,unit:'kg'});
 const el=await w.mount();
 assert.match(node(el,'data-reference',tomato.ingredientRef).textContent,/本次参考 3 千克/);
 await click(el,action(el,'clear',tomato.ingredientRef),'clear');
 const row=node(el,'data-reference-change',tomato.ingredientRef);
 assert.equal(row.attrs['data-status'],'ready');assert.match(row.textContent,/清除/);assert.match(el.textContent,/3 千克/,'the preview shows what is saved now');
 assert.equal(confirms(w).length,0,'the button only asks for a preview');
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(confirms(w)[0].body.changes,[{ingredientRef:tomato.ingredientRef,snapshotRefs:tomato.snapshotRefs,operation:'clear'}]);
 assert.equal(walk(el).some(n=>n.attrs['data-reference']!==undefined),false,'the row no longer shows a reference');
 const kept=w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef);
 assert.deepEqual([kept.reference,kept.decision],[{revision:2,requestId:confirms(w)[0].body.requestId},'check'],'clearing touches neither the decision nor anything else');
 w.cleanup();

 const v=await withReference({lang:'zh'});
 v.sources.get('team-shop').content=setOn(v.sources.get('team-shop').content,tomato.ingredientRef,{value:3,unit:'kg'});
 const spoken=await v.mount();
 await typed(spoken,'transcript','清除番茄本次参考量');await preview(spoken);
 assert.equal(node(spoken,'data-reference-change',tomato.ingredientRef).attrs['data-status'],'ready');
 await click(spoken,action(spoken,'confirm'),'confirm');
 assert.deepEqual(confirms(v)[0].body.changes.map(c=>[c.ingredientRef,c.operation]),[[tomato.ingredientRef,'clear']]);
 assert.equal('quantity' in confirms(v)[0].body.changes[0],false);
 v.cleanup();
});

test('a row merged across meals and spoken for one meal is opened up; it is taken whole only when the cook says so',async()=>{
 // The same dish is also that day's dinner, so 排骨 is one row standing for two meals.
 const both=[...selection,{menuPlanRef:'team-week',date:'2026-09-14',mealType:'dinner'}];
 const dinner=data=>{data.menuPlans['team-week'].meals.push({date:'2026-09-14',mealType:'dinner',dishRef:'ribs-dish',plannedServings:2});};
 const w=await withReference({lang:'zh',selection:both,patch:dinner});
 const saved=w.sources.get('team-shop'),row=saved.content.items.find(item=>item.ingredientRef===ribs);
 assert.ok(row,'the lunch and dinner rows are merged');
 let el=await w.mount();
 await typed(el,'transcript','这次午餐排骨参考三公斤');await preview(el);
 const held=node(el,'data-reference-change',ribs);
 assert.equal(held.attrs['data-status'],'needs-input');
 assert.match(held.textContent,/这一行还用于别的餐次；参考量是整行一个数，不分摊/);
 // Every meal the row stands for, and which of them was named.
 assert.match(node(el,'data-reference-uses','true').textContent,/这一行来自：9月14日 午餐 · 红烧排骨（说到的）；9月14日 晚餐 · 红烧排骨（没说到）/);
 assert.match(held.textContent,/只改其中一餐，请换一份范围更窄的已存清单再口述/,'the other way out is named');
 assert.equal(action(el,'confirm').disabled,true,'nothing is saved, and nothing is split, on the cook’s behalf');
 assert.deepEqual(previews(w).at(-1).body.template.items.filter(item=>item.operation!=='keep'),[],'the words alone fill no row');
 const take=action(el,'accept-whole-row',ribs);
 assert.match(take.textContent,/按整行采用（3 千克）/,'the button carries the amount that was heard');
 await click(el,take,'whole row');
 const taken=node(el,'data-reference-change',ribs);
 assert.equal(taken.attrs['data-status'],'ready');
 assert.equal(node(el,'data-reference-uses','true'),undefined,'a row taken whole is no longer held');
 assert.deepEqual(previews(w).at(-1).body.template.items.filter(item=>item.operation!=='keep').map(({ingredientRef,operation,quantity})=>({ingredientRef,operation,quantity})),
  [{ingredientRef:ribs,operation:'set',quantity:{value:3,unit:'kg'}}],'the confirmation is that row, typed with the heard amount');
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(confirms(w)[0].body.changes,[{ingredientRef:ribs,snapshotRefs:row.snapshotRefs,operation:'set',quantity:{value:3,unit:'kg'}}]);
 assert.deepEqual(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===ribs).reference.quantity,{value:3,unit:'kg'});

 // Clearing is held to the same rule: "lunch only" would also take away what dinner stands for.
 await typed(el,'transcript','清除午餐排骨本次参考量');await preview(el);
 const clearHeld=node(el,'data-reference-change',ribs);
 assert.equal(clearHeld.attrs['data-status'],'needs-input');
 assert.equal(action(el,'confirm').disabled,true);
 await click(el,action(el,'accept-whole-row',ribs),'clear the whole row');
 assert.equal(node(el,'data-reference-change',ribs).attrs['data-status'],'ready');
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(confirms(w)[1].body.changes,[{ingredientRef:ribs,snapshotRefs:row.snapshotRefs,operation:'clear'}]);
 assert.deepEqual(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===ribs).reference,{revision:2,requestId:confirms(w)[1].body.requestId});
 w.cleanup();

 // The words name both meals: the row is taken as it stands, with no question.
 const bothNamed=await withReference({lang:'zh',selection:both,patch:dinner});
 el=await bothNamed.mount();
 await typed(el,'transcript','这次午餐和晚餐排骨参考三公斤');await preview(el);
 assert.equal(node(el,'data-reference-change',ribs).attrs['data-status'],'ready');
 assert.equal(node(el,'data-reference-uses','true'),undefined);
 bothNamed.cleanup();
});

test('a weekday the list has more than once asks for the date in words, offers no whole-row button, and "every Monday" takes the row as it stands',async()=>{
 // 排骨 is one row standing for the lunch of two Mondays, 9月14日 and 9月21日.
 const mondays=[...selection,{menuPlanRef:'team-week',date:'2026-09-21',mealType:'lunch'}];
 const again=data=>{data.menuPlans['team-week'].meals.push({date:'2026-09-21',mealType:'lunch',dishRef:'ribs-dish',plannedServings:2});};
 const w=await withReference({lang:'zh',selection:mondays,patch:again});
 assert.ok(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===ribs),'the two Mondays are one row');
 let el=await w.mount();
 await typed(el,'transcript','周一的排骨参考三公斤');await preview(el);
 const held=node(el,'data-reference-change',ribs);
 assert.equal(held.attrs['data-status'],'needs-input');
 assert.match(held.textContent,/清单里有不止一个这一天，没说是哪一天/);
 assert.match(node(el,'data-reference-uses','true').textContent,/这一行来自：9月14日 午餐 · 红烧排骨（没说到）；9月21日 午餐 · 红烧排骨（没说到）/);
 assert.match(held.textContent,/请说清楚是哪一天的日期再预览；这几天的同一行都要改，就说「每个周一」/);
 assert.equal(action(el,'accept-whole-row',ribs),undefined,'taking the row whole answers nothing while the day is unsettled');
 assert.equal(action(el,'confirm').disabled,true);
 // "Every Monday" names both: the row is taken as it stands, with no question, and the confirm carries it whole.
 await typed(el,'transcript','每个周一排骨参考三公斤');await preview(el);
 assert.equal(node(el,'data-reference-change',ribs).attrs['data-status'],'ready');
 assert.equal(node(el,'data-reference-uses','true'),undefined);
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===ribs).reference.quantity,{value:3,unit:'kg'});
 w.cleanup();

 // A meal the row is not used for is said so next to the meals it is used for, and is not offered as a whole-row question.
 const dayOnly=[...selection,{menuPlanRef:'team-week',date:'2026-09-14',mealType:'dinner'}];
 const dinner=data=>{
  data.menuPlans['team-week'].meals.push({date:'2026-09-14',mealType:'dinner',dishRef:'ribs-dish',plannedServings:2});
  // A second dish at lunch only, so 豆腐 is a row that lunch alone uses.
  data.ingredients.tofu={schemaVersion:'2',name:{zh:'豆腐'},baseUnit:'g',trackStock:false};
  data.dishes['tofu-dish']={schemaVersion:'3',name:{zh:'家常豆腐'},baseServings:2,status:'active',components:[{ingredientRef:'tofu',qty:{value:400,unit:'g'}}],steps:[]};
  data.menuPlans['team-week'].meals.push({date:'2026-09-14',mealType:'lunch',dishRef:'tofu-dish',plannedServings:2});
 };
 const two=await withReference({lang:'zh',selection:dayOnly,patch:dinner});
 el=await two.mount();
 await typed(el,'transcript','晚餐豆腐参考三公斤');await preview(el);
 const sole=previews(two).at(-1).body.template.items.find(item=>item.label==='豆腐');
 assert.ok(sole,'the lunch-only row');
 const off=node(el,'data-reference-change',sole.ingredientRef);
 assert.equal(off.attrs['data-status'],'needs-input');
 assert.match(off.textContent,/说的日期或餐次不在这份清单里/);
 assert.match(off.textContent,/核对日期或餐次后再说一次：这一行只用于上面这些餐次/);
 assert.equal(action(el,'accept-whole-row',sole.ingredientRef),undefined);
 two.cleanup();

 // The other two languages ask the same way.
 for(const [lang,why,way] of [['en',/This day of the week falls on more than one date in this list/,/Say which date and preview again/],
  ['uk',/Цей день тижня припадає на кілька дат у цьому списку/,/Назвіть дату й перегляньте ще раз/]]){
  const other=await withReference({lang,selection:mondays,patch:again});
  el=await other.mount();
  await typed(el,'transcript','周一的排骨参考三公斤');await preview(el);
  const row=node(el,'data-reference-change',ribs);
  assert.equal(row.attrs['data-status'],'needs-input',lang);
  assert.match(row.textContent,why,lang);assert.match(row.textContent,way,lang);
  other.cleanup();
 }
});

test('the way out of an unsettled weekday names the day that was said: two Wednesdays are answered with "every Wednesday", and that takes the row',async()=>{
 // Sol's third review, a small wording: the hint of a weekday the list has more than once said "every Monday", whatever the day.
 // 排骨 is one row standing for the lunch of two Wednesdays, 9月16日 and 9月23日.
 const wednesdays=[{menuPlanRef:'team-week',date:'2026-09-16',mealType:'lunch'},{menuPlanRef:'team-week',date:'2026-09-23',mealType:'lunch'}];
 const twice=data=>{for(const date of ['2026-09-16','2026-09-23'])data.menuPlans['team-week'].meals.push({date,mealType:'lunch',dishRef:'ribs-dish',plannedServings:2});};
 const w=await withReference({lang:'zh',selection:wednesdays,patch:twice});
 assert.ok(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===ribs),'the two Wednesdays are one row');
 const el=await w.mount();
 await typed(el,'transcript','周三的排骨参考三公斤');await preview(el);
 const held=node(el,'data-reference-change',ribs);
 assert.deepEqual([held.attrs['data-status'],action(el,'accept-whole-row',ribs)],['needs-input',undefined]);
 assert.match(held.textContent,/这几天的同一行都要改，就说「每个周三」/);
 assert.doesNotMatch(held.textContent,/周一/,'the day that was not said is not suggested');
 await typed(el,'transcript','每个周三排骨参考三公斤');await preview(el);
 assert.equal(node(el,'data-reference-change',ribs).attrs['data-status'],'ready');
 w.cleanup();
});

test('cancel drops the unconfirmed draft; words that mean something else are noted and never saved',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄');
 const el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤。这个不要改了。');await preview(el);
 assert.ok(node(el,'data-reference-preview','empty'),'nothing is left to save');
 assert.match(el.textContent,/已取消未确认的修改/);assert.equal(action(el,'confirm').disabled,true);assert.equal(confirms(w).length,0);
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 assert.ok(node(el,'data-reference-preview','ready'));
 await click(el,action(el,'cancel'),'cancel');
 assert.deepEqual([node(el,'data-reference-input','transcript').value,!!node(el,'data-reference-preview','empty')],['',true]);
 await typed(el,'transcript','每份净料 80 克。片子里是 5 斤。番茄改成两包，已经买了。');await preview(el);
 for(const note of ['每份净料是菜谱用量','原方用量没有被改动','没有自动打勾'])assert.ok(el.textContent.includes(note),note);
 assert.match(node(el,'data-reference-change',tomato.ingredientRef).textContent,/2 包/,'the packs are offered; the tick is not');
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual(confirms(w)[0].body.changes.map(c=>[c.operation,c.quantity]),[['set',{value:2,unit:'pack'}]]);
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).decision,'check');
 w.cleanup();
});

test('a stale sheet or a taken lock is reported on the panel and nothing is written',async()=>{
 const w=await withReference({lang:'en'});
 const el=await w.mount();
 w.service.refuse('/reference/preview',409,'stale_template');
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 assert.match(node(el,'data-reference-error','true').textContent,/The list changed/);
 assert.equal(action(el,'confirm').disabled,true);assert.equal(confirms(w).length,0);
 assert.equal(node(el,'data-reference-input','transcript').value,'番茄参考三公斤','the words stay for the next preview');
 w.cleanup();

 const x=await withReference({lang:'en'}),shown=await x.mount();
 await typed(shown,'transcript','番茄参考三公斤');await preview(shown);
 // Someone else saves the list first: the lock the sheet was cut from no longer matches.
 const saved=x.sources.get('team-shop');saved.content={...saved.content,items:saved.content.items.map(item=>({...item,decision:'available'}))};saved.blobSha='taken';
 x.service.refuse('/reference',409,'conflict');
 await click(shown,action(shown,'confirm'),'confirm');
 assert.match(node(shown,'data-reference-error','true').textContent,/This document changed/);
 assert.equal(x.sources.get('team-shop').content.items.some(item=>item.reference),false);
 x.cleanup();
});

test('unsaved decisions keep the confirm closed until the list is saved',async()=>{
 const w=await withReference({lang:'en'});
 const el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 assert.equal(action(el,'confirm').disabled,false,'a clean saved list can confirm');
 w.cleanup();
 const dirty=await withReference({lang:'en'});
 const page=await dirty.mount();
 // The first row of the fixture has no record of its own, so its Buy stays closed: take a row that has one.
 await click(page,walk(page).find(n=>n.tagName==='BUTTON'&&n.textContent==='Buy'&&!n.disabled),'buy');
 await typed(page,'transcript','番茄参考三公斤');await preview(page);
 assert.ok(node(page,'data-reference-preview','ready'),'the words can be previewed while the list is dirty');
 assert.equal(action(page,'confirm').disabled,true);assert.match(page.textContent,/Save the list before confirming references/);
 assert.equal(confirms(dirty).length,0);
 // Saving the list moves the blob the sheet was cut from: the words stay, the old preview does not.
 await click(page,btn(page,'Save list'),'save list');
 assert.equal(node(page,'data-reference-input','transcript').value,'番茄参考三公斤','the words stay');
 assert.equal(node(page,'data-reference-preview','ready'),undefined,'the preview of the old blob is dropped');
 await preview(page);
 assert.equal(action(page,'confirm').disabled,false);
 dirty.cleanup();
});

test('a lost answer is retried with the same request ID and is not saved twice',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄');
 const el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 w.service.loseConfirm();
 action(el,'confirm').click();await flush();
 assert.match(node(el,'data-reference-error','true').textContent,/结果还不确定/);
 const first=confirms(w)[0],revision=w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.revision;
 assert.equal(revision,1,'the lost request did land');
 await click(el,action(el,'retry'),'retry');
 assert.equal(confirms(w).length,2);
 assert.deepEqual([confirms(w)[1].body.requestId,confirms(w)[1].body.changes,confirms(w)[1].match],[first.body.requestId,first.body.changes,'initial'],'the retry is the same request');
 assert.match(node(el,'data-reference-saved','true').textContent,/没有重复写入/);
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.revision,1);
 w.cleanup();
});

test('a preview belongs to the draft it was asked for: emptied or edited, nothing of it can be confirmed',async()=>{
 // One typed row, previewed, then "don't fill this row": the draft is empty, and so is everything that could be confirmed.
 const empty=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),page=await empty.mount(),form=()=>node(page,'data-panel','reference-manual');
 referencePanel(page).open=true;await flush();form().open=true;await flush();
 await typed(page,'row',tomato.ingredientRef,'change');await typed(page,'value','3');await typed(page,'unit','kg','change');await click(page,action(page,'fill'),'fill');
 assert.equal(action(page,'confirm').disabled,false,'the typed row is previewed on its own');
 await click(page,action(page,'unfill'),'remove the typed row');
 assert.equal(node(page,'data-reference-preview','ready'),undefined,'the preview went with the row it was about');
 assert.equal(action(page,'confirm').disabled,true,'nothing can be confirmed from an empty draft');
 assert.equal(confirms(empty).length,0);
 empty.cleanup();

 // The preview of 3 kg is slow; the words are 5 kg by the time it arrives.
 const slow=await withReference({lang:'zh'}),edited=await slow.mount();
 const held=slow.service.hold('/reference/preview');
 await typed(edited,'transcript','番茄参考三公斤');
 action(edited,'preview').click();await flush();
 await typed(edited,'transcript','番茄参考五公斤');
 held.release();await flush();
 assert.equal(node(edited,'data-reference-preview','ready'),undefined,'the answer for 3 kg describes words that are no longer there');
 assert.equal(action(edited,'confirm').disabled,true,'a late answer confirms nothing');
 assert.equal(confirms(slow).length,0);
 await preview(edited);
 assert.equal(previews(slow).at(-1).body.transcript,'番茄参考五公斤');
 assert.match(node(edited,'data-reference-change',tomato.ingredientRef).textContent,/5 千克/,'the preview is of the words as they stand');
 slow.cleanup();
});

test('a confirm that is on its way keeps its own request: edited words, a lost answer and the retry',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const held=w.service.hold('/reference',{lose:true});
 action(el,'confirm').click();await flush();
 assert.equal(confirms(w).length,1);
 await typed(el,'transcript','番茄参考五公斤');
 held.release();await flush();
 assert.match(node(el,'data-reference-error','true').textContent,/结果还不确定/);
 await click(el,action(el,'retry'),'retry');
 const [first,retry]=confirms(w);
 assert.deepEqual([confirms(w).length,retry.body.requestId,retry.body.changes,retry.match],[2,first.body.requestId,first.body.changes,first.match],
  'the retry is the request that was sent, not the new words');
 assert.deepEqual(retry.body.changes[0].quantity,{value:3,unit:'kg'});
 assert.match(node(el,'data-reference-saved','true').textContent,/没有重复写入/);
 assert.equal(node(el,'data-reference-input','transcript').value,'番茄参考五公斤','the words typed meanwhile are the next draft, and are not confirmed');
 assert.equal(action(el,'confirm').disabled,true);
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity.value,3);
 w.cleanup();
});

test('a confirm the service saved, when the page cannot read the list back: the answer is kept and the list can be read again',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const hidden=w.service.hold('/reference',{hide:true});
 action(el,'confirm').click();await flush();
 hidden.release();await flush();
 assert.ok(hidden.landed,'the confirm landed');
 assert.match(node(el,'data-reference-saved','true').textContent,/已保存 1 行本次参考量/,'the page does not turn a saved request into a refusal');
 assert.match(node(el,'data-reference-reread','true').textContent,/没能重新读取/);
 assert.doesNotMatch(el.textContent,/本次参考 3 千克/,'the page still shows the list as it read it before');
 assert.equal(action(el,'confirm').disabled,true);
 assert.equal(action(el,'retry'),undefined,'a saved request is not sent again from here');
 w.sources.set('team-shop',hidden.landed);
 await click(el,action(el,'reread'),'read the list again');
 assert.equal(node(el,'data-reference-reread','true'),undefined);
 assert.match(el.textContent,/本次参考 3 千克/,'the row shows what was saved');
 assert.equal(confirms(w).length,1,'reading the list again sends no confirm');
 w.cleanup();
});

test('replacing a saved reference shows what it was and what it will be',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄');
 w.sources.get('team-shop').content=setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:3,unit:'kg'});
 const el=await w.mount();
 await typed(el,'transcript','番茄参考五公斤');await preview(el);
 const row=node(el,'data-reference-change',tomato.ingredientRef);
 assert.equal(row.attrs['data-status'],'ready');
 assert.match(row.textContent,/5 千克/);assert.match(row.textContent,/原为 3 千克/,'the cook sees the value being replaced');
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity.value,3,'a preview writes nothing');
 w.cleanup();
});

test('a confirm whose result is not known is sent again only by its retry; a preview of other words neither sends it nor confirms in its place',async()=>{
 // Review round 2, item 1. The first confirm never reaches the service. The cook then says five kilograms and previews it.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 w.service.neverConfirm();
 await click(el,action(el,'confirm'),'confirm');
 assert.match(node(el,'data-reference-error','true').textContent,/结果还不确定/);
 await typed(el,'transcript','番茄参考五公斤');await preview(el);
 assert.match(node(el,'data-reference-change',tomato.ingredientRef).textContent,/5 千克/,'the new words are judged and shown');
 assert.ok(action(el,'retry'),'the request without an answer keeps its retry');
 assert.match(node(el,'data-reference-error','true').textContent,/结果还不确定/,'and its result is still not known');
 assert.equal(action(el,'confirm').disabled,true,'the new preview is not confirmed while that request is unanswered');
 action(el,'confirm').click();await flush();
 assert.equal(confirms(w).length,1,'a confirm of the new words does not send the old request again');
 await click(el,action(el,'retry'),'retry');
 const [first,retry]=confirms(w);
 assert.deepEqual([confirms(w).length,retry.body],[2,first.body],'the retry is the request that was sent, word for word');
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity.value,3,'and it, not the words typed meanwhile, is what was saved');
 assert.equal(action(el,'confirm').disabled,true,'the preview was cut from the list as it was: ask again before confirming');
 await preview(el);
 assert.match(node(el,'data-reference-change',tomato.ingredientRef).textContent,/5 千克（原为 3 千克）/);
 assert.equal(action(el,'confirm').disabled,false);
 await click(el,action(el,'confirm'),'confirm');
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity.value,5);
 w.cleanup();
});

test('a confirm that was saved when its answer was lost keeps its retry through a refused preview of other words: the page reads the list again, the retry goes as it was cut, and the new draft is confirmed after',async()=>{
 // Sol's third review, item 1. The 3 kg confirm lands once and only its answer is lost. The cook says five kilograms
 // and previews before retrying. The sheet in the page is cut from the list as the page held it, one save behind, so
 // the service refuses that preview and the page reads the list again. From then on the page holds another blob than
 // the one the unanswered request was cut from: that is not the request's to answer for.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount(),sheetReads=()=>w.calls.filter(c=>c.path.endsWith('/reference-template')).length;
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const cut=sheetReads();
 w.service.loseConfirm();
 await click(el,action(el,'confirm'),'confirm');
 assert.match(node(el,'data-reference-error','true').textContent,/结果还不确定/);
 w.service.refuseOnce('/reference/preview',409,'stale_template');
 await typed(el,'transcript','番茄参考五公斤');await preview(el);
 assert.equal(sheetReads(),cut,'the refused preview was asked with the sheet the page held');
 assert.match(textOf(el),/清单已经更新/,'the refusal of the preview is said, apart from the unknown result');
 assert.ok(action(el,'retry'),'the request without an answer keeps its retry after the refused preview');
 assert.match(node(el,'data-reference-error','true').textContent,/结果还不确定/,'and its result is still not known');
 assert.equal(action(el,'retry').disabled,false,'the list was read again, so the retry can go');
 await preview(el);
 assert.equal(sheetReads(),cut+1,'the sheet is cut again from the list as it is saved now');
 assert.match(node(el,'data-reference-change',tomato.ingredientRef).textContent,/5 千克/,'the new words are judged and shown');
 assert.ok(action(el,'retry'),'and the retry is still the way to the request sent before');
 assert.deepEqual([action(el,'confirm').disabled,action(el,'cancel').disabled,confirms(w).length],[true,true,1],'the refused preview and the new one sent nothing');
 await click(el,action(el,'retry'),'retry');
 const [first,retry]=confirms(w);
 assert.deepEqual([confirms(w).length,retry.body,retry.match],[2,first.body,first.match],'the retry is the request that was sent, word for word, under the lock it was cut from');
 assert.match(textOf(el),/这次请求之前已经保存过，没有重复写入/);
 assert.equal(w.sources.get('team-shop').content.referenceReceipts.length,1,'nothing was written twice');
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity.value,3,'what was saved is the request, not the words typed meanwhile');
 assert.equal(action(el,'retry'),undefined,'a request answered for good has no retry');
 await preview(el);
 assert.match(node(el,'data-reference-change',tomato.ingredientRef).textContent,/5 千克（原为 3 千克）/);
 assert.equal(action(el,'confirm').disabled,false,'the new draft can be confirmed');
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual([w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity.value,w.sources.get('team-shop').content.referenceReceipts.length],[5,2]);
 w.cleanup();
});

test('on the page a refusal that names the saved list or a changed row says what the cook can do here, never the Skill’s "export the template again"',async()=>{
 // Found in the real run of the fourth review. The service’s words for these two refusals are the Skill’s: its sheet is a
 // file exported from the list, so "export the template again" is what it must do. The page has no such step. It reads the
 // list again itself, and what is left for the cook is to preview again, or to fill the row in again as it stands now.
 for(const [lang,code,said,notSaid] of [
  ['zh','stale_template',/清单已经更新，请重新预览/,/导出模板/],
  ['en','stale_template',/The list changed\. Preview once more/,/Export the template/],
  ['uk','stale_template',/Список змінився\. Повторіть перегляд/,/Експортуйте шаблон/],
  ['zh','row_changed',/这一行被拆分或合并过，请照现在的行重新填写/,/导出模板/],
  ['en','row_changed',/This row was split or merged\. Fill it in again as it is now/,/Export the template/],
  ['uk','row_changed',/Заповніть його знову за поточним списком/,/Експортуйте шаблон/],
 ]){
  const w=await withReference({lang}),el=await w.mount();
  w.service.refuse('/reference/preview',409,code);
  await typed(el,'transcript','番茄参考三公斤');await preview(el);
  const words=textOf(el);
  assert.match(words,said,`${lang} ${code}: the page says what to do here`);
  assert.doesNotMatch(words,notSaid,`${lang} ${code}: nothing of exporting a template`);
  assert.equal(action(el,'confirm').disabled,true);
  w.cleanup();
 }
});

test('a request that never reached the service, then other words whose preview is refused and the list read again: the retry still goes as it was cut, and is saved now',async()=>{
 // The other half of Sol's third review, item 1, next to the test above: there the confirm had landed and only its answer
 // was lost; here nothing reached the service. What the page keeps apart is the same either way: the request without a
 // result is sent again only by its retry, whatever the preview of other words went through.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 w.service.neverConfirm();
 await click(el,action(el,'confirm'),'confirm');
 assert.match(node(el,'data-reference-error','true').textContent,/结果还不确定/);
 assert.equal(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference,undefined,'nothing reached the service');
 w.service.refuseOnce('/reference/preview',409,'stale_template');
 await typed(el,'transcript','番茄参考五公斤');await preview(el);
 assert.match(textOf(el),/清单已经更新，请重新预览/,'the refusal of the preview is said');
 assert.ok(action(el,'retry'),'and the request without a result keeps its retry');
 await preview(el);
 assert.match(node(el,'data-reference-change',tomato.ingredientRef).textContent,/5 千克/,'the new words are judged against the list as it stands');
 assert.equal(action(el,'confirm').disabled,true,'but not confirmed while the earlier request has no result');
 await click(el,action(el,'retry'),'retry');
 const [first,retry]=confirms(w),row=w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef);
 assert.deepEqual([confirms(w).length,retry.body,retry.match],[2,first.body,first.match],'the retry is the request that was cut, word for word');
 assert.match(textOf(el),/已保存 1 行本次参考量/);
 assert.doesNotMatch(textOf(el),/之前已经保存过/,'it had not been saved before: it is saved now');
 assert.deepEqual([row.reference.quantity.value,row.reference.requestId,w.sources.get('team-shop').content.referenceReceipts.length],[3,first.body.requestId,1],'once, under the request ID it was cut with');
 await preview(el);
 assert.equal(action(el,'confirm').disabled,false,'the new draft can be confirmed after');
 w.cleanup();
});

test('after a saved confirm this page could not read back, words typed or cancelled do not end the saved answer or the reading back',async()=>{
 // Review round 2, item 1. The list was saved; only this page could not read it back.
 const w=await withReference({lang:'zh'}),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const hidden=w.service.hold('/reference',{hide:true});
 await click(el,action(el,'confirm'),'confirm');hidden.release();await flush();
 await typed(el,'transcript','番茄参考五公斤');
 assert.match(node(el,'data-reference-saved','true').textContent,/已保存 1 行本次参考量/,'typing does not wipe out the saved answer');
 assert.match(node(el,'data-reference-reread','true').textContent,/没能重新读取/,'nor the reading back it still needs');
 assert.equal(action(el,'confirm').disabled,true);
 await click(el,action(el,'cancel'),'cancel');
 assert.match(node(el,'data-reference-saved','true').textContent,/已保存 1 行本次参考量/,'cancel drops the draft, not the answer of the request that was sent');
 assert.match(node(el,'data-reference-reread','true').textContent,/没能重新读取/);
 assert.equal(confirms(w).length,1);
 w.sources.set('team-shop',hidden.landed);
 await click(el,action(el,'reread'),'read the list again');
 assert.equal(node(el,'data-reference-reread','true'),undefined);
 assert.match(el.textContent,/本次参考 3 千克/,'the row shows what was saved');
 w.cleanup();
});

/** The ingredient detail of the list's row: where the cook goes from the row's own link while a confirm is on its way. */
const detailOf=row=>`team-shop/ingredient/${row.ingredientRef}`;
/** How often the saved list itself was read. */
const listReads=w=>w.calls.filter(c=>c.path==='/source/shopping-list/team-shop').length;

test('a confirm whose answer was lost while the cook opened the ingredient detail: back on the list the request keeps its retry, is saved once, and a new draft is confirmed after',async()=>{
 // Sol's fourth review, item 1. The confirm is on its way; the cook follows the row's link to the ingredient's detail, and
 // the answer is lost there. The page that sent the confirm is gone; the request is the list's, and is settled there.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const held=w.service.hold('/reference',{lose:true});
 action(el,'confirm').click();await flush();
 assert.equal(confirms(w).length,1,'the confirm was sent');
 await w.mount(detailOf(tomato));
 held.release();await flush();
 assert.ok(held.landed,'the confirm landed');
 const back=await w.mount('team-shop'),row=()=>w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef);
 assert.ok(action(back,'retry'),'the request without an answer keeps its retry');
 assert.match(node(back,'data-reference-error','true').textContent,/结果还不确定/,'and says that its result is not known');
 assert.deepEqual([action(back,'confirm').disabled,action(back,'cancel').disabled,confirms(w).length],[true,true,1],'and nothing else was sent');
 await click(back,action(back,'retry'),'retry');
 const [first,retry]=confirms(w);
 assert.deepEqual([confirms(w).length,retry.body,retry.match],[2,first.body,first.match],'the retry is the request that was sent, word for word');
 assert.match(textOf(back),/这次请求之前已经保存过，没有重复写入/);
 assert.deepEqual([row().reference.quantity.value,row().reference.revision,w.sources.get('team-shop').content.referenceReceipts.length],[3,1,1],'written once');
 await typed(back,'transcript','番茄参考五公斤');await preview(back);
 assert.match(node(back,'data-reference-change',tomato.ingredientRef).textContent,/5 千克（原为 3 千克）/,'the page holds the list as it is saved now');
 assert.equal(action(back,'confirm').disabled,false,'a new draft can be confirmed');
 await click(back,action(back,'confirm'),'confirm');
 assert.deepEqual([row().reference.quantity.value,w.sources.get('team-shop').content.referenceReceipts.length,confirms(w).length],[5,2,3]);
 w.cleanup();
});

test('a confirm the service answered while the cook was on the ingredient detail: back on the list it is saved, read back, and ready for a new draft',async()=>{
 // Sol's fourth review, item 1, the answer that arrives. The service saves and answers while the cook is on the detail
 // of the same list. The answer is settled on the list's request, the list is read back into the document the controller
 // holds, and the page shown afterwards holds the list as it is saved.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const held=w.service.hold('/reference');
 action(el,'confirm').click();await flush();
 await w.mount(detailOf(tomato));
 held.release();await flush();
 assert.ok(held.landed,'the confirm landed');
 const back=await w.mount('team-shop'),row=()=>w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef);
 const saved=node(back,'data-reference-saved','true');
 assert.ok(saved,'the answer of the request is shown by the page that is shown now');
 assert.match(saved.textContent,/已保存 1 行本次参考量/);
 assert.equal(node(back,'data-reference-reread','true'),undefined,'the list was read back');
 assert.equal(action(back,'retry'),undefined,'a request answered for good has no retry');
 assert.equal(node(back,'data-reference-input','transcript').value,'','the draft that was confirmed is gone');
 assert.deepEqual([row().reference.quantity.value,row().reference.revision,w.sources.get('team-shop').content.referenceReceipts.length,confirms(w).length],[3,1,1,1],'sent once, written once');
 await typed(back,'transcript','番茄参考五公斤');await preview(back);
 assert.match(node(back,'data-reference-change',tomato.ingredientRef).textContent,/5 千克（原为 3 千克）/,'the page holds the list as it is saved');
 assert.equal(action(back,'confirm').disabled,false,'a new draft can be confirmed');
 await click(back,action(back,'confirm'),'confirm');
 assert.deepEqual([row().reference.quantity.value,w.sources.get('team-shop').content.referenceReceipts.length,confirms(w).length],[5,2,2]);
 w.cleanup();
});

test('a confirm the service answered while no page held the list, the list page left behind and no page of the list opened yet: the list page that comes back reads the list itself, once',async()=>{
 // Sol's fourth review, item 1, the other timing. In the browser the page left behind lets the list document go before
 // the next page of this list opens it again, and the answer can arrive in between. That the request was saved is the
 // request's own; reading the list back is for a page that holds the list. The list page that comes back reads it itself.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const held=w.service.hold('/reference');
 action(el,'confirm').click();await flush();
 const before=listReads(w);
 w.leave();
 held.release();await flush();
 assert.ok(held.landed,'the confirm landed');
 assert.equal(listReads(w),before,'no page holds the list, so nothing is read back for it');
 const back=await w.mount('team-shop'),row=()=>w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef);
 const saved=node(back,'data-reference-saved','true');
 assert.ok(saved,'the answer of the request is shown by the page that is shown now');
 assert.match(saved.textContent,/已保存 1 行本次参考量/);
 assert.equal(node(back,'data-reference-reread','true'),undefined,'the list was read back');
 assert.equal(listReads(w),before+1,'by this page, once');
 await flush();
 assert.equal(listReads(w),before+1,'and not again on every paint');
 assert.equal(action(back,'retry'),undefined,'a request answered for good has no retry');
 assert.deepEqual([row().reference.quantity.value,row().reference.revision,w.sources.get('team-shop').content.referenceReceipts.length,confirms(w).length],[3,1,1,1],'sent once, written once');
 await typed(back,'transcript','番茄参考五公斤');await preview(back);
 assert.match(node(back,'data-reference-change',tomato.ingredientRef).textContent,/5 千克（原为 3 千克）/,'the page holds the list as it is saved');
 assert.equal(action(back,'confirm').disabled,false,'a new draft can be confirmed');
 await click(back,action(back,'confirm'),'confirm');
 assert.deepEqual([row().reference.quantity.value,w.sources.get('team-shop').content.referenceReceipts.length,confirms(w).length],[5,2,2]);
 w.cleanup();
});

test('a confirm the service answered on the cook’s way to the ingredient detail and back: saved once, read back once by a page of this list, and ready for a new draft',async()=>{
 // Sol's fourth review, item 1, as the browser meets it: the answer arrives while the way to the detail is still being
 // rendered. Whichever page of this list holds the document at that moment, the answer is settled on the list’s request
 // and the list is read back exactly once.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 const held=w.service.hold('/reference');
 action(el,'confirm').click();await flush();
 const detail=w.begin(detailOf(tomato));
 held.release();await flush();
 assert.ok(held.landed,'the confirm landed');
 await detail.promise;await flush();
 const back=await w.mount('team-shop'),row=()=>w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef);
 await flush();
 const saved=node(back,'data-reference-saved','true');
 assert.ok(saved,'the answer of the request is shown by the page that is shown now');
 assert.match(saved.textContent,/已保存 1 行本次参考量/);
 assert.equal(node(back,'data-reference-reread','true'),undefined,'the list was read back');
 assert.equal(listReads(w),2,'read back once for this answer, beside the read the list was first opened with');
 assert.equal(action(back,'retry'),undefined,'a request answered for good has no retry');
 assert.deepEqual([row().reference.quantity.value,row().reference.revision,w.sources.get('team-shop').content.referenceReceipts.length,confirms(w).length],[3,1,1,1],'sent once, written once');
 await typed(back,'transcript','番茄参考五公斤');await preview(back);
 assert.match(node(back,'data-reference-change',tomato.ingredientRef).textContent,/5 千克（原为 3 千克）/,'the page holds the list as it is saved');
 assert.equal(action(back,'confirm').disabled,false,'a new draft can be confirmed');
 await click(back,action(back,'confirm'),'confirm');
 assert.deepEqual([row().reference.quantity.value,w.sources.get('team-shop').content.referenceReceipts.length,confirms(w).length],[5,2,2]);
 w.cleanup();
});

/** The page with the list's scope saved again, with the other meal of the later catalog. */
const rebase=async(el,world)=>{
 world.current(B);
 await click(el,btn(el,'Read latest saved plans'),'read latest saved plans');
 await click(el,btn(el,'Apply scope and review again'),'apply the new basis');
 await click(el,btn(el,'Save list'),'save the list with the other meal');
};
const twinPatch=data=>{
 data.ingredients['tomato-twin']={schemaVersion:'2',name:{zh:'番茄'},baseUnit:'g',trackStock:false};
 data.dishes['ribs-dish'].components.push({ingredientRef:'tomato-twin',qty:{value:200,unit:'g'}});
};

test('typed rows and chosen rows are the cook’s answer on the sheet as it was cut; a list saved with another scope asks again',async()=>{
 // Review round 2, item 2. Three kilograms are typed for one row of the lunch sheet; the scope is then saved with another meal.
 const w=await withReference({lang:'en'}),tomato=rowNamed('番茄');let el=await w.mount();
 referencePanel(el).open=true;await flush();node(el,'data-panel','reference-manual').open=true;await flush();
 await typed(el,'row',tomato.ingredientRef,'change');await typed(el,'value','3');await typed(el,'unit','kg','change');await click(el,action(el,'fill'),'fill');
 assert.equal(action(el,'confirm').disabled,false,'the typed row is previewed on the sheet as it stands');
 await rebase(el,w);
 assert.equal(action(el,'confirm').disabled,true,'the preview of the lunch sheet confirms nothing on the list as saved now');
 await preview(el);
 assert.equal(node(el,'data-reference-fill',tomato.ingredientRef),undefined,'the row typed on the lunch sheet is not carried onto the list as saved now');
 assert.ok(node(el,'data-reference-blocked','scope'),'the page says that the scope changed, and asks again');
 assert.equal(action(el,'confirm').disabled,true,'and nothing typed before can be confirmed');
 assert.equal(confirms(w).length,0);
 w.cleanup();

 // A chosen row of a name two rows share is a choice on that sheet too, whoever stands under its number now.
 const twin=await withReference({lang:'en',patch:twinPatch});
 el=await twin.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 await click(el,actions(el,'pick').find(n=>n.attrs['data-ref']==='tomato-twin'),'pick');
 assert.equal(action(el,'confirm').disabled,false,'on the sheet as it stands, the pick is enough');
 await rebase(el,twin);
 await preview(el);
 assert.equal(actions(el,'pick').length,2,'the choice of rows is offered again');
 assert.equal(action(el,'confirm').disabled,true,'the pick made on the lunch sheet confirms nothing on the list as saved now');
 assert.ok(node(el,'data-reference-blocked','scope'));
 assert.equal(confirms(twin).length,0);
 twin.cleanup();
});

test('a list saved again with the same scope keeps the typed row and the chosen row: the same rows under other content',async()=>{
 // Review round 2, item 2, the other side. Only the saved content moved, a decision from another window; the rows are the same.
 const w=await withReference({lang:'zh',patch:twinPatch}),el=await w.mount();
 await typed(el,'transcript','番茄参考三公斤');await preview(el);
 referencePanel(el).open=true;await flush();node(el,'data-panel','reference-manual').open=true;await flush();
 await typed(el,'row','scallion','change');await typed(el,'value','200');await typed(el,'unit','g','change');await click(el,action(el,'fill'),'fill');
 await click(el,actions(el,'pick').find(n=>n.attrs['data-ref']==='tomato-twin'),'pick');
 assert.equal(action(el,'confirm').disabled,false);
 w.sources.get('team-shop').blobSha='saved-elsewhere';
 w.service.refuseOnce('/reference/preview',409,'conflict');
 await preview(el);
 await preview(el);
 const asked=previews(w).at(-1).body;
 assert.deepEqual(asked.picks,{'番茄':asked.template.items.find(item=>item.ingredientRef==='tomato-twin').row},'the chosen row follows by the row it is');
 assert.equal(asked.template.items.find(item=>item.ingredientRef==='scallion').operation,'set','and so does the typed row');
 assert.equal(action(el,'confirm').disabled,false);
 await click(el,action(el,'confirm'),'confirm');
 assert.deepEqual([confirms(w)[0].match,confirms(w)[0].body.changes.map(c=>c.ingredientRef).sort()],['saved-elsewhere',['scallion','tomato-twin'].sort()]);
 w.cleanup();
});

test('in each language the panel and its questions read in that language',async()=>{
 const both=[...selection,{menuPlanRef:'team-week',date:'2026-09-14',mealType:'dinner'}];
 const dinner=data=>{data.menuPlans['team-week'].meals.push({date:'2026-09-14',mealType:'dinner',dishRef:'ribs-dish',plannedServings:2});};
 const opened={
  en:[/This row comes from: [^.]+ Lunch · Braised ribs \(named\); [^.]+ Dinner · Braised ribs \(not named\)/,/A reference is never split/,/^Use for the whole row \(/],
  uk:[/Цей рядок походить з: \S+ \S+ Обід · Тушковані реберця \(названо\); \S+ \S+ Вечеря · Тушковані реберця \(не названо\)/,/Довідкове значення не ділиться/,/^Для всього рядка \(/],
 };
 for(const [lang,panel,missing] of [['en','Dictate or type this list’s reference','Unit missing'],['uk','Продиктуйте або введіть','Не вказано одиницю']]){
  const w=await withReference({lang}),el=await w.mount();
  assert.ok(textOf(walk(el).find(n=>n.attrs['data-panel']==='reference')).includes(panel),`${lang} panel title`);
  await typed(el,'transcript','番茄 3');await preview(el);
  assert.ok(el.textContent.includes(missing),`${lang} reason`);assert.equal(action(el,'confirm').disabled,true);
  w.cleanup();
  // A merged row spoken for one meal is opened up and offered whole in that language too. Each place names its dish as
  // the purchase table does (Astra's review of 7fc818b, P2), not as the server's reading column records it.
  const merged=await withReference({lang,selection:both,patch:dinner}),held=await merged.mount();
  await typed(held,'transcript','这次午餐排骨参考三公斤');await preview(held);
  const row=node(held,'data-reference-change',ribs);
  assert.match(node(held,'data-reference-uses','true').textContent,opened[lang][0]);
  assert.match(row.textContent,opened[lang][1]);
  assert.match(action(held,'accept-whole-row',ribs).textContent,opened[lang][2]);
  merged.cleanup();
 }
});

test('the Mac table keeps four columns, with the reference inside the reference column',async()=>{
 const w=await setup({lang:'zh',mac:true}),tomato=rowNamed('番茄');
 w.sources.get('team-shop').content=setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:3,unit:'kg'});
 const el=await w.mount();
 const table=walk(el).find(n=>n.tagName==='TABLE'&&n.attrs['aria-label']);
 assert.equal(walk(table).filter(n=>n.tagName==='TH'&&n.attrs.scope==='col').length,4);
 const line=node(el,'data-reference',tomato.ingredientRef);
 assert.deepEqual([line.parentNode.tagName,line.parentNode.attrs.class.split(' ')],['TD',['tm-usage-value']]);
 assert.equal(actions(el,'clear').length,1,'one row has something to clear');
 w.cleanup();
});

test('a new basis never carries a reference over: the page names the row and saves no reference with it',async()=>{
 const w=await setup({lang:'en'}),tomato=rowNamed('番茄');
 w.sources.get('team-shop').content=setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:3,unit:'kg'});
 const el=await w.mount();
 assert.ok(node(el,'data-reference',tomato.ingredientRef));
 assert.equal(node(el,'data-references-cleared','true'),undefined,'nothing is reported before the basis changes');
 w.current(B);
 await click(el,btn(el,'Read latest saved plans'),'read latest saved plans');
 await click(el,btn(el,'Apply scope and review again'),'apply the new basis');
 const notice=node(el,'data-references-cleared','true');
 assert.ok(notice,'the page says which references were not carried over');
 assert.deepEqual(walk(notice).filter(n=>n.tagName==='LI').map(n=>n.textContent),['Tomato']);
 assert.equal(node(el,'data-reference',tomato.ingredientRef),undefined,'the row no longer shows a reference');
 assert.equal(w.writes.length,0,'applying a basis writes nothing');
 await click(el,btn(el,'Save list'),'save list');
 assert.equal(w.writes.length,1);assert.equal(w.writes[0].content.basis.sourceRevision,B);
 assert.equal(w.writes[0].content.items.some(item=>item.reference!==undefined),false,'the saved list carries no reference');
 assert.ok(node(el,'data-references-cleared','true'),'the note stays with this list until it is reopened');
 w.cleanup();
});

/** The calls of the page that read the sheet of the saved list. */
const sheetReads=w=>w.calls.filter(c=>c.path.endsWith('/reference-template')).length;
const referencePanel=el=>node(el,'data-panel','reference');
const rowsToChoose=el=>node(el,'data-reference-input','row').children.length>1;

test('opening the panel reads the sheet once, and a panel rebuilt while open reads nothing more',async()=>{
 const w=await withReference(),el=await w.mount();
 try{
  const first=referencePanel(el);assert.ok(first,'the panel');assert.equal(first.open,false,'closed until the cook opens it');
  // The cook opens the panel; the browser answers the change with a toggle event.
  first.open=true;await flush();
  assert.equal(sheetReads(w),1,'the sheet is read once for the opening');
  const settled=referencePanel(el);assert.notEqual(settled,first,'the read painted the page again');assert.equal(settled.open,true,'with the panel open');
  // Built open and attached, that panel gets a toggle of the browser's own. It must not start another read.
  await flush();await flush();
  assert.equal(referencePanel(el),settled,'the panel is not built over and over');
  assert.equal(sheetReads(w),1,'the sheet is not read again');
  assert.equal(action(el,'preview').disabled,false,'the panel is idle, not busy');
  assert.ok(rowsToChoose(el),'the rows of the list are there to choose from');
 }finally{w.cleanup();}
});

test('a refused sheet is not asked for again until the cook opens the panel afresh',async()=>{
 const catalog=()=>inputs(A),service=referenceService({catalog}),real=service.serve;let refusals=1;
 const w=await setup({serve:args=>refusals&&args.url.pathname.endsWith('/reference-template')?(refusals--,args.failure(503,'unavailable')):real(args)});
 w.served=service.served;
 const el=await w.mount();
 try{
  const first=referencePanel(el);first.open=true;await flush();
  assert.equal(sheetReads(w),1,'asked once');
  await flush();
  assert.equal(sheetReads(w),1,'the page does not ask over and over by itself');
  assert.equal(action(el,'preview').disabled,false,'the panel is idle, not busy');
  assert.equal(rowsToChoose(el),false,'no rows arrived with a refusal');
  // The cook closes the panel and opens it again: that is the cook's own asking, and it is answered this time.
  const built=referencePanel(el);built.open=false;await flush();
  built.open=true;await flush();
  assert.equal(sheetReads(w),2,'opening it afresh asks again');
  assert.ok(rowsToChoose(el),'the rows arrive with the second answer');
  await flush();assert.equal(sheetReads(w),2,'and that is all');
 }finally{w.cleanup();}
});

test('the typed form stays open while the cook fills a row, and a missing unit opens it',async()=>{
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄');
 const el=await w.mount(),form=()=>node(el,'data-panel','reference-manual'),values=()=>['row','value','unit'].map(name=>node(el,'data-reference-input',name).value);
 try{
  assert.equal(form().open,false,'closed until the cook opens it');
  form().open=true;await flush();
  // Every change paints the page again: the form must come back the way the cook left it.
  await typed(el,'row',tomato.ingredientRef,'change');
  assert.equal(form().open,true,'still open after choosing the row');
  await typed(el,'value','2500');await typed(el,'unit','g','change');
  assert.equal(form().open,true,'still open after typing the amount and the unit');
  assert.deepEqual(values(),[tomato.ingredientRef,'2500','g']);
  form().open=false;await flush();
  assert.equal(form().open,false,'and it stays closed when the cook closes it');
  // A missing unit offers the typed row, prefilled from what was said: the form opens on it.
  await typed(el,'transcript','番茄 3');await preview(el);
  await click(el,action(el,'type-instead',tomato.ingredientRef),'type instead');
  assert.equal(form().open,true,'open on the prefilled row');
  assert.deepEqual(values(),[tomato.ingredientRef,'3','']);
 }finally{w.cleanup();}
});

test('a confirm refused as a conflict while another list is held: the refusal is settled on the list it was cut from, that list is read again when a page of it returns, and the list held meanwhile is neither read nor touched',async()=>{
 // Sol's fifth review, item P2. In the browser the confirm of list A is held, the cook opens list B and brings a preview
 // of it to ready, another window saves A and then B, and the held confirm is let go: A is answered 409 conflict.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),other='team-shop-b';
 w.sources.set(other,{content:core.createShoppingList(other,{sourceRevision:A,selection},inputs(A),'2'),commit:'e'.repeat(40),blobSha:'initial-b'});
 const readsOf=id=>w.calls.filter(c=>c.path===`/source/shopping-list/${id}`).length;
 const a=await w.mount();
 await typed(a,'transcript','番茄参考三公斤');await preview(a);
 const held=w.service.holdAnswer('/reference');
 action(a,'confirm').click();await flush();
 assert.equal(confirms(w).length,1,'the confirm of list A was sent');
 w.leave();
 const b=await w.mount(other),readsB=readsOf(other),readsA=readsOf('team-shop');
 await typed(b,'transcript','番茄参考五公斤');await preview(b);
 assert.equal(action(b,'confirm').disabled,false,'list B has a preview ready to confirm');
 // Another window saves A, then B, and the confirm of A is answered after that.
 for(const id of ['team-shop',other])w.sources.set(id,{...w.sources.get(id),commit:'f'.repeat(40),blobSha:`saved-elsewhere-${id}`});
 held.release();await flush();
 // The refusal is the request's own, and the list it was cut from is the only one it is about.
 assert.equal(readsOf(other),readsB,'the list held meanwhile is not read for another list\'s refusal');
 assert.ok(node(b,'data-reference-change',tomato.ingredientRef),'the preview of the list held meanwhile is still shown');
 assert.equal(action(b,'confirm').disabled,false,'and it can still be confirmed');
 assert.equal(readsOf('team-shop'),readsA,'and the refused list is not read while no page holds it');
 assert.equal(confirms(w).length,1,'nothing was sent again');
 assert.equal(w.sources.get('team-shop').blobSha,'saved-elsewhere-team-shop','and nothing of it was written over');
 w.leave();
 const back=await w.mount('team-shop');
 assert.equal(readsOf('team-shop'),readsA+1,'back on the refused list, the page reads the saved list itself, once');
 await flush();
 assert.equal(readsOf('team-shop'),readsA+1,'and not again on every paint');
 assert.equal(readsOf(other),readsB,'and still nothing of the other list');
 assert.ok(node(back,'data-reference-error','true'),'the refusal is shown by the page of the list it was cut from');
 assert.equal(action(back,'retry'),undefined,'a refusal is the service\'s answer to that request: it is over, and has no retry');
 assert.equal(node(back,'data-reference-saved','true'),undefined,'nothing was saved by it');
 // The page holds the list as another window saved it: a new draft is previewed against it and confirmed.
 await typed(back,'transcript','番茄参考三公斤');await preview(back);
 await click(back,action(back,'confirm'),'confirm');
 assert.deepEqual([confirms(w).length,w.sources.get('team-shop').blobSha.startsWith('reference-'),w.sources.get(other).blobSha],[2,true,'saved-elsewhere-'+other]);
 assert.equal(readsOf('team-shop'),readsA+2,'the list is read back after that confirm, as after any other');
 w.cleanup();
});

test('a confirm refused as a conflict starts the reading back of its list, and the cook leaves for another list and is back before that answer: the page shown then holds the list as it was saved, and a new draft of it is previewed at the first try',async()=>{
 // Sol's sixth review, item P2. In the browser the confirm of list A is answered 409 and the page reads the list again.
 // That answer is on its way when the cook opens list B and comes back to A, and it arrives after that.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),other='team-shop-b';
 w.sources.set(other,{content:core.createShoppingList(other,{sourceRevision:A,selection},inputs(A),'2'),commit:'e'.repeat(40),blobSha:'initial-b'});
 const readsOf=id=>w.calls.filter(c=>c.path===`/source/shopping-list/${id}`).length;
 const a=await w.mount(),readsA=readsOf('team-shop');
 await typed(a,'transcript','番茄参考三公斤');await preview(a);
 // Another window saves A with 4 kg: the confirm is a conflict, and the page reads the list again.
 w.sources.set('team-shop',{content:setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:4,unit:'kg'}),commit:'f'.repeat(40),blobSha:'saved-elsewhere-team-shop'});
 const held=w.hold(call=>call.path==='/source/shopping-list/team-shop');
 action(a,'confirm').click();await flush();
 assert.equal(readsOf('team-shop'),readsA+1,'the refused list is read again, and that reading is on its way');
 w.leave();
 const b=await w.mount(other),readsB=readsOf(other);
 w.leave();
 const back=await w.mount('team-shop');
 await flush();
 held.release();await flush();
 // The page back on the list holds it as it was saved by the other window: nothing of it needs to be read again first.
 const row=node(back,'data-reference',tomato.ingredientRef);
 assert.ok(row,'the row is shown');assert.match(row.textContent,/本次参考 4 千克/,'the row shows what the other window saved');
 assert.equal(node(back,'data-reference-reread','true'),undefined,'nothing is left for the cook to read again');
 assert.equal(readsOf('team-shop'),readsA+1,'the answer that was on its way is the one adopted');
 // A new draft is cut from that list and confirmed at the first try; the other list is neither read nor touched.
 await typed(back,'transcript','番茄参考三公斤');await preview(back);
 assert.equal(action(back,'confirm').disabled,false,'a new draft is previewed against it at the first try');
 await click(back,action(back,'confirm'),'confirm');
 assert.deepEqual([confirms(w).length,w.sources.get('team-shop').blobSha.startsWith('reference-'),readsOf(other),w.sources.get(other).blobSha],[2,true,readsB,'initial-b']);
 w.cleanup();
});

test('the reading back of a list that a page of it starts itself is the list document\'s too: the cook leaves for another list while it is on its way and is back before the answer, and the page shown then holds the list as it was saved',async()=>{
 // Sol's sixth review, item P2, on the other reading back: the one a page starts itself after a refusal no page saw.
 const w=await withReference({lang:'zh'}),tomato=rowNamed('番茄'),other='team-shop-b';
 w.sources.set(other,{content:core.createShoppingList(other,{sourceRevision:A,selection},inputs(A),'2'),commit:'e'.repeat(40),blobSha:'initial-b'});
 const readsOf=id=>w.calls.filter(c=>c.path===`/source/shopping-list/${id}`).length;
 const a=await w.mount(),readsA=readsOf('team-shop');
 await typed(a,'transcript','番茄参考三公斤');await preview(a);
 const held=w.service.holdAnswer('/reference');
 action(a,'confirm').click();await flush();
 w.leave();
 await w.mount(other);const readsB=readsOf(other);
 // Another window saves A with 4 kg, then B, and the confirm of A is answered after that: a conflict no page of A sees.
 w.sources.set('team-shop',{content:setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:4,unit:'kg'}),commit:'f'.repeat(40),blobSha:'saved-elsewhere-team-shop'});
 w.sources.set(other,{...w.sources.get(other),commit:'f'.repeat(40),blobSha:'saved-elsewhere-team-shop-b'});
 held.release();await flush();
 w.leave();
 // Back on the refused list, the page reads it itself; that reading is on its way when the cook leaves again and comes back.
 const onTheWay=w.hold(call=>call.path==='/source/shopping-list/team-shop');
 const back=await w.mount('team-shop');
 await flush();
 assert.equal(readsOf('team-shop'),readsA+1,'the page of the refused list reads the list itself, once');
 w.leave();await w.mount(other);w.leave();
 const again=await w.mount('team-shop');
 await flush();onTheWay.release();await flush();
 const row=node(again,'data-reference',tomato.ingredientRef);
 assert.ok(row,'the row is shown');assert.match(row.textContent,/本次参考 4 千克/,'the row shows what the other window saved');
 assert.equal(node(again,'data-reference-reread','true'),undefined,'nothing is left for the cook to read again');
 assert.equal(readsOf('team-shop'),readsA+1,'the answer that was on its way is the one adopted');
 assert.equal(readsOf(other),readsB,'the other list is not read for it');
 w.cleanup();
});

test('a list a refusal found older, when the reading back of it fails while the cook is on another list: the page the cook comes back to reads the list itself, and a new draft of it is previewed at the first try',async()=>{
 // Sol's sixth review, item P2, on a reading back that does not arrive: in the browser the page gives the request up after
 // thirty seconds, and the network may be down. The list the controller holds is still the older one.
 const catalog=()=>inputs(A),service=referenceService({catalog}),real=service.serve;let failures=0;
 const w=await setup({lang:'zh',serve:args=>failures&&args.call.method==='GET'&&args.url.pathname==='/source/shopping-list/team-shop'?(failures--,args.failure(503,'unavailable')):real(args)});
 w.served=service.served;w.service=service;
 const tomato=rowNamed('番茄'),other='team-shop-b';
 w.sources.set(other,{content:core.createShoppingList(other,{sourceRevision:A,selection},inputs(A),'2'),commit:'e'.repeat(40),blobSha:'initial-b'});
 const readsOf=id=>w.calls.filter(c=>c.path===`/source/shopping-list/${id}`).length;
 const a=await w.mount(),readsA=readsOf('team-shop');
 await typed(a,'transcript','番茄参考三公斤');await preview(a);
 w.sources.set('team-shop',{content:setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:4,unit:'kg'}),commit:'f'.repeat(40),blobSha:'saved-elsewhere-team-shop'});
 const held=w.hold(call=>call.path==='/source/shopping-list/team-shop');
 action(a,'confirm').click();await flush();
 assert.equal(readsOf('team-shop'),readsA+1,'the refused list is read again, and that reading is on its way');
 w.leave();const b=await w.mount(other),readsB=readsOf(other);
 failures=1;held.release();await flush();
 assert.equal(readsOf(other),readsB,'the other list is not read for it');
 assert.equal(node(b,'data-reference-reread','true'),undefined,'nothing of the refused list is said on the other list');
 w.leave();
 const back=await w.mount('team-shop');await flush();
 // The page back on the list holds the older one still: it reads the list itself, once, and then holds it as it was saved.
 assert.equal(readsOf('team-shop'),readsA+2,'the page that holds the refused list reads it itself');
 const row=node(back,'data-reference',tomato.ingredientRef);
 assert.ok(row,'the row is shown');assert.match(row.textContent,/本次参考 4 千克/,'the row shows what the other window saved');
 assert.equal(node(back,'data-reference-reread','true'),undefined,'nothing is left for the cook to read again');
 assert.doesNotMatch(back.textContent,/没能重新读取/);
 await typed(back,'transcript','番茄参考三公斤');await preview(back);
 assert.equal(action(back,'confirm').disabled,false,'a new draft is previewed against it at the first try');
 w.cleanup();
});

test('a list a refusal found older, when the reading back of it fails with the cook back on the list: the page says it still holds the older one, the list is read again from it, and a new draft is confirmed at the first try',async()=>{
 // Sol's sixth review, item P2, on a reading back that fails after the cook is back: the answer cannot be waited for
 // any more, so the page offers to read the list again, and nothing is confirmed until it has been.
 const catalog=()=>inputs(A),service=referenceService({catalog}),real=service.serve;let failures=0;
 const w=await setup({lang:'zh',serve:args=>failures&&args.call.method==='GET'&&args.url.pathname==='/source/shopping-list/team-shop'?(failures--,args.failure(503,'unavailable')):real(args)});
 w.served=service.served;w.service=service;
 const tomato=rowNamed('番茄'),other='team-shop-b';
 w.sources.set(other,{content:core.createShoppingList(other,{sourceRevision:A,selection},inputs(A),'2'),commit:'e'.repeat(40),blobSha:'initial-b'});
 const readsOf=id=>w.calls.filter(c=>c.path===`/source/shopping-list/${id}`).length;
 const a=await w.mount(),readsA=readsOf('team-shop');
 await typed(a,'transcript','番茄参考三公斤');await preview(a);
 w.sources.set('team-shop',{content:setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:4,unit:'kg'}),commit:'f'.repeat(40),blobSha:'saved-elsewhere-team-shop'});
 const held=w.hold(call=>call.path==='/source/shopping-list/team-shop');
 action(a,'confirm').click();await flush();
 w.leave();await w.mount(other);const readsB=readsOf(other);w.leave();
 const back=await w.mount('team-shop');await flush();
 failures=1;held.release();await flush();
 // The reading failed on the page shown: it says the list it holds is the older one, offers to read it, and confirms nothing.
 assert.match(node(back,'data-reference-reread','true')?.textContent??'',/清单在别处改过，页面没能重新读取。读回之前不能再确认；请重新读取。/,'the page says what is so and what to do');
 assert.doesNotMatch(back.textContent,/本次参考 4 千克/,'the page still shows the list as it read it before');
 assert.equal(action(back,'confirm').disabled,true);
 assert.equal(readsOf('team-shop'),readsA+1,'the page does not ask over and over by itself');
 assert.equal(readsOf(other),readsB,'the other list is not read for it');
 await click(back,action(back,'reread'),'read the list again');
 assert.equal(node(back,'data-reference-reread','true'),undefined);
 assert.match(back.textContent,/本次参考 4 千克/,'the row shows what the other window saved');
 assert.equal(readsOf('team-shop'),readsA+2,'the list is read once more, from the page shown');
 await typed(back,'transcript','番茄参考三公斤');await preview(back);
 assert.equal(action(back,'confirm').disabled,false,'a new draft is previewed against it at the first try');
 await click(back,action(back,'confirm'),'confirm');
 assert.deepEqual([confirms(w).length,w.sources.get('team-shop').content.items.find(item=>item.ingredientRef===tomato.ingredientRef).reference.quantity.value,readsOf(other),w.sources.get(other).blobSha],
  [2,3,readsB,'initial-b']);
 w.cleanup();
});

test('a list a refusal found older, when the reading back of it fails under the cook: the page says it still holds the older one, confirms nothing from it, and the list is read again from it',async()=>{
 // Sol's sixth review, item P2, on a reading back that fails where the refusal was seen: the page does not wait for an
 // answer that is not coming, and does not ask over and over by itself.
 const catalog=()=>inputs(A),service=referenceService({catalog}),real=service.serve;let failures=0;
 const w=await setup({lang:'zh',serve:args=>failures&&args.call.method==='GET'&&args.url.pathname==='/source/shopping-list/team-shop'?(failures--,args.failure(503,'unavailable')):real(args)});
 w.served=service.served;w.service=service;
 const tomato=rowNamed('番茄'),readsOf=id=>w.calls.filter(c=>c.path===`/source/shopping-list/${id}`).length;
 const a=await w.mount(),readsA=readsOf('team-shop');
 await typed(a,'transcript','番茄参考三公斤');await preview(a);
 w.sources.set('team-shop',{content:setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:4,unit:'kg'}),commit:'f'.repeat(40),blobSha:'saved-elsewhere-team-shop'});
 failures=1;action(a,'confirm').click();await flush();
 assert.equal(readsOf('team-shop'),readsA+1,'the refused list is read again, and that reading fails');
 assert.match(node(a,'data-reference-reread','true')?.textContent??'',/清单在别处改过，页面没能重新读取。读回之前不能再确认；请重新读取。/,'the page says what is so and what to do');
 assert.doesNotMatch(a.textContent,/本次参考 4 千克/,'the page still shows the list as it read it before');
 assert.equal(action(a,'confirm').disabled,true);
 assert.equal(readsOf('team-shop'),readsA+1,'the page does not ask over and over by itself');
 await click(a,action(a,'reread'),'read the list again');
 assert.equal(node(a,'data-reference-reread','true'),undefined);
 assert.match(a.textContent,/本次参考 4 千克/,'the row shows what the other window saved');
 await typed(a,'transcript','番茄参考三公斤');await preview(a);
 assert.equal(action(a,'confirm').disabled,false,'a new draft is previewed against it at the first try');
 assert.equal(confirms(w).length,1,'nothing more was confirmed until the list was read');
 w.cleanup();
});

// Astra's review of 7fc818b, P2 (thread_mxrzrludvw4ebupe, verification/2026-12-14/kitchen/10-kitchen-integration/astra-7fc818b/README.md,
// her counterexample reference.inc): in English and Ukrainian the panel named rows as the service's sheet does, in the recorded
// Chinese, even where the purchase table beside it shows a translation. The panel names a row as the table does, from the page's
// own projection of the list's basis: by its row, and by the dish each place of the row comes from.
for(const [lang,rib,dish,tomato,second] of [['en','Pork ribs','Braised ribs','Tomato','Plum tomato'],['uk','Свинячі реберця','Тушковані реберця','Помідор','Сливоподібний помідор']]){
 for(const kind of ['menu','fills','preview','pick','sources'])test(`${lang}: the reference panel names this list’s rows as the purchase table does (${kind})`,async()=>{
  const both=[...selection,{menuPlanRef:'team-week',date:'2026-09-14',mealType:'dinner'}];
  const w=await withReference({lang,mac:true,selection:kind==='sources'?both:selection,patch(d){
   if(kind==='pick'){d.ingredients['tomato-twin']={schemaVersion:'2',name:{zh:'番茄',en:'Plum tomato',uk:'Сливоподібний помідор'},baseUnit:'g',trackStock:false};
    d.dishes['ribs-dish'].components.push({ingredientRef:'tomato-twin',qty:{value:200,unit:'g'}});}
   if(kind==='sources')d.menuPlans['team-week'].meals.push({date:'2026-09-14',mealType:'dinner',dishRef:'ribs-dish',plannedServings:2});
  }});
  try{
   const el=await w.mount();
   assert.ok(el.textContent.includes(rib),'the purchase table names the row in this language');
   await typed(el,'transcript',kind==='pick'?'番茄参考三公斤':'这次午餐排骨参考三公斤');await preview(el);
   assert.equal(confirms(w).length,0);
   if(kind==='pick'){
    const p=Object.fromEntries(actions(el,'pick').map(n=>[n.attrs['data-ref'],n.textContent]));
    assert.equal(Object.keys(p).length,2);assert.ok(action(el,'confirm').disabled);
    assert.ok(p.tomato.includes(tomato)&&p['tomato-twin'].includes(second)&&Object.values(p).every(s=>s.includes(dish)),JSON.stringify(p));
    assert.notEqual(p.tomato,p['tomato-twin'],'two rows with one recorded name read apart');
   }else if(kind==='fills'){
    const form=node(el,'data-panel','reference-manual');form.open=true;await flush();
    await typed(el,'row',ribs,'change');await typed(el,'value','3');await typed(el,'unit','kg','change');
    await click(el,action(el,'fill'),'fill');
    const typedRow=node(el,'data-reference-fill',ribs)?.textContent;
    assert.ok(typedRow?.includes(rib),String(typedRow));
   }else{
    const text=kind==='menu'?node(el,'data-reference-input','row').children.find(n=>n.value===ribs)?.textContent:
     kind==='sources'?node(el,'data-reference-uses','true')?.textContent:node(el,'data-reference-change',ribs)?.textContent;
    assert.ok(text&&(kind==='sources'||text.includes(rib))&&text.includes(dish),String(text));
    assert.equal(/红烧排骨|排骨 ·/.test(text.replace(/“[^”]*”/g,'')),false,`no recorded name where a translation exists: ${text}`);
   }
  }finally{w.cleanup();}
 });
}

test('a row name without a translation is shown as recorded and marked; the heard name stays the key of the choice, and what is sent and saved is unchanged',async()=>{
 // Only the recorded Chinese for the second tomato: in English and Ukrainian it is shown as recorded and marked, the other
 // row is not; in Chinese nothing is marked. The choice still travels under the name as it was heard, the confirm is the same.
 const patch=d=>{d.ingredients['tomato-twin']={schemaVersion:'2',name:{zh:'番茄'},baseUnit:'g',trackStock:false};d.dishes['ribs-dish'].components.push({ingredientRef:'tomato-twin',qty:{value:200,unit:'g'}});};
 const tomato=rowNamed('番茄'),marked=n=>walk(n).filter(x=>x.attrs['data-untranslated']!==undefined);
 for(const lang of ['en','uk','zh']){
  const w=await withReference({lang,mac:true,patch}),el=await w.mount();
  try{
   await typed(el,'transcript','番茄参考三公斤');await preview(el);
   const picks=Object.fromEntries(actions(el,'pick').map(n=>[n.attrs['data-ref'],n]));
   assert.deepEqual(Object.keys(picks).sort(),[tomato.ingredientRef,'tomato-twin'].sort(),lang);
   const options=Object.fromEntries(node(el,'data-reference-input','row').children.filter(o=>o.value).map(o=>[o.value,o]));
   const panel=node(el,'data-panel','reference');
   if(lang==='zh'){
    assert.deepEqual(marked(panel),[],'zh: nothing is marked');
    assert.match(options['tomato-twin'].textContent,/^\d+\. 番茄 · 红烧排骨$/,'zh: the menu reads as before');
   }else{
    assert.deepEqual(marked(picks['tomato-twin']).map(n=>n.textContent),['番茄'],`${lang}: only the untranslated name is marked on its button`);
    assert.deepEqual(marked(picks[tomato.ingredientRef]),[],`${lang}: a translated row is not marked`);
    assert.deepEqual([options['tomato-twin'].attrs['data-untranslated'],options['tomato-twin'].attrs.lang],['','zh-Hans'],`${lang}: the menu entry holding recorded Chinese is marked`);
    assert.equal(options[tomato.ingredientRef].attrs['data-untranslated'],undefined,`${lang}: a translated menu entry is not`);
   }
   await click(el,picks['tomato-twin'],'pick');
   const chosen=previews(w).at(-1).body;
   assert.deepEqual(chosen.picks,{'番茄':chosen.template.items.find(item=>item.ingredientRef==='tomato-twin').row},`${lang}: the choice goes under the name as it was heard`);
   assert.equal(chosen.transcript,'番茄参考三公斤',`${lang}: the words go as they were said`);
   const row=node(el,'data-reference-change','tomato-twin');
   assert.equal(row.attrs['data-status'],'ready',lang);
   if(lang!=='zh')assert.deepEqual(marked(row).map(n=>n.textContent),['番茄'],`${lang}: the previewed row marks its untranslated name`);
   await click(el,action(el,'confirm'),'confirm');
   assert.deepEqual(confirms(w).map(c=>c.body.changes.map(({ingredientRef,operation,quantity})=>({ingredientRef,operation,quantity}))),
    [[{ingredientRef:'tomato-twin',operation:'set',quantity:{value:3,unit:'kg'}}]],`${lang}: the confirm is the chosen row and the heard amount`);
   assert.deepEqual(w.sources.get('team-shop').content.items.find(item=>item.ingredientRef==='tomato-twin').reference.quantity,{value:3,unit:'kg'},lang);
  }finally{w.cleanup();}
 }
});

test('the note of references a new basis did not carry over marks a row name without a translation, and leaves a translated one',async()=>{
 // Same family as Astra's P2 on 7fc818b: recorded Chinese on an English or Ukrainian page is marked wherever 07 names a row.
 const w=await setup({lang:'en',patch:d=>{d.ingredients.tomato.name={zh:'番茄'};}}),tomato=rowNamed('番茄');
 w.sources.get('team-shop').content=setOn(setOn(w.sources.get('team-shop').content,tomato.ingredientRef,{value:3,unit:'kg'}),ribs,{value:2,unit:'kg'},'req-seeded-2');
 const el=await w.mount();
 w.current(B);
 await click(el,btn(el,'Read latest saved plans'),'read latest saved plans');
 await click(el,btn(el,'Apply scope and review again'),'apply the new basis');
 const notice=node(el,'data-references-cleared','true');
 assert.ok(notice,'the page says which references were not carried over');
 const items=Object.fromEntries(walk(notice).filter(n=>n.tagName==='LI').map(n=>[n.attrs['data-ref'],n]));
 assert.deepEqual(Object.keys(items).sort(),[ribs,tomato.ingredientRef].sort(),'each row keeps its own key');
 assert.deepEqual([items[ribs].textContent,items[tomato.ingredientRef].textContent],['Pork ribs','番茄']);
 const marked=n=>walk(n).filter(x=>x.attrs['data-untranslated']!==undefined).map(x=>[x.textContent,x.attrs.lang]);
 assert.deepEqual([marked(items[ribs]),marked(items[tomato.ingredientRef])],[[],[['番茄','zh-Hans']]]);
 w.cleanup();
});
