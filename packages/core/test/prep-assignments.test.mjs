import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../dist/index.js';
import {createSchemaValidators} from '../../../scripts/validate-schemas.mjs';

const helper = {mealIndex:0, componentIndex:0, dishRef:'soup', ingredientRef:'onion', owner:'helper',
  quantity:{unit:'pcs',value:2}, action:'shred', timing:'morning'};
const board={prepVersion:'1',planId:'week',planBlobSha:'a'.repeat(40),rows:[{
  task:helper, dishBlobSha:'b'.repeat(40),ingredientBlobSha:'c'.repeat(40)}]};
const input={menuPlans:{week:{meals:[{date:'2026-12-14',mealType:'lunch',dishRef:'soup'}]}},
  dishes:{soup:{name:{zh:'汤'},components:[{ingredientRef:'onion',originalPreparation:{zh:'切丝，炒成焦糖色'}},{ingredientRef:'onion'},{ingredientRef:'garlic'}]}},
  ingredients:{onion:{name:{zh:'洋葱'}},garlic:{name:{zh:'蒜末'}}}};

test('only the selected meal and component receive the confirmed quantity, even for repeated onions',()=>{
  assert.equal(typeof core.validatePrepTasks,'function','A helper view needs an actual assignment guard');
  assert.equal(core.validatePrepTasks([helper],input,'week'),true);
  assert.equal(core.validatePrepTasks([helper,helper],input,'week'),false);
  assert.equal(core.validatePrepTasks([helper,{...helper,componentIndex:1,action:'dice'}],input,'week'),true);
  for(const patch of [{dishRef:'other'}, {mealIndex:1},{componentIndex:3},{componentIndex:2,ingredientRef:'garlic'},{ingredientRef:'garlic'},
    {quantity:{unit:'to-taste'}},{quantity:{unit:'pcs',value:0}},{quantity:{unit:'pcs',value:Infinity}},
    {quantity:{unit:'g',value:1,source:'original'}},{owner:'chef'},{rawText:'private'},{action:'fry'},{action:'whole',sizeMm:3}]){
    assert.equal(core.validatePrepTasks([{...helper,...patch}],input,'week'),false,JSON.stringify(patch));
  }
  for(const k of ['action','quantity','timing']){const task={...helper};delete task[k];assert(!core.validatePrepTasks([task],input,'week'))}
  assert(!input.dishes.soup.components[0].qty);
});

test('closed schema keeps guesses, free text and original amounts out of helper work',()=>{
  const {validateEntity}=createSchemaValidators();
  const accepts=task=>validateEntity('prep-board',{...board,rows:[{...board.rows[0],task}]}).valid;
  assert(accepts(helper));
  assert(accepts({...helper,action:'diagonal-segments',sizeMm:1.001}));
  assert(!accepts({...helper,action:'grate',sizeMm:1}));
  assert(!accepts({...helper,action:'segments',sizeMm:2.4444}));
  assert(!accepts({...helper,quantity:{unit:'g',value:2.4444}}));
  const chef = {owner:'chef',mealIndex:0,dishRef:'soup',componentIndex:0,ingredientRef:'onion'};
  assert(accepts(chef));
  assert(!accepts({...chef,owner:'helper'}));assert(!accepts({...chef,quantity:helper.quantity}));
  for(const patch of [{date:'yesterday'},{rawText:'source'},{action:'boil'},{sizeMm:0},{quantity:{unit:'to-taste'}},{quantity:{unit:'g'}}]){
    assert(!accepts({...helper,...patch}));
  }
});

test('cut suggestion stops at the stove, keeps unresolved liquid and thickener with chef, never sends later cuts',()=>{
  const candidate=(zh,prep)=>core.kitchenCandidate({originalPreparation:{zh:prep}}, {name:{zh}});
  assert.equal(candidate('番茄','切开加入锅中炒动/压碎').cut,'split');
  for(const zh of ['汤液（形态待核）','拍肉用粉（种类未说明）','打芡用料（未命名）','炒菜/过油用食用油']){
    const c=candidate(zh,'炒酱');assert.equal(c.owner,'chef',zh);assert.equal(c.eligible,false);
  }
  assert.equal(candidate('西葫芦','带皮切段/块后煎制').cut,undefined);
  assert.equal(candidate('羊腿','整片抹酱，煲后去骨再切').eligible,false);
  assert.equal(candidate('萝卜','不要提前切片').eligible,false);
  assert.equal(candidate('洋葱','切丝后炒制').cut,'shred');
  assert.equal(candidate('蔬菜','切丁').eligible,false);
  const fungus=structuredClone(input);fungus.ingredients.onion.name.zh='花菇';
  assert.equal(core.validatePrepTasks([{...helper,action:'whole'}],fungus,'week'),false);
  assert.equal(core.validatePrepTasks([{...helper,action:'whole',form:'fresh'}],fungus,'week'),true);
  assert.equal(core.validatePrepTasks([{...helper,form:'fresh'}],input,'week'),false);
});

