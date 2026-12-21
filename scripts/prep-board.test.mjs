import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {runBuild} from './build-data.mjs';

test('only confirmed helper cuts for the exact saved plan, dish and ingredient reach a publication', t=>{
  const root=mkdtempSync(join(tmpdir(),'prep-publication-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const put=(file,data)=>{const p=join(root,'data',file+'.json');mkdirSync(dirname(p),{recursive:true});writeFileSync(p,JSON.stringify(data))};
  const commit=()=>{git('add','data');git('-c','user.name=Fixture','-c','user.email=fixture@example.org','commit','-qm','fixture');return git('rev-parse','HEAD')};
  const blob=file=>git('rev-parse','HEAD:data/'+file+'.json');
  const read=revision=>runBuild({root,target:'team-meals',commit:revision,write:false}).sheets.week.teamMeals;
  git('init','-q');
  put('techniques',[]);
  const plan={schemaVersion:'3',meals:[{date:'2026-12-14',mealType:'lunch',dishRef:'soup'}]};
  const dish={schemaVersion:'3',name:{zh:'菜汤'},components:[{ingredientRef:'onion'},{ingredientRef:'garlic'}]};
  const ingredient=zh=>({schemaVersion:'3',name:{zh},trackStock:false});
  put('menu-plans/week',plan);put('dishes/soup',dish);
  put('ingredients/onion',ingredient('洋葱'));put('ingredients/garlic',ingredient('蒜'));
  const original=commit(), initial=read(original);
  assert.equal(initial.prepTasks,undefined);
  const helper={mealIndex:0,componentIndex:0,dishRef:'soup',ingredientRef:'onion',owner:'helper',
    action:'shred',timing:'morning',quantity:{unit:'pcs',value:2}};
  const chef={mealIndex:0,componentIndex:1,dishRef:'soup',ingredientRef:'garlic',owner:'chef'};
  const bind=task=>({task,ingredientBlobSha:blob('ingredients/'+task.ingredientRef),dishBlobSha:blob('dishes/soup')});
  const board={prepVersion:'1',planId:'week',planBlobSha:blob('menu-plans/week'),rows:[bind(helper),bind(chef)]};
  put('prep-boards/week',board);
  const applied=commit(),published=read(applied);
  assert.deepEqual(published.prepTasks,[helper]);
  assert.deepEqual(published.collection,initial.collection);
  assert.deepEqual(published.estimates,initial.estimates);
  assert.equal(published.rows,undefined);
  assert.equal(JSON.stringify(published).includes('dishBlobSha'),false);
  for(const [path,changed,back] of [
    ['ingredients/onion',ingredient('洋葱丁'),ingredient('洋葱')],
    ['dishes/soup',{...dish,components:dish.components.slice().reverse()},dish],
    ['menu-plans/week',{...plan,meals:[{...plan.meals[0],plannedServings:8}]},plan],
    ['prep-boards/week',{...board,rows:[bind({...helper,rawText:'private'})]},board],
    ['prep-boards/week',{...board,rows:[bind({...helper,ingredientRef:'garlic',componentIndex:1})]},board],
  ]) {
    put(path,changed);
    const result=read(commit());
    assert.equal(result.prepTasks,undefined);
    assert(result.issues.some(i=>i.code==='prep-board-mismatch'));
    assert(!JSON.stringify(result).includes('private'));
    put(path,back);
    commit();
  }
  assert.deepEqual(read(applied).prepTasks,[helper]);
  assert.equal(read(original).prepTasks,undefined);
});
