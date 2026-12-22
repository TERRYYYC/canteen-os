/** Chef workflow owns no Recipe store: edits stay in the existing session draft. */
import {h,replace} from '../../../dom';
import {originalPreparation,savedCutText} from './recipe-view';
import type { IngredientLine } from './ingredient-tags';
import type {PageCtx} from '../../../types';
import {weekPlanId} from '../../../plan-selection';
import {createAttempt,getKnowledgeApi,KnowledgeError,type Adoption,type RecipeDetail,type StandardIngredient,type IngredientRevision,type StandardTechnique,type TechniqueRevision,type Attempt,type Materialization,type Ingredient,type QtyUnit,type LeadTime} from '../../../api/knowledge';
import type {AuxiliaryOperation} from '../../../view-models/reload-safety';
import {contractErrorText} from '../../../admin/kit';
import {button,field,input,select,multilingual,section,jsonEvidence,words} from './ui';
import {dirty,resetIngredientCut,sourceComplete,type Draft} from './model';
import {originalLine,sourceFields,standardLabel,standardOptions,suggestion,nameUnsure} from './canteen';
type IngredientChoice=StandardIngredient&{id:string;version:number};
type TechniqueChoice=StandardTechnique&{id:string;version:number};
type StandardEditor={kind:'ingredients'|'techniques';id?:string;etag?:string;value:StandardIngredient|StandardTechnique;raw:Record<string,string>;dirty:boolean};
type Operation={kind:'freeze'|'ingredients'|'techniques'|'decision';attempt:Attempt;ticket:AuxiliaryOperation;busy:boolean;unknown:boolean};
/** bc59641: one of four states per saved row; a person's 不绑定 is a recorded decision, distinct from never bound. */
export type RowBinding={state:'bound'|'proposed'|'unbound'|'none';by?:'person'|'rule'|'existing';ingredientId?:string;standardName?:string;reason?:string};
interface State {version:number;epoch:number;loading:boolean;adoption?:Adoption;original?:RecipeDetail;error?:unknown;ingredients:IngredientChoice[];techniques:TechniqueChoice[];catalogLoaded:boolean;catalogValid:boolean;catalogLoading:boolean;editor?:StandardEditor;operation?:Operation;result?:Materialization;sync?:()=>void;bindings?:Map<string,RowBinding>;bindingsVersion?:number;bindingsVerified?:boolean;bindingsLoading?:boolean;decide?:(rowId:string,decision:'unbind'|'auto')=>void}
const states=new WeakMap<Draft,State>();
// While a number is blank, keep its unit on the editable row only, including during a refill.
const pendingUnits=new WeakMap<Ingredient,{qty?:string;lead?:LeadTime['unit']}>();
const title=(value:Record<string,string|undefined>|undefined,lang:string)=>value?.[lang]||value?.zh||value?.en||value?.uk||'';
export function workflowBlocked(draft:Draft):boolean{return !!draft.workflow?.busy||!!draft.workflow?.unknown;}
/** Typing repaints nothing here (#186): the editor calls this on every change so 排进菜单 follows unsaved edits. */
export function syncWorkflow(draft:Draft):void{states.get(draft)?.sync?.();}
function flags(draft:Draft,state:State){draft.workflow={dirty:!!state.editor?.dirty,busy:!!state.operation?.busy,unknown:!!state.operation?.unknown};}
export function workflowPanel(draft:Draft,ctx:PageCtx,current:()=>boolean,paint:()=>void,changed:()=>void,language?:PageCtx['lang']):HTMLElement {
 const t=words(ctx.lang),api=getKnowledgeApi();
 let state=states.get(draft);if(!state){state={version:0,epoch:0,loading:false,ingredients:[],techniques:[],catalogLoaded:false,catalogValid:false,catalogLoading:false};states.set(draft,state);}const s=state;
 const repaint=()=>{flags(draft,s);if(current())(draft.repaint||paint)();};
 const blocked=()=>draft.busy||draft.unknown||workflowBlocked(draft)||!!draft.detail?.archivedAt;
 async function metadata(force=false){
  if(!draft.detail||s.loading)return;const {id,version}=draft.detail;
  if(!force&&s.version===version)return;const epoch=++s.epoch;if(s.version!==version)s.result=undefined;s.version=version;s.loading=true;s.adoption=undefined;s.original=undefined;s.error=undefined;
  try{const {data}=await api.getAdoption(id,version);if(!current()||s.epoch!==epoch||draft.detail?.version!==version)return;
   if(data.recipeId!==id||data.recipeVersion!==version||!data.origin||!data.current)throw new KnowledgeError('Adoption metadata does not match saved Recipe',0,'invalid_source');
   s.adoption=data;const original=await api.request<RecipeDetail>(`/recipes/${id}/revisions/${data.origin.originalRecipeVersion}`);
   if(!current()||s.epoch!==epoch||draft.detail?.version!==version)return;s.original=original.data;
  }catch(error){if(current()&&s.epoch===epoch)s.error=error;}finally{if(s.epoch===epoch){s.loading=false;repaint();}}
 }
 async function catalog(force=false){
  if(s.catalogLoading||(!force&&s.catalogLoaded))return;s.catalogLoading=true;
  try{const list=async<T>(kind:string)=>{const rows:T[]=[];let cursor:string|null=null;const seen=new Set<string>();do{const {data}:{data:{items:T[];nextCursor:string|null}}=await api.request<{items:T[];nextCursor:string|null}>(`/${kind}?limit=100${cursor?'&cursor='+encodeURIComponent(cursor):''}`);if(!Array.isArray(data.items))throw new KnowledgeError('Invalid standard list',0);rows.push(...data.items);cursor=data.nextCursor;if(cursor){if(seen.has(cursor)||seen.size>=100)throw new KnowledgeError('Standard list pagination exceeded its bound',0);seen.add(cursor);}}while(cursor);return rows;};
   const [ingredients,techniques]=await Promise.all([list<IngredientChoice>('ingredients'),list<TechniqueChoice>('techniques')]);if(!current())return;
   // Explicit bindings may be outside the current list search; detail is authoritative.
   const ingredientIds=[...new Set(draft.recipe.ingredients?.map(row=>row.ingredientId).filter((id):id is string=>!!id))];
   const techniqueIds=[...new Set([...(draft.recipe.ingredients?.map(row=>row.kitchenPrep?.techniqueId)||[]),...(draft.recipe.steps?.map(row=>row.techniqueId)||[])].filter((id):id is string=>!!id))];
   const [ingredientDetails,techniqueDetails]=await Promise.all([Promise.all(ingredientIds.map(id=>api.request<IngredientRevision>(`/ingredients/${id}`))),Promise.all(techniqueIds.map(id=>api.request<TechniqueRevision>(`/techniques/${id}`)))]);
   if(!current())return;for(const {data}of ingredientDetails){const i=ingredients.findIndex(row=>row.id===data.id),row={id:data.id,version:data.version,...data.ingredient};if(i<0)ingredients.push(row);else ingredients[i]=row;}
   for(const {data}of techniqueDetails){const i=techniques.findIndex(row=>row.id===data.id),row={id:data.id,version:data.version,...data.technique};if(i<0)techniques.push(row);else techniques[i]=row;}
   s.ingredients=ingredients;s.techniques=techniques;s.catalogLoaded=true;s.catalogValid=true;
  }catch(error){if(current()){s.error=error;s.catalogLoaded=true;s.catalogValid=false;}}finally{s.catalogLoading=false;repaint();}
 }
  // Each saved row's binding state, read once per saved version (bc59641). Without it the rows fall back to the draft.
  async function bindings(){
   if(!draft.detail||s.bindingsLoading)return;const {id,version}=draft.detail;s.bindingsLoading=true;
   try{
    const {data}=await api.request<{recipeId?:string;version?:number;rows?:{rowId:string;binding:RowBinding}[]}>(`/recipes/${id}/classification`);
    if(!current()||draft.detail?.version!==version)return;
    s.bindingsVerified=data.recipeId===id&&data.version===version;
    s.bindings=new Map((data.rows||[]).map(row=>[row.rowId,row.binding]));
   }
   catch{if(current())s.bindings=undefined;}finally{s.bindingsVersion=version;s.bindingsLoading=false;repaint();}
  }
  // 明确不绑定 / 恢复自动匹配 from 详情 → 对应的标准食材: recorded at once on the saved version, so other edits go first.
  s.decide=(rowId,decision)=>{
   if(!draft.detail)return;
   if(dirty(draft)){draft.error=t('先保存或放弃本页其他修改，再记录这项决定。','Save or discard the other edits on this page first, then record this decision.','Спершу збережіть або відкиньте інші зміни на сторінці, потім зафіксуйте рішення.');repaint();return;}
   void write('decision',createAttempt(`/recipes/${draft.detail.id}/ingredient-decisions`,'POST',{rowId,decision},draft.etag));
  };
 async function write(kind:Operation['kind'],attempt?:Attempt){
  if(!current()||draft.busy||draft.unknown||s.operation?.busy||draft.detail?.archivedAt)return;
  // A freeze fixes the saved version, so unsaved edits hold back a new one; an unconfirmed one replays as it was sent.
  if(!s.operation){if(!attempt)return;if(kind==='freeze'&&dirty(draft)){s.sync?.();return;}s.operation={kind,attempt,ticket:draft.registration.beginOperation('write'),busy:false,unknown:false};}
  const operation=s.operation;operation.busy=true;s.error=undefined;repaint();
  try{const reply=await api.send<unknown>(operation.attempt);if(operation.kind==='freeze'){const data=reply.data as Materialization;if(data.recipeId!==draft.detail?.id||data.recipeVersion!==draft.detail.version||typeof data.dishRef!=='string'||!/^kb[a-z0-9-]+$/.test(data.dishRef))throw new KnowledgeError('Fixed result does not match the requested Recipe',0,'invalid_source');}draft.registration.settleOperation(operation.ticket,'completed');if(!current())return;
   s.operation=undefined;
   if(operation.kind==='freeze'){const data=reply.data as Materialization;s.result=data;}
   else if(operation.kind==='decision'){s.bindingsVersion=undefined;await draft.refresh?.();}
   else{s.editor=undefined;await catalog(true);}
  }catch(error){if(!current()){draft.registration.settleOperation(operation.ticket,'failed');return;}s.error=error;
   if(error instanceof KnowledgeError&&error.uncertain){s.operation=operation;operation.unknown=true;draft.registration.markUnknown(operation.ticket);}
   else{draft.registration.settleOperation(operation.ticket,'failed');s.operation=undefined;}
  }finally{operation.busy=false;repaint();}
 }
 async function editStandard(kind:StandardEditor['kind'],id?:string){
  if(blocked()||s.editor?.dirty)return;
  try{let value:StandardEditor['value']=kind==='ingredients'?{name:{}}:{kind:'cut',name:{}};let etag:string|undefined;
   if(id){const reply=await api.request<IngredientRevision|TechniqueRevision>(`/${kind}/${id}`);if(!current())return;value='ingredient'in reply.data?reply.data.ingredient:reply.data.technique;etag=reply.etag||undefined;}
   s.editor={kind,id,etag,value:structuredClone(value),raw:{},dirty:false};s.error=undefined;repaint();
  }catch(error){if(current()){s.error=error;repaint();}}
 }
 const panel=section(t('原方与厨房修订','Original and kitchen revision','Оригінал і кухонна редакція'));
 panel.setAttribute('data-testid','recipe-adoption');
 if(!draft.detail){s.sync=undefined;panel.append(h('p',{},t('先保存菜谱，再排进菜单。未知用量可以保留。','Save the recipe first, then put it on a menu. Unknown amounts can stay unknown.','Спочатку збережіть рецепт, потім додайте його в меню. Невідомі кількості можна залишити.')));return panel;}
 if(s.version!==draft.detail.version&&!s.loading)void metadata();
 if(s.bindingsVersion!==draft.detail.version&&!s.bindingsLoading)void bindings();
 if(!s.catalogLoaded&&!s.catalogLoading)void catalog();
 const saved=draft.detail;
 const origin=language?h('details',{class:'kb-origin'},h('summary',{},t('原方与版本','Original and revisions','Оригінал і версії'))):panel;
 if(language)panel.append(origin);
 origin.append(h('p',{},s.adoption?`${t('来源','Origin','Походження')}: ${s.adoption.origin.kind==='favorite'?t('收藏候选','Favorite candidate','Кандидат з обраного'):s.adoption.origin.kind==='legacy'?t('旧资料导入','Legacy import','Імпорт старих даних'):t('手工原方','Manual original','Ручний оригінал')} · ${t('原方','Original','Оригінал')} v${s.adoption.origin.originalRecipeVersion} · ${t('厨房保存版本','Saved kitchen version','Збережена кухонна версія')} v${saved.version}`:t('正在读取原方…','Reading the original…','Завантаження оригіналу…')));
 function fulltext(detail:RecipeDetail):HTMLElement {const r=detail.recipe;return h('article',{'class':'kb-comparison-column'},h('h4',{},`${title(r.title,ctx.lang)} · v${detail.version}`),h('p',{},title(r.description,ctx.lang)),h('p',{},r.baseServings===undefined?t('基础份数未知','Base servings unknown','Базові порції невідомі'):`${t('基础份数','Base servings','Базові порції')}: ${r.baseServings}`),h('ol',{},...(r.ingredients||[]).map(row=>h('li',{},h('strong',{},title(row.name,ctx.lang)),...(row.amount?[h('p',{},row.amount.kind==='exact'?`${row.amount.value} ${row.amount.unit}`:row.amount.raw||t('用量未知','Amount unknown','Кількість невідома')),row.amount.kind==='exact'&&row.amount.raw?h('p',{},row.amount.raw):null]:[originalLine(row,t),h('p',{},`${t('食堂用量','Canteen amount','Кількість для їдальні')}${t('：',': ',': ')}${row.qty?`${row.qty.value??''} ${row.qty.unit}`.trim():t('还没写','Not recorded','Не записано')}`)]),row.prepCut?h('p',{'data-recipe-cut':''},savedCutText(row,ctx.lang,t)):null,row.rawText?h('p',{},row.prepCut?t('配料原文','Original ingredient text','Оригінальний текст інгредієнта')+' · ':'',row.rawText):null,row.preparation?h('p',{'data-original-preparation':''},row.prepCut?originalPreparation(t)+' · ':'',title(row.preparation,ctx.lang)):null,row.kitchenPrep?jsonEvidence(row.kitchenPrep,t('厨房切配资料','Kitchen preparation','Кухонна підготовка')):null))),h('ol',{},...(r.steps||[]).map(row=>h('li',{},h('p',{},title(row.text,ctx.lang))))),...(detail.sourceRecords||detail.sources||[]).map(source=>jsonEvidence(source,t('完整原始来源','Complete original source','Повне оригінальне джерело'))));}
 if(s.original)origin.append(h('details',{'class':'kb-comparison'},h('summary',{},t('展开完整原方与已保存厨房修订','Compare complete original and saved kitchen revision','Порівняти повний оригінал і збережену кухонну редакцію')),h('div',{'class':'kb-comparison-grid'},fulltext(s.original),fulltext(saved))));
 if(s.error){const error=s.error,said=error instanceof KnowledgeError?error.said(ctx.lang):[];
  // Registered words say what to do; the Worker's own lines add what exactly (a rule ID), unless they repeat it.
  const primary=(error instanceof KnowledgeError&&contractErrorText(error.code,ctx.lang))||said[0]||t('操作未完成，输入已保留。','Request failed; input is preserved.','Запит не виконано; дані збережено.'),more=said.filter(line=>!primary.includes(line));
  panel.append(h('p',{role:'alert'},primary),...(more.length?[h('ul',{'data-testid':'refusal-lines'},...more.map(line=>h('li',{},line)))]:[]),jsonEvidence(error instanceof KnowledgeError?{status:error.status,code:error.code,message:error.message,details:error.details,key:s.operation?.attempt.key}:{message:String(error)},t('技术支持详情','Support details','Деталі для підтримки')));}
 const retry=button(t('重新读取原方与标准资料','Refresh original and standards','Оновити оригінал і стандарти'),()=>{void metadata(true);void catalog(true);});retry.disabled=blocked()||s.loading||s.catalogLoading;(s.error ? panel : origin).append(retry);
 if(s.operation?.unknown){const verify=button(t('确认操作结果（使用同一请求）','Verify operation result (same request)','Перевірити результат (той самий запит)'),()=>void write(s.operation!.kind),true);verify.disabled=s.operation.busy;panel.append(h('p',{role:'status'},t('结果尚未确认。请保留输入，用原来的请求再确认一次。','The result is unconfirmed. Keep input and verify the original request.','Результат не підтверджено. Збережіть дані та перевірте початковий запит.')),verify);}
 // ADR-0011: no source confirmation or kitchen approval here; any saved, unarchived version can go on a menu.
 const freeze=button(t('排进菜单','Put this version on a menu','Додати цю версію в меню'),()=>void write('freeze',api.materializationAttempt(saved.id,saved.version)),true);
 const saveFirst=h('div',{role:'status','data-testid':'freeze-unsaved'});
 const sync=s.sync=()=>{const unsaved=dirty(draft);freeze.disabled=blocked()||unsaved||!s.adoption||s.adoption.current.archived;
  if(unsaved!==!!saveFirst.textContent)replace(saveFirst,unsaved?h('p',{class:'kb-status'},t('先保存改动，再排进菜单。','Save your changes first, then put it on a menu.','Спочатку збережіть зміни, а потім додайте рецепт у меню.')):null);};
 panel.append(freeze,saveFirst);
 origin.append(h('p',{},t('排进去的是这一版，之后再改菜谱不影响已发布的菜单。','The menu uses exactly this version; later edits do not change a published menu.','Меню використовує саме цю версію; пізніші зміни не впливають на опубліковане меню.')));
 if(s.result){const result=s.result;panel.append(h('p',{role:'status'},`${t('已固定菜谱版本','Recipe version fixed','Версію рецепта зафіксовано')} v${result.recipeVersion}`),h('a',{href:`#/admin/knowledge/${encodeURIComponent(saved.id)}/revisions/${result.recipeVersion}`},t('查看固定菜品','View fixed dish','Переглянути зафіксовану страву')));
  const next=button(t('继续选择菜单日期与份数','Choose menu dates and servings','Вибрати дати меню й порції'),()=>{if(!current())return;
   const planId=ctx.planId??weekPlanId();
   location.hash=`#/admin/plan/${encodeURIComponent(planId)}/select/${encodeURIComponent(result.dishRef)}`;
  },true);panel.append(h('p',{},ctx.planId?`${t('当前计划','Selected plan','Вибраний план')}: ${ctx.planId}`:ctx.refreshLocalPublication?t('选好日期和餐次，点「加一道菜」再保存，团队就能看到。','Choose a day and meal, add the dish, then save to share with the team.','Виберіть дату й прийом їжі, додайте страву та збережіть для команди.'):t('将带这道菜进入本周计划。选好日期和餐次后，点「加一道菜」，再保存并发布。','Continue with this dish in this week’s plan. Pick a date and meal, add the dish, then save and publish.','Страва відкриється у плані на цей тиждень. Виберіть дату та прийом їжі, додайте страву, збережіть і опублікуйте план.')),next);
 }
 // Entry points are here; row bindings below reuse this same explicit identity inventory.
 const standards=section(t('标准材料与技法','Standard ingredients and techniques','Стандартні інгредієнти й техніки'),h('p',{},t('名字一样也不会自动对上，每行材料要自己选。空着的单位、净料率和采购规格就是还不知道。改标准资料会存成新版本，已经排进菜单的不变。','A matching name never links by itself; choose for each ingredient row. Blank units, yield and purchase details mean not known yet. Editing a standard saves a new version; versions already on a menu stay as they are.','Однакова назва не прив’язується сама; вибирайте для кожного рядка. Порожні одиниці, вихід і закупівельні дані означають, що їх ще не знають. Зміна стандарту зберігає нову версію; версії, вже додані в меню, не змінюються.')));
 for(const [kind,text]of [['ingredients',t('标准材料','Standard ingredient','Стандартний інгредієнт')],['techniques',t('标准技法','Standard technique','Стандартна техніка')]]as const){const add=button(`＋ ${text}`,()=>void editStandard(kind));add.disabled=blocked()||!!s.editor;standards.append(add);const rows=kind==='ingredients'?s.ingredients:s.techniques;const chooser=select('',[['',t('选择已有资料编辑','Choose existing standard to edit','Вибрати стандарт для редагування')],...rows.map(row=>[row.id,kind==='ingredients'?standardLabel(row as IngredientChoice,ctx.lang,t):title(row.name,ctx.lang)]as[string,string])],id=>{if(id)void editStandard(kind,id);});chooser.disabled=blocked()||!!s.editor;standards.append(field(text,chooser));}
 if(s.editor)standards.append(standardForm(s.editor));
 panel.append(language ? h('details',{class:'kb-standards',open:!!s.editor},
  h('summary',{},t('标准材料与技法','Standard ingredients and techniques','Стандартні інгредієнти й техніки')),standards) : standards);
 flags(draft,s);sync();return panel;
 function standardForm(editor:StandardEditor):HTMLElement {
  // An unsaved standard is an unsaved change too: the freeze would take its last saved version.
  const value=editor.value;const changedStandard=()=>{editor.dirty=true;flags(draft,s);changed();};const sourceChanged=(again?:boolean)=>{changedStandard();if(again)repaint();};
  const form=h('fieldset',{disabled:blocked(),'class':'kb-form','data-testid':'standard-editor'},h('legend',{},editor.id?t('编辑标准资料（新版本）','Edit standard (new version)','Редагувати стандарт (нова версія)'):t('新建标准资料','Create standard','Створити стандарт')),multilingual(t('标准名称','Standard name','Назва стандарту'),value.name,name=>{value.name=name;changedStandard();},false,language));
  const scalar=(key:string,label:string,initial:string)=>field(label,input(editor.raw[key]??initial,text=>{editor.raw[key]=text;changedStandard();}));
  if(editor.kind==='techniques'){const technique=value as StandardTechnique;form.append(field(t('技法类型','Technique type','Тип техніки'),select(technique.kind,[['cut',t('切配','Cut','Нарізання')],['heat',t('加热','Heat','Нагрівання')],['pretreat',t('预处理','Pretreat','Попередня обробка')]],kind=>{technique.kind=kind as StandardTechnique['kind'];changedStandard();})),multilingual(t('技法说明','Technique notes','Примітки техніки'),technique.note,note=>{if(Object.keys(note).length)technique.note=note;else delete technique.note;changedStandard();},true,language));}
  else{const ingredient=value as StandardIngredient;form.append(field(t('基准单位（留空为未知）','Base unit (blank is unknown)','Базова одиниця (порожньо — невідомо)'),select(ingredient.baseUnit||'',[['',t('未知','Unknown','Невідомо')],['g','g'],['ml','ml'],['pcs','pcs']],unit=>{if(unit)ingredient.baseUnit=unit as StandardIngredient['baseUnit'];else delete ingredient.baseUnit;changedStandard();})),field(t('材料类型','Ingredient role','Роль інгредієнта'),select(ingredient.role||'',[['',t('未知','Unknown','Невідомо')],['main',t('主料','Main','Основний')],['seasoning',t('调料','Seasoning','Приправа')]],role=>{if(role)ingredient.role=role as StandardIngredient['role'];else delete ingredient.role;changedStandard();})),scalar('yield',t('净料率（0–1，未知留空；pcs 不设）','Yield (0–1, blank unknown; omit for pcs)','Вихід (0–1, невідоме порожнє; не для pcs)'),ingredient.yield===undefined?'':String(ingredient.yield)),sourceFields(t('净料率的出处','Where the yield comes from','Звідки вихід'),()=>ingredient.yieldSource,source=>{if(source)ingredient.yieldSource=source;else delete ingredient.yieldSource;},t,sourceChanged),scalar('pcsToGram',t('每个克数（未知留空）','Grams per piece (blank unknown)','Грами на штуку (невідоме порожнє)'),ingredient.pcsToGram===undefined?'':String(ingredient.pcsToGram)),sourceFields(t('每个多少克的出处','Where grams per piece comes from','Звідки грами на штуку'),()=>ingredient.pcsToGramSource,source=>{if(source)ingredient.pcsToGramSource=source;else delete ingredient.pcsToGramSource;},t,sourceChanged),scalar('supplier',t('供应商（未知留空）','Supplier (blank unknown)','Постачальник (невідоме порожнє)'),ingredient.purchase?.supplier||''),scalar('packSize',t('每包装净含量','Quantity per package','Кількість в упаковці'),ingredient.purchase?.packSize===undefined?'':String(ingredient.purchase.packSize)),field(t('包装单位','Package unit','Одиниця упаковки'),select(editor.raw.packUnit??ingredient.purchase?.packUnit??'',[['',t('未知','Unknown','Невідомо')],...['g','kg','ml','l','pcs','pack','tbsp','tsp','pinch','to-taste'].map(unit=>[unit,unit]as[string,string])],unit=>{editor.raw.packUnit=unit;changedStandard();})),scalar('minPacks',t('最小包装数（可留空）','Minimum packages (optional)','Мінімум упаковок (необов’язково)'),ingredient.purchase?.minPacks===undefined?'':String(ingredient.purchase.minPacks)),scalar('price',t('参考价格（未知留空）','Reference price (blank unknown)','Довідкова ціна (невідоме порожнє)'),ingredient.purchase?.lastPrice===undefined?'':String(ingredient.purchase.lastPrice.amount)),field(t('币种','Currency','Валюта'),select(editor.raw.currency??ingredient.purchase?.lastPrice?.currency??'',[['',t('未知','Unknown','Невідомо')],...['CNY','USD','UAH','EUR'].map(unit=>[unit,unit]as[string,string])],unit=>{editor.raw.currency=unit;changedStandard();})));const stock=h('input',{type:'checkbox'});stock.checked=!!ingredient.trackStock;stock.addEventListener('change',()=>{ingredient.trackStock=stock.checked;changedStandard();});form.append(h('label',{},stock,t('记录现有量','Track on hand','Облік залишку')),scalar('onHand',t('现有量（基准单位，未知留空）','On hand (base unit, blank unknown)','Залишок (базова одиниця, невідоме порожнє)'),ingredient.onHand===undefined?'':String(ingredient.onHand)));}
  const save=button(t('保存标准资料新版本','Save standard version','Зберегти версію стандарту'),()=>{
   try{let body=structuredClone(value);if(editor.kind==='ingredients'){const ingredient=body as StandardIngredient;const number=(key:string,original:number|undefined)=>{const raw=editor.raw[key];if(raw===undefined)return original;if(!raw.trim())return undefined;const parsed=Number(raw);if(!Number.isFinite(parsed))throw new KnowledgeError('Invalid numeric standard field: '+key,400,'INVALID_INGREDIENT');return parsed;};for(const key of ['yield','pcsToGram','onHand']as const){const n=number(key,ingredient[key]);if(n===undefined)delete ingredient[key];else ingredient[key]=n;}
    // A source belongs to a value (KB #182): never send one alone or half filled.
    for(const [key,source]of [['yield',ingredient.yieldSource],['pcsToGram',ingredient.pcsToGramSource]]as const)if(source&&(ingredient[key]===undefined||!sourceComplete(source)))throw new KnowledgeError('Value source needs its value and who/when or a rule ID: '+key,400,'VALUE_SOURCE_INCOMPLETE');
    const supplier=(editor.raw.supplier??ingredient.purchase?.supplier??'').trim(),packSize=number('packSize',ingredient.purchase?.packSize),packUnit=editor.raw.packUnit??ingredient.purchase?.packUnit??'',minPacks=number('minPacks',ingredient.purchase?.minPacks),price=number('price',ingredient.purchase?.lastPrice?.amount),currency=editor.raw.currency??ingredient.purchase?.lastPrice?.currency;
    if(supplier||packSize!==undefined||packUnit||minPacks!==undefined||price!==undefined||currency){if(!supplier||packSize===undefined||!packUnit)throw new KnowledgeError('Complete supplier, package size and unit or leave all unknown',400,'INVALID_INGREDIENT');if((price===undefined)!==!currency)throw new KnowledgeError('Reference price needs both amount and currency, or both unknown',400,'INVALID_INGREDIENT');ingredient.purchase={supplier,packSize,packUnit,...(minPacks===undefined?{}:{minPacks}),...(price===undefined?{}:{lastPrice:{amount:price,currency:currency as 'CNY'}})};}else delete ingredient.purchase;
   }if(editor.id&&!editor.etag)throw new KnowledgeError('Read the current standard before editing',428,'PRECONDITION_REQUIRED');void write(editor.kind,createAttempt(`/${editor.kind}${editor.id?'/'+editor.id:''}`,editor.id?'PUT':'POST',body,editor.etag));
   }catch(error){s.error=error;repaint();}
  },true);save.disabled=blocked();const close=button(t('关闭标准资料编辑','Close standard editor','Закрити редактор стандарту'),()=>{if(editor.dirty&&!window.confirm(t('放弃这份标准资料输入？','Discard this standard input?','Відкинути введені дані стандарту?')))return;s.editor=undefined;repaint();});close.disabled=blocked();form.append(save,close);return form;
 }
}
/** Explicit row selection; a name only suggests a standard and never binds it. */
export function kitchenFields(draft:Draft,ctx:PageCtx,changed:(repaint?:boolean)=>void,ingredientIndex?:number,stepIndex?:number,language?:PageCtx['lang']):HTMLElement {
 const s=states.get(draft),t=words(ctx.lang),row=ingredientIndex===undefined?undefined:draft.recipe.ingredients?.[ingredientIndex],step=stepIndex===undefined?undefined:draft.recipe.steps?.[stepIndex];
 // Kitchen fields need format 2 at least; never step a format 3 recipe back down (409 FORMAT_DOWNGRADE).
 const update=(repaint=false)=>{if(draft.recipe.recipeFormatVersion!=='3')draft.recipe.recipeFormatVersion='2';changed(repaint);};
 const fields=h('div',{class:'kb-kitchen-fields'});
 const technique=(value:string|undefined,change:(id:string)=>void)=>field(t('标准技法（明确选择）','Standard technique (explicit choice)','Стандартна техніка (явний вибір)'),select(value||'',[['',t('未指定 / 未知','Unspecified / unknown','Не визначено / невідомо')],...(s?.techniques||[]).map(item=>[item.id,title(item.name,ctx.lang)]as[string,string]),...(value&&!s?.techniques.some(item=>item.id===value)?[[value,t('已选，正在读取','Chosen; loading','Вибрано; завантаження')]as[string,string]]:[])],change));
 if(row){
  const selected=pendingUnits.get(row)??{};
  if(language)pendingUnits.set(row,selected);
  // A person's 不绑定 stands until a new choice or 恢复自动匹配: no 按名字建议 for that row (bc59641).
  const saved=s?.bindings?.get(row.id),decided=!row.ingredientId&&saved?.state==='unbound';
  const items=s?.ingredients||[],suggested=row.ingredientId||decided?undefined:suggestion(row,items);
  // Choosing a standard is an edit saved with the recipe; 明确不绑定 and 恢复自动匹配 are decisions recorded at once (bc59641).
  // Decisions only where this person could read the saved row states: a purchase account sees none and offers none.
  const onSaved=!!s?.decide&&!!s?.bindings&&!!draft.detail?.recipe.ingredients?.some(item=>item.id===row.id);
  const options:[string,string][]=decided?[['',t('人工明确不绑定：单独一行，不参与合并','Not linked by a person: its own line, never merged','Без прив’язки за рішенням людини: окремий рядок, не об’єднується')],...items.map(item=>[item.id,standardLabel(item,ctx.lang,t)]as[string,string])]:standardOptions(row,items,ctx.lang,t);
  if(onSaved&&saved?.state!=='unbound')options.push(['__unbind__',t('明确不绑定：单独一行，不参与合并（立即记录）','Explicitly not linked: its own line, never merged (recorded now)','Явно без прив’язки: окремий рядок, не об’єднується (фіксується одразу)')]);
  if(onSaved&&(saved?.state==='unbound'||(saved?.state==='bound'&&saved.by==='person')))options.push(['__auto__',t('恢复自动匹配（立即记录）','Back to automatic matching (recorded now)','Повернути автоматичне зіставлення (фіксується одразу)')]);
  fields.append(field(t('对应的标准食材','Standard ingredient','Стандартний інгредієнт'),select(row.ingredientId||'',options,id=>{
    if(id==='__unbind__'||id==='__auto__'){s?.decide?.(row.id,id==='__unbind__'?'unbind':'auto');return;}
    if((row.ingredientId??'')!==id)resetIngredientCut(row);
    delete selected.qty;if(id)row.ingredientId=id;else delete row.ingredientId;update(true);
  })));
  if(suggested)fields.append(h('p',{class:'kb-muted','data-testid':'standard-suggestion'},t(`按名字建议：${title(suggested.name,ctx.lang)}，还没选`,`Suggested by name: ${title(suggested.name,ctx.lang)}, not chosen yet`,`Пропозиція за назвою: ${title(suggested.name,ctx.lang)}, ще не вибрано`),nameUnsure(row)?t(' · 名称待核，先看原话',' · Name unclear; check the original wording first',' · Назва неточна; спершу перевірте оригінал'):''));
  // ADR-0012 §4: net amount per serving, in the bound standard's base unit.
  const base=items.find(item=>item.id===row.ingredientId)?.baseUnit;let unit:string=row.qty?.unit??selected.qty??base??'';
  const units=[...new Set(['g','ml','pcs',...(unit?[unit]:[])])];
  fields.append(h('fieldset',{class:'kb-canteen','data-testid':'canteen-qty'},h('legend',{},t('食堂用量：每份净料','Canteen amount: net, per serving','Кількість для їдальні: чиста вага на порцію')),
   h('div',{class:'kb-grid'},field(t('每份多少（不知道就留空）','Per serving (blank if unknown)','На порцію (порожньо, якщо невідомо)'),input(row.qty?.value??'',text=>{if(text.trim())row.qty={value:text.trim(),unit:unit as QtyUnit};else {selected.qty=unit;delete row.qty;}update();})),
    field(t('单位','Unit','Одиниця'),select(unit,[['',t('选单位','Choose a unit','Виберіть одиницю')],...units.map(item=>[item,item]as[string,string])],next=>{
      unit=next;
      if(row.qty){row.qty.unit=next as QtyUnit;delete selected.qty;update(true);}
      else if(language){selected.qty=next;changed(true);}
      else update(true);
    }))),
   h('p',{class:'kb-muted'},!base?t('先选对应的标准食材，单位跟它走。','Choose the standard ingredient first; the unit follows it.','Спершу виберіть стандартний інгредієнт; одиниця — як у нього.'):unit&&unit!==base?t(`单位要跟标准食材一样：${base}。不一样，采购算不出来。`,`Use the standard ingredient’s unit: ${base}. Otherwise purchasing can’t work it out.`,`Потрібна одиниця стандартного інгредієнта: ${base}. Інакше закупівлю не розрахувати.`):t(`单位跟标准食材走：${base}`,`Unit follows the standard ingredient: ${base}`,`Одиниця як у стандартного інгредієнта: ${base}`)),
   sourceFields(t('用量的出处','Where the amount comes from','Звідки кількість'),()=>row.qtySource,source=>{if(source)row.qtySource=source;else delete row.qtySource;},t,update)));
  const prep=()=>row.kitchenPrep??={};const prune=()=>{if(row.kitchenPrep&&!Object.keys(row.kitchenPrep).length)delete row.kitchenPrep;update();};
  let leadUnit:LeadTime['unit']=row.kitchenPrep?.leadTime?.unit??selected.lead??'min';
  fields.append(technique(row.kitchenPrep?.techniqueId,id=>{if(id)prep().techniqueId=id;else if(row.kitchenPrep)delete row.kitchenPrep.techniqueId;prune();}),field(t('厨房准备时机','Kitchen preparation timing','Час кухонної підготовки'),select(row.kitchenPrep?.timing||'',[['',t('未知','Unknown','Невідомо')],['day-before',t('前一天准备','Day before','Напередодні')],['morning',t('当天上午准备','Morning','Вранці')],['before-service',t('餐前准备','Before service','До подачі')]],timing=>{if(timing)prep().timing=timing as 'day-before'|'morning'|'before-service';else if(row.kitchenPrep)delete row.kitchenPrep.timing;prune();})),
   h('div',{class:'kb-grid'},field(t('提前多久（腌、泡、醒；不知道就留空）','How far ahead (marinate, soak, rest; blank if unknown)','За скільки наперед (маринувати, замочити; порожньо, якщо невідомо)'),input(row.kitchenPrep?.leadTime?.value??'',text=>{if(text.trim())prep().leadTime={value:text.trim(),unit:leadUnit};else if(row.kitchenPrep){selected.lead=leadUnit;delete row.kitchenPrep.leadTime;}prune();})),
    field(t('时间单位','Time unit','Одиниця часу'),select(leadUnit,[['min',t('分钟','minutes','хвилин')],['h',t('小时','hours','годин')],['d',t('天','days','днів')]],next=>{
      leadUnit=next as LeadTime['unit'];
      if(row.kitchenPrep?.leadTime){row.kitchenPrep.leadTime.unit=leadUnit;delete selected.lead;update();}
      else if(language)selected.lead=leadUnit;
      else update();
    }))),
   field(t('厨房切配尺寸（未知留空）','Kitchen cut size (blank unknown)','Розмір нарізання (невідоме порожнє)'),input(row.kitchenPrep?.size||'',size=>{if(size.trim())prep().size=size;else if(row.kitchenPrep)delete row.kitchenPrep.size;prune();})),multilingual(t('厨房准备补充说明','Kitchen preparation notes','Примітки кухонної підготовки'),row.kitchenPrep?.note,note=>{if(Object.keys(note).length)prep().note=note;else if(row.kitchenPrep)delete row.kitchenPrep.note;prune();},true,language));}
 if(step)fields.append(technique(step.techniqueId,id=>{if(id)step.techniqueId=id;else delete step.techniqueId;update();}));return fields;
}

