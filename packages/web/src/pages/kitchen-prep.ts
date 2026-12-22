import { kitchenCandidate, kitchenGroups, kitchenSubcategories, matchesKitchenIngredient, prepAddress, type RecipeCut,
  type MealType, type PrepTask, type TeamMealsProjection, type PrepOwner } from '@canteenos/core';
import { h, replace } from '../dom';
import { pick, type Lang } from '../i18n';
import { HttpTransport } from '../api/transport';
import { isApiError } from '../api/types';
import { prepBoardApi, samePrepTasks, type BoardState } from '../api/prep-board';
import { clearToken, getAuthSessionVersion, onAuthSessionChange, peekAuthSessionVersion } from '../admin/token';
import { canAssignPrep } from '../admin/local-access';
import { planHref } from '../plan-selection';
import { type FrozenMealRow, prepAmounts } from './prep';
import { helperCheck } from './prep-list';
import { markContent } from './content-language';
import { actionText, assignedAmount, handoffText, mealText, prepHandoff, prepInstruction, recipeCutText } from './prep-handoff';
import { editCut, selector, type CutRow } from './prep-task-editor';
import { getKnowledgeApi } from '../api/knowledge';
import { readRecipeCuts, recipeCutRef, sameCut } from '../api/recipe-cuts';
import { editRecipeCuts } from './prep-recipe-cuts';
import { displayQuantity, localPrepSize } from './quantity-text';
import { recordValue, word } from './record-display';
import './kitchen-prep.css';

type Tab='overview'|'helper'|'all';
interface Options {
  lang:Lang; planId:string; projection:TeamMealsProjection; rows:readonly FrozenMealRow[];
  date:string; mealType:MealType; edit:boolean; navigationId?:symbol;
  boardCursor:{revision:string};
  original:(shown:boolean)=>void;
}
type Filter='any'|PrepOwner|'saved';
type Controls={tab:Tab;filter:Filter;group:string;sub:string;q:string;dish:string;uk?:boolean;refine?:boolean};
let previous:{navigation?:symbol;slot:string;controls:Controls}|undefined;
onAuthSessionChange(()=>{previous=undefined});

function rowsFor(o: Options):CutRow[] {
  const {projection:p,lang:l}=o;
  const rows:CutRow[]=[];
  for (const row of o.rows) {
    const dish=row.dish;if(!dish?.components)continue;
    for(const [componentIndex,c] of dish.components.entries()) {
      const ingredient=p.ingredients[c.ingredientRef];if(!ingredient)continue;
      const suggestion=kitchenCandidate(c,ingredient,{dish,componentIndex}), tag=suggestion.classification;
      const originalName=pick(ingredient.name,l), name=tag.amount||tag.prep||l==='zh'?pick(tag.name,l):originalName;
      const amt=prepAmounts(p,row,componentIndex,c,l);
      const amount=amt.recorded || (amt.original ? displayQuantity(amt.original,l) : pick(tag.amount,l));
      const reference=[amount?word(l,'原方','Recipe','За рецептом')+' '+amount:word(l,'原方量未录','Original amount unknown','Кількість у рецепті не вказана'),
        amt.scaled?word(l,'本餐计算量','Calculated for this meal','Розраховано на цей прийом їжі')+' '+displayQuantity(amt.scaled,l):''].filter(Boolean).join(' · ');
      const prep='originalPreparation' in c ? pick(c.originalPreparation,l):'';
      const technique=c.prep?.techniqueRef && p.techniques.find(t=>t.id===c.prep?.techniqueRef);
      const size=localPrepSize(p.localized,row.meal.dishRef,componentIndex,c.prep?.size,l);
      const note=[technique?pick(technique.name,l):'', size, pick(c.prep?.note,l)].filter(Boolean).join(' · ');
      rows.push({address:{mealIndex:row.mealIndex,componentIndex,dishRef:row.meal.dishRef,ingredientRef:c.ingredientRef},
        recipe:recipeCutRef(dish,row.meal.dishRef,componentIndex),
        name,dish:pick(dish.name,l),suggestion,group:tag.group?.name[l]??'',sub:tag.subcategory?.name[l]??'',
        reference,original:[name!==originalName?originalName:'',prep].filter(Boolean).join(' · '),note,timing:c.prep?.timing});
    }
  }
  return rows;
}
const button=(text:string,click:()=>void,cls='kp-secondary',attrs:Record<string,string>={})=>{
  const el=h('button',{type:'button',class:cls,...attrs},text);el.addEventListener('click',click);return el;
};
const safe=(s:string,l:Lang)=>markContent(h('span',{},s),s,l);

