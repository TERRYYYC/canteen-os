import { prepAddress, type RecipeCut } from '@canteenos/core';
import { getKnowledgeApi, KnowledgeError, type IngredientRevision } from '../api/knowledge';
import { readRecipeCuts, sameCut, writeRecipeCuts, type CutSheet } from '../api/recipe-cuts';
import { h, replace } from '../dom';
import { pick, type Lang } from '../i18n';
import { planHref } from '../plan-selection';
import { registerAuxiliaryEdits } from '../view-models/reload-safety';
import { recipeCutPicker } from './recipe-cut-picker';
import { recipeCutText } from './prep-handoff';
import { markContent } from './content-language';
import { type CutRow, guardPrepDraft, selector } from './prep-task-editor';
import { word } from './record-display';

interface Options {
  selected:CutRow;
  rows:CutRow[];
  lang:Lang;
  planId:string;
  live:()=>boolean;
  loaded:(sheet:CutSheet)=>void;
  saved:(version:number,changes:ReadonlyMap<string,RecipeCut|undefined>)=>void;
}
let serial=0;

/** The meal is only a point of entry. Open the current recipe on demand and write one revision per dish. */
export function editRecipeCuts(parent:HTMLElement,opts:Options) {
  const {selected,lang,planId}=opts,ref=selected.recipe!;
  const w=(zh:string,en:string,uk:string)=>word(lang,zh,en,uk);
  const api=getKnowledgeApi(),abort=new AbortController();
  const title=h('h2',{id:'kp-rc-title'},w('菜谱切法','Recipe cuts','Нарізання за рецептом'));
  const cancel=h('button',{type:'button',class:'kp-secondary','data-recipe-cut-cancel':''},w('取消','Cancel','Скасувати'));
  const save=h('button',{type:'button',class:'kp-primary','data-recipe-cut-save':'',disabled:true},
    w('保存到菜谱','Save to recipe','Зберегти в рецепті'));
  const body=h('div',{class:'kp-fields',role:'status'},w('读取菜谱…','Loading recipe…','Завантаження рецепта…'));
  const warning=h('div',{class:'kp-warn',hidden:true,role:'alert'});
  const dialog=h('dialog',{class:'kp-edit kp-rc','aria-labelledby':'kp-rc-title','data-recipe-cut-editor':''},
    h('div',{class:'kp-fields'},h('div',{class:'kp-between'},title,cancel),
      h('strong',{class:'kp-rc-name'},selected.dish),body,warning,save));
  parent.append(dialog);
  let busy=false,invalid=false,disposed=false,locked=false,generation=0;
  const changes=new Map<string,RecipeCut|undefined>();
  const live=()=>!disposed && dialog.isConnected && opts.live();
  const dirty=()=>changes.size>0||invalid;
  const guard=registerAuxiliaryEdits({ownerId:'recipe-cut-'+(++serial),
    identity:{kind:'prep-task',id:'recipe-cut-'+prepAddress(selected.address)},operationTracking:'tickets',
    read:()=>({dirty:dirty(),generation,phase:busy?'busy':'idle'})});
  const navigation=guardPrepDraft(dirty,()=>busy,w('放弃未保存的切法？','Discard unsaved cuts?','Скасувати незбережені зміни?'));
  const close=()=>{
    if(disposed)return;
    disposed=true;abort.abort();changes.clear();invalid=false;generation++;
    navigation.dispose();
    if(dialog.open)dialog.close();
    dialog.remove();guard.dispose();
  };
  const discard=()=>{if(navigation.canLeave())close()};
  cancel.addEventListener('click',discard);
  dialog.addEventListener('cancel',e=>{e.preventDefault();discard()});

  function problem(error:unknown,writing:boolean){
    const conflict=error instanceof KnowledgeError&&[404,409,412,428].includes(error.status);
    const uncertain=writing&&(!(error instanceof KnowledgeError)||error.uncertain);
    const message=conflict ? w('菜谱或食材已更新，请打开当前菜谱核对。','Recipe or ingredient changed. Check the current recipe.',
      'Рецепт або продукт змінено. Перевірте поточний рецепт.') :
      uncertain ? w('保存结果未确认。请先查看菜谱。','Save status unknown. Check the recipe first.',
        'Збереження не підтверджено. Спочатку перевірте рецепт.') :
        w('暂时无法编辑切法。请重新打开菜谱。','Cannot edit cuts now. Reopen the recipe.',
          'Зараз неможливо змінити нарізання. Відкрийте рецепт знову.');
    warning.hidden=false;
    // Login belongs to this tab only. Compare in place, and ask before leaving a draft.
    const link=h('a',{href:planHref('admin','knowledge/'+ref.id,planId),'data-recipe-cut-open':''},
      w('打开菜谱','Open recipe','Відкрити рецепт'));
    link.addEventListener('click',event=>{
      event.preventDefault();
      if(!navigation.canLeave())return;
      close();window.location.hash=planHref('admin','knowledge/'+ref.id,planId);
    });
    replace(warning,message,' ',link);
    locked=true;save.disabled=true;
    if(!writing)body.hidden=save.hidden=true;
  }

  function show(sheet:CutSheet){
    body.removeAttribute('role');
    const version=sheet.detail.version;
    const same=version===ref.version;
    const hint=h('p',{class:'kp-muted'},same ?
      w('只改菜谱。本餐另行安排。','Updates the recipe only. Assign this meal separately.',
        'Змінюється лише рецепт. Доручення на цей прийом їжі задаються окремо.') :
      w('编辑第 '+version+' 版。本餐仍用第 '+ref.version+' 版。',
        'Editing version '+version+'. This meal stays on version '+ref.version+'.',
        'Редагується версія '+version+'. Для цієї страви лишається версія '+ref.version+'.'));
    const siblings=opts.rows.filter(r=>r.address.mealIndex===selected.address.mealIndex&&r.recipe?.id===ref.id&&
      sheet.rows.has(r.recipe.rowId));
    const entries=new Map(siblings.map(r=>[prepAddress(r.address),r]));
    const changedLines=(format:(id:string)=>string)=>siblings.flatMap((row,i)=>{
      const id=row.recipe!.rowId;
      if(!changes.has(id))return [];
      return [h('p',{},(i+1)+'. ',markContent(h('strong',{},row.name),row.name,lang),' · ',format(id))];
    });
    const first=prepAddress(selected.address);
    if(!entries.has(first))return problem(new KnowledgeError('Row changed',409),false);
    opts.loaded(sheet);
    const choose=selector([],w('食材','Ingredient','Продукт'),first,'data-recipe-cut-row');
    const checked=new Set<string>();
    const slot=h('div',{class:'kp-fields'});
    const current=(id:string)=>changes.has(id)?changes.get(id):sheet.rows.get(id)?.prepCut??undefined;
    const labels=()=>{
      const value=choose.value||first;
      replace(choose,...siblings.map((r,i)=>{
        const id=r.recipe!.rowId,cut=current(id);
        const duplicate=siblings.some(s=>s!==r&&s.name===r.name);
        return h('option',{value:prepAddress(r.address)},(changes.has(id)?'• ':cut?'✓ ':'')+
          (duplicate?(i+1)+'. ':'')+r.name);
      }));
      choose.value=value;
    };
    function edit(){
      const row=entries.get(choose.value)!;
      const id=row.recipe!.rowId,initial=current(id);
      const source=[row.original,row.note].filter(Boolean).join(' · ');
      if(sheet.review.has(id)&&!checked.has(id)){
        const entry=sheet.rows.get(id)!;
        const role=entry.role==='main'?w('主料','Main ingredient','Основний продукт'):w('调味料','Seasoning','Приправа');
        const standard=h('p',{role:'status'});
        const check=h('button',{type:'button',class:'kp-secondary','data-recipe-cut-check':''},
          w('确认是同一食材，编辑新版','Same ingredient, edit current recipe','Це той самий продукт. Змінити поточний рецепт'));
        if(entry.ingredientId){
          const bound=entry.ingredientId;
          check.disabled=true;
          standard.textContent=w('读取标准食材…','Checking ingredient…','Перевірка продукту…');
          void api.request<IngredientRevision>('/ingredients/'+bound,{signal:abort.signal}).then(({data})=>{
            if(!live()||!check.isConnected||busy||locked)return;
            const name=pick(data?.ingredient?.name,lang);
            if(data?.id!==bound||!name||!Number.isSafeInteger(data.version)||data.version<1)throw new Error('ingredient changed');
            replace(standard,w('标准食材','Catalog ingredient','Продукт у каталозі'),' · ',markContent(h('b',{},name),name,lang));
            check.disabled=false;
          }).catch(()=>{
            if(live())standard.textContent=w('无法核对标准食材。请重开菜谱。','Cannot verify the ingredient. Reopen the recipe.',
              'Не вдалося перевірити продукт. Відкрийте рецепт знову.');
          });
        }
        check.addEventListener('click',()=>{
          if(!live()||locked||busy||choose.value!==prepAddress(row.address))return;
          checked.add(id);edit();slot.querySelector<HTMLElement>('[data-cut-action]')?.focus();
        });
        replace(slot,h('div',{class:'kp-source'},markContent(h('strong',{},row.name),row.name,lang),' · ',role,entry.ingredientId?standard:null,
          h('p',{},w('新版补了分类。核对后可改菜谱，不带入旧餐。',
            'This classification is new. Edits stay with the recipe, separate from this meal.',
            'Нову категорію додано пізніше. Зміни стосуються лише рецепта, не цього прийому їжі.')),
          source?markContent(h('p',{},source),source,lang):null),check);
        return;
      }
      const picker=recipeCutPicker({lang,initial,onChange:(cut,valid)=>{
        if(!live()||locked||busy)return;
        generation++;invalid=!valid;
        if(valid){
          if(sameCut(sheet.rows.get(id)?.prepCut,cut))changes.delete(id);
          else changes.set(id,cut);
          labels();
        }
        choose.disabled=invalid;
        save.disabled=invalid||!changes.size;
      }});
      const original=source?h('details',{class:'kp-detail'},h('summary',{},
        w('原方处理','Original preparation','Підготовка за рецептом')),markContent(h('span',{},source),source,lang)):null;
      const earlier=row.suggestion.recipeCut;
      replace(slot,original, !same&&earlier&&!sameCut(earlier,initial)?
        h('p',{class:'kp-muted'},w('本餐','This meal','Цей прийом їжі'),' · ',recipeCutText(earlier,lang)):null,picker);
    }
    labels();choose.addEventListener('change',edit);
    replace(body,choose,slot,hint);edit();choose.focus();
    save.addEventListener('click',async()=>{
      if(!live()||invalid||!changes.size||busy||locked)return;
      const ticket=guard.beginOperation('write');
      busy=true;generation++;
      for(const el of dialog.querySelectorAll<HTMLButtonElement|HTMLInputElement|HTMLSelectElement>('button,input,select'))el.disabled=true;
      try{
        const snapshot=new Map(changes);
        const saved=await writeRecipeCuts(api,sheet,snapshot,checked);
        busy=false;guard.settleOperation(ticket,'completed');
        if(!live()){guard.dispose();return}
        close();
        opts.saved(saved.version,snapshot);
      }catch(err){
        busy=false;guard.settleOperation(ticket,'failed');
        if(!live()){guard.dispose();return}
        cancel.disabled=false;
        // The write must not be replayed on a stale ETag. Keep every proposed
        // value readable while the chef compares it with the current revision.
        const compare=h('button',{type:'button',class:'kp-secondary','data-recipe-cut-compare':''},
          w('核对最新版','Compare with latest','Порівняти з поточною версією'));
        const latest=h('section',{'data-recipe-cut-current':'',class:'kp-fields',role:'status',hidden:true});
        compare.addEventListener('click',async()=>{
          if(!live()||compare.disabled)return;
          compare.disabled=true;
          const fresh=await readRecipeCuts(api,ref,abort.signal).catch(()=>null);
          if(!live())return;
          latest.hidden=false;compare.disabled=false;
          if(!fresh){
            replace(latest,w('无法核对这行食材，请查看菜谱。','Cannot verify this row. Check the recipe.',
              'Не вдалося перевірити цей продукт. Перегляньте рецепт.'));
            return;
          }
          const v=fresh.detail.version;
          replace(latest,h('strong',{},w('当前菜谱第 '+v+' 版','Current recipe v'+v,'Поточний рецепт v'+v)),
            ...changedLines(id=>{
              if(!fresh.rows.has(id))return w('食材已变','Ingredient changed','Продукт змінено');
              const value=fresh.rows.get(id)?.prepCut;
              return value?recipeCutText(value,lang):w('未指定','No cut','Не вказано');
            }));
        });
        replace(body,h('section',{'data-recipe-cut-draft':'',class:'kp-fields'},
          h('strong',{},w('本次草稿','Your draft','Ваші зміни')),
          ...changedLines(id=>{
            const cut=changes.get(id);
            return cut?recipeCutText(cut,lang):w('清除切法','Clear cut','Прибрати спосіб');
          })),compare,latest);
        save.hidden=true;
        problem(err,true);
      }
    });
  }

  dialog.showModal();
  void readRecipeCuts(api,ref,abort.signal).then(sheet=>{if(live())show(sheet)}).catch(err=>{if(live())problem(err,false)});
  return close;
}
