/**
 * Weekly suggestions on the plan page (08, ADR-0013 §5). Loaded only when the cook opens it.
 *
 * The preview reads every saved recipe and the plan being edited, and writes nothing. Adopting fixes each chosen
 * version through the plan page's own fix call (the one Add uses), then adds every row to the unsaved draft in one
 * change. Saving and publishing stay where they were. Inbox candidates are never offered.
 */
import './plan-weekly.css';
import {suggestWeeklyMenu,weeklyAdoption,stableDishKey,recipeKey,isDishCourse,isDishComposition,validateWeeklyTemplate,
  type AnyMenuPlan,type MealType,type DishClassification,type WeeklyCandidate,type WeeklyConflict,type WeeklyItem,
  type WeeklyPin,type WeeklyPlanRow,type WeeklyResult,type WeeklyRole} from '@canteenos/core';
import type {TeamCatalog} from '../../api/team-meals';
import {KnowledgeError,type I18n} from '../../api/knowledge';
import {contractErrorText} from '../../admin/kit';
import {h} from '../../dom';
import {pick,type Lang} from '../../i18n';
import {displayDate} from '../../display-date';
import {action,text} from '../team-ui';

/** What the plan page lends the panel. Fixing, catalog reads and draft edits stay the page's own. */
export interface WeeklyHost {
  readonly lang:Lang;
  draft():AnyMenuPlan|null;
  catalog():TeamCatalog|null;
  request<T>(path:string):Promise<{data:T}>;
  /** Fixes one exact saved version as a menu dish and returns its reference; verify-first after an unknown result. */
  fix(recipeId:string,version:number):Promise<string>;
  reloadCatalog():Promise<TeamCatalog|null>;
  /** Appends the rows to the draft in one change; false when the draft has moved on. */
  addRows(rows:{date:string;mealType:MealType;dishRef:string}[]):boolean;
  /** Read tracking for reload safety; the returned function settles it. */
  begin():(failed:boolean)=>void;
  /** Claims the page's fix lane (shared with Add). False when Add or another adoption holds it. */
  claim():boolean;
  release():void;
  /** Add is fixing a dish right now. */
  claimed():boolean;
  live():boolean;
  repaint():void;
  /** Closes the panel; `added` rows went into the draft. */
  close(added?:number):void;
}
interface Failure {key:string;title:I18n;error:unknown}
export interface WeeklyState {
  days:string[];
  meals:MealType[];
  dishes:3|4;
  meat:number;
  vegetable:number;
  seed:string;
  seedInput:string;
  pool?:WeeklyCandidate[];
  loading:boolean;
  error?:unknown;
  result?:WeeklyResult;
  /** The draft rows the result was computed from. */
  basis?:string;
  locks:WeeklyPin[];
  keep:WeeklyPin[];
  exclude:string[];
  /** Versions the Worker refused to fix in this preview. */
  unfixable:Map<string,unknown>;
  adopting?:{done:number;total:number};
  failures?:Failure[];
  stale?:boolean;
  /** The page was redrawn (another language, reopened) while adopting: nothing reached the draft. */
  interrupted?:boolean;
}

