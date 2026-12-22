import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as core from '../dist/index.js';
import {createSchemaValidators} from '../../../scripts/validate-schemas.mjs';

const onion={name:{zh:'洋葱'}};
const component={ingredientRef:'onion',originalPreparation:{zh:'切丝'}};
const candidate=(cut, ingredient=onion, row=component)=>core.kitchenCandidate({...row,prepCut:cut},ingredient);
const cut={action:'half-rings',sizeMm:2.5};

test('recipe cuts use the task vocabulary, never a free-text instruction, amount, or schedule',()=>{
  const schema=JSON.parse(readFileSync(new URL('../../../schemas/prep-board.schema.json',import.meta.url)));
  assert.deepEqual([...core.prepActions],schema.$defs.PrepAction.enum);
  assert.equal(new Set(core.prepActions).size,core.prepActions.length);
  for(const action of core.prepActions){
    assert(core.isRecipeCut({action}));
    assert.equal(core.isRecipeCut({action,sizeMm:1.001}),core.prepActionHasSize(action));
  }
  for(const stage of ['chef-only','after-cooking'])assert(core.isRecipeCut({...cut,stage}));
  for(const patch of [{action:'fry'},{action:'slice and fry'},{sizeMm:'3'},{sizeMm:0},{sizeMm:1.0009},
      {action:'whole'},{action:'crush'},{stage:'morning'},{quantity:{unit:'g',value:1}},{owner:'helper'},{sizeMm:NaN}]){
    assert(!core.isRecipeCut({...cut,...patch}),JSON.stringify(patch));
  }
});

test('structured defaults belong to one occurrence and do not change existing tasks or eligibility',()=>{
  const first={...component,prepCut:cut}, second={...component,prepCut:{action:'thin-slice'}};
  const input={menuPlans:{week:{meals:[{dishRef:'soup'}]}},dishes:{soup:{components:[first,second]}},ingredients:{onion}};
  assert.equal(core.kitchenCandidate(first,onion).cut,'half-rings');
  assert.equal(core.kitchenCandidate(second,onion).cut,'thin-slice');
  assert.equal(core.kitchenCandidate(component,onion).cut,'shred');
  assert.equal(core.kitchenCandidate(first,onion).recipeCut.sizeMm,2.5);
  const task={mealIndex:0,componentIndex:0,dishRef:'soup',ingredientRef:'onion',owner:'helper',
    action:'chunks',quantity:{unit:'pcs',value:2},timing:'morning'};
  assert(core.validatePrepTasks([task],input,'week'));
  for (const stage of ['after-cooking','chef-only']){
    first.prepCut={...cut,stage};
    assert.equal(core.kitchenCandidate(first,onion).eligible,false);
    assert(!core.validatePrepTasks([task],input,'week'));
  }
  assert.equal(candidate(cut,{name:{zh:'大蒜'}}).eligible,false);
  assert.equal(candidate(cut,onion,{...component,originalPreparation:{zh:'煮好再切'}}).eligible,false);
  assert.equal(candidate(cut,onion,{...component,originalPreparation:{zh:'叶焯软卷起剪段'}}).eligible,false);
  assert.equal(candidate({action:'against-grain'}).cut,undefined);
  assert.equal(candidate({action:'unknown'}).eligible,false);
});

test('source hints never drop a qualifier, alternative, or conflict with the picture',()=>{
  for(const text of ['去皮切块','切丁，画面为粗段','切段或切块','切片后再剁碎','叶焯软卷起剪段','切末，一半改成片',
    '斜切薄片','切薄片、细丝','斜刀切厚片','切薄片或厚片','切段、拍碎','切小块和细丝',
    '原片已切片备好，最后加入汤中。','切圈段，鸡回锅前加入','已经切块，备用','切圈或切段']){
    assert.equal(core.suggestPrepAction(text),undefined,text);
  }
  assert.equal(core.suggestPrepAction('斜切片'),'diagonal-slice');
  assert.equal(core.suggestPrepAction('切薄片'),'thin-slice');
  assert.equal(core.suggestPrepAction('切小丁'),'small-dice');
});

