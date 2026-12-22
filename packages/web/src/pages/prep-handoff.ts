import { classifyKitchenIngredient, prepTimings, validatePrepTasks, type PrepAction, type PrepForm, type PrepInputs, type PrepTask,
  type I18nString, type MealType, type RecipeCut } from '@canteenos/core';
import { pick, type Lang } from '../i18n';
import { untranslated } from './content-language';
import { formatNumber, unitName } from './quantity-text';
import { recordValue, word } from './record-display';

const actionWords: Record<PrepAction,readonly [string,string,string]> = {
  whole:['整件保留，不切','Leave whole. Do not cut','Залишити цілим, не нарізати'],
  'wash-whole':['洗净，保持完整','Wash and leave whole','Помити й залишити цілим'],
  'peel-whole':['去皮，保留整颗','Peel and leave whole','Очистити від шкірки й залишити цілим'],
  slice:['切片','Slice','Нарізати скибочками'],
  shred:['切丝','Cut into thin strips','Нарізати соломкою'],
  strips:['切条','Cut into strips','Нарізати смужками'],
  dice:['切丁','Dice','Нарізати кубиками'],
  chunks:['切块','Cut into chunks','Нарізати шматками'],
  'large-chunks':['切大块','Cut into large chunks','Нарізати великими шматками'],
  'peel-large':['去皮，切大块','Peel and cut into large chunks','Очистити від шкірки й нарізати великими шматками'],
  'skin-chunks':['保留外皮，切块','Cut into chunks, skin on','Нарізати шматками, не знімаючи шкірки'],
  segments:['切段','Cut into sections','Нарізати відрізками'],
  'skin-segments':['保留外皮，切段','Cut into sections, skin on','Нарізати відрізками, не знімаючи шкірки'],
  mince:['切末','Mince','Дрібно посікти'],
  split:['切开','Cut open','Розрізати'],
  'split-deseed':['切开，去籽','Cut open and remove the seeds','Розрізати й видалити насіння'],
  slit:['肉厚处划开、展开','Slit the thicker parts of the meat and open them out','Надрізати товстіші частини м’яса й розгорнути їх'],
  'roll-cut':['切滚刀块','Cut on the diagonal, turning after each cut','Нарізати навскіс, повертаючи після кожного зрізу'],
  'peel-slice':['去皮，切片','Peel and slice','Очистити від шкірки й нарізати скибочками'],
  'peel-dice':['去皮，切丁','Peel and dice','Очистити від шкірки й нарізати кубиками'],
  'peel-shred':['去皮，切丝','Peel and cut into thin strips','Очистити від шкірки й нарізати соломкою'],
  florets:['掰成小朵','Separate into small florets','Розділити на невеликі суцвіття'],
  'against-grain':['逆纹切片','Slice across the grain','Нарізати скибочками поперек волокон'],
  'along-grain':['顺纹切丝','Cut into thin strips along the grain','Нарізати соломкою вздовж волокон'],
  'thin-slice':['切薄片','Slice thinly','Нарізати тонкими скибочками'],
  'thick-slice':['切厚片','Cut into thick slices','Нарізати товстими скибочками'],
  'diagonal-slice':['斜切片','Slice diagonally','Нарізати навскіс скибочками'],
  'fine-shred':['切细丝','Cut into fine matchsticks','Нарізати тонкою соломкою'],
  'coarse-shred':['切粗丝','Cut into thick matchsticks','Нарізати грубою соломкою'],
  'small-dice':['切小丁','Cut into small cubes','Нарізати дрібними кубиками'],
  'small-chunks':['切小块','Cut into small chunks','Нарізати невеликими шматками'],
  rings:['切圈','Cut into rings','Нарізати кільцями'],
  'half-rings':['切半圈','Cut into half rings','Нарізати півкільцями'],
  score:['划花刀，不切断','Score the surface without cutting through','Зробити надрізи на поверхні, не прорізаючи наскрізь'],
  crush:['拍碎','Crush with the flat of the knife','Розчавити пласким боком ножа'],
  chop:['剁碎','Chop finely','Дрібно порубати ножем'],
  paste:['捣成泥','Pound into a paste','Розтовкти до стану пасти'],
  grate:['擦丝','Grate','Натерти на тертці'],
  butterfly:['片开摊平，不切断','Butterfly without cutting through','Розрізати не до кінця й розгорнути, як книжку'],
  wedges:['切瓣','Cut into wedges','Нарізати часточками'],
  'diagonal-segments':['斜切段','Cut into diagonal sections','Нарізати навскіс відрізками'],
  'split-lengthwise':['纵向剖开','Split lengthwise','Розрізати вздовж'],
  tear:['手撕','Tear by hand','Порвати руками'],
};
export const actionText=(a:PrepAction,l:Lang)=>word(l,...actionWords[a]);
export const formText=(f:PrepForm,l:Lang)=>f==='fresh'?word(l,'鲜菇','Fresh mushrooms','Свіжі гриби'):word(l,'干菇','Dried mushrooms','Сушені гриби');
export const handoffText=(l:Lang)=>word(l,'交给主厨，不腌、不下锅。','Hand to the chef. Do not marinate or cook.','Передати шеф-кухарю. Не маринувати й не готувати.');
export const mealText=(m:MealType,l:Lang)=>m==='lunch'?word(l,'午餐','Lunch','Обід'):
  m==='breakfast'?word(l,'早餐','Breakfast','Сніданок'):word(l,'晚餐','Dinner','Вечеря');

