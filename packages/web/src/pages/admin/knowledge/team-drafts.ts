import { favoriteDouyinUrl } from '@canteenos/core';
import { douyinWorkLink } from '../../douyin-work';
import { contractErrorText } from '../../../admin/kit';
import { onAuthSessionChange } from '../../../admin/token';
import { getKnowledgeApi, KnowledgeError, type I18n, type Ingredient, type Recipe } from '../../../api/knowledge';
import { h, replace } from '../../../dom';
import { pick } from '../../../i18n';
import { onRoute } from '../../../router';
import type { PageCtx } from '../../../types';
import { createFoodPreviews } from '../../local-food-preview';
import { closeInboxAttempt, inboxBuffer, writeInbox } from './inbox-state';
import { SYSTEM_REVIEWER, SYSTEM_NOTE } from './review-label';
import { button, words, type Words } from './ui';
import './inbox.css';
import './catalog-table.css';

type Summary = { candidateId:string; title:I18n; status:string; ingredientCount:number; stepCount:number; thumbnailAssetId?:string|null; digest?:string };
type DraftRow = { candidateSummary:Summary; douyinUrl?:string; platform?:string; contentId?:string; kind?:string; url?:string };
type List = { items:DraftRow[]; nextCursor:string|null };
type Candidate = { id:string; status:string; recipe:Recipe; recipeId?:string; digest?:string; recipeVersion?:number; effectiveRecipeVersion?:number };
const recipeHref = (id:string) => '#/admin/knowledge/'+encodeURIComponent(id);
/** A saved recipe as one fixed version. A later edit never replaces what this save made. */
const versionHref = (recipeId:string, version:number) => recipeHref(recipeId)+'/revisions/'+version;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A save counts only when the service answers with the recipe this candidate became. */
const becameRecipe = (data:Candidate) => data.status==='approved'&&typeof data.recipeId==='string'&&UUID.test(data.recipeId)?data.recipeId:null;
const version = (value:unknown):number|null => typeof value==='number'&&Number.isInteger(value)&&value>0?value:null;
/** What one save made: the recipe, its source version and the version that can be used from now on. */
type Receipt = { recipeId:string; source:number; effective:number };
/** Only an old receipt without the organized version falls back to the source one. A bad version, or one older than
 *  the source it organizes, is refused, never replaced by the current one (KITCHEN-CATALOG.md §4.1). */
const receiptOf = (data:Candidate):Receipt|null => {
  const recipeId=becameRecipe(data), source=version(data.recipeVersion);
  const effective=data.effectiveRecipeVersion===undefined?source:version(data.effectiveRecipeVersion);
  return recipeId&&source&&effective&&effective>=source?{recipeId,source,effective}:null;
};
const NO_VERSION = new Error('The service confirmed no usable version');
/** The single-save record (ADR-0011) plus the version of the candidate the person checked, exactly as the list gave it. */
const reviewBody = (digest?:string) => ({decision:'approve',reviewer:SYSTEM_REVIEWER,note:SYSTEM_NOTE,...(digest?{digest}:{})});

// A batch save outlives the list that started it. A write with no confirmed answer stays
// recoverable across a redraw or a changed search, and never crosses a sign-in.
type Outcome = 'queued'|'checking'|'saving'|'saved'|'already'|'conflict'|'failed'|'unknown';
type State = { outcome:Outcome; recipeId?:string; source?:number; effective?:number; error?:unknown };
type Transfer = State & { title:I18n; digest?:string; replay:boolean };
const BUSY = new Set<Outcome>(['queued','checking','saving']), SETTLED = new Set<Outcome>(['saved','already','conflict']);
const transfers = new Map<string,Transfer>();
/** What the receipt of one candidate says. */
function said(outcome:Outcome,t:Words):string {
  switch (outcome) {
    case 'queued': return t('等待保存…','Waiting…','Очікує…');
    case 'checking': return t('正在核对这条做法…','Checking this recipe…','Перевіряємо цей рецепт…');
    case 'saving': return t('正在存为菜谱…','Saving recipe…','Зберігаємо рецепт…');
    case 'saved': return t('已存为菜谱','Saved as a recipe','Збережено як рецепт');
    case 'already': return t('已经存过，这次没有重复保存','Already saved; nothing was saved twice','Уже збережено; повторно не зберігали');
    case 'conflict': return t('没有保存：','Not saved: ','Не збережено: ');
    case 'failed': return t('没有存上','Not saved','Не збережено');
    case 'unknown': return t('保存结果尚未确认。','Save not yet confirmed.','Збереження ще не підтверджено.');
  }
}
/** The short state a row carries where it sits. */
function mark(outcome:Outcome,t:Words):string {
  switch (outcome) {
    case 'queued': case 'checking': case 'saving': return t('正在保存…','Saving…','Зберігаємо…');
    case 'saved': case 'already': return t('已存为菜谱','Saved as a recipe','Збережено як рецепт');
    case 'conflict': return t('已变更','Changed','Змінено');
    case 'failed': return t('没有存上','Not saved','Не збережено');
    case 'unknown': return t('尚未确认','Unconfirmed','Не підтверджено');
  }
}

