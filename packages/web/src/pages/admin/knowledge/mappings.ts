/**
 * ADR-0013 §6 and Astra's design 003e519 (05): a new standard-ingredient mapping changes purchasing, so it waits here as
 * a proposal until a chef or admin adopts it. Each group shows its rule, the rows it would merge (saved recipes get a new
 * revision; candidates bind when saved) and the lines before and after. Name conflicts, rows with an unclear identity and
 * suspected synonyms are listed apart and never merged by name. One confirmation takes 1 to 200 groups and sends exactly
 * the previewed digests; a preview that changed meanwhile answers 409 and is read again. An unconfirmed adoption is checked
 * with the same request (same key), never sent anew.
 */
import {h} from '../../../dom';
import type {PageCtx} from '../../../types';
import {createAttempt,getKnowledgeApi,KnowledgeError,type Attempt} from '../../../api/knowledge';
import {contractErrorText} from '../../../admin/kit';
import {button,field,input,words} from './ui';

type Localized=Record<string,string|undefined>;
type Subject={kind:'recipe'|'candidate';recipeId?:string;version?:number;candidateId?:string;digest?:string};
type Row={subject:Subject;title:Localized;rowId:string;name:Localized;role:string};
type Rule={name?:string;version?:string;model?:string};
export type MappingGroup={key:string;standardName:string;attributes:{category:string;base:string;part?:string;form?:string;variety?:string};nameVariants:string[];dishes:number;rows:Row[];
 mergeEffect:{beforeLines:number;afterLines:number;standardName:string};rules?:Rule[];conflict?:{reason:'name-taken'|'same-name-other-identity';with:string[]};digest:string};
type Preview={groups:MappingGroup[];undetermined?:{rows:(Row&{reason:string;note?:string})[]};suspectedSynonyms?:{name:string;groups:{key:string;standardName:string;attributes?:MappingGroup['attributes']}[]}[];
 totals:{groups:number;rows:number;conflicts:number}};
type Receipt={adoptionId:string;created:{ingredientId:string;name:string;key:string;rows:number}[];applied:unknown[];skipped:{rowId:string;reason:string}[]};

/** One confirmation adopts at most this many groups (Astra's design 003e519); more continue in the next batch. */
export const BATCH_LIMIT=200;
const CATEGORY:Record<string,[string,string,string]>={meat:['肉类','meat','м’ясо'],poultry:['禽类','poultry','птиця'],seafood:['水产','seafood','морепродукти'],egg:['蛋','eggs','яйця'],
 dairy:['奶制品','dairy','молочні продукти'],vegetable:['蔬菜','vegetables','овочі'],fruit:['水果','fruit','фрукти'],fungus:['菌菇','mushrooms','гриби'],soy:['豆制品','soy products','соєві продукти'],
 grain:['粮食','grains','зернові'],noodle:['面条','noodles','локшина'],starch:['淀粉','starch','крохмаль'],sauce:['酱料','sauces','соуси'],spice:['香辛料','spices','спеції'],herb:['香草','herbs','зелень'],
 oil:['油','oil','олія'],sugar:['糖','sugar','цукор'],salt:['盐','salt','сіль'],water:['水','water','вода'],stock:['汤底','stock','бульйон'],nut:['坚果','nuts','горіхи'],prepared:['成品','prepared food','готові продукти'],other:['其他','other','інше']};
const title=(value:Localized|undefined,lang:string)=>value?.[lang]||value?.zh||value?.en||value?.uk||'';

