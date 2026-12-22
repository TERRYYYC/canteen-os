// Exercise the actual editor, view, authorization, transport and reload registry in a controlled DOM.
// A real Mac trial still needs a browser pass for native dialogs, printing, layout and keyboard events.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Element } from './team-meals-pages-unload-dom.mjs';

const require=createRequire(import.meta.url),web=dirname(fileURLToPath(new URL('../package.json',import.meta.url)));
const esbuild=await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')));
const dir=await mkdtemp(join(tmpdir(),'prep-ui-'));
after(()=>rm(dir,{recursive:true,force:true}));
const bundle=await esbuild.build({stdin:{contents:`
  export * from './src/pages/kitchen-prep';
  export {clearToken} from './src/admin/token';
  export {onRoute} from './src/router';
  export {ensureKitchenAccess,canAssignPrep} from './src/admin/local-access';
  export {inspectReloadSafety} from './src/view-models/reload-safety';
`,resolveDir:web},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{
  'import.meta.env.VITE_WORKER_URL':'"https://example.invalid"','import.meta.env.VITE_LOCAL_MODE':'"1"','import.meta.env.BASE_URL':'"/"'}});
const file=join(dir,'app.mjs');await writeFile(file,bundle.outputFiles[0].text);
class Control extends Element {
  get firstElementChild(){return this.children[0]}
  showModal(){this.open=true}
  close(){this.open=false}
  paste(text){
    const max=this.getAttribute('maxlength');
    this.value=max===null?text:text.slice(0,Number(max));
  }
}
const tick=async()=>{for(let i=0;i<3;i++)await new Promise(setImmediate)};
const prep={date:'2026-01-06',mealType:'lunch'},meal={...prep,dishRef:'soup'};
const dish={schemaVersion:'3',name:{zh:'菜汤',en:'Soup',uk:'Суп'},components:[
  {ingredientRef:'onion',originalAmount:'半个',originalPreparation:{zh:'切丝，炒至金黄'}},{ingredientRef:'salt'}]};
const projection={sourceRevision:'a'.repeat(40),menuPlans:{plan:{meals:[meal]}},dishes:{soup:dish},collection:{items:[]},
  ingredients:{onion:{name:{zh:'洋葱',en:'Onion',uk:'Цибуля'}},salt:{name:{zh:'盐',en:'Salt',uk:'Сіль'}}}};
