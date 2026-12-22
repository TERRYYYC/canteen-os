import { prepNumber } from './prep-number';
import type { RecipeCutRef } from '../api/recipe-cuts';
import { type kitchenCandidate, prepAddress, prepUnits, prepTimings, prepActionHasSize, isPrepTask,
  type PrepTask, type PrepOwner, type PrepAction, type PrepTiming, type PrepUnit, type PrepForm } from '@canteenos/core';
import { h } from '../dom';
import type { Lang } from '../i18n';
import { word, recordValue } from './record-display';
import { unitName } from './quantity-text';
import { actionText, formText, sizeLabel, handoffText } from './prep-handoff';
import { registerAuxiliaryEdits } from '../view-models/reload-safety';
import { beforeRouteChange, parseHash } from '../router';

/** A hash-only Back never fires beforeunload. Run before the router can unmount a dirty dialog. */
export function guardPrepDraft(dirty:()=>boolean,busy:()=>boolean,question:string) {
  const canLeave=()=>!busy()&&(!dirty()||window.confirm(question));
  const beforeUnload=(e:BeforeUnloadEvent)=>{if(dirty()||busy()){e.preventDefault();e.returnValue=''}};
  const unguard=beforeRouteChange(e=>{
    if(!dirty()&&!busy())return true;
    const previous=new URL(e.oldURL),next=parseHash(new URL(e.newURL).hash);
    if(previous.origin!==window.location.origin||parseHash(previous.hash)?.page!=='prep'||
      (next?.page==='admin'&&next.rest.startsWith('t/'))||canLeave())return true;
    // Back has already moved. Restore only the public prep route without another hashchange.
    window.history.pushState(null,'',previous.hash);
    return false;
  });
  window.addEventListener('beforeunload',beforeUnload);
  return {canLeave,dispose(){
    window.removeEventListener('beforeunload',beforeUnload);
    unguard();
  }};
}

export interface CutRow {
  recipe?:RecipeCutRef;
  address: Pick<PrepTask,'mealIndex'|'componentIndex'|'dishRef'|'ingredientRef'>;
  dish:string;
  name:string;
  group:string;
  sub:string;
  reference:string;
  original:string;
  note:string;
  suggestion:ReturnType<typeof kitchenCandidate>;
  timing?:PrepTiming;
}
type Decision = PrepOwner | 'reset';
interface DialogOptions {
  row:CutRow;
  lang:Lang;
  existing?:PrepTask;
  stale:boolean;
  save:(task:PrepTask|null)=>Promise<void>;
  reload:()=>void;
  failed:(err:unknown)=>{text:string;locked:boolean};
}
export function selector(pairs:readonly (readonly [string,string])[],label:string,value:string,attr:string) {
  const el=h('select',{'aria-label':label,[attr]:''},...pairs.map(([id,text])=>h('option',{value:id},text)));
  el.value=value;return el;
}
const field=(label:string,el:HTMLElement)=>h('label',{class:'kp-field'},h('span',{},label),el);
let nextDialog=0;