export function sizeLabel(action:PrepAction,l:Lang) {
  if(['slice','peel-slice','against-grain','thin-slice','thick-slice','diagonal-slice','rings','half-rings'].includes(action))return word(l,'厚','Thickness','Товщина');
  if(['segments','skin-segments','diagonal-segments'].includes(action))return word(l,'长','Length','Довжина');
  if(['strips','shred','peel-shred','along-grain','fine-shred','coarse-shred'].includes(action))return word(l,'宽','Width','Ширина');
  return word(l,'大小','Size','Розмір');
}
export function cutStageText(stage:RecipeCut['stage'],lang:Lang) {
  return stage==='after-cooking' ? word(lang,'熟后再切','After cooking','Після приготування')
    : stage==='chef-only' ? word(lang,'仅主厨','Chef only','Лише шеф-кухар')
    : word(lang,'备菜时','During prep','Під час підготовки');
}
export function recipeCutText(cut:RecipeCut,lang:Lang):string {
  const size=cut.sizeMm ? sizeLabel(cut.action,lang)+' '+formatNumber(cut.sizeMm,lang,3)+' '+word(lang,'毫米','mm','мм') : '';
  return [cut.stage ? cutStageText(cut.stage,lang) : '',actionText(cut.action,lang),size].filter(Boolean).join(' · ');
}
export function prepInstruction(task:PrepTask,lang:Lang) {
  const cut=task.action?recipeCutText({action:task.action,sizeMm:task.sizeMm},lang):'';
  return [task.form?formText(task.form,lang):'',cut].filter(Boolean).join(' · ');
}
export function assignedAmount(task:PrepTask,lang:Lang) {
  const qty=task.quantity;
  return qty?formatNumber(qty.value,lang,3)+' '+unitName(qty.unit,lang):'';
}

// A nonempty sidecar can still contain a fallback in another language. A mixed name
// must not be copied next to the chef's measured amount as a second instruction.
function wrongLanguage(label:I18nString,lang:Lang) {
  const value=label[lang]?.trim();
  if(!value||untranslated(value,lang))return true;
  if(lang==='uk')return !/[а-яіїєґ]/iu.test(value);
  if(lang==='en')return !/[a-z]/i.test(value)||/\p{Script=Cyrillic}/u.test(value);
  return !/\p{Script=Han}/u.test(value);
}
function embeddedAmount(name:string) {
  return /\p{N}|(?:^|[^\p{L}])(?:half|one|two|three|four|five|six|seven|eight|nine|ten|handfuls?|spoonfuls?|один|одна|одне|два|дві|три|чотири|п[’'ʼ]ять|шість|сім|вісім|дев[’'ʼ]ять|десять|штук[аи]?|жмен[яіь]|половина|пів)(?!\p{L})|^пів(?:цибул|огір|качан)/iu.test(name);
}
function containsInstruction(name:string) {
  return /\b(?:diced?|slice[ds]?|chop(?:ped)?|cut|saut[eé]|fry|boil|braise|cook|season|marinate|simmer|roast|steam)(?!\p{L})|нарізат|подрібнит|смажит|приготуват|тушкуват|відварит|маринуват/iu.test(name);
}

/** Only published/saved, explicit tasks. Do not infer instructions from the partner text or original quantities. */
export function prepHandoff(input:PrepInputs, planId:string, tasks:PrepTask[], date:string,mealType:MealType,lang:Lang) {
  if (!validatePrepTasks(tasks,input,planId))return [];
  const ordered=tasks.filter(task=>task.owner==='helper').sort((a,b)=>
    prepTimings.indexOf(a.timing!)-prepTimings.indexOf(b.timing!)||
    a.mealIndex-b.mealIndex||a.componentIndex-b.componentIndex);
  return ordered.flatMap(task=>{
    const meal=input.menuPlans[planId]!.meals[task.mealIndex]!;
    if(meal.date!==date||meal.mealType!==mealType)return [];
    const dishName=input.dishes[task.dishRef]!.name;
    const itemName=input.ingredients[task.ingredientRef]!.name;
    const tag=classifyKitchenIngredient(itemName);
    const dish=pick(dishName,lang);
    // A catalog noun is sufficient at handoff. The recipe retains the longer original description.
    const name=pick(tag.term ? classifyKitchenIngredient(tag.term).name : tag.name,lang);
    const translated=pick(itemName,lang);
    const localTag=classifyKitchenIngredient({[lang]:translated});
    const conflicting=!!(tag.term && localTag.term && tag.term!==localTag.term);
    const component=input.dishes[task.dishRef]!.components![task.componentIndex]!;
    const identity='canonicalIngredientId' in component?component.canonicalIngredientId:'';
    const amount=assignedAmount(task,lang),instruction=prepInstruction(task,lang),time=recordValue(task.timing,lang)!;
    const key=['cut',planId,date,mealType,task.mealIndex,task.componentIndex,task.dishRef,task.ingredientRef,
      tag.term,identity,task.quantity!.value,task.quantity!.unit,task.action,task.timing,task.form,task.sizeMm].join('|');
    const checkDescription=translated.trim().toLowerCase()!==name.trim().toLowerCase();
    const incomplete=wrongLanguage(dishName,lang)||wrongLanguage(itemName,lang)||conflicting||
      (checkDescription && ((!tag.amount && embeddedAmount(translated)) || (!tag.prep && containsInstruction(translated))));
    const text=incomplete?'':[dish,name,amount,instruction,time,handoffText(lang)].join(' · ');
    return [{key,dish,name,amount,instruction,time,text,incomplete,task}];
  });
}