const rows=[{mealIndex:0,menuPlanRef:'plan',meal,dish}];
let serial=0;
async function open({allowed=true,mode='normal',tasks=[],stale=false,lang='zh',edit=true,source=projection,knowledge}={}){
  const store=new Map([['canteenos.token','T'.repeat(43)]]),events=new Map();
  const body=new Control('body'),root=new Control('section');
  body.append(root);
  globalThis.document={body,createElement:t=>new Control(t),createTextNode:t=>new Control('',t)};
  globalThis.window={addEventListener:(t,f)=>events.set(t,f),removeEventListener:t=>events.delete(t),setTimeout,clearTimeout,
    confirm:()=>true,location:{reload(){}}};
  globalThis.sessionStorage={getItem:k=>store.get(k)??null,removeItem:k=>store.delete(k)};
  const writes=[],gets=[];
  let board={ok:true,tasks,stale,revision:source.sourceRevision,planBlobSha:'b'.repeat(40),blobSha:stale||tasks.length?'c'.repeat(40):null};
  globalThis.fetch=async(url,init)=>{
    const path=new URL(url).pathname;
    if(path==='/local/capabilities')return Response.json({canManageKitchen:true,canAssignPrep:allowed});
    if(knowledge&&path.startsWith('/knowledge/'))return knowledge(path,init);
    assert.equal(path,'/prep-boards/plan');
    if(init.method==='GET'){gets.push(url);return Response.json(board)}
    const request=JSON.parse(init.body);
    writes.push(request);
    if(mode==='conflict')return Response.json({ok:false,errors:[{code:'conflict'}]},{status:409});
    if(mode!=='lost-before')board={...board,tasks:request.tasks,blobSha:'d'.repeat(40),revision:'e'.repeat(40),stale:false};
    if(mode.startsWith('lost-'))throw Error('no response');
    return Response.json({...board,commit:board.revision});
  };
  const lib=await import(pathToFileURL(file).href+'?case='+(++serial));
  await lib.ensureKitchenAccess();
  assert.equal(lib.canAssignPrep(),allowed);
  let original=false;
  const options={edit,lang,planId:'plan',...prep,rows:rows.map(r=>{
    const meal=source.menuPlans.plan.meals[r.mealIndex];
    return {...r,meal,dish:source.dishes[meal.dishRef]};
  }),projection:source,original:v=>{original=v},boardCursor:{revision:source.sourceRevision}};
  let unmount=lib.mountKitchenPrep(root,options);
  const dispose=()=>unmount();
  const repaint=async()=>{dispose();root.replaceChildren();unmount=lib.mountKitchenPrep(root,options);await tick()};
  await tick();
  const select=s=>root.querySelector(s);
  const get=k=>select('[data-cut-'+k+']');
  const submit=async()=>{await select('form').onsubmit({preventDefault(){}});await tick()};
  const fill=()=>{get('value').value='2';get('unit').value='pcs';get('timing').value='morning';select('form').dispatchEvent({type:'input'})};
  return {lib,writes,gets,get,select,submit,fill,root,events,dispose,repaint,original:()=>original};
}
function linkedRecipe(){
  const id='20000000-0000-4000-8000-000000000009',ref='kb-'+id.replaceAll('-','')+'-v2';
  const source=structuredClone(projection),a=id.slice(0,-1)+'1',b=id.slice(0,-1)+'2';
  const linked=source.dishes.soup;
  source.menuPlans.plan.meals[0].dishRef=ref;
  linked.provenance={source:'knowledge',recipeId:id,recipeVersion:2};
  linked.components[0].knowledgeIngredientId=a;
  linked.components[1].knowledgeIngredientId=b;
  source.dishes={[ref]:linked};
  let stored={id,version:2,archivedAt:null,recipe:{title:linked.name,ingredients:[
    {id:a,name:source.ingredients.onion.name,preparation:{zh:'切丝，炒至金黄'}},{id:b,name:source.ingredients.salt.name}]}};
  const calls=[];
  const original=structuredClone(stored);
  const knowledge=async(path,init)=>{
    calls.push([path,init.method]);
    const old=path.endsWith('/revisions/2');
    assert.equal(path,'/knowledge/recipes/'+id+(old?'/revisions/2':''));
    if(init.method==='PUT'){
      assert.equal(init.headers.get('If-Match'),'"v'+stored.version+'"');
      stored={...stored,version:stored.version+1,recipe:JSON.parse(init.body)};
    }
    const reply=old?original:stored;
    return Response.json(reply,{headers:{etag:'"v'+reply.version+'"'}});
  };
  return {source,knowledge,calls,read:()=>stored};
}

test('chef can save cuts for multiple rows from prep without a quantity, then explicitly use one for this meal',async()=>{
  const linked=linkedRecipe();
  const f=await open({...linked,stale:true});
  const before=structuredClone(linked.source);
  assert.equal(linked.calls.length,0);
  f.select('[data-kp-recipe-cut="0/0"]').click();await tick();
  f.select('[data-cut-action="slice"]').click();
  const size=f.select('[data-cut-size]');
  size.value='2.5';size.dispatchEvent({type:'input'});
  assert.match(f.select('[data-cut-preview]').textContent,/скибочками.*2,5 мм/u);
  const choice=f.select('[data-recipe-cut-row]');
  choice.value='0/1';choice.dispatchEvent({type:'change'});
  f.select('[data-cut-action="whole"]').click();
  f.select('[data-recipe-cut-save]').click();await tick();
  assert.equal(linked.read().version,3);
  assert.deepEqual(linked.read().recipe.ingredients.map(r=>r.prepCut),[{action:'slice',sizeMm:2.5},{action:'whole'}]);
  assert.deepEqual(linked.source,before);
  assert.equal(f.writes.length,0);
  assert.equal(f.select('[data-helper-row]'),null);
  assert.match(f.select('[data-kp-row="0/0"]').textContent,/切片/);
  f.select('[data-kp-use-cut="0/0"]').click();await tick();
  assert.equal(f.get('action').value,'slice');
  assert.equal(f.get('size').value,'2.5');
  assert.equal(f.get('value').value,'');
  assert(f.get('dialog').querySelector('[data-reset-stale]'));
  assert.equal(f.writes.length,0);
  f.dispose();
});

