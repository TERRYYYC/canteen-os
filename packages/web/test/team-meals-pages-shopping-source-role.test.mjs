/**
 * The 10 combined trial, Astra's decision thread_mxrzrludvw4ebupe#0001797542337207-000158-81a7d3dc: each source of a
 * purchase line shows the role its own row has in the dish version the meal fixed. Bound and unbound rows follow one
 * rule; the same ingredient may have another role in another dish; a standard ingredient's record is never read for a
 * role; an absent value stays unclassified. Both recorded original amounts stay where they were.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {A,card,chili,inputs,selection,setup,walk} from './team-meals-pages-shopping-harness.mjs';
const W={zh:{main:'主料',seasoning:'调料',unclassified:'用途未分类',mixed:'各来源用途不同'},
 en:{main:'Main ingredient',seasoning:'Seasoning',unclassified:'Role not classified',mixed:'Role differs by source'},
 uk:{main:'Основний інгредієнт',seasoning:'Приправа',unclassified:'Роль не визначено',mixed:'Роль різниться за джерелами'}};
const lineRole=el=>walk(el).find(n=>n.attrs['data-ingredient-role']!==undefined);
const sources=el=>walk(el).filter(n=>n.tagName==='LI'&&walk(n).some(m=>m.attrs['data-source-role']!==undefined))
 .map(li=>({text:li.textContent,role:walk(li).find(m=>m.attrs['data-source-role']!==undefined).attrs['data-source-role']}));

for(const lang of ['zh','en','uk'])test(`${lang}: each source shows the role of its own row, and the line says when they differ`,async()=>{
 const f=await setup({lang});try{
  const {renderCandidates,projectTeamMeals,estimateShoppingList}=f.page,data=inputs(A);
  // A second dish of the same lunch: the same standard chili is its main ingredient, with its own words; its scallion, a
  // row bound to no standard ingredient, is a seasoning on its component.
  data.dishes['chili-dish']={schemaVersion:'3',name:{zh:'小米辣炒蛋',en:'Chili eggs',uk:'Яйця з чилі'},baseServings:2,status:'active',steps:[],
   components:[{ingredientRef:'chili-snapshot',role:'main',originalAmount:'一大把'},{ingredientRef:'scallion',role:'seasoning',qty:{value:10,unit:'g'}}]};
  data.menuPlans['team-week'].meals.push({date:'2026-09-14',mealType:'lunch',dishRef:'chili-dish',plannedServings:2});
  const projection=projectTeamMeals(data,{sourceRevision:A,selection},{identity:'canonical'}),estimate=estimateShoppingList(data,selection,'2026-09-14','canonical');
  const el=renderCandidates({lang,...projection,estimate,compact:true});
  // The chili: the first dish has no role on its row (the standard record says seasoning, which is not read), the second
  // has main. One line for both, saying the roles differ, each source with its own role and its own words.
  const line=card(el,chili),own=sources(line);
  assert.equal(lineRole(line).attrs['data-ingredient-role'],'mixed');assert.equal(lineRole(line).textContent,W[lang].mixed);
  assert.deepEqual(own.map(s=>s.role).sort(),['main','unclassified']);
  assert.ok(own.find(s=>s.role==='main').text.includes('一大把'),'the second dish keeps its own words');
  assert.ok(own.find(s=>s.role==='unclassified').text.includes('三根'),'the first dish keeps its own words');
  assert.ok(own.find(s=>s.role==='main').text.includes(W[lang].main)&&own.find(s=>s.role==='unclassified').text.includes(W[lang].unclassified));
  // The scallion, bound to nothing, follows the same rule: a seasoning in the second dish, nothing recorded in the first.
  const scallion=sources(card(el,'scallion'));
  assert.deepEqual(scallion.map(s=>s.role).sort(),['seasoning','unclassified']);
  assert.equal(lineRole(card(el,'scallion')).attrs['data-ingredient-role'],'mixed');
  // An older dish whose own record carries the role still shows it (the tomato), as before.
  assert.deepEqual(sources(card(el,'tomato')).map(s=>s.role),['main']);
  assert.equal(lineRole(card(el,'tomato')).textContent,W[lang].main);
  // With the first dish's chili row a seasoning on its component, the two sources show seasoning and main.
  data.dishes['ribs-dish'].components[1].role='seasoning';
  const again=renderCandidates({lang,...projectTeamMeals(data,{sourceRevision:A,selection},{identity:'canonical'}),estimate:estimateShoppingList(data,selection,'2026-09-14','canonical'),compact:true});
  assert.deepEqual(sources(card(again,chili)).map(s=>s.role).sort(),['main','seasoning']);
  // Both rows agree once the second is a seasoning as well: the line then says seasoning.
  data.dishes['chili-dish'].components[0].role='seasoning';
  const agree=renderCandidates({lang,...projectTeamMeals(data,{sourceRevision:A,selection},{identity:'canonical'}),estimate:estimateShoppingList(data,selection,'2026-09-14','canonical'),compact:true});
  assert.equal(lineRole(card(agree,chili)).attrs['data-ingredient-role'],'seasoning');assert.equal(lineRole(card(agree,chili)).textContent,W[lang].seasoning);
 }finally{f.cleanup();}
});
