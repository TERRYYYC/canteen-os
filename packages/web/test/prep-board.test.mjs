import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';

const require=createRequire(import.meta.url),web=dirname(fileURLToPath(new URL('../package.json',import.meta.url)));
const esbuild=await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')));
const dir=await mkdtemp(join(tmpdir(),'prep-board-'));
after(()=>rm(dir,{recursive:true,force:true}));
const code=await esbuild.build({stdin:{contents:`
  export * from './src/api/prep-board';
  export * from './src/pages/prep-handoff';
  export {kitchenTerms} from '../core/src/kitchen-catalog-terms';
  export {kitchenCandidate} from '@canteenos/core';
`,resolveDir:web},bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env.VITE_WORKER_URL':'""'}});
await writeFile(join(dir,'api.mjs'),code.outputFiles[0].text);
const lib=await import(pathToFileURL(join(dir,'api.mjs')));

const revision='a'.repeat(40),planBlobSha='b'.repeat(40),blobSha='c'.repeat(40);
const source={menuPlans:{week:{meals:[{dishRef:'soup',date:'2026-12-14',mealType:'lunch'}]}},
  ingredients:{onion:{name:{zh:'洋葱',en:'Onion',uk:'Цибуля'}},garlic:{name:{zh:'蒜',en:'Garlic',uk:'Часник'}}},
  dishes:{soup:{name:{zh:'汤',en:'Soup',uk:'Суп'},components:[{ingredientRef:'onion',originalAmount:'半个',originalPreparation:{zh:'切丝，炒成焦糖色'}},{ingredientRef:'garlic'}]}}};
const task={mealIndex:0,componentIndex:0,dishRef:'soup',ingredientRef:'onion',owner:'helper',
  action:'shred',timing:'morning',quantity:{value:2,unit:'pcs'}};
const chef={mealIndex:0,componentIndex:1,dishRef:'soup',ingredientRef:'garlic',owner:'chef'};
const view={ok:true,revision,planBlobSha,blobSha:null,tasks:[],stale:false};

test('plan lock, board lock and complete occurrences travel together. A stale read cannot reassign',async()=>{
  const calls=[];let result=view;
  const transport={request:async request=>{calls.push(request);return result}};
  const api=lib.prepBoardApi(transport,source,'week');
  const state=await api.read(revision);
  assert.equal(calls[0].path,'/prep-boards/week?revision='+revision);
  result={...view,commit:revision,blobSha,tasks:[task],unchanged:false};
  const saved=await api.save(state,[task]);
  assert.deepEqual(calls[1].headers,{'If-None-Match':'*'});
  assert.deepEqual(calls[1].json,{planRevision:revision,planBlobSha,tasks:[task]});
  result={...result,tasks:[]};
  await api.save(saved,[]);
  assert.deepEqual(calls[2].headers,{'If-Match':blobSha});
  result={...result,tasks:[{...task,action:'cook'}]};
  await assert.rejects(api.read(revision),{code:'bad_response'});
  result={...view,revision:blobSha};
  await assert.rejects(api.read(revision),{code:'bad_response'});
  const n=calls.length;
  await assert.rejects(api.save({...view,stale:true,blobSha},[task]),{code:'conflict'});
  assert.equal(calls.length,n);
});

test('translated handoff contains only confirmed tasks, not reference quantities or cooking instructions',()=>{
  const items = lib.prepHandoff(source,'week',[task,chef],'2026-12-14','lunch','uk');
  assert.equal(items.length,1);
  assert.match(items[0].instruction,/соломк/);
  const message=items[0].text;
  assert.match(message,/Суп/);assert.match(message,/2 шт/);
  assert.match(message,/в день подачі/);
  assert.match(lib.prepHandoff(source,'week',[task],'2026-12-14','lunch','en')[0].text,/morning of the meal/);
  assert.doesNotMatch(message,/Часник|半个|炒|[\u3400-\u9fff]/);
  assert.equal(lib.prepHandoff(source,'week',[task],'2026-12-14','dinner','uk').length,0);
  assert.equal(lib.prepHandoff(source,'week',[chef],'2026-12-14','lunch','zh').length,0);
  const scaled=lib.prepHandoff(source,'week',[{...task,sizeMm:3.5,quantity:{value:0.375,unit:'kg'}}],'2026-12-14','lunch','uk')[0];
  assert.match(scaled.text,/0,375 кг/);
  assert.match(scaled.text,/3,5 мм/);
  assert.notEqual(scaled.key,items[0].key);
  assert.equal(items[0].key,lib.prepHandoff(source,'week',[task],'2026-12-14','lunch','en')[0].key);
  assert.equal(lib.prepHandoff(source,'week',[{...task,ingredientRef:'garlic',componentIndex:1}],'2026-12-14','lunch','zh').length,0);
});

test('the assigned quantity and cut replace label artifacts on handoff. Missing translations cannot be handed off',()=>{
  const model=structuredClone(source);
  model.ingredients.onion.name={zh:'半个洋葱',en:'Half an onion',uk:'Пів цибулини'};
  const sheet=lang=>lib.prepHandoff(model,'week',[task],'2026-12-14','lunch',lang)[0];
  assert.equal(sheet('zh').name,'洋葱');
  assert.doesNotMatch(sheet('en').text,/Half|half/);
  assert.doesNotMatch(sheet('uk').text,/Пів/);
  delete model.ingredients.onion.name.uk;
  assert(sheet('uk').incomplete);
});

test('a post-braise slice stays off every helper sheet even when a task was supplied',()=>{
  const model=structuredClone(source);
  model.ingredients.onion.name={zh:'牛肉',en:'Beef',uk:'Яловичина'};
  model.dishes.soup.components[0].originalPreparation={zh:'卤好后再切片'};
  const slice={...task,action:'slice',quantity:{unit:'g',value:200}};
  for(const lang of ['zh','en','uk'])assert.deepEqual(lib.prepHandoff(model,'week',[slice],'2026-12-14','lunch',lang),[]);
});
test('helper handoff follows preparation time, then menu order, regardless of edit order',()=>{
  const model=structuredClone(source);
  model.dishes.soup.components.push({ingredientRef:'onion'},{ingredientRef:'onion'});
  const list=[{...task,componentIndex:2,timing:'before-service'},{...task,componentIndex:3,timing:'day-before'},task];
  const sheet=lib.prepHandoff(model,'week',list,'2026-12-14','lunch','zh');
  assert.deepEqual(sheet.map(r=>r.task.componentIndex),[3,0,2]);
  assert.equal(list[0].componentIndex,2);
});

test('a second edit carries both the loaded recipe revision and the latest assignment revision',async()=>{
  const latest='d'.repeat(40);
  let sent;
  const api=lib.prepBoardApi({request:async r=>{sent=r.json;return {...view,revision:latest,commit:latest,blobSha,tasks:[task]}}},
    {...source,sourceRevision:revision},'week');
  await api.save({...view,revision:latest,blobSha},[task]);
  assert.equal(sent.planRevision,latest);
  assert.equal(sent.sourceRevision,revision);
});

test('a new ingredient under a reused reference loses the old check mark, switching language keeps it',()=>{
  const model=structuredClone(source);
  const key=lang=>lib.prepHandoff(model,'week',[task],'2026-12-14','lunch',lang)[0].key;
  const onion=key('zh');assert.equal(key('en'),onion);
  model.ingredients.onion.name={zh:'胡萝卜',en:'Carrot',uk:'Морква'};
  assert.notEqual(onion,key('zh'));assert.equal(key('zh'),key('uk'));
});
test('adding a display translation leaves the saved chef board readable',async()=>{
  const model=structuredClone(source);
  model.dishes.soup.components[0].originalPreparation={zh:'整颗保留',en:'Keep whole'};
  const state={...view,blobSha,tasks:[{...task,action:'whole'}]};
  const board=lib.prepBoardApi({request:async()=>state},model,'week');
  assert.deepEqual((await board.read()).tasks,state.tasks);
});
test('all eligible standard nouns work in each language, including cooked beef slices',()=>{
  let cases=0;
  for(const [zh,en,uk] of Object.values(lib.kitchenTerms).flat()){
    const model=structuredClone(source);
    model.ingredients.onion.name={zh,en,uk};
    const result=lib.kitchenCandidate(model.dishes.soup.components[0],model.ingredients.onion);
    if(!result.eligible)continue;
    const whole={...task,action:'whole',quantity:{unit:'g',value:200},...(result.needsForm?{form:'fresh'}:{})};
    for(const lang of ['zh','en','uk']){
      const item=lib.prepHandoff(model,'week',[whole],'2026-12-14','lunch',lang)[0];
      assert(item && !item.incomplete && item.text.includes(model.ingredients.onion.name[lang]),zh+' '+lang);
      cases++;
    }
  }
  assert(cases>=294);
});
test('conflicting identities, cooking directions or second amounts cannot be handed to the helper',()=>{
  for(const [lang,label] of [['en','Spring onion'],['uk','Зелена цибуля'],['en','Garlic'],['uk','Цибуля, шість штук'],
    ['en','Onion, sauté until soft'],['en','Onion, fry gently'],['uk','Цибуля, обсмажити до золотистого кольору'],
    ['en','Onion, diced'],['uk','Цибуля, нарізати кубиками'],['en','Onion, a handful'],['uk','Цибуля, десять штук']]){
    const model=structuredClone(source);model.ingredients.onion.name[lang]=label;
    const item=lib.prepHandoff(model,'week',[task],'2026-12-14','lunch',lang)[0];
    assert.equal(item.incomplete,true,label);assert.equal(item.text,'');
    assert(!lib.prepHandoff(model,'week',[task],'2026-12-14','lunch','zh')[0].incomplete);
  }
});
test('a wrong-language name or a second quantity cannot enter printable or copied instructions',()=>{
  for(const [lang,name] of [['uk','Onion'],['en','Ріпчаста цибуля'],['en','Half an onion'],['en','Onion, 1 pc'],
    ['uk','Пів цибулини'],['uk','Цибуля · 2 шт.'],['en','one onion'],['uk','Дві цибулини']]){
    const model=structuredClone(source);model.ingredients.onion.name[lang]=name;
    const item=lib.prepHandoff(model,'week',[task],'2026-12-14','lunch',lang)[0];
    assert.equal(item.incomplete,true,name);assert.equal(item.text,'');
  }
  const model=structuredClone(source);model.dishes.soup.name.uk='Soup';
  assert(lib.prepHandoff(model,'week',[task],'2026-12-14','lunch','uk')[0].incomplete);
});
