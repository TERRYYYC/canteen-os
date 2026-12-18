/** Team shopping: C1 owns writes, C2 owns basis/collection/review/estimate. */
import './admin/plan.css';
import './purchase.css';
import './purchase-table.css';
import {normalizeSelection,projectTeamMeals,estimateShoppingList,type AnyMenuPlan,type ShoppingSelection,type ShoppingList} from '@canteenos/core';
import {getTeamMealsApi,type TeamMealsApi,type ShoppingListIndex,type ShoppingListSummary,type ShoppingDecisionCounts} from '../api/team-meals';
import {ApiError,type Source} from '../api/types';
import type {PublishedTeamPlan} from '../data';
import {apiMessage} from '../admin/kit';
import {append,h,replace} from '../dom';
import {chefOnly,hasChefToken} from './chef-only';
import {planChoiceLabel,publishedPlanChoice,type PlanChoice} from '../plan-selection';
import {publishedPlanPicker} from './published-plan-picker';
import type {PageCtx} from '../types';
import {hrefOf} from '../router';
import {registerAuxiliaryEdits,type AuxiliaryEditHandle} from '../view-models/reload-safety';
import {adminHref} from './admin';
import {action,field,onDetached,status,text} from './team-ui';
import {createPurchaseForm,type PurchaseConflict} from './purchase-form';
import {shoppingText,renderCandidates,type ShoppingWord} from './purchase-list';
import {createReferencePanelState,referencePending,REFERENCE_OUTCOME_UNKNOWN,referenceSheet,referencePendingConfirm,renderReferencePanel,referencePanelTitle,referencesClearedTitle,referenceScope,referencePicks,referenceNames} from './purchase-reference';
import {markContent} from './content-language';
import {shoppingCopy} from './shopping-copy';
import type {SupplierSection} from './supplier-copy';
import type {ReferenceFill,ReferencePanelState} from './purchase-reference';
import {supplierCopy,previewSupplierCopy,supplierSections,supplierSectionText,hasOrder,buyItems,listDates} from './supplier-copy';
import {pick,type Lang} from '../i18n';
import {word,supportDetails} from './record-display';
import {displayDate,displayDateRange} from '../display-date';

