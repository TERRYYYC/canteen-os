/**
 * Weekly suggestions on the plan page (08, ADR-0013 §5-§6). Loaded only when the cook opens it.
 *
 * The preview reads 05's catalog of saved recipes with their dish classes and the plan being edited, and writes
 * nothing. Eligibility follows docs/modules/weekly-menu-eligibility.md: the exact version first, then 05's judgment of
 * that version, from the catalog or, for a planned dish fixed at an older version, from 05's exact-version read. Every
 * version the preview places is checked read-only by the Worker, so only versions that can be fixed are
 * shown, each with the snapshot it would be fixed with. Adopting goes ahead only on the draft revision it started from,
 * when the week computed again from fresh data is the week shown, and when every version is fixed (or verified as
 * fixed) by the Worker with exactly the checked snapshot; then all rows go into the unsaved draft in one change.
 * Saving and publishing stay where they were. Inbox candidates are never offered.
 */
import './plan-weekly.css';
import {suggestWeeklyMenu,weeklyAdoption,weekChanges,plannedDish,recipeKey,validateWeeklyTemplate,
  type AnyMenuPlan,type MealType,type WeeklyCandidate,type WeeklyChangeReason,type WeeklyConflict,type WeeklyExclusion,type WeeklyItem,
  type WeeklyPin,type WeeklyPlanRow,type WeeklyResult,type WeeklyRole} from '@canteenos/core';
import type {TeamCatalog} from '../../api/team-meals';
import {KnowledgeError,type I18n} from '../../api/knowledge';
import {contractErrorText} from '../../admin/kit';
import {h} from '../../dom';
import {pick,type Lang} from '../../i18n';
import {markContent} from '../content-language';
import {displayDate} from '../../display-date';
import {action,text} from '../team-ui';
import {readKitchenCatalog,readVersionJudgment,type VersionJudgment} from './weekly-catalog';
import {archivedRecipe} from './plan-refusals';

/**
 * What fixing one exact version would do: already fixed (verified), restorable parts missing, or never fixed. `archived`:
 * the recipe is archived now, so the version only replays its history and goes into no new plan.
 */
export interface FixBasis {state:'fixed'|'repair'|'new';dishRef:string;snapshotHash:string;archived?:boolean}
/** The draft as one edit session saw it. Any edit, servings included, moves the generation. */
export interface DraftRevision {contextId:number;generation:number}
/** What the plan page lends the panel. Fixing, catalog reads and draft edits stay the page's own. */
export interface WeeklyHost {
  readonly lang:Lang;
  draft():AnyMenuPlan|null;
  catalog():TeamCatalog|null;
  request<T>(path:string):Promise<{data:T}>;
  /** Read-only check of fixing one exact version; a refusal is the Worker's verdict. */
  check(recipeId:string,version:number):Promise<FixBasis>;
  /**
   * Fixes one exact version through the Worker, only with the snapshot checked: anything else is refused before it is
   * written (`snapshot_changed`). A version fixed before is verified against its first dependencies.
   */
  fix(recipeId:string,version:number,expectedSnapshotHash:string):Promise<{dishRef:string;snapshotHash:string;archived?:boolean}>;
  /** The team catalog read now; null when this read failed, never the catalog shown before. */
  reloadCatalog():Promise<TeamCatalog|null>;
  draftRevision():DraftRevision;
  /** Appends the rows in one change, only on the given draft revision; false otherwise. */
  addRows(rows:{date:string;mealType:MealType;dishRef:string}[],at:DraftRevision):boolean;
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
  /**
   * Names in the reader's language (ADR-0013 §3; Astra's review of 7fc818b, P2): a planned dish's same-version name (06),
   * and the machine title of exactly one recipe version, from the saved-recipe list the plan page reads. Undefined when
   * none is known; then the recorded name is shown, marked. Display only.
   */
  dishName(dishRef:string):I18n|undefined;
  recipeTitle(recipeId:string,version:number):I18n|undefined;
}
interface Failure {key:string;version:number;title:I18n;error:unknown}
interface Changed {key:string;title:I18n;reason:WeeklyChangeReason|'basis';existing:boolean}
export interface WeeklyState {
  days:string[];
  meals:MealType[];
  dishes:3|4;
  meat:number;
  vegetable:number;
  seed:string;
  /** The plan code shown: the seed of the last full draw, then each swap, restore and reroll since, as the cook replays it. */
  code:string;
  /**
   * A replay, or the draw a changed setting starts, is running on a copy of the state: the week shown stays as it is
   * until it is done. `base` is the seed of the code's last whole draw, which a changed setting made meanwhile draws
   * from. `carried` is the dishes turned down that a draw still under way took from the week on the page, which a second
   * change made before it finishes draws from too; a dish let back since is not on it. `want` is the settings the cook
   * chose with that change: until the week drawn for them is put on the page, the page keeps the settings its week was
   * drawn with, and every step the cook makes meanwhile is made on that week.
   */
  pending?:{turn:number;base:string;carried?:string[];want?:Settings};
  seedInput:string;
  /** The cook's latest press. A replay or a redraw begun before a later press is left where that press put the week. */
  turn:number;
  /** Why the code typed into the field was not used: longer than the field takes, neither a code nor a seed, or a check of a dish its steps drew did not finish. */
  codeFault?:'long'|'unreadable'|'unchecked';
  /**
   * 「换一版」 or 「生成建议」 was not made: the code of the week it was to draw from, judged when it would draw, had no room
   * for another whole draw and the restore after it. Pressed while the week of a changed setting was still being drawn,
   * that is the code drawn for that setting. Said on the page until the next press.
   */
  notDrawn?:'reroll'|'generate';
  /**
   * A changed setting was not made: the week drawn for it would have put back dishes the cook turned down, and the code
   * had no room to turn them down again with the restore after it. The week, its settings, locks, code and turned-down
   * dishes stay as the cook saw them. `with` is the step pressed meanwhile, not made either. Said until the next press.
   */
  notChanged?:{with?:'reroll'|'generate'};
  pool?:WeeklyCandidate[];
  /** 05's judgments of planned dishes at versions the catalog does not list now, by `key@version`. */
  versions:Map<string,VersionJudgment>;
  loading:boolean;
  error?:unknown;
  result?:WeeklyResult;
  /** The draft rows the result was computed from. */
  basis?:string;
  locks:Lock[];
  keep:WeeklyPin[];
  exclude:string[];
  /** Read-only checks of placed versions, by `key@version`. */
  checks:Map<string,FixBasis>;
  /** Versions the Worker refused to fix, by `key@version`, with its answer. Other versions of the dish stay usable. */
  unfixable:Map<string,unknown>;
  /** Reading planned versions' judgments (`reading`), or checking placed versions. */
  verifying?:{done:number;total:number;reading?:boolean};
  /** A check whose answer did not arrive: adopting waits for a successful check. */
  checkError?:unknown;
  adopting?:{done:number;total:number};
  failures?:Failure[];
  /** What differed from the preview: nothing was adopted. */
  changed?:Changed[];
  stale?:boolean;
  /** The page was redrawn (another language, reopened) while adopting: nothing reached the draft. */
  interrupted?:boolean;
  /** The latest team catalog could not be read after fixing: nothing reached the draft. */
  catalogFailed?:boolean;
}
/** The settings a week is drawn with. */
type Settings=Pick<WeeklyState,'days'|'meals'|'dishes'|'meat'|'vegetable'>;
const settingsOf=(state:Settings):Settings=>({days:state.days,meals:state.meals,dishes:state.dishes,meat:state.meat,vegetable:state.vegetable});
/** A planned dish whose menu snapshot is not the one the Worker verifies for its version. */
const MISMATCH=Symbol('snapshot-mismatch');

const MEALS:MealType[]=['breakfast','lunch','dinner'];
/** What the code field takes. Besides a code it takes a seed as it took one before codes carried steps. */
const SEED=/^[A-Za-z0-9_.~-]{1,64}$/;
/** What the code field takes, and so the most a code shown is. */
const CODE_MAX=64;
/** A seed the page draws itself: six lower-case hexadecimal figures. Anything else typed into the field is a seed as the field took it before codes carried steps. */
const NATIVE=/^[0-9a-f]{6}$/;
/**
 * The figure before the steps of a draw, and the figure before another whole draw. Neither could be in a seed before
 * codes carried steps, which were `[A-Za-z0-9_-]`: a code is never also a seed the field took then, and a typed
 * string without them is one whole seed, as `abcdef_03` and `abcdef-oldtrial` were.
 */
const STEPS='.',DRAW='~';
const isCode=(typed:string)=>typed.includes(STEPS)||typed.includes(DRAW);
/** Whether steps can be written after a code: after a seed the page drew itself, alone or with its steps. After another typed seed they cannot be told from the seed. */
const native=(code:string)=>isCode(code)?readCode(code)!==undefined:NATIVE.test(code);
/**
 * A lock with the point it holds from on a replay: after the step `after`, the code shown when the cook made it. A
 * changed setting draws its week with every lock holding from the first dish of the draw it starts at, and `after`
 * then becomes the step before that draw; `was` keeps the point the cook made the lock at. That point is the lock's
 * own, whatever was drawn since: a code that has it, read whole, is drawn with the lock holding from after it.
 */
type Lock=WeeklyPin&{after:string;was?:string};
const idOf=(key:string,version:number)=>`${key}@${version}`;

