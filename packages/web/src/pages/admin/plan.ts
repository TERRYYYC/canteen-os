/** Team plan page. D0 design: docs/design/team-meals-pages/. */
import './plan.css';
import { weekStartOfPlanId, datedPlanIdOfDate, type MealType, type AnyMenuPlan } from '@canteenos/core';
import { getTeamMealsApi, type TeamMealsApi, type TeamCatalog } from '../../api/team-meals';
import { createCatalogNames } from '../catalog-names';
import { ApiError, type Source } from '../../api/types';
import { createAttempt, getKnowledgeApi, KnowledgeError, withMachine, type Attempt, type I18n, type MachineLangs, type Materialization, type MaterializationCheck, type createKnowledgeApi } from '../../api/knowledge';
import { apiMessage, contractErrorText } from '../../admin/kit';
import { bindDraftStore } from '../../admin/store';
import { h, replace } from '../../dom';
import { pick } from '../../i18n';
import type { PageCtx } from '../../types';
import { adminHref } from '../admin';
import { text, action, field, status, onDetached } from '../team-ui';
import { compareMealTime, createPlanForm, toSavePlan, planHints } from './plan-form';
import {archivedRecipe} from './plan-refusals';
import { displayDate, displayDateRange } from '../../display-date';
import {hrefOf} from '../../router';
import {planHref} from '../../plan-selection';
import {registerAuxiliaryEdits,type AuxiliaryEditHandle,type AuxiliaryOperation} from '../../view-models/reload-safety';
import {currentPlan,selectPlan} from './plan-context';
import {SYSTEM_REVIEWER,SYSTEM_NOTE} from './knowledge/review-label';
import {recordValue} from '../record-display';
import {localDateIso} from '../../local-date';
import {canAccessFavorites} from '../../admin/local-access';
import {matchesDishTags, readDishTags, tagChips, tagFilters, tagIndex, tagsForChoice,
  type TaggedDish, type TagFilter} from './knowledge/dish-tags';
import type {WeeklyHost,WeeklyState} from './plan-weekly';
export { createPlanForm } from './plan-form';
// toSavePlan intentionally remains local: the regression probe exercises the real page serializer.
void toSavePlan;
const meals:MealType[]=['breakfast','lunch','dinner'];
// Import sorts days and meal types, but preserves row order within each meal.
// Track that position across all dishes, even if two lunches are byte-identical.
type Slot = {date:string;mealType:MealType};
type SelectedRow = Slot & {position:number};
interface AddedSelection {
  readonly navigationId?:symbol;
  readonly dish:string;
  rows:readonly SelectedRow[];
  submitted?:{generation:number;rows:readonly SelectedRow[]};
}
const sameSlot=(a:Slot,b:Slot)=>a.date===b.date&&a.mealType===b.mealType;
/** Two plan rows with the same content, whatever order their keys were written in. */
const sameRow=(a:object,b:object)=>{const flat=(row:object)=>JSON.stringify(Object.entries(row).sort(([x],[y])=>x<y?-1:x>y?1:0));return flat(a)===flat(b);};
/** A newly chosen fixed dish still read for its archive state, with the row exactly as the cook left it. */
interface Swap { token:number; dishRef:string; row:AnyMenuPlan['meals'][number] }
function selectedRow(list:AnyMenuPlan['meals'],index:number):SelectedRow {
  const {date,mealType}=list[index]!;
  const position=list.slice(0,index).filter(row=>sameSlot(row,{date,mealType})).length;
  return {date,mealType,position};
}
/** What a refused first save said, to find the candidate to choose once the lists are read again. */
interface Renewal { id?:string; source?:string; code:string; digest?:string }
interface View { /** The cook picked a day (calendar or date field): the first read of the dish list keeps it. */ dateChosen?:boolean;
  /**
   * Rows whose newly chosen fixed dish is still read for its archive state: the latest choice on each row, by the row's
   * index now (it follows the row when an earlier row is removed or an import sorts the rows), with the row exactly as the
   * cook left it (the servings the cook edits since included). The choice is laid only on that row as it is.
   */
  swaps?:Map<number,Swap>;
  /** Add's choice was replaced by the newer version of the same inbox candidate after a refused save. */
  addRenewed?:{from:string;to:string};
  /** The lists could not be read after a refused save, or showed no newer version: the refusal stays, with a re-read. */
  renewFailed?:{choice:string;info:Renewal};
  /** A save held back on this draft revision: newly referenced fixed dishes whose recipe is archived or unreadable. */
  saveHeld?:{generation:number;rows:{dishRef:string;error:unknown}[]};
  /** Reading archive states before a save. */
  saveChecking?:boolean;
  /** The incoming recipe link was handled once on this visit, even if save has since cleared addedSelection. */
  handledLink?:Pick<AddedSelection,'navigationId'|'dish'>;
  /** A swap refused on the draft revision it was tried on (an archived recipe, or its state could not be read). */
  swapRefused?:{index:number;error:unknown;generation:number}; preview?:boolean; weeklyOpen?:boolean; weekly?:WeeklyState; weeklyNotice?:number; editing?:number; addExpanded?:boolean; moreOpen?:boolean; freshCatalog?:{base:string;value:TeamCatalog}; pendingSelection?:string; addedSelection?:AddedSelection; range:'all'|'day'|'week'; date:string; invalid:Map<number,string>; addDate:string; addMeal:MealType; addDish:string; addBaseline:readonly [string,MealType,string]; initialized:boolean; generation:number; reads:number }
export interface PlanAuxiliaryState { readonly ownerId:string; readonly identity:{readonly kind:'plan';readonly id:string}; readonly generation:number; readonly dirty:boolean; readonly phase:'idle'|'busy' }
// A destination alone is a way to browse. Only a chosen dish can be waiting to be added.
const addPending=(view:View)=>!!view.addDish&&(view.addDate!==view.addBaseline[0]||
  view.addMeal!==view.addBaseline[1]||view.addDish!==view.addBaseline[2]);
/** #202: besides catalog dishes, Add offers saved recipes and inbox candidates and fixes them on the way in with existing calls. */
type KnowledgeClient=Pick<ReturnType<typeof createKnowledgeApi>,'request'|'send'|'materializationAttempt'>;
/** `source` names the inbox source a candidate belongs to (item id, or the Douyin link the Mac purchase view keeps). */
interface Choice { value:string; id:string; title:I18n; version?:number; digest?:string; source?:string }
interface Choices { auth:number; recipes:Choice[]; candidates:Choice[]; truncated:boolean; byCandidate:Map<string,Choice> }
/**
 * One knowledge write per choice. An unconfirmed one keeps its request and key, so another click verifies it instead of writing again.
 * `fixed` is a confirmed fix the catalog has not shown yet: another click only reads the catalog again.
 */
interface Fix { attempt?:Attempt; ticket?:AuxiliaryOperation; unknown:boolean; error?:unknown; fixed?:string }
interface Fixing { busy:boolean; fixes:Map<string,Fix>; /** Busy reading a recipe's archive state before adding. */ checking?:boolean }
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHOICE_PAGES=10;
const recipeChoice=(id:string,version:number)=>`recipe:${id}:${version}`;
const knowledgeChoice=(value:string)=>/^(?:recipe|candidate):/.test(value);
const rawPending=(view:View)=>view.invalid.size>0||addPending(view);
const planRange=(plan:AnyMenuPlan|null|undefined)=>plan?.schemaVersion==='3'?plan.dateRange:undefined;
const inPlanRange=(date:string,range:NonNullable<ReturnType<typeof planRange>>)=>range.start<=range.end&&date>=range.start&&date<=range.end;
type Placement={date:string;mealType:string;dishRef:string};
/** Dishes of the rows a draft holds more often than the saved plan, counted by date, meal and dish, as the Worker's plan guard counts. */
const newPlacements=(saved:readonly Placement[]|undefined,draft:readonly Placement[]):string[]=>{
  const slot=(m:Placement)=>`${m.date}|${m.mealType}|${m.dishRef}`,before=new Map<string,number>(),seen=new Map<string,number>(),refs:string[]=[];
  for(const m of saved??[])before.set(slot(m),(before.get(slot(m))??0)+1);
  for(const m of draft){const n=(seen.get(slot(m))??0)+1;seen.set(slot(m),n);if(n>(before.get(slot(m))??0))refs.push(m.dishRef);}
  return refs;
};