interface Scope {revision:string;planIds:string;plans:Record<string,AnyMenuPlan>;options:ShoppingSelection[];selected:ShoppingSelection[]}
interface View {listId:string;planIds:string;scope:Scope|null;baseline:{listId:string;planIds:string;scope:string};generation:number;inputGeneration:number;active:number;createdId?:string;completed?:boolean;listeners:Set<()=>void>;reload:AuxiliaryEditHandle;panels:Set<string>;reference:ReferencePanelState;referenceSheetAsked:string|undefined}
export interface PurchaseAuxiliaryState {readonly ownerId:string;readonly identity:{readonly kind:'shopping-list';readonly id:string};readonly generation:number;readonly dirty:boolean;readonly phase:'idle'}
const scopeKey=(scope:Scope|null)=>scope?JSON.stringify([scope.revision,normalizeSelection(scope.selected)]):'';
const rawPending=(view:View)=>view.listId!==view.baseline.listId||view.planIds!==view.baseline.planIds||scopeKey(view.scope)!==view.baseline.scope;
const validId=(value:string)=>/^[a-z][a-z0-9-]*$/.test(value);
const slotKey=(s:ShoppingSelection)=>JSON.stringify([s.menuPlanRef,s.date,s.mealType]);
const selectionKey=(selection:ShoppingSelection[])=>JSON.stringify(normalizeSelection(selection).map(slotKey));
const countDecisions=(list:ShoppingList):ShoppingDecisionCounts=>{
 const counts={check:0,buy:0,available:0,bought:0};
 for(const item of list.items)counts[item.decision==='buy'&&item.bought===true?'bought':item.decision]++;
 return counts;
};
export function createPurchaseRenderer(api:TeamMealsApi){
 let auth=api.sessionKey(),controller=createPurchaseForm(api,{at:new Date().toISOString()}),epoch=0,cleanup=()=>{};
 const views=new Map<string,View>();let generation=0;
 const recent:ShoppingList[]=[];
 let detailsModule:typeof import('./team-details')|undefined;
 const touch=(view:View)=>{view.generation=++generation;};
 const notify=(view:View)=>{for(const paint of view.listeners)paint();};
 function createView(key:string,listId:string,planIds:string):View {
  // Open disclosures are presentation state of this list view only; another list or auth gets a new view.
  const value={listId,planIds,scope:null,baseline:{listId,planIds,scope:''},generation:++generation,inputGeneration:0,active:0,listeners:new Set<()=>void>(),panels:new Set<string>(),reference:createReferencePanelState(),referenceSheetAsked:undefined};
  const reload=registerAuxiliaryEdits({ownerId:`purchase-buffer/${key}`,identity:{kind:'shopping-list',id:key},boundary:api,operationTracking:'tickets',read:()=>({generation:value.generation,dirty:rawPending(view)||referencePending(view.reference),phase:'idle'})});
  const view=Object.assign(value,{reload});return view;
 }
 async function renderPurchase(el:HTMLElement,ctx:PageCtx):Promise<void>{
  let coverage:'tracked'|'read-only'|null='read-only';
  try{
  cleanup();const ticket=++epoch;
  const session=api.sessionKey();
  if(auth!==session){
   // A transport session can change without a browser logout event. Retire its editor
   // before returning a shared preview. The session still tracks any outstanding write.
   controller.dispose();
   for(const previous of views.values())previous.reload.dispose();
   views.clear();recent.length=0;
   auth=session;
   controller=createPurchaseForm(api,{at:new Date().toISOString()});
  }
  const form=controller,lang=ctx.lang,t=(key:ShoppingWord)=>shoppingText(lang,key),tr=(key:Parameters<typeof text>[1])=>text(lang,key);
  const tabular=!!ctx.refreshLocalPublication;
  if(tabular)el.classList.add('tm-table-view');
  const [routeId='',detailKind='',detailId='',rangeDate='',extra]=ctx.rest.split('/');
  const creating=!routeId||routeId==='new';
  const range=creating&&detailId?detailId:'all';
  const validRange=['all','day','week'].includes(range)&&(!rangeDate||/^\d{4}-\d{2}-\d{2}$/.test(rangeDate)&&Number.isFinite(Date.parse(`${rangeDate}T12:00:00Z`))&&new Date(`${rangeDate}T12:00:00Z`).toISOString().slice(0,10)===rangeDate);
  const detail=!creating&&(detailKind==='ingredient'||detailKind==='dish')&&validId(detailId);
  if((!creating&&!validId(routeId))||extra||(!creating&&(rangeDate||detailKind&&!detail))||(creating&&(!validRange||detailKind&&!validId(detailKind)||range!=='all'&&!rangeDate))){el.append(h('p',{role:'alert'},t('missing')));return;}
  if(api.mode==='unconfigured'||(api.mode==='real'&&!api.hasSessionToken())){
   // Hand off before the first await: a new publication can supersede an in-flight preview.
   coverage=null;
   ctx.setReloadCoverage?.('read-only');
   await renderPublishedOnly(el,ctx,{range:creating?range:'all',date:creating?rangeDate:'',savedList:!creating,shared:api.mode==='real'});return;
  }
  // Existing lists keep their own frozen basis. Only explicit scope reads
  // use a newly saved menu. Limited sessions still read the public revision.
  const publishedOnly=!!ctx.refreshLocalPublication&&api.mode==='real'&&!hasChefToken();
  const published=ctx.publication?.manifest;
  const allowed=(id:string)=>!publishedOnly||!!published?.commit&&published.plans.includes(id);
  const planRead=publishedOnly?{revision:published?.commit}:{};
  const requested=(creating&&detailKind)||ctx.planId||'';
  const initialPlan=allowed(requested)?requested:'';
  const entry=!routeId||(creating&&!!requested&&!initialPlan);
  const key=creating?`new/${initialPlan}${detailId?`/${detailId}/${rangeDate}`:''}`:routeId;
  const previous=views.get(key);
  if(creating&&previous?.completed&&!rawPending(previous)&&!previous.active){previous.reload.dispose();views.delete(key);}
  const view=views.get(key)??createView(key,creating?`shop-${new Date().toISOString().slice(0,10)}-${crypto.randomUUID().slice(0,8)}`:routeId,initialPlan);views.set(key,view);coverage='tracked';
  const live=()=>ticket===epoch&&el.isConnected&&controller===form&&auth===api.sessionKey();
  /**
   * A confirm that was sent belongs to the list, held under the login session and the controller that sent it. Its answer
   * is settled there whether or not this page is still the one shown: the cook may have gone to the list's own ingredient
   * detail and back, which is another page of this same list. Another session, controller or view ends it.
   */
  const requestHeld=()=>controller===form&&auth===api.sessionKey()&&views.get(key)===view;
  let error:unknown=null,errorPanel='',notFound=false,remote:PurchaseConflict|null=null,disposeDetail=()=>{},context=0;
  let index:ShoppingListIndex|null=null,indexError:unknown=null,indexBusy=false;
  const planChoices=new Map<string,PlanChoice>();let plansFailed=false;
  const teamPlans=ctx.refreshLocalPublication&&!publishedOnly?ctx.planSelection?.teamPlans:undefined;
  if(teamPlans){
   const selected=teamPlans.find(plan=>plan.id===ctx.planId);
   if(selected)planChoices.set(selected.id,selected);
   for(const plan of teamPlans)planChoices.set(plan.id,plan);
  }
  const w=(zh:string,en:string,uk:string)=>word(lang,zh,en,uk);
  el.classList.add('tm-page');el.classList.add('tm-purchase');const body=h('div',{});
  el.append(body,h('div',{class:'tm-head'},h('a',{href:hrefOf('purchase',detail?routeId:'')},tr('back')),h('h2',{class:'sr-only'},t('title')),chefOnly(()=>h('a',{href:adminHref('plan',ctx.planId??'')},tr('plan')))));
  // Every non-C1 readonly operation settles its own original handle, even after auth/navigation.
  async function read<T>(work:()=>Promise<T>,advance=true):Promise<T>{
   const handle=view.reload,operation=handle.beginOperation('read');if(advance)touch(view);
   try{const result=await work();handle.settleOperation(operation,'completed');return result;}
   catch(e){handle.settleOperation(operation,'failed');throw e;}
   finally{if(advance)touch(view);}
  }
  async function run(work:()=>Promise<unknown>,kind:'read'|'c1'='read',initial=false,origin=''){
   if(!live()||(!initial&&view.active))return;view.active++;error=null;errorPanel='';notify(view);
   try{await(kind==='read'?read(work):work());}catch(e){if(live()){error=e;errorPanel=origin;}}
   finally{view.active--;notify(view);}
  }
  function update(key:'listId'|'planIds',value:string){
   if(!live()||view[key]===value)return;view[key]=value;view.inputGeneration++;touch(view);
   const focused=document.activeElement instanceof HTMLElement?document.activeElement:null,active=focused?.dataset.focus;
   // The repaint replaces this input; keep the caret where the user is typing, not at its start.
   const caret=focused&&'selectionStart' in focused?[(focused as HTMLInputElement).selectionStart,(focused as HTMLInputElement).selectionEnd]:null;
   paint();
   if(active){const next=body.querySelector<HTMLInputElement>(`[data-focus="${active}"]`);next?.focus();if(next&&caret?.[0]!=null&&caret[1]!=null)next.setSelectionRange(caret[0],caret[1]);}
  }
  function rawNotice(){return h('p',{class:'tm-status dirty',role:'status','data-purchase-raw-pending':'true'},lang==='zh'?'清单名称或范围选择尚未应用。':lang==='en'?'The list ID or scope choices have not been applied.':'Назву списку або вибір діапазону ще не застосовано.');}
  function sourceVersion(revision:string){return h('details',{class:'tm-source'},h('summary',{},t('revision')),h('code',{},revision));}
  function scopeLabel(s:ShoppingSelection){const name=pick(view.scope?.plans[s.menuPlanRef]?.name??planChoices.get(s.menuPlanRef)?.name,lang);return `${displayDate(s.date,lang)} · ${tr(s.mealType)}${name?` · ${name}`:''}`;}
  function errorNode(e:unknown){return h('p',{class:'tm-error',role:'alert'},apiMessage(e,lang));}
  const keepPanel=(key:string,open:boolean)=>{if(open)view.panels.add(key);else view.panels.delete(key);};
  // Every paint rebuilds these disclosures; reopen them from the user's last choice for this list (#132).
  function panel(key:string,attrs:Record<string,string>,summary:string,...children:HTMLElement[]){
   const node=h('details',{...attrs,'data-panel':key,open:view.panels.has(key)},h('summary',{},summary),...children);
   node.addEventListener('toggle',()=>{if(node.isConnected&&live())keepPanel(key,node.open);});return node;
  }
  function paint(){
   if(!live())return;const busy=view.active>0;disposeDetail();disposeDetail=()=>{};
   // A toggle may still be queued when an async result repaints; the outgoing DOM holds the latest choice.
   for(const node of body.querySelectorAll('details'))if(node.dataset.panel)keepPanel(node.dataset.panel,node.open);
   const s=form.session.getState();context=s.contextId;
   if(s.identity&&s.phase!=='closed')for(const origin of views.values())if(origin.createdId===s.identity.id)origin.completed=!!s.source&&!s.dirty&&!s.operationId&&s.phase!=='conflict'&&s.phase!=='outcome-unknown';
   const loaded=!creating&&s.identity?.id===routeId&&s.phase!=='closed'&&s.draft&&form.basis;
   const nodes:HTMLElement[]=[];
   if(api.mode==='mock')nodes.push(h('p',{class:'tm-status'},tr('mock')));
   if(error)nodes.push(errorNode(error));
   if(rawPending(view))nodes.push(rawNotice());
   if(busy)nodes.push(h('p',{role:'status'},tr('loading')));
   if(!loaded){
    if(notFound)nodes.push(h('p',{role:'status'},t('noList')));
    nodes.push(h('section',{class:'tm-purchase-intro'},h('small',{},t('intro')),h('h2',{},t('headline'))));
    if(entry)nodes.push(discovery());
    else if(creating||notFound)nodes.push(scopeForm(false));
    else if(!busy)nodes.push(action(tr('retry'),()=>void load()));
    nodes.push(panel('open-by-id',{class:'tm-card tm-purchase-advanced'},w('按清单编号打开','Open by list ID','Відкрити за номером списку'),openForm()));
    replace(body,...nodes);return;
   }
   const list=s.draft!,basis=form.basis!;
   // A preview belongs to the blob its sheet was cut from. Once the list is saved again the words stay; that preview
   // is not confirmed. A request already sent is not the preview's: it is kept, unanswered or not, with its own refusal.
   if(reference.preview&&reference.preview.preview.expectedBlobSha!==s.source?.blobSha)
    Object.assign(reference,{preview:null,previewOf:null,previewError:null,requestId:null,saved:null,...(reference.pending?{}:{error:null})});
   if(s.source&&!s.dirty&&!s.operationId){const i=recent.findIndex(x=>x.id===list.id);if(i>=0)recent.splice(i,1);recent.unshift(structuredClone(list));recent.splice(5);}
   if(!view.scope){
    const selection=normalizeSelection(list.basis.selection),planIds=Object.keys(basis.projection.menuPlans).join(', ');
    view.scope={revision:basis.sourceRevision,planIds,plans:basis.projection.menuPlans,options:selection,selected:selection};
    if(view.planIds===view.baseline.planIds)view.planIds=planIds;
    view.baseline.planIds=planIds;view.baseline.scope=scopeKey(view.scope);touch(view);
   }
   const stateNode=status(s,lang);if(s.phase==='saved-but-unpublished'&&stateNode.firstChild)stateNode.firstChild.textContent=t('saved');if(s.phase==='saving'&&stateNode.firstChild)stateNode.firstChild.textContent=lang==='zh'?'正在保存清单…':lang==='en'?'Saving list…':'Збереження списку…';const savedVersion=stateNode.querySelector('details');savedVersion?.remove();nodes.push(stateNode);
   const record=h('details',{class:'tm-purchase-record'},h('summary',{},w('清单与资料','List and source records','Список і вихідні дані')),listReference(list.id),savedVersion,sourceVersion(basis.sourceRevision));
   if(s.error)nodes.push(errorNode(new ApiError(s.error.status,s.error.code,s.error.message,s.error.errors,s.error.retryAfter,s.error.reviewRequired)));
   if(detail){
    nodes.push(record);
    if(!detailsModule){nodes.push(h('p',{role:'status'},tr('loading')));if(!busy)nodes.push(action(tr('retry'),()=>void load()));replace(body,...nodes);return;}
    const holder=h('article',{});nodes.push(h('a',{href:hrefOf('purchase',list.id)},t('title')),holder);replace(body,...nodes);
    disposeDetail=detailsModule.renderTeamDetails(holder,{lang,localTeam:tabular&&!publishedOnly,projection:basis.projection,kind:detailKind as 'ingredient'|'dish',id:detailId,
     asset:(owner,pointer)=>read(()=>form.getAsset(owner,pointer)),techniqueAsset:async techniqueRef=>{
      const catalog=await read(()=>api.getCatalog({revision:basis.sourceRevision}));
      if(catalog.commit!==basis.sourceRevision)throw new ApiError(0,'revision_mismatch','');
      const index=catalog.techniques.findIndex(item=>item.id===techniqueRef);
      if(index<0)throw new ApiError(404,'not_found','');
      if(!live()||form.basis!==basis)throw new ApiError(0,'session_changed','');
      return read(()=>form.getAsset('data/techniques.json',`/${index}/image`));
     },href:(kind,id)=>hrefOf('purchase',`${list.id}/${kind}/${id}`),current:()=>{location.hash=adminHref(detailKind,detailId);}});return;
   }
   const dates=[...new Set(list.basis.selection.map(slot=>slot.date))].sort(),meals=[...new Set(list.basis.selection.map(slot=>tr(slot.mealType)))];
   const scopeTitle=`${dates.length>1?displayDateRange(dates[0]!,dates.at(-1)!,lang):dates[0]?displayDate(dates[0],lang):t('scope')} · ${meals.join(' / ')}`;
   nodes.push(h('section',{class:'tm-purchase-intro tm-purchase-loaded'},h('h2',{},t('title')),
    panel('dates',{class:'tm-purchase-scope'},scopeTitle,...list.basis.selection.map(slot=>h('p',{},scopeLabel(slot))))));
   const counts=countDecisions(list);
   nodes.push(h('div',{class:'tm-purchase-metrics',role:'group','aria-label':t('summary')},...(['check','buy','available','bought'] as const).map(decision=>h('div',{},h('small',{},t(decision)),h('b',{'data-decision-count':decision},String(counts[decision]))))));
   if(s.phase==='outcome-unknown'){const recover=action(tr('recover'),()=>void run(()=>form.reconcileUnknown(s.contextId),'c1'));recover.disabled=s.recovering||busy;nodes.push(recover);}
   if(s.phase==='conflict')nodes.push(conflictPanel(list));
   if(!s.source)nodes.push(h('p',{class:'tm-status'},t('first')));
   else if(!form.canDecide&&!s.operationId&&s.phase!=='conflict')nodes.push(h('p',{class:'tm-status'},t('changed')));
   const save=action(t('save'),()=>void run(()=>form.save(s.contextId),'c1'),true);save.disabled=busy||!s.dirty||!!s.operationId||s.phase==='conflict';nodes.push(h('div',{class:'tm-purchase-actions'},save,...copyPanels(list)),referenceEntry());
   // A new basis never carries a reference over (ADR-0013 §4). The rows are named here instead of falling quiet.
   const cleared=form.review?.referencesCleared??[];
   if(cleared.length)nodes.push(h('section',{class:'tm-card tm-references-cleared','data-references-cleared':'true',role:'status'},h('h3',{},referencesClearedTitle(lang)),
    h('ul',{},...cleared.map(item=>{const name=pick(basis.projection.ingredients[item.ingredientRef]?.name,lang)||item.ingredientRef;
     return h('li',{'data-ref':item.ingredientRef},markContent(h('span',{},name),name,lang));}))));
   const removed=form.review?.removed??[];
   if(removed.length)nodes.push(h('section',{class:'tm-card tm-removed'},h('h3',{},t('removed')),...removed.map(item=>h('p',{},`${item.ingredientRef} · ${t(item.decision)}${item.bought?` · ${t('bought')}`:''}`))));
   // Sections hold every candidate so each keeps its judgment buttons; a section copy lists only what the whole copy lists (buy, not bought).
   const sections=supplierSections(basis.projection.collection.items,basis.projection,lang,basis.estimate).sections;
   // Every saved Buy is sent, even when the stock reference says nothing needs ordering: the buyer's decision stands.
   const buying=supplierSections(buyItems(list),basis.projection,lang,basis.estimate,true).sections;
   const sectionCopy=(section:SupplierSection)=>{
    const found=buying.find(x=>x.supplier===section.supplier);
    const copied=copyAction('section',t('copySection'),found?supplierSectionText(found,lang,listDates(list)):'');copied.button.disabled=!found;
    if(!found)copied.card.append(h('p',{class:'muted','data-copy-section-none':''},t('copySectionNone')));
    else if(found.keptCovered)copied.card.append(keptNote(found.keptCovered));
    return copied.card;
   };
   // A choice repaints the list. Keep keyboard focus on that same control and row.
   const focused=tabular?document.activeElement?.getAttribute('data-purchase-focus'):null;
   let row=0;
   nodes.push(renderCandidates({lang,...basis.projection,estimate:basis.estimate,compact:true,tabular,openRows:view.panels,sections,sectionCopy,
    href:(kind,id)=>hrefOf('purchase',`${list.id}/${kind}/${id}`),controls:(id)=>decisions(id,list,row++),
    references:{quantityOf:ref=>list.items.find(item=>item.ingredientRef===ref)?.reference?.quantity,onClear:askClear}}));
   nodes.push(record,panel('scope',{class:'tm-purchase-advanced'},t('apply'),scopeForm(true)));replace(body,...nodes);
   if(focused&&/^[0-9]+-(check|buy|available|bought)$/.test(focused)){
    body.querySelector<HTMLElement>(`[data-purchase-focus="${focused}"]`)?.focus({preventScroll:true});
   }
  }
  // ----- This list's reference (ADR-0013 §4). The words live in this view only; the service is the only judge of them. -----
  const reference=view.reference;
  /** A control of the reference panel repaints the page as it is used: hand focus and caret back to it. */
  function retype(){
   const focused=document.activeElement instanceof HTMLElement?document.activeElement:null,active=focused?.dataset.focus;
   const typing=focused&&'selectionStart' in focused?(focused as HTMLInputElement):null;
   const caret=typing&&typeof typing.selectionStart==='number'?[typing.selectionStart,typing.selectionEnd]:null;
   touch(view);paint();
   if(!active)return;
   const next=body.querySelector<HTMLInputElement>(`[data-focus="${active}"]`);
   next?.focus({preventScroll:true});
   if(next&&caret)next.setSelectionRange(caret[0]!,caret[1]!);
  }
  /**
   * A typed row or a chosen row is the cook's answer on the sheet as it stands. The answer is remembered with that
   * sheet's scope; with no answer there is no scope to remember.
   */
  function answered(){
   if(!reference.fills.size&&!Object.keys(reference.picks).length)reference.answeredOn=null;
   else if(reference.answeredOn===null&&reference.template)reference.answeredOn=referenceScope(reference.template.basis);
  }
  /**
   * The sheet as the service cuts it from the list saved now. Typed rows and chosen rows were given on the sheet as it
   * was cut. On a list saved again with the same scope they follow into the fresh sheet: the rows are the same, and a
   * chosen row is kept only while its number on the sheet is still that row. On a list saved with another scope they
   * say nothing about its rows: the same row may stand for more meals now, and the same number may be another row.
   * They are dropped, and the page says so.
   */
  async function referenceSheetNow(){
   const {template,fills}=reference,blob=form.session.getState().source?.blobSha;
   if(template&&template.expectedBlobSha===blob)return template;
   const fresh=await form.referenceTemplate(live);
   if(!fresh)throw new ApiError(0,'session_changed','');
   if(reference.answeredOn!==null&&reference.answeredOn!==referenceScope(fresh.basis)){
    fills.clear();reference.picks={};reference.answeredOn=null;reference.scopeChanged=true;
   }else{
    for(const [name,pick] of Object.entries(reference.picks))if(fresh.items.find(item=>item.row===pick.row)?.ingredientRef!==pick.ingredientRef)delete reference.picks[name];
    for(const ref of fills.keys())if(!fresh.items.some(item=>item.ingredientRef===ref))fills.delete(ref);
    answered();
   }
   reference.template=fresh;return fresh;
  }
  /**
   * The draft changed. A preview of what was there confirms nothing; a confirm already sent keeps its own request.
   * What the service did with that request, and whether this page has read the list back, are not the draft's to end.
   */
  function editDraft(words=false){
   reference.revision++;
   // A pick is for a name in the words: new words may not hold that name any more.
   if(words){reference.picks={};answered();}
   if(reference.pending)return;
   Object.assign(reference,{preview:null,previewOf:null,requestId:null,error:null,previewError:null});
  }
  /** A typed row joins the draft or leaves it. */
  function fill(ingredientRef:string,fill:ReferenceFill|null){
   if(fill)reference.fills.set(ingredientRef,fill);else reference.fills.delete(ingredientRef);
   reference.invalid=false;reference.scopeChanged=false;answered();editDraft();
  }
  /**
   * The cook picks, for a name that several rows share, which row was meant; null takes the choice back. The service
   * judges the pick. The row is remembered as the row it is, not only as the number it had.
   */
  function pickRow(name:string,row:number|null,ingredientRef?:string){
   const picks={...reference.picks};
   if(row===null||!ingredientRef)delete picks[name];else picks[name]={row,ingredientRef};
   reference.picks=picks;reference.scopeChanged=false;answered();editDraft();
   void run(previewReference,'read',false,'reference');
  }
  /** Read only. The service judges the words and the typed rows against the saved list. */
  async function previewReference(){
   const transcript=reference.transcript.trim()||undefined;
   // An emptied draft has nothing to confirm, and neither has the preview of what it held. The request already sent
   // is not answered for good: its error stays until its retry does.
   if(!transcript&&!reference.fills.size){
    if(live())Object.assign(reference,{preview:null,previewOf:null,previewError:null,...(reference.pending?{}:{requestId:null,error:null})});
    return;
   }
   const asked=reference.revision;
   try{
    const template=await referenceSheetNow();
    const result=await form.previewReference(referenceSheet({...reference,template})!,transcript,live,referencePicks(reference));
    // The answer is of the draft it was asked for. If the cook has typed since, it describes what is no longer there.
    if(!live()||reference.revision!==asked)return;
    // A preview is one content; confirmed, it gets a request ID of its own. What the service did with the request
    // sent before it, and whether this page has read it back, are kept: they end with a retry or a reading, not a preview.
    if(result)Object.assign(reference,{preview:result,previewOf:asked,previewError:null,...(reference.pending?{}:{requestId:null,error:null})});
   }catch(e){
    // A refusal of the preview is the preview's own. It is not the answer to a request already sent: that one keeps its
    // "not known" and its retry, and the service, not the preview, says what became of it.
    if(live()&&reference.revision===asked){reference.previewError=e;if(e instanceof ApiError&&e.status===409)await refreshAfterConflict();}
   }
  }
  /**
   * The one write. A first confirm is the ready rows of the preview of the draft as it stands, under the blob its
   * sheet was cut from. A retry is the request that was already sent, word for word, whatever the draft is now.
   * They are two doors: a request not answered for good is sent again only by its retry. The confirm of the draft as
   * it stands now is another request, and waits until that one is answered for good.
   */
  async function confirmReference(retry=false){
   // The request is kept apart from the draft: the cook may go on typing while it is on its way or unanswered.
   const sent=retry?reference.pending:reference.pending?null:referencePendingConfirm(reference);
   if(!sent||!form.canReference)return;
   reference.requestId=sent.confirm.requestId;reference.pending=sent;reference.saved=null;
   try{
    // A retry goes as it was cut, under the lock it was cut from: the page may hold another saved list since, and the
    // service knows the request by its ID. A first confirm is checked against the list the page holds.
    // What the service answered is settled on the list's request. It is not this page's to keep or to drop: the cook may
    // have left for the list's own detail while it was on its way, and the page shown then is told by the repaint.
    const outcome=await form.confirmReference(sent.confirm,retry);
    if(!requestHeld())return;
    reference.pending=null;
    // Nothing was sent: the list this controller holds was not the one the request was cut from.
    if(!outcome){reference.error=new ApiError(409,'stale_template','');Object.assign(reference,{preview:null,previewOf:null});return;}
    // The service saved what was sent. The draft goes only if the cook has not changed it since.
    if(sent.revision===reference.revision)Object.assign(reference,{transcript:'',fills:new Map(),picks:{},answeredOn:null,scopeChanged:false,preview:null,previewOf:null,invalid:false});
    else Object.assign(reference,{preview:null,previewOf:null});
    reference.requestId=null;reference.error=null;reference.previewError=null;
    reference.saved={count:sent.confirm.changes.length,replayed:outcome.replayed};
    // No page held the list when the answer came, so the saved list was not read back. The answer stands; nothing more is
    // confirmed until a page that holds the list reads it.
    reference.unread=outcome.reread?null:{count:reference.saved.count,replayed:outcome.replayed};
   }catch(e){
    if(!requestHeld())return;
    // Without an answer the request may have landed: only this same request may be sent again, and the service knows it.
    const lost=!(e instanceof ApiError)||e.status===0;
    reference.error=lost?new ApiError(0,REFERENCE_OUTCOME_UNKNOWN,''):e;
    // A refusal is the service's answer to that request: it is over, and the draft is the cook's to change.
    if(!lost){reference.pending=null;if(e.status===409)await refreshAfterConflict();}
   }
  }
  /** A refusal that names the saved list means this page holds an older one: read it again. The words and the explanation stay. */
  async function refreshAfterConflict(){
   // The preview was of the list this page held. It goes first: the repaint after the reread must keep the explanation.
   Object.assign(reference,{preview:null,previewOf:null,requestId:null,saved:null});
   // The list is read for the document the controller holds, under whichever page is bound to it now, and only while that
   // document is this list's: the page shown when the refusal came, the page the cook comes back to while the answer is on
   // its way, or none. A page of its own that was left meanwhile cannot make the answer void: the cook who is back on the
   // list by then gets it there. Another list held meanwhile is neither read nor touched, and when the answer finds one
   // held, this list is read by the next page that holds it.
   let reread=false,failed=false;
   try{reread=await form.refreshSavedDocument(routeId);}catch{failed=true;}
   if(!requestHeld())return;
   if(reread){reference.template=null;reference.unread=null;reference.older=false;return;}
   // Not adopted. The list is still the older one when another list is held now, and when the reading itself failed
   // (given up after its time, or the network down), whether the cook is away or on this very page: nothing is
   // confirmed from the older one. The next page that holds this list reads it itself; a page of it that is shown
   // now says so and offers to read it again.
   if(!live()||failed)reference.older=true;
  }
  /** The saved list is read again after a confirm this page could not read back, or after a refusal that found it older while another list was held or the reading back of it failed. Until it is, nothing more is confirmed. */
  async function rereadSaved(){
   // Read for the list document, as after a refusal: a page of the list left while the answer is on its way does not make
   // it void. The cook back on the list by then gets it there; another list held meanwhile is neither read nor touched,
   // and what is still to be read is read by the next page that holds this list.
   if(!await form.refreshSavedDocument(routeId))return;
   if(!requestHeld())return;
   reference.template=null;reference.unread=null;reference.older=false;
  }
  /** The row's own button only asks for a preview of the clearing; the confirm is the cook's, in the panel. */
  function askClear(ingredientRef:string){
   if(!live()||view.active)return;
   keepPanel('reference',true);fill(ingredientRef,{operation:'clear'});
   void run(previewReference,'read',false,'reference');
  }
  function referenceEntry(){
   const busy=view.active>0;
   // The preview was cut from the list as this page held it. Once the page holds another saved list, it is the preview of
   // a list that is no longer: it confirms nothing, and the cook asks again.
   if(reference.preview&&reference.template&&reference.template.expectedBlobSha!==form.session.getState().source?.blobSha)Object.assign(reference,{preview:null,previewOf:null});
   const held=form.basis;
   const node=panel('reference',{class:'tm-purchase-advanced'},referencePanelTitle(lang),renderReferencePanel({
    lang,state:reference,busy,canConfirm:!busy&&form.canReference,saved:!!form.session.getState().source,
    // The table's own names of this list's rows (ADR-0013 §3); the panel uses them only on a sheet of this same basis.
    names:held?referenceNames({sourceRevision:held.sourceRevision,selection:held.projection.selection},held.projection,lang):undefined,
    // New words end the preview they no longer match, unless a confirm of it is still unanswered.
    onTranscript:text=>{reference.transcript=text;editDraft(true);retype();},
    onManual:patch=>{Object.assign(reference.manual,patch);reference.invalid=false;retype();},
    onManualOpen:open=>{reference.manualOpen=open;},
    onTypedInvalid:()=>{reference.invalid=true;retype();},
    picks:reference.picks,onPick:pickRow,
    // A typed row joins the draft and is judged at once, together with the words.
    onFill:(ingredientRef,change)=>{fill(ingredientRef,change);void run(previewReference,'read',false,'reference');},
    onPreview:()=>void run(previewReference,'read',false,'reference'),
    onConfirm:()=>void run(confirmReference,'c1',false,'reference'),
     // Cancel drops the draft. What the service did with the request that was sent, and the reading back it still
     // needs, are not the draft's.
     onCancel:()=>{const {template,unread,saved,older}=reference;Object.assign(reference,createReferencePanelState(),{template,unread,saved,older});touch(view);paint();},
     onRetry:()=>void run(()=>confirmReference(true),'c1',false,'reference'),
    onReread:()=>void run(rereadSaved,'read',false,'reference'),
   }));
   // Opening the panel is the first thing that reads about references: the typed row needs the list's rows to choose from.
   // A panel rebuilt while it is open gets a toggle of the browser's own once it is attached, and a read paints the page
   // again. So one saved state of the list is read once, however often the page is painted. Only the cook's own opening
   // asks anew, which is also the way back after a refusal.
   let byTheBrowser=node.open;
   const sheetWanted=()=>reference.template?.expectedBlobSha!==form.session.getState().source?.blobSha;
   node.addEventListener('toggle',()=>{
    const cook=!byTheBrowser;byTheBrowser=false;
    if(cook)view.referenceSheetAsked=undefined;
    const blob=form.session.getState().source?.blobSha;
    if(!node.open||!node.isConnected||!live()||view.active||!sheetWanted()||view.referenceSheetAsked===blob)return;
    view.referenceSheetAsked=blob;
    void run(referenceSheetNow,'read',false,'reference');
   });
   return node;
  }
  function listReference(id:string){return h('p',{class:'tm-list-reference'},w('清单编号','List number','Номер списку'),' · ',h('code',{},id));}
  function savedLink(item:ShoppingListSummary,continuing=false){
   const dates=[...new Set(item.selection.map(s=>s.date))].sort(),label=dates.length>1?displayDateRange(dates[0]!,dates.at(-1)!,lang):dates[0]?displayDate(dates[0],lang):w('未记录日期','Date unrecorded','Дату не записано');
   return h('article',{class:'tm-saved-list'},h('a',{href:hrefOf('purchase',item.id)},h('b',{},label),h('span',{},`${[...new Set(item.selection.map(slot=>tr(slot.mealType)))].join(' / ')} · ${item.itemCount} ${w('项材料','ingredients','інгредієнтів')} · ${item.selection.length} ${w('餐次','meal slots','прийомів їжі')}`),continuing?h('strong',{},w('继续这份清单','Continue list','Продовжити цей список')):null),
    h('div',{class:'tm-saved-progress',role:'group','aria-label':w('已保存判断','Saved decisions','Збережені рішення')},h('p',{},w('已保存判断','Saved decisions','Збережені рішення')),...(['check','buy','available','bought'] as const).map(decision=>h('div',{},h('span',{},t(decision)),h('b',{'data-decision-count':decision},String(item.decisionCounts[decision]))))),listReference(item.id),
    h('details',{},h('summary',{},w('查看范围','View scope','Переглянути діапазон')),...item.selection.map(s=>h('p',{},scopeLabel(s))),supportDetails(lang,JSON.stringify({id:item.id,selection:item.selection}))));
  }
  const matchingLists=(selection:ShoppingSelection[])=>index?.items.filter(item=>selectionKey(item.selection)===selectionKey(selection))??[];
  const indexComplete=()=>!!index&&!indexBusy&&!indexError&&!index.nextCursor&&!index.skipped;
  function savedIndex(selection?:ShoppingSelection[]){
   const card=h('section',{[selection?'data-same-scope':'data-shopping-index']:'true'},h('h3',{},selection?w('相同范围的已保存清单','Saved lists for this exact scope','Збережені списки для цього діапазону'):w('已保存的清单','Saved lists','Збережені списки')));
   if(!selection&&recent.length)card.append(h('details',{},h('summary',{},w('本次使用最近打开','Recently opened in this session','Нещодавно відкриті в цьому сеансі')),...recent.map(list=>savedLink({id:list.id,selection:list.basis.selection,itemCount:list.items.length,decisionCounts:countDecisions(list)}))));
   if(indexBusy)card.append(h('p',{role:'status'},tr('loading')));
   const items=selection?matchingLists(selection):index?.items??[];
   card.append(...items.map(item=>savedLink(item,!!selection)));
   if(indexComplete()&&!items.length)card.append(h('p',{},selection?w('这个范围还没有已保存清单。','No saved list has this exact scope.','Для цього діапазону ще немає збереженого списку.'):w('还没有保存的采购清单。先从计划选择采购范围。','No saved shopping lists yet. Choose a plan to start.','Збережених списків ще немає. Спочатку виберіть план.')));
   if(index?.nextCursor)card.append(h('p',{},w('当前仅检查了部分清单，还有下一页。','Only part of the saved lists has been checked. More results are available.','Перевірено лише частину списків. Доступна наступна сторінка.')));
   if(index?.skipped)card.append(h('p',{role:'status'},`${index.skipped} ${w('份记录无法读取，清单列表不完整。请联系管理员检查。','records could not be read; this list is incomplete. Ask an administrator to check.','записів не вдалося прочитати; список неповний. Зверніться до адміністратора.')}`));
   if(indexError)card.append(h('p',{role:'alert'},w('清单列表读取失败；不能据此判断没有清单。','Saved lists could not be loaded; this does not mean none exist.','Не вдалося завантажити списки; це не означає, що їх немає.')),errorNode(indexError));
   if(indexError&&index?.items.length)card.append(h('p',{role:'status'},w('以上是上次读到的清单和已保存判断；本次未更新成功。','Showing previously loaded lists and saved decisions; this refresh failed.','Показано попередньо завантажені списки та рішення; оновлення не вдалося.')));
   const more=action(index?.nextCursor?w('加载更多','Load more','Завантажити ще'):indexError?tr('retry'):w('刷新清单','Refresh lists','Оновити списки'),()=>void loadIndex(index?.nextCursor??undefined));more.disabled=indexBusy;card.append(more);
   return card;
  }
  function discovery(){
   const card=savedIndex();
   const start=h('section',{class:'tm-card'},h('h3',{},w('从计划新建清单','Create from a plan','Створити з плану')));
   for(const [id,plan] of planChoices){
    if(!plan)continue;
    const label=ctx.refreshLocalPublication ? planChoiceLabel(plan,lang)
      : pick(plan.name,lang)||w('已保存的计划','Saved plan','Збережений план');
    start.append(h('a',{class:'tm-button',href:hrefOf('purchase',`new/${id}/all`)},label));
   }
   if(publishedOnly){
    if(!planChoices.size||plansFailed)start.append(h('p',{},w('暂时无法列出全部已发布的菜单。仍可打开已保存的清单。','Some published menus are unavailable. You can still open saved lists.','Деякі опубліковані меню недоступні. Збережені списки можна відкрити.')));
   }else if(!planChoices.size||plansFailed)start.append(h('p',{},w('未能列出可用计划。可从排菜单页打开所需计划，再选择“建立采购清单”。','Available plans could not be listed. Open a plan on the planning page and choose “Create shopping list”.','Не вдалося показати доступні плани. Відкрийте потрібний план і виберіть «Створити список покупок».')));
   append(start,chefOnly(()=>h('a',{href:adminHref('plan',ctx.planId??'')},tr('plan'))));card.append(start);return card;
  }
  async function loadIndex(cursor?:string){
   if(!live()||indexBusy)return;indexBusy=true;indexError=null;paint();
   try{const result=await read(()=>api.listShoppingLists({cursor,force:true}),false);if(!live())return;
    if(cursor&&index&&result.commit!==index.commit)throw new ApiError(0,'revision_mismatch','');
    index=cursor&&index?{...result,items:[...index.items,...result.items],skipped:index.skipped+result.skipped}:result;
   }catch(e){if(live())indexError=e;}finally{indexBusy=false;paint();}
  }
  async function loadPlans(){
   if(teamPlans)return;
   const ids=[...new Set([ctx.planId,...(published?.plans??[])].filter((id):id is string=>!!id&&validId(id)&&allowed(id)))];
   const results=await read(()=>Promise.allSettled(ids.slice(0,20).map(async id=>[id,(await api.getPlan(id,planRead))?.content??null] as const)));
   if(!live())return;plansFailed=ids.length>20;
   for(const result of results){
    if(result.status==='fulfilled'&&result.value[1]){
     const [id,plan]=result.value;
     planChoices.set(id,publishedPlanChoice(id,plan));
    }else plansFailed=true;
   }
   paint();
  }
  function openForm(){
   const busy=view.active>0;
   const id=h('input',{value:view.listId,pattern:'[a-z][a-z0-9-]*',required:true,'data-focus':'list-id'});id.addEventListener('input',()=>update('listId',id.value));
   const open=h('button',{type:'submit',class:'tm-button'},t('open'));open.disabled=busy;
   const formEl=h('form',{class:'tm-card tm-tools'},field(t('id'),id),open,h('a',{href:hrefOf('purchase','new')},t('new')));
   formEl.addEventListener('submit',e=>{e.preventDefault();if(live()&&!busy&&validId(id.value))location.hash=hrefOf('purchase',id.value);});return formEl;
  }
  async function readScope(){
   // Settling an older read is not a new user choice. Only input edits invalidate this scope.
   const captured=view.inputGeneration,planIds=view.planIds;
   const ids=[...new Set(planIds.split(',').map(s=>s.trim()).filter(Boolean))];
   if(!ids.length||ids.some(id=>!validId(id)||!allowed(id)))throw new ApiError(400,'invalid_selection','');
   const first=await api.getPlan(ids[0]!,{...planRead,force:true});if(!first)throw new ApiError(404,'not_found','');
   const sources:[string,Source<AnyMenuPlan>][]=[[ids[0]!,first]];
   for(const id of ids.slice(1)){const source=await api.getPlan(id,{revision:first.commit,force:true});if(!source)throw new ApiError(404,'not_found','');sources.push([id,source]);}
   if(!live()||view.inputGeneration!==captured)return;
   if(sources.some(([,source])=>source.commit!==first.commit))throw new ApiError(0,'revision_mismatch','');
   const prior=view.scope?.selected??(!creating?form.session.getState().draft?.basis.selection:undefined);
   const options=normalizeSelection([...sources.flatMap(([menuPlanRef,source])=>source.content.meals.map(m=>({menuPlanRef,date:m.date,mealType:m.mealType}))),...(prior??[]).filter(s=>ids.includes(s.menuPlanRef))]);
   const end=rangeDate?new Date(`${rangeDate}T12:00:00Z`):null;if(end)end.setUTCDate(end.getUTCDate()+6);
   const selected=prior?options.filter(s=>prior.some(p=>slotKey(s)===slotKey(p))):options.filter(s=>range==='all'||range==='day'&&s.date===rangeDate||range==='week'&&s.date>=rangeDate&&s.date<=end!.toISOString().slice(0,10));
   view.scope={revision:first.commit,planIds,plans:Object.fromEntries(sources.map(([id,source])=>[id,source.content])),options,selected};touch(view);
  }
  function scopeForm(existing:boolean){
   const busy=view.active>0;
   const generated=!existing&&view.createdId===view.listId;
   const resume=()=>h('section',{class:'tm-card'},h('p',{},w('这份清单已生成，请打开继续处理并保存。','This list has been created. Open it to continue and save.','Цей список уже створено. Відкрийте його, щоб продовжити та зберегти.')),h('a',{class:'tm-button primary',href:hrefOf('purchase',view.createdId!)},t('open')));
   if(generated&&!rawPending(view))return resume();
   const input=h('input',{value:view.planIds,'data-focus':'plan-ids'});input.addEventListener('input',()=>update('planIds',input.value));
   // The page-level alert stays; this copy keeps a failed read/apply next to the action that caused it.
   const failed=(origin:string)=>error&&errorPanel===origin?[h('p',{class:'tm-error'},apiMessage(error,lang))]:[];
   // Reading only refreshes the choices shown here; applying stays a separate explicit action.
   const read=action(publishedOnly?w('读取已发布的菜单','Read published plans','Завантажити опубліковані меню'):t('read'),()=>void run(readScope,'read',false,'scope-read'));read.disabled=busy||(existing&&!form.canRebase);
   const advanced=panel('plan-ids',{class:'tm-purchase-advanced'},w('调整计划编号','Change plan IDs','Змінити номери планів'),field(t('plans'),input));
   const card=h('section',{class:'tm-card'},h('h3',{},existing?t('apply'):t('new')),h('p',{},w('选择日期和餐次；清单编号已自动生成。','Choose dates and meals. The list ID is generated automatically.','Виберіть дати та прийоми їжі. Номер списку створено автоматично.')),advanced,read,...failed('scope-read'));
   if(generated)card.prepend(resume());
   if(existing&&!form.canRebase){const phase=form.session.getState().phase;card.append(h('p',{class:'muted'},phase==='conflict'?tr('conflict'):phase==='outcome-unknown'?tr('unknown'):t('saveBefore')));}
   if(!existing){const name=h('input',{value:view.listId,pattern:'[a-z][a-z0-9-]*','data-focus':'new-list-id'});name.addEventListener('input',()=>update('listId',name.value));advanced.append(field(w('清单编号','List ID','Номер списку'),name));}
   if(view.scope){
    const scope=view.scope;card.append(sourceVersion(scope.revision));
    if(!scope.options.length)card.append(h('p',{role:'status'},w('此计划还没有餐次。先在排菜单页添加并保存。','This plan has no meals. Add and save meals on the planning page first.','У плані ще немає прийомів їжі. Спочатку додайте та збережіть їх.')));
    else if(!scope.selected.length)card.append(h('p',{role:'status'},w('当前范围没有选中餐次，请从下面选择。','No meals selected for this range. Choose below.','У цьому діапазоні не вибрано прийомів їжі. Виберіть нижче.')));
    for(const option of scope.options){const checkbox=h('input',{type:'checkbox',checked:scope.selected.some(s=>slotKey(s)===slotKey(option))});checkbox.disabled=busy;
     checkbox.addEventListener('change',()=>{if(!live()||view.scope!==scope||busy)return;scope.selected=normalizeSelection(checkbox.checked?[...scope.selected,option]:scope.selected.filter(s=>slotKey(s)!==slotKey(option)));view.inputGeneration++;touch(view);paint();});
     card.append(h('label',{class:'tm-slot'},checkbox,h('span',{},scopeLabel(option))));}
    if(!existing&&scope.selected.length)card.append(savedIndex(scope.selected));
    const checkedIndex=index,checkedError=indexError,choiceScope=scopeKey(scope);
    const createLabel=indexBusy?t('create'):!indexComplete()?w('未查全旧单，仍要新建','Create despite incomplete search','Створити попри неповну перевірку'):matchingLists(scope.selected).length?w('新建另一份清单','Create another list','Створити окремий список'):t('create');
    if(!existing&&!indexBusy&&!indexComplete())card.append(h('p',{class:'muted'},w('可能还有同范围旧单。可继续检查，也可明确新建；已有清单会保留。','Other lists may have this scope. Keep checking or explicitly create a separate list; existing lists stay unchanged.','Можуть бути інші списки з цим діапазоном. Продовжте перевірку або створіть окремий список; наявні залишаться без змін.')));
    if(!existing)card.append(h('p',{class:'muted'},w('新建共享材料清单：仅合并明确绑定同一标准 ID 的材料。已有清单及购买判断保留。','Create a shared ingredient list: only explicit bindings to the same standard ID are grouped. Existing lists and purchase decisions stay unchanged.','Створити список спільних інгредієнтів: об’єднуються лише явні прив’язки до одного стандартного ID. Наявні списки й рішення збережено.')));
    const apply=action(existing?t('apply'):createLabel,()=>void run(async()=>{
     // This visible choice belongs to the exact scope and discovery result shown.
     if(!existing&&(indexBusy||checkedIndex!==index||checkedError!==indexError||scope!==view.scope||choiceScope!==scopeKey(scope)))return;
     if(!scope.selected.length||!validId(view.listId)||view.planIds!==scope.planIds)throw new ApiError(400,'invalid_selection',t('choose'));
     const id=view.listId,baseline={listId:id,planIds:view.planIds,scope:scopeKey(scope)};
     const request={revision:scope.revision,selection:structuredClone(scope.selected),at:new Date().toISOString()};
     const result=existing?await form.rebase(request,live):await form.create(id,{...request,shoppingListVersion:'2'},live);
     if(result){view.baseline=baseline;if(!existing){view.createdId=id;view.completed=false;}touch(view);if(!existing&&live())location.hash=hrefOf('purchase',id);}
    },'read',false,'scope-apply'),true);apply.disabled=generated||busy||(!existing&&indexBusy)||!scope.selected.length||!validId(view.listId)||view.planIds!==scope.planIds||(existing&&!form.canRebase);card.append(apply,...failed('scope-apply'));
   }return card;
  }
  function decisions(id:string,list:ShoppingList,row:number){
   const busy=view.active>0;
   const item=list.items.find(x=>x.ingredientRef===id)!,s=form.session.getState(),captured=s.contextId;
   const group=h('div',{class:'tm-decisions'});
   for(const decision of ['check','buy','available'] as const){
    const button=action(t(decision),()=>{try{form.decide(id,decision,undefined,captured);}catch(e){error=e;paint();}});
    if(tabular)button.setAttribute('data-purchase-focus',`${row}-${decision}`);
    button.setAttribute('aria-pressed',String(item.decision===decision));
    button.disabled=busy||!form.canDecide||(decision!=='check'&&!Object.hasOwn(form.basis!.projection.ingredients,id));
    group.append(button);
   }
   if(tabular||item.decision==='buy'){
    const bought=h('input',{type:'checkbox',checked:item.bought===true});
    if(tabular)bought.setAttribute('data-purchase-focus',`${row}-bought`);
    bought.disabled=item.decision!=='buy'||busy||!form.canDecide;
    bought.addEventListener('change',()=>{
     if(bought.disabled)return;
     try{form.decide(id,'buy',bought.checked,captured);}catch(e){error=e;paint();}
    });
    group.append(h('label',{class:'tm-slot'},bought,t('bought')));
   }
   if(item.previous)group.append(h('p',{class:'muted'},`${t('previous')}: ${t(item.previous.decision)}${item.previous.bought?` · ${t('bought')}`:''} · ${item.previous.basis.sourceRevision.slice(0,8)}`));return group;
  }
  function conflictPanel(list:ShoppingList){
   const card=h('section',{class:'tm-card'},action(tr('compare'),()=>void run(async()=>{const result=await form.compareRemote(live);if(!live())return;remote=result;if(!remote)throw new ApiError(404,'not_found','');})));
   if(remote){const summary=(title:string,value:ShoppingList)=>h('section',{},h('h3',{},title),...value.basis.selection.map(s=>h('p',{},scopeLabel(s))),...value.items.map(item=>h('p',{},`${item.ingredientRef} · ${t(item.decision)}${item.bought?` · ${t('bought')}`:''}`)));
    card.append(h('div',{class:'tm-compare'},summary(tr('local'),list),summary(tr('remote'),remote.source.content)));
    const compared=remote;
    card.append(action(t('keep'),()=>void run(()=>adopt(compared,'keep-local'))),action(tr('adopt'),()=>void run(()=>adopt(compared,'remote'))));
   }return card;
  }
  async function adopt(compared:PurchaseConflict,choice:'remote'|'keep-local'){
   const captured=view.generation,pending=rawPending(view);
   if(!await form.adoptRemote(compared,choice,live)||!live())return;
   const basis=form.basis!,list=form.session.getState().draft!,selection=normalizeSelection(list.basis.selection);
   const planIds=Object.keys(basis.projection.menuPlans).join(', ');
   const scope:Scope={revision:basis.sourceRevision,planIds,plans:basis.projection.menuPlans,options:selection,selected:selection};
   // Explicit adoption advances the real baseline; later raw input still belongs to its owner.
   if(!pending&&view.generation===captured){view.listId=list.id;view.planIds=planIds;view.scope=scope;}
   view.baseline={listId:list.id,planIds,scope:scopeKey(scope)};touch(view);
  }
  // Buy items the stock reference covers are listed without a quantity; the note says the amount is the buyer's to confirm.
  function keptNote(n:number){
   return h('p',{class:'muted','data-copy-kept':''},w(`其中 ${n} 种库存参考已够，按你标的「待买」列出，数量待定，请自己确认。`,
    n===1?'1 of them is covered by the stock reference but listed because you marked it Buy; quantity to confirm.':`${n} of them are covered by the stock reference but listed because you marked them Buy; quantity to confirm.`,
    `З них ${n}: за довідкою про запас вистачає, але в списку, бо ви позначили «Купити»; кількість уточнити.`));
  }
  // Each clipboard attempt keeps its own reload-safety ticket on this view.
  function copyAction(kind:'suppliers'|'record'|'section',label:string,content:string,...notes:HTMLElement[]){
   return copyCard(lang,kind,label,content,notes,live,()=>{const handle=view.reload,operation=handle.beginOperation('write');touch(view);return outcome=>{handle.settleOperation(operation,outcome);touch(view);};});
  }
  // Suppliers get forwardable orders only; the unchanged full record stays one step aside for the kitchen.
  function copyPanels(list:ShoppingList){
   const basis=form.basis!,orders=supplierCopy(list,basis.projection,lang,basis.estimate),{check,bought}=countDecisions(list);
   const scope=tabular?h('p',{class:'muted'},orders.items?w(`只复制待买的 ${orders.items} 项`,`Copy only items left to buy (${orders.items})`,`Копіюються лише позиції для купівлі (${orders.items})`):t(bought?'copySuppliersDone':'copySuppliersNone'))
    :h('p',{class:'muted'},t(orders.items?'copySuppliersScope':bought?'copySuppliersDone':'copySuppliersNone'),check?w(`另有 ${check} 项待核对，未列入。`,` ${check} still to check, not included.`,` Ще до перевірки: ${check}, не включено.`):'');
   const suppliers=copyAction('suppliers',t('copySuppliers'),orders.text,scope,...(orders.keptCovered?[keptNote(orders.keptCovered)]:[]));suppliers.button.disabled=!orders.items;
   const record=copyAction('record',t('copyRecord'),shoppingCopy(list,basis.projection,lang,basis.estimate));
   return [suppliers.card,record.card];
  }
  async function load(){await run(async()=>{if(detail&&!detailsModule){const loaded=await import('./team-details');if(!live())return;detailsModule=loaded;}const result=await form.load(routeId,live);if(live())notFound=!result;},'read',true);}
  view.listeners.add(paint);
  const unsub=form.session.subscribe(paint),stop=onDetached(el,()=>{view.listeners.delete(paint);unsub();disposeDetail();if(controller===form&&auth===api.sessionKey()&&form.session.getState().contextId===context)form.detach();});cleanup=()=>{view.listeners.delete(paint);unsub();stop();disposeDetail();};
  if(creating){paint();if(entry)await Promise.allSettled([loadIndex(),loadPlans()]);else await Promise.allSettled([loadIndex(),...(detailId&&!view.scope&&!rawPending(view)?[run(async()=>{await readScope();if(live()&&view.scope)view.baseline.scope=scopeKey(view.scope);},'read',true)]:[])]);}else{
   await load();
   // A confirm the service answered while no page held this list is saved, and the list was not read back; so is a list
   // a confirm of which was refused as older while another list was held. This page holds the list now: it reads it
   // itself, once, and nothing more is confirmed until it has.
   if(live()&&!view.active&&(reference.unread||reference.older)&&form.canReference)void run(rereadSaved,'read',false,'reference');
  }
  }finally{if(coverage)ctx.setReloadCoverage?.(coverage);}
 }
 return Object.assign(renderPurchase,{readAuxiliary(key:string):PurchaseAuxiliaryState|null {
  if(api.peekSessionKey?.()!==auth)return null;
  const view=views.get(key);if(!view)return null;
  return Object.freeze({ownerId:`purchase-buffer/${key}`,identity:Object.freeze({kind:'shopping-list' as const,id:key}),generation:view.generation,dirty:rawPending(view)||referencePending(view.reference),phase:'idle' as const});
 }});
}
/**
 * One copy action: clipboard first, then the same text selected for manual copying when the clipboard
 * is missing or refuses. Copying never writes the repository; track lets a saved list keep its ticket.
 */
