import { favoriteDouyinUrl } from '@canteenos/core';
import { douyinWorkLink } from '../../douyin-work';
import { contractErrorText } from '../../../admin/kit';
import { onAuthSessionChange } from '../../../admin/token';
import { displayRecipe, getKnowledgeApi, KnowledgeError, machineAmount, withMachine, type ContentTranslations, type I18n, type Ingredient, type Recipe } from '../../../api/knowledge';
import { markContent } from '../../content-language';
import { h, replace } from '../../../dom';
import { pick } from '../../../i18n';
import { onRoute } from '../../../router';
import type { PageCtx } from '../../../types';
import { createFoodPreviews } from '../../local-food-preview';
import { inboxBuffer, writeInbox } from './inbox-state';
import { SYSTEM_REVIEWER, SYSTEM_NOTE } from './review-label';
import { button, words, type Words } from './ui';
import './inbox.css';
import './catalog-table.css';

type Summary = { candidateId:string; title:I18n; status:string; ingredientCount:number; stepCount:number; thumbnailAssetId?:string|null; translations?:Pick<ContentTranslations,'title'> };
type DraftRow = { candidateSummary:Summary; douyinUrl?:string; platform?:string; contentId?:string; kind?:string; url?:string };
type List = { items:DraftRow[]; nextCursor:string|null };
type Candidate = { id:string; status:string; recipe:Recipe; recipeId?:string; translations?:ContentTranslations };
const recipeHref = (id:string) => '#/admin/knowledge/'+encodeURIComponent(id);

