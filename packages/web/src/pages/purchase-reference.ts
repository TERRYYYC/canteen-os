/**
 * The reference entry of the purchase page (ADR-0013 §4): the chef's words for one saved list, the preview the
 * service judges, and the confirm that follows it. Page memory only. The words are never stored, logged or
 * copied; a reference reaches the list only through the service's confirm, row by row.
 */
import type { I18nString, Quantity, ReferenceChange, ReferenceTemplate, ReferenceUse, ShoppingBasis, TeamMealsProjection } from '@canteenos/core';
import type { ShoppingReferenceConfirm, ShoppingReferencePreviewResult } from '../api/team-meals';
import { ApiError } from '../api/types';
import { apiMessage } from '../admin/kit';
import { displayDate } from '../display-date';
import { h, replace } from '../dom';
import { pick, type Lang } from '../i18n';
import { markContent } from './content-language';
import { displayQuantity, unitName } from './quantity-text';
import { action } from './team-ui';
import { clearReferenceLabel, referenceLabel, referenceText } from './purchase-reference-words';

const words={
 panel:['口述或填写本次参考量','Dictate or type this list’s reference','Продиктуйте або введіть довідкове значення списку'],
 hint:['只改这份清单里这一行的参考量；原方、备料、预计采购和购买状态都不变。原话只用于这一次预览，不会被保存。',
  'Changes only this row’s reference in this list; the original recipe, prep, purchase estimate and status stay as they are. Your words are used for this preview only and are not saved.',
  'Змінює лише довідкове значення цього рядка в цьому списку; рецепт, підготовку, обсяг закупівлі й стан не змінено. Ваші слова використовуються лише для цього перегляду та не зберігаються.'],
 transcript:['照着说：日期、餐次、菜和食材，这次参考多少','Say the date, meal, dish and ingredient, and the amount for this time','Назвіть дату, прийом їжі, страву й інгредієнт та кількість на цей раз'],
 preview:['预览','Preview','Переглянути'],cancel:['取消','Cancel','Скасувати'],retry:['重试','Retry','Повторити'],
 manual:['直接填写一行','Type one row','Ввести один рядок'],whichRow:['哪一行','Which row','Який рядок'],
 value:['本次参考数值','Reference value','Довідкове значення'],unit:['单位','Unit','Одиниця'],what:['操作','Action','Дія'],
 set:['设为','Set to','Встановити'],clear:['清除','Clear','Прибрати'],addFill:['加入预览','Add to preview','Додати до перегляду'],
 removeFill:['不填这一行','Remove','Прибрати'],fills:['手填的行','Typed rows','Введені рядки'],
 check:['核对预览','Check the preview','Перевірте перегляд'],
 noPreview:['还没有预览。先说或填，再点预览。','No preview yet. Say or type, then preview.','Перегляду ще немає. Скажіть або введіть, потім перегляньте.'],
 nothing:['没有要改的行。','No row would change.','Жоден рядок не зміниться.'],
 willSave:['将保存这些行：','Will save these rows: ','Буде збережено рядки: '],
 blocked:['还有要补的或要改的，确认暂不可用。','Some rows still need an answer; confirm is unavailable.','Деякі рядки ще потребують відповіді; підтвердження недоступне.'],
 typeInstead:['改用手填','Type this row instead','Ввести цей рядок'],accept:['按建议填写','Use the suggested amount','Використати запропоновану кількість'],
 suggestion:['建议','Suggested','Пропозиція'],was:['原为','was','було'],
 replayed:['这次请求之前已经保存过，没有重复写入。','This request was already saved; nothing was written twice.','Цей запит уже було збережено; повторно нічого не записано.'],
 unknown:['结果还不确定。重试会沿用同一个请求编号，不会重复保存。','The result is not known yet. A retry keeps the same request ID and cannot save twice.','Результат ще невідомий. Повторний запит збереже той самий ідентифікатор і не збереже двічі.'],
 saveFirst:['清单有未保存的修改；先保存清单，再确认参考量。','The list has unsaved changes. Save the list before confirming references.','У списку є незбережені зміни. Збережіть список, а потім підтверджуйте значення.'],
 resolveFirst:['上一次确认还没有结果。先重试那一次；它保存了，这份预览要重新预览才能确认。','The last confirm has no answer yet. Retry that one first; once it is saved, preview this again before confirming it.','Попереднє підтвердження ще без відповіді. Спершу повторіть його; коли воно збережеться, зробіть цей перегляд ще раз, перш ніж підтверджувати.'],
 scopeChanged:['清单保存时改了范围。之前手填的行和选的同名行是按原来的清单填的，已经清掉；请重新填写或重新选择。','The list was saved with another scope. The rows typed and the rows chosen before were for the list as it was, and are cleared. Type or choose them again.','Список збережено з іншою областю. Введені та вибрані раніше рядки були для списку таким, яким він був; їх очищено. Введіть або виберіть їх знову.'],
 // The input has changed under a preview, or the page could not read back what the service saved.
 stale:['输入改过了，这份预览对应的是之前的输入。请重新预览。','The input changed; this preview is of what was there before. Preview again.','Вхідні дані змінилися; цей перегляд показує те, що було раніше. Перегляньте ще раз.'],
 noRow:['没有说是哪一行','No row was named','Не вказано, який рядок'],
 anotherRow:['另选一行','Choose another row','Обрати інший рядок'],
 notReread:['已保存，但页面没能重新读取清单。读回之前不能再确认；请重新读取。','Saved, but this page could not read the list back. Nothing more is confirmed until it is read; read it again.','Збережено, але сторінка не змогла повторно прочитати список. Нічого більше не підтверджується, доки він не буде прочитаний; прочитайте його знову.'],
 notRereadOlder:['清单在别处改过，页面没能重新读取。读回之前不能再确认；请重新读取。','The list was changed elsewhere and this page could not read it again. Nothing more is confirmed until it is read; read it again.','Список було змінено в іншому місці, а ця сторінка не змогла прочитати його знову. Нічого більше не підтверджується, доки він не буде прочитаний; прочитайте його знову.'],
 reread:['重新读取清单','Read the list again','Прочитати список знову'],
 notSaved:['还没有保存这份清单；先保存清单，再口述或填写参考量。','This list is not saved yet. Save it before dictating or typing references.','Список ще не збережено. Збережіть його, а потім диктуйте або вводьте значення.'],
 manualInvalid:['手填要选一行；设为时要填正数和单位。','Choose a row; to set a value, give a positive number and a unit.','Виберіть рядок; щоб встановити значення, дайте додатне число й одиницю.'],
 clearedTitle:['范围或资料版本已变，这些行的本次参考量不再沿用，请重新口述或填写：','The scope or source revision changed, so these references are not carried over. Dictate or type them again:','Діапазон або версія джерела змінилися, тому ці значення не переносяться. Продиктуйте або введіть їх ще раз:'],
 wholeRow:['按整行采用','Use for the whole row','Для всього рядка'],wholeRowClear:['按整行清除','Clear the whole row','Прибрати для всього рядка'],
 from:['这一行来自','This row comes from','Цей рядок походить з'],named:['说到的','named','названо'],unnamed:['没说到','not named','не названо'],
 // A row merged across meals, spoken for one of them: it is never split, so the cook takes it whole or dictates on a narrower list.
 narrower:['参考量不分摊。确认就用于整行；只改其中一餐，请换一份范围更窄的已存清单再口述。','A reference is never split. Confirm to use it for the whole row; to change one meal only, dictate again on a saved list that covers just that meal.','Довідкове значення не ділиться. Підтвердьте для всього рядка; щоб змінити лише один прийом, продиктуйте на збереженому списку лише з цим прийомом.'],
 // A date or a meal the row is not used for: the words are what needs correcting, and taking the row whole is no answer.
 offMeal:['参考量不分摊。核对日期或餐次后再说一次：这一行只用于上面这些餐次。','A reference is never split. Check the date or meal and say it again: this row is used only for the meals above.','Довідкове значення не ділиться. Перевірте дату або прийом їжі та скажіть ще раз: цей рядок використовується лише для прийомів вище.'],

} as const;