const MEALS:MealType[]=['breakfast','lunch','dinner'];
const PAGE=100,MAX_PAGES=200;
const SEED=/^[A-Za-z0-9_-]{1,32}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function newSeed():string {
  const bytes=new Uint8Array(3);crypto.getRandomValues(bytes);
  return [...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
}
/** Monday to Friday of the plan's days by default; every day when none of them is a weekday. */
export function createWeeklyState(days:readonly string[]):WeeklyState {
  const weekdays=days.filter(day=>{const d=new Date(`${day}T12:00:00Z`).getUTCDay();return d>=1&&d<=5;});
  return {days:weekdays.length?weekdays:[...days],meals:['lunch'],dishes:3,meat:1,vegetable:1,seed:newSeed(),seedInput:'',loading:false,locks:[],keep:[],exclude:[],unfixable:new Map()};
}

/**
 * A saved recipe's course and composition as GET /recipes lists them (ADR-0013 §2.3). Provisional field shape until
 * 05's exact commit; anything else reads as unknown, and an unknown course is never guessed from the name.
 */
export function classificationOf(summary:{classification?:unknown}):DishClassification {
  const value=summary.classification;
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  const {course,composition}=value as Record<string,unknown>;
  return {...(isDishCourse(course)?{course}:{}),...(isDishComposition(composition)?{composition}:{})};
}

/** Every saved, unarchived recipe at its current version, across all pages. A partial read suggests nothing. */
export async function readSavedRecipes(request:WeeklyHost['request']):Promise<WeeklyCandidate[]> {
  const byId=new Map<string,WeeklyCandidate>(),seen=new Set<string>();
  let cursor:string|null=null,pages=0;
  do{
    const query:Record<string,string>=cursor?{limit:String(PAGE),cursor}:{limit:String(PAGE)};
    const {data}=await request<{items?:unknown;nextCursor?:unknown}>(`/recipes?${new URLSearchParams(query)}`);
    if(!Array.isArray(data.items)||(data.nextCursor!==null&&typeof data.nextCursor!=='string'))throw new KnowledgeError('Invalid recipe page',0,'invalid_source');
    for(const raw of data.items as {id?:unknown;version?:unknown;title?:unknown;classification?:unknown}[]){
      if(typeof raw?.id!=='string'||!UUID.test(raw.id)||!Number.isSafeInteger(raw.version)||(raw.version as number)<1)continue;
      // A recipe edited during the read moves to the first page again: keep the first, newest copy.
      if(byId.has(raw.id))continue;
      const title=raw.title&&typeof raw.title==='object'?raw.title as I18n:{};
      byId.set(raw.id,{key:recipeKey(raw.id),recipeId:raw.id,version:raw.version as number,title,...classificationOf(raw)});
    }
    cursor=data.nextCursor as string|null;
    if(cursor!==null){
      if(seen.has(cursor)||++pages>=MAX_PAGES)throw new KnowledgeError('Recipe list did not end',0,'invalid_source');
      seen.add(cursor);
    }
  }while(cursor!==null);
  return [...byId.values()];
}

const fingerprint=(draft:AnyMenuPlan|null)=>JSON.stringify(draft?.meals.map(meal=>[meal.date,meal.mealType,meal.dishRef])??null);
const templateOf=(state:WeeklyState)=>({dishes:state.dishes,soups:1,meat:state.meat,vegetable:state.vegetable});
const findFixed=(catalog:TeamCatalog|null,recipeId:string,version:number)=>Object.keys(catalog?.dishes??{}).find(ref=>{
  const source=catalog!.dishes[ref]!.provenance;
  return source?.source==='knowledge'&&source.recipeId===recipeId&&source.recipeVersion===version;
});
const pinOf=(slot:{date:string;mealType:MealType},item:WeeklyItem):WeeklyPin=>({date:slot.date,mealType:slot.mealType,key:item.key,...(item.role!=='extra'?{role:item.role}:{})});
const uncertain=(error:unknown)=>error instanceof KnowledgeError&&(error.uncertain||error.code==='session_changed');

function planRows(draft:AnyMenuPlan,catalog:TeamCatalog|null,pool:readonly WeeklyCandidate[]):WeeklyPlanRow[] {
  const byKey=new Map(pool.map(candidate=>[candidate.key,candidate]));
  return draft.meals.map((meal,index)=>{
    const provenance=catalog?.dishes[meal.dishRef]?.provenance as {source?:string;recipeId?:string}|undefined;
    const key=stableDishKey(meal.dishRef,provenance),known=byKey.get(key);
    // A planned dish takes the course and composition its recipe has now; other dishes have none.
    return {date:meal.date,mealType:meal.mealType,dishRef:meal.dishRef,key,index,...(known?.course?{course:known.course}:{}),...(known?.composition?{composition:known.composition}:{})};
  });
}

/** Recomputes the preview from the current draft. Valid only with a loaded pool and a valid template. */
function compute(host:WeeklyHost,state:WeeklyState):void {
  const draft=host.draft();
  if(!draft||!state.pool||validateWeeklyTemplate(templateOf(state))||!state.days.length||!state.meals.length){state.result=undefined;return;}
  const slots=state.days.flatMap(date=>state.meals.map(mealType=>({date,mealType})));
  state.result=suggestWeeklyMenu({slots,template:templateOf(state),candidates:state.pool,plan:planRows(draft,host.catalog(),state.pool),
    locks:state.locks.filter(lock=>state.days.includes(lock.date)&&state.meals.includes(lock.mealType)),keep:state.keep,exclude:[...state.exclude,...state.unfixable.keys()],seed:state.seed});
  state.basis=fingerprint(draft);
}
/** Keep what is on screen and draw only what no longer fits. */
function keepCurrent(state:WeeklyState):void {
  state.keep=state.result?state.result.slots.flatMap(slot=>slot.items.filter(item=>item.source==='suggested'||item.source==='kept').map(item=>pinOf(slot,item))):[];
}

async function load(host:WeeklyHost,state:WeeklyState):Promise<void> {
  state.loading=true;state.error=undefined;host.repaint();
  const finish=host.begin();let failed=false;
  try{state.pool=await readSavedRecipes(host.request);}
  catch(error){failed=true;state.error=error;state.pool=undefined;state.result=undefined;}
  finally{state.loading=false;finish(failed);}
}

async function generate(host:WeeklyHost,state:WeeklyState,seed:string):Promise<void> {
  await load(host,state);
  if(!host.live())return;
  state.seed=seed;state.keep=[];state.failures=undefined;state.stale=false;
  if(state.pool)compute(host,state);
  host.repaint();
}

async function adopt(host:WeeklyHost,state:WeeklyState):Promise<void> {
  const result=state.result;if(!result||state.adopting)return;
  const rows=weeklyAdoption(result);if(!rows.length)return;
  const titles=new Map(result.slots.flatMap(slot=>slot.items.flatMap(item=>item.candidate?[[item.key,item.candidate.title] as const]:[])));
  if(!host.claim())return;
  state.adopting={done:0,total:rows.length};state.failures=undefined;state.stale=false;state.interrupted=false;host.repaint();
  const refs=new Map<string,string>(),failures:Failure[]=[];
  try{
    // One at a time: each fix is its own repository write, retried with its own key.
    for(const row of rows){
      const fixed=findFixed(host.catalog(),row.recipeId,row.version);
      if(fixed)refs.set(row.key,fixed);
      else try{refs.set(row.key,await host.fix(row.recipeId,row.version));}
      catch(error){failures.push({key:row.key,title:titles.get(row.key)??{},error});}
      state.adopting.done++;
      // Only the page that was pressed applies the result; the page shown now continues with its own press.
      if(!host.live()){state.interrupted=true;return;}
      host.repaint();
    }
    const catalog=await host.reloadCatalog();
    if(!host.live()){state.interrupted=true;return;}
    if(failures.length){
      for(const failure of failures)if(!uncertain(failure.error))state.unfixable.set(failure.key,failure.error);
      state.failures=failures;return;
    }
    const draft=host.draft();
    const planned=new Set(draft?planRows(draft,catalog,state.pool??[]).map(row=>row.key):[]);
    const ready=!!draft&&state.basis===fingerprint(draft)&&rows.every(row=>!planned.has(row.key)&&Object.hasOwn(catalog?.dishes??{},refs.get(row.key)!));
    if(!ready||!host.addRows(rows.map(row=>({date:row.date,mealType:row.mealType,dishRef:refs.get(row.key)!})))){
      // The draft moved on while the versions were fixed: draw again around it and let the cook look first.
      keepCurrent(state);compute(host,state);state.stale=true;return;
    }
    host.close(rows.length);
  // repaint() draws whichever plan page is current, so a page opened meanwhile shows how this ended.
  }finally{state.adopting=undefined;host.release();host.repaint();}
}

/** The panel. Rebuilt on each paint from the state above; the page restores focus by data-focus. */
export function renderWeekly(host:WeeklyHost,state:WeeklyState,days:readonly string[]):HTMLElement {
  const {lang}=host,L=(zh:string,en:string,uk:string)=>lang==='zh'?zh:lang==='en'?en:uk;
  const draft=host.draft();
  // The draft changed under an open preview: keep what fits and draw the rest again.
  if(state.result&&!state.adopting&&state.basis!==fingerprint(draft)){keepCurrent(state);compute(host,state);}
  const result=state.result,busy=state.loading||!!state.adopting;
  const roleName=(role:WeeklyRole|'extra')=>({meat:L('荤菜','Meat','М’ясна'),vegetable:L('素菜','Vegetable','Овочева'),any:L('不限','Any','Будь-яка'),soup:L('汤','Soup','Суп'),extra:L('另有','Extra','Додатково')})[role];
  const gapText=(role:WeeklyRole)=>({meat:L('缺荤菜','No meat dish','Бракує м’ясної страви'),vegetable:L('缺素菜','No vegetable dish','Бракує овочевої страви'),
    any:L('缺一道菜（荤素不限）','No dish of any kind','Бракує страви (будь-якої)'),soup:L('缺汤','No soup','Бракує супу')})[role];
  const nameOf=(title:I18n|undefined,fallback:string)=>pick(title,lang)||title?.zh||title?.en||title?.uk||fallback;
  const catalog=host.catalog();
  const itemName=(item:WeeklyItem)=>item.candidate?nameOf(item.candidate.title,item.key):nameOf(catalog?.dishes[item.row?.dishRef??'']?.name,item.row?.dishRef??item.key);
  const where=(slot:{date:string;mealType:MealType})=>`${displayDate(slot.date,lang,{weekday:true})} · ${text(lang,slot.mealType)}`;
  // A changed setting is a new draw with the same code: earlier swaps no longer hold.
  const redraw=()=>{state.keep=[];state.failures=undefined;state.stale=false;if(state.pool)compute(host,state);};
  const toggle=(label:string,pressed:boolean,attrs:Record<string,string>,fn:()=>void)=>{
    const button=action(label,()=>{if(!host.live()||busy)return;fn();host.repaint();});
    button.setAttribute('aria-pressed',String(pressed));for(const [k,v] of Object.entries(attrs))button.setAttribute(k,v);
    button.disabled=busy;return button;
  };

  const weekday=new Intl.DateTimeFormat(lang==='zh'?'zh-CN':lang==='uk'?'uk-UA':'en-GB',{weekday:'short',timeZone:'UTC'});
  const dayButtons=h('div',{class:'tm-weekly-days',role:'group','aria-label':L('日期','Days','Дні')},...days.map(day=>toggle(
    `${weekday.format(new Date(`${day}T12:00:00Z`))} ${Number(day.slice(8))}`,state.days.includes(day),{'data-weekly-day':day,'aria-label':day,'data-focus':`weekly-day-${day}`},
    ()=>{state.days=state.days.includes(day)?state.days.filter(d=>d!==day):[...state.days,day].sort();state.locks=state.locks.filter(lock=>state.days.includes(lock.date));redraw();})));
  const mealButtons=h('div',{class:'tm-weekly-meals',role:'group','aria-label':L('餐次','Meals','Прийоми їжі')},...MEALS.map(meal=>toggle(text(lang,meal),state.meals.includes(meal),{'data-weekly-meal':meal,'data-focus':`weekly-meal-${meal}`},
    ()=>{state.meals=state.meals.includes(meal)?state.meals.filter(m=>m!==meal):MEALS.filter(m=>m===meal||state.meals.includes(m));state.locks=state.locks.filter(lock=>state.meals.includes(lock.mealType));redraw();})));
  const templates=h('div',{class:'tm-weekly-templates',role:'group','aria-label':L('每餐','Each meal','Кожен прийом')},
    ...([3,4] as const).map(n=>toggle(n===3?L('三菜一汤','3 dishes + soup','3 страви + суп'):L('四菜一汤','4 dishes + soup','4 страви + суп'),state.dishes===n,{'data-weekly-template':String(n),'data-focus':`weekly-template-${n}`},
      ()=>{state.dishes=n;redraw();})));
  const count=(key:'meat'|'vegetable',label:string)=>{
    const input=h('input',{type:'number',min:0,max:state.dishes,step:1,value:state[key],'data-focus':`weekly-${key}`,inputmode:'numeric'});
    input.disabled=busy;
    input.addEventListener('input',()=>{const n=Number(input.value);if(!host.live()||busy||!Number.isSafeInteger(n)||n<0)return;state[key]=n;redraw();host.repaint();});
    return h('label',{class:'tm-field tm-weekly-count'},h('span',{},label),input);
  };
  const invalidTemplate=!!validateWeeklyTemplate(templateOf(state));
  const nothingChosen=!state.days.length||!state.meals.length;
  const generateButton=action(L('生成建议','Suggest','Запропонувати'),()=>{if(host.live()&&!busy)void generate(host,state,newSeed());},true);
  generateButton.setAttribute('data-focus','weekly-generate');generateButton.disabled=busy||invalidTemplate||nothingChosen;
  // A plan code shown earlier draws the same week again from the same recipes and plan.
  const seedInput=h('input',{type:'text',value:state.seedInput,'data-focus':'weekly-seed-input',maxlength:32,autocomplete:'off','aria-label':L('方案编号','Plan code','Код варіанта')});
  seedInput.disabled=busy;
  seedInput.addEventListener('input',()=>{state.seedInput=seedInput.value.trim();});
  seedInput.addEventListener('keydown',event=>{if((event as KeyboardEvent).key==='Enter')event.preventDefault();});
  const replay=action(L('按编号重排','Use this code','Застосувати код'),()=>{
    if(!host.live()||busy||!SEED.test(state.seedInput))return;
    if(!state.pool){void generate(host,state,state.seedInput);return;}
    state.keep=[];state.seed=state.seedInput;state.failures=undefined;state.stale=false;compute(host,state);host.repaint();});
  replay.setAttribute('data-focus','weekly-replay');replay.disabled=busy||invalidTemplate||nothingChosen;

  const settings=h('div',{class:'tm-weekly-settings'},
    h('div',{class:'tm-weekly-row'},h('span',{class:'tm-weekly-label'},L('日期','Days','Дні')),dayButtons),
    h('div',{class:'tm-weekly-row'},h('span',{class:'tm-weekly-label'},L('餐次','Meals','Прийоми їжі')),mealButtons),
    h('div',{class:'tm-weekly-row'},h('span',{class:'tm-weekly-label'},L('每餐','Each meal','Кожен прийом')),templates,
      count('meat',L('荤菜至少','Meat at least','М’ясних щонайменше')),count('vegetable',L('素菜至少','Vegetable at least','Овочевих щонайменше')),
      h('small',{class:'tm-plan-note'},L('其余不限','The rest can be any dish','Решта — будь-які страви'))),
    invalidTemplate?h('p',{class:'tm-error',role:'alert'},L('荤菜和素菜的最少数加起来不能多于每餐的菜数。','Meat and vegetable minimums cannot add up to more than the dishes per meal.','Мінімуми м’ясних і овочевих разом не можуть перевищувати кількість страв.')):null,
    nothingChosen?h('p',{class:'tm-plan-note',role:'status'},L('先选日期和餐次。','Choose days and meals first.','Спершу виберіть дні та прийоми їжі.')):null,
    h('div',{class:'tm-weekly-actions'},generateButton),
    h('details',{class:'tm-weekly-code',open:state.seedInput?true:undefined},h('summary',{},L('用方案编号重排','Replay a plan code','Повторити за кодом')),h('div',{class:'tm-weekly-actions'},seedInput,replay)));

  const output:(HTMLElement|null)[]=[
    h('h3',{},L('一周建议','Weekly suggestions','Пропозиції на тиждень')),
    h('p',{class:'tm-plan-note'},L('只用已存菜谱，同一道菜一周只出现一次。预览不保存、不改计划；点「采用」才加进草稿，之后照常保存和发布。',
      'Uses saved recipes only, each dish once a week. The preview saves nothing and leaves the plan alone. Adopt adds it to the draft; then save and publish as usual.',
      'Лише збережені рецепти, кожна страва — раз на тиждень. Перегляд нічого не зберігає й не змінює план. «Додати» переносить його в чернетку; далі зберігайте й публікуйте як завжди.')),
    settings,
  ];
  if(state.loading)output.push(h('p',{role:'status'},L('正在读取已存菜谱……','Reading saved recipes…','Читаємо збережені рецепти…')));
  if(state.error)output.push(h('div',{class:'tm-error',role:'alert'},h('p',{},L('已存菜谱没读完，没有生成建议。','The saved recipes could not all be read, so nothing was suggested.','Не вдалося прочитати всі збережені рецепти, тож пропозицій немає.')),
    h('small',{},state.error instanceof KnowledgeError?(contractErrorText(state.error.code,lang)||state.error.message):String(state.error))));
  if(state.pool&&!state.pool.length)output.push(h('p',{class:'tm-plan-note',role:'status'},L('菜谱库里还没有已存菜谱。','There are no saved recipes yet.','Ще немає збережених рецептів.')));

  if(result){
    output.push(h('p',{class:'tm-weekly-summary',role:'status'},
      L(`建议 ${result.counts.suggested+result.counts.kept+result.counts.locked} 道 · 保留已排 ${result.counts.existing} 道 · 缺 ${result.gaps.length} 处`,
        `${result.counts.suggested+result.counts.kept+result.counts.locked} suggested · ${result.counts.existing} already planned · ${result.gaps.length} missing`,
        `Запропоновано: ${result.counts.suggested+result.counts.kept+result.counts.locked} · уже в плані: ${result.counts.existing} · бракує: ${result.gaps.length}`),
      ' · ',h('span',{'data-weekly-seed':result.seed},`${L('方案编号','Plan code','Код варіанта')} ${result.seed}`)));
    output.push(...notes(result));
    output.push(h('div',{class:'tm-weekly-grid'},...result.slots.map(slot=>h('section',{class:'tm-weekly-slot','data-weekly-slot':`${slot.date}|${slot.mealType}`},
      h('h4',{},where(slot)),
      h('ul',{},...slot.items.map(item=>row(slot,item)),...slot.gaps.map(role=>h('li',{class:'tm-weekly-gap','data-weekly-gap':role},
        h('span',{class:'tm-weekly-role'},roleName(role)),gapText(role)))),
      slot.unclassifiedExisting?h('small',{class:'tm-plan-note'},L(`本餐有 ${slot.unclassifiedExisting} 道已排菜还没有菜类，不算作荤、素或汤。`,`${slot.unclassifiedExisting} planned ${slot.unclassifiedExisting===1?'dish has':'dishes have'} no kind yet and ${slot.unclassifiedExisting===1?'is':'are'} not counted as meat, vegetable or soup.`,`Тут страв без виду: ${slot.unclassifiedExisting}; їх не враховано як м’ясні, овочеві чи суп.`)):null))));
    const reroll=action(L('换一版','Another version','Інший варіант'),()=>{if(!host.live()||busy)return;state.keep=[];state.seed=newSeed();state.failures=undefined;state.stale=false;compute(host,state);host.repaint();});
    reroll.setAttribute('data-focus','weekly-reroll');reroll.disabled=busy;
    const total=weeklyAdoption(result).length;
    const adoptButton=action(L(`采用到草稿（${total} 道）`,`Adopt into draft (${total})`,`Додати до чернетки (${total})`),()=>{if(host.live()&&!busy)void adopt(host,state);},true);
    // A refused version is replaced first; an unconfirmed one may be adopted again, which only verifies it.
    const refused=!!state.failures?.some(failure=>!uncertain(failure.error));
    adoptButton.setAttribute('data-focus','weekly-adopt');adoptButton.disabled=busy||!total||refused||host.claimed();
    output.push(h('div',{class:'tm-weekly-actions'},reroll,adoptButton));
    output.push(h('p',{class:'tm-plan-note'},L('采用会先把还没排进菜单的菜谱固定当前版本（和「加一道菜」相同），再一次加进草稿；计划仍需保存。',
      'Adopting first puts each recipe’s current version on a menu (as Add a dish does), then adds them all to the draft at once. The plan still needs saving.',
      'Спершу поточні версії рецептів буде додано в меню (як «Додати страву»), потім усі разом — у чернетку. План ще треба зберегти.')));
  }
  if(state.adopting)output.push(h('p',{role:'status','data-weekly-result':''},L(`正在排进菜单 ${state.adopting.done}/${state.adopting.total}……`,`Putting dishes on a menu… ${state.adopting.done}/${state.adopting.total}`,`Додаємо страви в меню… ${state.adopting.done}/${state.adopting.total}`)));
  if(state.failures)output.push(failuresBlock(state.failures));
  if(state.interrupted&&!state.adopting)output.push(h('p',{class:'tm-plan-note',role:'status','data-weekly-result':''},L('上次采用没有完成，计划没变。再点「采用」继续，已经排进菜单的不会重复写。',
    'The last adoption did not finish and the plan is unchanged. Adopt again to continue; dishes already on a menu are not written twice.',
    'Останнє додавання не завершилося, план не змінено. Натисніть «Додати» ще раз; страви, які вже в меню, повторно не записуються.')));
  if(state.stale)output.push(h('p',{class:'tm-error',role:'alert','data-weekly-result':''},L('计划在采用时有改动，建议已按新计划重排，请再核对后采用。','The plan changed while adopting. The suggestion was redrawn for it; check it, then adopt again.','План змінився під час додавання. Пропозицію перераховано; перевірте й додайте ще раз.')));
  const cancel=action(L('取消','Cancel','Скасувати'),()=>{if(host.live()&&!state.adopting)host.close();});
  cancel.setAttribute('data-focus','weekly-cancel');cancel.disabled=!!state.adopting;
  output.push(h('div',{class:'tm-weekly-actions tm-weekly-close'},cancel));
  return h('section',{class:'tm-card tm-weekly','data-weekly':'panel','aria-busy':busy?'true':undefined},...output);

  function row(slot:{date:string;mealType:MealType},item:WeeklyItem):HTMLElement {
    const name=itemName(item),locked=item.source==='locked';
    const source=item.source==='existing'?L('已排','In plan','У плані'):locked?L('锁定','Locked','Закріплено'):L('建议','Suggested','Пропозиція');
    // The name keeps its own line width; the source and the two actions wrap below it together when space runs out.
    const tools=h('span',{class:'tm-weekly-tools'},h('small',{class:'tm-weekly-source'},source));
    const li=h('li',{class:`tm-weekly-item ${item.source}`,'data-weekly-item':item.role,'data-weekly-key':item.key,'data-weekly-source':item.source},
      h('span',{class:'tm-weekly-role'},roleName(item.role)),
      h('span',{class:'tm-weekly-name'},h('b',{},name),item.candidate?h('small',{},`v${item.candidate.version}`):null),
      tools);
    if(item.source==='existing')return li;
    const lock=action(locked?L('已锁定','Locked','Закріплено'):L('锁定','Lock','Закріпити'),()=>{
      if(!host.live()||busy)return;
      if(locked){state.locks=state.locks.filter(pin=>!(pin.key===item.key&&pin.date===slot.date&&pin.mealType===slot.mealType));item.source='suggested';}
      else{state.locks=[...state.locks.filter(pin=>pin.key!==item.key),pinOf(slot,item)];item.source='locked';}
      host.repaint();
    });
    lock.setAttribute('aria-pressed',String(locked));lock.setAttribute('data-weekly-lock',item.key);lock.setAttribute('data-focus',`weekly-lock-${item.key}`);lock.setAttribute('aria-label',`${locked?L('取消锁定','Unlock','Відкріпити'):L('锁定','Lock','Закріпити')}: ${name}`);lock.disabled=busy;
    tools.append(lock);
    if(!locked){
      const swap=action(L('换一道','Swap','Замінити'),()=>{
        if(!host.live()||busy)return;
        keepCurrent(state);state.keep=state.keep.filter(pin=>!(pin.key===item.key));
        state.exclude=[...new Set([...state.exclude,item.key])];state.seed=newSeed();compute(host,state);host.repaint();
      });
      swap.setAttribute('data-weekly-swap',item.key);swap.setAttribute('aria-label',`${L('换一道','Swap','Замінити')}: ${name}`);swap.disabled=busy;
      tools.append(swap);
    }
    return li;
  }
  function notes(result:WeeklyResult):HTMLElement[] {
    const list:HTMLElement[]=[];
    for(const shortage of result.shortages)list.push(h('p',{class:'tm-weekly-shortage','data-weekly-shortage':shortage.role},
      shortage.role==='any'
        ?L(`荤素不限的菜：${shortage.open} 处只排上 ${shortage.filled} 处，没有更多可用的菜谱。`,`Dishes of any kind: ${shortage.filled} of ${shortage.open} places filled; no more usable recipes.`,`Страви будь-якого виду: заповнено ${shortage.filled} з ${shortage.open}; більше рецептів немає.`)
        :L(`${roleName(shortage.role)}：${shortage.open} 处只排上 ${shortage.filled} 处（可用 ${shortage.available} 道）。`,`${roleName(shortage.role)}: ${shortage.filled} of ${shortage.open} places filled (${shortage.available} usable).`,`${roleName(shortage.role)}: заповнено ${shortage.filled} з ${shortage.open} (доступно ${shortage.available}).`)));
    for(const conflict of result.conflicts)list.push(h('p',{class:'tm-error',role:'alert','data-weekly-conflict':conflict.kind},conflictText(conflict)));
    if(result.unclassified.length)list.push(h('details',{class:'tm-weekly-list','data-weekly-unclassified':String(result.unclassified.length)},
      h('summary',{},L(`${result.unclassified.length} 道已存菜谱还没有菜类（汤、荤或素），没有参与排菜。`,`${result.unclassified.length} saved ${result.unclassified.length===1?'recipe has':'recipes have'} no dish kind yet (soup, meat or vegetable) and ${result.unclassified.length===1?'was':'were'} not used.`,`Збережених рецептів без виду страви: ${result.unclassified.length}; їх не використано.`)),
      h('ul',{},...result.unclassified.map(c=>h('li',{},nameOf(c.title,c.key))))));
    if(result.unsuitable.length)list.push(h('p',{class:'tm-plan-note'},L(`另有 ${result.unsuitable.length} 道是主食、甜点或其他，不排进三菜一汤。`,`${result.unsuitable.length} more ${result.unsuitable.length===1?'is a staple, dessert or other and is':'are staples, desserts or other and are'} not used for these menus.`,`Ще ${result.unsuitable.length} — основні гарніри, десерти чи інше; у ці меню не входять.`)));
    if(result.alreadyPlanned.length)list.push(h('p',{class:'tm-plan-note'},L(`计划里已有 ${result.alreadyPlanned.length} 道，不再重复建议。`,`${result.alreadyPlanned.length} ${result.alreadyPlanned.length===1?'is':'are'} already in this plan and not suggested again.`,`Уже в плані: ${result.alreadyPlanned.length}; повторно не пропонуємо.`)));
    if(result.planRepeats.length)list.push(h('p',{class:'tm-plan-note'},L('计划里原有重复的菜，保持不动：','This plan already repeats, left as is: ','У плані вже повторюються (без змін): '),
      result.planRepeats.map(repeat=>`${itemName({role:'extra',source:'existing',key:repeat.key,row:repeat.rows[0]})} ×${repeat.rows.length}`).join(L('、',', ',', '))));
    if(state.exclude.length){
      const restore=action(L('恢复','Restore','Повернути'),()=>{if(!host.live()||busy)return;keepCurrent(state);state.exclude=[];compute(host,state);host.repaint();});
      restore.setAttribute('data-focus','weekly-restore');restore.disabled=busy;
      list.push(h('p',{class:'tm-plan-note'},L(`已换掉 ${state.exclude.length} 道，本次预览不再建议。`,`${state.exclude.length} turned down for this preview.`,`Відхилено для цього перегляду: ${state.exclude.length}.`),' ',restore));
    }
    return list;
  }
  function conflictText(conflict:WeeklyConflict):string {
    const candidate=state.pool?.find(c=>c.key===conflict.pin.key);
    const name=candidate?nameOf(candidate.title,conflict.pin.key):conflict.kind==='lock-repeat'?itemName({role:'extra',source:'existing',key:conflict.pin.key,row:conflict.rows[0]}):conflict.pin.key;
    if(conflict.kind==='lock-repeat'){const at=conflict.rows.map(where).join(L('、',', ',', '));return L(`锁定的「${name}」已排在 ${at}，没有再放进建议。`,`Locked “${name}” is already planned on ${at}; it was not added again.`,`Закріплена «${name}» уже є в плані (${at}); повторно не додано.`);}
    if(conflict.kind==='lock-duplicate')return L(`「${name}」锁定了两次，只保留 ${where(conflict.first)}。`,`“${name}” is locked twice; only ${where(conflict.first)} is kept.`,`«${name}» закріплено двічі; залишено лише ${where(conflict.first)}.`);
    if(conflict.kind==='lock-no-room')return L(`锁定的「${name}」在 ${where(conflict.pin)} 没有空位。`,`Locked “${name}” has no free place on ${where(conflict.pin)}.`,`Для закріпленої «${name}» немає місця: ${where(conflict.pin)}.`);
    const reason={missing:L('不在菜谱库里','no longer in the library','немає в бібліотеці'),unclassified:L('没有菜类','has no dish kind','без виду страви'),unsuitable:L('不是菜或汤','not a dish or soup','не страва й не суп'),excluded:L('已换掉','turned down','відхилено')}[conflict.reason];
    return L(`锁定的「${name}」现在不能用：${reason}。`,`Locked “${name}” cannot be used now: ${reason}.`,`Закріплену «${name}» зараз не можна використати: ${reason}.`);
  }
  function failuresBlock(failures:Failure[]):HTMLElement {
    const unknown=failures.filter(f=>uncertain(f.error)),refused=failures.filter(f=>!uncertain(f.error));
    const reason=(error:unknown)=>{
      const known=error instanceof KnowledgeError?error:undefined;
      return (known&&contractErrorText(known.code,lang))||known?.said(lang)[0]||known?.message||String(error);
    };
    const replace=action(L('换掉这些菜','Replace these dishes','Замінити ці страви'),()=>{
      if(!host.live()||busy)return;
      keepCurrent(state);state.keep=state.keep.filter(pin=>!state.unfixable.has(pin.key));
      state.failures=undefined;state.seed=newSeed();compute(host,state);host.repaint();
    });
    replace.setAttribute('data-focus','weekly-replace-failed');replace.disabled=busy||!refused.length;
    return h('div',{class:'tm-error tm-weekly-failures',role:'alert','data-weekly-result':''},
      h('p',{},L(`${failures.length} 道菜没能排进菜单，计划没变。`,`${failures.length} ${failures.length===1?'dish':'dishes'} could not be put on a menu; the plan is unchanged.`,`Не вдалося додати в меню страв: ${failures.length}; план не змінено.`)),
      h('ul',{},...failures.map(f=>h('li',{},`${nameOf(f.title,f.key)}：${uncertain(f.error)?L('结果还没确认','result not confirmed yet','результат ще не підтверджено'):reason(f.error)}`))),
      unknown.length?h('p',{},L('再点「采用」会用原来的请求确认，不会重复写。','Adopt again to check with the original request; nothing is written twice.','Натисніть «Додати» ще раз, щоб перевірити тим самим запитом; нічого не запишеться двічі.')):null,
      refused.length?replace:null);
  }
}
