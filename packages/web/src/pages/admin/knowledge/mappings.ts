/**
 * ADR-0013 §6 (05): a new standard-ingredient mapping changes purchasing, so it waits here as a proposal until a chef
 * or admin adopts it. Each group shows the rows it would merge and the lines before and after; groups with a name
 * conflict cannot be picked. Adoption sends exactly the previewed digests; a preview that changed meanwhile answers 409
 * and is read again. An unconfirmed adoption is checked with the same request (same key), never sent anew.
 */
import {h} from '../../../dom';
import type {PageCtx} from '../../../types';
import {createAttempt,getKnowledgeApi,KnowledgeError,type Attempt} from '../../../api/knowledge';
import {contractErrorText} from '../../../admin/kit';
import {button,field,input,words} from './ui';

type Localized=Record<string,string|undefined>;
type Row={subject:{kind:'recipe'|'candidate';recipeId?:string;candidateId?:string};title:Localized;rowId:string;name:Localized;role:string};
export type MappingGroup={key:string;standardName:string;attributes:{category:string;base:string;part?:string;form?:string;variety?:string};nameVariants:string[];dishes:number;rows:Row[];
 mergeEffect:{beforeLines:number;afterLines:number;standardName:string};conflict?:{reason:'name-taken'|'same-name-other-identity';with:string[]};digest:string};
type Preview={groups:MappingGroup[];totals:{groups:number;rows:number;conflicts:number}};
type Receipt={adoptionId:string;created:{ingredientId:string;name:string;key:string;rows:number}[];applied:unknown[];skipped:{rowId:string;reason:string}[]};

const CATEGORY:Record<string,[string,string,string]>={meat:['肉类','meat','м’ясо'],poultry:['禽类','poultry','птиця'],seafood:['水产','seafood','морепродукти'],egg:['蛋','eggs','яйця'],
 dairy:['奶制品','dairy','молочні продукти'],vegetable:['蔬菜','vegetables','овочі'],fruit:['水果','fruit','фрукти'],fungus:['菌菇','mushrooms','гриби'],soy:['豆制品','soy products','соєві продукти'],
 grain:['粮食','grains','зернові'],noodle:['面条','noodles','локшина'],starch:['淀粉','starch','крохмаль'],sauce:['酱料','sauces','соуси'],spice:['香辛料','spices','спеції'],herb:['香草','herbs','зелень'],
 oil:['油','oil','олія'],sugar:['糖','sugar','цукор'],salt:['盐','salt','сіль'],water:['水','water','вода'],stock:['汤底','stock','бульйон'],nut:['坚果','nuts','горіхи'],prepared:['成品','prepared food','готові продукти'],other:['其他','other','інше']};
const title=(value:Localized|undefined,lang:string)=>value?.[lang]||value?.zh||value?.en||value?.uk||'';