for (const scenario of ['open another row','use after competing edit','reopen unchanged recipe']) test('never reuse obsolete recipe changes: '+scenario,async t=>{
  const linked=linkedRecipe(),f=await open(linked);t.after(f.dispose);
  f.select('[data-kp-filter="any"]').click();
  f.select('[data-kp-recipe-cut="0/0"]').click();await tick();
  f.select('[data-cut-action="slice"]').click();
  f.select('[data-recipe-cut-save]').click();await tick();
  assert(f.select('[data-kp-use-cut="0/0"]'));
  if(scenario==='reopen unchanged recipe'){
    await f.repaint();
    f.select('[data-kp-recipe-cut="0/0"]').click();await tick();
    assert.equal(f.select('[data-cut-action="slice"]').getAttribute('aria-pressed'),'true');
    f.select('[data-recipe-cut-cancel]').click();
    f.select('[data-kp-use-cut="0/0"]').click();await tick();
    assert.equal(f.get('action').value,'slice');
    assert.equal(f.get('value').value,'');
    assert.equal(f.writes.length,0);return;
  }
  linked.read().version++;
  linked.read().recipe.ingredients[0].prepCut={action:'dice',stage:'chef-only'};
  if(scenario==='open another row'){
    f.select('[data-kp-recipe-cut="0/1"]').click();await tick();
    f.select('[data-cut-action="whole"]').click();
    f.select('[data-recipe-cut-save]').click();await tick();
    assert.equal(linked.read().version,5);
  }else{
    f.select('[data-kp-use-cut="0/0"]').click();await tick();
  }
  assert(!f.select('[data-kp-use-cut="0/0"]'));
  assert(!f.get('dialog'));
  assert.doesNotMatch(f.select('[data-kp-row="0/0"]').textContent,/切片/);
  assert.equal(f.writes.length,0);
});

for(const code of [409,503])test('a failed recipe edit keeps a reviewable draft for every row: '+code,async t=>{
  const linked=linkedRecipe(),api=linked.knowledge;
  linked.read().recipe.ingredients[1].prepCut={action:'whole'};
  linked.knowledge=(path,init)=>init.method==='PUT'||path.endsWith('/revisions/3')
    ?Response.json({error:'conflict'},{status:code}):api(path,init);
  const f=await open(linked);t.after(f.dispose);
  f.select('[data-kp-recipe-cut]').click();await tick();
  f.select('[data-cut-action="segments"]').click();
  const size=f.select('[data-cut-size]');
  size.value='3';size.dispatchEvent({type:'input'});
  const choice=f.select('[data-recipe-cut-row]');
  choice.value='0/1';choice.dispatchEvent({type:'change'});
  f.select('[data-cut-clear]').click();
  f.select('[data-recipe-cut-save]').click();await tick();
  const draft=f.select('[data-recipe-cut-draft]');
  assert.match(draft.textContent,/洋葱.*切段.*3.*盐.*清除/);
  assert(f.select('[data-recipe-cut-save]').disabled);
  const link=f.select('[data-recipe-cut-open]');
  assert.equal(link.getAttribute('target'),null);
  assert.equal(f.lib.inspectReloadSafety().reason,'dirty');
  window.confirm=()=>false;
  let prevented=false;
  link.dispatchEvent({type:'click',preventDefault(){prevented=true}});
  assert.equal(prevented,true);
  linked.read().version++;
  linked.read().recipe.ingredients[0].prepCut={action:'dice',sizeMm:10};
  f.select('[data-recipe-cut-compare]').click();await tick();
  assert.match(f.select('[data-recipe-cut-current]').textContent,/洋葱.*切丁.*10.*盐.*不切/);
  assert.match(f.select('[data-recipe-cut-draft]').textContent,/洋葱.*切段.*3.*盐.*清除/);
  assert.equal(f.lib.inspectReloadSafety().reason,'dirty');
  f.select('[data-recipe-cut-cancel]').click();
  assert(f.select('[data-recipe-cut-editor]'));
  window.confirm=()=>true;
  f.select('[data-recipe-cut-cancel]').click();
  assert(!f.select('[data-recipe-cut-editor]'));
  assert.equal(f.writes.length,0);
});

