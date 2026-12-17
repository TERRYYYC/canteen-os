/** Presentation only: collection and numerical estimates are supplied by core/C2. */
import {plannedNetQuantity,UNSPECIFIED_SUPPLIER,type IngredientCollection,type ShoppingEstimate,type AnyDish,type Ingredient,type LocalizedStrings,type Quantity} from '@canteenos/core';
import {markContent} from './content-language';
import {h} from '../dom';
import {pick,type Lang} from '../i18n';
import {displayDate} from '../display-date';
import {action,text} from './team-ui';
import {displayQuantity,quantityText} from './quantity-text';
import {clearReferenceLabel,referenceText} from './purchase-reference-words';
import {purchaseAmounts} from './purchase-amounts';
import {word,supportDetails} from './record-display';
import {moneyText,sumByCurrency,type EstimatedLine,type SupplierSection,type SupplierSectionEntry} from './supplier-copy';
export const shoppingWords={
 title:['本次采购','This shopping list','Цей список покупок'],check:['待核对','Check','Перевірити'],buy:['待买','Buy','Купити'],available:['已有','Available','Є в наявності'],bought:['已买','Bought','Куплено'],
 open:['打开清单','Open list','Відкрити список'],new:['新建清单','New list','Новий список'],id:['清单编号（字母、数字、短横线）','List ID (letters, numbers, hyphens)','Номер списку (латиниця, цифри, дефіс)'],
 plans:['计划编号，多个用逗号分隔','Plan IDs, separated by commas','Номери планів через кому'],read:['读取最新已保存计划','Read latest saved plans','Прочитати останні збережені плани'],
 scope:['本次日期和餐次','Dates and meals for this list','Дати й прийоми їжі цього списку'],create:['生成待核对清单','Create list to check','Створити список для перевірки'],apply:['应用新范围并重新核对','Apply scope and review again','Застосувати діапазон і перевірити знову'],
 save:['保存清单','Save list','Зберегти список'],saved:['清单已保存','List saved','Список збережено'],first:['先保存这份待核对清单，再逐项判断。','Save this list first, then make individual decisions.','Спочатку збережіть список, потім приймайте рішення щодо інгредієнтів.'],
 changed:['范围或资料已变；先保存重新核对的清单，再确认。','Scope or information changed. Save the reviewed list before confirming items.','Діапазон або дані змінилися. Збережіть перевірений список перед підтвердженням.'],
 saveBefore:['修改范围前，请先保存当前判断。','Save current decisions before changing scope.','Збережіть поточні рішення перед зміною діапазону.'],
 missing:['资料未找到','Information unavailable','Дані недоступні'],unclassified:['用途未分类','Role not classified','Роль не визначено'],mixedRole:['各来源用途不同','Role differs by source','Роль різниться за джерелами'],empty:['所选餐次目前没有已录材料。','No recorded ingredients for these meals.','Для цих прийомів їжі немає записаних інгредієнтів.'],
 choose:['至少选择一个日期和餐次。','Select at least one date and meal.','Виберіть хоча б одну дату й прийом їжі.'],noList:['未找到清单，可用这个名称新建。','List not found; you can create one with this ID.','Список не знайдено; можна створити його з цією назвою.'],
 sources:['使用来源','Used in','Використовується в'],estimate:['可计算的参考','Calculated reference','Розрахунковий орієнтир'],unavailable:['无法完整计算','Complete estimate unavailable','Повний розрахунок недоступний'],
 covered:['本次参考无需订货 · 0 包 · 现有库存已够','No order needed this time · 0 packs · stock on hand covers it','Цього разу замовляти не потрібно · 0 уп. · наявного запасу достатньо'],
 removed:['移出的材料（原购买记录仅供参考）','Removed ingredients (old purchase records for reference)','Вилучені інгредієнти (старі покупки лише для довідки)'],previous:['上次判断，仅供重新核对','Previous decision, for review only','Попереднє рішення, лише для перевірки'],
 copySection:['复制这一段','Copy this section','Копіювати цей розділ'],copySectionNone:['这一段没有还没买的「待买」材料。','Nothing here is marked Buy and still to buy.','Тут немає позицій «Купити», які ще не куплено.'],
 copySectionPreviewCovered:['这一段的材料本次都无需订货，没有要发给菜贩的内容。','Nothing in this section needs ordering this time; nothing to send.','У цьому розділі цього разу нічого не треба замовляти; надсилати нічого.'],
 copySuppliers:['复制给菜贩','Copy for suppliers','Копіювати для постачальників'],copySuppliersScope:['只列「待买」且还没买的材料，按供应商分段。','Only items marked Buy and not yet bought, by supplier.','Лише позиції «Купити», ще не куплені, за постачальниками.'],copySuppliersNone:['还没有标为「待买」的材料。','No items are marked Buy yet.','Ще немає позицій «Купити».'],copySuppliersDone:['标为「待买」的材料都已买。','Everything marked Buy is already bought.','Усе, що позначено «Купити», вже куплено.'],copySuppliersPreview:['这里列出所选餐次要用的全部材料，没有「已有」「已买」标记。发给菜贩前，请先删掉已经有的。','This lists everything the selected meals need, with no Available or Bought marks. Remove what you already have before sending.','Тут усе, що потрібно для вибраних прийомів їжі, без позначок «Є в наявності» чи «Куплено». Перед надсиланням приберіть те, що вже є.'],copyRecord:['复制完整记录','Copy full record','Копіювати повний запис'],copyTitle:['当前页面清单（请核对保存状态）','Current page list (check save status)','Список поточної сторінки (перевірте стан збереження)'],copied:['已复制','Copied','Скопійовано'],copyFailed:['复制失败，可选取下面文字复制。','Copy failed; select the text below to copy.','Не вдалося скопіювати; виділіть текст нижче.'],
 revision:['材料和菜单资料版本','Ingredient and menu version','Версія інгредієнтів і меню'],keep:['保留本地范围并重新核对','Keep local scope and review again','Зберегти локальний діапазон і перевірити знову'],
 current:['打开当前资料编辑页','Open current information editor','Відкрити редактор поточних даних'],unknownCount:['份数未录','Servings unspecified','Порції не вказано'],main:['主料','Main ingredient','Основний інгредієнт'],seasoning:['调料','Seasoning','Приправа'],
 budget:['金额只按可计算项参考，不代表完整预算。','Calculable amounts are references, not a complete budget.','Розраховані суми є орієнтирами, а не повним бюджетом.'],
 intro:['来自菜单计划','FROM YOUR MENU PLAN','З ПЛАНУ МЕНЮ'],headline:['这次买什么，逐项确认。','Decide what to buy.','Вирішіть, що купити.'],
 issues:['资料不全的材料','Ingredients with missing information','Інгредієнти з неповними даними'],summary:['本次材料判断','Current ingredient decisions','Поточні рішення щодо інгредієнтів'],
 readonly:['未连接后台 · 这里是已发布版本的只读清单','Not connected · this is the published version, read only','Немає з’єднання · це опублікована версія лише для читання'],
 readonlyWrites:['这是只读清单：只能查看，保存、判断和打勾都用不了。','This is a read-only list: you can look, but not save, decide or tick.','Це список лише для читання: переглядати можна, а зберігати, вирішувати й позначати — ні.'],
 readonlySource:['这一版已发布资料现在读不到。稍后再看。','This published version cannot be read right now. Check again later.','Зараз не вдається прочитати цю опубліковану версію. Перегляньте пізніше.'],
 sharedReadonly:['已发布菜单 · 只读清单','Published menu · read only','Опубліковане меню · лише для читання'],
 sharedSaved:['这里仅显示已发布菜单的材料。已保存清单里的待买、已有和已买标记不会显示在这里。','This preview shows ingredients from the published menu. It omits the saved list’s shopping decisions.','Тут показано лише складники опублікованого меню. Позначки про закупівлю зі збереженого списку тут не відображаються.'],
 readonlySaved:['已保存清单需要连接后台才能打开；下面仅显示当前已发布资料，不包含这份清单的购买判断。','A saved list needs a connected service. Below is only the current publication, without that list’s purchase decisions.','Для збереженого списку потрібне з’єднання. Нижче лише поточна публікація без рішень про купівлю зі збереженого списку.'],
} as const;
export type ShoppingWord=keyof typeof shoppingWords;
export const shoppingText=(lang:Lang,key:ShoppingWord)=>shoppingWords[key][lang==='zh'?0:lang==='en'?1:2];
const lookup=<T>(map:Record<string,T>,id:string):T|undefined=>Object.hasOwn(map,id)?map[id]:undefined;
const reasons:Record<string,readonly[string,string,string]>={
 'missing-yield':['标准材料的净料率未知，请人工判断采购量','The standard ingredient’s yield is unknown; decide the purchase quantity manually','Вихід стандартного інгредієнта невідомий; визначте закупівельну кількість вручну'],
 'missing-base-unit':['标准材料的基准单位未录','The standard ingredient’s base unit is not recorded','Базову одиницю стандартного інгредієнта не записано'],
 'ingredient-spec-conflict':['同一材料的采购规格版本不同，请核对后分别估算','This ingredient has different purchase specification versions. Review them before estimating separately','Інгредієнт має різні версії закупівельних параметрів. Перевірте їх перед окремими розрахунками'],
 'missing-planned-servings':['计划份数未录','Planned servings missing','Порції в плані не вказано'],'missing-base-servings':['配方基准份数未录','Recipe servings missing','Порції рецепта не вказано'],
 'missing-qty':['食堂用量未录','Kitchen quantity missing','Кількість для кухні не вказано'],'to-taste':['适量','To taste','За смаком'],'dish-not-active':['菜谱待完善','Recipe is not active','Рецепт ще не активний'],
 'missing-dish':['菜谱未找到','Recipe missing','Рецепт не знайдено'],'missing-ingredient':['材料资料未找到','Ingredient missing','Інгредієнт не знайдено'],'components-unrecorded':['尚未录入配料','Ingredients not recorded','Інгредієнти не записано'],
 'missing-purchase':['采购规格未录','Purchase specification missing','Закупівельні параметри не записано'],'unit-conversion-missing':['单位不能换算','Units cannot be converted','Одиниці не можна перетворити'],
 'multiple-plans':['多个计划不能完整合算','Multiple plans cannot be estimated together','Кілька планів неможливо повністю розрахувати разом'],'engine-issue':['计算资料有问题','Calculation data issue','Проблема даних розрахунку'],
};
export function reasonText(code:string,lang:Lang):string{return reasons[code]?.[lang==='zh'?0:lang==='en'?1:2]??code;}
export interface CandidatesOptions {
 /** Mac rows share the list's presentation state, never its persisted decisions. */
 tabular?:boolean;
 openRows?:Set<string>;
 compact?:boolean;lang:Lang;collection:IngredientCollection;estimate:ShoppingEstimate;ingredients:Record<string,Pick<Ingredient,'name'|'role'>&{canonicalIngredientId?:string}>;dishes:Record<string,AnyDish>;
 /** Same-version translations of recorded amounts (ADR-0013 §3), from a localized projection. */
 localized?:LocalizedStrings;
 href?:(kind:'ingredient'|'dish',id:string)=>string;
 controls?:(id:string)=>HTMLElement;
 /** Candidates grouped by supplier, from supplierSections(); absent keeps the flat list. */
 sections?:readonly SupplierSection[];
 /** The copy-this-section button of a section, or null when there is nothing to copy there. */
 sectionCopy?:(section:SupplierSection)=>HTMLElement|null;
 /** This list's saved reference of a row, and on a saved list the way to ask for it to be cleared. Never part of an estimate or of a copy for suppliers. */
 references?:{quantityOf:(ingredientRef:string)=>Quantity|undefined;onClear?:(ingredientRef:string)=>void};
}
/** The other reader language's own text: zh readers get uk, uk and en readers get zh; none when missing or the same. */
export function counterpartName(name:Pick<Ingredient,'name'>['name']|undefined,lang:Lang):string {
 const other=(lang==='zh'?name?.uk:name?.zh)?.trim()??'';
 return other&&other!==pick(name,lang)?other:'';
}
const joinList=(lang:Lang,parts:readonly string[])=>parts.join(lang==='zh'?'、':', ');
const noPrice=(lang:Lang)=>word(lang,'暂无价格','No price yet','Ціни поки немає');
/** The supplier name as the copied text writes it. */
export function supplierTitle(supplier:string,lang:Lang):string {
 return supplier===UNSPECIFIED_SUPPLIER?word(lang,UNSPECIFIED_SUPPLIER,'No supplier assigned','Постачальника не вказано'):supplier;
}
export const kindsText=(n:number,lang:Lang)=>word(lang,`${n} 种`,`${n} ${n===1?'item':'items'}`,`Позицій: ${n}`);
export const totalsText=(totals:readonly {currency:string;amount:number}[],lang:Lang)=>totals.length?joinList(lang,totals.map(x=>moneyText(x.amount,x.currency))):noPrice(lang);
/** One estimated line next to the judgment: packs, pack size, total, and the amount when a price is recorded. */
function estimateLineText(line:EstimatedLine,lang:Lang):string {
 const packs=line.packs,each=displayQuantity({value:line.trace.packSize,unit:line.trace.packUnit},lang),all=displayQuantity(line.qty,lang);
 const base=word(lang,`${packs} 包 · 每包 ${each} · 共 ${all}`,`${packs} ${packs===1?'pack':'packs'} · ${each} each · ${all} in all`,`${packs} уп. · по ${each} · разом ${all}`);
 return `${base} · ${line.amount?moneyText(line.amount.amount,line.amount.currency):noPrice(lang)}`;
}
export function renderCandidates(options:CandidatesOptions):HTMLElement {
 const {lang,collection,estimate,ingredients,dishes}=options,t=(key:ShoppingWord)=>shoppingText(lang,key);
 const name=(kind:'ingredient'|'dish',id:string)=>pick(lookup<Pick<Ingredient,'name'|'role'>|AnyDish>(kind==='ingredient'?ingredients:dishes,id)?.name,lang)||t('missing');
 const ref=(kind:'ingredient'|'dish',id:string)=>markContent(options.href?h('a',{href:options.href(kind,id)},name(kind,id)):h('span',{},name(kind,id)),name(kind,id),lang);
 const result=h('div',{class:'tm-candidates'});
 const table=!!options.tabular&&!!options.sections;
 const compact=table||options.compact;
 const originalLabel=word(lang,'原方','Original','Оригінал');
 const prepLabel=word(lang,'备料','Prep','Підготовка');
 const kitchenLabel=word(lang,'食堂配方','Kitchen recipe','Рецепт кухні');
 const missing=displayQuantity(undefined,lang);
 const sourceLabel=({original,kitchen,scaled}:ReturnType<typeof purchaseAmounts>)=>
  scaled?`${prepLabel} ${scaled}`:kitchen?`${kitchenLabel} ${kitchen}`:original?`${originalLabel} ${original}`:missing;
 const originalNode=(original:string)=>markContent(h('span',{'data-original-amount':''},original),original,lang);
 /** One source's amount as the usage cell shows it; the recorded original words are marked while still Chinese. */
 const sourceNode=(amount:ReturnType<typeof purchaseAmounts>)=>!amount.scaled&&!amount.kitchen&&amount.original
  ?h('span',{},`${originalLabel} `,originalNode(amount.original)):h('span',{},sourceLabel(amount));
 let rowNumber=0;
 // The estimated total sits at the top, right after the whole-list copy, before the coverage note and issues.
 const totals=options.sections?sumByCurrency(options.sections.flatMap(x=>x.group.lines.map(y=>y.line))):[];
 if(options.sections&&(!table||totals.length))result.append(h('section',{class:'tm-card tm-supplier-summary','data-supplier-summary':'all'},h('p',{},h('b',{},word(lang,'预计合计','Estimated total','Орієнтовний підсумок')),' ',totalsText(totals,lang),' · ',kindsText(collection.items.length,lang)),h('p',{class:'muted'},t('budget'))));
 if(collection.issues.length)result.append(h('details',{class:'tm-status tm-candidate-issues'},h('summary',{},`${t('issues')} · ${collection.issues.length}`),...collection.issues.map(issue=>h('article',{},h('p',{},reasonText(issue.code,lang),' · ',[issue.date,issue.mealType?text(lang,issue.mealType):''].filter(Boolean).join(' / ')),issue.dishRef?ref('dish',issue.dishRef):null,issue.ingredientRef?ref('ingredient',issue.ingredientRef):null,h('p',{},word(lang,'查看来源资料并补齐后，再核对采购范围。','Check and complete the source records, then review the shopping scope.','Перевірте й доповніть вихідні дані, потім перевірте діапазон закупівель.')),supportDetails(lang,JSON.stringify(issue))))));
 if(!collection.items.length)result.append(h('p',{class:'tm-card'},t('empty')));
 if(table&&estimate.items.some(item=>item.status==='unavailable')){
  const missingBoth=estimate.items.every(item=>item.reasons.some(r=>r.code==='missing-base-servings')
   &&item.reasons.some(r=>r.code==='missing-purchase'));
  result.append(h('p',{class:'muted tm-quantity-note'},
   missingBoth?word(lang,'缺少配方份数和采购规格，采购量待定。','Purchase estimates need recipe servings and pack details. ','Для розрахунку закупівлі бракує кількості порцій і даних про фасування. '):'',
   word(lang,'原方和备料量仅供参考。点食材查看来源和缺项。','Original and prep amounts are for reference only. Select an ingredient to see sources and gaps.','Кількості за рецептом і для підготовки наведено для довідки. Виберіть інгредієнт, щоб побачити джерела й відсутні дані.')));
 }
 const materialCard=(item:IngredientCollection['items'][number],sectionEntry?:SupplierSectionEntry)=>{
  // Name and role describe the same record of this list's fixed basis; a canonical group reads its first snapshot.
  const recordRef=item.snapshotRefs?.[0]??item.ingredientRef,estimateItem=estimate.items.find(x=>x.ingredientRef===item.ingredientRef);
  const ingredient=lookup(ingredients,recordRef),sectionLines=sectionEntry?.lines;
  // A role belongs to a dish's own row, in the version this meal fixed (ADR-0013 §1; Astra's decision for the 10 combined
  // trial, thread_mxrzrludvw4ebupe#0001797542337207-000158-81a7d3dc): a KB row carries it on its component, an older dish
  // on its own ingredient record. A standard ingredient's record is never read for it, bound and unbound rows follow the
  // same rule, the same ingredient may have another role in another dish, and an absent value stays unclassified.
  const sourceRole=(s:IngredientCollection['items'][number]['sources'][number]):'main'|'seasoning'|undefined=>{
   const dish=lookup(dishes,s.dishRef);
   const component=dish?.components?.[s.componentIndex] as {ingredientRef:string;role?:string;canonicalIngredientId?:string}|undefined;
   if(!component||component.ingredientRef!==(s.ingredientRef??item.ingredientRef))return undefined;
   if(component.role==='main'||component.role==='seasoning')return component.role;
   const record=lookup(ingredients,component.ingredientRef);
   return record&&!component.canonicalIngredientId&&!record.canonicalIngredientId&&(record.role==='main'||record.role==='seasoning')?record.role:undefined;
  };
  const roles=item.sources.map(sourceRole);
  // The line says the one role its sources share, or that they differ. An absent record keeps the missing notice (#131).
  const kinds=new Set(roles.map(r=>r??'unclassified'));
  const roleState=!ingredient?'missing':kinds.size>1?'mixed':[...kinds][0]??'unclassified';
  const other=sectionLines?counterpartName(ingredient?.name,lang):'';
  const heading=h(table?'span':'h3',{},ref('ingredient',recordRef),other?h('span',{class:'tm-counterpart',lang:lang==='zh'?'uk':'zh'},other):null),role=h('p',{class:'muted','data-ingredient-role':roleState},roleState==='missing'?t('missing'):roleState==='mixed'?t('mixedRole'):t(roleState));
  const controls=options.controls?.(item.ingredientRef);
  const detailsTitle=word(lang,'来源与数量参考','Sources and quantity reference','Джерела й кількісні орієнтири');
  const reference=table?h('div',{class:'tm-material-reference'},h('div',{class:'tm-material-heading'},heading,role))
   :compact?h('details',{class:'tm-material-reference'},h('summary',{},detailsTitle,` · ${item.sources.length}`)):null;
  const card=table?null:h('section',{class:'tm-card tm-material','data-ingredient':item.ingredientRef},...(compact?[h('div',{class:'tm-material-heading'},heading,role)]:[heading,role]),controls);
  const details=reference??card!;
  if(sectionEntry&&sectionLines&&(!table||sectionEntry.covered)){
   // Three cases, never confused: estimated lines; a complete estimate that orders nothing (stock covers it); no complete estimate, with its reasons.
   const reasons=estimateItem?.status==='complete'?[]:[...new Set((estimateItem?.reasons??[]).map(r=>reasonText(r.code,lang)))];
   const body=sectionLines.length?sectionLines.map(line=>h('p',{},estimateLineText(line,lang))):[h('p',{class:'muted'},sectionEntry.covered?t('covered'):reasons.join(' · ')||t('unavailable'))];
   (card??details).append(h('div',{class:'tm-material-estimate','data-estimate':sectionLines.length?'lines':sectionEntry.covered?'covered':'reason'},...body));
  }
  const amounts=item.sources.map(s=>purchaseAmounts(dishes,item.ingredientRef,s,lang,options.localized));
  details.append(h(compact?'section':'details',{},h(compact?'h4':'summary',{},`${t('sources')} · ${item.sources.length}`),h('ul',{},...item.sources.map((s,index)=>{
    const {original,kitchen,scaled}=amounts[index]!;
    const planned=s.plannedServings===undefined?t('unknownCount'):word(lang,`计划 ${s.plannedServings} 份`,`Planned servings: ${s.plannedServings}`,`Порцій у плані: ${s.plannedServings}`);
    const base=s.baseServings===undefined?'':word(lang,`配方 ${s.baseServings} 份`,`Recipe servings: ${s.baseServings}`,`Порцій за рецептом: ${s.baseServings}`);
    // The recorded original words stay marked while they are still the Chinese record (ADR-0013 §3).
    const parts:(string|HTMLElement)[]=[planned,base,original?h('span',{},`${originalLabel}: `,originalNode(original)):'',kitchen&&`${kitchenLabel}: ${kitchen}`,scaled&&`${prepLabel}: ${scaled}`,!original&&!kitchen&&!scaled&&missing].filter((part):part is string|HTMLElement=>Boolean(part));
    const own=roles[index];
    const roleNode=h('span',{'data-source-role':own??'unclassified'},t(own??'unclassified'));
    return h('li',{},`${displayDate(s.date,lang)} · ${text(lang,s.mealType)} · `,ref('dish',s.dishRef),' · ',roleNode,...parts.flatMap(part=>[' · ',part]),s.ingredientRef?h('span',{},' · ',ref('ingredient',s.ingredientRef)):null,supportDetails(lang,s.menuPlanRef));
  }))));
  if(estimateItem?.status==='complete'){
   if(!table||estimateItem.lines.length){
    const estimates=estimateItem.lines.map(({supplier,line})=>{
     if(table)return h('p',{},`${supplier} · ${estimateLineText(line,lang)}`);
     const size=displayQuantity({value:line.trace.packSize,unit:line.trace.packUnit},lang);
     return h('p',{},`${supplier} · ${quantityText(line.qty,lang)} · ${line.packs} × ${size}`,
      line.amount?` · ${line.amount.amount} ${line.amount.currency}`:'');
    });
    details.append(h(compact?'section':'details',{},h(compact?'h4':'summary',{},t('estimate')),...estimates));
   }
  }else if(estimateItem){
   const reasons=[...new Set(estimateItem.reasons.map(r=>reasonText(r.code,lang)))];
   details.append(h(compact?'section':'details',{class:'muted'},h(compact?'h4':'summary',{},t('unavailable')),
    h('p',{},reasons.join(' · '))));
  }
  // A saved reference of this list is shown in the reference column (table) or under the card. It is none of the
  // three amounts of the list and never reaches a supplier; clearing it goes through the same confirmed preview as setting it.
  const savedReference=options.references?.quantityOf(item.ingredientRef);
  const clear=options.references?.onClear?action(clearReferenceLabel(lang),()=>options.references!.onClear!(item.ingredientRef)):null;
  if(clear){
   clear.classList.add('tm-reference-clear');
   clear.setAttribute('data-reference-action','clear');clear.setAttribute('data-ref',item.ingredientRef);
   clear.setAttribute('aria-label',`${name('ingredient',recordRef)} · ${clearReferenceLabel(lang)}`);
  }
  const referenceLine=savedReference?h('span',{class:'tm-reference','data-reference':item.ingredientRef},referenceText(savedReference,lang),clear?' ':null,clear):null;
  if(card){
   if(reference)card.append(reference);
   if(referenceLine)card.append(h('p',{class:'tm-reference-row'},referenceLine));
   return card;
  }
  // A row remains actionable even with no recorded price, quantity or supplier.
  // Keep the two quantities in separate cells. Only a full estimate goes to suppliers.
  const entry=sectionEntry!;
  const net=plannedNetQuantity(item,{collection,dishes});
  const usage=h('td',{class:'tm-usage-value'});
  if(net)usage.textContent=`${prepLabel} ${displayQuantity(net,lang)}`;
  else{
   if(amounts.length>1||collection.coverage.enumeration==='incomplete')
    usage.append(h('small',{},word(lang,'分项','By source','За джерелами')));
   for(const amount of amounts)usage.append(sourceNode(amount));
  }
  const quantity=h('td',{class:'tm-estimate-value'});
  if(entry.lines.length){
   for(const line of entry.lines)quantity.append(h('span',{},displayQuantity(line.qty,lang),
    line.amount?h('small',{},moneyText(line.amount.amount,line.amount.currency)):null));
  }else quantity.textContent=entry.covered?word(lang,'库存够','In stock','Є запас'):word(lang,'待定','TBD','Уточнити');
  // Set after the cell's text is settled: textContent would wipe the line again.
  if(referenceLine)usage.prepend(referenceLine);
  const label=name('ingredient',recordRef);
  const key=JSON.stringify(['ingredient',entry.ingredientRef,rowNumber]);
  const id=`tm-purchase-source-${rowNumber++}`;
  // A name still in Chinese on an English or Ukrainian page is marked like every other fallback (ADR-0013 §3).
  const button=h('button',{type:'button',class:'tm-source-toggle','aria-controls':id,'aria-label':`${label} · ${detailsTitle}`},markContent(h('span',{},label),label,lang));
  const source=h('tr',{class:'tm-material-source',id},h('td',{colspan:controls?4:3},details));
  const show=(open:boolean)=>{
   source.hidden=!open;
   button.setAttribute('aria-expanded',String(open));
  };
  show(options.openRows?.has(key)??false);
  button.addEventListener('click',()=>{
   if(source.hidden)options.openRows?.add(key);else options.openRows?.delete(key);
   show(source.hidden);
  });
  return h('tbody',{class:'tm-material','data-ingredient':item.ingredientRef},
   h('tr',{},h('th',{scope:'row'},h('h3',{},button)),usage,quantity,controls?h('td',{class:'tm-judgment'},controls):null),source);
 };
 if(options.sections){
  for(const section of options.sections){
   // With one anonymous supplier this is already the whole list; one copy action suffices.
   const single=table&&options.sections.length===1&&section.supplier===UNSPECIFIED_SUPPLIER;
   const {unpriced,unquantified}=section,copy=single?null:options.sectionCopy?.(section);
   // Same split as the copied text: priced subtotal, estimated but unpriced, and quantity still to confirm (not in the subtotal).
   const sum=section.group.lines.length&&(!table||section.totals.length)?[' · ',totalsText(section.totals,lang)]:[];
   const head=single?null:h('div',{class:'tm-supplier-head'},h('div',{},h('h3',{},supplierTitle(section.supplier,lang)),h('p',{},kindsText(section.entries.length,lang),...sum),
    unpriced?h('p',{class:'muted','data-section-unpriced':String(unpriced)},word(lang,`其中 ${unpriced} 种暂无价格`,`${unpriced} of them without a price yet`,`серед них без ціни: ${unpriced}`)):null,
    unquantified&&(!table||section.totals.length)?h('p',{class:'muted','data-section-unquantified':String(unquantified)},word(lang,`其中 ${unquantified} 种数量待定，未计入小计`,`${unquantified} with quantity to confirm, not in the subtotal`,`кількість уточнити: ${unquantified} — не враховано в сумі`)):null),copy);
   const rows=section.entries.flatMap(entry=>{const item=collection.items.find(x=>x.ingredientRef===entry.ingredientRef);return item?[materialCard(item,entry)]:[];});
   const block=h('section',{class:'tm-supplier-section','data-supplier-section':section.supplier===UNSPECIFIED_SUPPLIER?'unspecified':'supplier'},head);
   if(table){
    const column=(label:string)=>h('th',{scope:'col'},label);
    block.append(h('table',{class:'tm-shopping-table','aria-label':single?t('title'):supplierTitle(section.supplier,lang)},
     h('thead',{},h('tr',{},column(word(lang,'食材','Ingredient','Інгредієнт')),column(word(lang,'参考量','Reference','Орієнтир')),
      column(word(lang,'预计采购','Purchase estimate','Обсяг закупівлі')),
      options.controls?column(word(lang,'采购状态','Status','Стан закупівлі')):null)),...rows));
   }else block.append(...rows);
   result.append(block);
  }
  return result;
 }
 for(const item of collection.items)result.append(materialCard(item));
 result.append(h('p',{class:'muted'},t('budget')));return result;
}