export async function renderMappings(root:HTMLElement,ctx:PageCtx,active:()=>boolean):Promise<void>{
 const t=words(ctx.lang),api=getKnowledgeApi();
 const s={preview:undefined as Preview|undefined,error:undefined as unknown,picked:new Set<string>(),operator:'',note:'',filter:'',limit:60,
  attempt:undefined as Attempt|undefined,busy:false,unknown:false,receipt:undefined as Receipt|undefined,notice:''};
 const box=h('div',{class:'kb-mappings','data-testid':'mappings'});
 root.append(h('div',{class:'kb-header'},h('h2',{},t('标准食材映射：待采纳','Standard ingredient mappings to adopt','Зіставлення зі стандартними інгредієнтами: на схвалення')),
  h('a',{class:'kb-link',href:'#/admin/knowledge'},t('返回菜谱库','Back to recipes','Назад до рецептів'))),
  h('p',{class:'kb-muted'},t('AI 只提出建议。勾选后由师傅或管理员整批采纳，采购单才把这些行合成一行；没采纳前各行照旧各自成行。已有的旧采购单不变。',
   'AI only proposes. Purchasing merges these rows into one line only after a chef or admin adopts the selected groups; until then each row stays on its own line. Existing shopping lists do not change.',
   'ШІ лише пропонує. Закупівля об’єднує ці рядки в один лише після того, як кухар або адміністратор схвалить вибрані групи; доти кожен рядок окремий. Наявні списки закупівель не змінюються.')),box);
 const said=(error:unknown)=>{
  if(error instanceof KnowledgeError&&error.status===403)return t('只有师傅或管理员能采纳标准食材映射。','Only a chef or admin can adopt standard ingredient mappings.','Схвалювати зіставлення може лише кухар або адміністратор.');
  return (error instanceof KnowledgeError&&(contractErrorText(error.code,ctx.lang)||error.said(ctx.lang)[0]))||t('操作未完成，选择已保留。','Request failed; your selection is kept.','Запит не виконано; вибір збережено.');
 };
 async function load(){
  try{const {data}=await api.request<Preview>('/kitchen/proposals');if(!active())return;s.preview=data;s.error=undefined;
   for(const key of [...s.picked])if(!data.groups.some(group=>group.key===key&&!group.conflict))s.picked.delete(key);}
  catch(error){if(active())s.error=error;}
  paint();
 }
 async function adopt(){
  if(s.busy)return;
  if(!s.attempt){
   const groups=(s.preview?.groups??[]).filter(group=>s.picked.has(group.key)&&!group.conflict).map(({key,digest})=>({key,digest}));
   if(!groups.length||!s.operator.trim()){s.notice=t('先勾选要采纳的组，并写上操作者。','Pick the groups to adopt and enter who is adopting them.','Виберіть групи для схвалення й укажіть, хто схвалює.');paint();return;}
   s.attempt=createAttempt('/kitchen/adoptions','POST',{groups,operator:s.operator.trim(),...(s.note.trim()?{note:s.note.trim()}:{})});
  }
  s.busy=true;s.notice='';s.error=undefined;paint();
  try{
   const {data}=await api.send<Receipt>(s.attempt);if(!active())return;
   s.receipt=data;s.attempt=undefined;s.unknown=false;s.picked.clear();await load();
  }catch(error){
   if(!active())return;
   s.unknown=error instanceof KnowledgeError&&error.uncertain;
   if(!s.unknown)s.attempt=undefined;
   if(error instanceof KnowledgeError&&(error.code==='PREVIEW_CHANGED'||error.code==='NAME_CONFLICT')){
    s.notice=error.code==='PREVIEW_CHANGED'?t('有建议在预览后变了，已重新读取，请再核对后采纳。','Some proposals changed after the preview. They were read again; check and adopt again.','Деякі пропозиції змінилися після перегляду. Їх прочитано знову; перевірте й схваліть ще раз.')
     :t('有组的标准名与其他标准食材重复，不能直接采纳。','A group’s standard name is already used by another standard ingredient, so it cannot be adopted as is.','Стандартну назву групи вже має інший стандартний інгредієнт, тож її не можна схвалити як є.');
    await load();
   }else s.error=error;
  }finally{s.busy=false;paint();}
 }
 function card(group:MappingGroup):HTMLElement{
  const pick=h('input',{type:'checkbox','aria-label':t(`采纳「${group.standardName}」`,`Adopt “${group.standardName}”`,`Схвалити «${group.standardName}»`)}) as HTMLInputElement;
  pick.checked=s.picked.has(group.key);pick.disabled=!!group.conflict||s.busy||s.unknown;
  pick.addEventListener('change',()=>{if(pick.checked)s.picked.add(group.key);else s.picked.delete(group.key);sync();});
  const a=group.attributes,category=CATEGORY[a.category],label=(zh:string,en:string,uk:string,value?:string)=>value?`${t(zh,en,uk)} ${value}`:'';
  const traits=[category?t(...category):a.category,label('基名','base','основа',a.base),label('部位','part','частина',a.part),label('形态','form','форма',a.form),label('品种','variety','сорт',a.variety)].filter(Boolean).join(' · ');
  const role=(value:string)=>value==='main'?t('食材','ingredient','інгредієнт'):value==='seasoning'?t('调料','seasoning','приправа'):t('未分类','unspecified','не визначено');
  return h('div',{class:`kb-mapping${group.conflict?' kb-mapping-conflict':''}`,'data-testid':'mapping-group','data-key':group.key},
   h('label',{class:'kb-mapping-head'},pick,h('strong',{},group.standardName),h('span',{class:'kb-muted'},traits)),
   h('p',{},t(`采纳后：${group.dishes} 道菜的 ${group.mergeEffect.beforeLines} 行合成一行「${group.standardName}」（现在各成一行）。`,
    `After adoption: ${group.mergeEffect.beforeLines} rows in ${group.dishes} dishes become one line “${group.standardName}” (now each is its own line).`,
    `Після схвалення: ${group.mergeEffect.beforeLines} рядків у ${group.dishes} стравах стануть одним рядком «${group.standardName}» (зараз кожен окремий).`)),
   group.nameVariants.length>1?h('p',{class:'kb-muted'},t(`各行写法：${group.nameVariants.join('、')}`,`Written as: ${group.nameVariants.join(', ')}`,`Написано як: ${group.nameVariants.join(', ')}`)):null,
   group.conflict?h('p',{role:'note','data-testid':'mapping-conflict'},group.conflict.reason==='name-taken'
    ?t('标准名已被现有标准食材或其别名占用，要先由人改名，不能直接采纳。','The standard name is already used by an existing standard ingredient or alias; a person must rename it first.','Стандартна назва вже зайнята наявним інгредієнтом або синонімом; спершу людина має її змінити.')
    :t('另一组建议用了同一标准名但身份不同，要先由人命名，不能直接采纳。','Another proposed group uses the same standard name for a different identity; a person must name them first.','Інша група пропонує ту саму назву для іншої ідентичності; спершу людина має їх назвати.')):null,
   h('ul',{class:'kb-mapping-rows'},...group.rows.map(row=>h('li',{},`${title(row.title,ctx.lang)} — ${title(row.name,ctx.lang)}（${role(row.role)}）`))));
 }
 // The controls are built once, so typing in them keeps focus; only the messages, totals and list are redrawn.
 const messages=h('div'),totals=h('p',{'data-testid':'mapping-totals'}),list=h('div'),more=h('div');
 const shown=()=>{const needle=s.filter.trim().toLowerCase();return (s.preview?.groups??[]).filter(group=>!needle||[group.standardName,...group.nameVariants,...group.rows.map(row=>title(row.title,ctx.lang))].some(text=>text.toLowerCase().includes(needle)));};
 const filter=input('',value=>{s.filter=value;s.limit=60;renderList();});
 const operator=input('',value=>{s.operator=value;sync();});
 const note=input('',value=>{s.note=value;});
 const all=button(t('勾选列出的无冲突组','Pick listed groups without conflicts','Вибрати показані групи без конфліктів'),()=>{for(const group of shown().slice(0,s.limit))if(!group.conflict)s.picked.add(group.key);renderList();});
 const none=button(t('清空选择','Clear selection','Очистити вибір'),()=>{s.picked.clear();renderList();});
 const go=button('',()=>void adopt(),true);
 const controls=h('div',{},h('div',{class:'kb-grid'},field(t('按标准名、写法或菜名筛选','Filter by standard name, wording or dish','Фільтр за назвою, написанням чи стравою'),filter),
  field(t('操作者（必填）','Adopted by (required)','Хто схвалює (обов’язково)'),operator),field(t('备注（可选）','Note (optional)','Примітка (необов’язково)'),note)),h('div',{class:'kb-actions'},all,none,go));
 box.append(messages,totals,controls,list,more);
 function sync(){
  go.textContent=t(`采纳所选 ${s.picked.size} 组`,`Adopt ${s.picked.size} selected groups`,`Схвалити вибрані групи: ${s.picked.size}`);
  go.disabled=s.busy||s.unknown||!s.picked.size||!s.operator.trim();all.disabled=none.disabled=s.busy||s.unknown;controls.hidden=!s.preview;
 }
 function renderMessages(){
  messages.replaceChildren();
  if(s.error)messages.append(h('p',{role:'alert'},said(s.error)));
  if(s.notice)messages.append(h('p',{role:'status'},s.notice));
  if(s.receipt){
   const rows=s.receipt.applied.length,skipped=s.receipt.skipped.length,made=s.receipt.created.length;
   messages.append(h('p',{role:'status','data-testid':'adoption-receipt'},t(`已采纳 ${made} 组：新建标准食材 ${made} 个，绑定 ${rows} 行${skipped?`；${skipped} 行在预览后改过，未绑定`:''}。`,
    `Adopted ${made} groups: ${made} new standard ingredients, ${rows} rows linked${skipped?`; ${skipped} rows changed after the preview and stay unlinked`:''}.`,
    `Схвалено груп: ${made}; нових стандартних інгредієнтів: ${made}; прив’язано рядків: ${rows}${skipped?`; ${skipped} рядків змінилися після перегляду й лишилися без прив’язки`:''}.`)));
  }
  if(s.unknown&&s.attempt){
   const verify=button(t('确认采纳结果（使用同一请求）','Check the adoption result (same request)','Перевірити результат (той самий запит)'),()=>void adopt(),true);verify.disabled=s.busy;
   messages.append(h('p',{role:'status'},t('采纳结果尚未确认。用原来的请求再确认一次，不会重复建档。','The adoption result is not confirmed yet. Check with the same request; nothing is created twice.','Результат ще не підтверджено. Перевірте тим самим запитом; нічого не створиться двічі.')),verify);
  }
 }
 function renderList(){
  const preview=s.preview;
  list.replaceChildren();more.replaceChildren();
  if(!preview){totals.textContent=s.error?'':t('正在读取建议…','Loading proposals…','Завантаження пропозицій…');sync();return;}
  totals.textContent=t(`共 ${preview.totals.groups} 组建议，作用 ${preview.totals.rows} 行；其中 ${preview.totals.conflicts} 组名称冲突，要先由人命名。`,
   `${preview.totals.groups} proposed groups covering ${preview.totals.rows} rows; ${preview.totals.conflicts} have a name conflict and need a person to name them first.`,
   `Запропонованих груп: ${preview.totals.groups}, рядків: ${preview.totals.rows}; з конфліктом назви: ${preview.totals.conflicts} — спершу їх має назвати людина.`);
  const groups=shown();
  if(!groups.length)list.append(h('p',{class:'kb-muted'},s.filter.trim()?t('没有符合筛选的建议。','No proposals match the filter.','Жодна пропозиція не відповідає фільтру.'):t('没有待采纳的建议。','No proposals are waiting for adoption.','Немає пропозицій, що чекають на схвалення.')));
  for(const group of groups.slice(0,s.limit))list.append(card(group));
  if(groups.length>s.limit)more.append(button(t(`再显示 60 组（还有 ${groups.length-s.limit} 组）`,`Show 60 more (${groups.length-s.limit} left)`,`Показати ще 60 (залишилось ${groups.length-s.limit})`),()=>{s.limit+=60;renderList();}));
  sync();
 }
 function paint(){if(active()){renderMessages();renderList();}}
 paint();
 await load();
}
