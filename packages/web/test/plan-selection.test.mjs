import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const web=dirname(fileURLToPath(new URL('../package.json',import.meta.url))),require=createRequire(import.meta.url);
const esbuild=await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')).href);
const dir=await mkdtemp(join(tmpdir(),'selected-plan-'));after(()=>rm(dir,{recursive:true,force:true}));
const bundle=await esbuild.build({stdin:{contents:"export * from './src/plan-selection';export {parseHash} from './src/router';",resolveDir:web},bundle:true,write:false,format:'esm',platform:'browser',logLevel:'silent'});
const file=join(dir,'selection.mjs');await writeFile(file,bundle.outputFiles[0].text);const m=await import(pathToFileURL(file));
test('a buyer can forget an unpublished plan and its meal across reload without losing a published choice',async()=>{
 const storage=new Map(),store={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const owner=m.createPlanSelection(store);
 await owner.resolve({kind:'team-meals',manifest:{plans:['shared']}},{loadPublishedTeamPlan:async()=>({projection:{menuPlans:{shared:{meals:[]}}}})});
 owner.select('private-week',{zh:'未发布菜单'});owner.selectSlot('2026-12-14','lunch');
 const reader=owner.snapshot({publishedOnly:true});
 assert.equal(reader.id,null);assert.equal(reader.slot,null);assert.equal(reader.href('prep'),'#/prep');
 assert.deepEqual(reader.choices.map(c=>c.id),['shared']);
 assert.equal(owner.snapshot().id,'private-week','waiting for access must not discard the chef selection');
 assert.ok(owner.forgetUnpublished());assert.equal(owner.id,null);assert.equal(m.createPlanSelection(store).id,null);
 owner.select('private-week');assert.equal(owner.snapshot().slot,null);
 owner.select('shared',{zh:'未发布标题'});assert.equal(owner.forgetUnpublished(),false);assert.equal(m.createPlanSelection(store).id,'shared');
 const shared=owner.snapshot({publishedOnly:true});assert.equal(shared.href('menu'),'#/menu?plan=shared');assert.equal(shared.choices[0].name,undefined);
});
test('public date/meal identity is copyable across Menu and Prep without changing old rest',()=>{
 const owner=m.createPlanSelection();owner.select('week-2026-41');owner.selectSlot('2026-10-06','dinner');
 const prep=m.parseHash(owner.href('prep')),menu=m.parseHash(owner.href('menu'));
 assert.deepEqual(prep,{page:'prep',rest:'2026-10-06/dinner',planId:'week-2026-41',mealType:'dinner'});
 assert.deepEqual(menu,{page:'menu',rest:'2026-10-06',planId:'week-2026-41',mealType:'dinner'});
 assert.equal(m.parseHash(owner.href('prep','2026-10-06/dinner/tomato')).rest,'2026-10-06/dinner/tomato');
});
test('snapshot links stay bound to their own plan and slot after a newer choice',()=>{
 const owner=m.createPlanSelection();owner.select('old-plan');owner.selectSlot('2026-10-06','lunch');const old=owner.snapshot();
 owner.select('new-plan');owner.selectSlot('2026-10-07','dinner');assert.match(old.href('prep'),/plan=old-plan/);assert.match(old.href('prep'),/2026-10-06\/lunch/);
 assert.deepEqual(m.parseHash(old.href('menu','2026-10-07',{date:'2026-10-07',mealType:'dinner'})),{page:'menu',rest:'2026-10-07',planId:'old-plan',mealType:'dinner'});
 assert.equal(old.slot.mealType,'lunch','Displayed-slot link overrides do not mutate the old snapshot');
});
test('router rejects arbitrary plan and meal query values and preserves encoded legacy rest',()=>{
 assert.deepEqual(m.parseHash('#/prep/2026-10-06%2Flunch%2Ftomato?plan=week-2026-41&meal=lunch'),{page:'prep',rest:'2026-10-06/lunch/tomato',planId:'week-2026-41',mealType:'lunch'});
 assert.deepEqual(m.parseHash('#/menu?plan=invalid/token&meal=token'),{page:'menu',rest:''});
});
test('plan previews come from the verified publication, never the editor or an unrelated dish',async()=>{
 const owner=m.createPlanSelection(), plan={name:{zh:'已发布'},meals:['rib','rib','gone'].map(dishRef=>({date:'2026-10-22',dishRef}))};
 const projection={menuPlans:{week:plan},dishes:{rib:{name:{zh:'陈皮排骨'}},extra:{name:{zh:'未排入'}}}};
 await owner.resolve({kind:'team-meals',manifest:{plans:['week','unreadable']}},{loadPublishedTeamPlan:async(_p,id)=>{
  if(id==='unreadable')throw new Error('offline');
  return {projection};
 }},'2026-12-12');
 owner.select('week',{zh:'私有改名'});owner.select('week-2026-50',{zh:'私有草稿'});
 const {publishedChoices,id}=owner.snapshot();
 assert.equal(id,'week-2026-50');
 assert.deepEqual(publishedChoices?.map(c=>[c.id,c.name,c.dishNames]),[['week',{zh:'已发布'},[{zh:'陈皮排骨'}]]]);
});
test('only current/next-week real dates choose default, including the ISO year boundary',async()=>{
 const owner=m.createPlanSelection(),plans={demo:{dateRange:{start:'2026-09-12',end:'2026-09-13'},meals:[]},'week-2026-53':{dateRange:{start:'2026-12-28',end:'2027-01-03'},meals:[]},'week-2027-1':{dateRange:{start:'2027-01-04',end:'2027-01-10'},meals:[]}};
 await owner.resolve({kind:'team-meals',manifest:{plans:Object.keys(plans)}},{loadPublishedTeamPlan:async(_p,id)=>({projection:{menuPlans:{[id]:plans[id]}}})},'2027-01-03');assert.equal(owner.id,'week-2026-53');
 await owner.resolve({kind:'team-meals',manifest:{plans:['demo','week-2027-1']}},{loadPublishedTeamPlan:async(_p,id)=>({projection:{menuPlans:{[id]:plans[id]}}})},'2027-01-03');assert.equal(owner.id,'week-2027-1');
});
test('signed-in members see the current saved week and renamed plans, visitors keep published dates and titles',async()=>{
 const owner=m.createPlanSelection(),today='2026-12-14';
 const old={name:{zh:'公开'},meals:[{date:'2026-10-22'}]};
 await owner.resolve({kind:'team-meals',manifest:{plans:['shared']}},{loadPublishedTeamPlan:async()=>({projection:{menuPlans:{shared:old},dishes:{}}})},today);
 owner.setTeamPlans({revision:'b'.repeat(40),plans:[{id:'shared',name:{zh:'改了名'},pending:true},{id:'saved',start:today,end:today,pending:true}]},today);
 assert.equal(owner.id,'saved');
 assert.equal(owner.snapshot().teamRevision,'b'.repeat(40));
 assert.equal(owner.snapshot().choices.find(c=>c.id==='shared').name.zh,'改了名');
 const guest=owner.snapshot({publishedOnly:true});
 assert.equal(guest.id,null);assert.equal(guest.teamPlans,undefined);assert.equal(guest.teamRevision,undefined);
 assert.deepEqual(guest.choices.map(c=>c.name.zh),['公开']);
 owner.select('shared');
 owner.setTeamPlans({revision:'c'.repeat(40),plans:[{id:'saved',start:today,end:today}]},today);
 assert.equal(owner.id,'shared','new snapshots must not navigate away from an explicit choice');
 owner.clearPrivateNames();
 assert.equal(owner.snapshot().teamPlans,undefined);
 assert.deepEqual(owner.choices.map(c=>c.id),['shared']);
});