/** An injected API changes transport only; browser fixtures still execute this production page. Without knowledge, Add offers catalog dishes only. */
export function createPlanRenderer(api:TeamMealsApi,knowledge?:()=>KnowledgeClient) {
  const views=new Map<string,View>();
  const auxiliary=new WeakMap<View,AuxiliaryEditHandle>();
  const fixing=new WeakMap<View,Fixing>();
  let swapTokens=0;
  // Versions the Worker confirmed fixed, with their snapshot: immutable for this account, Worker and repository.
  const proven=new Map<string,string>();
  let choices:Choices|undefined,choicesError:unknown;
  // The plan page in front: a knowledge write that ends after its own page was left repaints this one instead.
  let repaint:()=>void=()=>{};
  let cleanup:()=>void=()=>{}, renderSequence=0,rawGeneration=0;
  const touch=(view:View)=>{view.generation=++rawGeneration;};
  const createForm=()=>createPlanForm(api,{remapRows(id,order,named){
    const view=views.get(id);if(!view)return ()=>{};
    const previous=view.invalid,swaps=view.swaps,editing=view.editing;
    if(editing!==undefined){
      const index=order.indexOf(editing);
      view.editing=index<0||named?.[index]?undefined:index;
    }
    view.invalid=new Map(order.flatMap<[number,string]>((old,index)=>previous.has(old)?[[index,previous.get(old)!]]:[]));
    // A choice still checked follows its row through the import's sort. A row an import line names takes the import's dish,
    // the newer choice, so its check ends there, even when the row keeps its place and its content (Astra's review of fd975c8).
    if(swaps)view.swaps=new Map(order.flatMap<[number,Swap]>((old,index)=>!named?.[index]&&swaps.has(old)?[[index,swaps.get(old)!]]:[]));
    touch(view);
    return ()=>{view.invalid=previous;view.swaps=swaps;view.editing=editing;touch(view);};
  },beginRead(id){
    const view=views.get(id),handle=view&&auxiliary.get(view);
    if(!view||!handle)throw new Error('Plan read owner is not registered');
    const ticket=handle.beginOperation('read');view.reads++;touch(view);
    return {finish(failed){view.reads--;touch(view);handle.settleOperation(ticket,failed?'failed':'completed');}};
  }});
  let form=createForm(),auth=api.sessionKey();
  let previewModule:typeof import('./plan-preview')|undefined;
  let weeklyModule:typeof import('./plan-weekly')|undefined;
  async function renderPlan(el:HTMLElement,ctx:PageCtx,rest:string):Promise<void> {
    const drafts=bindDraftStore(api);
    cleanup(); const renderTicket=++renderSequence;
    if(auth!==api.sessionKey()){
      form.session.getState();
      for(const view of views.values())auxiliary.get(view)?.dispose();
      views.clear();form=createForm();auth=api.sessionKey();choices=undefined;choicesError=undefined;
    }
    const owner=form, lang=ctx.lang, tr=(key:Parameters<typeof text>[1])=>text(lang,key);
    const L=(zh:string,en:string,uk:string)=>lang==='zh'?zh:lang==='en'?en:uk;
    const ordinalEn=(n:number)=>`${n}${n%100>=11&&n%100<=13?'th':['th','st','nd','rd'][n%10]??'th'}`;
    const [routeId,actionName,selectedDishRef]=rest.split('/');
    const id=routeId||currentPlan(ctx,api).id||datedPlanIdOfDate(localDateIso())||'';
    const selectedDish=actionName==='select'&&selectedDishRef&&/^kb-[0-9a-f]{32}-v[1-9][0-9]*$/.test(selectedDishRef)?selectedDishRef:null;
    if(!/^[a-z][a-z0-9-]*$/.test(id)){el.append(h('p',{role:'alert'},tr('error')));ctx.setReloadCoverage?.('read-only');return;}
    el.classList.add('tm-page');el.classList.add('tm-plan');
    const heading=h('h2',{class:'tm-plan-sr'},tr('plan'));
    // The unsaved reminder is appended to the outlet itself, after the footer links: sticky can only move inside its
    // containing block, so it needs the whole page (like .adm-dish-bottom inside its form), not a wrapper of its own height.
    const body=h('div',{}),reminder=h('p',{class:'tm-plan-unsaved'});
    // The local shell already has the menu tabs and the import action for this plan.
    if(ctx.refreshLocalPublication)el.append(heading,body);
    else el.append(body,h('div',{class:'tm-head'},h('a',{href:adminHref()},tr('back')),heading,h('a',{href:adminHref('plan',id,'import')},tr('import'))));
    if(api.mode==='unconfigured'){body.append(h('div',{class:'tm-status',role:'status'},tr('unconfigured')));ctx.setReloadCoverage?.('read-only');return;}
    let catalog:TeamCatalog|null=null,loadError:unknown=null,remote:Source<AnyMenuPlan>|null|undefined;
    // ADR-0013 §3: frozen KB dishes show their same-version English/Ukrainian names; nothing saved changes.
    const catalogNames=createCatalogNames(api,()=>repaint?.());
    let compareError:unknown=null,comparing=false,contextId=0;
    let initialized=false,boundKey:string|undefined,requestedKey:string|undefined;
    let previewLoading=false,previewError:unknown=null,choicesLoading=false,weeklyLoading=false,weeklyError:unknown=null;
    // Repeat hints of the draft being painted: computed once per paint, read by each row.
    let hints:ReturnType<typeof planHints>|undefined;
    const photos=new Map<string,{url?:string;failed?:boolean}>();
    const disposePhotos=()=>{for(const photo of photos.values())if(photo.url)URL.revokeObjectURL(photo.url);photos.clear();};
    const today=localDateIso();
    const weekStart=weekStartOfPlanId(id,today);
    const defaultDate=weekStart&&/^week-\d{4}-\d{1,2}$/.test(id)&&today>=weekStart&&today<=shift(weekStart,6)?today:weekStart??today;
    const view:View=views.get(id)??{range:'all',date:defaultDate,invalid:new Map(),addDate:defaultDate,addMeal:'lunch',addDish:'',addBaseline:[defaultDate,'lunch',''],initialized:false,generation:++rawGeneration,reads:0};views.set(id,view);
    // The draft survives navigation. A new visit owns a different one-time link.
    if(view.handledLink&&(view.handledLink.navigationId!==ctx.navigationId||view.handledLink.dish!==selectedDish)){
      view.handledLink=undefined;view.pendingSelection=undefined;
    }
    if(view.addedSelection&&(view.addedSelection.navigationId!==ctx.navigationId||view.addedSelection.dish!==selectedDish))view.addedSelection=undefined;
    if(!auxiliary.has(view))auxiliary.set(view,registerAuxiliaryEdits({ownerId:`plan-buffer/${id}`,identity:{kind:'plan',id},boundary:api,operationTracking:'tickets',
      read:()=>({generation:view.generation,dirty:rawPending(view),phase:view.reads?'busy':'idle'})}));
    const isLive=()=>renderTicket===renderSequence&&el.isConnected&&owner===form&&auth===api.sessionKey();
    // A newly fixed recipe can be newer than the plan being edited. Reuse that
    // exact catalog on redraw, but only while the plan's save baseline is unchanged.
    const sourceKey=()=>owner.session.getState().source?.commit??'current-unsaved';
    // Bind what actually arrived, never whichever source happens to be current after an await.
    const catalogKey=(value:TeamCatalog|null)=>sourceKey()==='current-unsaved'?'current-unsaved':value?.commit;
    /**
     * The draft was replaced as a whole (the remote plan adopted after a conflict, or an imported plan): what this page held
     * for the rows of the draft it replaces goes with it. A swap still checked for one of those rows is ended, so its late
     * answer, allowed or refused, never reaches the new draft (Astra's review of 1481f91).
     */
    const draftReplaced=()=>{view.editing=undefined;view.addedSelection=undefined;view.swapRefused=undefined;if(view.swaps?.size){view.swaps=undefined;touch(view);}};
    const imported=()=>{draftReplaced();drafts.clearDraftPlan(id);};
    // Adding a dish holds the page from its first request until the dish is in the plan or definitely not (fixAndAdd).
    // A save in between wrote the plan without it and said it was saved, so Save and the save itself both wait.
    const adding=()=>!!fixing.get(view)?.busy;
    // A row's swap waits for its dish's archive state; until then the draft still has the old dish (review of 7fc818b).
    const swapping=()=>!!view.swaps?.size;
    async function persist(context:number,action:'save'|'reconcileUnknown'){
      if(action==='save'){
        if(view.saveChecking)return;
        // Transient page state, not an edit of the buffer: no touch.
        view.saveChecking=true;paint();
        let held:{dishRef:string;error:unknown}[]|null;
        try{held=await newlyHeld(context);}finally{view.saveChecking=false;}
        if(held===null){paint();return;}
        if(held.length){view.saveHeld={generation:owner.session.getState().generation,rows:held};paint();return;}
        view.saveHeld=undefined;
      }
      // Keep this right before the write: the archive check above is awaited, and Add is open meanwhile, so a dish
      // may have started to be added since. A retry is not held: it repeats the original request, not the plan as it is now.
      if(action==='save'&&(adding()||swapping()))return;
      const added=view.addedSelection;
      // A retry verifies the original request, even if rows have since been deleted.
      if(added&&action==='save'){
        const state=owner.session.getState();
        if(state.contextId===context&&!state.operationId)added.submitted={generation:state.generation,rows:added.rows};
      }
      const submitted=added?.submitted;
      const result=await owner.session[action](context);
      if(action==='save')heldByWorker();
      if(!added||!submitted||added!==view.addedSelection||!selectedDish||added.dish!==selectedDish||
        !result.operationId||owner!==form||auth!==api.sessionKey())return;
      // A language redraw makes the original callback stale. Only the exact write
      // recorded on this document can retire the link, including a verified retry.
      const {identity,lastSave,source}=owner.session.getState();
      if(identity?.id!==id||lastSave?.operationId!==result.operationId||lastSave.generation!==submitted.generation||!source)return;
      if(!submitted.rows.some(row=>source.content.meals.filter(meal=>sameSlot(meal,row))[row.position]?.dishRef===selectedDish))return;
      view.addedSelection=undefined;
      if(location.hash.split('?')[0]!==adminHref('plan',id,'select',selectedDish))return;
      if(ctx.planSelection?.consumeDish)ctx.planSelection.consumeDish(selectedDish);
      else if(isLive()&&typeof history!=='undefined')history.replaceState(history.state,'',adminHref('plan',id));
    }
    /**
     * knowledge-base.md (394f8d0): a dish fixed from the knowledge base comes into a plan anew only while its recipe is not
     * archived now, whichever way it came (Add, the weekly panel, a swapped row, an import). The save is where every new
     * reference meets: a row is new when its date, meal and dish occur more often than in the saved plan (a row moved to
     * another day or meal included), and each new fixed dish is read now; the saved plan's own rows, archived or not, and
     * edits that keep them (servings) stay as they are. The Worker applies the same rule to every write, so a recipe
     * archived after this read is still refused (422) and shown here. Null when the draft kept changing: nothing is saved.
     */
    async function newlyHeld(context:number):Promise<{dishRef:string;error:unknown}[]|null>{
      for(let round=0;round<3;round++){
        const s=owner.session.getState();
        if(s.contextId!==context||!s.draft)return [];
        const fresh=[...new Set(newPlacements(s.source?.content.meals as Placement[]|undefined,s.draft.meals))].filter(knowledgeDish);
        const held:{dishRef:string;error:unknown}[]=[];
        for(const ref of fresh){const error=await archiveCheck(ref);if(error!==undefined)held.push({dishRef:ref,error});}
        if(!isLive())return null;
        if(owner.session.getState().generation===s.generation)return held;
      }
      return null;
    }
    /** The Worker's refusal of new rows (archived, or the state unreadable), listed like the page's own check. */
    function heldByWorker():void{
      const s=owner.session.getState(),e=s.error;
      if(!e||(e.code!=='recipe_archived'&&e.code!=='recipe_archive_unreadable'))return;
      view.saveHeld={generation:s.generation,rows:e.errors.map(item=>{
        const at=/^\/meals\/(\d+)\/dishRef$/.exec(item.path),said=(item as {messages?:{zh?:string;en?:string;uk?:string}}).messages;
        return {dishRef:at?s.draft?.meals[Number(at[1])]?.dishRef??'':'',error:new KnowledgeError(item.message,e.status,item.code,undefined,said?[said]:[])};})};
      paint();
    }
    function paint() {
      catalogNames.load(catalog);
      if(!isLive())return;
      const s=owner.session.getState(),sameContext=contextId===s.contextId;contextId=s.contextId;
      if(s.identity?.id!==id){reminder.remove();replace(body,h('p',{role:'status'},tr('loading')),...(loadError?[h('p',{role:'alert'},apiMessage(loadError,lang)),action(tr('retry'),()=>void reloadCatalog())]:[]));return;}
      if(view.freshCatalog&&view.freshCatalog.base!==sourceKey())view.freshCatalog=undefined;
      if(view.freshCatalog){catalog=view.freshCatalog.value;boundKey=requestedKey=view.freshCatalog.base;}
      if(boundKey!==sourceKey()){catalog=null;disposePhotos();}
      if(initialized&&!catalog&&requestedKey!==sourceKey()){requestedKey=sourceKey();void reloadCatalog(false);}
      const focused=document.activeElement;
      const active=focused instanceof HTMLElement?focused.dataset.focus:undefined;
      const documentStatus=status(s,lang),output:HTMLElement[]=[];
      const compactStatus=!!ctx.refreshLocalPublication&&!!s.source&&!!s.draft&&
        (s.phase==='clean'||s.phase==='saved-but-unpublished');
      if(compactStatus)documentStatus.firstChild!.textContent=L('已保存','Saved','Збережено');
      const tools:HTMLElement[]=[];
      const version=documentStatus.querySelector('details');
      if(version){version.remove();version.classList.add('tm-plan-version');}
      if(s.draft){
        selectPlan(api,id,s.draft.name);
        ctx.planSelection?.select(id,s.draft.name);
        const dateRange=planRange(s.draft);
        const overview=hints=planHints(s.draft);
        const title=pick(s.draft.name,lang)||(dateRange?displayDateRange(dateRange.start,dateRange.end,lang):tr('plan'));
        // On the Mac the plan switcher above already names this week.
        const localRange=ctx.refreshLocalPublication&&dateRange&&!s.draft.name;
        output.push(h('header',{class:'tm-plan-heading'},h('h2',{class:localRange?'tm-plan-sr':undefined},title),
          dateRange&&s.draft.name?h('span',{},displayDateRange(dateRange.start,dateRange.end,lang)):null,
          h('p',{class:'tm-plan-overview'},L(`${overview.dishes} 道菜 · ${overview.different} 种 · 重复 ${overview.repeated} 种`,
          `${overview.dishes} ${overview.dishes===1?'dish':'dishes'} · ${overview.different} different · ${overview.repeated} repeated`,
          // Label-number pairs keep Ukrainian free of numeral agreement (1 страва / 2 страви / 5 страв).
          `Страв: ${overview.dishes} · різних: ${overview.different} · повторів: ${overview.repeated}`)),
          compactStatus?documentStatus:null));
        output.push(filters());
      }
      const starting=!s.source&&s.draft?.meals.length===0&&s.phase==='dirty';
      if(starting)documentStatus.firstChild!.textContent=L('先选餐次，再加菜。','Choose a meal, then add a dish.','Виберіть прийом їжі та додайте страву.');
      if(!compactStatus)output.push(documentStatus);
      // An adopted weekly suggestion is in the draft until the next save.
      if(view.weeklyNotice&&!s.dirty)view.weeklyNotice=undefined;
      if(view.weeklyNotice)output.push(h('p',{class:'tm-plan-note',role:'status','data-weekly-result':''},L(`已把 ${view.weeklyNotice} 道菜加进草稿，计划还没保存。`,
        `Added ${view.weeklyNotice} ${view.weeklyNotice===1?'dish':'dishes'} to the draft. The plan is not saved yet.`,`До чернетки додано страв: ${view.weeklyNotice}. План ще не збережено.`)));
      if(rawPending(view)){
        // C1 may be unchanged while page-owned inputs are still unapplied.
        if(s.phase==='clean'||s.phase==='saved-but-unpublished'){
            documentStatus.firstChild!.textContent=compactStatus&&!view.invalid.size
              ?L('待加菜','Dish pending','Страву ще не додано'):tr('dirty');
            documentStatus.classList.add('dirty');
        }
        // Explain unapplied choices below the Add button so the target stays put (#202).
        if(view.invalid.size>0)documentStatus.append(h('div',{'data-plan-raw-pending':'true'},h('p',{},tr('invalidServings'))));
      }
      if(loadError)output.push(h('div',{class:'tm-error',role:'alert'},apiMessage(loadError,lang),action(tr('retry'),()=>void reloadCatalog())));
      const listedRefusal=!!s.error&&(s.error.code==='recipe_archived'||s.error.code==='recipe_archive_unreadable')&&view.saveHeld?.generation===s.generation;
      if(s.error&&!listedRefusal)output.push(h('p',{class:'tm-error',role:'alert'},apiMessage(new ApiError(s.error.status,s.error.code,s.error.message,s.error.errors,s.error.retryAfter,s.error.reviewRequired),lang)));
      if(s.phase==='outcome-unknown'){
        const recover=action(tr('recover'),()=>void persist(s.contextId,'reconcileUnknown'));recover.disabled=s.recovering;output.push(recover);
      }
      if(s.phase==='conflict')output.push(conflict());
      if(s.draft){
        if(view.pendingSelection)output.push(h('div',{class:'tm-card',role:'status'},
          h('p',{},lang==='zh'?'添加栏已有尚未加入的选择；新菜暂未覆盖它。':lang==='en'?'The Add form has an unfinished choice; the new dish has not replaced it.':'У формі вже є незавершений вибір.'),
          action(lang==='zh'?'改选新菜':lang==='en'?'Choose new dish':'Вибрати нову страву',()=>{
            chooseDish(view.pendingSelection!);touch(view);paint();
          })));
        const plan=s.draft;
        const groups=new Map<string,number[]>();
        plan.meals.forEach((meal,index)=>{
          if(view.range==='day'&&meal.date!==view.date)return;
          if(view.range==='week'&&(meal.date<view.date||meal.date>shift(view.date,6)))return;
          const key=`${meal.date}|${meal.mealType}`;groups.set(key,[...(groups.get(key)??[]),index]);
        });
        const blanks=[...groups.values()].flat().filter(index=>plan.meals[index]!.plannedServings===undefined);
        if(blanks.length){
          const fill=action(L(`补为 1 份（当前 ${blanks.length} 道空白）`,
            `Set visible blanks to 1 (${blanks.length})`,`Вказати 1 порцію в порожніх полях на екрані (${blanks.length})`),()=>{
            if(!isLive()||!fill.isConnected||fill.disabled||view.invalid.size||owner.session.getState().generation!==s.generation)return;
            owner.fillMissingServings(blanks,s.contextId);
          });
          fill.setAttribute('data-focus','fill-servings');
          fill.disabled=!!s.operationId||s.phase==='conflict'||s.phase==='outcome-unknown'||!!view.saveChecking||
            !!view.invalid.size||adding()||swapping()||!!view.weekly?.adopting;
          output.push(h('div',{class:'tm-servings-note'},fill));
        }
        // Sort slot headings only. Edit, preview and save still use the original draft indices.
        const slots=[...groups.values()].map(indices=>({first:plan.meals[indices[0]!]!,indices}))
          .sort((a,b)=>compareMealTime(a.first,b.first));
        const showYear=slots[0]?.first.date.slice(0,4)!==slots.at(-1)?.first.date.slice(0,4);
        let day='';
        for(const {first:{date,mealType},indices} of slots){
          const label=displayDate(date,lang,{weekday:true,year:showYear});
          if(day!==date){
            day=date;
            output.push(h('h2',{class:'tm-plan-day-title'},h('time',{datetime:date},label)));
          }
          const size=indices.length;
          const count=L(`${size} 道`,`${size} ${size===1?'dish':'dishes'}`,`Страв: ${size}`);
          const headingId=`meal-${date}-${mealType}`;
          const button=action(L('加菜','Add','Додати'),()=>{
            if(!isLive()||!button.isConnected||adding()||!catalog)return;
            // Keep the matches but make room for the picker above the unsaved reminder.
            view.addExpanded=false;
            chooseSlot(date,mealType);
            addParts?.form.scrollIntoView?.({block:'start'});
            addParts?.dish.focus({preventScroll:true});
          });
          button.setAttribute('data-add-to',`${date}|${mealType}`);
          button.setAttribute('data-focus',`add-to-${date}-${mealType}`);
          button.setAttribute('aria-label',`${button.textContent} · ${label} · ${tr(mealType)}`);
          button.disabled=!catalog||adding();
          output.push(h('section',{class:'tm-plan-group','data-meal':mealType,'aria-labelledby':headingId},
            h('div',{class:'tm-meal-head'},h('h3',{id:headingId},h('span',{class:'tm-plan-sr'},label+' '),tr(mealType)),
              h('span',{class:'tm-meal-count'},count),
              h('span',{class:'tm-meal-servings','aria-hidden':'true'},L('份数','Servings','Порції')),button),
            ...indices.map(index=>row(index))));
        }
        if(!starting&&groups.size===0)output.push(h('p',{class:'tm-card'},tr('empty')));
        const save=action(tr('save'),()=>void persist(s.contextId,'save'),true);
        const dateRange=planRange(plan);
        const invalidPlanRange=!!dateRange&&(dateRange.start>dateRange.end||plan.meals.some(meal=>!inPlanRange(meal.date,dateRange)));
        save.disabled=(!s.source&&!plan.meals.length&&!!view.addDish)||!s.dirty||s.operationId!==null||s.phase==='conflict'||view.invalid.size>0||invalidPlanRange||adding()||swapping();
        if(invalidPlanRange)output.push(h('p',{class:'tm-error',role:'alert'},lang==='zh'?'有菜品日期不在计划日期范围内，请先改正。':lang==='en'?'A dish is outside the plan dates. Correct it before saving.':'Страва поза датами плану. Виправте дату перед збереженням.'));
        const readyToPublish=s.source&&!s.dirty&&!rawPending(view)&&(s.phase==='clean'||s.phase==='saved-but-unpublished');
        const publish=readyToPublish
          ?h('a',{class:'tm-button primary',href:planHref('admin','publish',id)},tr('publish'))
          :h('a',{class:'tm-button',role:'link','aria-disabled':'true'},tr('publish'));
        const purchase=s.source?h('a',{class:'tm-plan-purchase',href:hrefOf('purchase',`new/${id}/${view.range}${view.range==='all'?'':`/${view.date}`}`)},
          L('从已存计划建采购单','Shopping list from saved plan','Список закупів за збереженим планом')):null;
        // Choose the destination and add a dish before saving the plan.
        if(catalog)output.push(addForm());
        const viewMenu=ctx.refreshLocalPublication&&readyToPublish
          ?h('a',{class:'tm-button primary',href:planHref('menu','',id)},L('查看菜单','View menu','До меню')):null;
        if(viewMenu)publish.classList.remove('primary');
        output.push(h('div',{class:'tm-actions'},save,viewMenu,publish));
        if(view.saveChecking)output.push(h('p',{class:'tm-plan-note',role:'status'},L('正在核对新加入的菜谱状态……','Checking the newly added recipes…','Перевіряємо щойно додані рецепти…')));
        if(view.saveHeld&&view.saveHeld.generation===s.generation)output.push(h('div',{class:'tm-error',role:'alert','data-plan-save-held':String(view.saveHeld.rows.length)},
          h('p',{},L('这些新加入的菜不能存进计划，计划没有保存：','These newly added dishes cannot go into the plan, so nothing was saved:','Ці щойно додані страви не можна зберегти в плані, тож нічого не збережено:')),
          h('ul',{},...view.saveHeld.rows.map(row=>h('li',{},`${pick(catalog?.dishes[row.dishRef]?.name as I18n|undefined,lang)||row.dishRef} · ${refusalText(row.error)}`))),
          h('p',{},L('删掉这些行，或等菜谱状态能读到后再保存；计划里原有的行不受影响。','Remove these rows, or save once the recipe state can be read; rows already in the plan are not affected.','Видаліть ці рядки або збережіть, коли стан рецепта можна буде прочитати; наявні рядки не зачеплено.'))));
        if(catalog){
          // Weekly suggestions read saved recipes, so they need the knowledge service (08).
          const weekly=knowledge?action(L('一周建议','Weekly suggestions','Пропозиції на тиждень'),()=>{
            if(!isLive()||view.weekly?.adopting)return;
            view.weeklyOpen=!view.weeklyOpen;if(!view.weeklyOpen)view.weekly=undefined;weeklyError=null;paint();
          }):null;
          if(weekly){weekly.setAttribute('data-focus','weekly-open');weekly.setAttribute('aria-expanded',String(!!view.weeklyOpen));}
          tools.push(h('div',{class:'tm-plan-secondary'},action(L('预览用料','Preview ingredients','Переглянути інгредієнти'),()=>{if(!isLive())return;view.preview=previewError?true:!view.preview;previewError=null;paint();}),weekly,purchase));
          if(weekly&&view.weeklyOpen){
            if(weeklyModule){view.weekly??=weeklyModule.createWeeklyState(planDays(plan));tools.push(weeklyModule.renderWeekly(weeklyHost(),view.weekly,planDays(plan)));}
            else if(weeklyError)tools.push(h('p',{class:'tm-error',role:'alert'},apiMessage(weeklyError,lang)));
            else{tools.push(h('p',{role:'status'},tr('loading')));if(!weeklyLoading)void loadWeekly();}
          }
          if(view.preview){
            if(previewModule)tools.push(previewModule.render(id,plan,catalog,lang,slots.flatMap(slot=>slot.indices)));
            else if(previewError)tools.push(h('p',{class:'tm-error',role:'alert'},apiMessage(previewError,lang)));
            else{tools.push(h('p',{role:'status'},tr('loading')));if(!previewLoading)void loadPreview();}
          }
        }
      }
      if(version)tools.push(version);
      if(tools.length){
        const more=h('details',{class:'tm-plan-more',open:view.moreOpen},
          h('summary',{'data-focus':'more-actions'},L('更多操作','More actions','Інші дії')),...tools);
        more.addEventListener('toggle',()=>{if(isLive()&&more.isConnected)view.moreOpen=more.open;});
        output.push(more);
      }
      // Unsaved means the session's draft or page-owned inputs not yet applied (the status line above says the same).
      // A lost response is not a failed save: while the outcome is unknown the reminder repeats the verify-first status instead.
      // That sentence is already the live status line above, so here it is plain text, not a second role=status announcement.
      // An Add choice not yet added is explained under the Add form: this bar sticks to the bottom and would cover its button (#202).
      if(!starting&&s.draft&&(s.dirty||view.invalid.size>0)){
        const unknownOutcome=s.phase==='outcome-unknown';
        if(unknownOutcome)reminder.removeAttribute('role');else reminder.setAttribute('role','status');
        reminder.textContent=unknownOutcome?tr('unknown'):
          ctx.refreshLocalPublication?L('有改动没保存 · 保存后团队即可看到','Unsaved changes · Save to share with the team','Є незбережені зміни · Збережіть для команди'):
          L('有改动没保存 · 保存后还要发布，帮厨和采购才看得到','Changes not saved · after saving, publish too so the prep cooks and the buyer can see them','Є незбережені зміни · після збереження план ще треба опублікувати, щоб його побачили помічники кухаря й закупівельник');
        if(reminder.parentNode!==el)el.append(reminder);
      }else reminder.remove();
      if(sameContext&&active?.startsWith('servings-')&&typeof HTMLInputElement!=='undefined'&&
        focused instanceof HTMLInputElement&&body.contains(focused)){
        const tree=document.createDocumentFragment();
        tree.append(...output);
        const next=tree.querySelector<HTMLInputElement>(`[data-focus="${active}"]`);
        if(next&&(next.value===focused.value||next.valueAsNumber===focused.valueAsNumber)&&
          repaintAroundInput(body,focused,next)){
          attr(focused,'aria-invalid',next.getAttribute('aria-invalid')??undefined);
          attr(focused,'aria-label',next.getAttribute('aria-label')??undefined);
          return;
        }
        body.replaceChildren(tree);
      }else replace(body,...output);
      // Same control, same place: the page's scroll padding for the bottom bars would otherwise scroll a control near the bottom (#202).
      if(active)body.querySelector<HTMLElement>(`[data-focus="${active}"]`)?.focus({preventScroll:true});
    }
    async function loadPreview():Promise<void>{
      previewLoading=true;const handle=auxiliary.get(view)!,ticket=handle.beginOperation('read');view.reads++;touch(view);let failed=false;
      try{previewModule=await import('./plan-preview');}
      catch(error){failed=true;if(isLive())previewError=error;}
      finally{view.reads--;touch(view);handle.settleOperation(ticket,failed?'failed':'completed');previewLoading=false;if(isLive())paint();}
    }
    async function loadWeekly():Promise<void>{
      weeklyLoading=true;const handle=auxiliary.get(view)!,ticket=handle.beginOperation('read');view.reads++;touch(view);let failed=false;
      try{weeklyModule=await import('./plan-weekly');}
      catch(error){failed=true;if(isLive())weeklyError=error;}
      finally{view.reads--;touch(view);handle.settleOperation(ticket,failed?'failed':'completed');weeklyLoading=false;if(isLive())paint();}
    }
    /** The plan's own days; a plan without dates offers the week of the chosen day. */
    function planDays(plan:AnyMenuPlan):string[]{
      const range=planRange(plan);
      const start=range?.start??shift(view.date,-((new Date(`${view.date}T12:00:00Z`).getUTCDay()+6)%7)),end=range?.end??shift(start,6);
      const days:string[]=[];for(let day=start;day<=end&&days.length<31;day=shift(day,1))days.push(day);
      return days;
    }
    /** The panel borrows this page's reads, fixes and draft edits; it owns none of them. */
    function weeklyHost():WeeklyHost{
      return {lang,
        draft:()=>owner.session.getState().draft??null,
        catalog:()=>catalog,
        request:path=>knowledge!().request(path),
        fix:fixExact,
        check:async(id,version)=>{
          const {data}=await knowledge!().request<MaterializationCheck>(`/materializations/recipes/${id}/versions/${version}`);
          if(data?.check!==true||data.recipeId!==id||data.recipeVersion!==version||!['fixed','repair','new'].includes(data.state)||typeof data.dishRef!=='string'||!/^kb[a-z0-9-]+$/.test(data.dishRef)||typeof data.snapshotHash!=='string'||!/^[0-9a-f]{64}$/.test(data.snapshotHash))
            throw new KnowledgeError('Check result does not match the request',0,'invalid_source');
          return {state:data.state,dishRef:data.dishRef,snapshotHash:data.snapshotHash,archived:data.archived===true};
        },
        // Only a successful read of the latest catalog: a failed one gives null, never the catalog shown before.
        reloadCatalog:async()=>(await reloadCatalog(true))??null,
        draftRevision:()=>{const state=owner.session.getState();return {contextId:state.contextId,generation:state.generation};},
        // Rows go in only on the very draft revision the adoption started from; any edit since keeps the plan as it is.
        addRows:(rows,at)=>{const state=owner.session.getState();if(state.contextId!==at.contextId||state.generation!==at.generation)return false;
          const ok=owner.addRows(rows,at.contextId);if(ok)touch(view);return ok;},
        begin:()=>{const handle=auxiliary.get(view)!,ticket=handle.beginOperation('read');view.reads++;touch(view);
          return failed=>{view.reads--;touch(view);handle.settleOperation(ticket,failed?'failed':'completed');};},
        claim:()=>{const state=fixing.get(view)??{busy:false,fixes:new Map<string,Fix>()};fixing.set(view,state);if(state.busy)return false;state.busy=true;touch(view);return true;},
        release:()=>{const state=fixing.get(view);if(state){state.busy=false;touch(view);}},
        claimed:()=>!!fixing.get(view)?.busy,
        live:isLive,
        repaint:()=>repaint(),
        close:added=>{view.weeklyOpen=false;view.weekly=undefined;if(added)view.weeklyNotice=added;repaint();},
        // Names in the reader's language, as the plan above shows them (ADR-0013 §3): a planned dish's same-version name, and
        // the machine title of exactly one recipe version from the saved-recipe list this page reads for Add.
        dishName:ref=>{const dish=catalog&&Object.hasOwn(catalog.dishes,ref)?catalog.dishes[ref]:undefined;return dish?catalogNames.name(ref,dish)??dish.name:undefined;},
        recipeTitle:(id,version)=>(choices?.auth===api.sessionKey()?choices:undefined)?.recipes.find(recipe=>recipe.id===id&&recipe.version===version)?.title,
      };
    }
    /**
     * One exact version through the Worker every time, already fixed or not: the same call and key reuse as Add. The
     * request names the snapshot the preview checked, so the Worker writes nothing else; a version fixed before is
     * checked against what it was fixed with. An unconfirmed earlier request is repeated as it was sent.
     */
    async function fixExact(id:string,version:number,expectedSnapshotHash:string):Promise<{dishRef:string;snapshotHash:string;archived:boolean}>{
      const state=fixing.get(view)??{busy:false,fixes:new Map<string,Fix>()};fixing.set(view,state);
      // Its own retry identity: this operation, this version and this snapshot. An unconfirmed Add request is never
      // sent in its place, and Add never sends this one; the same weekly request keeps its key.
      const prefix=`weekly:${recipeChoice(id,version)}:`,key=`${prefix}${expectedSnapshotHash}`;
      let data:Materialization;
      try{
        data=await send<Materialization>(state,key,()=>knowledge!().materializationAttempt(id,version,expectedSnapshotHash),
          data=>data.recipeId===id&&data.recipeVersion===version&&typeof data.dishRef==='string'&&/^kb[a-z0-9-]+$/.test(data.dishRef)&&typeof data.snapshotHash==='string'&&/^[0-9a-f]{64}$/.test(data.snapshotHash));
      }catch(error){
        // Confirmed first, lost later: the version was proven fixed while this request was still on its way, so the
        // proof settles it the moment it turns unknown, as settleWeekly would have.
        const fix=state.fixes.get(key),proof=proven.get(recipeChoice(id,version));
        if(fix?.unknown&&proof!==undefined){if(fix.ticket)auxiliary.get(view)!.settleOperation(fix.ticket,proof===expectedSnapshotHash?'completed':'failed');state.fixes.delete(key);}
        throw error;
      }
      if(data.snapshotHash===expectedSnapshotHash)settleWeekly(id,version,data.snapshotHash);
      return {dishRef:data.dishRef,snapshotHash:data.snapshotHash!,archived:data.archived===true};
    }
    /**
     * The Worker confirmed this exact version fixed with this snapshot, by either route. Unconfirmed weekly requests for
     * the same version are settled from it: the same snapshot is done; another can never land, the version being fixed.
     * The proof is kept, so a request still on its way now settles when it turns unknown later (fixExact). Each request
     * keeps its own key until then.
     */
    function settleWeekly(id:string,version:number,snapshotHash:string):void{
      proven.set(recipeChoice(id,version),snapshotHash);
      const prefix=`weekly:${recipeChoice(id,version)}:`;
      // A fixed version is the same for every plan on this Worker and repository: unknown requests in any plan page settle.
      for(const page of views.values()){
        const state=fixing.get(page),handle=auxiliary.get(page);
        if(!state||!handle)continue;
        for(const [other,fix] of [...state.fixes])if(other.startsWith(prefix)&&fix.unknown){
          if(fix.ticket)handle.settleOperation(fix.ticket,other===`${prefix}${snapshotHash}`?'completed':'failed');
          state.fixes.delete(other);
        }
      }
    }
    /** An explicit selection (including a new recipe link) can repeat the last dish on purpose. */
    function chooseDish(dish:string){
      view.addDish=dish;
      view.addRenewed=undefined;view.renewFailed=undefined;
      if(view.pendingSelection===dish)view.pendingSelection=undefined;
      // Forget the consumed dish, but keep a manually entered date distinct from the calendar.
      view.addBaseline=[view.addBaseline[0],view.addBaseline[1],''];
    }
    /** Changing just the date can repeat a dish. Switching meals carries only a fresh choice. */
    function chooseSlot(date:string,meal:MealType){
      if(!view.addDish||view.addDish===view.addBaseline[2]){
        view.addDish='';
        view.addBaseline=[date,meal,''];
      }
      view.addDate=date;view.addMeal=meal;touch(view);paint();
    }
    function selectDate(date:string):void {
      view.dateChosen=true;
      // Only pin an explicitly entered day while there is an unapplied choice for it.
      if(!addPending(view)){
        if(view.addDate!==date)view.addDish='';
        view.addDate=date;view.addBaseline=[date,view.addMeal,view.addDish];
      }else if(view.addDate===view.addBaseline[0]){
        view.addDate=date;view.addBaseline=[date,view.addBaseline[1],view.addBaseline[2]];
      }
      view.date=date;
    }
    function filters():HTMLElement {
      const range=h('select',{'data-focus':'range','aria-label':tr('filter'),class:'tm-plan-range-select',tabindex:-1,'aria-hidden':'true'});
      for(const key of ['all','day','week'] as const)range.append(h('option',{value:key,selected:view.range===key},tr(key)));
      range.addEventListener('change',()=>{view.range=range.value as View['range'];paint();});
      const periods=h('div',{class:'tm-plan-periods',role:'group','aria-label':tr('filter')});
      for(const key of ['day','week','all'] as const){
        const button=action(tr(key),()=>{if(!isLive())return;view.range=key;paint();});
        button.setAttribute('data-focus',`range-${key}`);
        button.setAttribute('aria-pressed',String(view.range===key));periods.append(button);
      }
      const date=h('input',{type:'date',value:view.date,'data-focus':'filter-date','aria-label':tr('date')});
      date.disabled=adding();
      date.addEventListener('change',()=>{if(!isLive()||adding())return;if(date.value)selectDate(date.value);paint();});
      const start=shift(view.date,-((new Date(`${view.date}T12:00:00Z`).getUTCDay()+6)%7));
      const days=h('div',{class:'tm-plan-dates',role:'group','aria-label':tr('date')});
      const weekday=new Intl.DateTimeFormat(lang==='zh'?'zh-CN':lang==='uk'?'uk-UA':'en-GB',{weekday:'short',timeZone:'UTC'});
      for(let offset=0;offset<7;offset++){
        const value=shift(start,offset),button=h('button',{type:'button',class:'tm-plan-day','aria-pressed':String(value===view.date),'aria-label':value},h('span',{},weekday.format(new Date(`${value}T12:00:00Z`))),h('b',{},String(Number(value.slice(8)))));
        button.disabled=adding();
        button.setAttribute('data-focus',`day-${value}`);
        button.addEventListener('click',()=>{if(!isLive()||adding())return;selectDate(value);view.range='day';paint();});days.append(button);
      }
      return h('div',{class:'tm-plan-calendar'},periods,h('div',{class:'tm-plan-date-picker'},date,range),days);
    }
    function photo(dishRef:string,name:string):HTMLElement {
      const record=catalog?.dishes[dishRef],revision=catalog?.commit;
      const fromKnowledge=record?.provenance?.source==='knowledge';
      const missing=fromKnowledge
        ?lang==='zh'?'原片参考图仅师傅可见；菜单图片待授权或补录':lang==='en'?'Source frames are chef-only; menu image needs rights or upload':'Кадри джерела доступні лише кухарю; фото меню потребує дозволу або завантаження'
        :lang==='zh'?'图片未录':lang==='en'?'No image':'Без фото';
      const pending=lang==='zh'?'待授权/补图':lang==='en'?'Image pending':'Фото очікується';
      const box=h('div',{class:'tm-plan-photo',role:'img','aria-label':missing},h('span',{class:'tm-plan-photo-state','aria-hidden':'true'},fromKnowledge?pending:missing));
      if(!record?.image||!revision)return box;
      const key=`${revision}/${dishRef}`;
      let state=photos.get(key);
      if(!state){
        state={};photos.set(key,state);
        const current=state,handle=auxiliary.get(view)!,ticket=handle.beginOperation('read');view.reads++;touch(view);
        void api.getAsset({revision,owner:`data/dishes/${dishRef}.json`,pointer:'/image'}).then(result=>{
          if(!isLive()||catalog?.commit!==revision)return;
          if(result.sourceRevision!==revision)throw new Error('revision_mismatch');
          current.url=URL.createObjectURL(result.bytes);
        }).catch(()=>{current.failed=true;}).finally(()=>{
          view.reads--;touch(view);handle.settleOperation(ticket,current.failed?'failed':'completed');
          if(isLive()&&catalog?.commit===revision)paint();
        });
      }
      if(state.url){
        const img=h('img',{src:state.url,alt:name});
        img.addEventListener('error',()=>{if(!isLive()||!img.isConnected||!state?.url)return;URL.revokeObjectURL(state.url);state.url=undefined;state.failed=true;paint();});
        replace(box,img);box.removeAttribute('role');box.removeAttribute('aria-label');
      }else {
        const label=state.failed?(lang==='zh'?'图片未载入':lang==='en'?'Image unavailable':'Фото недоступне'):tr('loading');
        box.setAttribute('aria-label',label);
        if(state.failed)replace(box,h('span',{class:'tm-plan-photo-state'},label));
      }
      return box;
    }
    function catalogLabel(dish:TeamCatalog['dishes'][string]):string {
      const version=dish.provenance?.source==='knowledge'?` · KB v${dish.provenance.recipeVersion} · ${dish.provenance.recipeId.slice(0,8)}`:'';
      return `${pick(dishNameOf(dish),lang)}${version}${dish.status&&dish.status!=='active'?` · ${recordValue(dish.status,lang)}`:''}`;
    }
    function dishNameOf(dish:TeamCatalog['dishes'][string]):I18n{
      const ref=Object.entries(catalog?.dishes??{}).find(([,value])=>value===dish)?.[0];
      return (ref?catalogNames.name(ref,dish):undefined)??dish.name;
    }
    function dishSelect(value:string,key:string):HTMLSelectElement {
      const select=h('select',{'data-focus':key});select.append(h('option',{value:''},tr('choose')));
      if(value&&!Object.hasOwn(catalog?.dishes??{},value))select.append(h('option',{value},`${value} — ${tr('missingDish')}`));
      for(const [dishId,dish] of Object.entries(catalog?.dishes??{}))select.append(h('option',{value:dishId},catalogLabel(dish)));
      select.value=value;return select;
    }
    /** Add adds only what the catalog it shows has confirmed; a recipe or candidate is fixed first. */
    const addable=(choice:string)=>!choice||knowledgeChoice(choice)||Object.hasOwn(catalog?.dishes??{},choice);
    /** Add's three groups (#202). The catalog already holds every fixed version, so a saved recipe is listed only until that version is fixed. */
    let nameFilter='',facets:TagFilter={},tagRead:AbortController|undefined,tagFailed=false;
    let indexed=tagIndex([]);
    const candidateFor=(key:string)=>choices?.auth===api.sessionKey()?choices?.byCandidate.get(key):undefined;
    const filtered=()=>Object.values(facets).some(Boolean);
    function choiceTags(key:string):TaggedDish|undefined {
      if(knowledgeChoice(key))return tagsForChoice(indexed,key,candidateFor(key)?.digest);
      const source=catalog?.dishes[key]?.provenance;
      return source?.source==='knowledge'?tagsForChoice(indexed,recipeChoice(source.recipeId,source.recipeVersion)):undefined;
    }
    function matchesChoice(key:string){
      if(!filtered())return true;
      const dish=choiceTags(key);
      return !!dish&&matchesDishTags(dish.tags,facets);
    }
    async function loadPlanTags(){
      if(!knowledge||!canAccessFavorites()||!isLive())return;
      tagRead?.abort();
      const read=tagRead=new AbortController(),handle=auxiliary.get(view)!,ticket=handle.beginOperation('read');
      view.reads++;touch(view);
      let failed=false;
      try{
        const items=await readDishTags(knowledge().request,read.signal);
        if(isLive()&&!read.signal.aborted){indexed=tagIndex(items);tagFailed=false;}
      }catch{
        if(isLive()&&!read.signal.aborted){indexed=tagIndex([]);failed=tagFailed=true;}
      }finally{
        view.reads--;touch(view);handle.settleOperation(ticket,failed?'failed':'completed');
        if(isLive()&&!read.signal.aborted)paint();
      }
    }
    function addChoices(named:Set<TaggedDish>):[label:string,options:[value:string,text:string][]][] {
      const dishes=catalog?.dishes??{},live=choices?.auth===api.sessionKey()?choices:undefined;
      const fixed=new Set(Object.values(dishes).flatMap(dish=>dish.provenance?.source==='knowledge'?[recipeChoice(dish.provenance.recipeId,dish.provenance.recipeVersion)]:[]));
      const name=(title:I18n)=>title[lang]||title.zh||title.en||title.uk||L('没有菜名','Untitled','Без назви');
      // Show the name that matched. Filtering and the guard against adding an unrelated previous choice use this same label.
      const searchLabel=(title:I18n,label:string)=>{
        if(!ctx.refreshLocalPublication||!nameFilter||label.toLowerCase().includes(nameFilter))return label;
        const match=[title.zh,title.en,title.uk].find(text=>text?.toLowerCase().includes(nameFilter));
        return match?`${match} · ${label}`:label;
      };
      const groups:ReturnType<typeof addChoices>=[
        [L('可排菜品 · 已固定版本','Ready for menus','Готові для меню'),Object.entries(dishes).map(([dishId,dish])=>[dishId,searchLabel(catalogNames.name(dishId,dish)??dish.name,catalogLabel(dish))])],
        [L('已存菜谱 · 添加时固定版本','Saved recipes · not on a menu yet','Збережені рецепти · ще не в меню'),(live?.recipes??[]).filter(choice=>!fixed.has(choice.value)||choice.value===view.addDish).map(choice=>[choice.value,searchLabel(choice.title,`${name(choice.title)} · KB v${choice.version} · ${choice.id.slice(0,8)}`)])],
        [ctx.refreshLocalPublication ? L('待整理 · 添加时存入菜谱库','To organize · saved when added','До опрацювання · збережемо при додаванні') : L('收藏草稿 · 添加时存为菜谱','Inbox · not saved as a recipe yet','Вхідні · ще не збережено як рецепт'),(live?.candidates??[]).map(choice=>[choice.value,searchLabel(choice.title,name(choice.title))])],
      ];
      const value=view.addDish;
      if(value&&!groups.some(([,options])=>options.some(([option])=>option===value)))
        groups.unshift(['',[[value,knowledgeChoice(value)&&(choicesLoading||fixing.get(view)?.busy)?tr('loading'):`${value} — ${tr('missingDish')}`]]]);
      for(const group of groups){
        group[1]=group[1].filter(([key,label])=>{
          // Counts reflect the title search, excluding the old selection kept solely for visibility.
          const match=!!group[0]&&label.toLowerCase().includes(nameFilter);
          const dish=match?choiceTags(key):undefined;
          if(dish)named.add(dish);
          return key===value||(match&&matchesChoice(key));
        });
      }
      return groups.filter(([,options])=>options.length>0);
    }
    function row(index:number):HTMLElement {
      const s=owner.session.getState(),meal=s.draft!.meals[index]!;
      const captured=s.contextId;
      // A choice still checked shows as chosen; the draft takes it once the check says yes.
      const dish=dishSelect(view.swaps?.get(index)?.dishRef??meal.dishRef,`dish-${index}`);dish.disabled=!catalog;
      dish.addEventListener('change',()=>{if(dish.value)void swapIn(index,dish.value,captured);});
      const input=h('input',{type:'number',min:1,step:1,placeholder:'—','aria-label':tr('servings'),value:view.invalid.get(index)??meal.plannedServings??'','data-focus':`servings-${index}`,'aria-invalid':view.invalid.has(index)?'true':undefined});
      input.addEventListener('input',()=>{
        if(!isLive()||owner.session.getState().contextId!==captured)return;
        touch(view);
        if(input.validity.badInput){view.invalid.set(index,input.value);paint();return;}
        try{const invalid=view.invalid.delete(index);owner.servings(index,input.value,captured);keepSwapRow(index);if(invalid)paint();}catch{view.invalid.set(index,input.value);paint();}
      });
      const remove=action(tr('remove'),()=>{
        if(!isLive()||owner.session.getState().contextId!==captured)return;
        const previous=view.invalid,swaps=view.swaps,editing=view.editing;
        if(editing!==undefined&&editing>=index)view.editing=editing===index?undefined:editing-1;
        // Preserve the original row's raw text when earlier rows change its index.
        view.invalid=new Map([...previous].filter(([row])=>row!==index).map(([row,raw])=>[row>index?row-1:row,raw]));
        // A choice still checked stays with its row: rows after this one move up, and this row's own choice goes with it.
        if(swaps)view.swaps=new Map([...swaps].filter(([row])=>row!==index).map(([row,swap])=>[row>index?row-1:row,swap]));
        if([...previous.keys(),...(swaps?.keys()??[])].some(row=>row>=index))touch(view);
        if(!owner.remove(index,captured)){view.invalid=previous;view.swaps=swaps;view.editing=editing;}
        else if(view.addedSelection){
          const removed=selectedRow(s.draft!.meals,index);
          view.addedSelection.rows=view.addedSelection.rows.flatMap(row=>{
            if(!sameSlot(row,removed)||row.position<removed.position)return [row];
            return row.position===removed.position?[]:[{...row,position:row.position-1}];
          });
        }
        paint();
      });
      const dishName=catalogNames.name(meal.dishRef,catalog?.dishes[meal.dishRef]),name=pick(dishName,lang)||meal.dishRef;
      // Only the other language's own text; no fallback chain stands in for it.
      const otherText=(lang==='zh'?dishName?.uk:dishName?.zh)?.trim()||'';
      const turn=hints?.turns.get(index);
      const previous=turn?.previous;
      const turnText=turn?[L(`本计划第 ${turn.nth} 次`,`${ordinalEn(turn.nth)} time in this plan`,`${turn.nth}-й раз у цьому плані`),
        ...(previous?[L('上次 ','Last: ','Минулого разу: ')+(previous.date===meal.date
          ?tr(previous.mealType):displayDate(previous.date,lang,{weekday:true}))]:[])].join(' · '):'';
      const servingsMissing=meal.plannedServings===undefined&&!view.invalid.has(index);
      const servings=field(L('份数','Servings','Порції'),input);
      if(servingsMissing)servings.append(h('small',{class:'tm-plan-missing'},L('份数没填','servings missing','порції не вказано')));
      const slot=`${displayDate(meal.date,lang,{year:true})} · ${tr(meal.mealType)} · ${name}`;
      const editText=L('编辑','Edit','Змінити');
      input.setAttribute('aria-label',`${tr('servings')} · ${slot}`);
      remove.setAttribute('aria-label',`${tr('remove')} · ${slot}`);
      const tagged=choiceTags(meal.dishRef);
      const picture=photo(meal.dishRef,name);
      const hasPhoto=!!catalog?.dishes[meal.dishRef]?.image;
      const edit=h('details',{class:'tm-plan-edit',open:view.editing===index},
        h('summary',{'aria-label':`${editText} · ${slot}`,'data-focus':`edit-${index}`},editText),
        h('div',{class:'tm-plan-edit-info'},tagged?tagChips(tagged,lang,['cuisine','methods']):null,hasPhoto?null:picture),
        h('div',{class:'tm-plan-edit-fields'},field(tr('dish'),dish),remove));
      edit.addEventListener('toggle',()=>{if(isLive()&&edit.isConnected){if(edit.open)view.editing=index;else if(view.editing===index)view.editing=undefined;}});
      const node=h('div',{class:'tm-meal-row','data-meal-index':index},
        h('div',{class:'tm-plan-row-main'},
          hasPhoto?picture:null,
          h('div',{class:'tm-plan-dish-name'},h('b',{title:name},name),
            otherText&&otherText!==name?h('small',{class:'tm-plan-other',title:otherText},otherText):null,
            meal.serviceWindow?h('small',{class:'tm-service-window'},meal.serviceWindow):null,
            turnText?h('small',{class:'tm-plan-turn'},turnText):null),
          tagged?tagChips(tagged,lang,['category','heat']):null,servings),edit);
      if(view.invalid.has(index))node.append(h('p',{class:'tm-error'},tr('invalidServings')));
      if(view.swaps?.has(index))node.append(h('p',{class:'tm-plan-note',role:'status'},L('正在核对这道菜谱的状态……','Checking the recipe…','Перевіряємо рецепт…')));
      if(view.swapRefused?.index===index&&view.swapRefused.generation===s.generation)node.append(h('div',{class:'tm-plan-add-result tm-error',role:'alert'},
        h('p',{},refusalText(view.swapRefused.error)),h('p',{},L('这一行没换，计划没变。','This row was not changed; the plan is unchanged.','Цей рядок не змінено; план не змінено.'))));
      return node;
    }
    /**
     * A swap onto the draft: a dish fixed from the knowledge base only while its recipe is not archived now. The choice belongs
     * to its row (Astra's reviews of 7fc818b and 9a33aa4): it is the row's latest choice, a plain choice or the dish the row
     * holds ends any check before it, it follows the row when an earlier row is removed and goes with the row when the row
     * is removed, and it is laid on the same draft whichever plan page is in front when the answer comes.
     */
    async function swapIn(index:number,dishRef:string,captured:number):Promise<void>{
      view.swapRefused=undefined;
      const start=owner.session.getState(),row=start.draft?.meals[index];
      if(!row||start.contextId!==captured)return;
      // A new choice on the row ends the check of an earlier one: its late answer finds nothing to lay.
      const ended=!!view.swaps?.delete(index);
      if(ended)touch(view);
      // Only a read makes it wait: a plain dish, a deployment without a knowledge base, or the dish the row holds goes in at once.
      if(!knowledgeDish(dishRef)||!knowledge||dishRef===row.dishRef){
        if(dishRef!==row.dishRef)owner.changeDish(index,dishRef,captured);else if(ended)paint();
        return;
      }
      const token=++swapTokens;
      (view.swaps??=new Map()).set(index,{token,dishRef,row:structuredClone(row)});touch(view);paint();
      const refused=await archiveCheck(dishRef);
      // Where the choice is now: a newer choice on the row, or the row's removal, has ended it.
      const found=[...(view.swaps??new Map())].find(([,swap])=>swap.token===token);
      if(!found)return;
      const [at,swap]=found;
      view.swaps!.delete(at);touch(view);
      const now=owner.session.getState();
      // The same draft, even when the page has been painted anew since (a language switch gives the page a new context):
      // the same editor and sign-in, this plan open, and the row exactly as the cook left it. Anything else that changed the
      // row (an import, another window's plan, a path not foreseen here) ends the choice, quietly: it is not this row any more.
      const current=now.draft?.meals[at];
      const same=owner===form&&auth===api.sessionKey()&&now.identity?.kind==='plan'&&now.identity.id===id&&now.phase!=='closed'
        &&!!current&&sameRow(current,swap.row);
      if(!same){repaint();return;}
      if(refused!==undefined)view.swapRefused={index:at,error:refused,generation:now.generation};
      else owner.changeDish(at,dishRef,now.contextId);
      repaint();
    }
    /** The row of a pending choice as the cook leaves it: after the cook edits that row's servings, the row as it is now. */
    function keepSwapRow(index:number):void{
      const swap=view.swaps?.get(index),meal=owner.session.getState().draft?.meals[index];
      if(swap&&meal)swap.row=structuredClone(meal);
    }
    const refusalText=(error:unknown)=>{const known=error instanceof KnowledgeError?error:undefined;
      return (known&&contractErrorText(known.code,lang))||known?.said(lang)[0]||known?.message||String(error);};
    const knowledgeDish=(dishRef:string)=>(catalog?.dishes[dishRef]?.provenance as {source?:string}|undefined)?.source==='knowledge';
    /**
     * knowledge-base.md (394f8d0, 同版再次固定): a dish fixed from the knowledge base is added or swapped in only while
     * its recipe is not archived now. Read through the Worker with the account's own permission; rows already holding it
     * stay as they are. Undefined when it may go in; otherwise the refusal to show. A local draft without a Worker has no
     * archive state to read. With a Worker, a dish fixed from the knowledge base waits until its state can be read:
     * settings missing or invalid, or the base unreachable, all keep it out (a dish from the menu repository is not held).
     */
    async function archiveCheck(dishRef:string):Promise<unknown>{
      const source=catalog?.dishes[dishRef]?.provenance as {source?:string;recipeId?:unknown;recipeVersion?:unknown}|undefined;
      if(source?.source!=='knowledge'||!knowledge)return undefined;
      if(typeof source.recipeId!=='string'||!UUID.test(source.recipeId)||typeof source.recipeVersion!=='number'||!Number.isSafeInteger(source.recipeVersion))
        return new KnowledgeError('Archive state unavailable',0,'invalid_source');
      const handle=auxiliary.get(view)!,ticket=handle.beginOperation('read');let failed=false;
      try{
        const {data}=await knowledge().request<{recipeId?:unknown;recipeVersion?:unknown;current?:{archived?:unknown}}>(`/recipes/${source.recipeId}/revisions/${source.recipeVersion}/adoption`);
        if(data?.recipeId!==source.recipeId||data.recipeVersion!==source.recipeVersion||typeof data.current?.archived!=='boolean')return new KnowledgeError('Archive state does not match the request',0,'invalid_source');
        return data.current.archived?archivedRecipe():undefined;
      }catch(error){failed=true;return error;}
      finally{handle.settleOperation(ticket,failed?'failed':'completed');}
    }
    function createAddForm() {
      const date=h('input',{type:'date',required:true,'data-focus':'add-date',
        'aria-label':L('加菜日期','Date for new dish','Дата для страви')});
      const mealButtons=meals.map(key=>{
        const button=action(tr(key),()=>{
          if(!current()||adding()||view.addMeal===key)return;
          chooseSlot(view.addDate,key);
        });
        button.setAttribute('data-add-meal',key);
        button.setAttribute('data-focus',`add-${key}`);
        return button;
      });
      const meal=h('div',{class:'tm-add-meals',role:'group','aria-label':tr('meal')},...mealButtons);
      const dish=h('select',{'data-focus':'add-dish',required:true});
      const hint=ctx.refreshLocalPublication ? L('搜菜名','Find a dish','Знайти страву') : L('按菜名筛选可排菜品和草稿','Filter dishes and drafts by name','Фільтр страв і чернеток за назвою');
      const filter=h('input',{type:'search','data-focus':'add-search','aria-label':hint,placeholder:hint,autocomplete:'off'});
      filter.addEventListener('input',()=>{
        if(!current()||adding())return;
        nameFilter=filter.value.trim().toLowerCase();
        addForm();
      });
      // Enter in a search field must never save a candidate or submit an Add.
      filter.addEventListener('keydown',event=>{if(event.key==='Enter')event.preventDefault();});
      const add=h('button',{type:'submit',class:'tm-button','data-focus':'add-submit'});
      const notes=h('div',{class:'tm-plan-add-notes'});
      const tagBody=h('div',{}),tagPanel=h('div',{class:'tm-plan-tags',id:'plan-filters'},filter,tagBody);
      const toggle=action('',()=>{
        if(!current()||adding())return;
        view.addExpanded=!view.addExpanded;addForm();
      });
      toggle.setAttribute('data-focus','toggle-filters');
      toggle.setAttribute('aria-controls','plan-filters');
      const destination=h('div',{class:'tm-add-destination'},date,meal,toggle);
      const parts={form:h('form',{class:'tm-card tm-add-form','aria-label':tr('add')},
          destination,tagPanel,field(tr('dish'),dish),add,notes),
        date,mealButtons,dish,add,filter,notes,toggle,tagBody,tagPanel,options:'',contextId:owner.session.getState().contextId};
      const current=()=>isLive()&&owner.session.getState().contextId===parts.contextId;
      const update=()=>{
        if(!current()||adding())return;
        if(dish.value!==view.addDish)chooseDish(dish.value);
        view.addDate=date.value;
        touch(view);paint();
      };
      date.addEventListener('input',update);dish.addEventListener('change',update);
      parts.form.addEventListener('submit',event=>{
        event.preventDefault();if(!current()||add.disabled||fixing.get(view)?.busy)return;
        const dateRange=planRange(owner.session.getState().draft),choice=dish.value,captured=parts.contextId;
        if(!date.value||!choice||!matchesChoice(choice)||(dateRange&&!inPlanRange(date.value,dateRange)))return;
        if(knowledgeChoice(choice)){void fixAndAdd(choice,date.value,view.addMeal,captured);return;}
        if(!addable(choice))return;
        void addFromCatalog(choice,date.value,view.addMeal,captured);
      });
      return parts;
    }
    /** A dish ready for menus goes in as before; one fixed from the knowledge base after its archive state is read now. */
    async function addFromCatalog(choice:string,date:string,meal:MealType,captured:number):Promise<void>{
      // Only a read makes it wait: a plain dish, or a deployment without a knowledge base, goes in at once as before.
      if(knowledgeDish(choice)&&knowledge){
        const state=fixing.get(view)??{busy:false,fixes:new Map<string,Fix>()};fixing.set(view,state);
        if(state.busy)return;
        state.busy=true;state.checking=true;touch(view);paint();
        let refused:unknown;
        try{refused=await archiveCheck(choice);}finally{state.busy=false;state.checking=false;touch(view);}
        if(!isLive()||owner.session.getState().contextId!==captured){repaint();return;}
        if(refused!==undefined){state.fixes.set(choice,{unknown:false,error:refused});repaint();return;}
        state.fixes.delete(choice);
      }
      if(owner.add(date,meal,choice,captured)){
        if(selectedDish&&choice===selectedDish){
          const list=owner.session.getState().draft!.meals;
          // Replace only the draft rows. A pending save still owns the array it submitted.
          const added=view.addedSelection??={dish:choice,navigationId:ctx.navigationId,rows:[]};
          added.rows=[...added.rows,selectedRow(list,list.length-1)];
        }
        view.addBaseline=[date,meal,choice];touch(view);
      }
      paint();
    }
    let addParts:ReturnType<typeof createAddForm>|undefined;
    /** Built once per render and updated in place (#202) so choosing a dish keeps the submit button in place. */
    function addForm():HTMLElement {
      const s=owner.session.getState(),parts=addParts??=createAddForm();parts.contextId=s.contextId;
      const {date,mealButtons,dish,add,filter,toggle,notes}=parts;
      const dateRange=planRange(s.draft);
      const invalidDate=!!dateRange&&!!view.addDate&&!inPlanRange(view.addDate,dateRange);
      if(date.value!==view.addDate)date.value=view.addDate;
      attr(date,'min',dateRange?.start);attr(date,'max',dateRange?.end);attr(date,'aria-invalid',invalidDate?'true':undefined);
      const busy=adding();
      for(const button of mealButtons){
        button.disabled=busy;
        button.setAttribute('aria-pressed',String(button.getAttribute('data-add-meal')===view.addMeal));
      }
      date.disabled=filter.disabled=toggle.disabled=busy;
      add.textContent=({
        breakfast:L('加入早餐','Add to breakfast','Додати до сніданку'),
        lunch:L('加入午餐','Add to lunch','Додати до обіду'),
        dinner:L('加入晚餐','Add to dinner','Додати до вечері'),
      })[view.addMeal];
      const named=new Set<TaggedDish>();
      const groups=addChoices(named),options=JSON.stringify([groups,!!nameFilter||filtered()]);
      // Rebuilding the list closes an open picker, so it is rebuilt only when the choices themselves change.
      if(options!==parts.options){
        parts.options=options;
        replace(dish,h('option',{value:''},(nameFilter||filtered())&&!groups.length?L('没有匹配的菜','No matching dishes','Немає відповідних страв'):tr('choose')),...groups.flatMap(([label,list])=>{
          const items=list.map(([value,text])=>h('option',{value},text));
          return label?[h('optgroup',{label},...items)]:items;
        }));
      }
      dish.value=view.addDish;
      const outside=!!view.addDish&&(!matchesChoice(view.addDish)||(!!nameFilter&&!groups.some(([,list])=>list.some(([key,label])=>key===view.addDish&&label.toLowerCase().includes(nameFilter)))));
      const available=[...named],count=groups.reduce((n,[,list])=>n+list.length,0)-(outside?1:0);
      parts.tagPanel.hidden=!view.addExpanded;
      toggle.setAttribute('aria-expanded',String(!!view.addExpanded));
      toggle.textContent=L('搜菜与筛选','Search & filter','Пошук і фільтри')+(filtered()||nameFilter?` · ${count}`:'');
      const controls=tagFilters(lang,facets,next=>{
        if(!isLive()||!controls.isConnected||adding())return;
        facets=next;paint();
      },available);
      for(const node of controls.querySelectorAll('select,button'))(node as HTMLSelectElement).disabled=busy||(node as HTMLSelectElement).disabled;
      replace(parts.tagBody,tagFailed?h('p',{class:'tm-plan-note',role:'status'},L('标签暂时读不到。','Tags are unavailable.','Мітки недоступні.'),' ',
        action(tr('retry'),()=>void loadPlanTags())):null,indexed.size||filtered()?controls:null);
      dish.disabled=busy;add.disabled=busy||outside||!view.addDish||!view.addDate||invalidDate||!addable(view.addDish);
      replace(notes,outside?h('p',{class:'tm-plan-note',role:'status'},L('之前选的菜不符合筛选条件。请重新选菜或清空搜索。','Choose a matching dish or clear the search to keep your previous choice.','Виберіть страву зі списку або очистьте пошук, щоб залишити попередній вибір.')):null,...addNotes(busy),
        dateRange&&dateRange.end<today?h('p',{class:'tm-plan-note',role:'status'},lang==='zh'?'此计划已过期；若要补排，请手动选择计划范围内的旧日期。':lang==='en'?'This plan has expired. To backfill it, explicitly choose a past date within its range.':'Цей план завершився. Для доповнення вручну виберіть минулу дату в його межах.'):null,
        invalidDate?h('p',{class:'tm-error',role:'alert'},lang==='zh'?'日期超出计划范围，请选择范围内的日期。':lang==='en'?'Choose a date within the plan dates.':'Виберіть дату в межах плану.'):null);
      return parts.form;
    }
    /** Everything that changes with a choice sits below the Add row, so nothing above or beside the button moves. */
    function addNotes(busy:boolean):(HTMLElement|null)[] {
      const choice=view.addDish,fix=fixing.get(view)?.fixes.get(choice),live=choices?.auth===api.sessionKey()?choices:undefined;
      const tagged=choiceTags(choice);
      return [
        tagged?tagChips(tagged,lang):null,
        // While a dish is being added the line below says so; "not yet added, use Add a dish" would contradict it.
        !busy&&addPending(view)&&!fix?.error&&!fix?.fixed?h('p',{class:'tm-plan-note','data-plan-raw-pending':'true'},
          view.addDate!==view.date?`${view.addDate||tr('date')} · ${tr(view.addMeal)} · `:'',
          L('尚未加入','Not added yet','Ще не додано')):null,
        !busy&&view.renewFailed?.choice===choice?h('p',{class:'tm-plan-note',role:'status'},L('没读到这条做法的新版本，可以再读一次收件箱和菜谱库。','The newer version of this recipe could not be read; read the inbox and recipes again.','Новішу версію цього рецепта не прочитано; прочитайте вхідні й рецепти ще раз.'),' ',
          (()=>{const again=action(L('再读一次','Read again','Прочитати ще раз'),()=>{const failed=view.renewFailed;if(isLive()&&failed)void renew(failed.choice,failed.info);});again.setAttribute('data-plan-add-reread','');return again;})()):null,
        !busy&&view.addRenewed?.to===choice?h('p',{class:'tm-plan-note',role:'status','data-plan-add-renewed':''},
          L('已选中新版本，请核对后再加入。','A newer version is selected. Check it before adding.','Вибрано новішу версію. Перевірте її перед додаванням.')):null,
        busy?h('p',{class:'tm-plan-note',role:'status'},fixing.get(view)?.checking?L('正在核对这道菜谱的状态……','Checking the recipe…','Перевіряємо рецепт…'):L('正在排进菜单，请稍候……','Putting it on a menu…','Додаємо в меню…'))
          :fix?.error?fixNotice(choice,fix)
          :fix?.fixed?h('p',{class:'tm-plan-note',role:'status'},L('版本已固定，尚未加入。再试一次即可刷新菜品。','Version pinned but not added. Retry to refresh the list.','Версію зафіксовано, але страву ще не додано. Повторіть, щоб оновити список.'))
          :choice.startsWith('candidate:')?h('p',{class:'tm-plan-note'},L('加入时会保存菜谱并固定这一版。','Adding saves the recipe and pins this version.','Під час додавання рецепт буде збережено, а версію зафіксовано.'))
          :choice.startsWith('recipe:')?h('p',{class:'tm-plan-note'},L('加入时会固定这一版菜谱。','Adding pins this recipe version.','Під час додавання цю версію рецепта буде зафіксовано.')):null,
        choicesError&&!live?h('p',{class:'tm-plan-note',role:'status'},L('收件箱和菜谱库没读到，只列出已排进菜单的菜。','The inbox and recipe library could not be read; only dishes ready for menus are listed.','Не вдалося прочитати вхідні й бібліотеку рецептів; показано лише страви, готові для меню.'),' ',action(tr('retry'),()=>void loadChoices())):null,
        live?.truncated?h('p',{class:'tm-plan-note'},L(`收件箱和菜谱库各只列出前 ${CHOICE_PAGES*100} 条。`,`Only the first ${CHOICE_PAGES*100} inbox items and recipes are listed.`,`Показано лише перші ${CHOICE_PAGES*100} позицій вхідних і рецептів.`)):null,
      ];
    }
    function fixNotice(choice:string,fix:Fix):HTMLElement {
      const known=fix.error instanceof KnowledgeError?fix.error:undefined,said=known?.said(lang)??[];
      const support=h('details',{},h('summary',{},L('技术支持详情','Support details','Деталі для підтримки')),
        h('pre',{},JSON.stringify(known?{status:known.status,code:known.code,message:known.message,details:known.details,key:fix.attempt?.key}:{message:String(fix.error)},null,2)));
      if(fix.unknown)return h('div',{class:'tm-plan-add-result',role:'status'},
        h('p',{},L('结果待核实。请再点一次，用原请求核对。','The result is not confirmed yet. Retry with the same request to check.','Результат ще не підтверджено. Повторіть запит для перевірки.')),support);
      // Registered words say what to do; the Worker's own lines add what exactly, unless they repeat it (as on the recipe page).
      const primary=(known&&contractErrorText(known.code,lang))||said[0]||known?.message||L('没能排进菜单。','It could not be put on a menu.','Не вдалося додати в меню.'),more=said.filter(line=>!primary.includes(line));
      const recipe=/^recipe:([0-9a-f-]{36}):/.exec(choice)?.[1];
      return h('div',{class:'tm-plan-add-result tm-error',role:'alert'},h('p',{},primary),
        more.length?h('ul',{},...more.map(line=>h('li',{},line))):null,
        h('p',{},L('这道菜没加进计划，计划没变。','The dish was not added; the plan is unchanged.','Страву не додано; план не змінено.')),
        recipe?h('a',{href:adminHref('knowledge',recipe)},L('打开这道菜谱','Open this recipe','Відкрити рецепт')):null,support);
    }
    /** Saved recipes and inbox candidates for Add. A failed read leaves the catalog choices as they are. */
    /** True only when this read itself got both lists for the current session. */
    async function loadChoices():Promise<boolean>{
      if(!knowledge||choicesLoading||!isLive())return false;
      void loadPlanTags();
      let ok=false;
      const client=knowledge(),key=api.sessionKey(),handle=auxiliary.get(view)!,ticket=handle.beginOperation('read');
      choicesLoading=true;view.reads++;touch(view);let failed=false;
      const all=async<T>(path:string,query:Record<string,string>)=>{
        const items:T[]=[];let after:string|null=null,pages=0;
        do{
          const {data}:{data:{items:T[];nextCursor:string|null}}=await client.request<{items:T[];nextCursor:string|null}>(`${path}?${new URLSearchParams(after?{...query,limit:'100',cursor:after}:{...query,limit:'100'})}`);
          items.push(...data.items);after=data.nextCursor;
        }while(after&&++pages<CHOICE_PAGES);
        return {items,truncated:!!after};
      };
      try{
        const [recipes,inbox]=await Promise.all([all<{id:string;title?:I18n;version:number;translations?:{title?:MachineLangs}}>('/recipes',{}),
          all<{id?:unknown;douyinUrl?:unknown;candidateSummary?:{candidateId:string;title?:I18n;status:string;digest?:unknown;translations?:{title?:MachineLangs}}|null}>('/favorites/items',{state:'needs_review'})]);
        if(key!==api.sessionKey()||!isLive())return false;
        const loaded={auth:key,truncated:recipes.truncated||inbox.truncated,
          // ADR-0013 §3: machine-translated titles help pick and filter by English or Ukrainian names; only refs are saved.
          recipes:recipes.items.flatMap(recipe=>UUID.test(recipe.id)&&Number.isSafeInteger(recipe.version)&&recipe.version>0?[{value:recipeChoice(recipe.id,recipe.version),id:recipe.id,title:withMachine(recipe.title,recipe.translations?.title)??{},version:recipe.version}]:[]),
          // The digest of the candidate version the cook sees is sent with the save, so a newer candidate is refused, not saved.
          candidates:inbox.items.flatMap(({id:item,douyinUrl,candidateSummary:candidate})=>candidate?.status==='needs_review'&&UUID.test(candidate.candidateId)?[{value:`candidate:${candidate.candidateId}`,id:candidate.candidateId,title:withMachine(candidate.title,candidate.translations?.title)??{},
            ...(typeof candidate.digest==='string'&&/^[0-9a-f]{64}$/.test(candidate.digest)?{digest:candidate.digest}:{}),
            ...(typeof item==='string'?{source:`item:${item}`}:typeof douyinUrl==='string'?{source:`url:${douyinUrl}`}:{})}]:[])};
        choices={...loaded,byCandidate:new Map(loaded.candidates.map(row=>[row.value,row]))};
        choicesError=undefined;ok=true;
      }catch(error){failed=true;if(key===api.sessionKey()&&isLive())choicesError=error;}
      finally{choicesLoading=false;view.reads--;touch(view);handle.settleOperation(ticket,failed?'failed':'completed');repaint();}
      return ok;
    }
    /**
     * After a refused first save: only a list read now that succeeds can change the choice. The candidate the refusal
     * names if it is listed, else the one listed now for the same source; the same candidate only when its digest really
     * changed after a digest mismatch. Otherwise the refusal stays with a way to read again. Nothing is saved meanwhile.
     */
    async function renew(choice:string,info:Renewal):Promise<void>{
      view.addRenewed=undefined;view.renewFailed=undefined;
      const ok=await loadChoices();
      if(!isLive()||view.addDish!==choice)return;
      const live=ok&&choices?.auth===api.sessionKey()?choices:undefined;
      const listed=(value:string|undefined)=>value!==undefined&&!!live?.candidates.some(item=>item.value===value);
      const named=info.id?`candidate:${info.id}`:undefined;
      let target=(listed(named)?named:undefined)
        ??live?.candidates.find(item=>info.source!==undefined&&item.source===info.source&&item.value!==choice)?.value;
      if(!target&&live&&info.code==='CANDIDATE_DIGEST_MISMATCH'){
        const now=live.candidates.find(item=>item.value===choice);
        if(now?.digest!==undefined&&now.digest!==info.digest){target=choice;fixing.get(view)?.fixes.delete(choice);}
      }
      if(target){view.addDish=target;view.addRenewed={from:choice,to:target};}else view.renewFailed={choice,info};
      touch(view);repaint();
    }
    /** Same calls and order as the inbox and the recipe page; nothing reaches the plan until the dish is fixed and in the catalog. */
    async function fixAndAdd(choice:string,date:string,meal:MealType,captured:number):Promise<void>{
      if(!knowledge)return;
      const client=knowledge(),state=fixing.get(view)??{busy:false,fixes:new Map<string,Fix>()};
      if(state.busy)return;
      fixing.set(view,state);state.busy=true;touch(view);paint();
      let key=choice,changed=false,renewed:Renewal|undefined;
      // Only the page that was clicked reads the catalog or adds; a page opened since is repainted and adds with its own click.
      const current=()=>isLive()&&owner.session.getState().contextId===captured;
      try{
        const candidate=/^candidate:([0-9a-f-]{36})$/.exec(key);
        if(candidate){
          const digest=candidateFor(key)?.digest;
          const saved=await send<{status?:string;recipeId?:string;recipeVersion?:number;effectiveRecipeVersion?:unknown}>(state,key,()=>createAttempt(`/favorites/candidates/${candidate[1]}/review`,'POST',{decision:'approve',reviewer:SYSTEM_REVIEWER,note:SYSTEM_NOTE,...(digest?{digest}:{})}),
            data=>data.status==='approved'&&typeof data.recipeId==='string'&&UUID.test(data.recipeId)&&Number.isSafeInteger(data.recipeVersion)&&data.recipeVersion!>0&&
              (data.effectiveRecipeVersion===undefined||(typeof data.effectiveRecipeVersion==='number'&&Number.isSafeInteger(data.effectiveRecipeVersion)&&data.effectiveRecipeVersion>=data.recipeVersion!)));
          // It is a saved recipe from here on: a refusal or a retry continues with the recipe and never saves it twice.
          // The save keeps the source version and the organized one to use (effectiveRecipeVersion, same transaction);
          // the choice key and the fix use the organized one, so a retry after a lost answer still fixes it even once
          // the recipe has been edited again. An older receipt without the field keeps the source version.
          changed=true;key=recipeChoice(saved.recipeId!,(saved.effectiveRecipeVersion as number|undefined)??saved.recipeVersion!);
          if(view.addDish===choice){view.addDish=key;touch(view);}
        }
        const recipe=/^recipe:([0-9a-f-]{36}):([1-9][0-9]*)$/.exec(key);
        if(!recipe)return;
        const id=recipe[1]!,version=Number(recipe[2]);
        // A confirmed fix waits here until the catalog shows it: another click only reads the catalog again.
        let dishRef=state.fixes.get(key)?.fixed;
        if(!dishRef){
          // The Worker checks a version fixed before against what it was fixed with and answers 200 only when it is
          // the same; any refusal stands, including a conflict after a lost answer.
          const fixed=await send<Materialization>(state,key,()=>client.materializationAttempt(id,version),
            data=>data.recipeId===id&&data.recipeVersion===version&&typeof data.dishRef==='string'&&/^kb[a-z0-9-]+$/.test(data.dishRef));
          if(typeof fixed.snapshotHash==='string'&&/^[0-9a-f]{64}$/.test(fixed.snapshotHash))settleWeekly(id,version,fixed.snapshotHash);
          // An archived recipe replays its fixed history, but that is no ground to put it in a new plan.
          if(fixed.archived===true){state.fixes.set(key,{unknown:false,error:archivedRecipe()});changed=true;return;}
          dishRef=fixed.dishRef;
          changed=true;state.fixes.set(key,{unknown:false,fixed:dishRef});
        }
        if(!current())return;
        await reloadCatalog(true);
        if(!current()||!catalog||!Object.hasOwn(catalog.dishes,dishRef))return;
        // Right before adding, the archive state is read now: a fix confirmed earlier may predate an archive.
        const refused=await archiveCheck(dishRef);
        if(!current())return;
        if(refused!==undefined){state.fixes.set(key,{unknown:false,fixed:dishRef,error:refused});return;}
        // In the catalog now: from here on it is an ordinary catalog dish.
        state.fixes.delete(key);
        if(view.addDish===key){view.addDish=dishRef;touch(view);}
        if(owner.add(date,meal,dishRef,captured)){view.addBaseline=[date,meal,dishRef];touch(view);}
      }catch(error){
        // send() keeps the error with its choice; the Add form shows it. A candidate that changed before its first
        // save is refused: the lists are read again so the newer version can be chosen in place.
        if(error instanceof KnowledgeError&&(error.code==='CANDIDATE_SUPERSEDED'||error.code==='CANDIDATE_DIGEST_MISMATCH')){
          // The refusal names the newer candidate when the view shows details; otherwise it is found by its source.
          const id=(error.details as {currentCandidateId?:unknown}|undefined)?.currentCandidateId;
          const before=candidateFor(choice);
          renewed={code:error.code,...(typeof id==='string'&&UUID.test(id)?{id}:{}),
            ...(before?.source?{source:before.source}:{}),...(before?.digest?{digest:before.digest}:{})};
        }
      }
      finally{
        state.busy=false;touch(view);
        if(renewed)void renew(choice,renewed);
        else if(changed)void loadChoices();
        repaint();
      }
    }
    async function send<T>(state:Fixing,key:string,attempt:()=>Attempt,valid:(data:T)=>boolean):Promise<T>{
      const handle=auxiliary.get(view)!;
      let fix=state.fixes.get(key);
      if(!fix?.attempt){fix={attempt:attempt(),ticket:handle.beginOperation('write'),unknown:false};state.fixes.set(key,fix);}
      fix.error=undefined;
      try{
        const {data}=await knowledge!().send<T>(fix.attempt!);
        if(!valid(data))throw new KnowledgeError('Knowledge result does not match the request',0,'invalid_source');
        handle.settleOperation(fix.ticket!,'completed');state.fixes.delete(key);
        return data;
      }catch(error){
        fix.error=error;
        const known=error instanceof KnowledgeError?error:undefined;
        // An unconfirmed result keeps its request and key: the next press repeats it, and a write that landed is
        // answered as unchanged. A refusal is the answer; a version being present elsewhere never turns it into success.
        if(known&&(known.uncertain||known.code==='session_changed')){fix.unknown=true;handle.markUnknown(fix.ticket!);throw error;}
        handle.settleOperation(fix.ticket!,'failed');fix.attempt=undefined;fix.ticket=undefined;fix.unknown=false;
        throw error;
      }
    }
    function conflict():HTMLElement {
      const card=h('div',{class:'tm-card'},action(tr('compare'),()=>void compare()));
      if(comparing)card.append(h('p',{},tr('loading')));
      if(compareError)card.append(h('p',{role:'alert'},apiMessage(compareError,lang)));
      if(remote!==undefined){
        const s=owner.session.getState(),captured=s.contextId;
        card.append(h('div',{class:'tm-compare'},comparePlan(tr('local'),s.draft),comparePlan(tr('remote'),remote?.content??null)));
        card.append(h('p',{},lang==='zh'?'保留本地稿会更新保存基线，仍需再次保存；采用远端会替换本地稿。':lang==='en'?'Keeping local changes updates the baseline and requires another save. Using remote content replaces the local draft.':'Локальні зміни отримають нову базу й потребуватимуть збереження. Віддалені дані замінять локальну чернетку.'));
        card.append(action(tr('keep'),()=>{if(s.draft)owner.session.replace(s.draft,remote??null,captured);}),action(tr('adopt'),()=>{
          if(owner.session.replace(remote?toSavePlan({plan:remote.content}):{schemaVersion:'3',meals:[]},remote??null,captured)){draftReplaced();paint();}
        }));
      }return card;
    }
    function comparePlan(label:string,plan:AnyMenuPlan|null):HTMLElement {
      return h('section',{},h('h3',{},label),plan&&plan.meals.length?h('ul',{},...plan.meals.map(meal=>h('li',{},
        `${meal.date} · ${tr(meal.mealType)} · ${meal.dishRef} · ${meal.plannedServings??(lang==='zh'?'份数未录':lang==='en'?'Count unspecified':'Кількість не вказана')}`))):h('p',{},tr('empty')),
        h('details',{},h('summary',{},lang==='zh'?'原始数据':lang==='en'?'Raw data':'Вихідні дані'),h('pre',{},JSON.stringify(plan,null,2))));
    }
    async function compare(){
      const captured=owner.session.getState().contextId;comparing=true;compareError=null;paint();
      try{const result=await owner.compareRemote();if(isLive()&&owner.session.getState().contextId===captured)remote=result;}catch(error){if(isLive())compareError=error;}
      finally{if(isLive()){comparing=false;paint();}}
    }
    /** Reads the catalog again; gives what this read returned, or undefined when it failed or no longer applies. */
    async function reloadCatalog(force=true):Promise<TeamCatalog|undefined>{
      const state=owner.session.getState();let fresh:TeamCatalog|undefined;
      try{
        const key=sourceKey();
        const result=state.identity?.id===id&&state.phase!=='closed'
          ? force?await owner.loadLatestCatalog():await owner.loadCatalog(false)
          : await owner.load(id,isLive,drafts.getDraftPlan(id)??undefined,imported);
        if(isLive()&&owner.session.getState().identity?.id===id&&(state.identity?.id!==id||sourceKey()===key)){
          if(force&&result)view.freshCatalog={base:key,value:result};
          catalog=result;boundKey=catalogKey(result);requestedKey=key;loadError=null;fresh=result??undefined;
        }
      }catch(error){if(isLive())loadError=error;}paint();
      return fresh;
    }
    repaint=paint;
    replace(body,h('p',{role:'status'},tr('loading')));
    const unsubscribe=owner.session.subscribe(()=>paint());
    const stopObserve=onDetached(el,()=>{unsubscribe();disposePhotos();if(owner.session.getState().contextId===contextId)owner.detach();});
    cleanup=()=>{tagRead?.abort();unsubscribe();stopObserve();disposePhotos();};
    try{
      catalog=await owner.load(id,isLive,drafts.getDraftPlan(id)??undefined,imported);
      if(!isLive())return;
      if(selectedDish){
        const base=sourceKey();
        const latest=await owner.loadLatestCatalog();
        if(!isLive())return;
        catalog=latest;view.freshCatalog={base,value:latest};
        // A save can consume the link while a language redraw is still reading this catalog.
        if(!view.handledLink&&Object.hasOwn(latest.dishes,selectedDish)){
          view.handledLink={dish:selectedDish,navigationId:ctx.navigationId};
          if(!addPending(view)||view.addDish===selectedDish){chooseDish(selectedDish);touch(view);}
          else view.pendingSelection=selectedDish;
        }
      }
      boundKey=catalogKey(catalog);
      const s=owner.session.getState();
      if(!view.initialized){
        const date=s.draft?.meals[0]?.date;
        const dateRange=planRange(s.draft);
        if(dateRange){
          const preferred=inPlanRange(defaultDate,dateRange)?defaultDate:date&&inPlanRange(date,dateRange)?date:dateRange.start;
          // A day the cook already picked while the list was read stays, in the calendar and in Add (review of 7fc818b).
          if(!view.dateChosen&&view.date===defaultDate)view.date=preferred;
          // A deep link may already have selected the dish. Its date is still an untouched default.
          if(!view.dateChosen&&view.addDate===view.addBaseline[0]){
            const addDate=dateRange.end<today?'':preferred;
            view.addDate=addDate;view.addBaseline=[addDate,view.addBaseline[1],view.addBaseline[2]];
          }
        }else{
          if(!view.dateChosen&&date&&view.date===defaultDate)view.date=date;
          if(!view.dateChosen&&date&&!addPending(view)){view.addDate=date;view.addBaseline=[date,view.addMeal,view.addDish];}
        }
        view.initialized=true;
      }
    }catch(error){if(isLive())loadError=error;}
    finally{ctx.setReloadCoverage?.('tracked');}
    initialized=true;requestedKey=loadError?sourceKey():boundKey;
    paint();
    void loadChoices();
  }
  return Object.assign(renderPlan,{
    /** Read-only metadata for the page buffer registered above; C1 owns saved JSON. */
    readAuxiliary(id:string):PlanAuxiliaryState|null {
      const view=views.get(id);if(!view)return null;
      return Object.freeze({ownerId:`plan-buffer/${id}`,identity:Object.freeze({kind:'plan' as const,id}),generation:view.generation,dirty:rawPending(view),phase:view.reads?'busy' as const:'idle' as const});
    },
  });
}
/**
 * Number inputs have no selectionStart/setSelectionRange. Detaching one between
 * keystrokes moves the caret to the start (27 becomes 72). Keep its DOM path
 * connected and refresh the siblings at each level, including validation and
 * save controls. A different meal group or row layout gets a normal redraw.
 */