for(const hasTranslation of [true,false])test('original dimensions in Ukrainian use the exact frozen translation or a visible marker: '+hasTranslation,async t=>{
  const linked=linkedRecipe(),ref=linked.source.menuPlans.plan.meals[0].dishRef;
  const entry=linked.source.dishes[ref].components[0];
  entry.prep={size:'两指宽'};delete entry.originalPreparation;
  linked.source.localized={[ref+'/components/0/prep/size']:{zh:hasTranslation?'两指宽':'三指宽',uk:'Ширина у два пальці'}};
  const f=await open({...linked,lang:'uk'});t.after(f.dispose);
  f.select('[data-kp-recipe-cut]').click();await tick();
  const source=f.select('[data-recipe-cut-editor]').querySelector('.kp-detail');
  if(hasTranslation){
    assert.match(source.textContent,/Ширина у два пальці/);
    assert.doesNotMatch(source.textContent,/两指宽/);
  } else assert.match(source.querySelector('[data-untranslated]').textContent,/两指宽/);
});

for(const editor of ['recipe','assignment'])test('browser Back protects the draft for '+editor,async t=>{
  const f=await open(linkedRecipe());t.after(f.dispose);
  const here='#/prep/2026-12-24/dinner?plan=week',there='#/menu?plan=week',url='https://canteen.invalid/';
  let stopped=0,asked=0,routed=0;
  window.location={href:url+here,hash:here,origin:'https://canteen.invalid'};
  const previous=globalThis.location;
  globalThis.location=window.location;
  t.after(()=>{if(previous)globalThis.location=previous;else delete globalThis.location});
  const release=f.lib.onRoute(()=>{routed++;f.dispose()},false);
  window.history={state:{},pushState(_state,_unused,hash){window.location.hash=hash}};
  if(editor==='recipe'){
    f.select('[data-kp-recipe-cut]').click();await tick();f.select('[data-cut-action="slice"]').click();
  }else{
    f.select('[data-kp-edit]').click();f.fill();
  }
  const back=()=>{
    window.location.hash=there;
    f.events.get('hashchange')?.({oldURL:url+here,newURL:url+there,stopImmediatePropagation(){stopped++}});
  };
  window.confirm=()=>++asked>1;
  back();
  assert.equal(asked,1);
  assert.equal(stopped,1);assert.equal(routed,0);assert.equal(window.location.hash,here);
  assert.equal(f.lib.inspectReloadSafety().reason,'dirty');
  back();assert.equal(asked,2);assert.equal(stopped,1);assert.equal(window.location.hash,there);
  assert.equal(routed,1);release();assert.deepEqual([...f.events.keys()],['hashchange']);assert.equal(f.writes.length,0);
});

