/** One confirmed task addresses an occurrence, never an ingredient search result. */
import type { AnyDish, AnyIngredient, I18nString, PrepAction, PrepTask, PrepTiming, PrepUnit } from './types.js';
import type { TeamMealInputs } from './team-meals.js';
import { classifyKitchenIngredient } from './kitchen-catalog.js';

type Component = NonNullable<AnyDish['components']>[number];
export type PrepInputs = Pick<TeamMealInputs, 'menuPlans' | 'dishes' | 'ingredients'>;
export const prepActions = ["whole","wash-whole","peel-whole","slice","shred","strips","dice","chunks","large-chunks","peel-large","skin-chunks","segments","skin-segments","mince","split","split-deseed","slit","roll-cut","peel-slice","peel-dice","peel-shred","florets","against-grain","along-grain"] as const satisfies readonly PrepAction[];
export const prepTimings: readonly PrepTiming[] = ['day-before', 'morning', 'before-service'];
export const prepUnits: readonly PrepUnit[] = ['g','kg','pcs','pack'];
export const prepActionHasSize = (a: PrepAction) => !['whole','wash-whole','peel-whole','split','split-deseed','slit','mince'].includes(a);

/** Keep meat-only instructions out of the vegetable picker (and vice versa). */
export function prepActionsFor(group: string | undefined): readonly PrepAction[] {
  const meat=group==='meat'||group==='poultry';
  return prepActions.filter(a=>{
    if(['slit','against-grain','along-grain'].includes(a))return meat;
    if(a==='florets'||a==='split-deseed'||a==='roll-cut'||a.startsWith('peel-'))return group==='vegetables';
    if(a==='wash-whole')return !meat;
    return true;
  });
}

const cookingStage=/(?:煮|蒸|煲|炖|炸|烤|炒|焯|汆|卤|焖|煎|烧|煨|烹|烙|腌|熏|烫|熟|捞出|出锅|出餐|放凉|晾凉|冷却|下锅|入锅)/;
function keepWithChef(raw:string) {
  const firstCut=raw.search(/切|改刀|剁|划开|分[片段块]/);
  // A later cooking verb does not make an earlier request to cut invalid.
  const before=firstCut<0?'':raw.slice(0,firstCut);
  const wait=/(?:切[片段丁块丝条开末]?|改刀|剁|划开)(?:之?前|(?:请|需|要)?等)/.exec(raw);
  const whole=/整(?:片|扇|块|个|颗|只|条|件)(?:放)?(?:入锅|下锅|煮|蒸|炖|烤|煲|煎|焖|卤|炸|煨)/;
  return cookingStage.test(before) || (!!wait && cookingStage.test(raw.slice(wait.index+wait[0].length))) ||
    whole.test(raw) || /(?:暂不|不要|不能|不用|不许|不宜|不需|无需|不必|禁止|不可|勿|别|不)(?:提前|先|再)?(?:切|改刀|剁|划开)/.test(raw);
}