// A write may reach SQLite and disappear from needs_review before its response arrives.
// Keep a way to replay the exact request even when the card is no longer in the list.
const pending = new Map<string,I18n>();
let update: ((saved?:Receipt)=>void) | undefined;
let draftPreviews:ReturnType<typeof createFoodPreviews>|undefined;
function detach() {
  update=undefined;
  draftPreviews?.dispose();
  draftPreviews=undefined;
  // Receipts of finished saves leave with the page. A refused or unconfirmed one stays recoverable.
  for (const [id,item] of transfers) if (SETTLED.has(item.outcome)) transfers.delete(id);
}
onRoute(detach,false);
onAuthSessionChange(() => { pending.clear(); transfers.clear(); detach(); });

function amount(row:Ingredient,t:Words):string {
  if (row.amount?.kind==='exact') return row.amount.value+' '+row.amount.unit;
  if (row.amount?.raw) return row.amount.raw;
  if (row.originalAmount) return row.originalAmount;
  const qty=row.originalQty;
  if (qty) return qty.unit==='to-taste'?t('适量','To taste','За смаком'):[qty.value,qty.unit].filter(Boolean).join(' ');
  return t('用量未说明','Amount not specified','Кількість не вказано');
}

export function recipeTable(t:Words,draftsOnly:boolean,...sections:HTMLTableSectionElement[]) {
  const columns=draftsOnly
    ? [t('菜名','Dish','Страва'),t('食材','Items','Склад'),t('步骤','Steps','Кроки')]
    : [t('菜名','Dish','Страва'),t('摘要','Details','Відомості'),t('状态','Status','Статус')];
  return h('table',{class:'kb-catalog'+(draftsOnly?' kb-catalog-pending':''),
    'aria-label':draftsOnly?t('待整理','To organize','До опрацювання'):t('菜谱库','Recipe library','Бібліотека рецептів')},
    h('thead',{},h('tr',{},...columns.map(label=>h('th',{scope:'col'},label)))),...sections);
}

export async function renderTeamDrafts(root:HTMLElement,ctx:PageCtx,current:()=>boolean,shared?:{q:string}) {
  const t=words(ctx.lang);
  const label=t('菜名、食材或做法','Dish, ingredient or method','Страва, інгредієнт або спосіб');
  const search=h('input',{type:'search',maxlength:200,'aria-label':label,placeholder:t('菜名、食材或做法','Find a recipe','Знайти рецепт')});
  search.value=shared?.q??'';
  const form=h('form',{class:'kb-catalog-search'},
    search,h('button',{type:'submit',class:'kb-primary'},t('搜索','Search','Шукати')));
  const list=createTeamDraftRows(ctx,current);
  const table=recipeTable(t,true,list.rows);
  const submit=async()=>{
    const term=search.value.trim();
    if(shared)shared.q=term;
    await list.search(term);
  };
  form.addEventListener('submit',event=>{
    event.preventDefault();
    void submit();
  });
  root.append(form,list.info,list.toolbar,list.receipts,table,list.more);
  await submit();
}