test('an interrupted read restores the action without opening a second dialog',async t=>{
  const linked=linkedRecipe(),api=linked.knowledge;
  let finish;
  linked.knowledge=(path,init)=>(init.method??'GET')==='GET'&&linked.read().version===3&&!finish
    ?new Promise(resolve=>{finish=()=>resolve(api(path,init))}):api(path,init);
  const f=await open(linked);t.after(f.dispose);
  f.select('[data-kp-filter="any"]').click();
  f.select('[data-kp-recipe-cut="0/0"]').click();await tick();
  f.select('[data-cut-action="slice"]').click();
  f.select('[data-recipe-cut-save]').click();await tick();
  const btn=f.select('[data-kp-use-cut="0/0"]');
  btn.click();await tick();assert(btn.disabled);
  f.select('[data-kp-edit="0/1"]').click();
  assert.equal(btn.disabled,false);
  const dialog=f.get('dialog');
  assert.match(dialog.textContent,/盐/);
  finish();await tick();
  assert.equal(f.get('dialog'),dialog);
});
for(const valid of [true,false])test('confirmation shows the newly linked standard and refuses a mismatched record: '+valid,async t=>{
  const linked=linkedRecipe(),api=linked.knowledge,standard='33333333-1234-4321-9876-123456789012';
  linked.read().version++;
  Object.assign(linked.read().recipe.ingredients[0],{role:'main',ingredientId:standard});
  linked.knowledge=(path,init)=>path==='/knowledge/ingredients/'+standard
    ?Response.json({id:valid?standard:linked.read().id,version:2,ingredient:{name:{zh:'黄皮洋葱'}}}):api(path,init);
  const f=await open(linked);t.after(f.dispose);
  f.select('[data-kp-recipe-cut]').click();await tick();
  const btn=f.select('[data-recipe-cut-check]');
  if(valid){
    assert.match(f.select('[data-recipe-cut-editor]').textContent,/标准食材.*黄皮洋葱/);
    assert(!btn.disabled);btn.click();assert(f.select('[data-cut-action="slice"]'));
  }else{
    assert(!btn||btn.disabled);assert(!f.select('[data-cut-action="slice"]'));
  }
});
test('a new classification requires an explicit per-row check and never supplies a cut to the old meal',async t=>{
  const linked=linkedRecipe();linked.read().version++;
  linked.read().recipe.ingredients[0].role='main';
  linked.read().recipe.ingredients[1].role='seasoning';
  const f=await open(linked);t.after(f.dispose);
  f.select('[data-kp-recipe-cut]').click();await tick();
  assert(!f.select('[data-cut-action="slice"]'));
  assert.match(f.select('[data-recipe-cut-editor]').textContent,/主料/);
  f.select('[data-recipe-cut-check]').click();
  f.select('[data-cut-action="slice"]').click();
  const choice=f.select('[data-recipe-cut-row]');
  choice.value='0/1';choice.dispatchEvent({type:'change'});
  assert(!f.select('[data-cut-action="slice"]'));
  assert.match(f.select('[data-recipe-cut-editor]').textContent,/调味/);
  f.select('[data-recipe-cut-save]').click();await tick();
  assert.equal(linked.read().recipe.ingredients[0].prepCut.action,'slice');
  assert.equal(linked.read().recipe.ingredients[1].prepCut,undefined);
  assert(!f.select('[data-kp-use-cut]'));
  assert.equal(f.writes.length,0);
});

test('a recipe edit is private, cancelled drafts do not write, a changed session closes the dialog',async()=>{
  const linked=linkedRecipe(),f=await open(linked);
  f.select('[data-kp-recipe-cut]').click();await tick();
  f.select('[data-cut-action="slice"]').click();
  f.select('[data-recipe-cut-cancel]').click();
  assert(!f.select('[data-recipe-cut-editor]'));
  f.select('[data-kp-recipe-cut]').click();await tick();
  assert.equal(f.select('[data-cut-action="slice"]').getAttribute('aria-pressed'),'false');
  f.lib.clearToken();
  assert(!f.select('[data-recipe-cut-editor]'));
  f.dispose();
  const guest=await open({...linked,allowed:false,edit:false});
  assert(!guest.select('[data-kp-recipe-cut]'));
  assert.equal(linked.calls.length,2);assert.equal(linked.read().version,2);
  guest.dispose();
});