export type Word=keyof typeof words;
const say=(lang:Lang,key:Word):string=>words[key][lang==='zh'?0:lang==='en'?1:2];
export const referencePanelTitle=(lang:Lang):string=>say(lang,'panel');
export const referencesClearedTitle=(lang:Lang):string=>say(lang,'clearedTitle');
/** 中文直接接数量，英文和乌文留冒号：照各语言的习惯读。 */
const rows=(count:number,lang:Lang):string=>lang==='zh'?`${count} 行`:lang==='en'?`${count} row${count===1?'':'s'}`:`${count}`;
const confirmLabel=(count:number,lang:Lang):string=>lang==='zh'?`确认保存 ${count} 行`:lang==='en'?`Confirm ${count} row${count===1?'':'s'}`:`Підтвердити: ${count}`;
const savedText=(count:number,lang:Lang):string=>lang==='zh'?`已保存 ${count} 行本次参考量。`
  :lang==='en'?`Saved this list’s reference on ${count} row${count===1?'':'s'}.`:`Збережено довідкове значення: ${count} рядк${count===1?'ів':'и'}.`;

/** Why a requested change is not ready to save, in the cook's words. */
const reasons:Record<string,readonly[string,string,string]>={
 'ambiguous-row':['清单里有两行都叫这个名字，选是哪一行','Two rows share this name; choose which one','Два рядки мають цю назву; виберіть, який саме'],
 'unknown-ingredient':['清单里没有这一项','This list has no such row','У цьому списку немає такої позиції'],
 'missing-unit':['缺单位','Unit missing','Не вказано одиницю'],
 'unit-unconfirmed':['这个单位要换算：确认建议值，或改用手填','This unit needs converting: confirm the suggestion, or type the row','Цю одиницю треба перерахувати: підтвердьте пропозицію або введіть рядок'],
 'scope-mismatch':['说的日期或餐次不在这份清单里','The date or meal is not in this list','Дата або прийом їжі відсутні в цьому списку'],
 'ambiguous-day':['清单里有不止一个这一天，没说是哪一天','This day of the week falls on more than one date in this list, and the date was not said','Цей день тижня припадає на кілька дат у цьому списку, а дату не названо'],
 'row-scope-wider':['这一行还用于别的餐次；参考量是整行一个数，不分摊','This row is also used for other meals; a reference is one number for the whole row and is never split','Цей рядок використовується й в інших прийомах; довідкове значення — одне на весь рядок і не ділиться'],
 'duplicate-target':['这一行被说了两次，留一个','This row was given twice; keep one','Цей рядок вказано двічі; залиште один'],
 'ambiguous-amount':['这一句里说了两个数，没说是哪一个；留一个再说，或改用手填','Two amounts were said in one clause and it is not said which one; say one, or type the row','В одному реченні названо дві кількості, і не сказано яку; назвіть одну або введіть рядок'],
 'unclear-request':['这一句里既说了「不」或「别」，又说了要怎么改，没听懂是哪一件；请再说一次，或改用手填','This sentence says both "not" and how to change the row, and it is not clear which was meant; say it again, or type the row','У цьому реченні сказано і «ні», і як змінити значення, і незрозуміло, що саме; скажіть ще раз або введіть рядок'],
 'invalid-quantity':['这个数不能保存（负数、百分比，或没有数字）','This amount cannot be saved (negative, a percentage, or no number)','Цю кількість не можна зберегти (від’ємна, відсоток або без числа)'],
 'vague-amount':['「适量」不是确定数值，不作保存','“To taste” is not a definite amount and is not saved','«За смаком» — не точна кількість, не зберігається'],
};
const reasonText=(code:string,lang:Lang):string=>reasons[code]?.[lang==='zh'?0:lang==='en'?1:2]??code;
/** What was said that is not a change to a reference. */
const notes:Record<string,readonly[string,string,string]>={
 keep:['这一项保持不改','Left unchanged','Без змін'],
 cancel:['已取消未确认的修改','Unconfirmed changes cancelled','Непідтверджені зміни скасовано'],
 unchanged:['和已保存的值相同','Same as the saved value','Так само, як збережене значення'],
 'recipe-quantity':['每份净料是菜谱用量，不是本次参考量','Per-serving nets are recipe quantities, not this reference','Кількість на порцію — це рецепт, а не це довідкове значення'],
 'original-recipe':['原方用量没有被改动','The original recipe amount is not changed','Початкову кількість рецепта не змінено'],
 'purchase-status':['购买状态要在这里另外点选，没有自动打勾','Set the purchase status here separately; nothing was ticked','Стан закупівлі встановлюється окремо; нічого не позначено'],
 'missing-target':['说了数值，但没说是哪一行','An amount was given, but no row was named','Кількість названо, але рядок не вказано'],
};
const noteText=(code:string,lang:Lang):string=>notes[code]?.[lang==='zh'?0:lang==='en'?1:2]??code;
/** An aside in a label: full-width brackets read as Chinese, so only Chinese gets them. */
const bracket=(lang:Lang,text:string):string=>lang==='zh'?`（${text}）`:` (${text})`;
/** The days of the week as they are said after "every", in each language; Sunday first. */
const DAY_NAMES:Record<Lang,readonly string[]>={zh:['周日','周一','周二','周三','周四','周五','周六'],
 en:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'],uk:['неділі','понеділка','вівторка','середи','четверга','п’ятниці','суботи']};
/**
 * The way out of a weekday the list has more than once, said without a date: which of them was meant is the cook's to
 * say, by the date; or the row is taken on every one of those days by saying so. The day is the one that was said
 * ("every Wednesday" for two Wednesdays); where the row does not stand on days of one weekday, the words stay general.
 */
function askDayText(dates:readonly string[],lang:Lang):string{
 const days=new Set(dates.map(date=>new Date(`${date}T00:00:00Z`).getUTCDay())),one=days.size===1?[...days][0]!:undefined;
 const every=one===undefined?{zh:'「每个」加上星期几',en:'“every” and the day of the week',uk:'«кожен» і день тижня'}
  :{zh:`「每个${DAY_NAMES.zh[one]}」`,en:`“every ${DAY_NAMES.en[one]}”`,uk:`«кожної ${DAY_NAMES.uk[one]}»`};
 return lang==='zh'?`参考量不分摊。请说清楚是哪一天的日期再预览；这几天的同一行都要改，就说${every.zh}。`
  :lang==='en'?`A reference is never split. Say which date and preview again; to change this row on every one of those days, say ${every.en}.`
  :`Довідкове значення не ділиться. Назвіть дату й перегляньте ще раз; щоб змінити цей рядок усі ці дні, скажіть ${every.uk}.`;
}
const mealName=(meal: string,lang:Lang):string=>({breakfast:['早餐','Breakfast','Сніданок'],lunch:['午餐','Lunch','Обід'],dinner:['晚餐','Dinner','Вечеря']} as Record<string,readonly[string,string,string]>)[meal]?.[lang==='zh'?0:lang==='en'?1:2]??meal;

export interface ReferenceFill{operation:'set'|'clear';quantity?:Quantity}
/** A row the cook picked for a name that several rows share: its number on the sheet, and the row itself. */
export interface ReferencePick{row:number;ingredientRef:string}
/** The typed row form as the cook is filling it. */
export interface ReferenceManual{row:string;value:string;unit:string;operation:'set'|'clear'}
export interface ReferencePanelState{
 /** The cook's words for this draft. Page memory only: never stored, logged or copied. */
 transcript:string;
 /** Typed rows of this draft, by list row. */
 fills:Map<string,ReferenceFill>;
 /** For a name that several rows share, the row the cook picked, by the name as it was heard. */
 picks:Record<string,ReferencePick>;
 /**
  * The scope of the list as the sheet was cut on which the typed rows and the chosen rows were given. They are the
  * cook's answer about those rows; on a list saved with another scope they are not an answer at all. null: there are none.
  */
 answeredOn:string|null;
 /** Typed rows or chosen rows were dropped because the list was saved with another scope. Said until the cook answers again. */
 scopeChanged:boolean;
 manual:ReferenceManual;
 /** Whether the cook has the typed form open. Every paint rebuilds the form this way. */
 manualOpen:boolean;
 /** The sheet the service last cut for this draft. */
 template:ReferenceTemplate|null;
 /** The draft as it stands, counted: one more for every change to the words or to the typed rows. */
 revision:number;
 preview:ShoppingReferencePreviewResult|null;
 /** The revision of the draft this preview was asked for. It answers that draft and no other. */
 previewOf:number|null;
 /** One ID per confirmed content. A retry after a lost answer keeps it, so nothing is saved twice. */
 requestId:string|null;
 /** The confirm that was sent and is not answered for good, exactly as it went. It is the draft's no longer. */
 pending:ReferencePendingConfirm|null;
 /** The typed row as it stands cannot join the draft. */
 invalid:boolean;
 /** Why the last confirm was refused. While a request that was sent has no answer, it is `REFERENCE_OUTCOME_UNKNOWN`. */
 error:unknown;
 /**
  * Why the last preview was refused. A preview is the draft's, and a request already sent is not: whatever the preview
  * answered since, it settles nothing of that request, whose own refusal stays in `error` until its retry.
  */
 previewError:unknown;
 saved:{count:number;replayed:boolean}|null;
 /** The service saved the request, but this page could not read the list back. Nothing more is confirmed until it is. */
 unread:{count:number;replayed:boolean}|null;
 /** A confirm of this list was refused because the service holds a newer saved list, and the list was not read again: no page held this list when the refusal came, or the reading back of it failed. The next page of this list reads it itself, or a page of it shown says so and offers to; nothing more is confirmed until it has. */
 older:boolean;
}
/** A confirm on its way or unanswered, with the revision of the draft it was cut from. */
export interface ReferencePendingConfirm{confirm:ShoppingReferenceConfirm;revision:number}
export const createReferencePanelState=():ReferencePanelState=>({transcript:'',fills:new Map(),picks:{},answeredOn:null,scopeChanged:false,manual:{row:'',value:'',unit:'',operation:'set'},template:null,revision:0,preview:null,previewOf:null,requestId:null,pending:null,invalid:false,error:null,previewError:null,saved:null,unread:null,older:false,manualOpen:false});
/** The scope of a list as its sheet states it: the revision and the slots, whatever order the slots are written in. */
export const referenceScope=(basis:ShoppingBasis):string=>JSON.stringify([basis.sourceRevision,[...basis.selection].map(slot=>`${slot.menuPlanRef}|${slot.date}|${slot.mealType}`).sort()]);

/**
 * This list's rows named as the purchase table names them, in the reader's language (ADR-0013 §3; Astra's review of 7fc818b,
 * P2): from the page's own projection of the list's basis, which is what the table reads. The service cuts its sheet and its
 * preview in the recorded Chinese. Those names stay the keys of the cook's choices; they are shown, marked, only where no name
 * of this basis answers. Display only: nothing here is sent or saved.
 */
export interface ReferenceNames {
 /** The basis these names belong to, as `referenceScope` states it. They name nothing on a sheet cut from another. */
 readonly scope:string;
 /** A row's ingredient and the dishes it comes from, as the table shows them. */
 row(ingredientRef:string):{label:string;dishes:string[]}|undefined;
 /** The dish of the place of a row that `use` describes: that date and meal, and a dish recorded under that name. */
 use(ingredientRef:string,use:ReferenceUse):string|undefined;
}
const own=<T>(map:Record<string,T>,id:string):T|undefined=>Object.hasOwn(map,id)?map[id]:undefined;
/** A name as the service writes it on a sheet. */
const recorded=(name:I18nString|undefined):string=>(name?.zh??name?.en??name?.uk??'').trim();
export function referenceNames(basis:ShoppingBasis,projection:TeamMealsProjection,lang:Lang):ReferenceNames{
 const items=new Map(projection.collection.items.map(item=>[item.ingredientRef,item]));
 const dish=(ref:string)=>pick(own(projection.dishes,ref)?.name,lang);
 return {
  scope:referenceScope(basis),
  row(ingredientRef){
   const item=items.get(ingredientRef);
   // The record the table reads for a row: its first snapshot, or the row itself.
   const label=item?pick(own(projection.ingredients,item.snapshotRefs?.[0]??item.ingredientRef)?.name,lang):'';
   return item&&label?{label,dishes:[...new Set(item.sources.map(source=>dish(source.dishRef)).filter(Boolean))]}:undefined;
  },
  use(ingredientRef,use){
   // A place is found by what the service says of it, never by its position: the service and this page may list a row's
   // sources in another order. Two dishes recorded under one name in one meal and named apart here leave it unsaid which one.
   const found=new Set((items.get(ingredientRef)?.sources??[]).filter(source=>source.date===use.date&&source.mealType===use.mealType
    &&recorded(own(projection.dishes,source.dishRef)?.name)===use.dish).map(source=>dish(source.dishRef)));
   return found.size===1?[...found][0]||undefined:undefined;
  },
 };
}
/** The names of this basis, or none when they belong to another. */
const namesOf=(names:ReferenceNames|undefined,basis:ShoppingBasis|undefined)=>names&&basis&&names.scope===referenceScope(basis)?names:undefined;
interface RowName{label:string;dishes:string[]}
/** A row as the table names it while the names describe this basis; as the service recorded it otherwise. */
const rowName=(names:ReferenceNames|undefined,ref:string,label:string,dish:string):RowName=>(ref?names?.row(ref):undefined)??{label,dishes:dish?[dish]:[]};
const listSep=(lang:Lang)=>lang==='zh'?'、':', ';
/** A name on the panel. Recorded Chinese on an English or Ukrainian page is marked; the text is never changed. */
const nameNode=(text:string,lang:Lang,tag:'span'|'b'='span')=>markContent(h(tag,{},text),text,lang);
/** A row's dishes, each marked on its own. */
const dishNodes=(dishes:readonly string[],lang:Lang)=>dishes.flatMap((name,index)=>index?[listSep(lang),nameNode(name,lang)]:[nameNode(name,lang)]);
/** What the service is asked about a shared name: for each picked name, the number of its row on the sheet. */
export const referencePicks=(state:ReferencePanelState):Record<string,number>=>Object.fromEntries(Object.entries(state.picks).map(([name,pick])=>[name,pick.row]));
/** An unconfirmed draft that a whole-page update would lose. */
export const referencePending=(state:ReferencePanelState):boolean=>state.transcript.trim()!==''||state.fills.size>0||state.preview!==null||state.pending!==null;
/** Whether the preview shown answers the draft as it stands. One asked for other words or other typed rows confirms nothing. */
export const referenceCurrent=(state:ReferencePanelState):boolean=>state.preview!==null&&state.previewOf===state.revision;
/** The confirm was sent and no answer arrived: only the same request may be sent again. Every other refusal is the service's own. */
export const REFERENCE_OUTCOME_UNKNOWN='reference-outcome-unknown';
const ownRefusal=(error:unknown,code:string):boolean=>error instanceof ApiError&&error.code===code;
export const newReferenceRequestId=():string=>`ref-${crypto.randomUUID()}`;

/** The sheet to send: the service's template with the typed rows in their own three columns. */
export function referenceSheet(state:ReferencePanelState){
  const template=state.template;
  if(!template)return null;
  return {...template,items:template.items.map(item=>{const fill=state.fills.get(item.ingredientRef);return fill?{...item,operation:fill.operation,quantity:fill.quantity??null}:item;})};
}
/** The confirm of a ready preview: only its ready rows, as the service's minimal change, and the ID of this content. Only the preview of the draft as it stands may be confirmed. */
export function referenceConfirm(state:ReferencePanelState):ShoppingReferenceConfirm|null{
  const result=state.preview;
  if(!result||!result.preview.ready||!referenceCurrent(state))return null;
  const {listId,shoppingListVersion,expectedBlobSha,basis}=result.preview;
  const changes:ShoppingReferenceConfirm['changes']=result.preview.changes.filter(change=>change.status==='ready')
    .map(({ingredientRef,snapshotRefs,operation,quantity})=>({ingredientRef,...(snapshotRefs?{snapshotRefs}:{}),operation,...(quantity?{quantity}:{})}));
  return changes.length?{listId,shoppingListVersion,expectedBlobSha,basis,requestId:state.requestId??newReferenceRequestId(),previewDigest:result.previewDigest,changes}:null;
}
/** What a first confirm sends: the preview's rows, with the revision of the draft they answer. */
export function referencePendingConfirm(state:ReferencePanelState):ReferencePendingConfirm|null{
  const confirm=referenceConfirm(state);
  return confirm?{confirm,revision:state.revision}:null;
}

const UNITS=['g','kg','ml','l','pcs','pack','tbsp','tsp','pinch'] as const;
/** The typed row as the cook left it, ready to join the draft or not. */
export function typedFill(state:ReferencePanelState):ReferenceFill|null{
  const {row,value,unit,operation}=state.manual;
  if(!state.template?.items.some(item=>item.ingredientRef===row))return null;
  if(operation==='clear')return {operation:'clear'};
  const number=Number(value.trim());
  if(!value.trim()||!Number.isFinite(number)||number<=0||!(UNITS as readonly string[]).includes(unit))return null;
  return {operation:'set',quantity:{value:number,unit:unit as Quantity['unit']}};
}

export interface ReferencePanelOptions{
 lang:Lang;state:ReferencePanelState;busy:boolean;
 /** A clean, saved, idle list: the only state in which a reference may be confirmed. */
 canConfirm:boolean;
 /** The list has been saved at least once. */
 saved:boolean;
 onTranscript(text:string):void;onManual(patch:Partial<ReferenceManual>):void;
 onPreview():void;onConfirm():void;onCancel():void;onRetry():void;
 /** The saved list is read again after a confirm this page could not read back. */
 onReread():void;
 /** The cook opened or closed the typed form. It is only recorded: the form is rebuilt open on the next paint. */
 onManualOpen(open:boolean):void;
 /** The typed row as it stands cannot join the draft. */
 onTypedInvalid():void;
 /** A typed row joins the draft; null takes it out again. */
 onFill(ingredientRef:string,fill:ReferenceFill|null):void;
 /** The cook picks, for a name that several rows share, which row was meant; null takes the choice back. */
 onPick(name:string,row:number|null,ingredientRef?:string):void;
 /** The rows picked so far, by the name they were picked for. */
 picks:Record<string,ReferencePick>;
 /** The purchase table's names of this list's rows, for the basis the page holds. Without them, rows read as recorded. */
 names?:ReferenceNames;
}
/** The panel of one saved list. Every control is rebuilt on each paint from `state`; nothing else is kept. */
export function renderReferencePanel(options:ReferencePanelOptions):HTMLElement{
 const {lang,state,busy,canConfirm,saved}=options,t=(key:Word)=>say(lang,key),preview=state.preview?.preview??null;
 // Rows are named as the table names them only on a sheet, or in a preview, of the basis those names describe.
 const sheetNames=namesOf(options.names,state.template?.basis),previewNames=namesOf(options.names,preview?.basis);
 // A preview confirms only while the draft is the one it was asked for.
 const current=referenceCurrent(state),stale=!!preview&&!current;
 const count=preview?preview.changes.filter(change=>change.status==='ready').length:0,ready=current&&preview!.ready;
 // A request that was sent and has no answer keeps its own refusal and its retry: a preview of other words answered since,
 // well or ill, settles nothing of it. Its retry is offered as long as that request is unanswered.
 const unknown=ownRefusal(state.error,REFERENCE_OUTCOME_UNKNOWN);
 const draft=state.transcript!==''||state.fills.size>0||!!preview||!!state.pending;
 const box=h('div',{class:'tm-reference-panel','data-reference-panel':draft?'draft':'idle'});
 box.append(h('p',{class:'muted'},t('hint')));
 // The words live in this box and in `state.transcript`, nowhere else.
 const area=h('textarea',{rows:3,'data-reference-input':'transcript','data-focus':'reference-transcript','aria-label':t('transcript')});area.value=state.transcript;
 area.addEventListener('input',()=>options.onTranscript(area.value));
 box.append(h('label',{class:'tm-field'},h('span',{},t('transcript')),area));
 const button=(label:string,run:()=>void,name:string,primary=false)=>{const node=action(label,run,primary);node.setAttribute('data-reference-action',name);return node;};
 const previewButton=button(t('preview'),options.onPreview,'preview');previewButton.disabled=busy;
 // Nothing is confirmed while the last saved request has not been read back: this page does not hold the list as it is saved.
 // Nor while a request is not answered for good: it alone may be sent again, by its retry. Nor on a preview that was refused.
 const confirm=button(confirmLabel(count,lang),options.onConfirm,'confirm',true);
 confirm.disabled=busy||!canConfirm||!!state.error||!!state.previewError||!!state.unread||!!state.pending||!ready;
 const cancel=button(t('cancel'),options.onCancel,'cancel');cancel.disabled=busy||!draft||!!state.pending;
 box.append(h('div',{class:'tm-purchase-actions'},previewButton,confirm,cancel));
 if(!saved)box.append(h('p',{class:'muted','data-reference-blocked':'unsaved'},t('notSaved')));
 else if(ready&&!canConfirm)box.append(h('p',{class:'muted','data-reference-blocked':'dirty'},t('saveFirst')));
 // A preview of the draft as it stands now is shown beside the request that has no answer; it says why its confirm is closed.
 else if(ready&&unknown)box.append(h('p',{class:'muted','data-reference-blocked':'unresolved'},t('resolveFirst')));
 if(unknown){
  box.append(h('p',{class:'tm-error',role:'alert','data-reference-error':'true'},t('unknown')));
  const retry=button(t('retry'),options.onRetry,'retry');retry.disabled=busy||!canConfirm;box.append(retry);
 }else if(state.error)box.append(h('p',{class:'tm-error',role:'alert','data-reference-error':'true'},apiMessage(state.error,lang)));
 // The refusal of a preview is said on its own: beside the request without an answer, it does not take that request's place.
 if(state.previewError)box.append(h('p',{class:'tm-error',role:'alert','data-reference-error':'true'},apiMessage(state.previewError,lang)));
 if(state.saved)box.append(h('p',{role:'status','data-reference-saved':'true'},savedText(state.saved.count,lang),state.saved.replayed?` ${t('replayed')}`:''));
 // The service saved the last confirm, but this page could not read the list back. The answer stands; the list is read again before anything more is confirmed.
 // So with a list a refusal found older, when the reading back of it is not on its way now: the page shown holds the
 // older one still, and the cook can read it again from here. While the page reads it itself, nothing is said.
 if(state.unread||(state.older&&!busy)){
  box.append(h('p',{role:'status','data-reference-reread':'true'},state.unread?t('notReread'):t('notRereadOlder')));
  const reread=button(t('reread'),options.onReread,'reread');reread.disabled=busy;box.append(reread);
 }

 // The typed row: the three columns of the sheet, for one row.
 const template=state.template,manual=state.manual;
 // Each control names itself, so a repaint can hand focus and caret back to the one in use.
 const row=h('select',{'data-reference-input':'row','data-focus':'reference-row','aria-label':t('whichRow')});
 row.append(h('option',{value:''},template?t('whichRow'):'—'));
 for(const item of template?.items??[]){
  const name=rowName(sheetNames,item.ingredientRef,item.label,item.dish),text=`${item.row}. ${name.label}${name.dishes.length?` · ${name.dishes.join(listSep(lang))}`:''}`;
  // An option holds text only: one that still holds recorded Chinese is marked as a whole.
  row.append(markContent(h('option',{value:item.ingredientRef},text),text,lang));
 }
 row.value=manual.row;
 const value=h('input',{inputmode:'decimal','data-reference-input':'value','data-focus':'reference-value','aria-label':t('value')});value.value=manual.value;
 const unit=h('select',{'data-reference-input':'unit','data-focus':'reference-unit','aria-label':t('unit')});
 unit.append(h('option',{value:''},'—'),...UNITS.map(name=>h('option',{value:name},unitName(name,lang))));unit.value=manual.unit;
 const operation=h('select',{'data-reference-input':'operation','data-focus':'reference-operation','aria-label':t('what')},h('option',{value:'set'},t('set')),h('option',{value:'clear'},t('clear')));
 operation.value=manual.operation;
 // Each control is read when it changes: the repaint has already rebuilt every node by then.
 const bind=(node:HTMLElement,event:'change'|'input',patch:()=>Partial<ReferenceManual>):void=>node.addEventListener(event,()=>options.onManual(patch()));
 bind(row,'change',()=>({row:row.value}));bind(value,'input',()=>({value:value.value}));bind(unit,'change',()=>({unit:unit.value}));bind(operation,'change',()=>({operation:operation.value as 'set'|'clear'}));
 const add=button(t('addFill'),()=>{
  const fill=typedFill(state);
  if(fill)options.onFill(state.manual.row,fill);else options.onTypedInvalid();
 },'fill');
 add.disabled=busy||!template;
 // Every change in the form paints the page again, so the form is built as the cook left it: open or closed.
 const form=h('details',{class:'tm-reference-manual','data-panel':'reference-manual',open:state.manualOpen},h('summary',{},t('manual')),
  h('div',{class:'tm-reference-manual-grid'},
   h('label',{class:'tm-field'},h('span',{},t('whichRow')),row),h('label',{class:'tm-field'},h('span',{},t('value')),value),
   h('label',{class:'tm-field'},h('span',{},t('unit')),unit),h('label',{class:'tm-field'},h('span',{},t('what')),operation)),add);
 // A panel rebuilt open gets a toggle of the browser's own: only record, never start a read from here.
 form.addEventListener('toggle',()=>{if(form.isConnected)options.onManualOpen(form.open);});
 // The click that will toggle it records the cook's intent at once: a paint in between must not close it again.
 form.querySelector('summary')!.addEventListener('click',()=>options.onManualOpen(!form.open));
 if(state.invalid)form.append(h('p',{class:'tm-error',role:'alert','data-reference-error':'true'},t('manualInvalid')));
 box.append(form);
 if(state.fills.size){
  const list=h('ul',{class:'tm-reference-fills'});
  for(const [ref,fill] of state.fills){
   const item=template?.items.find(entry=>entry.ingredientRef===ref);
   const remove=button(t('removeFill'),()=>options.onFill(ref,null),'unfill');remove.setAttribute('data-ref',ref);remove.disabled=busy;
   const label=item?rowName(sheetNames,ref,item.label,item.dish).label:ref;
   list.append(h('li',{'data-reference-fill':ref},nameNode(label,lang),` · ${fill.operation==='clear'?t('clear'):referenceText(fill.quantity!,lang)} `,remove));
  }
  box.append(h('h3',{},t('fills')),list);
 }
 // Typed rows or chosen rows given on a sheet of another scope were dropped when the list was read as saved now.
 if(state.scopeChanged)box.append(h('p',{class:'muted',role:'status','data-reference-blocked':'scope'},t('scopeChanged')));

 // The preview: every requested change with its verdict, and what was said that is not a change.
 const verdict=h('section',{class:'tm-reference-verdict','data-reference-preview':!preview?'empty':stale?'stale':!preview.changes.length?'empty':ready?'ready':'blocked'});
 verdict.append(h('h3',{},t('check')),h('p',{},!preview?t('noPreview'):stale?t('stale'):!preview.changes.length?t('nothing'):ready?t('willSave')+rows(count,lang):t('blocked')));
 if(preview){
  const changes=h('ul',{class:'tm-reference-changes'},...preview.changes.map(change=>changeRow(change,lang,options,busy,previewNames)));  verdict.append(changes);
  if(preview.notes.length)verdict.append(h('ul',{class:'tm-reference-notes'},
   ...preview.notes.map(note=>h('li',{'data-reference-note':note.code},note.quote?`“${note.quote}” · `:'',noteText(note.code,lang)))));
 }
 box.append(verdict);
 return box;
}
type Panel=ReferencePanelOptions;
/** One requested change: what will be saved or what is missing, and the ways to answer it. */
function changeRow(change:ReferenceChange,lang:Lang,options:Panel,busy:boolean,names:ReferenceNames|undefined){
 const t=(key:Word)=>say(lang,key);
 const item=h('li',{'data-reference-change':change.ingredientRef||'unknown','data-status':change.status});
 // A change on a row reads as the table names that row. One that names no row yet keeps the name as it was heard.
 const name=change.ingredientRef?rowName(names,change.ingredientRef,change.label,change.dish):undefined;
 const dishes=name?.dishes??(change.dish?[change.dish]:[]);
 // A change that names no row (an amount or a clearing with nothing to apply it to) says so where a row's name would be.
 item.append(h('p',{class:'tm-reference-change'},...(change.label?[name?nameNode(name.label,lang,'b'):h('b',{},change.label)]:[t('noRow')]),
  ...(dishes.length?[' · ',...dishNodes(dishes,lang)]:[]),change.label?' · ':'',changeText(change,lang,name?.label)));
 if(change.status!=='ready'&&change.reasons.length)item.append(h('p',{class:'muted'},change.reasons.map(code=>reasonText(code,lang)).join(lang==='zh'?'；':'; ')));
 if(change.uses?.length){
  // A row used in several places is opened up: every meal it stands for, and which of them the cook named.
  const zh=lang==='zh',mark=(on:boolean)=>`${zh?'（':' ('}${on?t('named'):t('unnamed')}${zh?'）':')'}`;
  // Each place names its dish as the table does.
  const places=change.uses.flatMap((use,index)=>[...(index?[zh?'；':'; ']:[]),`${displayDate(use.date,lang)} ${mealName(use.mealType,lang)} · `,
   nameNode(names?.use(change.ingredientRef,use)??use.dish,lang),mark(use.covered)]);
  item.append(h('p',{class:'muted','data-reference-uses':'true'},`${t('from')}${zh?'：':': '}`,...places));
  // What is missing decides the way out: one meal of the row was named, the day itself is unsettled, or the words named a meal the row is not used for.
  const reasons=change.reasons,widerDay=reasons.includes('row-scope-wider');
  item.append(h('p',{class:'muted'},!widerDay&&reasons.includes('ambiguous-day')?askDayText(change.uses.map(use=>use.date),lang):t(widerDay?'narrower':'offMeal')));
 }
 if(change.quote)item.append(h('p',{class:'muted','data-reference-quote':'true'},`“${change.quote}”`));
 const fixes:HTMLElement[]=[];
 const button=(label:string,run:()=>void,name:string)=>{const node=action(label,run);node.setAttribute('data-reference-action',name);node.setAttribute('data-ref',change.ingredientRef);node.disabled=busy;return node;};
  // Without a canonical amount the row opens in the typed form, prefilled from what was said: a clove is not grams. An
  // amount that was heard whole opens it prefilled too when only the words around it were not understood.
  const prefillRow=(row:string)=>{options.onManualOpen(true);options.onManual({row,value:change.quantity?String(change.quantity.value):change.amount===undefined?'':String(change.amount),unit:change.quantity?.unit??'',operation:change.operation});};
  const prefill=()=>prefillRow(change.ingredientRef);
  if(change.status==='needs-input'&&!!change.ingredientRef&&(change.amount!==undefined||change.reasons.includes('unclear-request')))fixes.push(button(t('typeInstead'),prefill,'type-instead'));
 // Spoken for one meal of a merged row: taking it for the whole row is the cook's confirmation. It joins the draft as
 // that row's typed amount, so what is saved is exactly what was heard, or the suggestion the cook accepts.
 const wider=change.status==='needs-input'&&change.reasons.includes('row-scope-wider')&&!!change.ingredientRef;
 const whole=wider?change.quantity??change.suggestion:undefined;
 if(wider&&change.ingredientRef){
  const suggested=!change.quantity&&!!change.suggestion;
  const label=change.operation==='clear'?t('wholeRowClear'):`${t('wholeRow')}${bracket(lang,`${suggested?t('suggestion')+' ':''}${displayQuantity(whole,lang)}`)}`;
  fixes.push(button(label,()=>options.onFill(change.ingredientRef,fillOf(change,whole)),suggested?'accept-suggestion':'accept-whole-row'));
 }
 if(change.status==='needs-input'&&change.suggestion&&change.ingredientRef&&!wider){
  // A market unit (三斤) is converted, but saved as the converted amount only when the cook takes the suggestion.
  const {suggestion,ingredientRef}=change;
  fixes.push(button(`${t('accept')}${bracket(lang,`${t('suggestion')} ${displayQuantity(suggestion,lang)}`)}`,()=>options.onFill(ingredientRef,fillOf(change,suggestion)),'accept-suggestion'));
 }
 for(const candidate of change.status==='needs-input'?(change.candidates??[]):[]){
  // The request itself names no row yet; the button of each offered row does. It is a choice, not a typed answer: the
  // service judges the chosen row under the scope the words stated, so a row that stands for more meals is still held.
  // Each offered row reads as the table names it, so two rows recorded under one name read apart. The choice is still sent
  // under the name as it was heard (`change.label`), with the row's number.
  const shown=rowName(names,candidate.ingredientRef,candidate.label,candidate.dish);
  const offer=button(`${shown.label} · ${shown.dishes.join(listSep(lang))}`,()=>options.onPick(change.label,candidate.row,candidate.ingredientRef),'pick');
  replace(offer,nameNode(shown.label,lang),' · ',...dishNodes(shown.dishes,lang));
  offer.setAttribute('data-ref',candidate.ingredientRef);fixes.push(offer);
 }
 // The row picked for a shared name can be taken back while the words stay; the choice of rows is offered again.
 if(change.ingredientRef&&options.picks?.[change.label]!==undefined){
  const again=button(t('anotherRow'),()=>options.onPick(change.label,null),'unpick');again.disabled=busy;fixes.push(again);
 }
 if(fixes.length)item.append(h('div',{class:'tm-reference-fixes'},...fixes));
 return item;
}
const fillOf=(change:ReferenceChange,quantity?:Quantity):ReferenceFill=>change.operation==='clear'?{operation:'clear'}:{operation:'set',quantity:quantity!};
/**
 * One change in words: what will be saved, or what was said that is still missing a unit. A value that replaces a saved one
 * says what it was. `label` is the row's name as the table shows it, where the change is on a row.
 */
function changeText(change:ReferenceChange,lang:Lang,label?:string):string|HTMLElement{
 const t=(key:Word)=>say(lang,key);
 const was=change.before?.quantity?`（${t('was')} ${displayQuantity(change.before.quantity,lang)}）`:'';
 if(change.operation==='clear')return `${clearReferenceLabel(lang)}${was}`;
 // Two amounts were heard where one was meant: the first is not shown as the value.
 if(change.quantity&&!change.reasons.includes('ambiguous-amount'))return `${referenceText(change.quantity,lang)}${was}`;
 return change.amount===undefined?(change.reasons.includes('ambiguous-amount')?'':label!==undefined?nameNode(label,lang):change.label):`${referenceLabel(lang)}${lang==='zh'?' ':': '}${change.amount}${was}`;
}