test('new operations cannot bypass explicit cooking order or prohibitions in any supported language',()=>{
  for(const [originalPreparation,action] of [
    [{zh:'先煎熟后划花刀'},'score'],[{zh:'不要手撕'},'tear'],[{zh:'压成泥前煮熟'},'paste'],
    [{zh:'炒熟以后拍碎'},'crush'],[{zh:'切开加入锅中炒动/压碎'},'crush'],
    [{uk:'Не натирати'},'grate'],[{uk:'Не рубати ножем'},'chop'],[{uk:'Зварити, потім дрібно порубати ножем'},'chop'],
    [{uk:'Відварити й розділити на невеликі суцвіття'},'florets'],[{en:'Cook, then slit the thicker parts'},'slit'],
    [{zh:'蒸熟后压成泥'},'paste'],[{zh:'煮熟后擦丝'},'grate'],[{zh:'不要拍碎'},'crush'],[{zh:'焯水后撕成小片'},'tear'],
    [{en:'Mash after boiling'},'paste'],[{en:'Do not crush'},'crush'],[{en:'Blanch before grating'},'grate'],
    [{uk:'Відварити та розім’яти'},'paste'],[{uk:'Не розчавлювати'},'crush'],[{uk:'Натерти після варіння'},'grate']
  ]){
    const row={...component,originalPreparation,prepCut:{action}};
    assert.equal(core.kitchenCandidate(row,action==='slit'?{name:{zh:'牛肉'}}:onion).eligible,false,JSON.stringify(originalPreparation));
  }
  assert.equal(candidate({action:'grate'},onion,{originalPreparation:{en:'Grate before boiling'}}).eligible,true);
  assert.equal(candidate({action:'slit'},{name:{zh:'牛肉'}},{originalPreparation:{en:'Slit the thicker parts'}}).eligible,true);
  assert.equal(candidate({action:'roll-cut'},onion,{originalPreparation:{en:'Cut on the diagonal, turning after each cut'}}).eligible,true);
  assert.equal(candidate({action:'roll-cut'},onion,{originalPreparation:{uk:'Нарізати навскіс, повертаючи після кожного зрізу'}}).eligible,true);
});

test('early split is available before a later in-pan step without allowing the latter at prep time',()=>{
  const row={ingredientRef:'onion',originalPreparation:{zh:'切开加入锅中炒动/压碎'}};
  const input={menuPlans:{week:{meals:[{dishRef:'soup'}]}},dishes:{soup:{components:[row]}},ingredients:{onion}};
  const task={owner:'helper',mealIndex:0,componentIndex:0,dishRef:'soup',ingredientRef:'onion',
    action:'split',quantity:{value:1,unit:'pcs'},timing:'morning'};
  assert.equal(core.kitchenCandidate(row,onion).cut,'split');
  assert.equal(core.validatePrepTasks([task],input,'week'),true);
  assert.equal(core.validatePrepTasks([{...task,action:'crush'}],input,'week'),false);
  assert.equal(core.prepTaskStatus([{...task,action:'slice'}],input,'week'),'suspended');
  assert.equal(core.prepTaskStatus([{...task,action:'crush'}],input,'week'),'invalid');
  assert.equal(core.kitchenCandidate({...row,originalPreparation:{zh:'不要切开加入锅中炒动/压碎'}},onion).eligible,false);
  assert.equal(core.kitchenCandidate({...row,originalPreparation:{zh:'焯软后卷起剪段'}},onion).eligible,false);
});

test('frozen recipes accept optional structured cuts but reject missing actions and wrong size semantics',()=>{
  const {validateEntity}=createSchemaValidators();
  const valid=prepCut=>validateEntity('dish',{schemaVersion:'3',name:{zh:'测试'},status:'active',
    components:[{ingredientRef:'onion',...(prepCut===undefined?{}:{prepCut})}],steps:[{text:{zh:'备料'}}]}).valid;
  assert(valid());assert(valid(cut));assert(valid({action:'slice',stage:'after-cooking'}));
  assert(valid({...cut,sizeMm:1.001}));
  assert(!valid({...cut,sizeMm:2.1234}));
  for(const x of [null,{},{sizeMm:2},{...cut,action:'mince'},{...cut,sizeMm:-1},{...cut,stage:'serve'},{...cut,note:'x'}])assert(!valid(x));
});