/** One edit is explicit. Closing or discarding it never writes the suggestion as an assignment. */
export function editCut(parent:HTMLElement, opts:DialogOptions):()=>void {
  const {row,existing,lang,stale}=opts;
  const w=(zh:string,en:string,uk:string)=>word(lang,zh,en,uk);
  const {eligible,cut,needsForm,classification}=row.suggestion;
  const heading=h('h2',{id:'kp-edit-title'},row.name);
  const close=h('button',{type:'button',class:'kp-secondary'},w('取消','Cancel','Скасувати'));
  const dialog=h('dialog',{class:'kp-edit','aria-labelledby':'kp-edit-title','data-cut-dialog':''});
  const owners:[Decision,string][]=[
    ['chef',w('主厨负责','Chef','Шеф-кухар')],
    ['ask',w('先问主厨','Ask the chef','Уточнити в шеф-кухаря')],
  ];
  if(eligible)owners.unshift(['helper',w('帮厨切配','Helper prep','Підготовка помічником')]);
  if(existing)owners.push(['reset',w('撤销安排，恢复建议','Remove assignment','Скасувати призначення')]);
  const owner=selector(owners,w('分给谁','Assign to','Виконавець'),
    existing?.owner??(eligible?'helper':row.suggestion.owner),'data-cut-owner');
  // Let validation see the whole paste. maxlength can silently truncate a number before submit.
  const amount=h('input',{inputmode:'decimal',autocomplete:'off','data-cut-value':'',
    placeholder:w('填写本餐量','Enter amount','Укажіть кількість')});
  amount.value=existing?.quantity?String(existing.quantity.value):'';
  const unit=selector(prepUnits.map(x=>[x,unitName(x,lang)]),w('单位','Unit','Одиниця'),existing?.quantity?.unit??'g','data-cut-unit');
  const action=selector([['',w('请选择切法','Choose a cut','Виберіть спосіб')],...row.suggestion.allowed.map(a=>[a,actionText(a,lang)] as const)],
    w('切配动作','Prep action','Як підготувати'),existing?.action??cut??'','data-cut-action');
  const timing=selector([['',w('选择时机','Choose when','Виберіть час')],...prepTimings.map(t=>[t,recordValue(t,lang)!] as const)],
    w('什么时候备','When','Коли підготувати'),existing?.timing??row.timing??'','data-cut-timing');
  const form=selector([['',w('确认鲜干','Check mushroom form','Уточніть вид грибів')],
    ['fresh',formText('fresh',lang)],['dried',formText('dried',lang)]],
    w('食材状态','Ingredient form','Стан продукту'),existing?.form??'','data-cut-form');
  const size=h('input',{inputmode:'decimal',autocomplete:'off','data-cut-size':'',
    placeholder:w('如有要求请填','If specified','За потреби')});
  // Never merge a chef's per-meal choice with the size of a different default.
  const initialSize=existing?.owner==='helper' ? existing.sizeMm : cut ? row.suggestion.recipeCut?.sizeMm : undefined;
  size.value=initialSize ? String(initialSize).replace('.',lang==='uk'?',':'.') : '';
  action.addEventListener('change',()=>{size.value='';sync()});
  const sizeWrap=field('',size);
  const controls=h('div',{class:'kp-fields'},
    h('div',{class:'kp-pair'},field(w('本餐量','Amount for this meal','На цей прийом їжі'),amount),field(w('单位','Unit','Одиниця'),unit)),
    needsForm ? field(w('食材状态','Ingredient form','Стан продукту'),form) : null,
    field(w('交接前的动作','Action before handoff','Що зробити до передачі'),action),
    sizeWrap,field(w('什么时候备','When to prepare','Коли підготувати'),timing),
    h('p',{class:'kp-guidance'},handoffText(lang)));
  const save=h('button',{type:'submit',class:'kp-primary','data-cut-save':''},w('保存本项','Save task','Зберегти завдання'));
  const error=h('p',{class:'kp-warn',role:'alert',hidden:true});
  const review=h('button',{type:'button',class:'kp-secondary',hidden:true},w('重读已存分工','Reload saved tasks','Оновити завдання'));
  const replaceStale=h('input',{type:'checkbox','data-reset-stale':''});
  const editor=h('form',{novalidate:true},
    h('div',{class:'kp-between'},heading,close),
    h('p',{class:'kp-muted'},[row.dish,row.group,row.sub].filter(Boolean).join(' · ')),
    h('div',{class:'kp-source'},row.reference,row.original?h('p',{},row.original):null,row.note?h('p',{},row.note):null),
    classification.question?h('p',{class:'kp-warn'},classification.question[lang]):null,
    field(w('分给谁','Assign to','Виконавець'),owner),controls,
    stale?h('label',{class:'kp-reset'},replaceStale,w('我已核对新版菜单，同意替换整份计划的过期分工。','Replace all outdated tasks for this plan with this new assignment.','Замінити всі застарілі завдання цього плану новим призначенням.')):null,
    h('p',{class:'kp-muted'},w('只改这一餐的分工。保存后需另行发布，访客才能看到。','Applies only to this meal. Publish separately for guests.','Лише для цього прийому їжі. Для гостей потрібно опублікувати окремо.')),
    error,review,save);
  dialog.append(editor);parent.append(dialog);
  let generation=0,busy=false,dirty=false,disposed=false;
  const guard=registerAuxiliaryEdits({ownerId:'cut-edit-'+(++nextDialog),
    identity:{kind:'prep-task',id:prepAddress(row.address)},operationTracking:'tickets',
    read:()=>({dirty,generation,phase:busy?'busy':'idle'})});
  function sync() {
    controls.hidden=owner.value!=='helper';
    sizeWrap.hidden=!action.value||!prepActionHasSize(action.value as PrepAction);
    sizeWrap.firstElementChild!.textContent=sizeLabel(action.value as PrepAction,lang)+w('（毫米，可选）',' (mm, optional)',' (мм, за потреби)');
  }
  const warn=(msg:string,el?:HTMLElement)=>{error.textContent=msg;error.hidden=false;el?.focus()};
  const dirtyChange=()=>{dirty=true;generation++;sync()};
  editor.addEventListener('input',dirtyChange);
  editor.addEventListener('change',dirtyChange);
  const navigation=guardPrepDraft(()=>dirty,()=>busy,w('放弃本次修改？','Discard these changes?','Скасувати зміни?'));
  const dismiss=()=>{
    if(disposed)return;
    disposed=true;dirty=false;generation++;guard.dispose();
    navigation.dispose();
    if(dialog.open)dialog.close();dialog.remove();
  };
  const cancel=()=>{if(navigation.canLeave())dismiss()};
  close.onclick=cancel;
  dialog.addEventListener('cancel',e=>{e.preventDefault();cancel()});
  review.onclick=()=>{if(!busy){dismiss();opts.reload()}};
  const clarifyComma=(el:HTMLInputElement)=>{
    const text=el.value.trim(),whole=text.replace(',',''),decimal=text.replace(',','.');
    if(el===size&&Number(whole)>1000)return warn(w(
      '尺寸最大为 1000 毫米。如需输入小数，请写成 '+decimal+'。',
      'The maximum size is 1000 mm. If you meant a decimal, enter '+decimal+'.',
      'Максимальний розмір — 1000 мм. Якщо це десятковий дріб, введіть '+decimal+'.'),el);
    warn(w(
      '逗号有两种读法。请确认后输入 '+whole+' 或 '+decimal+'。',
      'The comma is ambiguous. Enter '+whole+' or '+decimal+'.',
      'Кома має два можливі значення. Введіть '+whole+' або '+decimal+'.'),el);
  };
  editor.onsubmit=async e=>{
    e.preventDefault();if(busy||disposed)return;
    const helper=owner.value==='helper';
    let task:PrepTask|null=owner.value==='reset'?null:{...row.address,owner:owner.value as PrepOwner};
    if(helper&&task){
      const value=prepNumber(amount.value,lang);
      if(value==='ambiguous')return clarifyComma(amount);
      if(!Number.isFinite(value)||value<=0||value>1000000)return warn(w(
        '本餐量须为 0.001 至 1000000，最多三位小数。',
        'Enter an amount from 0.001 to 1000000 with up to three decimal places.',
        'Укажіть кількість від 0,001 до 1 000 000, до трьох знаків після коми.'),amount);
      if(needsForm&&!form.value)return warn(w('先确认用鲜菇还是干菇。','Choose fresh or dried mushrooms.','Уточніть, свіжі гриби чи сушені.'),form);
      if(!action.value)return warn(w('先选切配动作。','Choose a prep action.','Виберіть спосіб підготовки.'),action);
      if(!timing.value)return warn(w('先选备料时机。','Choose a preparation time.','Виберіть час підготовки.'),timing);
      const sizeMm=!sizeWrap.hidden&&size.value.trim()?prepNumber(size.value,lang):undefined;
      if(sizeMm==='ambiguous')return clarifyComma(size);
      if(sizeMm!==undefined&&(!Number.isFinite(sizeMm)||sizeMm<0.1||sizeMm>1000))return warn(w(
        '尺寸须为 0.1 至 1000 毫米，最多三位小数。',
        'Enter 0.1 to 1000 mm with up to three decimal places.',
        'Укажіть від 0,1 до 1000 мм, до трьох знаків після коми.'),size);
      task={...task,quantity:{unit:unit.value as PrepUnit,value},action:action.value as PrepAction,timing:timing.value as PrepTiming,
        ...(sizeMm!==undefined?{sizeMm}:{}),...(needsForm?{form:form.value as PrepForm}:{})};
    }
    if(task&&!isPrepTask(task))return warn(w('请核对这项分工。','Check this task.','Перевірте завдання.'));
    if(stale&&!replaceStale.checked)return warn(w('请先确认替换旧分工。','Confirm replacement first.','Спочатку підтвердьте заміну.'),replaceStale);
    const ticket=guard.beginOperation('write');
    busy=true;error.hidden=true;generation++;
    for(const el of editor.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>('button,select,input'))el.disabled=true;
    try{
      await opts.save(task);
      busy=false;guard.settleOperation(ticket,'completed');
      if(disposed)guard.dispose();else dismiss();
    }catch(err){
      busy=false;guard.settleOperation(ticket,'failed');
      if(disposed){guard.dispose();return}
      for(const el of editor.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>('button,select,input'))el.disabled=false;
      const failure=opts.failed(err);warn(failure.text);
      review.hidden=!failure.locked;save.disabled=failure.locked;
    }
  };
  sync();dialog.showModal();
  if(!controls.hidden&&!amount.value)amount.focus();else owner.focus();
  return dismiss;
}