export function mountKitchenPrep(root:HTMLElement,o:Options):()=>void {
  const {projection:p,planId,date,mealType,lang:l}=o;
  const w=(zh:string,en:string,uk:string)=>word(l,zh,en,uk);
  const session=getAuthSessionVersion();
  const editing=o.edit&&canAssignPrep();
  const active=()=>alive&&root.isConnected&&(!editing||peekAuthSessionVersion()===session&&canAssignPrep());
  const transport=editing?new HttpTransport(import.meta.env.VITE_WORKER_URL):null;
  const api=transport?prepBoardApi(transport,p,planId):null;
  let state:BoardState|undefined;
  let alive=true,reading=0,dismiss:(()=>void)|undefined,notice='',loadIssue='';
  const slot=JSON.stringify([session,planId,date,mealType,editing]);
  const rows=editing?rowsFor(o):[];
  // Keep the receipt of an explicit recipe edit separate from the frozen meal and from saved assignments.
  type Receipt={version:number;cut?:RecipeCut;checkedOnly:boolean;saved:boolean};
  const receipts=new Map<string,Receipt>();
  let verifying:AbortController|undefined;
  let cutIssue='';
  const forMeal=(t:PrepTask)=>{
    const m=p.menuPlans[planId]?.meals[t.mealIndex];
    return m?.date===date&&m.mealType===mealType;
  };
  const priorControls=previous&&previous.navigation===o.navigationId&&previous.slot===slot?previous.controls:undefined;
  const controls:Controls=priorControls??
    {tab:editing?'overview':p.prepTasks?.some(forMeal)?'helper':'all',filter:'helper',group:'',sub:'',dish:'',q:''};
  previous={navigation:o.navigationId,slot,controls};
  const tasks=()=>editing?state?.tasks??[]:p.prepTasks??[];
  const saved=()=>new Map(tasks().filter(forMeal).map(t=>[prepAddress(t),t]));
  const tabs=h('div',{class:'kp-tabs',role:'group','aria-label':w('备料视图','Preparation view','Вигляд підготовки')});
  const panel=h('div',{class:'kp-panel'});
  root.append(tabs,panel);
  function forgetRecipe(id:string){
    for(const row of rows)if(row.recipe?.id===id)receipts.delete(prepAddress(row.address));
  }
  function recipeEditor(selected:CutRow){
    if(!editing||!selected.recipe||!active())return;
    const ref=selected.recipe;
    const siblings=rows.filter(r=>r.address.mealIndex===selected.address.mealIndex&&r.recipe?.id===ref.id);
    let review:ReadonlySet<string>=new Set();
    cutIssue='';
    forgetRecipe(ref.id);paint();
    dismiss=editRecipeCuts(root,{selected,rows,lang:l,planId,live:active,loaded(sheet){
      review=sheet.review;
      if(sheet.detail.version===ref.version)return;
      for(const row of siblings){
        const id=row.recipe!.rowId;
        if(!sheet.rows.has(id)||review.has(id))continue;
        const cut=sheet.rows.get(id)?.prepCut??undefined;
        if(!sameCut(cut,row.suggestion.recipeCut))
          receipts.set(prepAddress(row.address),{version:sheet.detail.version,cut,checkedOnly:false,saved:false});
      }
      paint();
    },saved(version,changes){
      if(!active())return;
      for(const row of siblings){
        const key=prepAddress(row.address),id=row.recipe!.rowId,known=receipts.get(key);
        if(changes.has(id))receipts.set(key,{version,cut:changes.get(id),checkedOnly:review.has(id),saved:true});
        else if(known)receipts.set(key,{...known,version});
      }
      paint();
      root.querySelector<HTMLElement>('[data-kp-recipe-cut="'+prepAddress(selected.address)+'"]')?.focus();
    }});
  }
  async function useRecipeCut(row:CutRow,receipt:Receipt,trigger:HTMLButtonElement){
    const {recipe}=row,{cut}=receipt;
    if(!active()||!recipe||!cut||receipt.checkedOnly||trigger.disabled)return;
    // Another cook may have changed the stage or ingredient in a different tab since this receipt.
    verifying?.abort();
    const request=new AbortController();
    verifying=request;trigger.disabled=true;
    request.signal.addEventListener('abort',()=>{trigger.disabled=false},{once:true});
    const sheet=await readRecipeCuts(getKnowledgeApi(),recipe,request.signal).catch(()=>undefined);
    if(!active()||request.signal.aborted||!trigger.isConnected||verifying!==request)return;
    trigger.disabled=false;verifying=undefined;
    if(!sheet||sheet.detail.version!==receipt.version||sheet.review.has(recipe.rowId)||
        !sameCut(sheet.rows.get(recipe.rowId)?.prepCut,cut)){
      forgetRecipe(recipe.id);
      cutIssue=w('无法确认最新切法。请重新打开「切法」核对。','Reopen Cut to check the current recipe.',
        'Відкрийте «Нарізання», щоб перевірити поточний рецепт.');
      paint();return;
    }
    edit({...row,suggestion:{...row.suggestion,cut:cut.action,recipeCut:cut}},undefined);
  }

  function dispose(){
    if(!alive)return;
    alive=false;reading++;verifying?.abort();dismiss?.();transport?.dispose();unsub();
  }
  const unsub=onAuthSessionChange(()=>{if(editing){dispose();replace(root)}});
  const reload=()=>window.location.reload();
  function failure(err:unknown) {
    if(isApiError(err)&&err.status===401&&active())clearToken();
    const conflict=isApiError(err)&&err.status===409;
    const unknown=!isApiError(err)||err.status===0||err.status>=500||err.code==='bad_response';
    return {locked:conflict||unknown,text:conflict?
      w('菜单或分工已更新。请重读后核对，这次没有覆盖。','The menu or assignments changed. Reload before saving.','Меню або завдання змінилися. Оновіть дані перед збереженням.'):
      unknown?w('未能核实保存结果。请重读已存分工后再决定是否重试。','Save status unknown. Reload saved tasks before retrying.','Не вдалося перевірити збереження. Оновіть завдання перед повторною спробою.'):
        w('保存失败，请核对食材、用量和切法。','Could not save. Check the ingredient, quantity and cut.','Не вдалося зберегти. Перевірте продукт, кількість і спосіб нарізання.')};
  }
  async function load() {
    if(!api)return;
    const id=++reading;
    loadIssue='';paint();
    try{
      const result=await api.read(o.boardCursor.revision);
      if(!active()||id!==reading)return;
      state=result;
      if(!priorControls){
        const byRow=saved();
        const owners=rows.map(row=>byRow.get(prepAddress(row.address))?.owner??row.suggestion.owner);
        controls.filter=owners.includes('helper')?'helper':owners.includes('ask')?'ask':'any';
      }
    }catch(e){
      if(!active()||id!==reading)return;
      if(isApiError(e)&&e.status===401){clearToken();return}
      loadIssue=w('未能读取本餐分工，暂不显示帮厨任务。','Could not load assignments. No helper tasks shown.','Не вдалося завантажити завдання. Список тимчасово недоступний.');
    }
    if(active())paint();
  }
  function edit(row:CutRow,existing:PrepTask|undefined) {
    if(!active()||!api||!state)return;
    verifying?.abort();
    const basis=state;
    const save=async(task:PrepTask|null)=>{
      if(!api||!active()||state!==basis)throw new Error('stale');
      const list=basis.tasks.filter(t=>prepAddress(t)!==prepAddress(row.address));
      if(task)list.push(task);
      let next;
      try{next=await api.save(basis,list,basis.stale)}
      catch(err){
        // A protocol-level refusal is definitive, even when the error body is truncated.
        if(!active()||isApiError(err)&&err.status>=400&&err.status<500)throw err;
        // Lost response. Confirm the exact write under the original menu, never replay it automatically.
        const observed=await api.read().catch(()=>null);
        if(!observed||observed.stale||observed.planBlobSha!==basis.planBlobSha||!samePrepTasks(observed.tasks,list))throw err;
        next=observed;
      }
      if(!active())return;
      state=next;
      o.boardCursor.revision=next.revision;
      notice=w('已保存。访客将在另行发布后看到帮厨单。','Saved. Publish separately to update the guest sheet.','Збережено. Щоб оновити список для гостей, опублікуйте окремо.');
      paint();
    };
    dismiss=editCut(root,{row,lang:l,existing,stale:state.stale,save,reload,failed:failure});
  }
  function paint(){
    if(!active())return;
    verifying?.abort();
    const n=tasks().filter(t=>t.owner==='helper'&&forMeal(t)).length;
    const views:[Tab,string][]=[];
    if(editing)views.push(['overview',w('切配分工','Assignments','Розподіл')]);
    views.push(['helper',w('帮厨单','Helper list','Помічнику')+(editing&&!state?'':' · '+n)],
      ['all',w('全部备料','All ingredients','Усі продукти')]);
    replace(tabs,...views.map(([tab,label])=>button(label,()=>{controls.tab=tab;paint()},'kp-tab',
      {'aria-pressed':String(tab===controls.tab),'data-kp-view':tab})));
    o.original(controls.tab==='all');
    replace(panel);panel.hidden=controls.tab==='all';
    if(panel.hidden)return;
    if(editing&&!state){
      panel.append(h('p',{role:'status',class:'kp-muted'},loadIssue||w('读取分工…','Loading assignments…','Завантаження завдань…')));
      if(loadIssue)panel.append(button(w('重试','Retry','Повторити'),()=>void load()));
      return;
    }
    if(state?.stale)panel.append(h('p',{class:'kp-warn',role:'alert'},w('菜单或食材已更新。旧分工已停用，重新安排时请确认。','Menu or ingredients changed. Confirm when replacing old tasks.','Меню або продукти змінилися. Підтвердьте заміну старих завдань.')));
    if(editing&&state&&(notice||n>0))panel.append(h('div',{class:'kp-between kp-feedback'},
      h('span',{role:'status'},notice||w('此处显示已保存的分工，访客看到上次发布的版本。','Saved assignments. Guests see the last publication.','Тут збережені завдання. Гості бачать останню публікацію.')),
      h('a',{href:planHref('admin','publish',planId),'data-kp-publish':''},w('核对并发布','Review and publish','Перевірити й опублікувати'))));
    if(cutIssue&&controls.tab==='overview')panel.append(h('p',{role:'alert',class:'kp-warn'},cutIssue));
    if(controls.tab==='helper')renderSheet(controls.uk?'uk':l);
    else renderOverview();
  }
  function renderOverview(){
    const byRow=saved();
    const options=rows.map(row=>{
      const task=byRow.get(prepAddress(row.address));
      return {row,task,owner:task?.owner??row.suggestion.owner,tag:row.suggestion.classification};
    });
    if(!rows.length){
      panel.append(h('p',{class:'kp-muted'},w('这餐没有可分派的食材。请检查全部备料。','No items to assign. Check all ingredients.','Немає продуктів для розподілу. Перевірте всі продукти.')));
      return;
    }
    const labels:Record<Filter,string>={
      any:w('全部','All','Усі'),helper:w('可交帮厨','For helper','Для помічника'),
      chef:w('主厨','Chef','Шеф-кухар'),ask:w('待核','To check','Уточнити'),saved:w('已安排','Assigned','Призначено')
    };
    const order:Filter[]=['helper','chef','ask','any','saved'];
    const filters=h('div',{class:'kp-filters',role:'group','aria-label':w('按分工筛选','Filter by assignment','За виконавцем')});
    const list=h('div',{class:'kp-list'});
    const count=h('span',{class:'kp-muted',role:'status','data-kp-count':''});
    const search=h('input',{type:'search',maxlength:120,'aria-label':w('找食材或子类','Search ingredients or subcategories','Пошук продуктів або підкатегорій'),
      placeholder:w('找食材、子类…','Find ingredient, cut…','Продукт або підкатегорія…'),'data-kp-query':''});
    search.value=controls.q;
    const types=selector([['',w('全部大类','All groups','Усі групи')],
      ...kitchenGroups.filter(g=>options.some(x=>x.tag.group?.id===g.id)).map(g=>[g.id,g.name[l]] as const)],
      w('大类','Group','Група'),controls.group,'data-kp-group');
    const sub=selector([],w('子类','Subcategory','Підкатегорія'),'','data-kp-sub');
    const dishes=selector([['',w('所有菜品','All dishes','Усі страви')],...new Map(rows.map(r=>[String(r.address.mealIndex),r.dish]))],
      w('菜品','Dish','Страва'),controls.dish,'data-kp-dish');
    function updateSubs(){
      const subs=kitchenSubcategories.filter(s=>(!controls.group||s.groupId===controls.group)&&options.some(x=>x.tag.subcategory?.id===s.id));
      replace(sub,h('option',{value:''},w('全部子类','All subcategories','Усі підкатегорії')),...subs.map(s=>h('option',{value:s.id},s.name[l])));
      if(!subs.some(s=>s.id===controls.sub))controls.sub='';
      sub.value=controls.sub;
    }
    updateSubs();
    const groupBar=h('div',{class:'kp-tools'},types,sub,dishes);
    const refine=button(w('筛选','Filters','Фільтри'),()=>{
      controls.refine=!controls.refine;showFilters();
    },'kp-secondary',{'data-kp-refine':''});
    function showFilters(){
      groupBar.hidden=!controls.refine;
      refine.setAttribute('aria-expanded',String(!!controls.refine));
    }
    showFilters();
    const reset=()=>{
      controls.q=search.value='';controls.dish=dishes.value='';controls.group=types.value='';controls.sub='';
      controls.filter='any';updateSubs();update();
    };
    const clear=button(w('清除筛选','Clear filters','Скинути фільтри'),reset,'kp-link');
    function card(row:CutRow,task:PrepTask|undefined,owner:PrepOwner){
      const {cut,recipeCut,classification:tag,later,needsForm}=row.suggestion;
      const ref=prepAddress(row.address);
      const role=task?.owner==='helper'?w('已交帮厨','Assigned to helper','Доручено помічнику'):
        task?labels[owner]+' · '+labels.saved:owner==='helper'?w('候选','Suggested','Пропозиція'):labels[owner];
      const shouldCheck=owner==='ask'||(!task&&needsForm);
      const message=row.suggestion.identityPending?w('原方没有说明用哪种食材，请先核对。','Check which ingredient the recipe calls for.','Уточніть, який саме продукт потрібний за рецептом.'):
        later?w('需核对下锅前后的切法。','Check whether to cut before or after cooking.','Уточніть, коли нарізати, до чи після приготування.'):
        tag.question?.[l]??(shouldCheck?w('请主厨核对原方和切法。','Verify the recipe and cut with the chef.','Уточніть рецепт і спосіб підготовки в шеф-кухаря.'):'');
      const action=task?.owner==='helper'?[assignedAmount(task,l),prepInstruction(task,l),recordValue(task.timing,l)].filter(Boolean).join(' · '):
        recipeCut?w('菜谱切法','Recipe cut','Нарізання за рецептом')+' · '+recipeCutText(recipeCut,l):
        !task&&cut?word(l,'建议','Suggested','Пропозиція')+' · '+actionText(cut,l):'';
      const sources=[row.original,row.note].filter(Boolean).join(' · ');
      const receipt=receipts.get(ref), latest=receipt?.cut;
      const use:HTMLButtonElement|null=latest&&!receipt.checkedOnly&&!latest.stage&&!task&&row.suggestion.eligible&&row.suggestion.allowed.includes(latest.action)
        ?button(w('用新切法安排','Assign with new cut','Доручити з новим способом'),()=>void useRecipeCut(row,receipt,use!),
          'kp-secondary',{'data-kp-use-cut':ref}):null;
      const tagLabel=[row.group,row.sub].filter(Boolean).join(' › ')||w('类别待核','Group to check','Уточнити групу');
      return h('article',{class:'kp-item','data-kp-row':ref,'data-owner':owner},
        h('div',{class:'kp-id'},
          h('div',{class:'kp-name'},safe(row.name,l),h('span',{class:'kp-badge'},role)),
          h('span',{class:'kp-muted'},tagLabel)),
        h('div',{class:'kp-work'},
          action?h('strong',{class:'kp-action'},action):null,
          receipt?h('p',{class:'kp-receipt',role:'status'},
            (receipt.saved?w('已存入菜谱','Saved to recipe','Збережено в рецепті'):w('菜谱','Recipe','Рецепт'))+
            w('第 '+receipt.version+' 版',' v'+receipt.version,' v'+receipt.version)+' · '+
            (latest?recipeCutText(latest,l):w('已清除切法','Cut cleared','Спосіб видалено'))):null,
          h('p',{class:'kp-muted'},safe(row.reference,l)),
          shouldCheck&&message?h('p',{class:'kp-ask'},message):null,
          sources?h('details',{class:'kp-detail'},h('summary',{},w('原方处理','Original preparation','Підготовка за рецептом')),safe(sources,l)):null),
        h('div',{class:'kp-row-actions'},
          row.recipe?button(w('切法','Cut','Нарізання'),()=>recipeEditor(row),'kp-secondary',
            {'data-kp-recipe-cut':ref,'aria-label':row.name+' · '+w('菜谱切法','Recipe cut','Нарізання за рецептом')}):null,
          use??button(task?w('调整','Edit','Змінити'):w('安排','Assign','Доручити'),()=>edit(row,task),'kp-secondary',{'data-kp-edit':ref})));
    }
    function update(){
      const hits=options.filter(({row,tag})=>
        (!controls.group||tag.group?.id===controls.group)&&(!controls.sub||tag.subcategory?.id===controls.sub)&&
        (!controls.dish||String(row.address.mealIndex)===controls.dish)&&(!controls.q.trim()||matchesKitchenIngredient(tag,controls.q.trim())));
      const inTab=({owner,task}:typeof options[number],key:Filter)=>key==='any'||(key==='saved'?!!task:owner===key);
      const shown=hits.filter(x=>inTab(x,controls.filter));
      replace(filters,...order.map(f=>{
        const n=hits.filter(x=>inTab(x,f)).length;
        return button(labels[f]+' '+n,()=>{controls.filter=f;update();filters.querySelector<HTMLElement>('[data-kp-filter="'+f+'"]')?.focus()},
          'kp-filter',{'aria-pressed':String(controls.filter===f),'data-kp-filter':f});
      }));
      count.textContent=w('显示 ','Showing ','Показано ')+shown.length+' / '+rows.length;
      clear.hidden=!(controls.group||controls.dish||controls.sub||controls.q);
      replace(list);
      let dishIndex=-1;
      for(const {row,task,owner} of shown){
        if(dishIndex!==row.address.mealIndex){
          dishIndex=row.address.mealIndex;
          list.append(h('h3',{class:'kp-dish'},safe(row.dish,l)));
        }
        list.append(card(row,task,owner));
      }
      if(!shown.length){
        list.append(h('p',{class:'kp-muted'},w('这个分组里没有符合条件的食材。','No matching items in this group.','У цій групі немає відповідних продуктів.')));
        if(hits.length&&controls.filter!=='any')list.append(button(w('查看全部匹配项','View matches in all groups','Показати всі збіги'),()=>{controls.filter='any';update()}));
      }
    }
    search.oninput=()=>{controls.q=search.value;update()};
    types.onchange=()=>{controls.group=types.value;controls.sub='';updateSubs();update()};
    sub.onchange=()=>{controls.sub=sub.value;update()};
    dishes.onchange=()=>{controls.dish=dishes.value;update()};
    panel.append(filters,h('div',{class:'kp-search'},search,refine,clear,count),groupBar,list,
      h('p',{class:'kp-muted'},w('葱姜蒜和调味由主厨负责。保存切法后，另点「安排」交给帮厨。',
        'The chef handles aromatics and seasonings. Use Assign to give the helper a task.',
        'Ароматичні овочі й приправи готує шеф-кухар. Натисніть «Доручити», щоб передати завдання помічнику.')));
    update();
  }

  function renderSheet(sheetLang:Lang){
    const l=sheetLang;
    const w=(zh:string,en:string,uk:string)=>word(l,zh,en,uk);
    const dayTitle=date+' · '+mealText(mealType,l);
    const items=prepHandoff(p,planId,tasks(),date,mealType,l);
    const blocked=items.some(r=>r.incomplete);
    const sheet=h('section',{class:'kp-sheet','data-kp-sheet':'',lang:l});
    const progress=h('span',{role:'status',class:'kp-progress'});
    const checks:HTMLInputElement[]=[];
    const update=()=>{progress.textContent=w('已备 ','Done ','Готово ')+checks.filter(c=>c.checked).length+' / '+items.length};
    const title=h('h2',{},dayTitle);
    if(o.lang!=='uk'&&items.length)panel.append(h('div',{class:'kp-no-print kp-sheet-toggle'},
      button(controls.uk?(o.lang==='zh'?'中文':'English'):'Українською',()=>{
        controls.uk=!controls.uk;paint();root.querySelector<HTMLElement>('[data-kp-uk]')?.focus();
      },'kp-secondary',{'data-kp-uk':'',lang:controls.uk?o.lang:'uk'})));
    panel.append(sheet);
    sheet.append(h('div',{class:'kp-between'},title,progress));
    if(!items.length){
      sheet.append(h('p',{class:'kp-muted'},editing?
        w('本餐尚未分派帮厨任务。请在切配分工里安排菜、肉的处理。','Nothing assigned. Choose vegetables and meat in Assignments.','Завдань ще немає. Призначте підготовку овочів і м’яса в розділі «Розподіл».'):
        w('本餐暂无已发布的帮厨任务，请向主厨确认。','No helper tasks published for this meal. Check with the chef.','Завдань на цей прийом їжі не опубліковано. Уточніть у шеф-кухаря.')));
      return;
    }
    sheet.append(h('p',{class:'kp-guidance'},handoffText(l)));
    if(blocked)sheet.append(h('p',{class:'kp-warn',role:'alert'},w('请核对菜名、食材译名或名称中夹带的用量。换语言或请主厨确认后再交接。','Check names, translations or amounts in a name. Switch language or ask the chef before handoff.','Перевірте назви, переклади й кількість у назві. Змініть мову або зверніться до шеф-кухаря.')));
    for(const item of items){
      if(item.incomplete){
        sheet.append(h('p',{class:'kp-warn'},safe(item.dish,l),' · ',safe(item.name,l),' · ',w('请先核对','Check first','Спершу уточніть')));
        continue;
      }
      const check=helperCheck((editing?'preview|':'published|')+item.key,item.text,update);
      checks.push(check);
      // Keep the dimension and its unit together on narrow kitchen screens and paper.
      const measureAt=item.task.sizeMm ? item.instruction.lastIndexOf(' · ') : -1;
      const instruction=measureAt<0 ? [item.instruction] : [item.instruction.slice(0,measureAt+3),
        h('span',{class:'kp-measure'},item.instruction.slice(measureAt+3))];
      sheet.append(h('label',{class:'kp-task','data-helper-row':prepAddress(item.task)},check,
        h('span',{class:'kp-task-content'},h('span',{class:'kp-muted'},item.time,' · ',item.dish),
          h('strong',{class:'kp-name'},item.name,' ',h('span',{class:'kp-amount'},item.amount)),
          h('span',{class:'kp-action'},...instruction))));
    }
    update();
    sheet.append(h('p',{class:'kp-muted kp-no-print'},w('勾选只在这台设备上保留 7 天。','Check marks stay on this device for 7 days.','Позначки зберігаються на цьому пристрої 7 днів.')));
    if(!blocked){
      const status=h('span',{role:'status',class:'kp-muted'});
      const copy=button(w('复制帮厨单','Copy list','Копіювати список'),async()=>{
        try{
          await navigator.clipboard.writeText([dayTitle,...items.map((item,i)=>(i+1)+'. '+item.text)].join('\n'));
          status.textContent=w('已复制','Copied','Скопійовано');
        }catch{status.textContent=w('无法复制，请手动选取文字。','Select the text to copy it manually.','Виділіть текст і скопіюйте вручну.')}
      },'kp-primary',{'data-kp-copy':''});
      sheet.append(h('div',{class:'kp-filters kp-no-print'},copy,button(w('打印','Print','Друк'),()=>window.print()),status));
    }
  }
  if(editing)void load();else paint();
  return dispose;
}