// Both views use the same candidate reads and preserve the original write ticket.
// Only the standalone view owns its previews. The full table also loads saved covers.
export function createTeamDraftRows(ctx:PageCtx,current:()=>boolean,combined?:{
  previews:()=>ReturnType<typeof createFoodPreviews>|undefined;
  changed:()=>void;
}) {
  ctx.setReloadCoverage?.('tracked');
  const t=words(ctx.lang), api=getKnowledgeApi(), name=(v?:I18n)=>pick(v,ctx.lang);
  const info=h('div'), rows=h('tbody',{class:'kb-inbox-list'}), receipts=h('div');
  let term='', cursor:string|null=null, generation=0, lastSave=0;
  const seen=new Set<string>();
  const more=button(combined?t('更多待整理','More to organize','Більше до впорядкування'):t('继续加载','Load more','Завантажити ще'),()=>void load(cursor));

  const loading=()=>h('p',{role:'status'},t('正在加载…','Loading…','Завантаження…'));
  const reselect=t('这条做法已变更，请重新搜索后再选。','This recipe changed. Search again, then select it again.','Цей рецепт змінився. Повторіть пошук і виберіть його знову.');
  const failure=(error:unknown,retry:()=>void)=>{
    // A 409 is the service refusing this one save: a newer version replaced the candidate, or it holds another version
    // than the row read. Sending again cannot help, so the notice says to read the list again, in the interface language.
    const reason=!(error instanceof KnowledgeError)?'' : error.status===409?reselect : contractErrorText(error.code,ctx.lang)||error.said(ctx.lang)[0];
    return h('div',{role:'alert'},h('p',{},reason||t('未能完成操作，请重试。','Could not complete the request. Please retry.','Запит не виконано. Спробуйте ще раз.')),
      button(t('重试','Retry','Повторити'),retry));
  };
  const open=(got:Receipt)=>h('a',{class:'kb-full-video',href:versionHref(got.recipeId,got.effective)},t('打开这一版','Open this version','Відкрити цю версію'));
  const review=(id:string)=>inboxBuffer('review:'+id);
  const unusable=t('回执没有可用的版本号，未打开任何版本。','The receipt names no usable version, so no version was opened.','Квитанція не називає придатної версії, тому жодну версію не відкрито.');
  const reason=(error:unknown)=>error===NO_VERSION?unusable : error instanceof KnowledgeError ? contractErrorText(error.code,ctx.lang)||error.said(ctx.lang)[0] : '';
  /** The versions beside a receipt: what was saved, and the one this save made usable when that is another. */
  const versions=(source:number,effective:number)=>source===effective
    ? t(`第 ${source} 版`,`v${source}`,`v${source}`)
    : t(`原文第 ${source} 版，整理后第 ${effective} 版`,`Source v${source}, organized v${effective}`,`Джерело v${source}, впорядковано v${effective}`);
  // An earlier save with no confirmed answer waits for its own receipt, never for a different request.
  const held=(id:string)=>{const outcome=transfers.get(id)?.outcome;return outcome==='unknown'||(outcome!==undefined&&BUSY.has(outcome));};

  // Selection belongs to this rendered list. What is not a to-organize row on the page
  // right now cannot be submitted: not a saved row, not one hidden by another filter.
  // `digest` is the version of the candidate this row was read from; the service checks it on the first write.
  type Row={title:I18n;digest?:string;check:HTMLInputElement;settled?:State;show:()=>void};
  const selection=new Set<string>(), liveRows=new Map<string,Row>();
  let running=false;
  const count=h('span',{class:'kb-batch-count',role:'status'});
  const all=button('',()=>{for(const [id,row] of liveRows)if(!row.settled&&!held(id))choose(id,true);});
  const clear=button(t('取消选择','Clear selection','Скасувати вибір'),()=>{for(const id of [...selection])choose(id,false);});
  const batch=button('',()=>void run(),true);
  const toolbar=h('div',{class:'kb-batch-bar',role:'group','aria-label':t('批量存为菜谱','Save to-organize recipes together','Зберегти рецепти до опрацювання разом')},all,count,clear,batch);
  function choose(id:string,on:boolean) {
    if(on)selection.add(id);else selection.delete(id);
    const check=liveRows.get(id)?.check;if(check)check.checked=on;
    sync();
  }
  function sync() {
    // "Shown" means the to-organize rows in the table now that can still be chosen, not what is scrolled into view.
    const open=[...liveRows].filter(([id,row])=>!row.settled&&!held(id)), n=selection.size;
    all.textContent=t(`全选当前显示的 ${open.length} 条`,`Select all ${open.length} shown`,`Вибрати всі ${open.length} у списку`);
    all.hidden=!open.some(([id])=>!selection.has(id));
    count.textContent=t(`已选 ${n} 条`,`${n} selected`,`Вибрано ${n}`);
    clear.hidden=n===0;
    batch.textContent=t(`存为菜谱（${n}）`,`Save as recipes (${n})`,`Зберегти як рецепти (${n})`);
    batch.disabled=n===0||running;
    toolbar.hidden=open.length===0&&n===0;
  }
  function paint() { update?.(); }
  /** One line of the receipt list. Actions carry a key so a repaint can keep the keyboard focus on them. */
  function receipt(id:string,item:Transfer) {
    const text=(outcome:Outcome)=>said(outcome,t);
    if(item.outcome==='saved'||item.outcome==='already')
      return h('span',{class:'kb-batch-result'},text(item.outcome),t(' · ',' · ',' · '),versions(item.source!,item.effective!),
        h('a',{'data-key':'open:'+id,href:versionHref(item.recipeId!,item.effective!)},t('打开这一版','Open this version','Відкрити цю версію')));
    // Retrying waits for the batch in front of it instead of being ignored.
    const retry=(label:string)=>{const control=button(label,()=>void run(id));if(running)control.setAttribute('disabled','');control.setAttribute('data-key','retry:'+id);return control;};
    if(item.outcome==='unknown')return h('div',{class:'kb-batch-result',role:'alert'},h('p',{},text(item.outcome)),retry(t('确认或重试原请求','Check or retry original request','Перевірити або повторити початковий запит')));
    if(item.outcome==='failed')return h('div',{class:'kb-batch-result',role:'alert'},h('p',{},text(item.outcome),t('：',': ',': '),reason(item.error)||t('未能完成操作，请重试。','Could not complete the request. Please retry.','Запит не виконано. Спробуйте ще раз.')),retry(t('重试','Retry','Повторити')));
    // Not retried from here: the row keeps the version it was read from, so it has to be chosen again from a new list.
    if(item.outcome==='conflict')return h('div',{class:'kb-batch-result',role:'alert'},h('p',{},text(item.outcome),reason(item.error)||reselect));
    return h('span',{class:'kb-batch-result',role:'status'},text(item.outcome));
  }
  function batchReceipts() {
    if(!transfers.size)return null;
    const list=h('ul',{class:'kb-batch-list'});
    let done=0,active=false;
    for(const [id,item] of transfers) {
      if(item.outcome==='saved'||item.outcome==='already')done++;
      if(BUSY.has(item.outcome))active=true;
      list.append(h('li',{class:'kb-batch-item','data-candidate':id,'data-outcome':item.outcome},h('strong',{},name(item.title)),receipt(id,item)));
    }
    const total=transfers.size;
    const summary=active?t(`正在批量保存，共 ${total} 条…`,`Saving ${total} recipes…`,`Зберігаємо ${total} рецептів…`)
      :done===total?t(`批量保存 ${total} 条，全部已存。`,`Batch save: all ${total} saved.`,`Пакетне збереження: усі ${total} збережено.`)
      :t(`批量保存 ${total} 条：已存 ${done} 条，未完成 ${total-done} 条。`,`Batch save, ${total} recipes: ${done} saved, ${total-done} not finished.`,`Пакетне збереження, ${total} рецептів: збережено ${done}, не завершено ${total-done}.`);
    // Its `tabindex` lets the keyboard land here when a batch started from its button; it never joins the Tab order by itself.
    return h('section',{class:'kb-batch-receipts','aria-label':t('批量保存回执','Batch save receipts','Квитанції пакетного збереження')},h('p',{class:'kb-batch-summary',role:'status',tabindex:'-1','data-key':'summary'},summary),list);
  }
  function notices(saved?:Receipt) {
    if(!current())return;
    const focused=document.activeElement?.getAttribute?.('data-key');
    // A single save made while the person moved on keeps the same receipt line as a batch: both versions, and the usable one to open.
    replace(receipts,saved?h('p',{role:'status'},said('saved',t),t(' · ',' · ',' · '),versions(saved.source,saved.effective),
      h('a',{class:'kb-full-video',href:versionHref(saved.recipeId,saved.effective)},t('打开这一版','Open this version','Відкрити цю версію'))):null);
    // A candidate in a batch has its own receipt below, with the same replay of the same request.
    for (const [id,title] of pending) {
      if(transfers.has(id))continue;
      const buffer=review(id);
      const status=buffer.busy?h('p',{role:'status'},t('正在存为菜谱…','Saving recipe…','Зберігаємо рецепт…'))
        :buffer.unknown?h('div',{role:'alert'},h('p',{},t('保存结果尚未确认。','Save not yet confirmed.','Збереження ще не підтверджено.')),
          button(t('确认或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void save(id,title)))
        :failure(buffer.error,()=>{pending.delete(id);notices();void load(null);});
      receipts.append(h('section',{class:'kb-inbox-recovery'},h('strong',{},name(title)),status));
    }
    const panel=batchReceipts();if(panel)receipts.append(panel);
    for(const row of liveRows.values())row.show();
    sync();
    if(focused){
      // The control the keyboard was on may be gone once its receipt settled; the result it produced is the place to be.
      const again=receipts.querySelector<HTMLElement>(`[data-key="${focused}"]`)??receipts.querySelector<HTMLElement>(`[data-key="${focused.replace(/^retry:/,'open:')}"]`);
      if(again&&again!==document.activeElement)again.focus({preventScroll:true});
    }
  }
  update=notices;
  notices();
  async function save(id:string,title:I18n,digest?:string) {
    if(!current())return;
    const buffer=review(id);
    if(buffer.busy)return;
    const ticket=++lastSave, origin=generation;
    pending.set(id,title);
    const request=writeInbox<Candidate>(buffer,'/favorites/candidates/'+id+'/review',reviewBody(digest));
    notices();
    let saved:Candidate;
    try { saved=await request; }
    catch {
      if(buffer.previousSession)return;
      // A save the service refused outright is about this candidate: its row keeps that, as it does after a batch.
      if(buffer.error instanceof KnowledgeError&&buffer.error.status===409){const row=liveRows.get(id);if(row)row.settled??={outcome:'conflict'};}
      update?.();return;
    }
    if(buffer.previousSession)return;
    const got=saved.id===id?receiptOf(saved):null;
    // Saved, yet the receipt names no usable version: nothing is confirmed for the person until it is read again.
    if(!got){if(current())update?.();return;}
    pending.delete(id);
    // It opens the version this save made usable, as a fixed version: never whatever the recipe is at by now
    // (ADR-0013 §6). A late save should not take the team away from a newer search or save.
    if(current()&&origin===generation&&ticket===lastSave)location.hash=versionHref(got.recipeId,got.effective);
    else update?.(got);
  }

  /** Save the checked candidates one by one with the single-save transaction. `only` retries one receipt. */
  async function run(only?:string) {
    if(running||!current())return;
    const earlier=only?transfers.get(only):undefined;
    // Retrying one receipt never interrupts a save of the same candidate that is still in flight.
    if(only&&(!earlier||BUSY.has(earlier.outcome)))return;
    // A new batch replaces the settled receipts of the one before. Unfinished ones stay until resolved.
    if(!only)for(const [id,item] of transfers)if(SETTLED.has(item.outcome))transfers.delete(id);
    // Each save names the version its row carries now: the one from the list, or a newer one its preview read.
    const queue=only?[{id:only,title:earlier?.title??{},digest:liveRows.get(only)?.digest??earlier?.digest}]
      :[...liveRows].filter(([id,row])=>selection.has(id)&&!row.settled).map(([id,row])=>({id,title:row.title,digest:row.digest}));
    // A keyboard that started the batch from its button keeps a place: the button goes grey, so the summary takes over.
    const fromButton=document.activeElement===batch;
    running=true;sync();
    for(const {id,title,digest} of queue){
      // Leaving the page or changing the sign-in ends the batch. Nothing more is sent from the old list.
      if(!current())return;
      const prior=transfers.get(id);
      // The same save is already in flight from an earlier list or from the single button.
      if((prior&&BUSY.has(prior.outcome))||(pending.has(id)&&review(id).busy))continue;
      transfers.set(id,{title,digest,outcome:'queued',replay:prior?.outcome==='unknown'});
      selection.delete(id);
      const check=liveRows.get(id)?.check;if(check)check.checked=false;
      paint();
      await transfer(id);
      // Nothing further can be confirmed without a connection. The rest stays selected for the next click.
      if(transfers.get(id)?.outcome==='unknown')break;
    }
    if(current()){running=false;paint();if(fromButton)receipts.querySelector<HTMLElement>('.kb-batch-summary')?.focus({preventScroll:true});}
  }
  /** Read the receipt first: a candidate that is already a recipe, or no longer waiting, is never written. */
  async function transfer(id:string) {
    const item=transfers.get(id)!;
    const done=(outcome:Outcome,got?:Receipt,error?:unknown)=>{
      if(transfers.get(id)!==item)return;
      Object.assign(item,{outcome,recipeId:got?.recipeId,source:got?.source,effective:got?.effective,error});
      // What the list learned about its row stays with the row after a later batch replaces this receipt:
      // a saved row stays saved, and one that can no longer be saved as it was read waits for a new list.
      const row=liveRows.get(id);if(row&&SETTLED.has(outcome))row.settled??={outcome,recipeId:got?.recipeId,source:got?.source,effective:got?.effective};
      // From here its receipt is the one below, for as long as it is unresolved.
      pending.delete(id);paint();
    };
    // A read settled the retained attempt without resending it.
    const settled=(outcome:'completed'|'failed')=>{if(item.replay||pending.has(id))closeInboxAttempt(review(id),outcome);};
    item.outcome='checking';paint();
    try {
      const {data}=await api.request<Candidate>('/favorites/candidates/'+id);
      if(transfers.get(id)!==item)return;
      const got=data.id===id?receiptOf(data):null;
      if(got){settled('completed');done(item.replay?'saved':'already',got);return;}
      // Already a recipe whose receipt names no usable version: reported as that, not as a changed recipe.
      if(data.id===id&&becameRecipe(data)){settled('completed');done('failed',undefined,NO_VERSION);return;}
      if(data.id===id&&data.status!=='needs_review'){settled('failed');done('conflict');return;}
    } catch(error) {
      if(transfers.get(id)!==item)return;
      if(error instanceof KnowledgeError&&error.status===404){settled('failed');done('conflict');return;}
      // An unconfirmed request waits for a readable receipt. A first attempt lets its own answer decide.
      if(item.replay&&!(error instanceof KnowledgeError&&error.status>=400&&error.status<500)){item.outcome='unknown';item.error=error;paint();return;}
    }
    item.outcome='saving';paint();
    const buffer=review(id);
    try {
      // Reuses the original attempt whenever one is retained, so nothing is ever sent as a second request.
      const saved=await writeInbox<Candidate>(buffer,'/favorites/candidates/'+id+'/review',reviewBody(item.digest));
      if(transfers.get(id)!==item)return;
      const got=saved.id===id?receiptOf(saved):null;
      done(got?'saved':'failed',got??undefined,got?undefined:NO_VERSION);
    } catch(error) {
      if(transfers.get(id)!==item)return;
      if(buffer.unknown)done('unknown',undefined,error);
      else done(error instanceof KnowledgeError&&error.status===409?'conflict':'failed',undefined,error);
    }
  }

  function appendRow(item:Summary, workUrl?:string) {
    const id=item.candidateId;
    const title=name(item.title);
    const panel=h('div',{class:'kb-full-recipe',id:'candidate-'+id});
    const extra=h('tr',{hidden:true,class:'kb-catalog-extra'},h('td',{colspan:3},panel));
    const counts=t(`食材 ${item.ingredientCount} · 步骤 ${item.stepCount}`,`Ingredients ${item.ingredientCount} · Steps ${item.stepCount}`,`Інгредієнтів ${item.ingredientCount} · Кроків ${item.stepCount}`);
    const cover=h('span',{class:'kb-card-cover','data-asset-state':'not-recorded'},[...title][0]??'');
    const row=h('details',{class:'kb-inbox-item'},h('summary',{'aria-controls':panel.id},cover,h('strong',{},title)));
    let loaded=false;
    // The checkbox sits beside the preview, never inside it: opening a recipe is not selecting it.
    const check=h('input',{type:'checkbox',class:'kb-batch-check','data-candidate':id,
      'aria-label':t(`选择「${title}」批量存为菜谱`,`Select ${title} to save with others`,`Вибрати ${title} для спільного збереження`)});
    const line=h('small',{class:'kb-batch-state',hidden:true});
    const badge=h('span',{class:'kb-catalog-badge pending'},t('待整理','To organize','До опрацювання'));
    let painted='',wasBusy=false;
    const control:Row={title:item.title,digest:item.digest,check,show(){
      const state=control.settled??transfers.get(id),key=state?state.outcome+(state.recipeId??'')+(state.effective??''):'';
      if(key===painted)return;
      painted=key;
      const outcome=state?.outcome,finished=outcome!==undefined&&SETTLED.has(outcome),busy=outcome!==undefined&&BUSY.has(outcome);
      check.disabled=finished||busy;
      if(check.disabled){check.checked=false;selection.delete(id);sync();}
      const view=outcome==='saved'||outcome==='already'
        ?state?.recipeId&&state.effective?h('a',{class:'kb-catalog-badge','data-key':'open:'+id,href:versionHref(state.recipeId,state.effective)},mark(outcome,t))
          :h('span',{class:'kb-catalog-badge'},mark(outcome,t))
        :outcome?h('span',{class:'kb-catalog-badge pending'},mark(outcome,t)):null;
      // The shared table keeps status in its last column; the drafts table has none, so it goes under the name.
      if(combined)replace(badge,view??h('span',{class:'kb-catalog-badge pending'},t('待整理','To organize','До опрацювання')));
      else{replace(line,view);line.hidden=!view;}
      // An open preview follows the save once the batch lets go of this candidate or settles it.
      const follow=finished||outcome==='unknown'||(wasBusy&&!busy);
      wasBusy=busy;
      if(follow&&loaded){loaded=false;if(row.open)void details();}
    }};
    check.addEventListener('change',()=>{
      if(control.settled){check.checked=false;selection.delete(id);sync();return;}
      if(check.checked)selection.add(id);else selection.delete(id);
      sync();
    });
    liveRows.set(id,control);
    rows.append(h('tr',{'data-candidate':id},h('th',{scope:'row'},h('div',{class:'kb-batch-cell'},h('label',{class:'kb-batch-pick'},check),h('div',{class:'kb-batch-main'},row,line))),
      h('td',{},combined?counts:String(item.ingredientCount)),
      combined?h('td',{},badge):h('td',{},String(item.stepCount))),extra);
    const previews=combined?combined.previews():draftPreviews;
    previews?.observe(cover,{candidateId:id,thumbnailAssetId:item.thumbnailAssetId},title);
    async function details() {
      if(!current()||!row.isConnected||loaded)return;
      loaded=true;
      replace(panel,loading());
      try {
        const {data}=await api.request<Candidate>('/favorites/candidates/'+id);
        if(!current()||!row.isConnected)return;
        if(data.id!==id)throw new Error('Candidate changed');
        const recipe=data.recipe, got=receiptOf(data);
        // A row that already knows it cannot be saved as it was read says so here, where the person is looking;
        // a button that silently did nothing would be worse than none.
        const action=data.recipeId?(got?open(got):h('p',{role:'alert'},unusable))
          :data.status==='needs_review'&&!control.settled
          ?button(t('存为菜谱','Save as recipe','Зберегти як рецепт'),()=>{
            if(!current()||!row.isConnected||pending.has(id)||control.settled||held(id))return;
            action.setAttribute('disabled','');
            void save(id,recipe.title,control.digest);
          },true)
          :h('p',{role:'status'},reselect);
        // While a batch owns this candidate its receipt below holds the way forward.
        if(held(id))action.setAttribute('disabled','');
        // A row that turns out to be saved, or no longer waiting, leaves the selection for good.
        loaded=false;
        control.settled??=data.recipeId?{outcome:'already',recipeId:data.recipeId,source:got?.source,effective:got?.effective}:data.status!=='needs_review'?{outcome:'conflict'}:undefined;
        // The preview read is the newest version of this candidate the page has seen.
        if(data.status==='needs_review'&&typeof data.digest==='string'&&data.digest)control.digest=data.digest;
        control.show();
        loaded=true;
        replace(panel,douyinWorkLink(workUrl,t),recipe.description&&h('p',{},name(recipe.description)),
          h('p',{class:'kb-muted'},recipe.baseServings?t(`原方 ${recipe.baseServings} 份`,`Original servings · ${recipe.baseServings}`,`Порцій у рецепті · ${recipe.baseServings}`)
            :t('原方没说几份','Servings not specified','Кількість порцій не вказана')),
          h('div',{class:'kb-full-recipe-grid'},
            h('section',{},h('h4',{},t('食材','Ingredients','Інгредієнти')),
              h('ul',{class:'kb-recipe-ingredients'},...(recipe.ingredients??[]).map(r=>h('li',{class:'kb-recipe-ingredient'},
                h('strong',{},name(r.name)),h('span',{},amount(r,t)),r.preparation&&h('small',{},name(r.preparation)))))),
            h('section',{},h('h4',{},t('做法','Method','Приготування')),
              h('ol',{class:'kb-recipe-steps'},...(recipe.steps??[]).map(r=>h('li',{class:'kb-recipe-step'},name(r.text)))))),
          h('div',{class:'kb-actions'},action));
      } catch(error) {
        if(current()&&row.isConnected)replace(panel,failure(error,()=>{loaded=false;void details();}));
      }
    }
    row.addEventListener('toggle',()=>{extra.hidden=!row.open;if(row.open)void details();});
    control.show();
  }

  // Every row is replaced, so nothing checked before can hide in the new list.
  const reset=()=>{selection.clear();liveRows.clear();replace(rows);sync();};
  async function load(after:string|null) {
    if(!current())return;
    const ticket=++generation;
    if(!after){
      reset();seen.clear();
      if(!combined){draftPreviews?.dispose();draftPreviews=createFoodPreviews(ctx.lang);}
    }
    more.hidden=true;
    replace(info,loading());
    const params=new URLSearchParams({state:'needs_review'});
    if(term){params.set('scope','recipe');params.set('q',term);}
    if(after)params.set('cursor',after);
    try {
      const {data}=await api.request<List>('/favorites/items?'+params);
      if(!current()||ticket!==generation)return;
      for(const row of data.items){
        const item=row.candidateSummary;
        if(item?.status!=='needs_review'||seen.has(item.candidateId))continue;
        seen.add(item.candidateId);
        appendRow(item,row.platform === undefined ? row.douyinUrl : favoriteDouyinUrl(row));
      }
      cursor=data.nextCursor;
      more.hidden=!cursor;
      replace(info,combined||seen.size?null:h('p',{role:'status'},t('没有待整理的菜谱。','No recipes to organize.','Немає рецептів для впорядкування.')));
      sync();
    } catch(error) {
      if(current()&&ticket===generation)replace(info,failure(error,()=>void load(after)));
    } finally {
      if(current()&&ticket===generation)combined?.changed();
    }
  }
  return {rows,receipts,info,more,toolbar,search(q:string|null){
    // Tags only exist on saved recipes. Invalidate any older candidate response.
    if(q===null){generation++;seen.clear();reset();replace(info);more.hidden=true;return;}
    term=q;
    return load(null);
  }};
}