export function newSeed():string {
  const bytes=new Uint8Array(3);crypto.getRandomValues(bytes);
  return [...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
}
/** Monday to Friday of the plan's days by default; every day when none of them is a weekday. */
export function createWeeklyState(days:readonly string[]):WeeklyState {
  const weekdays=days.filter(day=>{const d=new Date(`${day}T12:00:00Z`).getUTCDay();return d>=1&&d<=5;});
  return {days:weekdays.length?weekdays:[...days],meals:['lunch'],dishes:3,meat:1,vegetable:1,seed:newSeed(),code:'',seedInput:'',turn:0,loading:false,
    locks:[],keep:[],exclude:[],checks:new Map(),unfixable:new Map(),versions:new Map()};
}
const PLACE='0123456789abcdefghijklmnopqrstuvwxyz';
type Place={slot:number;place:number};
/**
 * One step of a plan code. `reroll` draws the whole week with its seed, the dishes turned down so far left out; `swap`
 * draws one place again with the other suggestions kept; `restore` lets the turned-down dishes back in and draws nothing.
 * `through` is the code up to and including the step: a swap draws with it, so the same code draws the same dish again.
 */
type CodeStep={kind:'reroll';seed:string;through:string}|{kind:'swap';slot:number;place:number;through:string}|{kind:'restore';through:string};
/**
 * `seed[.swaps…R…][~seed[.swaps…R…]]…`, every seed the page's own. `~` starts another whole draw, whose turned-down
 * dishes stay turned down. A string without `.` or `~` is no code: typed in, it draws one whole week under its own
 * name, as the field took it before codes carried steps.
 */
function readCode(code:string):CodeStep[]|undefined {
  if(!SEED.test(code)||!isCode(code))return undefined;
  const steps:CodeStep[]=[];let from=0;
  for(const segment of code.split(DRAW)){
    const parts=segment.split(STEPS),base=parts[0],ops=parts[1];
    if(parts.length>2||!base||!NATIVE.test(base))return undefined;
    steps.push({kind:'reroll',seed:base,through:code.slice(0,from+base.length)});
    for(let i=0;ops&&i<ops.length;){
      const mark=ops[i],next=ops[i+1];
      if(mark==='R'){steps.push({kind:'restore',through:code.slice(0,from+base.length+1+i+1)});i+=1;continue;}
      // A meal from 36 on is `S` and two figures: 36 figures cannot hold a month of three meals a day.
      if(mark==='S'){
        const tens=ops[i+1],ones=ops[i+2],place=ops[i+3];
        if(!tens||!ones||!place||![tens,ones,place].every(figure=>PLACE.includes(figure)))return undefined;
        steps.push({kind:'swap',slot:PLACE.indexOf(tens)*PLACE.length+PLACE.indexOf(ones),place:PLACE.indexOf(place),through:code.slice(0,from+base.length+1+i+4)});i+=4;continue;
      }
      if(!mark||!next||!PLACE.includes(mark)||!PLACE.includes(next))return undefined;
      steps.push({kind:'swap',slot:PLACE.indexOf(mark),place:PLACE.indexOf(next),through:code.slice(0,from+base.length+1+i+2)});i+=2;
    }
    from+=segment.length+1;
  }
  return steps;
}
/** The slot of a day and meal among the week's slots, and the line of the first dish `find` takes to it; -1 where either is not there. */
function placeIn(result:WeeklyResult|undefined,date:string,mealType:MealType,find:(item:WeeklyItem)=>boolean):Place{
  const slot=result?.slots.findIndex(entry=>entry.date===date&&entry.mealType===mealType)??-1;
  const place=result?.slots[slot]?.items.findIndex(find)??-1;
  return {slot,place};
}
/** The place a shown dish is at in the code: its day and meal among the week's slots, then its line within them. */
const placeOf=(result:WeeklyResult|undefined,where:{date:string;mealType:MealType},item:WeeklyItem):Place|undefined=>{
  const at=placeIn(result,where.date,where.mealType,shown=>shown===item);
  return at.slot<0||at.place<0?undefined:at;
};
/** The code with more steps of its last draw at its end: after its `.`, or after one that starts them. */
const grown=(code:string,step:string)=>`${code}${code.lastIndexOf(STEPS)>code.lastIndexOf(DRAW)?'':STEPS}${step}`;
/** The code with another whole draw at its end. */
const joined=(code:string,seed:string)=>`${code}${DRAW}${seed}`;
/** Puts a step at the end of the code shown. */
const extendCode=(state:WeeklyState,step:string)=>grown(state.code||state.seed,step);
/**
 * Whether a step fits after a code: with the step, and the restore that may follow it, the code stays within what the
 * field takes, so the cook can always let the turned-down dishes back in. Another whole draw starts its steps over,
 * where a restore needs the `.` too.
 */
const fits=(code:string,step:string)=>grown(grown(code,step),'R').length<=CODE_MAX;
/** Whether another whole draw with its six-figure seed fits after a code. */
const rerollFits=(code:string)=>grown(joined(code,'000000'),'R').length<=CODE_MAX;
/**
 * The code another whole draw with `seed` makes of the code of `work`, judged on that code at the moment the draw is made:
 * with dishes turned down it joins the code, when it and the restore after it fit; with none turned down, or after a seed
 * that is not the page's own, it starts a code of its own. Undefined when it does not fit: 「换一版」 and 「生成建议」 then
 * draw nothing, as neither is offered on such a code. Pressed while the week of a changed setting is still being drawn,
 * both are judged on the code drawn for that setting, which may be longer than the one they were pressed on.
 */
const drawnCode=(work:WeeklyState,seed:string):string|undefined=>!work.exclude.length||!native(work.code)?seed:rerollFits(work.code)?joined(work.code,seed):undefined;
/** The figures of a swap in the code: its meal and its line. A meal from 36 on is written with `S` and two, so every swap the page shows can be written. */
const swapStep=(at:Place)=>at.slot<PLACE.length?`${PLACE.charAt(at.slot)}${PLACE.charAt(at.place)}`:`S${PLACE.charAt(Math.floor(at.slot/PLACE.length))}${PLACE.charAt(at.slot%PLACE.length)}${PLACE.charAt(at.place)}`;
/** Draws one place again: the other suggestions stay, the dish shown there is turned down for this preview. */
function swapPlace(host:WeeklyHost,state:WeeklyState,at:Place):boolean{
  const item=state.result?.slots[at.slot]?.items[at.place];
  if(!item||!(item.source==='suggested'||item.source==='kept')||!item.candidate)return false;
  state.keep=pinsOf(state.result).filter(pin=>!(pin.key===item.key));
  state.exclude=[...new Set([...state.exclude,item.key])];state.seed=state.code;refresh(host,state);return true;
}
/** Turns the dish at `at` down and draws its place again. The swap is written into the code first: the code is what it draws with. */
function swapAt(host:WeeklyHost,state:WeeklyState,at:Place):boolean{
  if(at.slot<0||at.place<0||at.slot>=PLACE.length*PLACE.length||at.place>=PLACE.length)return false;
  const step=swapStep(at);
  // A swap the code shown has no room for is not made: the code shown always draws the week shown.
  if(!fits(state.code||state.seed,step))return false;
  state.code=extendCode(state,step);
  return swapPlace(host,state,at);
}
/** Forgets what was kept and what went wrong, for a whole new draw with `seed`. */
function startDraw(state:WeeklyState,seed:string):void{
  state.keep=[];state.seed=seed;state.failures=undefined;state.changed=undefined;state.stale=false;
}
/** Draws the whole week again with `seed`: nothing kept, the dishes turned down so far left out. */
function drawWeek(host:WeeklyHost,state:WeeklyState,seed:string):void{
  startDraw(state,seed);refresh(host,state);
}
/** Lets the turned-down dishes back in. The week shown stays as it is. */
function restoreDishes(host:WeeklyHost,state:WeeklyState):void{
  state.keep=pinsOf(state.result);state.exclude=[];refresh(host,state);
}
/**
 * The last whole draw of a code: its seed, the code up to it, and the code before it (`start`), from whose end on the
 * draw holds every lock. A changed setting draws from it again.
 */
function lastDraw(code:string):{seed:string;through:string;start:string}|undefined {
  const steps=readCode(code);let last:{seed:string;through:string;start:string}|undefined,start='';
  for(const step of steps??[]){if(step.kind==='reroll')last={seed:step.seed,through:step.through,start};start=step.through;}
  return last;
}
/**
 * The locks for the week a changed setting drew, which starts at the whole draw after `start`: on this line each holds
 * from `start` on, and keeps the point the cook made it at in `was`.
 */
const heldFrom=(start:string,locks:Lock[]):Lock[]=>locks.map(lock=>({...lock,after:start,...(lock.was===undefined?{was:lock.after}:{})}));
/**
 * The settings a changed setting chose, taken by the state that draws the week for them: with them go the locks of a day
 * or a meal that is no longer chosen, so that the settings, the locks and the week reach the page together or not at all.
 */
const taking=(state:WeeklyState,want:Settings):void=>{
  Object.assign(state,want);state.locks=state.locks.filter(lock=>want.days.includes(lock.date)&&want.meals.includes(lock.mealType));
};
/**
 * Where a dish the cook may draw again is on the week shown, on any meal of the plan; undefined when it is not on it.
 * Its line is one figure, as in the code.
 */
function placeOfDish(state:WeeklyState,key:string):Place|undefined {
  for(let slot=0;slot<(state.result?.slots.length??0);slot++){
    const place=state.result?.slots[slot]?.items.findIndex(item=>item.key===key&&(item.source==='suggested'||item.source==='kept'))??-1;
    if(place>=0&&place<PLACE.length)return {slot,place};
  }
  return undefined;
}
/**
 * Waits for the checks under way to be over and makes those the week shown still calls for: the week is then the one
 * the cook saw between two presses. False when a check did not finish: the week is then not known to go on a menu.
 */
async function settled(host:WeeklyHost,state:WeeklyState):Promise<boolean> {
  while(state.verifying)await new Promise<void>(resolve=>setTimeout(resolve,0));
  if(host.live())await verify(host,state);
  return host.live()&&state.checkError===undefined;
}
/**
 * Draws a whole draw of a code with the settings as they are now, the way a replay starts, and lets its checks finish.
 * False when nothing was drawn, or, for a replay, when a check did not finish: a step of a replay is made on a week
 * known to go on a menu, while the draw of a changed setting goes on, and the page then says that a check did not finish.
 */
async function drawWhole(host:WeeklyHost,state:WeeklyState,first:{seed:string;through:string},replay=false):Promise<boolean> {
  state.code=first.through;state.exclude=[];
  if(!state.pool){await generate(host,state,first.seed);if(!host.live()||!state.pool)return false;}
  else{
    // The first draw as the cook saw it, with nothing refused yet. What the Worker refused since goes out right
    // after, the way it goes out when the page learns of it, and the rest stays where it was.
    const refused=state.unfixable;state.unfixable=new Map();
    startDraw(state,first.seed);compute(host,state);
    state.unfixable=refused;
    if(refused.size){state.keep=pinsOf(state.result).filter(pin=>!refused.has(idOf(pin.key,pin.version)));compute(host,state);}
  }
  // The checks of the first draw are over before the cook's steps run, as they were when the cook clicked.
  const checked=await settled(host,state);
  return host.live()&&(!replay||checked);
}
/** The state for one run on a copy: its own lists and maps, and no checks under way. */
const copy=(state:WeeklyState):WeeklyState=>({...state,locks:state.locks.map(lock=>({...lock})),keep:[...state.keep],exclude:[...state.exclude],
  checks:new Map(state.checks),unfixable:new Map(state.unfixable),versions:new Map(state.versions),verifying:undefined,checkError:undefined,pending:undefined});
/** What a run on a copy may put on the page. The checks under way and the count of presses stay the page's own. */
const PUT=['code','seed','pool','versions','loading','error','result','basis','locks','keep','exclude','checks','unfixable','checkError','failures','changed','stale','notDrawn'] as const;
/**
 * Runs a replay, or the draw a changed setting starts, on a copy of the state, and puts the week it drew on the page
 * when no press or input has come since. One that could not be carried out, or was set aside by a later press,
 * leaves the week, the locks and the code as they are; one whose check did not finish is `unchecked`. `base`, the seed
 * of the code's last whole draw, is on the state while it runs: a changed setting made meanwhile draws from it, as it
 * does from the week on the page. `carried` is kept with it for a second change made before it is done. The settings
 * a changed setting chose (`want`) are put on the page with the week drawn for them, not before.
 */
async function aside(host:WeeklyHost,state:WeeklyState,base:string,run:(work:WeeklyState)=>Promise<boolean>,carried:readonly string[]=[],want?:Settings):Promise<'drawn'|'failed'|'unchecked'|'set aside'> {
  const turn=state.turn,work=copy(state);
  state.pending={turn,base,carried:[...carried],...(want?{want}:{})};host.repaint();
  try{
    // The checks under way finish first: the copy starts from what they say.
    while(state.verifying){if(turn!==state.turn||!host.live())return 'set aside';await new Promise<void>(resolve=>setTimeout(resolve,0));}
    if(turn!==state.turn||!host.live())return 'set aside';
    const drawn=await run(work);
    if(turn!==state.turn||!host.live())return 'set aside';
    if(!drawn){
      // Nothing could be read for the page: said there, and the week stays as it is. A check that did not finish is
      // said by the one that asked for the run; the week stays as it is.
      if(work.error!==undefined&&!work.pool){Object.assign(state,{error:work.error});return 'failed';}
      return work.checkError===undefined?'failed':'unchecked';
    }
    Object.assign(state,Object.fromEntries(PUT.map(key=>[key,work[key]])),{pending:undefined},want);
    return 'drawn';
  }finally{
    if(state.pending?.turn===turn)state.pending=undefined;
    if(host.live())host.repaint();
  }
}
/**
 * Draws the week a plan code stands for, step by step from its first seed, the way the cook's clicks went: each step
 * on the week as it stands once its checks are over. A lock holds from after the step the cook made it after, when
 * that is a step of this code, read whole: made on a dish that a swap drew at its place, it must not hold that place
 * when an earlier swap draws it again. That point is the lock's own whatever was drawn since the lock was made: another
 * code drawn in between, or a changed setting made from that week, does not take it from the lock. A changed setting
 * that drew the week on the page moved the lock to the first dish of its whole draw; for a code of the line on the
 * page (`line`) alone the lock holds from there when the code does not have the step the cook made it after. A lock
 * made after anything the code does not have holds from the first dish on, as it does on any other week; the figures
 * of another seed that begins like the code are not a step of it.
 * False when a step could not be made, or a check of the week it stands on did not finish; nothing reaches the page.
 */
async function replayCode(host:WeeklyHost,state:WeeklyState,steps:CodeStep[],line:boolean):Promise<boolean> {
  const first=steps[0];
  if(!first||first.kind!=='reroll')return false;
  // The locks as the cook made them are what the page keeps; for this run alone each holds from its point on the line drawn.
  const made=state.locks,whole=new Set(steps.map(step=>step.through));
  const locks=made.map(lock=>{const pressed=lock.was??lock.after,at=whole.has(pressed)?pressed:line&&lock.was!==undefined?lock.after:'';return {...lock,after:whole.has(at)?at:''};});
  const holding=(through:string)=>locks.filter(lock=>through.startsWith(lock.after));
  state.locks=holding('');
  if(!await drawWhole(host,state,first,true))return false;
  // The code the last step was drawn from: a lock made from it on was in none of the draws.
  let before='';
  for(const step of steps.slice(1)){
    if(!host.live())return false;
    state.locks=holding(state.code);
    before=state.code;state.code=step.through;
    if(step.kind==='reroll')drawWeek(host,state,step.seed);
    else if(step.kind==='restore')restoreDishes(host,state);
    else if(!swapPlace(host,state,step))return false;
    // No step is made on a week a check of which did not finish.
    if(!(await settled(host,state)))return false;
  }
  state.locks=made;
  // The locks made from the last step on were in none of the draws. As when the cook pressed 「锁定」 on the week as it
  // stood, each marks its dish where it is and the week does not move. One whose dish is not there as the cook locked
  // it is said by a draw with every lock holding, as any other draw says it: its dish is then kept nowhere, in no version.
  const unmet:Lock[]=[];
  for(const lock of locks.filter(lock=>!before.startsWith(lock.after))){const item=holdsLock(state.result,lock);if(item)item.source='locked';else unmet.push(lock);}
  if(unmet.length){state.keep=pinsOf(state.result).filter(pin=>!unmet.some(lock=>lock.key===pin.key));compute(host,state);}
  return settled(host,state);
}
/** The item of the week shown that is a lock's dish as the cook locked it: in its meal, at its version and its judgment. */
const holdsLock=(result:WeeklyResult|undefined,lock:Lock)=>result?.slots.find(slot=>slot.date===lock.date&&slot.mealType===lock.mealType)?.items.find(entry=>
  (entry.source==='suggested'||entry.source==='kept')&&!!entry.candidate&&entry.key===lock.key&&entry.candidate.version===lock.version&&(lock.role===undefined||lock.role===entry.role)
  &&(lock.fingerprint===undefined||lock.fingerprint===entry.candidate.judgment?.fingerprint));
const fingerprint=(draft:AnyMenuPlan|null)=>JSON.stringify(draft?.meals.map(meal=>[meal.date,meal.mealType,meal.dishRef])??null);
const templateOf=(state:Settings)=>({dishes:state.dishes,soups:1,meat:state.meat,vegetable:state.vegetable});
/** The place a dish was shown at among the places of its role in its meal: a kept dish goes back there, and the two free dishes of a four-dish meal do not change places. */
const placeShown=(slot:WeeklyResult['slots'][number],item:WeeklyItem)=>slot.items.slice(0,slot.items.indexOf(item)).filter(other=>other.role===item.role).length;
const pinOf=(slot:WeeklyResult['slots'][number],item:WeeklyItem):WeeklyPin=>({date:slot.date,mealType:slot.mealType,key:item.key,version:item.candidate!.version,
  ...(item.candidate?.judgment?{fingerprint:item.candidate.judgment.fingerprint}:{}),...(item.role!=='extra'?{role:item.role,at:placeShown(slot,item)}:{})});
/** Suggested and kept places as pins at the version and judgment shown; locks stay in the lock list. */
const pinsOf=(result:WeeklyResult|undefined)=>result?result.slots.flatMap(slot=>slot.items.filter(item=>(item.source==='suggested'||item.source==='kept')&&item.candidate).map(item=>pinOf(slot,item))):[];
const placed=(result:WeeklyResult|undefined)=>result?result.slots.flatMap(slot=>slot.items.filter(item=>item.source!=='existing'&&item.candidate)):[];
interface Checkable {id:string;recipeId:string;version:number;dishRef?:string}
/** Every version that counts in the week: placed ones, and planned saved recipes that fill a place. */
function checkable(result:WeeklyResult|undefined):Checkable[] {
  const out=new Map<string,Checkable>();
  for(const item of result?.slots.flatMap(slot=>slot.items)??[]){
    if(item.source!=='existing'&&item.candidate)out.set(idOf(item.key,item.candidate.version),{id:idOf(item.key,item.candidate.version),recipeId:item.candidate.recipeId,version:item.candidate.version});
    else if(item.source==='existing'&&item.role!=='extra'&&item.row?.version!==undefined&&item.key.startsWith(RECIPE))
      out.set(idOf(item.key,item.row.version),{id:idOf(item.key,item.row.version),recipeId:item.key.slice(RECIPE.length),version:item.row.version,dishRef:item.row.dishRef});
  }
  return [...out.values()];
}
/**
 * Whether a checked version may count: a new one unless its recipe is archived; a planned one only when it is fixed,
 * not archived, and the menu holds the very snapshot the Worker verifies for it. The reason is kept with the version.
 */
function blockedBy(host:WeeklyHost,entry:Checkable,basis:FixBasis):unknown {
  if(basis.archived)return archivedRecipe();
  if(entry.dishRef===undefined)return undefined;
  const menu=(host.catalog()?.dishes[entry.dishRef]?.provenance as {snapshotHash?:string}|undefined)?.snapshotHash;
  return basis.state!=='fixed'||basis.snapshotHash!==menu?MISMATCH:undefined;
}
/**
 * Adopting: the planned versions that fill a place are checked again read-only, against the catalog the page holds now.
 * Ones that no longer hold are kept on the plan and stop counting; an answer that did not arrive stops the adoption.
 */
async function recheckPlanned(host:WeeklyHost,state:WeeklyState,result:WeeklyResult|undefined):Promise<{blocked:string[];error?:unknown}> {
  const blocked:string[]=[];
  for(const entry of checkable(result).filter(item=>item.dishRef!==undefined)){
    const finish=host.begin();let failed=false;
    try{
      const basis=await host.check(entry.recipeId,entry.version);
      state.checks.set(entry.id,basis);
      const reason=blockedBy(host,entry,basis);
      if(reason!==undefined){state.unfixable.set(entry.id,reason);blocked.push(entry.id);}
    }catch(error){
      failed=true;
      if(uncertain(error)||!(error instanceof KnowledgeError))return {blocked,error};
      state.unfixable.set(entry.id,error);blocked.push(entry.id);
    }finally{finish(failed);}
  }
  return {blocked};
}
const uncertain=(error:unknown)=>error instanceof KnowledgeError&&(error.uncertain||error.code==='session_changed');

const RECIPE=recipeKey('');
const plannedOf=(meal:{dishRef:string},catalog:TeamCatalog|null)=>
  plannedDish(meal.dishRef,catalog?.dishes[meal.dishRef]?.provenance as {source?:string;recipeId?:string;recipeVersion?:number}|undefined);
const judgedIn=(read:VersionJudgment|undefined)=>read&&'judgment' in read?read.judgment:undefined;
/**
 * The plan's rows, each judged only at the version it fixed: 05's catalog judgment when the catalog lists that version,
 * otherwise 05's answer for that exact version. A row without one stays and is not counted in a place.
 */
function planRows(draft:AnyMenuPlan,catalog:TeamCatalog|null,pool:readonly WeeklyCandidate[],versions:ReadonlyMap<string,VersionJudgment>,blocked:ReadonlyMap<string,unknown>):WeeklyPlanRow[] {
  const byKey=new Map(pool.map(candidate=>[candidate.key,candidate]));
  return draft.meals.map((meal,index)=>{
    const {key,version}=plannedOf(meal,catalog),listed=byKey.get(key);
    // A planned version whose fixed snapshot the Worker cannot verify counts like one without a judgment: it stays.
    const judgment=version===undefined||blocked.has(idOf(key,version))?undefined
      :listed?.version===version?listed.judgment:judgedIn(versions.get(idOf(key,version)));
    return {date:meal.date,mealType:meal.mealType,dishRef:meal.dishRef,key,index,...(version!==undefined?{version}:{}),
      ...(judgment&&version!==undefined&&judgment.version===version?{judgment}:{})};
  });
}
/** Planned saved recipes fixed at a version the catalog does not list now (the recipe moved on or left the catalog). */
function versionsWanted(draft:AnyMenuPlan|null,catalog:TeamCatalog|null,pool:readonly WeeklyCandidate[]):{id:string;recipeId:string;version:number}[] {
  const listed=new Map(pool.map(candidate=>[candidate.key,candidate.version])),wanted=new Map<string,{id:string;recipeId:string;version:number}>();
  for(const meal of draft?.meals??[]){
    const {key,version}=plannedOf(meal,catalog);
    if(version===undefined||!key.startsWith(RECIPE)||listed.get(key)===version)continue;
    const id=idOf(key,version);
    if(!wanted.has(id))wanted.set(id,{id,recipeId:key.slice(RECIPE.length),version});
  }
  return [...wanted.values()];
}

/** The week for these recipes and pins on the current draft. A version the Worker refused counts as not fixable. */
function resultFor(host:WeeklyHost,state:WeeklyState,pool:readonly WeeklyCandidate[]|undefined,keep:readonly WeeklyPin[],versions:ReadonlyMap<string,VersionJudgment>=state.versions):WeeklyResult|undefined {
  const draft=host.draft();
  if(!draft||!pool||validateWeeklyTemplate(templateOf(state))||!state.days.length||!state.meals.length)return undefined;
  const candidates=pool.map(candidate=>state.unfixable.has(idOf(candidate.key,candidate.version))?{...candidate,fixable:false}:candidate);
  const slots=state.days.flatMap(date=>state.meals.map(mealType=>({date,mealType})));
  return suggestWeeklyMenu({slots,template:templateOf(state),candidates,plan:planRows(draft,host.catalog(),pool,versions,state.unfixable),
    locks:state.locks.filter(lock=>state.days.includes(lock.date)&&state.meals.includes(lock.mealType)),keep,exclude:state.exclude,seed:state.seed});
}
function compute(host:WeeklyHost,state:WeeklyState):void {
  state.result=resultFor(host,state,state.pool,state.keep);
  state.basis=fingerprint(host.draft());
}
/** Recompute, then check every newly placed version. */
function refresh(host:WeeklyHost,state:WeeklyState):void {compute(host,state);void verify(host,state);}

/**
 * Reads the judgment of every planned version the draft gained since the last read, then checks each placed version
 * once, one at a time. A refused version leaves the week (only that version) and the places shown stay where they were;
 * the newly drawn ones are checked in the next round. One run at a time picks up changes.
 */
async function verify(host:WeeklyHost,state:WeeklyState):Promise<void> {
  if(state.verifying)return;
  state.checkError=undefined;
  try{
    for(let round=0;round<100;round++){
      const unread=state.pool?versionsWanted(host.draft(),host.catalog(),state.pool).filter(want=>!state.versions.has(want.id)):[];
      if(unread.length){
        state.verifying={done:0,total:unread.length,reading:true};host.repaint();
        for(const want of unread){
          const finish=host.begin();let failed=false;
          try{state.versions.set(want.id,await readVersionJudgment(host.request,want.recipeId,want.version));}
          catch(error){failed=true;state.checkError=error;return;}
          finally{finish(failed);}
          if(!host.live())return;
          state.verifying.done++;host.repaint();
        }
        compute(host,state);
      }
      const pending=checkable(state.result).filter(entry=>!state.checks.has(entry.id)&&!state.unfixable.has(entry.id));
      if(!pending.length)return;
      state.verifying={done:0,total:pending.length};host.repaint();
      let refused=false;
      for(const entry of pending){
        const {id,recipeId,version}=entry;
        const finish=host.begin();let failed=false;
        try{
          const basis=await host.check(recipeId,version);
          state.checks.set(id,basis);
          const reason=blockedBy(host,entry,basis);
          if(reason!==undefined){state.unfixable.set(id,reason);refused=true;}
        }
        catch(error){
          failed=true;
          if(uncertain(error)||!(error instanceof KnowledgeError)){state.checkError=error;return;}
          state.unfixable.set(id,error);refused=true;
        }finally{finish(failed);}
        if(!host.live())return;
        state.verifying.done++;host.repaint();
      }
      if(refused){state.keep=pinsOf(state.result).filter(pin=>!state.unfixable.has(idOf(pin.key,pin.version)));compute(host,state);}
    }
  }finally{state.verifying=undefined;host.repaint();}
}

/** 05's catalog, then 05's judgment of each version the draft fixed that the catalog does not list now. */
async function readPool(host:WeeklyHost):Promise<{pool:WeeklyCandidate[];versions:Map<string,VersionJudgment>}> {
  const finish=host.begin();let failed=false;
  try{
    const pool=await readKitchenCatalog(host.request),versions=new Map<string,VersionJudgment>();
    for(const want of versionsWanted(host.draft(),host.catalog(),pool))versions.set(want.id,await readVersionJudgment(host.request,want.recipeId,want.version));
    return {pool,versions};
  }
  catch(error){failed=true;throw error;}
  finally{finish(failed);}
}
async function generate(host:WeeklyHost,state:WeeklyState,seed:string):Promise<void> {
  const code=drawnCode(state,seed);
  if(code===undefined){state.notDrawn='generate';host.repaint();return;}
  state.loading=true;state.error=undefined;host.repaint();
  try{const read=await readPool(host);state.pool=read.pool;state.versions=read.versions;}
  catch(error){state.error=error;state.pool=undefined;state.versions=new Map();state.result=undefined;}
  finally{state.loading=false;}
  if(!host.live())return;
  // Fresh recipes, fresh checks: what the Worker says now decides.
  state.seed=seed;state.code=code;state.keep=[];state.failures=undefined;state.changed=undefined;state.stale=false;state.checks.clear();state.unfixable.clear();
  if(state.pool)refresh(host,state);
  host.repaint();
}

async function adopt(host:WeeklyHost,state:WeeklyState):Promise<void> {
  const result=state.result;if(!result||state.adopting||state.verifying||state.checkError)return;
  const rows=weeklyAdoption(result);if(!rows.length)return;
  const expected=new Map(rows.map(row=>[idOf(row.key,row.version),state.checks.get(idOf(row.key,row.version))]));
  if([...expected.values()].some(basis=>!basis))return;
  const titleOf=(key:string)=>(state.pool?.find(c=>c.key===key)?.title)??{};
  const at=host.draftRevision();
  if(!host.claim())return;
  state.adopting={done:0,total:rows.length};state.failures=undefined;state.changed=undefined;state.stale=false;state.interrupted=false;state.catalogFailed=false;host.repaint();
  // The week adopted is the week shown: the same draft revision, and the same week computed again from fresh data,
  // rows already planned included. Anything else redraws for the cook to look at and adopts nothing.
  // The draft is still the revision the cook pressed adopt on; asked again after every wait, never before one only.
  const sameDraft=(fresh?:{pool:WeeklyCandidate[];versions:Map<string,VersionJudgment>})=>{
    const now=host.draftRevision();
    if(now.contextId===at.contextId&&now.generation===at.generation)return true;
    if(fresh){state.pool=fresh.pool;state.versions=fresh.versions;}
    state.keep=pinsOf(state.result);refresh(host,state);state.stale=true;return false;
  };
  const stillHolds=async()=>{
    let fresh:{pool:WeeklyCandidate[];versions:Map<string,VersionJudgment>};
    try{fresh=await readPool(host);}catch(error){state.error=error;return false;}
    if(!host.live()){state.interrupted=true;return false;}
    if(!sameDraft(fresh))return false;
    const keep=pinsOf(result);
    let again=resultFor(host,state,fresh.pool,keep,fresh.versions);
    // The planned dishes that fill places are verified again now, not taken from the preview's checks.
    const planned=await recheckPlanned(host,state,again);
    if(!host.live()){state.interrupted=true;return false;}
    if(planned.error){state.checkError=planned.error;return false;}
    // The last wait before writing is over: the draft and its context are checked once more.
    if(!sameDraft(fresh))return false;
    if(planned.blocked.length)again=resultFor(host,state,fresh.pool,keep,fresh.versions);
    const changes=again?weekChanges(result,again,fresh.pool):[];
    if(again&&!changes.length)return true;
    state.pool=fresh.pool;state.versions=fresh.versions;state.keep=keep;state.result=again;state.basis=fingerprint(host.draft());void verify(host,state);
    const lost=new Set(planned.blocked.map(id=>id.slice(0,id.lastIndexOf('@'))));
    state.changed=changes.map(change=>({key:change.key,title:titleOf(change.key),reason:change.existing&&lost.has(change.key)?'basis' as const:change.reason,existing:change.existing}));
    return false;
  };
  const refs=new Map<string,string>(),failures:Failure[]=[],moved:typeof rows=[];
  try{
    if(!await stillHolds())return;
    // One at a time: each version goes through the Worker, fixed or verified, with its own key.
    for(const row of rows){
      const want=expected.get(idOf(row.key,row.version))!;
      // An edit of the draft meanwhile stops the adoption before the next write; the edit stands.
      if(!sameDraft())return;
      try{
        const got=await host.fix(row.recipeId,row.version,want.snapshotHash);
        // The version goes on the menu exactly as the preview checked it, or not at all; an archived recipe never.
        if(got.archived)failures.push({key:row.key,version:row.version,title:titleOf(row.key),error:archivedRecipe()});
        else if(got.dishRef!==want.dishRef||got.snapshotHash!==want.snapshotHash)moved.push(row);else refs.set(row.key,got.dishRef);
      }catch(error){
        // Refused before writing: what it would be fixed with changed since the check. Look again; nothing was written.
        if(error instanceof KnowledgeError&&error.code==='snapshot_changed')moved.push(row);
        else failures.push({key:row.key,version:row.version,title:titleOf(row.key),error});
      }
      state.adopting.done++;
      // Only the page that was pressed applies the result; the page shown now continues with its own press.
      if(!host.live()){state.interrupted=true;return;}
      host.repaint();
    }
    const catalog=await host.reloadCatalog();
    if(!host.live()){state.interrupted=true;return;}
    // The final check consumes this read only.
    if(!catalog&&!failures.length&&!moved.length){state.catalogFailed=true;return;}
    if(failures.length){
      for(const failure of failures)if(!uncertain(failure.error))state.unfixable.set(idOf(failure.key,failure.version),failure.error);
      state.failures=failures;return;
    }
    if(moved.length){
      // Fixed with other ingredient or technique revisions than the preview checked: look again before adopting.
      for(const row of moved)state.checks.delete(idOf(row.key,row.version));
      state.changed=moved.map(row=>({key:row.key,title:titleOf(row.key),reason:'basis' as const,existing:false}));
      void verify(host,state);return;
    }
    const inCatalog=rows.every(row=>{
      const dish=catalog?.dishes[refs.get(row.key)!],source=dish?.provenance as {source?:string;snapshotHash?:string}|undefined;
      return source?.source==='knowledge'&&source.snapshotHash===expected.get(idOf(row.key,row.version))!.snapshotHash;
    });
    if(!inCatalog){state.stale=true;return;}
    // Fixing takes time: the week and the draft revision are checked once more right before the draft changes.
    if(!await stillHolds())return;
    if(!host.addRows(rows.map(row=>({date:row.date,mealType:row.mealType,dishRef:refs.get(row.key)!})),at)){state.keep=pinsOf(state.result);refresh(host,state);state.stale=true;return;}
    host.close(rows.length);
  // repaint() draws whichever plan page is current, so a page opened meanwhile shows how this ended.
  }finally{state.adopting=undefined;host.release();host.repaint();}
}

/** The panel. Rebuilt on each paint from the state above; the page restores focus by data-focus. */
export function renderWeekly(host:WeeklyHost,state:WeeklyState,days:readonly string[]):HTMLElement {
  const {lang}=host,L=(zh:string,en:string,uk:string)=>lang==='zh'?zh:lang==='en'?en:uk;
  const draft=host.draft();
  // The draft changed under an open preview: keep what fits and draw the rest again.
  if(state.result&&!state.adopting&&state.basis!==fingerprint(draft)){state.keep=pinsOf(state.result);refresh(host,state);}
  const result=state.result,busy=state.loading||!!state.adopting;
  // Every press is a new turn: a replay or a redraw begun before a later press is left where that press put the week.
  const act=(label:Parameters<typeof action>[0],fn:()=>void,primary?:boolean)=>action(label,()=>{state.turn++;state.notDrawn=undefined;state.notChanged=undefined;fn();},primary);
  const codeNow=state.code||result?.seed||'';
  // A step that does not fit after the code shown is not offered, and after a seed that is not the page's own no step
  // is: the code shown always draws the week shown.
  const rerollLimited=!!result&&state.exclude.length>0&&native(codeNow)&&!rerollFits(codeNow);
  const swapLimited=!!result&&(!native(codeNow)||result.slots.some(slot=>slot.items.some(item=>{
    if(item.source!=='suggested'&&item.source!=='kept')return false;
    const where=placeOf(result,slot,item);return !!where&&!fits(codeNow,swapStep(where));
  })));
  const roleName=(role:WeeklyRole|'extra')=>({meat:L('荤菜','Meat','М’ясна'),vegetable:L('素菜','Vegetable','Овочева'),any:L('不限','Any','Будь-яка'),soup:L('汤','Soup','Суп'),extra:L('另有','Extra','Додатково')})[role];
  const gapText=(role:WeeklyRole)=>({meat:L('缺荤菜','No meat dish','Бракує м’ясної страви'),vegetable:L('缺素菜','No vegetable dish','Бракує овочевої страви'),
    any:L('缺一道菜（荤素不限）','No dish of any kind','Бракує страви (будь-якої)'),soup:L('缺汤','No soup','Бракує супу')})[role];
  const nameOf=(title:I18n|undefined,fallback:string)=>pick(title,lang)||title?.zh||title?.en||title?.uk||fallback;
  // A suggestion is named by the machine title of exactly its version, a planned dish by its same-version name; the recorded
  // name otherwise. A recipe known only by its key (a change, a failure) is named at the version given, or the one in the pool.
  const titleAt=(key:string,title:I18n,version?:number)=>{const c=state.pool?.find(x=>x.key===key);return nameOf((c?host.recipeTitle(c.recipeId,version??c.version):undefined)??title,key);};
  const candidateName=(c:WeeklyCandidate)=>nameOf(host.recipeTitle(c.recipeId,c.version)??c.title,c.key);
  const itemName=(item:WeeklyItem)=>item.candidate?candidateName(item.candidate):nameOf(item.row?host.dishName(item.row.dishRef):undefined,item.row?.dishRef??item.key);
  /** A name as shown: recorded Chinese on an English or Ukrainian page is marked; the text is never changed. */
  const named=(name:string,tag:'span'|'b'='span')=>markContent(h(tag,{},name),name,lang);
  const where=(slot:{date:string;mealType:MealType})=>`${displayDate(slot.date,lang,{weekday:true})} · ${text(lang,slot.mealType)}`;
  const workerWords=(error:unknown)=>{
    const known=error instanceof KnowledgeError?error:undefined;
    return (known&&contractErrorText(known.code,lang))||known?.said(lang)[0]||known?.message||String(error);
  };
  const reasonText=(reason:WeeklyExclusion|'gone'|'excluded')=>({
    missing:L('还没有这一版的判断','no judgment of this version yet','ще немає оцінки цієї версії'),
    stale:L('菜谱改过，判断待更新','the recipe changed; the judgment is being renewed','рецепт змінено; оцінка оновлюється'),
    incomplete:L('判断不完整（缺能否单独成菜、荤素依据）','the judgment is incomplete (stand-alone and meat evidence missing)','оцінка неповна (немає даних про самостійність і м’ясо)'),
    unknown:L('判断不出菜类','the dish kind could not be decided','вид страви не визначено'),
    'standalone-unknown':L('不确定能否单独成菜','not known whether it is a dish on its own','невідомо, чи це окрема страва'),
    'not-standalone':L('不能单独成菜（如酱料、馅料、半成品）','not a dish on its own (a sauce, filling or semi-finished part)','не окрема страва (соус, начинка чи напівфабрикат)'),
    unsuitable:L('是主食、甜点或其他','a staple, dessert or other','основний гарнір, десерт чи інше'),
    unfixable:L('这一版不能排进菜单','this version cannot go on a menu','цю версію не можна додати в меню'),
    conflict:L('人工荤素标注与用料依据矛盾，暂停自动排','a person’s meat or vegetable label contradicts the ingredients; automatic placement is paused','позначка «м’ясна / овочева» суперечить складникам; автоматичне додавання призупинено'),
    gone:L('不在菜谱库里','no longer in the library','немає в бібліотеці'),
    excluded:L('已换掉','turned down','відхилено')})[reason];
  // A changed setting (another template, other days, meals or counts) draws the whole week again from the seed of its
  // last whole draw, the cook's steps left out. A dish the cook turned down that comes out in that draw is turned down
  // again where it landed, so the code shown draws this week again; one that does not come out is not held any more.
  // After each, the whole week is looked at again, so one drawn into a place drawn again is turned down there too.
  // A changed setting is made whole or not at all: when the code has no room to turn one of them down again, with the
  // restore after it, the setting is not changed, the week, its settings, locks, code and turned-down dishes stay as the
  // cook saw them, and the page says why. A dish the cook turned down never comes back before 「恢复」. Nor is the step
  // pressed meanwhile (`pressed`) made then.
  // A second change while the checks of the first still run carries the dishes turned down on to its own draw.
  // The settings chosen become the page's with the week drawn for them, not before: until then the page keeps the
  // settings its week was drawn with, and the locks keep the points they were made at; the locks of a day or a meal
  // no longer chosen go out with them. `then` draws on from that week, as 「换一版」 and 「生成建议」 pressed
  // meanwhile ask.
  const redraw=(want:Settings,then?:(work:WeeklyState)=>void|Promise<void>,pressed?:'reroll'|'generate')=>{
    state.failures=undefined;state.changed=undefined;state.stale=false;
    // The seed of the last whole draw: of the week on the page, or of the code still being drawn for it.
    const shown=state.pool?lastDraw(state.code||state.seed):undefined,base=shown?.seed??state.pending?.base;
    if(!base){
      // A seed that is not a code draws its week again as it is, the dishes turned down left out. Nothing is under
      // way then: the settings chosen are the page's at once, and the week shown is drawn with them, every lock
      // holding from its first dish.
      taking(state,want);state.keep=[];state.locks=heldFrom('',state.locks);
      if(state.pool)refresh(host,state);
      if(then)void Promise.resolve(then(state));return;
    }
    // What the locks hold from in the week drawn: the first dish of the whole draw it starts at.
    const start=shown?.start??'';
    // Only the dishes turned down that still count: those of the week on the page, and those a draw still under way
    // took from it before its week was put there. One let back since is on neither list.
    const dishes=[...new Set([...(state.pending?.carried??[]),...state.exclude])];
    // The draw starts at that seed alone: the steps before it were made on the settings as they were.
    let full=false;
    void aside(host,state,base,async work=>{
      taking(work,want);
      if(!await drawWhole(host,work,{seed:base,through:base}))return false;
      // The dishes the cook turned down that this draw puts on the week are turned down again where they landed, one at
      // a time on the week as it stands once its checks are over, the one the cook turned down first first. After each,
      // the whole week is looked at again: the place drawn again may bring back a dish passed over before as not on the
      // week. Each one turned down again stays out, so this ends. When the code has no room for one, the draw stops here
      // and nothing of it reaches the page.
      for(;;){
        await settled(host,work);
        let at:Place|undefined;
        for(const key of dishes)if(!work.exclude.includes(key)&&(at=placeOfDish(work,key)))break;
        if(!at)break;
        if(!fits(work.code||work.seed,swapStep(at))){full=true;return false;}
        if(!swapAt(host,work,at))return false;
      }
      await settled(host,work);
      work.locks=heldFrom(start,work.locks);
      if(then){await then(work);await settled(host,work);}
      return true;
    },dishes,want).then(outcome=>{
      // Set aside by a later press nothing is said: that press decides what the page shows.
      if(full&&outcome!=='set aside'&&outcome!=='drawn'&&host.live()){state.notChanged=pressed?{with:pressed}:{};host.repaint();}
    });
  };
  // The settings chosen whose week is still under way.
  const chosenNow=()=>state.pending?.want;
  // A step the cook made on the week shown while the week of a changed setting was under way was made with the
  // settings that week was drawn with; that week is then drawn again for the settings chosen, from the week as the
  // step left it, and every lock as the cook made it.
  const again=()=>{const want=chosenNow();if(want)redraw(want);};
  const toggle=(label:string,pressed:boolean,attrs:Record<string,string>,fn:()=>void)=>{
    const button=act(label,()=>{if(!host.live()||busy)return;fn();host.repaint();});
    button.setAttribute('aria-pressed',String(pressed));for(const [k,v] of Object.entries(attrs))button.setAttribute(k,v);
    button.disabled=busy;return button;
  };

  // The settings the controls show: those of the week shown, or, while the week of a changed setting is under way, the
  // ones chosen. A changed setting is chosen from what the controls show, one change on top of another. A day or a meal
  // turned off takes its locks out with the week drawn without it, not before: the week still on the page keeps them.
  const chosen=chosenNow()??state;
  const weekday=new Intl.DateTimeFormat(lang==='zh'?'zh-CN':lang==='uk'?'uk-UA':'en-GB',{weekday:'short',timeZone:'UTC'});
  const dayButtons=h('div',{class:'tm-weekly-days',role:'group','aria-label':L('日期','Days','Дні')},...days.map(day=>toggle(
    `${weekday.format(new Date(`${day}T12:00:00Z`))} ${Number(day.slice(8))}`,chosen.days.includes(day),{'data-weekly-day':day,'aria-label':day,'data-focus':`weekly-day-${day}`},
    ()=>{const next=settingsOf(chosen);next.days=next.days.includes(day)?next.days.filter(d=>d!==day):[...next.days,day].sort();redraw(next);})));
  const mealButtons=h('div',{class:'tm-weekly-meals',role:'group','aria-label':L('餐次','Meals','Прийоми їжі')},...MEALS.map(meal=>toggle(text(lang,meal),chosen.meals.includes(meal),{'data-weekly-meal':meal,'data-focus':`weekly-meal-${meal}`},
    ()=>{const next=settingsOf(chosen);next.meals=next.meals.includes(meal)?next.meals.filter(m=>m!==meal):MEALS.filter(m=>m===meal||next.meals.includes(m));redraw(next);})));
  const templates=h('div',{class:'tm-weekly-templates',role:'group','aria-label':L('每餐','Each meal','Кожен прийом')},
    ...([3,4] as const).map(n=>toggle(n===3?L('三菜一汤','3 dishes + soup','3 страви + суп'):L('四菜一汤','4 dishes + soup','4 страви + суп'),chosen.dishes===n,{'data-weekly-template':String(n),'data-focus':`weekly-template-${n}`},
      ()=>{const next=settingsOf(chosen);next.dishes=n;redraw(next);})));
  const count=(key:'meat'|'vegetable',label:string)=>{
    const input=h('input',{type:'number',min:0,max:chosen.dishes,step:1,value:chosen[key],'data-focus':`weekly-${key}`,inputmode:'numeric'});
    input.disabled=busy;
    input.addEventListener('input',()=>{const n=Number(input.value);if(!host.live()||busy||!Number.isSafeInteger(n)||n<0)return;const next=settingsOf(chosenNow()??state);next[key]=n;state.turn++;state.notDrawn=undefined;state.notChanged=undefined;redraw(next);host.repaint();});
    return h('label',{class:'tm-field tm-weekly-count'},h('span',{},label),input);
  };
  const invalidTemplate=!!validateWeeklyTemplate(templateOf(chosen));
  const nothingChosen=!chosen.days.length||!chosen.meals.length;
  const generateButton=act(L('生成建议','Suggest','Запропонувати'),()=>{
    if(!host.live()||busy)return;
    const want=chosenNow();
    // Pressed while the week of a changed setting is under way: that week is drawn first, and the new week from it, so
    // the dishes turned down are turned down where that week has them.
    if(want){redraw(want,async work=>{await generate(host,work,newSeed());},'generate');return;}
    void generate(host,state,newSeed());
  },true);
  generateButton.setAttribute('data-focus','weekly-generate');generateButton.disabled=busy||invalidTemplate||nothingChosen||rerollLimited;
  // A plan code shown earlier draws the same week again from the same recipes, judgments and plan: its seed, then each
  // swap, restore and reroll the cook made after it.
  // No length limit on the field: the browser would cut a longer paste down to a shorter code that is still whole, and draw another week without a word.
  const seedInput=h('input',{type:'text',value:state.seedInput,'data-focus':'weekly-seed-input',autocomplete:'off','aria-label':L('方案编号','Plan code','Код варіанта')});
  seedInput.disabled=busy;
  seedInput.addEventListener('input',()=>{state.seedInput=seedInput.value.trim();});
  seedInput.addEventListener('keydown',event=>{if((event as KeyboardEvent).key==='Enter')event.preventDefault();});
  const replay=act(L('按编号重排','Use this code','Застосувати код'),()=>{
    if(!host.live()||busy)return;
    const typed=state.seedInput;
    state.codeFault=undefined;
    // Pressed while the week of a changed setting is under way: that draw is left where this press put the week, which
    // is drawn from the code under the settings chosen, as the controls show them. Those settings come to the page with
    // the week drawn for them, as with the week of the changed setting: a code that is refused leaves the page on the
    // settings its week was drawn with, its locks as they are.
    const want=chosenNow();
    // A string with `.` or `~` in it is a code, read whole or refused: no seed had them. Any other is a seed under
    // its own name, as the field took it before codes carried steps.
    const steps:CodeStep[]|undefined=typed.length>CODE_MAX?undefined:isCode(typed)?readCode(typed):SEED.test(typed)?[{kind:'reroll',seed:typed,through:typed}]:undefined;
    if(!steps)state.codeFault=typed.length>CODE_MAX?'long':'unreadable';
    else{
      // A code of the line on the page passes through its whole draw, the code shown since that draw: on that line a
      // lock a changed setting moved holds from where that setting put it. Which step a lock holds from in any code
      // is the lock's own, read whole against the steps of the code; a code that stops before that draw, or leaves it,
      // is of another line, where the lock holds from the step the cook made it after or from its first dish.
      const shown=state.code||state.seed,drawn=lastDraw(shown)?.through??shown,line=typed.startsWith(drawn);
      const whole=lastDraw(typed)?.seed??typed;
      void aside(host,state,whole,work=>{if(want)taking(work,want);return replayCode(host,work,steps,line);},[],want).then(outcome=>{
        // A code that reads but cannot be carried out on this week, or one a check of which did not finish: the week
        // stays, and the cook is told which of the two it was.
        if((outcome==='failed'||outcome==='unchecked')&&state.pending===undefined){state.codeFault=outcome==='unchecked'?'unchecked':'unreadable';host.repaint();}
      });
    }
    host.repaint();});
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
    h('p',{class:'tm-plan-note'},L('只用已存菜谱，同一道菜一周只出现一次；荤素和能否单独成菜以菜谱库对这一版的判断为准，每道建议都先核对能排进菜单。预览不保存、不改计划；点「采用」才加进草稿，之后照常保存和发布。',
      'Uses saved recipes only, each dish once a week; meat, vegetable and stand-alone come from the library’s judgment of that exact version, and every suggestion is first checked to go on a menu. The preview saves nothing and leaves the plan alone. Adopt adds it to the draft; then save and publish as usual.',
      'Лише збережені рецепти, кожна страва — раз на тиждень; м’ясо, овочі й самостійність — за оцінкою бібліотеки саме цієї версії, і кожну пропозицію спершу перевірено на можливість додати в меню. Перегляд нічого не зберігає й не змінює план. «Додати» переносить його в чернетку; далі зберігайте й публікуйте як завжди.')),
    settings,
  ];
  if(state.notChanged){
    const pressedStep=state.notChanged.with,named=pressedStep==='reroll'?['换一版','Another version','Інший варіант']:pressedStep==='generate'?['生成建议','Suggest','Запропонувати']:undefined;
    output.push(h('p',{class:'tm-error',role:'alert','data-weekly-not-changed':pressedStep??'setting'},L(
      `改的设置没有用上：按新设置重排时，已换掉的菜有的又会排进来，方案编号放不下再把它们换掉。页面上的一周、设置、锁和已换掉的菜都没变。${named?`其间按的「${named[0]}」也没有做。`:''}要改设置，先点「恢复」，或少换几道。`,
      `The setting was not changed: drawn for it, the week would bring back dishes you turned down, and the plan code has no room to turn them down again. The week, its settings, locks and turned-down dishes are as they were.${named?` “${named[1]}”, pressed meanwhile, was not made either.`:''} To change the setting, first press “Restore”, or turn down fewer dishes.`,
      `Налаштування не змінено: тиждень для нього повернув би відхилені страви, а в коді варіанта немає місця, щоб відхилити їх знову. Тиждень, налаштування, закріплення й відхилені страви лишилися як були.${named?` Дію кнопки «${named[2]}», натиснутої тим часом, теж не виконано.`:''} Щоб змінити налаштування, спершу натисніть «Повернути» або відхиліть менше страв.`)));
  }
  if(state.loading)output.push(h('p',{role:'status'},L('正在读取已存菜谱和菜类……','Reading saved recipes and dish classes…','Читаємо збережені рецепти й види страв…')));
  // A replay or the draw of a changed setting runs on a copy: the week shown stays as it is until it is done or a later press sets it aside.
  if(state.pending)output.push(h('p',{role:'status','data-weekly-verifying':''},L('正在重新排这一周……','Drawing the week again…','Малюємо тиждень заново…')));
  if(state.error){
    const known=state.error instanceof KnowledgeError?state.error:undefined;
    output.push(h('div',{class:'tm-error',role:'alert'},
      h('p',{},known?.status===403?L('读取菜类需要师傅或管理员的入口，这个入口没有权限。','Dish classes are read with the chef or admin link; this link cannot read them.','Види страв доступні за посиланням шефа чи адміністратора; це посилання їх не читає.')
        :L('已存菜谱和菜类没读完，没有生成建议。','The saved recipes and dish classes could not all be read, so nothing was suggested.','Не вдалося прочитати всі рецепти й види страв, тож пропозицій немає.')),
      h('small',{},workerWords(state.error))));
  }
  if(state.pool&&!state.pool.length)output.push(h('p',{class:'tm-plan-note',role:'status'},L('菜谱库里还没有已存菜谱。','There are no saved recipes yet.','Ще немає збережених рецептів.')));

  if(state.codeFault)output.push(h('p',{class:'tm-error',role:'alert','data-weekly-code-error':state.codeFault},
    state.codeFault==='long'
      ?L(`这个编号 ${state.seedInput.length} 个字符，比输入上限 64 个长，没有排。页面显示的编号不会更长，请重新复制。`,`This code has ${state.seedInput.length} figures, more than the 64 the field takes, so nothing was drawn. A code the page shows is never longer: copy it again.`,`Цей код має ${state.seedInput.length} знаків, більше за 64, які приймає поле, тому нічого не намальовано. Код зі сторінки ніколи не довший: скопіюйте його знову.`)
      :state.codeFault==='unchecked'
      ?L('这个编号排到一半，有菜没核对完：读取没有答完，没有换这一周，页面上还是原来的一周和编号。稍后再按一次「按编号重排」。','This code was half drawn when a dish could not be checked: the read did not finish, so the week was not changed, and the week and the code shown are the ones before. Press “Use this code” again in a moment.','Цей код намальовано наполовину, бо одну страву не вдалося перевірити: читання не завершено, тому тиждень не змінено, і на сторінці попередні тиждень і код. Натисніть «Застосувати код» ще раз трохи пізніше.')
      :L('这个编号排不出来：请原样复制页面显示的方案编号。','This code cannot be drawn: copy the plan code the page shows as it is.','Цей код не намалювати: скопіюйте код варіанта зі сторінки як він є.')));
  if(result){
    output.push(h('p',{class:'tm-weekly-summary',role:'status'},
      L(`建议 ${result.counts.suggested+result.counts.kept+result.counts.locked} 道 · 保留已排 ${result.counts.existing} 道 · 缺 ${result.gaps.length} 处`,
        `${result.counts.suggested+result.counts.kept+result.counts.locked} suggested · ${result.counts.existing} already planned · ${result.gaps.length} missing`,
        `Запропоновано: ${result.counts.suggested+result.counts.kept+result.counts.locked} · уже в плані: ${result.counts.existing} · бракує: ${result.gaps.length}`),
      ' · ',h('span',{'data-weekly-seed':state.code||result.seed},`${L('方案编号','Plan code','Код варіанта')} ${state.code||result.seed}`)));
    if(rerollLimited||swapLimited)output.push(h('p',{class:'tm-plan-note','data-weekly-code-limit':native(codeNow)?'full':'seed'},
      native(codeNow)
        ?L('方案编号最多 64 个字符，这一周放不下更多步骤，带步骤的操作先不提供。点「恢复」，或换一版让编号重新变短。','A plan code is at most 64 figures, and this week has no room for more steps, so the steps that need them are not offered. Press “Restore”, or draw another version to start a shorter code.','Код варіанта — щонайбільше 64 знаки, і для цього тижня кроків більше не вмістити, тому їх не пропонують. Натисніть «Повернути» або намалюйте інший варіант, щоб код став коротшим.')
        :L('这一周是用页面自己以外的种子排的，换菜记不进编号。换一版或重新生成后，页面自己的编号能记。','This week was drawn from a seed that is not the page’s own, so swaps cannot be written into its code. Draw another version or suggest again, and the page’s own code can carry them.','Цей тиждень намальовано з насіння, яке сторінка не витягувала сама, тому заміни в код не записати. Намалюйте інший варіант або запропонуйте знову: власний код сторінки їх запише.')));
    if(state.notDrawn)output.push(h('p',{class:'tm-plan-note',role:'status','data-weekly-not-drawn':state.notDrawn},state.notDrawn==='reroll'
      ?L('按下的「换一版」没有做：这一周的方案编号放不下再换一版和之后的「恢复」。先点「恢复」，再换一版。','“Another version” was not drawn: this week’s plan code has no room for another version and the restore after it. Press “Restore”, then draw again.','«Інший варіант» не намальовано: у коді варіанта цього тижня немає місця для ще одного варіанта й повернення після нього. Натисніть «Повернути», а тоді малюйте знову.')
      :L('按下的「生成建议」没有做：这一周的方案编号放不下再生成一版和之后的「恢复」。先点「恢复」，再生成建议。','“Suggest” was not made: this week’s plan code has no room for another suggestion and the restore after it. Press “Restore”, then suggest again.','«Запропонувати» не виконано: у коді варіанта цього тижня немає місця для ще однієї пропозиції й повернення після неї. Натисніть «Повернути», а тоді запропонуйте знову.')));
    if(state.verifying)output.push(h('p',{role:'status','data-weekly-verifying':state.verifying.reading?'reading':''},state.verifying.reading
      ?L(`正在读取已排菜那一版的判断 ${state.verifying.done}/${state.verifying.total}……`,`Reading the judgment of each planned version… ${state.verifying.done}/${state.verifying.total}`,`Читаємо оцінку кожної запланованої версії… ${state.verifying.done}/${state.verifying.total}`)
      :L(`正在核对能否排进菜单 ${state.verifying.done}/${state.verifying.total}……`,`Checking that the dishes can go on a menu… ${state.verifying.done}/${state.verifying.total}`,`Перевіряємо, чи можна додати страви в меню… ${state.verifying.done}/${state.verifying.total}`)));
    if(state.checkError)output.push(h('div',{class:'tm-error',role:'alert','data-weekly-check-error':''},
      h('p',{},L('有菜没核对完，暂不能采用。','Some dishes could not be checked, so the week cannot be adopted yet.','Не всі страви вдалося перевірити, тож додати тиждень поки не можна.')),
      action(L('再核对','Check again','Перевірити ще раз'),()=>{if(host.live()&&!busy)void verify(host,state);})));
    output.push(...notes(result));
    output.push(h('div',{class:'tm-weekly-grid'},...result.slots.map(slot=>h('section',{class:'tm-weekly-slot','data-weekly-slot':`${slot.date}|${slot.mealType}`},
      h('h4',{},where(slot)),
      h('ul',{},...slot.items.map(item=>row(slot,item)),...slot.gaps.map(role=>h('li',{class:'tm-weekly-gap','data-weekly-gap':role},
        h('span',{class:'tm-weekly-role'},roleName(role)),gapText(role)))),
      ...uncountedNotes(slot)))));
    const reroll=act(L('换一版','Another version','Інший варіант'),()=>{
      if(!host.live()||busy)return;
      // Dishes turned down stay turned down, so the new draw joins the code after them; with none it starts a new code.
      // After a seed that is not the page's own nothing joins: the new draw starts a code of the page's own.
      const seed=newSeed(),next=(work:WeeklyState)=>{const code=drawnCode(work,seed);if(code===undefined){work.notDrawn='reroll';return;}work.code=code;drawWeek(host,work,seed);};
      // Pressed while the week of a changed setting is under way: that week is drawn first, and the new version of it,
      // so the dishes turned down are turned down where that week has them.
      const want=chosenNow();if(want){redraw(want,next,'reroll');return;}
      next(state);host.repaint();});
    // Not while the checks of the week shown still run: a step is made on the week as it stands once they are over.
    reroll.setAttribute('data-focus','weekly-reroll');reroll.disabled=busy||!!state.verifying||rerollLimited;
    const rows=weeklyAdoption(result),total=rows.length;
    const unchecked=checkable(result).some(entry=>!state.checks.has(entry.id)&&!state.unfixable.has(entry.id));
    // A press like any other: a replay or a redraw begun before it is left where this press put the week, and the week
    // adopted is the one shown when it was pressed. The week of a changed setting under way is left aside for good:
    // the week shown is adopted as it was drawn, with the settings it was drawn with.
    const adoptButton=act(L(`采用到草稿（${total} 道）`,`Adopt into draft (${total})`,`Додати до чернетки (${total})`),()=>{if(host.live()&&!busy){state.pending=undefined;void adopt(host,state);}},true);
    // A refused version is replaced first; an unconfirmed one may be adopted again, which only verifies it.
    const refused=!!state.failures?.some(failure=>!uncertain(failure.error));
    adoptButton.setAttribute('data-focus','weekly-adopt');adoptButton.disabled=busy||!total||refused||host.claimed()||!!state.verifying||!!state.checkError||unchecked;
    output.push(h('div',{class:'tm-weekly-actions'},reroll,adoptButton));
    output.push(h('p',{class:'tm-plan-note'},L('采用前会再核对整周和每道菜的版本、判断；每道菜都经 Worker 固定或核对，和预览核对的固定依据一致才一次加进草稿；计划仍需保存。',
      'Adopting checks the whole week and each dish’s version and judgment again; every dish is fixed or verified by the Worker and must match what the preview checked before all go into the draft at once. The plan still needs saving.',
      'Перед додаванням тиждень, версії й оцінки страв перевіряються ще раз; кожну страву Worker додає в меню або звіряє, і все має збігтися з перевіреним у перегляді, перш ніж разом потрапити в чернетку. План ще треба зберегти.')));
  }
  if(state.adopting)output.push(h('p',{role:'status','data-weekly-result':''},L(`正在核对并排进菜单 ${state.adopting.done}/${state.adopting.total}……`,`Checking and putting dishes on a menu… ${state.adopting.done}/${state.adopting.total}`,`Перевіряємо й додаємо страви в меню… ${state.adopting.done}/${state.adopting.total}`)));
  if(state.interrupted&&!state.adopting)output.push(h('p',{class:'tm-plan-note',role:'status','data-weekly-result':''},L('上次采用没有完成，计划没变。再点「采用」继续，已经排进菜单的不会重复写。',
    'The last adoption did not finish and the plan is unchanged. Adopt again to continue; dishes already on a menu are not written twice.',
    'Останнє додавання не завершилося, план не змінено. Натисніть «Додати» ще раз; страви, які вже в меню, повторно не записуються.')));
  if(state.changed)output.push(changedBlock(state.changed));
  if(state.failures)output.push(failuresBlock(state.failures));
  if(state.catalogFailed&&!state.adopting)output.push(h('p',{class:'tm-error',role:'alert','data-weekly-result':'','data-weekly-catalog-error':''},
    L('团队菜单目录没读到，草稿没有改动。再点「采用到草稿」会重新核对，已经排进菜单的只做核实，不会重复写。',
      'The team catalog could not be read, so the draft is unchanged. Adopt again to check again; versions already on a menu are only verified, never written twice.',
      'Не вдалося прочитати каталог команди, тож чернетку не змінено. Додайте ще раз, щоб перевірити знову; версії, які вже в меню, лише перевіряються й не записуються вдруге.')));
  if(state.stale)output.push(h('p',{class:'tm-error',role:'alert','data-weekly-result':'','data-weekly-stale':''},L('计划在采用时有改动，草稿没变；建议已按新计划重排，请再核对后采用。','The plan changed while adopting and the draft is unchanged. The suggestion was redrawn for it; check it, then adopt again.','План змінився під час додавання, чернетку не змінено. Пропозицію перераховано; перевірте й додайте ще раз.')));
  const cancel=action(L('取消','Cancel','Скасувати'),()=>{if(host.live()&&!state.adopting)host.close();});
  cancel.setAttribute('data-focus','weekly-cancel');cancel.disabled=!!state.adopting;
  output.push(h('div',{class:'tm-weekly-actions tm-weekly-close'},cancel));
  return h('section',{class:'tm-card tm-weekly','data-weekly':'panel','aria-busy':busy?'true':undefined},...output);

  function row(slot:WeeklyResult['slots'][number],item:WeeklyItem):HTMLElement {
    const name=itemName(item),locked=item.source==='locked';
    const source=item.source==='existing'?L('已排','In plan','У плані'):locked?L('锁定','Locked','Закріплено'):L('建议','Suggested','Пропозиція');
    // The name keeps its own line width; the source and the two actions wrap below it together when space runs out.
    const tools=h('span',{class:'tm-weekly-tools'},h('small',{class:'tm-weekly-source'},source));
    const li=h('li',{class:`tm-weekly-item ${item.source}`,'data-weekly-item':item.role,'data-weekly-key':item.key,'data-weekly-source':item.source},
      h('span',{class:'tm-weekly-role'},roleName(item.role)),
      h('span',{class:'tm-weekly-name'},named(name,'b'),item.candidate?h('small',{},`v${item.candidate.version}`):null),
      tools);
    if(item.source==='existing'||!item.candidate)return li;
    const lock=act(locked?L('已锁定','Locked','Закріплено'):L('锁定','Lock','Закріпити'),()=>{
      if(!host.live()||busy)return;
      if(locked){state.locks=state.locks.filter(pin=>!(pin.key===item.key&&pin.date===slot.date&&pin.mealType===slot.mealType));item.source='suggested';}
      else{state.locks=[...state.locks.filter(pin=>pin.key!==item.key),{...pinOf(slot,item),after:state.code}];item.source='locked';}
      again();
      host.repaint();
    });
    lock.setAttribute('aria-pressed',String(locked));lock.setAttribute('data-weekly-lock',item.key);lock.setAttribute('data-focus',`weekly-lock-${item.key}`);
    lock.setAttribute('aria-label',`${locked?L('取消锁定','Unlock','Відкріпити'):L('锁定','Lock','Закріпити')}: ${name}`);lock.disabled=busy;
    tools.append(lock);
    if(!locked){
      const where=placeOf(state.result,slot,item);
      const swap=act(L('换一道','Swap','Замінити'),()=>{
        if(!host.live()||busy)return;
        if(where)swapAt(host,state,where);
        again();
        host.repaint();
      });
      swap.setAttribute('data-weekly-swap',item.key);swap.setAttribute('aria-label',`${L('换一道','Swap','Замінити')}: ${name}`);
      // A swap the code shown cannot take, or one on a week drawn from a seed that is not the page's own, is not offered rather than pressed for nothing.
      swap.disabled=busy||!!state.verifying||!!where&&(!fits(codeNow,swapStep(where))||!native(codeNow));
      tools.append(swap);
    }
    return li;
  }
  /** Planned dishes kept but not counted: without a usable judgment, or with a fixed snapshot that cannot be verified. */
  function uncountedNotes(slot:WeeklyResult['slots'][number]):(HTMLElement|null)[] {
    const blocked=slot.items.filter(item=>item.source==='existing'&&item.row?.version!==undefined&&state.unfixable.has(idOf(item.key,item.row.version)));
    const plain=slot.unverifiedExisting-blocked.length;
    const why=(item:WeeklyItem)=>{const reason=state.unfixable.get(idOf(item.key,item.row!.version!));
      return reason===MISMATCH?L('团队菜单里的这道菜不是核实过的那份快照','the dish on the menu is not the snapshot the Worker verifies','страва в меню — не той знімок, який перевіряє Worker'):workerWords(reason);};
    return [
      plain>0?h('small',{class:'tm-plan-note','data-weekly-uncounted':String(plain)},L(`本餐有 ${plain} 道已排菜没有所排那一版的可用判断，保留但不计入菜位。`,
        `${plain} planned ${plain===1?'dish has':'dishes have'} no usable judgment of the version planned; kept, but not counted in a place.`,
        `Тут страв без придатної оцінки запланованої версії: ${plain}; залишаються, але місце не займають.`)):null,
      blocked.length?h('div',{class:'tm-plan-note','data-weekly-unverified':String(blocked.length)},
        h('small',{},L(`本餐有 ${blocked.length} 道已排菜没通过固定快照核验，保留但不计入菜位：`,
          `${blocked.length} planned ${blocked.length===1?'dish did':'dishes did'} not pass the fixed-snapshot check; kept, but not counted in a place:`,
          `Тут страв, що не пройшли перевірку зафіксованого знімка: ${blocked.length}; залишаються, але місце не займають:`)),
        h('ul',{},...blocked.map(item=>h('li',{},named(itemName(item)),` v${item.row!.version} · ${why(item)}`)))):null,
    ];
  }
  function notes(result:WeeklyResult):HTMLElement[] {
    const list:HTMLElement[]=[];
    for(const shortage of result.shortages)list.push(h('p',{class:'tm-weekly-shortage','data-weekly-shortage':shortage.role},
      shortage.role==='any'
        ?L(`荤素不限的菜：${shortage.open} 处只排上 ${shortage.filled} 处，没有更多可用的菜谱。`,`Dishes of any kind: ${shortage.filled} of ${shortage.open} places filled; no more usable recipes.`,`Страви будь-якого виду: заповнено ${shortage.filled} з ${shortage.open}; більше рецептів немає.`)
        :L(`${roleName(shortage.role)}：${shortage.open} 处只排上 ${shortage.filled} 处（可用 ${shortage.available} 道）。`,`${roleName(shortage.role)}: ${shortage.filled} of ${shortage.open} places filled (${shortage.available} usable).`,`${roleName(shortage.role)}: заповнено ${shortage.filled} з ${shortage.open} (доступно ${shortage.available}).`)));
    for(const conflict of result.conflicts)list.push(conflictBlock(conflict));
    // Saved recipes that take no automatic place, grouped by why; each keeps its own reason.
    const groups:[string,WeeklyExclusion[],string][]=[
      ['judgment',['missing','stale','incomplete','conflict','unknown','standalone-unknown'],L('道已存菜谱还没有可用的判断，没有参与排菜：','saved recipes have no usable judgment yet and were not used:','збережених рецептів ще без придатної оцінки; не використано:')],
      ['not-standalone',['not-standalone'],L('道不能单独成菜，不自动排：','are not dishes on their own and are never placed automatically:','не є окремими стравами й не додаються автоматично:')],
      ['unsuitable',['unsuitable'],L('道是主食、甜点或其他，不排进三菜一汤：','are staples, desserts or other, not used for these menus:','основні гарніри, десерти чи інше; у ці меню не входять:')],
      ['unfixable',['unfixable'],L('道这一版不能排进菜单：','cannot go on a menu in this version:','у цій версії не можуть бути в меню:')],
    ];
    for(const [group,reasons,label] of groups){
      const mine=result.exclusions.filter(entry=>reasons.includes(entry.reason));
      if(mine.length)list.push(h('details',{class:'tm-weekly-list','data-weekly-excluded':group,'data-weekly-count':String(mine.length)},
        h('summary',{},`${mine.length} ${label}`),
        h('ul',{},...mine.map(entry=>{
          const refusal=entry.reason==='unfixable'?state.unfixable.get(idOf(entry.candidate.key,entry.candidate.version)):undefined;
          const why=entry.reason!=='unfixable'?reasonText(entry.reason):refusal!==undefined?workerWords(refusal):L('没有食材行','no ingredient rows','немає рядків продуктів');
          return h('li',{'data-weekly-reason':entry.reason},named(candidateName(entry.candidate)),` v${entry.candidate.version} · ${why}`);
        }))));
    }
    if(result.alreadyPlanned.length)list.push(h('p',{class:'tm-plan-note'},L(`计划里已有 ${result.alreadyPlanned.length} 道，不再重复建议。`,`${result.alreadyPlanned.length} ${result.alreadyPlanned.length===1?'is':'are'} already in this plan and not suggested again.`,`Уже в плані: ${result.alreadyPlanned.length}; повторно не пропонуємо.`)));
    if(result.planRepeats.length)list.push(h('p',{class:'tm-plan-note'},L('计划里原有重复的菜，保持不动：','This plan already repeats, left as is: ','У плані вже повторюються (без змін): '),
      ...result.planRepeats.flatMap((repeat,index)=>[...(index?[L('、',', ',', ')]:[]),named(itemName({role:'extra',source:'existing',key:repeat.key,row:repeat.rows[0]})),` ×${repeat.rows.length}`])));
    if(state.exclude.length){
      // A draw still under way is set aside here, and the dishes it took from this week are not turned down again by the next change: they are let back.
      const restore=act(L('恢复','Restore','Повернути'),()=>{
        if(!host.live()||busy)return;
        const want=chosenNow();state.pending=undefined;state.code=extendCode(state,'R');restoreDishes(host,state);
        // Made while the week of a changed setting was under way, the restore is made on the week the cook saw, with its
        // settings; that week is then drawn again for the settings chosen, with nothing turned down.
        if(want)redraw(want);
        host.repaint();});
      // The page's own codes leave one figure for this; a code typed in at full length with turned-down dishes has none, and then the restore waits for a shorter code.
      restore.setAttribute('data-focus','weekly-restore');restore.disabled=busy||!!state.verifying||native(state.code)&&grown(state.code,'R').length>CODE_MAX;
      list.push(h('p',{class:'tm-plan-note'},L(`已换掉 ${state.exclude.length} 道，本次预览不再建议。`,`${state.exclude.length} turned down for this preview.`,`Відхилено для цього перегляду: ${state.exclude.length}.`),' ',restore));
    }
    return list;
  }
  /** A lock that cannot stay, with what the cook can do: unlock it, or lock what the library has now. */
  function conflictBlock(conflict:WeeklyConflict):HTMLElement {
    const candidate=state.pool?.find(c=>c.key===conflict.pin.key);
    const name=candidate?candidateName(candidate):conflict.kind==='lock-repeat'?itemName({role:'extra',source:'existing',key:conflict.pin.key,row:conflict.rows[0]}):conflict.pin.key;
    // The sentence is written around a mark where the name goes, so the name can be its own node, marked when still recorded Chinese.
    const NAME='\u0000';
    const words=conflict.kind==='lock-repeat'?L(`锁定的「${NAME}」已排在 ${conflict.rows.map(where).join('、')}，没有再放进建议。`,`Locked “${NAME}” is already planned on ${conflict.rows.map(where).join(', ')}; it was not added again.`,`Закріплена «${NAME}» уже є в плані (${conflict.rows.map(where).join(', ')}); повторно не додано.`)
      :conflict.kind==='lock-duplicate'?L(`「${NAME}」锁定了两次，只保留 ${where(conflict.first)}。`,`“${NAME}” is locked twice; only ${where(conflict.first)} is kept.`,`«${NAME}» закріплено двічі; залишено лише ${where(conflict.first)}.`)
      :conflict.kind==='lock-no-room'?L(`锁定的「${NAME}」在 ${where(conflict.pin)} 没有空位，这道菜先不排。`,`Locked “${NAME}” has no free place on ${where(conflict.pin)}; it is held back.`,`Для закріпленої «${NAME}» немає місця: ${where(conflict.pin)}; страву поки не додано.`)
      :conflict.kind==='lock-version'?L(`锁定的「${NAME}」是 v${conflict.pin.version}，菜谱库现在是 v${conflict.current}；没有自动换版，这道菜先不排。`,`Locked “${NAME}” is v${conflict.pin.version}; the library now has v${conflict.current}. It was not switched and is held back.`,`Закріплена «${NAME}» — v${conflict.pin.version}, у бібліотеці вже v${conflict.current}. Версію не замінено, страву поки не додано.`)
      :conflict.kind==='lock-judgment'?L(`锁定的「${NAME}」这一版的判断变了；这道菜先不排。`,`The judgment of locked “${NAME}” changed for this version; it is held back.`,`Оцінка закріпленої «${NAME}» для цієї версії змінилася; страву поки не додано.`)
      :L(`锁定的「${NAME}」现在不能用：${reasonText(conflict.reason)}。`,`Locked “${NAME}” cannot be used now: ${reasonText(conflict.reason)}.`,`Закріплену «${NAME}» зараз не можна використати: ${reasonText(conflict.reason)}.`);
    const same=(pin:WeeklyPin)=>pin.key===conflict.pin.key&&pin.date===conflict.pin.date&&pin.mealType===conflict.pin.mealType;
    const unlock=act(L('解锁','Unlock','Відкріпити'),()=>{if(!host.live()||busy)return;state.locks=state.locks.filter(pin=>!same(pin));state.keep=pinsOf(state.result);refresh(host,state);again();host.repaint();});
    unlock.setAttribute('data-weekly-unlock',conflict.pin.key);unlock.disabled=busy;
    const relockable=(conflict.kind==='lock-version'||conflict.kind==='lock-judgment')&&!!candidate?.judgment;
    const relock=relockable?act(conflict.kind==='lock-version'?L(`改用 v${candidate!.version}`,`Lock v${candidate!.version}`,`Закріпити v${candidate!.version}`):L('按新判断锁定','Lock as judged now','Закріпити за новою оцінкою'),()=>{
      if(!host.live()||busy)return;
      state.locks=state.locks.map(pin=>same(pin)?{...pin,version:candidate!.version,fingerprint:candidate!.judgment!.fingerprint}:pin);
      state.keep=pinsOf(state.result);refresh(host,state);again();host.repaint();
    }):null;
    if(relock){relock.setAttribute('data-weekly-relock',conflict.pin.key);relock.disabled=busy;}
    const [before,after]=words.split(NAME);
    return h('div',{class:'tm-error',role:'alert','data-weekly-conflict':conflict.kind},h('p',{},before,after===undefined?null:named(name),after),h('div',{class:'tm-weekly-actions'},unlock,relock));
  }
  function changedBlock(changed:Changed[]):HTMLElement {
    const reason=(c:Changed)=>({gone:L('已不在菜谱库','no longer in the library','немає в бібліотеці'),version:L('有了新版本','has a new version','має нову версію'),
      judgment:L('判断变了','its judgment changed','оцінка змінилася'),place:L('不再适合原菜位','no longer fits its place','більше не підходить до місця'),
      gaps:L('缺口有变化','the gaps changed','прогалини змінилися'),basis:L('固定依据和预览时不同（食材或技法有更新）','was fixed with other ingredient or technique revisions than the preview checked','додано з іншими версіями продуктів чи технік, ніж перевірено в перегляді')})[c.reason];
    return h('div',{class:'tm-error',role:'alert','data-weekly-result':'','data-weekly-changed':String(changed.length)},
      h('p',{},L('预览后有变化，计划没变；建议已按最新情况重排，请核对后再采用。','Things changed after the preview and the plan is unchanged; the suggestion was redrawn. Check it, then adopt again.','Після перегляду щось змінилося, план не змінено; пропозицію перераховано. Перевірте й додайте ще раз.')),
      h('ul',{},...changed.map(c=>h('li',{'data-weekly-change':c.reason,...(c.existing?{'data-weekly-change-existing':''}:{})},
        c.existing?L('已排的','planned ','заплановане '):'',c.key?named(titleAt(c.key,c.title)):'',c.key?'：':'',reason(c)))));
  }
  function failuresBlock(failures:Failure[]):HTMLElement {
    const unknown=failures.filter(f=>uncertain(f.error)),refused=failures.filter(f=>!uncertain(f.error));
    const replace=act(L('换掉这些菜','Replace these dishes','Замінити ці страви'),()=>{
      if(!host.live()||busy)return;
      // The refused dishes leave with the seed as it is, as when the read-only check refuses them. The Worker's
      // answer at fixing time is nothing a code could carry, so the code shown is left as it is.
      state.keep=pinsOf(state.result).filter(pin=>!state.unfixable.has(idOf(pin.key,pin.version)));
      state.failures=undefined;refresh(host,state);again();host.repaint();
    });
    replace.setAttribute('data-focus','weekly-replace-failed');replace.disabled=busy||!refused.length;
    return h('div',{class:'tm-error tm-weekly-failures',role:'alert','data-weekly-result':''},
      h('p',{},L(`${failures.length} 道菜没能排进菜单，计划没变。`,`${failures.length} ${failures.length===1?'dish':'dishes'} could not be put on a menu; the plan is unchanged.`,`Не вдалося додати в меню страв: ${failures.length}; план не змінено.`)),
      h('ul',{},...failures.map(f=>h('li',{},named(titleAt(f.key,f.title,f.version)),`：${uncertain(f.error)?L('结果还没确认','result not confirmed yet','результат ще не підтверджено'):workerWords(f.error)}`))),
      unknown.length?h('p',{},L('再点「采用」会用原来的请求确认，不会重复写。','Adopt again to check with the original request; nothing is written twice.','Натисніть «Додати» ще раз, щоб перевірити тим самим запитом; нічого не запишеться двічі.')):null,
      refused.length?replace:null);
  }
}