function copyCard(lang:Lang,kind:'suppliers'|'record'|'section',label:string,content:string,notes:readonly HTMLElement[],live:()=>boolean,track?:()=>(outcome:'completed'|'failed')=>void){
 const feedback=h('p',{role:'status'}),area=h('textarea',{readonly:true,rows:8,'aria-label':label});area.value=content;area.hidden=true;
 const fallback=()=>{if(live()){feedback.textContent=shoppingText(lang,'copyFailed');area.hidden=false;area.focus();area.select();}};
 const button=action(label,()=>{
  if(!live())return;if(!navigator.clipboard){fallback();return;}
  const settle=track?.()??(()=>{});
  // Clipboard API rejection is a definite local failure; no repository write is involved.
  try{void navigator.clipboard.writeText(content).then(()=>{settle('completed');if(live())feedback.textContent=shoppingText(lang,'copied');},()=>{settle('failed');fallback();});}
  catch{settle('failed');fallback();}
 });
 return {button,card:h('section',{class:'tm-card','data-copy':kind},button,...notes,feedback,area)};
}
/**
 * Shared or unconfigured surface: only the verified publication can be read. Its preview is not a saved
 * work list and does not inherit that list's basis or decisions. No saved/private API is read.
 */
async function renderPublishedOnly(el:HTMLElement,ctx:PageCtx,scope:{range:string;date:string;savedList:boolean;shared:boolean}):Promise<void>{
 const tabular=!!ctx.refreshLocalPublication;
 const lang=ctx.lang,t=(key:ShoppingWord)=>shoppingText(lang,key),tr=(key:Parameters<typeof text>[1])=>text(lang,key);
 el.classList.add('tm-page');el.classList.add('tm-purchase');
 const body=h('div',{});
 el.append(h('p',{class:'tm-status',role:'status','data-purchase-readonly':'published'},t(scope.shared?'sharedReadonly':'readonly')),
  h('section',{class:'tm-purchase-intro'},h('small',{},t('intro')),h('h2',{},t('title'))),body);
 const say=(state:string,message:string)=>replace(body,h('p',{class:'tm-card',role:'status','data-purchase-readonly-state':state},message));
 const publication=ctx.publication;
 if(ctx.publicationError){say('unavailable',t('readonlySource'));return;}
 if(!publication){say('loading',tr('loading'));return;}
 if(publication.kind!=='team-meals'||!publication.manifest.plans.length){say('no-plans',t('readonlySource'));return;}
 if(!ctx.planId||!publication.manifest.plans.includes(ctx.planId)){replace(body,publishedPlanPicker(ctx));return;}
 say('loading',tr('loading'));
 let plan:PublishedTeamPlan;
 try{plan=await ctx.data.loadPublishedTeamPlan(publication,ctx.planId??'');}
 catch{if(el.isConnected)say('unavailable',t('readonlySource'));return;}
 if(!el.isConnected)return;
 const end=scope.date?new Date(`${scope.date}T12:00:00Z`):null;if(end)end.setUTCDate(end.getUTCDate()+6);
 const selection=plan.projection.selection.filter(s=>scope.range==='all'||scope.range==='day'&&s.date===scope.date||scope.range==='week'&&s.date>=scope.date&&s.date<=end!.toISOString().slice(0,10));
 // Older publications counted original amounts and may use snapshot keys. Derive both sides
 // with today's canonical grouping, even for the full range, from the same frozen inputs.
 const projection=projectTeamMeals(plan.projection,{sourceRevision:plan.projection.sourceRevision,selection});
 const estimate=estimateShoppingList(plan.projection,selection,plan.builtAt);
 const record=plan.projection.menuPlans[plan.planId];
 const name=record?pick(record.name,lang)||planChoiceLabel(publishedPlanChoice(plan.planId,record),lang):t('missing');
 const summary=h('section',{class:'tm-card','data-purchase-readonly-scope':scope.range},h('h3',{},name),h('p',{},t('scope')),
  ...(scope.range!=='all'?[h('p',{},scope.range==='day'?displayDate(scope.date,lang):displayDateRange(scope.date,end!.toISOString().slice(0,10),lang))]:[]),
  ...selection.map(s=>h('p',{},`${displayDate(s.date,lang)} · ${tr(s.mealType)}`)));
 const blocked=(label:string)=>{const button=action(label,()=>{});button.disabled=true;return button;};
 const decisions=()=>{
  const group=h('div',{class:'tm-decisions','data-purchase-decisions':'blocked'});
  for(const decision of ['check','buy','available'] as const){const button=blocked(t(decision));button.setAttribute('aria-pressed','false');group.append(button);}
  const bought=h('input',{type:'checkbox'});bought.disabled=true;group.append(h('label',{class:'tm-slot'},bought,t('bought')));
  return group;
 };
 // Copying is not a write: no list, decision or basis is created. With no decisions here, every
 // candidate of the shown scope is listed and the note asks to remove what is already in stock.
 const orders=previewSupplierCopy(projection,lang,estimate,selection),previewSections=supplierSections(projection.collection.items,projection,lang,estimate).sections;
 const suppliers=copyCard(lang,'suppliers',t('copySuppliers'),orders.text,[h('p',{class:'muted'},t('copySuppliersPreview'))],()=>el.isConnected);suppliers.button.disabled=!orders.items;
 replace(body,
  scope.savedList?h('p',{class:'tm-status',role:'status','data-purchase-saved-unavailable':'true'},t(scope.shared?'sharedSaved':'readonlySaved')):null,
  summary,
  tabular?null:h('div',{class:'tm-purchase-actions','data-purchase-writes':'blocked'},blocked(t('save')),blocked(t('read')),h('p',{class:'muted'},t('readonlyWrites'))),
  h('div',{class:'tm-purchase-actions'},suppliers.card),
  renderCandidates({lang,...projection,estimate,compact:true,tabular,controls:tabular?undefined:decisions,sections:previewSections,sectionCopy:section=>{
   // As on a saved list: a section whose items are all covered by stock is no order, so it is greyed with that reason.
   const order=hasOrder(section);
   const copied=copyCard(lang,'section',t('copySection'),order?supplierSectionText(section,lang,selection.map(slot=>slot.date)):'',order?[]:[h('p',{class:'muted','data-copy-section-covered':''},t('copySectionPreviewCovered'))],()=>el.isConnected);
   copied.button.disabled=!order;return copied.card;
  }}),
  chefOnly(()=>h('details',{class:'tm-purchase-record'},h('summary',{},t('revision')),h('code',{},plan.sourceRevision),h('p',{},plan.builtAt))));
}
let renderer:ReturnType<typeof createPurchaseRenderer>|undefined;
export function render(el:HTMLElement,ctx:PageCtx):Promise<void>{return(renderer??=createPurchaseRenderer(getTeamMealsApi()))(el,ctx);}
