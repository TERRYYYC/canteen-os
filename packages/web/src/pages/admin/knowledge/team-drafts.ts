import { contractErrorText } from '../../../admin/kit';
import { onAuthSessionChange } from '../../../admin/token';
import { getKnowledgeApi, KnowledgeError, type I18n, type Ingredient, type Recipe } from '../../../api/knowledge';
import { h, replace } from '../../../dom';
import { pick } from '../../../i18n';
import { onRoute } from '../../../router';
import type { PageCtx } from '../../../types';
import { inboxBuffer, writeInbox } from './inbox-state';
import { SYSTEM_REVIEWER, SYSTEM_NOTE } from './review-label';
import { button, field, words, type Words } from './ui';
import './inbox.css';

type Summary = { candidateId:string; title:I18n; status:string; ingredientCount:number; stepCount:number };
type List = { items:{candidateSummary:Summary}[]; nextCursor:string|null };
type Candidate = { id:string; status:string; recipe:Recipe; recipeId?:string };
const recipeHref = (id:string) => '#/admin/knowledge/'+encodeURIComponent(id);

// A write may reach SQLite and disappear from needs_review before its response arrives.
// Keep a way to replay the exact request even when the card is no longer in the list.
const pending = new Map<string,I18n>();
let update: ((saved?:string)=>void) | undefined;
onRoute(() => { update=undefined; },false);
onAuthSessionChange(() => { pending.clear(); update=undefined; });

function amount(row:Ingredient,t:Words):string {
  if (row.amount?.kind==='exact') return row.amount.value+' '+row.amount.unit;
  if (row.amount?.raw) return row.amount.raw;
  if (row.originalAmount) return row.originalAmount;
  const qty=row.originalQty;
  if (qty) return qty.unit==='to-taste'?t('适量','To taste','За смаком'):[qty.value,qty.unit].filter(Boolean).join(' ');
  return t('用量未说明','Amount not specified','Кількість не вказано');
}

export async function renderTeamDrafts(root:HTMLElement,ctx:PageCtx,current:()=>boolean,shared?:{q:string}) {
  ctx.setReloadCoverage?.('tracked');
  const t=words(ctx.lang), api=getKnowledgeApi(), name=(v?:I18n)=>pick(v,ctx.lang);
  const info=h('div'), cards=h('div',{class:'kb-inbox-list'}), receipts=h('div');
  const search=h('input',{type:'search',maxlength:200});
  let term=shared?.q??'', cursor:string|null=null, generation=0, lastSave=0;
  const seen=new Set<string>();
  search.value=term;
  const more=button(t('继续加载','Load more','Завантажити ще'),()=>void load(cursor));
  const form=h('form',{class:'kb-panel kb-inbox-search'},
    field(t('按菜名、食材或做法搜索','Search by dish, ingredient or method','Шукати за назвою, інгредієнтом чи способом приготування'),search),
    h('button',{type:'submit',class:'kb-primary'},t('搜索草稿','Search drafts','Шукати в чернетках')));
  form.addEventListener('submit',event=>{
    event.preventDefault();
    term=search.value.trim();
    if(shared)shared.q=term;
    void load(null);
  });
  root.append(form,receipts,info,cards,more);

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

  function card(item:Summary) {
    const id=item.candidateId;
    const panel=h('div',{class:'kb-full-recipe'});
    const counts=t(`食材 ${item.ingredientCount} · 步骤 ${item.stepCount}`,`Ingredients ${item.ingredientCount} · Steps ${item.stepCount}`,`Інгредієнтів ${item.ingredientCount} · Кроків ${item.stepCount}`);
    const row=h('details',{class:'kb-inbox-item'},h('summary',{},h('span',{class:'kb-inbox-summary-text'},
      h('strong',{},name(item.title)),h('small',{},counts))),panel);
    let loaded=false;
    async function details() {
      if(!current()||!row.isConnected||loaded)return;
      loaded=true;
      replace(panel,loading());
      try {
        const {data}=await api.request<Candidate>('/favorites/candidates/'+id);
        if(!current()||!row.isConnected)return;
        if(data.id!==id)throw new Error('Candidate changed');
        const recipe=data.recipe;
        const action=data.recipeId?open(data.recipeId):data.status==='needs_review'
          ?button(t('存为菜谱','Save as recipe','Зберегти як рецепт'),()=>{
            if(!current()||!row.isConnected||pending.has(id))return;
            action.setAttribute('disabled','');
            void save(id,recipe.title);
          },true)
          :h('p',{role:'status'},t('草稿已变更，请重新搜索。','Draft changed. Search again.','Чернетка змінилася. Повторіть пошук.'));
        replace(panel,recipe.description&&h('p',{},name(recipe.description)),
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
    row.addEventListener('toggle',()=>{if(row.open)void details();});
    return row;
  }

  async function load(after:string|null) {
    if(!current())return;
    const ticket=++generation;
    if(!after){replace(cards);seen.clear();}
    more.hidden=true;
    replace(info,loading());
    const params=new URLSearchParams({state:'needs_review'});
    if(term){params.set('scope','recipe');params.set('q',term);}
    if(after)params.set('cursor',after);
    try {
      const {data}=await api.request<List>('/favorites/items?'+params);
      if(!current()||ticket!==generation)return;
      for(const {candidateSummary:item} of data.items){
        if(item?.status!=='needs_review'||seen.has(item.candidateId))continue;
        seen.add(item.candidateId);cards.append(card(item));
      }
      cursor=data.nextCursor;
      more.hidden=!cursor;
      replace(info,seen.size?null:h('p',{role:'status'},t('没有找到菜谱草稿。','No recipe drafts found.','Чернеток рецептів не знайдено.')));
    } catch(error) {
      if(current()&&ticket===generation)replace(info,failure(error,()=>void load(after)));
    }
  }
  await load(null);
}