test('Ukrainian handoff without changing the chef language uses confirmed instructions only',async()=>{
  const task={mealIndex:0,componentIndex:0,dishRef:'soup',ingredientRef:'onion',owner:'helper',
    quantity:{unit:'pcs',value:2},timing:'morning',action:'slice',sizeMm:2.5};
  const f=await open({tasks:[task]});
  f.select('[data-kp-view="helper"]').click();
  f.select('[data-kp-uk]').click();
  const sheet=f.select('[data-kp-sheet]');
  assert.equal(sheet.getAttribute('lang'),'uk');
  assert.match(sheet.textContent,/Обід.*Ріпчаста цибуля.*скибочками.*Товщина 2,5 мм/u);
  assert.doesNotMatch(sheet.textContent,/\p{Script=Han}/u);
  assert.match(f.select('[data-kp-view="overview"]').textContent,/切配分工/);
  assert.equal(f.writes.length,0);f.dispose();
});

test('a meal without suggested cuts opens its items to check instead of an empty helper group',async()=>{
  const linked=linkedRecipe();
  delete linked.source.dishes[linked.source.menuPlans.plan.meals[0].dishRef].components[0].originalPreparation;
  const f=await open(linked);
  assert.equal(f.select('[data-kp-filter="ask"]').getAttribute('aria-pressed'),'true');
  assert(f.select('[data-kp-recipe-cut]'));
  assert.equal(f.select('[data-kp-refine]').getAttribute('aria-expanded'),'false');
  f.select('[data-kp-refine]').click();
  assert.equal(f.select('[data-kp-refine]').getAttribute('aria-expanded'),'true');
  assert.equal(f.writes.length,0);f.dispose();
});

test('a saved recipe cut supplies action and size only. A prior task wins, even without a size',async()=>{
  const source=structuredClone(projection);
  source.dishes.soup.components[0].prepCut={action:'slice',sizeMm:2.5};
  const f=await open({source});
  assert.match(f.select('[data-kp-row]').textContent,/菜谱切法.*切片.*2.5/);
  f.select('[data-kp-edit]').click();
  assert.equal(f.get('action').value,'slice');
  assert.equal(f.get('size').value,'2.5');
  assert.equal(f.get('value').value,'');
  assert.equal(f.get('timing').value,'');
  f.get('action').value='dice';
  f.get('action').dispatchEvent({type:'change'});
  assert.equal(f.get('size').value,'');
  assert.equal(f.writes.length,0);
  f.dispose();
  const prior={mealIndex:0,componentIndex:0,dishRef:'soup',ingredientRef:'onion',owner:'helper',
    quantity:{unit:'pcs',value:2},timing:'morning',action:'chunks'};
  for(const owner of ['chef','ask']){
    const t=await open({source,tasks:[{mealIndex:0,componentIndex:0,dishRef:'soup',ingredientRef:'onion',owner}]});
    t.select('[data-kp-filter="saved"]').click();t.select('[data-kp-edit]').click();
    t.get('owner').value='helper';
    t.select('form').dispatchEvent({type:'change'});
    assert.equal(t.get('action').value,'slice');
    assert.equal(t.get('size').value,'2.5');
    t.dispose();
  }
  const g=await open({source,tasks:[prior],lang:'uk'});
  g.select('[data-kp-edit]').click();
  assert.equal(g.get('action').value,'chunks');
  assert.equal(g.get('size').value,'');
  g.dispose();
});

