import { favoriteDouyinUrl } from '@canteenos/core';
import { douyinWorkLink } from '../../douyin-work';
import { contractErrorText } from '../../../admin/kit';
import { onAuthSessionChange } from '../../../admin/token';
import { displayRecipe, getKnowledgeApi, KnowledgeError, withMachine, type ContentTranslations, type I18n, type Recipe } from '../../../api/knowledge';
import { markContent } from '../../content-language';
import { h, replace } from '../../../dom';
import { pick } from '../../../i18n';
import { onRoute } from '../../../router';
import type { PageCtx } from '../../../types';
import { createFoodPreviews } from '../../local-food-preview';
import { closeInboxAttempt, inboxBuffer, writeInbox } from './inbox-state';
import { SYSTEM_REVIEWER, SYSTEM_NOTE } from './review-label';
import { button, words, type Words } from './ui';
import { recipeGrid } from './recipe-view';
import './inbox.css';
import './catalog-table.css';

type Summary = { candidateId:string; title:I18n; status:string; ingredientCount:number; stepCount:number; thumbnailAssetId?:string|null; digest?:string; translations?:Pick<ContentTranslations,'title'> };
type DraftRow = { candidateSummary:Summary; douyinUrl?:string; platform?:string; contentId?:string; kind?:string; url?:string };
type List = { items:DraftRow[]; nextCursor:string|null };
type Candidate = { id:string; status:string; recipe:Recipe; recipeId?:string; digest?:string; recipeVersion?:number; effectiveRecipeVersion?:number; translations?:ContentTranslations };
const recipeHref = (id:string) => '#/admin/knowledge/'+encodeURIComponent(id);
/** A saved recipe as one fixed version. A later edit never replaces what this save made. */
const versionHref = (recipeId:string, version:number) => recipeHref(recipeId)+'/revisions/'+version;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A save counts only when the service answers with the recipe this candidate became. */
const becameRecipe = (data:Candidate) => data.status==='approved'&&typeof data.recipeId==='string'&&UUID.test(data.recipeId)?data.recipeId:null;
/** A version is a positive integer the fixed-version page can take in its address (`[1-9][0-9]*`): whole and safe, never one that is a number in form only. */
const version = (value:unknown):number|null => typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:null;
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
const NOT_A_RECIPE = new Error('The receipt says this candidate is not a recipe');
/** The two refusals that mean a row was read from a version that is no longer the one to save. Every other refusal is
 *  about the dish as it is; the row stays a dish to organize. */
const CHANGED = new Set(['CANDIDATE_SUPERSEDED','CANDIDATE_DIGEST_MISMATCH']);
/** The single-save record (ADR-0011) plus the version of the candidate the person checked, exactly as the list gave it. */
const reviewBody = (digest?:string) => ({decision:'approve',reviewer:SYSTEM_REVIEWER,note:SYSTEM_NOTE,...(digest?{digest}:{})});

// A batch save outlives the list that started it. A write with no confirmed answer stays
// recoverable across a redraw or a changed search, and never crosses a sign-in.
// `skipped` is a dish of a batch whose save was never sent: its turn came after the person took it back or left.
type Outcome = 'queued'|'checking'|'saving'|'saved'|'already'|'conflict'|'failed'|'unknown'|'skipped';
type State = { outcome:Outcome; recipeId?:string; source?:number; effective?:number; error?:unknown };
/** `back` is the receipt a retry returns to when it is given up before anything is sent. `landed` is a receipt whose write
 *  reached the service and named no usable version: its original ticket is settled, so a retry only ever reads it. */
type Transfer = State & { title:I18n; digest?:string; replay:boolean; back?:Transfer; landed?:boolean; readError?:unknown };
const BUSY = new Set<Outcome>(['queued','checking','saving']), SETTLED = new Set<Outcome>(['saved','already','conflict']);
/** What the next batch, or another page, replaces: a finished receipt, or one for a save that was never sent. */
const CLOSED = new Set<Outcome>([...SETTLED,'skipped']);
const transfers = new Map<string,Transfer>();
// What a candidate became in this sign-in, kept for every list of it: a redraw, a language change or the next batch cannot
// make a saved row a dish to organize again. A row as it was read can still be changed, which is why that is the row's own.
// Only the receipt of the candidate itself, saying the dish is back to organize, gives this up.
type Done={outcome:'saved'|'already';recipeId:string;source?:number;effective?:number};
const became = new Map<string,Done>();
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
    case 'skipped': return t('没有发送：轮到它之前，选择已取消，或已离开这张列表。','Not sent: before its turn its selection was cancelled, or this list was left.','Не надіслано: до його черги вибір скасовано або цей список залишено.');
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
    // Never shown on a row: a save that was not sent leaves the row a dish to organize, with no state from it.
    case 'skipped': return '';
  }
}