/** Use the editor's existing classification read only while its version, row and binding still match. */
export function ingredientHint(draft: Draft, row: Ingredient): IngredientLine {
  const s = states.get(draft), raw = { name: row.name };
  if (!s?.bindingsVerified || s.bindingsVersion !== draft.detail?.version) return raw;
  const link = s.bindings?.get(row.id);
  if (!link || row.ingredientId !== link.ingredientId) return raw;
  if (link.state === 'bound' && link.standardName) return { ...raw, state: 'bound', standard: { zh: link.standardName } };
  if (link.state === 'proposed') return { ...raw, state: 'proposed' };
  return link.state === 'unbound' || link.reason ? { ...raw, state: 'undetermined' } : raw;
}

/** bc59641: the collapsed row shows whether it is bound and to what; a person's 不绑定 differs from never bound. */
export function bindingBadge(draft:Draft,row:Ingredient,ctx:PageCtx):HTMLElement{
 const s=states.get(draft),t=words(ctx.lang),saved=s?.bindings?.get(row.id),before=draft.detail?.recipe.ingredients?.find(item=>item.id===row.id);
 const name=(id:string)=>{const item=s?.ingredients.find(choice=>choice.id===id);return item?title(item.name,ctx.lang):saved?.ingredientId===id&&saved.standardName?saved.standardName:t('标准食材','standard ingredient','стандартний інгредієнт');};
 const unsaved=!!before&&(before.ingredientId??'')!==(row.ingredientId??'');
 let state:RowBinding['state'],text:string;
 if(row.ingredientId){state='bound';text=t(`已绑定：${name(row.ingredientId)}`,`Linked: ${name(row.ingredientId)}`,`Прив’язано: ${name(row.ingredientId)}`);}
 else if(!unsaved&&saved?.state==='unbound'){state='unbound';text=t('人工不绑定','Not linked (by a person)','Без прив’язки (рішення людини)');}
 else if(!unsaved&&saved?.state==='proposed'){state='proposed';text=t(`建议：${saved.standardName}，待采纳`,`Suggested: ${saved.standardName}, awaiting adoption`,`Пропозиція: ${saved.standardName}, чекає на схвалення`);}
 else{state='none';text=t('未绑定','Not linked','Без прив’язки');}
 if(unsaved)text+=t('（未保存）',' (unsaved)',' (не збережено)');
 const by=!unsaved&&state==='bound'&&saved?.state==='bound'?saved.by:undefined;
 const how=by==='person'?t('人工选择','chosen by a person','вибрала людина'):by==='rule'?t('已采纳的映射','an adopted mapping','схвалене зіставлення'):by==='existing'?t('原有绑定','an earlier link','попередня прив’язка'):undefined;
 return h('span',{class:`kb-binding kb-binding-${state}`,'data-testid':'row-binding','data-state':state,...(how?{title:how}:{})},text);
}