// A write may reach SQLite and disappear from needs_review before its response arrives.
// Keep a way to replay the exact request even when the card is no longer in the list.
const pending = new Map<string,I18n>();
let update: ((saved?:string)=>void) | undefined;
let draftPreviews:ReturnType<typeof createFoodPreviews>|undefined;
function detach() {
  update=undefined;
  draftPreviews?.dispose();
  draftPreviews=undefined;
}
onRoute(detach,false);
onAuthSessionChange(() => { pending.clear(); detach(); });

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
  root.append(form,list.receipts,list.info,table,list.more);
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
  const failure=(error:unknown,retry:()=>void)=>{
    const reason=error instanceof KnowledgeError ? contractErrorText(error.code,ctx.lang)||error.said(ctx.lang)[0] : '';
    return h('div',{role:'alert'},h('p',{},reason||t('未能完成操作，请重试。','Could not complete the request. Please retry.','Запит не виконано. Спробуйте ще раз.')),
      button(t('重试','Retry','Повторити'),retry));
  };
  const open=(id:string)=>h('a',{class:'kb-full-video',href:recipeHref(id)},t('打开菜谱','Open recipe','Відкрити рецепт'));
  const review=(id:string)=>inboxBuffer('review:'+id);
  function notices(saved?:string) {
    if(!current())return;
    replace(receipts,saved?open(saved):null);
    for (const [id,title] of pending) {
      const buffer=review(id);
      const status=buffer.busy?h('p',{role:'status'},t('正在存为菜谱…','Saving recipe…','Зберігаємо рецепт…'))
        :buffer.unknown?h('div',{role:'alert'},h('p',{},t('保存结果尚未确认。','Save not yet confirmed.','Збереження ще не підтверджено.')),
          button(t('确认或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void save(id,title)))
        :failure(buffer.error,()=>{pending.delete(id);notices();void load(null);});
      receipts.append(h('section',{class:'kb-inbox-recovery'},h('strong',{},name(title)),status));
    }
  }
  update=notices;
  notices();
  async function save(id:string,title:I18n) {
    if(!current())return;
    const buffer=review(id);
    if(buffer.busy)return;
    const ticket=++lastSave, origin=generation;
    pending.set(id,title);
    const request=writeInbox<Candidate>(buffer,'/favorites/candidates/'+id+'/review',
      {decision:'approve',reviewer:SYSTEM_REVIEWER,note:SYSTEM_NOTE});
    notices();
    let saved:Candidate;
    try { saved=await request; }
    catch { if(!buffer.previousSession)update?.();return; }
    if(buffer.previousSession)return;
    pending.delete(id);
    // A late save should not take the team away from a newer search or save.
    if(current()&&saved.recipeId&&origin===generation&&ticket===lastSave)location.hash=recipeHref(saved.recipeId);
    else update?.(saved.recipeId);
  }

  function appendRow(item:Summary, workUrl?:string) {
    const id=item.candidateId;
    // ADR-0013 §3: machine translations beside the candidate fill only the languages it lacks, for display.
    const title=name(withMachine(item.title,item.translations?.title));
    const panel=h('div',{class:'kb-full-recipe',id:'candidate-'+id});
    const extra=h('tr',{hidden:true,class:'kb-catalog-extra'},h('td',{colspan:3},panel));
    const counts=t(`食材 ${item.ingredientCount} · 步骤 ${item.stepCount}`,`Ingredients ${item.ingredientCount} · Steps ${item.stepCount}`,`Інгредієнтів ${item.ingredientCount} · Кроків ${item.stepCount}`);
    const cover=h('span',{class:'kb-card-cover','data-asset-state':'not-recorded'},[...title][0]??'');
    const row=h('details',{class:'kb-inbox-item'},h('summary',{'aria-controls':panel.id},cover,markContent(h('strong',{},title),title,ctx.lang)));
    rows.append(h('tr',{},h('th',{scope:'row'},row),
      h('td',{},combined?counts:String(item.ingredientCount)),
      h('td',{},combined?h('span',{class:'kb-catalog-badge pending'},t('待整理','To organize','До опрацювання')):String(item.stepCount))),extra);
    const previews=combined?combined.previews():draftPreviews;
    previews?.observe(cover,{candidateId:id,thumbnailAssetId:item.thumbnailAssetId},title);
    let loaded=false;
    async function details() {
      if(!current()||!row.isConnected||loaded)return;
      loaded=true;
      replace(panel,loading());
      try {
        const {data}=await api.request<Candidate>('/favorites/candidates/'+id);
        if(!current()||!row.isConnected)return;
        if(data.id!==id)throw new Error('Candidate changed');
        const recipe=displayRecipe(data.recipe,data.translations);
        const shown=(text:string)=>markContent(h('span',{},text),text,ctx.lang);
        const action=data.recipeId?open(data.recipeId):data.status==='needs_review'
          ?button(t('存为菜谱','Save as recipe','Зберегти як рецепт'),()=>{
            if(!current()||!row.isConnected||pending.has(id))return;
            action.setAttribute('disabled','');
            void save(id,recipe.title);
          },true)
          :h('p',{role:'status'},t('这条做法已变更，请重新搜索。','Recipe changed. Search again.','Рецепт змінився. Повторіть пошук.'));
        replace(panel,douyinWorkLink(workUrl,t),recipe.description&&h('p',{},name(recipe.description)),
          h('p',{class:'kb-muted'},recipe.baseServings?t(`原方 ${recipe.baseServings} 份`,`Original servings · ${recipe.baseServings}`,`Порцій у рецепті · ${recipe.baseServings}`)
            :t('原方没说几份','Servings not specified','Кількість порцій не вказана')),
          h('div',{class:'kb-full-recipe-grid'},
            h('section',{},h('h4',{},t('食材','Ingredients','Інгредієнти')),
              h('ul',{class:'kb-recipe-ingredients'},...(recipe.ingredients??[]).map(r=>h('li',{class:'kb-recipe-ingredient'},
                markContent(h('strong',{},name(r.name)),name(r.name),ctx.lang),shown(machineAmount(r,data.translations,ctx.lang)??amount(r,t)),r.preparation&&markContent(h('small',{},name(r.preparation)),name(r.preparation),ctx.lang))))),
            h('section',{},h('h4',{},t('做法','Method','Приготування')),
              h('ol',{class:'kb-recipe-steps'},...(recipe.steps??[]).map(r=>markContent(h('li',{class:'kb-recipe-step'},name(r.text)),name(r.text),ctx.lang))))),
          h('div',{class:'kb-actions'},action));
      } catch(error) {
        if(current()&&row.isConnected)replace(panel,failure(error,()=>{loaded=false;void details();}));
      }
    }
    row.addEventListener('toggle',()=>{extra.hidden=!row.open;if(row.open)void details();});
  }

  async function load(after:string|null) {
    if(!current())return;
    const ticket=++generation;
    if(!after){
      replace(rows);seen.clear();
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
    } catch(error) {
      if(current()&&ticket===generation)replace(info,failure(error,()=>void load(after)));
    } finally {
      if(current()&&ticket===generation)combined?.changed();
    }
  }
  return {rows,receipts,info,more,search(q:string|null){
    // Tags only exist on saved recipes. Invalidate any older candidate response.
    if(q===null){generation++;seen.clear();replace(rows);replace(info);more.hidden=true;return;}
    term=q;
    return load(null);
  }};
}