test('a suggested cut is not a task. Explicit chef confirmation, then the separate helper sheet',async()=>{
  const f=await open();
  assert.equal(f.gets.length,1);
  f.select('[data-kp-view="helper"]').click();
  assert(!f.select('[data-helper-row]'));assert(!f.original());
  f.select('[data-kp-view="overview"]').click();
  assert.match(f.select('[data-kp-row]').textContent,/半个/);
  f.select('[data-kp-edit]').click();
  assert.equal(f.get('value').value,'');assert.equal(f.get('action').value,'shred');
  await f.submit();assert.equal(f.writes.length,0);
  assert.match(f.select('[role="alert"]').textContent,/本餐量/);
  f.fill();assert.equal(f.lib.inspectReloadSafety().reason,'dirty');
  await f.submit();assert.equal(f.writes.length,1);
  assert.equal(f.events.size,0);
  assert.deepEqual(f.writes[0].tasks[0].quantity,{value:2,unit:'pcs'});
  assert.equal(f.lib.inspectReloadSafety().reason,'clear');
  assert.equal(f.select('[data-kp-publish]').getAttribute('href'),'#/admin/publish?plan=plan');
  f.select('[data-kp-view="helper"]').click();
  assert.match(f.select('[data-helper-row]').textContent,/洋葱2 个|洋葱 2 个/);
  assert.doesNotMatch(f.select('[data-kp-sheet]').textContent,/炒|半个|盐/);
  f.select('[data-kp-view="all"]').click();assert(f.original());
  f.dispose();
});
for(const lang of ['zh','en','uk']){
  test('copying displayed amounts and widths back into an edit cannot silently shrink them: '+lang,async t=>{
    const task={owner:'helper',mealIndex:0,componentIndex:0,ingredientRef:'onion',dishRef:'soup',
      action:'shred',quantity:{value:1250,unit:'g'},sizeMm:1000,timing:'morning'};
    const f=await open({lang,tasks:[task]});t.after(f.dispose);
    const displayed=f.select('.kp-action').textContent.match(/\d+[, \u00a0\u202f]\d{3}/g);
    assert.equal(displayed?.length,2);
    f.select('[data-kp-edit]').click();
    assert.equal(f.get('value').value,'1250');assert.equal(f.get('size').value,'1000');
    f.get('value').paste(displayed[0]);f.get('size').paste(displayed[1]);
    f.select('form').dispatchEvent({type:'input'});
    await f.submit();
    if(lang!=='uk'){
      for(const [key,whole,decimal] of [['value','1250','1.250'],['size','1000','1.000']]){
        assert.equal(f.writes.length,0,'ambiguous '+key+' must be corrected before saving');
        const alert=f.select('[role="alert"]');
        assert(!alert.hidden);assert.match(alert.textContent,lang==='zh'?/逗号/:/comma/i);
        assert(alert.textContent.includes(whole)&&alert.textContent.includes(decimal));
        assert.equal(document.activeElement,f.get(key));
        assert.equal(f.lib.inspectReloadSafety().reason,'dirty');
        if(key==='size'){
          f.get('size').paste('1,250');await f.submit();
          assert.equal(f.writes.length,0);
          assert.match(alert.textContent,/1\.250/);assert.doesNotMatch(alert.textContent,/1250/);
        }
        f.get(key).value=whole;
        await f.submit();
      }
    }
    assert.equal(f.writes.length,1);assert.deepEqual(f.writes[0].tasks,[task]);
  });
  test('only well-formed meal amounts and widths with up to three decimal places are sent: '+lang,async t=>{
    const f=await open({lang});t.after(f.dispose);
    f.select('[data-kp-edit]').click();f.fill();
    for(const key of ['value','size']){
      // Pasting the first example into a length-limited field could turn 1.2345 into 1.234.
      const pasted='1.2345'.padStart(key==='size'?11:17);
      for(const bad of [pasted,'1 25','1,2,3','1.2345','1,250.1234','1 250,0001','1e3','1,250 g','0',key==='size'?'1000.001':'1000000.001']){
        f.get(key).paste(bad);await f.submit();
        assert.equal(f.writes.length,0,bad);assert.equal(document.activeElement,f.get(key));
        assert.equal(f.get(key).value,bad);
        const warning=f.select('[role="alert"]').textContent;
        assert.match(warning,lang==='zh'?/本餐量|毫米/:lang==='en'?/amount|mm/:/кількість|мм/);
        assert.match(warning.replaceAll(' ',''),key==='size'?/1000/:/1000000/);
      }
      f.get(key).value='1,25';
    }
    const pairs=lang==='uk'?[['1 250',1250],['1\u202f250,375',1250.375],['1,375',1.375],['1 000 000',1000000]]:
      [['1,250.375',1250.375],['1,000,000',1000000]];
    for(const [text,expected] of [['0,375',0.375],['1,25',1.25],['1.250',1.25],...pairs]){
      f.get('value').paste(text);
      const comma=text==='0,375';
      f.get('size').value=comma?'1,25':'3.5';
      const count=f.writes.length;await f.submit();
      assert.equal(f.writes.length,count+1,text);
      const saved=f.writes.at(-1).tasks[0];
      assert.deepEqual(saved.quantity,{value:expected,unit:'pcs'});assert.equal(saved.sizeMm,comma?1.25:3.5);
      f.select('[data-kp-edit]').click();
      assert.equal(f.get('value').value,String(expected));
    }
  });
}
for(const mode of ['normal','lost-after'])test('repainting original timing or dish must not restore the previous handoff amount: '+mode,async()=>{
  const f=await open({mode});
  f.select('[data-kp-edit]').click();f.fill();await f.submit();
  f.select('[data-kp-view="all"]').click();
  await f.repaint();
  assert.equal(new URL(f.gets.at(-1)).searchParams.get('revision'),'e'.repeat(40));
  f.select('[data-kp-view="helper"]').click();
  assert.match(f.select('[data-helper-row]').textContent,/2 个/);
  f.dispose();
});
for(const mode of ['conflict','lost-before','lost-after'])test('concurrent or interrupted write: '+mode,async()=>{
  const f=await open({mode});
  f.select('[data-kp-edit]').click();f.fill();await f.submit();
  assert.equal(f.writes.length,1);
  assert.equal(f.gets.length,mode==='conflict'?1:2);
  if(mode==='lost-after')assert(!f.get('dialog'));
  else{
    assert(f.get('save').disabled);
    assert.equal(f.get('value').value,'2');
    assert.match(f.select('[role="alert"]').textContent,mode==='conflict'?/更新/:/未能核实/);
  }
  f.dispose();assert.equal(f.lib.inspectReloadSafety().reason,'clear');
});
test('session end retires the open form and unauthorised sessions never try a private read',async()=>{
  const f=await open();
  f.select('[data-kp-edit]').click();f.fill();f.lib.clearToken();
  assert.equal(f.root.textContent,'');assert.equal(f.events.size,0);assert.equal(f.writes.length,0);f.dispose();
  const blocked=await open({allowed:false});
  assert.equal(blocked.gets.length,0);assert(!blocked.select('[data-kp-edit]'));blocked.dispose();
});
test('superseded assignments require explicit replacement permission, never a silent reset',async()=>{
  const f=await open({stale:true});
  f.select('[data-kp-edit]').click();f.fill();await f.submit();
  assert.equal(f.writes.length,0);f.select('[data-reset-stale]').checked=true;await f.submit();
  assert.equal(f.writes[0].replaceStale,true);f.dispose();
});
test('a published row without a translation cannot silently be checked or copied as translated',async()=>{
  const source=structuredClone(projection);
  delete source.ingredients.onion.name.uk;
  source.prepTasks=[{owner:'helper',mealIndex:0,componentIndex:0,ingredientRef:'onion',dishRef:'soup',
    action:'slice',quantity:{value:160,unit:'g'},timing:'morning'}];
  const f=await open({allowed:false,edit:false,lang:'uk',source});
  assert.equal(f.gets.length,0);assert(f.select('[role="alert"]'));assert(!f.select('[data-helper-check]'));
  assert(!f.select('[data-kp-copy]'));assert(!f.original());f.dispose();
});