// A write may reach SQLite and disappear from needs_review before its response arrives.
// Keep a way to replay the exact request even when the card is no longer in the list.
const pending = new Map<string,I18n>();
// A single save the service answered without a usable version. Its entry stays, with a way to read that one receipt,
// until a read names the version to open; the value is the error of the last such read, when it failed.
const unreadable = new Map<string,unknown>();
const forget=(id:string)=>{pending.delete(id);unreadable.delete(id);};
/** The write of a candidate that is out or not confirmed, and which one it is: a single save, or one of a batch. A single
 *  save the service refused outright is neither: its row stays a dish to organize. */
const waiting=(id:string):'single'|'batch'|null=>{
  if(pending.has(id)){const buffer=inboxBuffer('review:'+id);if(buffer.busy||buffer.unknown||unreadable.has(id))return 'single';}
  const item=transfers.get(id);
  return item&&(BUSY.has(item.outcome)||item.outcome==='unknown'||(item.outcome==='failed'&&item.error===NO_VERSION))?'batch':null;
};
let update: (()=>void) | undefined;
let draftPreviews:ReturnType<typeof createFoodPreviews>|undefined;
// The sign-in now. Every save belongs to the one that asked for it.
let signIn=0;
// Batches whose loop has not ended, on whatever page they started, and a batch cut by its page being left. Receipts of
// finished saves leave with the page. A batch still saving when the page is left is the exception, whole: its receipts
// stay until the person is back on a list that shows them, where they are told what was sent and what was not (B10).
let saving=0,cutByLeaving=false;
// The receipts of the single saves that answered in place, one per save: two that answer late do not take each other's place.
// Each belongs to that save, so whichever page of this sign-in is on shows it: a language change redraws the list while the
// save is still out (B13).
const inline=new Map<string,Receipt>();
function detach() {
  update=undefined;
  draftPreviews?.dispose();
  draftPreviews=undefined;
  // Receipts of finished saves leave with the page. A refused or unconfirmed one stays recoverable, and so does a batch cut
  // by leaving, until a list has shown what was sent from it and what was not: the to-organize list on its own, or the
  // shared library, whichever the person comes to.
  const keep=saving>0||cutByLeaving;
  cutByLeaving=keep;
  if(!keep){for(const [id,item] of transfers)if(CLOSED.has(item.outcome))transfers.delete(id);inline.clear();}
}
onRoute(detach,false);
onAuthSessionChange(() => { signIn++;pending.clear();unreadable.clear();transfers.clear();became.clear();inline.clear();detach();cutByLeaving=false; });
/** Whether a node is inside another one, whatever the document gives for the keyboard position. */
const within=(root:Node,node:Node)=>{for(let at:Node|null=node;at;at=at.parentNode)if(at===root)return true;return false;};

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
  // The list on the page now. A new search, or a reload of it, is another list: a save that belonged to the one before
  // is not sent from this one. The next page of the same list is not another list.
  let list=0;
  const seen=new Set<string>();
  const more=button(combined?t('更多待整理','More to organize','Більше до впорядкування'):t('继续加载','Load more','Завантажити ще'),()=>void load(cursor));

  const loading=()=>h('p',{role:'status'},t('正在加载…','Loading…','Завантаження…'));
  const reselect=t('这条做法已变更，请重新搜索后再选。','This recipe changed. Search again, then select it again.','Цей рецепт змінився. Повторіть пошук і виберіть його знову.');
  const couldNot=t('未能完成操作，请重试。','Could not complete the request. Please retry.','Запит не виконано. Спробуйте ще раз.');
  // The service's other refusals of a save, in the interface language: it words them in Chinese only.
  const REFUSED:Record<string,[string,string,string]>={
    ORIGINAL_POST_REQUIRED:['这条做法只有卡片文字。先核对作品正文或字幕，才能存为菜谱。','This dish has only its card text. Check the original post or its subtitles before saving it as a recipe.','Ця страва має лише текст картки. Перевірте допис або субтитри, перш ніж зберегти її як рецепт.'],
    ALREADY_CLASSIFIED:['这个作品已归入别的类别，不能再存为菜谱。','This work was classified as something else, so it is not saved as a recipe.','Цю роботу віднесено до іншої категорії, тому її не збережено як рецепт.'],
    EVIDENCE_NOT_READY:['这次采集没有成功，还不能存为菜谱。','This capture did not succeed, so it cannot be saved as a recipe yet.','Цей збір не вдався, тож страву ще не можна зберегти як рецепт.'],
    ALREADY_REVIEWED:['这条做法已有别的审核决定，没有再保存。','This recipe already has another review decision, so nothing was saved again.','Цей рецепт уже має інше рішення перегляду, тому повторно нічого не збережено.'],
  };
  const refusal=(error:KnowledgeError)=>{const own=REFUSED[error.code];return CHANGED.has(error.code)?reselect:own?t(...own):error.said(ctx.lang)[0]||error.message;};
  const failure=(error:unknown,retry:()=>void)=>{
    // A 409 is the service refusing this one save, and its code says why: a newer version replaced the candidate, it holds
    // another version than the row read, or the dish cannot be saved as it is. Sending again cannot help, so the notice says
    // what is the matter, in the interface language.
    const reason=!(error instanceof KnowledgeError)?'' : error.status===409?refusal(error) : contractErrorText(error.code,ctx.lang)||error.said(ctx.lang)[0];
    return h('div',{role:'alert'},h('p',{},reason||couldNot),
      button(t('重试','Retry','Повторити'),retry));
  };
  const open=(got:Receipt)=>h('a',{class:'kb-full-video',href:versionHref(got.recipeId,got.effective)},t('打开这一版','Open this version','Відкрити цю версію'));
  const review=(id:string)=>inboxBuffer('review:'+id);
  const unusable=t('回执没有可用的版本号，未打开任何版本。','The receipt names no usable version, so no version was opened.','Квитанція не називає придатної версії, тому жодну версію не відкрито.');
  const notRecipe=t('读回这条做法：它还不是菜谱。那次保存没有留下结果，可以从行上再存。','Read back, this dish is not a recipe yet. That save left nothing behind, so it can be saved again from its row.','Перечитано: ця страва ще не є рецептом. Той збіг нічого не залишив, її можна зберегти знову з рядка.');
  const reason=(error:unknown)=>error===NO_VERSION?unusable : error===NOT_A_RECIPE?notRecipe : error instanceof KnowledgeError ? error.status===409?refusal(error):contractErrorText(error.code,ctx.lang)||error.said(ctx.lang)[0] : '';
  /** The versions beside a receipt: what was saved, and the one this save made usable when that is another. */
  const versions=(source:number,effective:number)=>source===effective
    ? t(`第 ${source} 版`,`v${source}`,`v${source}`)
    : t(`原文第 ${source} 版，整理后第 ${effective} 版`,`Source v${source}, organized v${effective}`,`Джерело v${source}, впорядковано v${effective}`);
  // Selection belongs to this rendered list. What is not a to-organize row on the page
  // right now cannot be submitted: not a saved row, not one hidden by another filter.
  // `digest` is the version of the candidate this row was read from; the service checks it on the first write.
  type Row={title:I18n;digest?:string;check:HTMLInputElement;settled?:State;show:()=>void};
  // One reading of a candidate, wherever its row sits and on whichever list. Whether a row can be chosen, and what it says,
  // come from here and nowhere else: the row's own reading first, then what the candidate became in this sign-in, then a
  // write of it that is out or not confirmed. Such a save waits for its own receipt, never for a different request, and one
  // that landed on a receipt naming no usable version is as unconfirmed as a lost answer. Of a batch, what is unsettled is a
  // state of the row; a finished receipt is history of the batch, which the batch list keeps and the next batch may replace.
  const choosable=(id:string,row:Row)=>!row.settled&&!became.has(id)&&!waiting(id);
  const standing=(id:string,row:Row):State|undefined=>{
    if(row.settled)return row.settled;
    const done=became.get(id);if(done)return done;
    // A single save made since is the write of this dish now, whatever a batch did to it before.
    if(waiting(id)==='single')return inboxBuffer('review:'+id).busy?{outcome:'saving'}:{outcome:'unknown'};
    const item=transfers.get(id);
    return item&&!CLOSED.has(item.outcome)?item:undefined;
  };
  const selection=new Set<string>(), liveRows=new Map<string,Row>();
  let running=false;
  const count=h('span',{class:'kb-batch-count',role:'status'});
  const all=button('',()=>{for(const [id,row] of liveRows)if(choosable(id,row))choose(id,true);});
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
    const open=[...liveRows].filter(([id,row])=>choosable(id,row)), n=selection.size;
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
    // Nothing was asked of it in the end: said as that, with nothing to retry.
    if(item.outcome==='skipped')return h('span',{class:'kb-batch-result',role:'status'},text('skipped'));
    if(item.outcome==='saved'||item.outcome==='already')
      return h('span',{class:'kb-batch-result'},text(item.outcome),t(' · ',' · ',' · '),versions(item.source!,item.effective!),
        h('a',{'data-key':'open:'+id,href:versionHref(item.recipeId!,item.effective!)},t('打开这一版','Open this version','Відкрити цю версію')));
    // Retrying waits for the batch in front of it instead of being ignored.
    const retry=(label:string)=>{const control=button(label,()=>void run(id));if(running)control.setAttribute('disabled','');control.setAttribute('data-key','retry:'+id);return control;};
    // The way on belongs to the write that is not confirmed. A single save of this dish made since has its own entry, so
    // this receipt only says what became of the batch's write.
    const ours=waiting(id)!=='single';
    if(item.outcome==='unknown')return h('div',{class:'kb-batch-result',role:'alert'},h('p',{},text(item.outcome)),ours?retry(t('确认或重试原请求','Check or retry original request','Перевірити або повторити початковий запит')):null);
    if(item.outcome==='failed'){
      // A save that landed and named no usable version was not refused: nothing of it is confirmed until its receipt is read,
      // which is all the retry does. When that read failed, the receipt says what went wrong with it.
      const lead=item.error===NO_VERSION?text('unknown'):text('failed')+t('：',': ',': ');
      return h('div',{class:'kb-batch-result',role:'alert'},h('p',{},lead,reason(item.error)||couldNot),
        item.readError===undefined?null:h('p',{},reason(item.readError)||couldNot),ours?retry(t('重试','Retry','Повторити')):null);
    }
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
      // The name reads as its row does: a name with no translation for the page language is marked as recorded (06).
      const title=name(item.title);
      list.append(h('li',{class:'kb-batch-item','data-candidate':id,'data-outcome':item.outcome},markContent(h('strong',{},title),title,ctx.lang),receipt(id,item)));
    }
    const total=transfers.size;
    const summary=active?t(`正在批量保存，共 ${total} 条…`,`Saving ${total} recipes…`,`Зберігаємо ${total} рецептів…`)
      :done===total?t(`批量保存 ${total} 条，全部已存。`,`Batch save: all ${total} saved.`,`Пакетне збереження: усі ${total} збережено.`)
      :t(`批量保存 ${total} 条：已存 ${done} 条，未完成 ${total-done} 条。`,`Batch save, ${total} recipes: ${done} saved, ${total-done} not finished.`,`Пакетне збереження, ${total} рецептів: збережено ${done}, не завершено ${total-done}.`);
    // Its `tabindex` lets the keyboard land here when a batch started from its button; it never joins the Tab order by itself.
    return h('section',{class:'kb-batch-receipts','aria-label':t('批量保存回执','Batch save receipts','Квитанції пакетного збереження')},h('p',{class:'kb-batch-summary',role:'status',tabindex:'-1','data-key':'summary'},summary),list);
  }
  // Where the keyboard is in the receipts, kept across repaints. Chromium moves the keyboard to the page as soon as the
  // control it is on leaves the document, and the repaint that removes a retry button comes long before there is a
  // result to put the keyboard on. `placed` is the control the last repaint moved it to.
  let anchor:string|null=null, placed:HTMLElement|null=null;
  const reading=new Set<string>();
  /** The entry of a single save whose receipt named no usable version: what is the matter, and the one way on. */
  const unread=(id:string)=>{
    const again=button(t('重新读取这条回执','Read this receipt again','Прочитати цю квитанцію ще раз'),()=>void reread(id));
    if(reading.has(id))again.setAttribute('disabled','');
    again.setAttribute('data-key','retry:'+id);
    const error=unreadable.get(id);
    return h('div',{role:'alert'},h('p',{},unusable),error===undefined?null:h('p',{},reason(error)||couldNot),again);
  };
  function notices() {
    if(!current())return;
    const active=document.activeElement as HTMLElement|null, key=active?.getAttribute?.('data-key') as string|undefined;
    // The keyboard is where the last repaint put it, or the person moved it: onto a control of the receipts, or away from them.
    if(active!==placed)anchor=key&&active&&within(receipts,active)?key:null;
    // A single save made while the person moved on keeps the same receipt line as a batch: both versions, and the usable one to open.
    replace(receipts,...[...inline].map(([id,got])=>h('p',{role:'status'},said('saved',t),t(' · ',' · ',' · '),versions(got.source,got.effective),
      h('a',{class:'kb-full-video','data-key':'open:'+id,href:versionHref(got.recipeId,got.effective)},t('打开这一版','Open this version','Відкрити цю версію')))));
    // A candidate in a batch has its own receipt below, with the same replay of the same request.
    for (const [id,title] of pending) {
      // The write that is not confirmed owns the entry. A batch receipt of this dish that still waits for its answer stands
      // in for it; a finished one, refused or never sent, says nothing about a save made since.
      if(waiting(id)==='batch')continue;
      const buffer=review(id);
      const recover=()=>{const control=button(t('确认或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void save(id,title));control.setAttribute('data-key','retry:'+id);return control;};
      const status=buffer.busy?h('p',{role:'status'},t('正在存为菜谱…','Saving recipe…','Зберігаємо рецепт…'))
        :buffer.unknown?h('div',{role:'alert'},h('p',{},t('保存结果尚未确认。','Save not yet confirmed.','Збереження ще не підтверджено.')),recover())
        :unreadable.has(id)?unread(id)
        :failure(buffer.error,()=>{forget(id);notices();void load(null);});
      receipts.append(h('section',{class:'kb-inbox-recovery'},markContent(h('strong',{},name(title)),name(title),ctx.lang),status));
    }
    const panel=batchReceipts();if(panel)receipts.append(panel);
    for(const row of liveRows.values())row.show();
    sync();
    if(anchor){
      // The control the keyboard was on may be gone once its receipt settled; the result it produced is the place to be,
      // and while a save runs, the summary above the receipts is.
      const again=receipts.querySelector<HTMLElement>(`[data-key="${anchor}"]`)??receipts.querySelector<HTMLElement>(`[data-key="${anchor.replace(/^retry:/,'open:')}"]`)??receipts.querySelector<HTMLElement>('[data-key="summary"]');
      if(again&&again!==active){again.focus({preventScroll:true});placed=again;}
    }
  }
  update=notices;
  // What was kept of a batch cut by leaving is shown from here, on this list, whichever page it is: seen once, the receipts
  // of finished saves leave with the page as any others.
  cutByLeaving=false;
  notices();
  /** A single save is confirmed. Its row is saved from now on, and the usable version of that save opens as a fixed version
   *  (ADR-0013 §6): never whatever the recipe is at by now, and never over a newer search or a batch still running. */
  function landed(id:string,got:Receipt,origin:number,ticket:number) {
    forget(id);
    // Kept for every list of this sign-in, as the row of the list that started the save keeps it.
    became.set(id,{outcome:'saved',...got});
    const row=liveRows.get(id);if(row)row.settled??={outcome:'saved',recipeId:got.recipeId,source:got.source,effective:got.effective};
    if(current()&&origin===generation&&ticket===lastSave&&!running)location.hash=versionHref(got.recipeId,got.effective);
    else{inline.set(id,got);update?.();}
  }
  async function save(id:string,title:I18n,digest?:string) {
    if(!current())return;
    const buffer=review(id);
    if(buffer.busy)return;
    const ticket=++lastSave, origin=generation;
    unreadable.delete(id);
    pending.set(id,title);
    const request=writeInbox<Candidate>(buffer,'/favorites/candidates/'+id+'/review',reviewBody(digest));
    notices();
    let saved:Candidate;
    try { saved=await request; }
    catch {
      if(buffer.previousSession)return;
      // A save the service refused outright is about this candidate: its row keeps that, as it does after a batch.
      if(buffer.error instanceof KnowledgeError&&buffer.error.status===409&&CHANGED.has(buffer.error.code)){const row=liveRows.get(id);if(row)row.settled??={outcome:'conflict'};}
      update?.();return;
    }
    if(buffer.previousSession)return;
    const got=saved.id===id?receiptOf(saved):null;
    // Saved, yet the receipt names no usable version: nothing is confirmed for the person until that receipt is read again.
    // A retry that only reads the list would spend the entry and, with the dish gone from it, the way on too.
    // The entry is shown by whichever page of this sign-in is on, as a usable receipt is (B13).
    if(!got){unreadable.set(id,undefined);update?.();return;}
    landed(id,got,origin,ticket);
  }
  /** Read the receipt of one single save again. It never sends. A usable receipt opens the version it names, as a fixed version. */
  async function reread(id:string) {
    if(!current()||reading.has(id))return;
    const origin=generation, ticket=++lastSave;
    reading.add(id);update?.();
    try {
      const {data}=await api.request<Candidate>('/favorites/candidates/'+id);
      if(!current())return;
      const got=data.id===id?receiptOf(data):null;
      // The receipt still names no usable version, or is not this candidate's: the entry stays exactly as it is.
      if(got)landed(id,got,origin,ticket);
      // Only this candidate's own receipt, saying it is not a recipe yet or has another decision, spends the entry: nothing of
      // that save is confirmed, and the row, read again, says which it is and offers its save again. Another candidate's
      // answer settles nothing, so the entry stays: the save may have landed, and this is its only way on.
      else if(data.id===id&&!becameRecipe(data)){forget(id);update?.();void load(null);}
    } catch(error) {
      // A receipt that could not be read is not read: the entry stays, now with what went wrong.
      if(current()){unreadable.set(id,error);update?.();}
    } finally { reading.delete(id);update?.(); }
  }

  /** Save the checked candidates one by one with the single-save transaction. `only` retries one receipt. */
  async function run(only?:string) {
    if(running||!current())return;
    const earlier=only?transfers.get(only):undefined;
    // Retrying one receipt never interrupts a save of the same candidate that is still in flight.
    if(only&&(!earlier||BUSY.has(earlier.outcome)))return;
    // A new batch replaces the finished receipts of the one before. Unfinished ones stay until resolved.
    if(!only){inline.clear();for(const [id,item] of transfers)if(CLOSED.has(item.outcome))transfers.delete(id);}
    // Each save names the version its row carries now: the one from the list, or a newer one its preview read.
    const queue=only?[{id:only,title:earlier?.title??{},digest:liveRows.get(only)?.digest??earlier?.digest}]
      :[...liveRows].filter(([id,row])=>selection.has(id)&&choosable(id,row)).map(([id,row])=>({id,title:row.title,digest:row.digest}));
    // A keyboard that started the batch from its button keeps a place: the button goes grey, so the summary takes over.
    const fromButton=document.activeElement===batch;
    // Any later save, this batch or one of its retries, keeps an earlier single save from taking the person away.
    lastSave++;
    // A row's save belongs to the list and the sign-in that asked for it, and goes out only while the person still has it
    // checked. A retry belongs to the page and the sign-in only: its receipt is not a row's, and it was asked for by hand.
    const asked={list,signIn}, live=()=>current()&&asked.signIn===signIn&&(!!only||asked.list===list);
    running=true;sync();saving++;
    // The loop outlives the page it started on whenever that page is left with a save out.
    try{for(const [at,{id,title,digest}] of queue.entries()){
      if(!live()){
        // The page was left or its list replaced, which ends the batch: nothing more is sent from it. What was not sent is
        // said to be that, for whoever reads these receipts next. Nothing at all is kept across a sign-in.
        if(asked.signIn===signIn){for(const rest of queue.slice(at))if(!transfers.has(rest.id))transfers.set(rest.id,{title:rest.title,outcome:'skipped',replay:false});paint();}
        break;
      }
      if(!only&&(asked.list!==list||!selection.has(id))){
        // Its turn came after the person unchecked it, or replaced the list it was checked on.
        if(!transfers.has(id))transfers.set(id,{title,digest,outcome:'skipped',replay:false});
        paint();continue;
      }
      const prior=transfers.get(id);
      // The same save is already in flight from an earlier list or from the single button.
      if((prior&&BUSY.has(prior.outcome))||(pending.has(id)&&review(id).busy))continue;
      transfers.set(id,{title,digest,outcome:'queued',replay:prior?.outcome==='unknown',...(prior?.outcome==='failed'&&prior.error===NO_VERSION?{landed:true}:{}),...(only&&prior?{back:prior}:{})});
      selection.delete(id);
      const check=liveRows.get(id)?.check;if(check)check.checked=false;
      paint();
      await transfer(id,live);
      // Nothing further can be confirmed without a connection. On the list that asked, the rest stays selected for the next
      // click. A page or list that was left ends the batch here: what was not sent from it is said to be that, each row.
      if(transfers.get(id)?.outcome==='unknown'){
        if(!live()&&asked.signIn===signIn){for(const rest of queue.slice(at+1))if(!transfers.has(rest.id))transfers.set(rest.id,{title:rest.title,outcome:'skipped',replay:false});paint();}
        break;
      }
    }}finally{saving--;}
    // A batch ended by its list being replaced still releases the controls of the page that is on. The keyboard goes to the
    // summary only when it is still where the batch left it: the person may have moved it on while the saves were out, and
    // then it stays there, as it does after a retry.
    const where=document.activeElement,moved=!!where&&where!==document.body&&where!==batch&&!within(receipts,where);
    if(current()){running=false;paint();if(fromButton&&!moved)receipts.querySelector<HTMLElement>('.kb-batch-summary')?.focus({preventScroll:true});}
  }
  /** Read the receipt first: a candidate that is already a recipe, or no longer waiting, is never written.
   *  `live` says whether the page, the sign-in, and for a row's save the list and its selection, are still the ones that asked. */
  async function transfer(id:string,live:()=>boolean) {
    const item=transfers.get(id)!;
    const done=(outcome:Outcome,got?:Receipt,error?:unknown)=>{
      if(transfers.get(id)!==item)return;
      // From here its ticket is settled, and nothing of it is confirmed: its receipt is only read.
      if(error===NO_VERSION)item.landed=true;
      Object.assign(item,{outcome,recipeId:got?.recipeId,source:got?.source,effective:got?.effective,error,readError:undefined});
      // What became of the candidate is kept for every list of this sign-in. What the list learned about its row stays with
      // the row after a later batch replaces this receipt: a saved row stays saved, and one that can no longer be saved as it
      // was read waits for a new list.
      const row=liveRows.get(id);if(row&&SETTLED.has(outcome))row.settled??={outcome,recipeId:got?.recipeId,source:got?.source,effective:got?.effective};
      if(outcome==='saved'||outcome==='already')became.set(id,{outcome,recipeId:got!.recipeId,source:got!.source,effective:got!.effective});
      // From here its receipt is the one below, for as long as it is unresolved.
      forget(id);paint();
    };
    // Given up before anything was sent. A retry goes back to the receipt it started from, so its way on is not spent.
    const givenUp=()=>{const back=item.back;if(back)transfers.set(id,back);else item.outcome='skipped';paint();};
    // A read settled the retained attempt without resending it.
    const settled=(outcome:'completed'|'failed')=>{if(item.replay||pending.has(id))closeInboxAttempt(review(id),outcome);};
    item.outcome='checking';paint();
    // What the read answered, or how it failed, is decided only once it is back and this save is still asked for. A page, a
    // sign-in, or a list that is gone by then sends nothing, whatever the read said: a read that failed is no way round.
    let read:{data:Candidate}|undefined,failure:unknown;
    try { read=await api.request<Candidate>('/favorites/candidates/'+id); }
    catch(error) { failure=error; }
    if(transfers.get(id)!==item)return;
    if(!live()){givenUp();return;}
    const data=read?.data,own=data?.id===id;
    if(read){
      const got=own?receiptOf(data!):null;
      if(got){settled('completed');done(item.replay?'saved':'already',got);return;}
      // Already a recipe whose receipt names no usable version: reported as that, not as a changed recipe.
      if(own&&becameRecipe(data!)){settled('completed');done('failed',undefined,NO_VERSION);return;}
      if(own&&data!.status!=='needs_review'){settled('failed');done('conflict');return;}
      // A receipt that is only read, saying its dish is not a recipe: that save left nothing to confirm. It becomes the
      // receipt of a save that did not land, and the row is a dish to organize again. Another candidate's answer settles nothing.
      if(item.landed){
        if(own){settled('failed');done('failed',undefined,NOT_A_RECIPE);return;}
        // Another candidate's answer settles nothing: the receipt stays as it was, unconfirmed and with its way on, until a
        // read of this dish's own receipt names the version to open, or the dish's state.
        Object.assign(item,{outcome:'failed',error:NO_VERSION,readError:undefined});paint();return;
      }
    } else {
      // A candidate that is not there ends a save that was never sent, as one that can no longer be made as it was read. A
      // write that was sent is not told of by a 404 of its receipt: the service keeps a candidate readable once a newer
      // version of its dish exists, so that is one more read that failed, and the receipt and its retained request stay.
      if(!item.landed&&!item.replay&&failure instanceof KnowledgeError&&failure.status===404){settled('failed');done('conflict');return;}
      // A write that landed without a usable version is only read, and the retained request of one that was sent and not
      // confirmed goes out only once its receipt says the dish is still to organize. From a read that failed, neither sends.
      if(item.landed){Object.assign(item,{outcome:'failed',error:NO_VERSION,readError:failure});paint();return;}
    }
    // A first attempt lets its own answer decide. A replay waits for this candidate's receipt to say it is still to organize.
    if(item.replay&&!(own&&data!.status==='needs_review'&&!becameRecipe(data!))){item.outcome='unknown';item.error=read?item.error:failure;paint();return;}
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
      // Only the two version refusals make the row as it was read unusable. Any other refusal is about the dish as it is.
      else done(error instanceof KnowledgeError&&error.status===409&&CHANGED.has(error.code)?'conflict':'failed',undefined,error);
    }
  }

  function appendRow(item:Summary, workUrl?:string) {
    const id=item.candidateId;
    // ADR-0013 §3: machine translations beside the candidate fill only the languages it lacks, for display. The row's
    // receipts (the batch list, a retry of it) carry the same display copy, so they name the dish as the row does.
    const shown=withMachine(item.title,item.translations?.title)??item.title;
    const title=name(shown);
    const panel=h('div',{class:'kb-full-recipe',id:'candidate-'+id});
    const extra=h('tr',{hidden:true,class:'kb-catalog-extra'},h('td',{colspan:3},panel));
    const counts=t(`食材 ${item.ingredientCount} · 步骤 ${item.stepCount}`,`Ingredients ${item.ingredientCount} · Steps ${item.stepCount}`,`Інгредієнтів ${item.ingredientCount} · Кроків ${item.stepCount}`);
    const cover=h('span',{class:'kb-card-cover','data-asset-state':'not-recorded'},[...title][0]??'');
    const row=h('details',{class:'kb-inbox-item'},h('summary',{'aria-controls':panel.id},cover,markContent(h('strong',{},title),title,ctx.lang)));
    let loaded=false;
    // The checkbox sits beside the preview, never inside it: opening a recipe is not selecting it.
    const check=h('input',{type:'checkbox',class:'kb-batch-check','data-candidate':id,
      'aria-label':t(`选择「${title}」批量存为菜谱`,`Select ${title} to save with others`,`Вибрати ${title} для спільного збереження`)});
    const line=h('small',{class:'kb-batch-state',hidden:true});
    const badge=h('span',{class:'kb-catalog-badge pending'},t('待整理','To organize','До опрацювання'));
    let painted='',wasBusy=false;
    const control:Row={title:shown,digest:item.digest,check,show(){
      // One reading of everything known of this candidate; a receipt that says a save was never sent is no state of this row.
      const state=standing(id,control), key=state?state.outcome+(state.recipeId??'')+(state.effective??''):'';
      if(key===painted)return;
      painted=key;
      const outcome=state?.outcome,finished=outcome!==undefined&&SETTLED.has(outcome),busy=outcome!==undefined&&BUSY.has(outcome);
      // A save that landed and named no usable version is as unconfirmed as a lost answer.
      const unconfirmed=outcome==='unknown'||(outcome==='failed'&&state?.error===NO_VERSION);
      // A row that is saved, changed, busy or unconfirmed is not checked either, from a single save or a batch alike: the
      // way on is its receipt below, the rule "select all" and the queue keep as well.
      check.disabled=!choosable(id,control);
      if(check.disabled){check.checked=false;selection.delete(id);sync();}
      const view=outcome==='saved'||outcome==='already'
        ?state?.recipeId&&state.effective?h('a',{class:'kb-catalog-badge','data-key':'open:'+id,href:versionHref(state.recipeId,state.effective)},mark(outcome,t))
          :h('span',{class:'kb-catalog-badge'},mark(outcome,t))
        // A save that landed and named no usable version is unconfirmed; the row does not say that nothing was saved.
        :outcome?h('span',{class:'kb-catalog-badge pending'},mark(state?.error===NO_VERSION?'unknown':outcome,t)):null;
      // The shared table keeps status in its last column; the drafts table has none, so it goes under the name.
      if(combined)replace(badge,view??h('span',{class:'kb-catalog-badge pending'},t('待整理','To organize','До опрацювання')));
      else{replace(line,view);line.hidden=!view;}
      // An open preview follows the save once the batch lets go of this candidate or settles it.
      const follow=finished||unconfirmed||(wasBusy&&!busy);
      wasBusy=busy;
      if(follow&&loaded){loaded=false;if(row.open)void details();}
    }};
    check.addEventListener('change',()=>{
      // The box, "select all" and the queue keep one rule about a row that is saved, changed, busy or unconfirmed.
      if(!choosable(id,control)){check.checked=false;selection.delete(id);sync();return;}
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
      const known=became.get(id);
      replace(panel,loading());
      try {
        const {data}=await api.request<Candidate>('/favorites/candidates/'+id);
        if(!current()||!row.isConnected)return;
        if(data.id!==id)throw new Error('Candidate changed');
        const recipe=displayRecipe(data.recipe,data.translations), got=receiptOf(data);
        // What the candidate's own receipt says it is now is kept for every list of this sign-in, as the answer of a save is.
        // A row that turns out to be saved, or no longer waiting, leaves the selection for good. A row kept as saved is
        // released when that receipt, read after the save was recorded, says the dish is back to organize.
        loaded=false;
        if(data.recipeId){
          control.settled??={outcome:'already',recipeId:data.recipeId,source:got?.source,effective:got?.effective};
          if(control.settled.outcome!=='conflict')became.set(id,{outcome:control.settled.outcome==='saved'?'saved':'already',recipeId:data.recipeId,source:got?.source,effective:got?.effective});
        }
        else if(data.status!=='needs_review')control.settled??={outcome:'conflict'};
        else if(known&&became.get(id)===known){became.delete(id);control.settled=undefined;}
        // The preview read is the newest version of this candidate the page has seen.
        if(data.status==='needs_review'&&typeof data.digest==='string'&&data.digest)control.digest=data.digest;
        control.show();
        loaded=true;
        // A row that already knows it cannot be saved as it was read says so here, where the person is looking;
        // a button that silently did nothing would be worse than none.
        const action=data.recipeId?(got?open(got):h('p',{role:'alert'},unusable))
          :data.status==='needs_review'&&!control.settled
          ?button(t('存为菜谱','Save as recipe','Зберегти як рецепт'),()=>{
            if(!current()||!row.isConnected||pending.has(id)||!choosable(id,control))return;
            action.setAttribute('disabled','');
            void save(id,recipe.title,control.digest);
          },true)
          :h('p',{role:'status'},reselect);
      // While a write of this candidate is out or not confirmed, or a single save of it waits in the recovery entry below,
      // its receipt there holds the way forward. The button is grey, not one that does nothing when pressed.
      if(waiting(id)||pending.has(id))action.setAttribute('disabled','');
        replace(panel,douyinWorkLink(workUrl,t),recipe.description&&h('p',{},name(recipe.description)),
          h('p',{class:'kb-muted'},recipe.baseServings?t(`原方 ${recipe.baseServings} 份`,`Original servings · ${recipe.baseServings}`,`Порцій у рецепті · ${recipe.baseServings}`)
            :t('原方没说几份','Servings not specified','Кількість порцій не вказана')),
          // Structured amounts and the recorded words stay side by side (ADR-0013 §3); see recipe-view.ts.
          recipeGrid(data.recipe,data.translations,ctx.lang,t, data.digest && data.status === 'needs_review'
            ? { kind: 'candidate', id, version: data.digest } : undefined),
          h('div',{class:'kb-actions'},action));
      } catch(error) {
        if(current()&&row.isConnected)replace(panel,failure(error,()=>{loaded=false;void details();}));
      }
    }
    row.addEventListener('toggle',()=>{extra.hidden=!row.open;if(row.open)void details();});
    control.show();
  }

  // Every row is replaced, so nothing checked before can hide in the new list. This is another list from now on.
  const reset=()=>{list++;selection.clear();liveRows.clear();replace(rows);sync();};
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