test('recorded identity questions block just the unresolved occurrence',()=>{
  const model=structuredClone(input);
  const dish=model.dishes.soup;
  dish.unknowns=[{kind:'identity',componentIndex:0}];
  const candidate=()=>core.kitchenCandidate(dish.components[0],model.ingredients.onion,{dish,componentIndex:0});
  assert.equal(candidate().owner,'ask');
  assert(!candidate().eligible);
  assert(!core.validatePrepTasks([helper],model,'week'));
  assert(core.validatePrepTasks([{...helper,componentIndex:1}],model,'week'));
  dish.components[0].canonicalIngredientId='ingredient-onion';
  assert(candidate().eligible);
  assert(core.validatePrepTasks([helper],model,'week'));
});
test('confirming a mushroom form does not resolve a combined name, seasoning or hidden quantity',()=>{
  const model=structuredClone(input);
  const eligible=zh=>{
    model.ingredients.onion.name.zh=zh;
    return core.validatePrepTasks([{...helper,action:'slice',form:'fresh'}],model,'week');
  };
  for(const n of ['木耳','花菇','香菇','花菇（操作段称香菇）'])assert(eligible(n),n);
  for(const n of ['香菇（加酱油炒香）','香菇（半个）','香菇（调料）','香菇（用金针菇代替）','香菇和木耳'])assert(!eligible(n),n);
});
test('the available action set must match the ingredient on both sides of the counter',()=>{
  const accepted=(name,action)=>{
    const model=structuredClone(input);
    model.ingredients.onion.name.zh=name;
    return core.validatePrepTasks([{...helper,action}],model,'week');
  };
  assert(!accepted('洋葱','slit'));
  assert(!accepted('番茄','against-grain'));
  assert(!accepted('牛肉','florets'));
  assert(!accepted('鸡腿','peel-whole'));
  assert(!accepted('羊腿','split-deseed'));
  assert(accepted('鸡腿','slit'));
  assert(accepted('牛肉','against-grain'));
  assert(accepted('西兰花','florets'));
  assert(accepted('胡萝卜','peel-dice'));
});

test('post-cooking instructions cannot become an early cut in any language',()=>{
  const model=structuredClone(input);
  model.ingredients.onion.name={zh:'牛肉'};
  const component=model.dishes.soup.components[0];
  for(const note of [
    {zh:'卤好后再切片'}, {zh:'煎好后再切片'}, {zh:'焖好后切片'}, {zh:'烧透放凉切块'}, {zh:'整块煨制，捞出再切'},
    {zh:'腌好后切丝'}, {zh:'烹熟之后再改刀'}, {zh:'汆水后切丁'}, {zh:'烙熟后分切'}, {zh:'整块下锅，捞出切片'},
    {en:'Pan-fry, then slice.'}, {en:'Fry whole and dice.'}, {en:'Simmer until tender. Slice finely.'},
    {uk:'Обсмажити, потім нарізати.'}, {uk:'Приготувати. Нарізати скибочками.'}, {uk:'Тушкувати, далі нарізати.'},
  ]) {
    component.originalPreparation=note;
    const result=core.kitchenCandidate(component,model.ingredients.onion);
    assert.equal(result.cut,undefined,JSON.stringify(note));
    assert(!result.eligible,JSON.stringify(note));
    assert(!core.validatePrepTasks([{...helper,action:'slice',quantity:{unit:'g',value:200}}],model,'week'),JSON.stringify(note));
  }
  assert.equal(core.suggestPrepAction('去皮后切片'),'peel-slice');
  assert.equal(core.suggestPrepAction('切片煎至上色'),'slice');
});
test('a whole onion is an amount when the instruction says to shred it. Alternatives require a decision',()=>{
  assert.equal(core.suggestPrepAction('整个洋葱切丝'),'shred');
  assert.equal(core.suggestPrepAction('一整个切丝'),'shred');
  assert.equal(core.suggestPrepAction('整个洋葱保留'),'whole');
  assert.equal(core.suggestPrepAction('带皮切段、块均可'),undefined);
  assert.equal(core.suggestPrepAction('去皮整个切丁'),'peel-dice');
  assert.equal(core.suggestPrepAction('切丝、片皆可'),undefined);
});
test('cooking before a cut is held even when the cut verb is mentioned first',()=>{
  const beef={name:{zh:'牛肉'}};
  for(const zh of ['切丝前先煮熟','切片之前，需先卤好','改刀前先焖熟','切片要等牛肉放凉以后']){
    assert(!core.kitchenCandidate({originalPreparation:{zh}},beef).eligible,zh);
    assert.equal(core.suggestPrepAction(zh),undefined,zh);
  }
});
test('an explicit request to wait or to leave whole blocks an early cut',()=>{
  const model=structuredClone(input);
  for(const zh of ['焯水后再切丁','不要切丝，整颗下锅','出锅放凉再切片','先煮熟，再切片','不用切，整颗放入','不切片，留整颗']){
    model.dishes.soup.components[0].originalPreparation.zh=zh;
    assert(!core.validatePrepTasks([helper],model,'week'),zh);
    assert.equal(core.kitchenCandidate(model.dishes.soup.components[0],model.ingredients.onion).cut,undefined,zh);
  }
});
test('never turn a negative into a positive prep instruction, including skin, seeds and cutting after cooking',()=>{
  for(const raw of ['不要去皮切片','不去皮切丁','无需去皮，切大块','切开不去籽','切开，切勿去籽','保留外皮，不用去皮切片']){
    assert.equal(core.suggestPrepAction(raw),undefined,raw);
  }
  for(const originalPreparation of [
    {zh:'整块下锅，熟后分片'},{zh:'整个放入锅中，出锅分段'},
    {en:'Slice after cooking'},{en:'Keep whole until cooked.'},{en:'Do not cut before braising.'},
    {uk:'Нарізати після варіння.'},{uk:'Не нарізати перед варінням.'},{uk:'Варити цілим.'}
  ]){
    const model=structuredClone(input);model.ingredients.onion.name={zh:'牛肉',en:'Beef',uk:'Яловичина'};
    model.dishes.soup.components[0].originalPreparation=originalPreparation;
    assert(!core.validatePrepTasks([{...helper,action:'slice'}],model,'week'),JSON.stringify(originalPreparation));
  }
});