function repaintAroundInput(root:HTMLElement,current:HTMLElement,next:HTMLElement):boolean {
  const parent=current.parentElement,other=next.parentElement;
  if(!parent)return false;
  if(parent===root){
    if(other)return false;
  }else if(!other||!parent.cloneNode(false).isEqualNode(other.cloneNode(false))||
    !repaintAroundInput(root,parent,other))return false;
  while(current.previousSibling)current.previousSibling.remove();
  while(current.nextSibling)current.nextSibling.remove();
  const siblings=Array.from(next.parentNode!.childNodes),index=siblings.indexOf(next);
  current.before(...siblings.slice(0,index));
  current.after(...siblings.slice(index+1));
  return true;
}
function shift(date:string,days:number):string {return new Date(Date.parse(`${date}T12:00:00Z`)+days*86400000).toISOString().slice(0,10);}
function attr(node:Element,name:string,value:string|undefined):void {if(value===undefined)node.removeAttribute(name);else node.setAttribute(name,value);}
let renderer:ReturnType<typeof createPlanRenderer>|undefined;
const workerUrl:unknown=import.meta.env.VITE_WORKER_URL;
export function render(el:HTMLElement,ctx:PageCtx,rest:string):Promise<void>{return (renderer??=createPlanRenderer(getTeamMealsApi(),typeof workerUrl==='string'&&workerUrl?getKnowledgeApi:undefined))(el,ctx,rest);}