/** Recipes can be authored in any one of the three languages. A later cut is never a raw prep task. */
function holdForCooking(note?: I18nString) {
  if(!note)return false;
  // Display packs can add en/uk only to an existing Chinese source. They cannot
  // change eligibility between the writer, publisher and a localized reader.
  if(note.zh?.trim())return keepWithChef(note.zh);
  const en=note.en?.toLowerCase()??'',uk=note.uk?.toLowerCase()??'';
  const enCut=en.search(/\b(?:cut|slice|chop|dice|carve|shred|mince)\b/);
  const ukCut=uk.search(/наріз|розріз|поріз|різат|подріб|посікти/);
  if(enCut>=0 && /\b(?:cook|boil|brais|roast|steam|fr[yi]|simmer|grill|stew|sear|bake|blanch|poach|marinat)\w*\b/.test(en.slice(0,enCut)))return true;
  if(ukCut>=0 && /варит|готув|тушку|запік|запек|смаж|маринув|припуст|бланшув/.test(uk.slice(0,ukCut)))return true;
  if(/\b(?:do not|don['’]t|never)\s+(?:pre[- ]?)?(?:cut|slice|chop|dice)|\b(?:cut|slice|dice|chop|carve)\b[^.]{0,35}\b(?:after|once|when cooked)|\b(?:cook|boil|braise|roast|steam|keep|fry|simmer)\b[^.]{0,24}\bwhole\b/.test(en))return true;
  return /не\s+(?:наріз|розріз|різ|подріб)|(?:наріз|розріз|різат|подріб)[^.]{0,35}(?:після|коли|по готовності)|(?:варит|готув|тушку|запік)[^.]{0,30}ціл|(?:після|коли|зварити|запекти|відварити)[^.]{0,36}(?:наріз|розріз|подріб)/.test(uk);
}

const ref = (x: unknown): x is string => typeof x==='string' && /^[a-z][a-z0-9-]*$/.test(x);
const index = (x: unknown): x is number => typeof x==='number' && Number.isSafeInteger(x) && x>=0;
const object = (x: unknown): x is Record<string,unknown> => !!x && typeof x==='object' && !Array.isArray(x);
const has = (x: object, keys: string[]) => Object.keys(x).every(k=>keys.includes(k));
const decimal = (x: unknown, min: number, max: number): x is number =>
  typeof x==='number' && x>=min && x<=max && Number(x.toFixed(3))===x;

export function isPrepTask(value: unknown): value is PrepTask {
  if (!object(value) || !index(value.mealIndex) || !index(value.componentIndex) ||
      !ref(value.dishRef) || !ref(value.ingredientRef)) return false;
  const keys=['owner','mealIndex','componentIndex','dishRef','ingredientRef'];
  if (value.owner==='chef'||value.owner==='ask') return has(value,keys);
  if (value.owner!=='helper'||!has(value,[...keys,'quantity','action','timing','sizeMm','form'])) return false;
  const {quantity,action,timing,sizeMm,form}=value;
  return object(quantity) && has(quantity,['value','unit']) && prepUnits.includes(quantity.unit as PrepUnit) &&
    decimal(quantity.value,0.001,1000000) && prepActions.includes(action as PrepAction) &&
    prepTimings.includes(timing as PrepTiming) && (form===undefined||form==='fresh'||form==='dried') &&
    (sizeMm===undefined || (decimal(sizeMm,0.1,1000) && prepActionHasSize(action as PrepAction)));
}

export const prepAddress = (task: Pick<PrepTask,'mealIndex'|'componentIndex'>) =>
  task.mealIndex + '/' + task.componentIndex;

/** The chef sees a suggestion only. Recipe text never creates a dispatch or a quantity. */
export function kitchenCandidate(component: Component, ingredient: AnyIngredient, source?:{dish:AnyDish;componentIndex:number}) {
  const classification=classifyKitchenIngredient(ingredient.name);
  const id=classification.subcategory?.id;
  const role=('role' in component && component.role)||ingredient.role;
  const original='originalPreparation' in component?component.originalPreparation:undefined;
  const prep=original?.zh??'';
  // A category hint (“mushroom A and B”) does not identify one mushroom to prepare.
  const needsForm=id==='mushrooms' && !!classification.term;
  // A request to cut later is not a request to cut now. Keep contradictory identities with the chef.
  const later=holdForCooking(original)||holdForCooking(component.prep?.note);
  const ambiguous=/(?:待核|疑似|未命名|不明|示范为|画面[为似]|或|[/／])/.test(ingredient.name.zh??'');
  const identityPending=!!(source && 'unknowns' in source.dish &&
    source.dish.unknowns?.some(item=>item.kind==='identity' && item.componentIndex===source.componentIndex) &&
    !('canonicalIngredientId' in component && component.canonicalIngredientId));
  const uncertain=ambiguous||later||identityPending;
  // Unknown sauce bases remain the chef's responsibility even when the old snapshot lacks a role.
  // This decides who must clarify them, not whether the liquid is water or the powder is starch.
  const chefUse=classification.group?.id==='liquids' ||
    /^(?:汤液|拍肉用粉|打芡用料|勾芡用料)(?:[（(]|$)|用食用油$/.test(ingredient.name.zh??'');
  const seasoning=role==='seasoning' || classification.defaultOwner==='chef' || id==='fruit' || chefUse;
  const eligible=!uncertain&&!seasoning&&(classification.defaultOwner==='helper'||needsForm);
  const suggested=eligible ? suggestPrepAction(prep) : undefined;
  const cut=suggested&&prepActionsFor(classification.group?.id).includes(suggested)?suggested:undefined;
  const owner = chefUse ? 'chef' : uncertain ? 'ask' : seasoning ? 'chef' : eligible&&cut ? 'helper' : 'ask';
  return {classification, eligible, owner, cut, needsForm, later, ambiguous, identityPending} as const;
}

/** Conservative source vocabulary. Alternatives, negation and post-cooking cuts are intentionally left blank. */
export function suggestPrepAction(raw: string): PrepAction | undefined {
  if(keepWithChef(raw)||/(?:不|勿|别|禁止|无需|免|毋须|切忌)/.test(raw))return;
  raw=raw.split(/(?:加入锅|放入锅|下锅|入锅)/,1)[0]??'';
  if (!raw || /[或／/]|可选|二选|改成|[均皆都]可|切[片段丁块丝条]、[片段丁块丝条]/.test(raw)) {
    return /肉.{0,3}划开[／/]展开/.test(raw) && !/不|勿|或/.test(raw) ? 'slit':undefined;
  }
  const options: [RegExp,PrepAction][] = [
    [/切开.{0,3}去籽/,'split-deseed'], [/去皮.{0,3}(?:切)?大块/,'peel-large'],
    [/带皮(?:切)?块/,'skin-chunks'], [/去皮.{0,3}切片/,'peel-slice'], [/去皮.{0,3}切丁/,'peel-dice'], [/去皮.{0,3}切丝/,'peel-shred'],
    [/切丝/,'shred'], [/切丁/,'dice'], [/切片/,'slice'], [/切条/,'strips'],
    [/切大块/,'large-chunks'], [/切块/,'chunks'], [/切段/,'segments'], [/切开/,'split'], [/切末/,'mince'],
  ];
  if ((raw.match(/切/g)??[]).length>1) return;
  const action=options.find(([pattern])=>pattern.test(raw))?.[1];
  // “整个洋葱切丝” specifies how much onion to shred, not a request to leave it whole.
  if(action || /切|改刀|划开|剁/.test(raw))return action;
  if(/去皮.{0,3}整[个颗]/.test(raw))return 'peel-whole';
  if(/整[颗朵个]/.test(raw))return 'whole';
}

/** Shared by the private writer, same-revision publisher and read-only helper sheet. */
export function validatePrepTasks(value: unknown, input: PrepInputs, planId: string): value is PrepTask[] {
  if(!Array.isArray(value)||value.length>500||!Object.hasOwn(input.menuPlans,planId)) return false;
  const plan=input.menuPlans[planId];
  const seen=new Set<string>();
  for(const task of value) {
    if(!isPrepTask(task)||seen.has(prepAddress(task)))return false;
    seen.add(prepAddress(task));
    const meal=plan?.meals[task.mealIndex];
    if(meal?.dishRef!==task.dishRef || !Object.hasOwn(input.dishes,task.dishRef)||
      !Object.hasOwn(input.ingredients,task.ingredientRef))return false;
    const dish=input.dishes[task.dishRef];
    const component=dish?.components?.[task.componentIndex];
    const ingredient=input.ingredients[task.ingredientRef];
    if(!component||component.ingredientRef!==task.ingredientRef||!ingredient)return false;
    if(task.owner==='helper'){
      const candidate=kitchenCandidate(component,ingredient,{dish,componentIndex:task.componentIndex});
      if(!candidate.eligible || candidate.needsForm!==(task.form!==undefined) ||
        !task.action || !prepActionsFor(candidate.classification.group?.id).includes(task.action))return false;
    }
  }
  return true;
}