export async function renderMappings(root:HTMLElement,ctx:PageCtx,active:()=>boolean):Promise<void>{
 const t=words(ctx.lang),api=getKnowledgeApi();
 const s={preview:undefined as Preview|undefined,error:undefined as unknown,picked:new Set<string>(),operator:'',note:'',filter:'',limit:60,
  attempt:undefined as Attempt|undefined,busy:false,unknown:false,receipt:undefined as Receipt|undefined,notice:'',
  // The list shown is fresh only right after a successful read. After a batch, or a failed reread, its digests may be
  // out of date: picking and adopting wait until 重新读取建议 succeeds (Astra's check of 7f1996c).
  fresh:false,reloadError:undefined as unknown,
  // One read at a time, and only the latest read may change the page (Astra's check of de84701): an older read that
  // comes back late, ok or failed, is dropped, so it can neither bring back an adopted group nor fail a fresh page.
  loading:false,readSeq:0};
 const box=h('div',{class:'kb-mappings','data-testid':'mappings'});
 root.append(h('div',{class:'kb-header'},h('h2',{},t('标准食材映射：待采纳','Standard ingredient mappings to adopt','Зіставлення зі стандартними інгредієнтами: на схвалення')),
  h('a',{class:'kb-link',href:'#/admin/knowledge'},t('返回菜谱库','Back to recipes','Назад до рецептів'))),
  h('p',{class:'kb-muted'},t('AI 只提出建议。由师傅或管理员勾选后整批采纳：已存菜谱里的这些行生成新修订并绑定，收藏候选在转存成菜谱时才绑定。合并前后只示意今后采购怎样归并；已有的菜单、采购单、勾选和未知用量都不变。',
   'AI only proposes. A chef or admin adopts the selected groups in one go: these rows in saved recipes get a new revision with the link, and saved favorites get it when they become recipes. Before and after only shows how purchasing will merge from now on; existing menus, shopping lists, ticks and unknown amounts do not change.',
   'ШІ лише пропонує. Кухар або адміністратор схвалює вибрані групи разом: ці рядки у збережених рецептах отримують нову редакцію з прив’язкою, а збережені обрані — коли стануть рецептами. «До і після» лише показує, як закупівля об’єднуватиме надалі; наявні меню, списки закупівель, позначки й невідомі кількості не змінюються.')),box);
 const said=(error:unknown)=>{
  if(error instanceof KnowledgeError&&error.status===403)return t('只有师傅或管理员能采纳标准食材映射。','Only a chef or admin can adopt standard ingredient mappings.','Схвалювати зіставлення може лише кухар або адміністратор.');
  return (error instanceof KnowledgeError&&(contractErrorText(error.code,ctx.lang)||error.said(ctx.lang)[0]))||t('操作未完成，选择已保留。','Request failed; your selection is kept.','Запит не виконано; вибір збережено.');
 };
 const capped=()=>{s.notice=t(`每批最多采纳 ${BATCH_LIMIT} 组。已勾选 ${s.picked.size} 组，其余请在采纳本批后再选。`,`Up to ${BATCH_LIMIT} groups per batch. ${s.picked.size} are picked; pick the rest after adopting this batch.`,`Не більше ${BATCH_LIMIT} груп за раз. Вибрано ${s.picked.size}; решту виберіть після схвалення цієї партії.`);};
 async function load(){
  const seq=++s.readSeq;s.loading=true;paint();
  let data:Preview|undefined,failure:unknown;
  try{({data}=await api.request<Preview>('/kitchen/proposals'));}catch(error){failure=error;}
  if(!active()||seq!==s.readSeq)return;
  s.loading=false;
  if(data){s.preview=data;s.error=undefined;s.fresh=true;s.reloadError=undefined;
   for(const key of [...s.picked])if(!data.groups.some(group=>group.key===key&&!group.conflict))s.picked.delete(key);}
  else if(s.preview){s.fresh=false;s.reloadError=failure;}else s.error=failure;
  paint();
 }
 async function adopt(){
  if(s.busy)return;
  if(!s.attempt){
   const groups=(s.preview?.groups??[]).filter(group=>s.picked.has(group.key)&&!group.conflict).map(({key,digest})=>({key,digest}));
   if(!groups.length||!s.operator.trim()){s.notice=t('先勾选要采纳的组，并写上操作者。','Pick the groups to adopt and enter who is adopting them.','Виберіть групи для схвалення й укажіть, хто схвалює.');paint();return;}
   if(groups.length>BATCH_LIMIT){capped();paint();return;}
   s.attempt=createAttempt('/kitchen/adoptions','POST',{groups,operator:s.operator.trim(),...(s.note.trim()?{note:s.note.trim()}:{})});
  }
  // A batch speaks for itself: the previous batch's receipt goes as soon as this one starts.
  s.busy=true;s.notice='';s.error=undefined;s.receipt=undefined;paint();
  try{
   const {data}=await api.send<Receipt>(s.attempt);if(!active())return;
   s.receipt=data;s.attempt=undefined;s.unknown=false;s.picked.clear();s.fresh=false;await load();
  }catch(error){
   if(!active())return;
   s.unknown=error instanceof KnowledgeError&&error.uncertain;
   if(!s.unknown)s.attempt=undefined;
   if(error instanceof KnowledgeError&&(error.code==='PREVIEW_CHANGED'||error.code==='NAME_CONFLICT')){
    const refused=error.code==='PREVIEW_CHANGED'?t('有建议在预览后变了（例如菜谱换了版本或规则更新），本批一组都没有采纳。','Some proposals changed after the preview (a recipe got a new version or the rule changed). Nothing in this batch was adopted.','Деякі пропозиції змінилися після перегляду (нова редакція рецепта або оновлене правило). З цієї партії нічого не схвалено.')
     :t('有组的标准名与其他标准食材重复，本批一组都没有采纳。','A group’s standard name is already used by another standard ingredient; nothing in this batch was adopted.','Стандартну назву групи вже має інший інгредієнт; з цієї партії нічого не схвалено.');
    s.fresh=false;await load();
    s.notice=refused+(s.fresh?t('已重新读取，请再核对后确认。',' They were read again; check and confirm again.',' Їх прочитано знову; перевірте й підтвердьте ще раз.'):'');
   }else if(!s.unknown)s.error=error; // an unconfirmed result may have succeeded: only the confirm prompt shows
  }finally{s.busy=false;paint();}
 }
 function card(group:MappingGroup):HTMLElement{
  const pick=h('input',{type:'checkbox','aria-label':t(`采纳「${group.standardName}」`,`Adopt “${group.standardName}”`,`Схвалити «${group.standardName}»`)}) as HTMLInputElement;
  pick.checked=s.picked.has(group.key);pick.disabled=!!group.conflict||s.busy||s.unknown||!s.fresh;
  pick.addEventListener('change',()=>{
   if(pick.checked&&s.picked.size>=BATCH_LIMIT){pick.checked=false;capped();renderMessages();return;}
   if(pick.checked)s.picked.add(group.key);else s.picked.delete(group.key);sync();
  });
  const a=group.attributes,category=CATEGORY[a.category],label=(zh:string,en:string,uk:string,value?:string)=>value?`${t(zh,en,uk)} ${value}`:'';
  const traits=[category?t(...category):a.category,label('基名','base','основа',a.base),label('部位','part','частина',a.part),label('形态','form','форма',a.form),label('品种','variety','сорт',a.variety)].filter(Boolean).join(' · ');
  const role=(value:string)=>value==='main'?t('食材','ingredient','інгредієнт'):value==='seasoning'?t('调料','seasoning','приправа'):t('未分类','unspecified','не визначено');
  const saved=group.rows.filter(row=>row.subject.kind==='recipe').length,candidates=group.rows.length-saved;
  const rules=(group.rules??[]).map(rule=>[rule.name,rule.version?`v${rule.version}`:'',rule.model].filter(Boolean).join(' ')).filter(Boolean);
  return h('div',{class:`kb-mapping${group.conflict?' kb-mapping-conflict':''}`,'data-testid':'mapping-group','data-key':group.key},
   h('label',{class:'kb-mapping-head'},pick,h('strong',{},group.standardName),h('span',{class:'kb-muted'},traits)),
   h('p',{},t(`采纳后：${group.dishes} 道菜的 ${group.mergeEffect.beforeLines} 行合成一行「${group.standardName}」（现在各成一行）。`,
    `After adoption: ${group.mergeEffect.beforeLines} rows in ${group.dishes} dishes become one line “${group.standardName}” (now each is its own line).`,
    `Після схвалення: ${group.mergeEffect.beforeLines} рядків у ${group.dishes} стравах стануть одним рядком «${group.standardName}» (зараз кожен окремий).`)),
   h('p',{class:'kb-muted','data-testid':'mapping-scope'},t(`已存菜谱 ${saved} 行（采纳后生成新修订）· 收藏候选 ${candidates} 行（转存时生效）${rules.length?` · 规则：${rules.join('、')}`:''}`,
    `Saved recipes: ${saved} rows (new revision on adoption) · Saved favorites: ${candidates} rows (linked when saved)${rules.length?` · Rule: ${rules.join(', ')}`:''}`,
    `Збережені рецепти: ${saved} рядків (нова редакція після схвалення) · Обрані: ${candidates} рядків (прив’язка під час збереження)${rules.length?` · Правило: ${rules.join(', ')}`:''}`)),
   group.nameVariants.length>1?h('p',{class:'kb-muted'},t(`各行写法：${group.nameVariants.join('、')}`,`Written as: ${group.nameVariants.join(', ')}`,`Написано як: ${group.nameVariants.join(', ')}`)):null,
   group.conflict?h('p',{role:'note','data-testid':'mapping-conflict'},group.conflict.reason==='name-taken'
    ?t('标准名已被现有标准食材或其别名占用，要先由人改名，不能直接采纳。','The standard name is already used by an existing standard ingredient or alias; a person must rename it first.','Стандартна назва вже зайнята наявним інгредієнтом або синонімом; спершу людина має її змінити.')
    :t('另一组建议用了同一标准名但身份不同，要先由人命名，不能直接采纳。','Another proposed group uses the same standard name for a different identity; a person must name them first.','Інша група пропонує ту саму назву для іншої ідентичності; спершу людина має їх назвати.')):null,
   h('ul',{class:'kb-mapping-rows'},...group.rows.map(row=>h('li',{},`${title(row.title,ctx.lang)} — ${title(row.name,ctx.lang)}（${role(row.role)}）`))));
 }
 // The controls are built once, so typing in them keeps focus; only the messages, counts and lists are redrawn.
 const messages=h('div'),counts=h('p',{'data-testid':'mapping-counts'}),totals=h('p',{'data-testid':'mapping-totals'});
 const selectable=h('div',{'data-testid':'mapping-selectable'}),more=h('div'),conflicts=h('div',{'data-testid':'mapping-conflicts'}),apart=h('div',{'data-testid':'mapping-apart'});
 const needle=()=>s.filter.trim().toLowerCase();
 const matches=(texts:string[])=>!needle()||texts.some(text=>text.toLowerCase().includes(needle()));
 const shown=(conflicted:boolean)=>(s.preview?.groups??[]).filter(group=>!!group.conflict===conflicted&&matches([group.standardName,...group.nameVariants,...group.rows.map(row=>title(row.title,ctx.lang))]));
 const filter=input('',value=>{s.filter=value;s.limit=60;renderLists();});
 const operator=input('',value=>{s.operator=value;sync();});
 const note=input('',value=>{s.note=value;});
 const all=button(t(`勾选列出的可采纳组（每批最多 ${BATCH_LIMIT} 组）`,`Pick listed adoptable groups (up to ${BATCH_LIMIT} per batch)`,`Вибрати показані групи (до ${BATCH_LIMIT} за раз)`),()=>{
  const listed=shown(false).slice(0,s.limit).filter(group=>!s.picked.has(group.key));
  for(const group of listed){if(s.picked.size>=BATCH_LIMIT)break;s.picked.add(group.key);}
  if(listed.some(group=>!s.picked.has(group.key)))capped();else s.notice='';
  renderMessages();renderLists();
 });
 const none=button(t('清空选择','Clear selection','Очистити вибір'),()=>{s.picked.clear();s.notice='';renderMessages();renderLists();});
 const go=button('',()=>void adopt(),true);
 const controls=h('div',{},h('div',{class:'kb-grid'},field(t('按标准名、写法或菜名筛选','Filter by standard name, wording or dish','Фільтр за назвою, написанням чи стравою'),filter),
  field(t('操作者（必填）','Adopted by (required)','Хто схвалює (обов’язково)'),operator),field(t('备注（可选）','Note (optional)','Примітка (необов’язково)'),note)),h('div',{class:'kb-actions'},all,none,go));
 box.append(messages,totals,counts,controls,
  h('h3',{},t('可以采纳','Can be adopted','Можна схвалити')),selectable,more,
  h('h3',{},t('名称冲突（要先由人命名，不能采纳）','Name conflicts (a person must name them first; cannot be adopted)','Конфлікти назв (спершу назвати; схвалити не можна)')),conflicts,apart);
 function sync(){
  const groups=s.preview?.groups??[],free=groups.filter(group=>!group.conflict).length,clash=groups.length-free;
  counts.textContent=s.preview?t(`可采纳 ${free} 组 · 名称冲突 ${clash} 组 · 已选 ${s.picked.size} 组（每批 1 至 ${BATCH_LIMIT} 组）· 本批之后还剩 ${free-s.picked.size} 组可采纳`,
   `Adoptable: ${free} · Name conflicts: ${clash} · Picked: ${s.picked.size} (1 to ${BATCH_LIMIT} per batch) · Left after this batch: ${free-s.picked.size}`,
   `Можна схвалити: ${free} · Конфлікти назв: ${clash} · Вибрано: ${s.picked.size} (від 1 до ${BATCH_LIMIT} за раз) · Залишиться після цієї партії: ${free-s.picked.size}`):'';
  go.textContent=t(`采纳所选 ${s.picked.size} 组`,`Adopt ${s.picked.size} selected groups`,`Схвалити вибрані групи: ${s.picked.size}`);
  go.disabled=s.busy||s.unknown||s.loading||!s.fresh||!s.picked.size||s.picked.size>BATCH_LIMIT||!s.operator.trim();all.disabled=none.disabled=s.busy||s.unknown||s.loading||!s.fresh;controls.hidden=!s.preview;
 }
 function renderMessages(){
  messages.replaceChildren();
  if(s.error)messages.append(h('p',{role:'alert'},said(s.error)));
  if(s.notice)messages.append(h('p',{role:'status'},s.notice));
  if(s.receipt){
   const rows=s.receipt.applied.length,skipped=s.receipt.skipped.length,made=s.receipt.created.length;
   messages.append(h('p',{role:'status','data-testid':'adoption-receipt'},t(`已采纳 ${made} 组：新建标准食材 ${made} 个，绑定 ${rows} 行${skipped?`；跳过 ${skipped} 行（预览后已改动或已由人决定），这些行不绑定`:''}。${s.fresh?'剩余建议已重新读取。':''}`,
    `Adopted ${made} groups: ${made} new standard ingredients, ${rows} rows linked${skipped?`; ${skipped} rows skipped (changed after the preview or decided by a person) and stay unlinked`:''}.${s.fresh?' The remaining proposals were read again.':''}`,
    `Схвалено груп: ${made}; нових стандартних інгредієнтів: ${made}; прив’язано рядків: ${rows}${skipped?`; пропущено рядків: ${skipped} (змінено після перегляду або вирішено людиною), вони без прив’язки`:''}.${s.fresh?' Решту пропозицій прочитано знову.':''}`)));
  }
  // The list could not be read again: say so, keep picking off, and offer a reread that never adopts anything.
  if((s.preview&&!s.fresh&&s.reloadError)||(!s.preview&&s.error)){
   if(s.preview)messages.append(h('p',{role:'alert'},t('建议列表没能重新读取，下面可能已经过期，勾选和采纳已停用。请先重新读取。','The proposal list could not be read again and may be out of date below; picking and adopting are off. Read it again first.','Список пропозицій не вдалося прочитати знову, нижче він може бути застарілим; вибір і схвалення вимкнено. Спершу прочитайте його знову.')));
   const again=button(t('重新读取建议','Read the proposals again','Прочитати пропозиції знову'),()=>{if(!s.loading&&!s.busy)void load();});again.disabled=s.busy||s.loading;messages.append(again);
  }
  if(s.unknown&&s.attempt){
   const verify=button(t('确认采纳结果（使用同一请求）','Check the adoption result (same request)','Перевірити результат (той самий запит)'),()=>void adopt(),true);verify.disabled=s.busy;
   messages.append(h('p',{role:'status'},t('采纳结果尚未确认。用原来的请求再确认一次，不会重复建档。','The adoption result is not confirmed yet. Check with the same request; nothing is created twice.','Результат ще не підтверджено. Перевірте тим самим запитом; нічого не створиться двічі.')),verify);
  }
 }
 function renderLists(){
  const preview=s.preview;
  for(const list of [selectable,more,conflicts,apart])list.replaceChildren();
  if(!preview){totals.textContent=s.error?'':t('正在读取建议…','Loading proposals…','Завантаження пропозицій…');sync();return;}
  totals.textContent=t(`共 ${preview.totals.groups} 组建议，作用 ${preview.totals.rows} 行；其中 ${preview.totals.conflicts} 组名称冲突，要先由人命名。`,
   `${preview.totals.groups} proposed groups covering ${preview.totals.rows} rows; ${preview.totals.conflicts} have a name conflict and need a person to name them first.`,
   `Запропонованих груп: ${preview.totals.groups}, рядків: ${preview.totals.rows}; з конфліктом назви: ${preview.totals.conflicts} — спершу їх має назвати людина.`);
  const free=shown(false),clash=shown(true);
  if(!free.length)selectable.append(h('p',{class:'kb-muted'},needle()?t('没有符合筛选的建议。','No proposals match the filter.','Жодна пропозиція не відповідає фільтру.'):t('没有待采纳的建议。','No proposals are waiting for adoption.','Немає пропозицій, що чекають на схвалення.')));
  for(const group of free.slice(0,s.limit))selectable.append(card(group));
  if(free.length>s.limit)more.append(button(t(`再显示 60 组（还有 ${free.length-s.limit} 组）`,`Show 60 more (${free.length-s.limit} left)`,`Показати ще 60 (залишилось ${free.length-s.limit})`),()=>{s.limit+=60;renderLists();}));
  if(!clash.length)conflicts.append(h('p',{class:'kb-muted'},t('没有名称冲突。','No name conflicts.','Конфліктів назв немає.')));
  for(const group of clash)conflicts.append(card(group));
  // Read-only lists for people: neither is merged by name.
  const unclear=(preview.undetermined?.rows??[]).filter(row=>matches([title(row.name,ctx.lang),title(row.title,ctx.lang)]));
  const why=(reason:string)=>reason==='part-unknown'?t('肉禽没写部位','meat or poultry without a part','м’ясо чи птиця без частини'):t('身份判不出','identity unclear','ідентичність незрозуміла');
  apart.append(h('details',{'data-testid':'mapping-undetermined'},h('summary',{},t(`身份不明的行（${unclear.length} 行，不会合并）`,`Rows with an unclear identity (${unclear.length}; never merged)`,`Рядки з незрозумілою ідентичністю (${unclear.length}; не об’єднуються)`)),
   h('ul',{class:'kb-mapping-rows'},...unclear.map(row=>h('li',{},`${title(row.title,ctx.lang)} — ${title(row.name,ctx.lang)}（${why(row.reason)}）`)))));
  const similar=(preview.suspectedSynonyms??[]).filter(item=>matches([item.name,...item.groups.map(group=>group.standardName)]));
  const traitsOf=(a?:MappingGroup['attributes'])=>a?[[t('基名','base','основа'),a.base],[t('部位','part','частина'),a.part],[t('形态','form','форма'),a.form],[t('品种','variety','сорт'),a.variety]]
   .filter(([,value])=>value).map(([name,value])=>`${name} ${value}`).join(' · '):'';
  const named=(group:{standardName:string;attributes?:MappingGroup['attributes']})=>{const traits=traitsOf(group.attributes);return traits?t(`${group.standardName}（${traits}）`,`${group.standardName} (${traits})`,`${group.standardName} (${traits})`):group.standardName;};
  apart.append(h('details',{'data-testid':'mapping-synonyms'},h('summary',{},t(`疑似同义（${similar.length} 个写法出现在不同身份里，不会自动合并）`,`Suspected synonyms (${similar.length} wordings appear under different identities; never merged automatically)`,`Можливі синоніми (${similar.length} написань у різних ідентичностях; не об’єднуються автоматично)`)),
   h('ul',{class:'kb-mapping-rows'},...similar.map(item=>h('li',{},t(`「${item.name}」：${item.groups.map(named).join('、')}`,`“${item.name}”: ${item.groups.map(named).join(', ')}`,`«${item.name}»: ${item.groups.map(named).join(', ')}`))))));
  sync();
 }
 function paint(){if(active()){renderMessages();renderLists();}}
 paint();
 await load();
}
