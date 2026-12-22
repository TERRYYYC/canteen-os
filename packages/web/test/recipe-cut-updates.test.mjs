import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';

const require=createRequire(import.meta.url);
const esbuild=await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('esbuild')));
const dir=await mkdtemp(join(tmpdir(),'recipe-cut-'));
after(()=>rm(dir,{recursive:true,force:true}));
const bundle=await esbuild.build({entryPoints:[fileURLToPath(new URL('../src/api/recipe-cuts.ts',import.meta.url))],
  bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env':'{}'}});
const file=join(dir,'cuts.mjs');
await writeFile(file,bundle.outputFiles[0].text);
const {readRecipeCuts,writeRecipeCuts,recipeCutRef}=await import(pathToFileURL(file));
const id='00000000-0000-4000-8000-000000000001',a=id.replace(/1$/,'2'),b=id.replace(/1$/,'3');
const dishRef='kb-'+id.replaceAll('-','')+'-v2';
const cut={action:'slice',sizeMm:2.5};
const base={id,version:2,archivedAt:null,recipe:{recipeFormatVersion:'3',title:{zh:'汤'},steps:[],tags:['秋'],
  ingredients:[{id:a,name:{zh:'洋葱'},preparation:{zh:'装饰'}},{id:b,name:{zh:'洋葱'},prepCut:{action:'dice'}}]}};
const ref={id,version:2,rowId:a};
function fixture(current=base, lost=false){
  const calls=[];
  let stored=structuredClone(current);
  const reply=data=>({data:structuredClone(data),etag:'"v'+data.version+'"',replayed:null});
  const api={
    async request(path){
      calls.push(['GET',path]);
      assert(path.startsWith('/recipes/'+id));
      if(path==='/recipes/'+id+'/revisions/2')return reply(base);
      return reply(stored);
    },
    async send(attempt){
      calls.push(['PUT',attempt]);
      assert.equal(attempt.etag,'"v'+stored.version+'"');
      assert.equal(attempt.path,'/recipes/'+id);
      assert.equal(attempt.method,'PUT');
      assert(attempt.key);
      const recipe=JSON.parse(attempt.body);
      for(const row of recipe.ingredients)if(row.prepCut===null)delete row.prepCut;
      stored={...stored,version:stored.version+1,recipe};
      if(lost)throw new Error('lost response');
      return reply(stored);
    }
  };
  return {api,calls,get:()=>stored};
}
test('recipe and occurrence are bound to the same immutable reference, never dish names or positions',()=>{
  const dish={provenance:{source:'knowledge',recipeId:id,recipeVersion:2},components:[{knowledgeIngredientId:a}]};
  assert.deepEqual(recipeCutRef(dish,dishRef,0),ref);
  assert.equal(recipeCutRef(dish,dishRef,1),undefined);
  assert.equal(recipeCutRef(dish,dishRef+'0',0),undefined);
  assert.equal(recipeCutRef({components:dish.components},dishRef,0),undefined);
  assert.equal(recipeCutRef({...dish,components:[...dish.components,...dish.components]},dishRef,0),undefined);
});
test('editing two occurrences from an older plan makes one new version without replacing the current recipe',async()=>{
  const newer=structuredClone(base);
  newer.version++; newer.recipe.ingredients.reverse();newer.recipe.title.en='Current soup';
  const f=fixture(newer);
  const sheet=await readRecipeCuts(f.api,ref);
  const result=await writeRecipeCuts(f.api,sheet,new Map([[a,cut],[b,undefined]]));
  assert.equal(result.version,4);
  assert.equal(f.calls.filter(c=>c[0]==='PUT').length,1);
  assert.equal(JSON.parse(f.calls.at(-1)[1].body).ingredients[0].prepCut,null);
  assert.deepEqual(f.get().recipe,{...newer.recipe,ingredients:[{id:b,name:{zh:'洋葱'}},{...newer.recipe.ingredients[1],prepCut:cut}]});
  assert(!base.recipe.ingredients[0].prepCut);
});
test('stale, archived, re-bound and missing occurrences fail closed, unaffected rows remain editable',async()=>{
  for(const change of [
    d=>{d.archivedAt='today'},d=>{d.version=1},d=>{d.id=b},d=>{d.recipe.ingredients.shift()},
    d=>{d.recipe.ingredients[0].name.zh='胡萝卜'},d=>{d.recipe.ingredients[0].ingredientId=b},
    d=>{d.recipe.ingredients[0].preparation.zh='煮后切'},d=>{d.recipe.ingredients.push(d.recipe.ingredients[0])}
  ]){
    const newer=structuredClone(base);newer.version++;change(newer);
    const f=fixture(newer);
    await assert.rejects(readRecipeCuts(f.api,ref));
    assert(!f.calls.some(c=>c[0]==='PUT'));
  }
  const newer=structuredClone(base);newer.version++;newer.recipe.ingredients[1].name.zh='葱';
  const f=fixture(newer),sheet=await readRecipeCuts(f.api,ref);
  assert(sheet.rows.has(a));assert(!sheet.rows.has(b));
  await assert.rejects(writeRecipeCuts(f.api,sheet,new Map([[b,cut]])));
  await assert.rejects(writeRecipeCuts(f.api,sheet,new Map([[a,{action:'whole',sizeMm:20}]])));
  assert(!f.calls.some(c=>c[0]==='PUT'));
});
test('an earlier unclassified row can edit the current recipe only after the chef checks that same row',async()=>{
  for(const update of [{role:'main',ingredientId:b},{role:'seasoning'}]){
    const newer=structuredClone(base);newer.version++;
    Object.assign(newer.recipe.ingredients[0],update);
    const f=fixture(newer),sheet=await readRecipeCuts(f.api,ref);
    assert.deepEqual([...sheet.review],[a]);
    for(const checked of [undefined,new Set([b])])
      await assert.rejects(writeRecipeCuts(f.api,sheet,new Map([[a,cut]]),checked));
    assert(!f.calls.some(c=>c[0]==='PUT'));
    const result=await writeRecipeCuts(f.api,sheet,new Map([[a,cut]]),new Set([a]));
    assert.deepEqual(result.recipe.ingredients[0],{...base.recipe.ingredients[0],...update,prepCut:cut});
  }
  for(const update of [{name:{zh:'大葱'}},{amount:{value:20,unit:'g'}},{preparation:{zh:'先煮'}}]){
    const newer=structuredClone(base);newer.version++;
    Object.assign(newer.recipe.ingredients[0],{role:'main',ingredientId:b},update);
    await assert.rejects(readRecipeCuts(fixture(newer).api,ref));
  }
});
test('a lost acknowledgement is checked by reading the exact next version, never by a second PUT',async()=>{
  const f=fixture(base,true),sheet=await readRecipeCuts(f.api,ref);
  const result=await writeRecipeCuts(f.api,sheet,new Map([[a,cut]]));
  assert.equal(result.version,3);
  assert.equal(f.calls.filter(c=>c[0]==='PUT').length,1);
  assert.deepEqual(f.calls.at(-1),['GET','/recipes/'+id+'/revisions/3']);
  const other=fixture();
  other.api.send=async()=>{throw new Error('not received')};
  await assert.rejects(writeRecipeCuts(other.api,sheet,new Map([[a,cut]])));
});
