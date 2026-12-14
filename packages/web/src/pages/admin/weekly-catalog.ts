/**
 * 05's dish classes for the weekly planner (08): GET /knowledge/kitchen/catalog read in full and turned into candidates
 * judged for exactly their version (docs/modules/weekly-menu-eligibility.md). No DOM, so the joint test can run it
 * against 05's real endpoint.
 */
import {recipeKey,isDishCourse,isDishComposition,type WeeklyCandidate} from '@canteenos/core';
import {KnowledgeError,type I18n} from '../../api/knowledge';

const PAGE=100,MAX_PAGES=200;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export type CatalogRequest=<T>(path:string)=>Promise<{data:T}>;
interface CatalogField {value?:unknown;status?:unknown}
/** One item of 05's GET /knowledge/kitchen/catalog (interface commit 977f0c4), plus the eligibility fields to come. */
export interface CatalogItem {recipeId?:unknown;version?:unknown;title?:unknown;ingredientCount?:unknown;
  classification?:{fingerprint?:unknown;course?:CatalogField;composition?:CatalogField}|null;
  standalone?:unknown;containsAnimalIngredients?:unknown;meatSlotEligible?:unknown}
const tri=(value:unknown):boolean|null|undefined=>value===true||value===false||value===null?value:undefined;
/**
 * 05's catalog item as a weekly candidate, judged for exactly its version. Course and composition with their status
 * come from 05's interface (classified, unknown, missing, stale). The eligibility fields are read at the top level under
 * the names of the eligibility contract until 05's handoff commit gives their exact path; without them the item is
 * reported as incomplete and takes no place. Nothing is guessed from the title or the ingredient names.
 */
export function candidateOf(item:CatalogItem):WeeklyCandidate|null {
  if(typeof item.recipeId!=='string'||!UUID.test(item.recipeId)||typeof item.version!=='number'||!Number.isSafeInteger(item.version)||item.version<1)return null;
  const version=item.version;
  const base:WeeklyCandidate={key:recipeKey(item.recipeId),recipeId:item.recipeId,version,
    title:item.title&&typeof item.title==='object'&&!Array.isArray(item.title)?item.title as I18n:{},
    // 05: a recipe without ingredient rows cannot be pinned to a menu.
    ...(item.ingredientCount===0?{fixable:false}:{})};
  const c=item.classification;
  if(!c||typeof c.fingerprint!=='string'||!/^[0-9a-f]{64}$/.test(c.fingerprint))return {...base,withheld:'missing'};
  const status=(field?:CatalogField)=>typeof field?.status==='string'?field.status:'missing';
  const course=status(c.course),composition=status(c.composition);
  if(course==='stale'||composition==='stale')return {...base,withheld:'stale'};
  if(course!=='classified'&&course!=='unknown')return {...base,withheld:'missing'};
  const standalone=tri(item.standalone),animal=tri(item.containsAnimalIngredients),meatSlot=tri(item.meatSlotEligible);
  if(standalone===undefined||animal===undefined||meatSlot===undefined)return {...base,withheld:'incomplete'};
  return {...base,judgment:{version,fingerprint:c.fingerprint,
    course:course==='classified'&&isDishCourse(c.course?.value)?c.course!.value:null,
    composition:composition==='classified'&&isDishComposition(c.composition?.value)?c.composition!.value:null,
    standalone,containsAnimalIngredients:animal,meatSlotEligible:meatSlot}};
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

