/**
 * 05's dish judgments for the weekly planner (08), read as 05 gives them (services/knowledge-base/docs/KITCHEN-CATALOG.md
 * §5, docs/modules/weekly-menu-eligibility.md): every saved recipe at its current version from GET /knowledge/kitchen/catalog,
 * read in full, and one exact version of a planned dish from GET /knowledge/recipes/:id/revisions/:version/eligibility.
 * No DOM, so the joint test runs it against 05's real knowledge base and 05's recorded model output.
 */
import {recipeKey,isDishCourse,isDishComposition,type DishJudgment,type WeeklyCandidate,type WeeklyWithheld} from '@canteenos/core';
import {KnowledgeError,type I18n} from '../../api/knowledge';

const PAGE=100,MAX_PAGES=200;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,HEX64=/^[0-9a-f]{64}$/;
export type CatalogRequest=<T>(path:string)=>Promise<{data:T}>;
/** 05's judgment block: `eligibility` in each catalog item, flattened into the exact-version answer. */
export interface Eligibility {status?:unknown;basisFingerprint?:unknown;standalone?:unknown;containsAnimalIngredients?:unknown;meatSlotEligible?:unknown;conflicts?:unknown}
/** One item of 05's GET /knowledge/kitchen/catalog. `course` and `composition` are 05's values, a person's label first. */
export interface CatalogItem {recipeId?:unknown;version?:unknown;title?:unknown;ingredientCount?:unknown;course?:unknown;composition?:unknown;eligibility?:Eligibility|null}
/** 05's judgment of one exact version, or why there is none to use. */
export type VersionJudgment={judgment:DishJudgment}|{withheld:WeeklyWithheld};

const tri=(value:unknown):boolean|null|undefined=>value===true||value===false||value===null?value:undefined;
const classOf=<T>(value:unknown,known:(v:unknown)=>v is T):T|null|undefined=>value===null?null:known(value)?value:undefined;
/**
 * 05's judgment of one exact version, used only when 05 says it is valid for that version's basis. Never judged,
 * judged on older content, without the eligibility fields, or with a person's label contradicting the evidence (05
 * pauses automatic placement for `conflicts`): reported, never guessed from titles or ingredient names. The fingerprint
 * joins 05's basis fingerprint with the judged values, so the same version judged differently, a person's relabel
 * included, is a different judgment for locks and for the recheck before adopting.
 */
export function judgmentOf(version:number,e:Eligibility|null|undefined,course:unknown,composition:unknown):VersionJudgment {
  if(!e||typeof e!=='object')return {withheld:'incomplete'};
  if(e.status==='stale')return {withheld:'stale'};
  if(e.status==='missing')return {withheld:'missing'};
  if(e.status!=='valid'||typeof e.basisFingerprint!=='string'||!HEX64.test(e.basisFingerprint))return {withheld:'incomplete'};
  const standalone=tri(e.standalone),animal=tri(e.containsAnimalIngredients),meatSlot=tri(e.meatSlotEligible);
  const dishCourse=classOf(course,isDishCourse),dishComposition=classOf(composition,isDishComposition);
  if(standalone===undefined||animal===undefined||meatSlot===undefined||dishCourse===undefined||dishComposition===undefined||!Array.isArray(e.conflicts))return {withheld:'incomplete'};
  if(e.conflicts.length)return {withheld:'conflict'};
  return {judgment:{version,fingerprint:[e.basisFingerprint,dishCourse,dishComposition,standalone,animal,meatSlot].join(':'),
    course:dishCourse,composition:dishComposition,standalone,containsAnimalIngredients:animal,meatSlotEligible:meatSlot}};
}

/** 05's catalog item as a weekly candidate at exactly its version. */
export function candidateOf(item:CatalogItem):WeeklyCandidate|null {
  if(typeof item.recipeId!=='string'||!UUID.test(item.recipeId)||typeof item.version!=='number'||!Number.isSafeInteger(item.version)||item.version<1)return null;
  const base:WeeklyCandidate={key:recipeKey(item.recipeId),recipeId:item.recipeId,version:item.version,
    title:item.title&&typeof item.title==='object'&&!Array.isArray(item.title)?item.title as I18n:{},
    // 05: a recipe without ingredient rows cannot be pinned to a menu.
    ...(item.ingredientCount===0?{fixable:false}:{})};
  const read=judgmentOf(item.version,item.eligibility,item.course,item.composition);
  return 'judgment' in read?{...base,judgment:read.judgment}:{...base,withheld:read.withheld};
}

/** Every saved, unarchived recipe of 05's catalog at its current version, across all pages. A partial read suggests nothing. */
export async function readKitchenCatalog(request:CatalogRequest):Promise<WeeklyCandidate[]> {
  const byId=new Map<string,WeeklyCandidate>(),seen=new Set<string>();
  let cursor:string|null=null,pages=0;
  do{
    const query:Record<string,string>=cursor?{limit:String(PAGE),cursor}:{limit:String(PAGE)};
    const {data}=await request<{items?:unknown;nextCursor?:unknown}>(`/kitchen/catalog?${new URLSearchParams(query)}`);
    if(!Array.isArray(data.items)||(data.nextCursor!==null&&typeof data.nextCursor!=='string'))throw new KnowledgeError('Invalid catalog page',0,'invalid_source');
    for(const raw of data.items as CatalogItem[]){
      const candidate=raw&&typeof raw==='object'?candidateOf(raw):null;
      if(candidate&&!byId.has(candidate.recipeId))byId.set(candidate.recipeId,candidate);
    }
    cursor=data.nextCursor as string|null;
    if(cursor!==null){
      if(seen.has(cursor)||++pages>=MAX_PAGES)throw new KnowledgeError('Catalog did not end',0,'invalid_source');
      seen.add(cursor);
    }
  }while(cursor!==null);
  return [...byId.values()];
}

/**
 * 05's judgment of the exact version a planned dish fixed, which the catalog does not list once the recipe moved on.
 * A version 05 does not have (404) was never judged; any other failure stops the read, as for the catalog.
 */
export async function readVersionJudgment(request:CatalogRequest,recipeId:string,version:number):Promise<VersionJudgment> {
  let data:(Eligibility&{recipeId?:unknown;version?:unknown;course?:unknown;composition?:unknown})|null;
  try{({data}=await request<typeof data>(`/recipes/${recipeId}/revisions/${version}/eligibility`));}
  catch(error){if(error instanceof KnowledgeError&&error.status===404)return {withheld:'missing'};throw error;}
  if(!data||typeof data!=='object'||data.recipeId!==recipeId||data.version!==version)throw new KnowledgeError('Invalid judgment',0,'invalid_source');
  return judgmentOf(version,data,data.course,data.composition);
}
