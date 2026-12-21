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
async function open({allowed=true,mode='normal',tasks=[],stale=false,lang='zh',edit=true,source=projection}={}){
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
  const options={edit,lang,planId:'plan',...prep,rows,projection:source,original:v=>{original=v},boardCursor:{revision:source.sourceRevision}};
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
