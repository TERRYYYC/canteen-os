import { isRecipeCut, type AnyDish, type RecipeCut } from '@canteenos/core';
import { createAttempt, KnowledgeError, type getKnowledgeApi, type Ingredient, type RecipeDetail } from './knowledge';

/** Link a frozen ingredient to the author's row, never to the catalog ingredient or its position. */
export interface RecipeCutRef { id:string; version:number; rowId:string }
export interface CutSheet {
  detail:RecipeDetail;
  etag:string;
  /** Matching recipe rows only. A new classification requires a chef check and cannot supply a meal default. */
  rows:ReadonlyMap<string,Ingredient>;
  review:ReadonlySet<string>;
}
type Api=Pick<ReturnType<typeof getKnowledgeApi>,'request'|'send'>;
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const changed=()=>new KnowledgeError('Recipe occurrence changed',409,'recipe_row_changed');
export function recipeCutRef(dish:AnyDish,ref:string,index:number):RecipeCutRef|undefined {
  const source=dish.provenance, row=dish.components?.[index];
  if(source?.source!=='knowledge'||!row||!('knowledgeIngredientId' in row))return;
  const {recipeId:id,recipeVersion:version}=source,rowId=row.knowledgeIngredientId;
  if(!uuid.test(id)||!rowId||!uuid.test(rowId)||!Number.isSafeInteger(version)||version<1||
    ref!=='kb-'+id.replaceAll('-','')+'-v'+version)return;
  if(dish.components!.filter(c=>'knowledgeIngredientId' in c&&c.knowledgeIngredientId===rowId).length!==1)return;
  return {id,version,rowId};
}

function rowsById(detail:RecipeDetail, id:string, version:number) {
  if(detail.id!==id||detail.archivedAt||detail.version!==version||!Number.isSafeInteger(version)||
    !Array.isArray(detail.recipe?.ingredients))throw changed();
  const rows=new Map<string,Ingredient>();
  for(const row of detail.recipe.ingredients){
    if(!uuid.test(row?.id)||rows.has(row.id)||!row.name||(row.ingredientId!==undefined&&!uuid.test(row.ingredientId))||
      (row.prepCut!==undefined&&!isRecipeCut(row.prepCut)))throw changed();
    rows.set(row.id,row);
  }
  return rows;
}

// Compare the stored document only. Sidecar translations, source records and display names stay out.
function canonical(value:unknown):string {
  return JSON.stringify(value,(_,v:unknown)=>v&&typeof v==='object'&&!Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)) : v);
}
function sameOccurrence(before:Ingredient, now:Ingredient) {
  return before.ingredientId===now.ingredientId && before.role===now.role &&
    canonical(before.name)===canonical(now.name) && canonical(before.preparation)===canonical(now.preparation) &&
    canonical(before.kitchenPrep)===canonical(now.kitchenPrep);
}
// The first catalog pass enriched older recipes with a role and sometimes a catalog ID.
// Do not treat an actual re-binding, renamed ingredient or changed amount as an enrichment.
function newlyClassified(before:Ingredient,now:Ingredient) {
  if(before.role!==undefined || before.ingredientId!==undefined ||
    (now.role!=='main'&&now.role!=='seasoning'))return false;
  const contents=({role,ingredientId,prepCut,...rest}:Ingredient)=>canonical(rest);
  return contents(before)===contents(now);
}

export async function readRecipeCuts(api:Api, ref:RecipeCutRef, signal?:AbortSignal):Promise<CutSheet> {
  if(!uuid.test(ref.id)||!uuid.test(ref.rowId)||!Number.isSafeInteger(ref.version)||ref.version<1)throw changed();
  const path='/recipes/'+ref.id;
  const {data:detail,etag}=await api.request<RecipeDetail>(path,{signal});
  const rows=rowsById(detail,ref.id,detail.version);
  const review=new Set<string>();
  if(detail.version<ref.version||etag!=='"v'+detail.version+'"')throw changed();
  if(detail.version!==ref.version){
    const old=await api.request<RecipeDetail>(path+'/revisions/'+ref.version,{signal});
    const original=rowsById(old.data,ref.id,ref.version);
    for(const [id,row] of rows){
      const then=original.get(id);
      if(then&&sameOccurrence(then,row))continue;
      if(then&&newlyClassified(then,row))review.add(id);
      else rows.delete(id);
    }
  }
  if(!rows.has(ref.rowId))throw changed();
  return {detail,etag,rows,review};
}

export function sameCut(a?:RecipeCut|null,b?:RecipeCut|null) {
  return a?.action===b?.action && a?.sizeMm===b?.sizeMm && a?.stage===b?.stage;
}

/** One conditional revision per dish. Never promote recipe format or turn original amounts into quantities. */
export async function writeRecipeCuts(api:Api,sheet:CutSheet,changes:ReadonlyMap<string,RecipeCut|undefined>,
  checked?:ReadonlySet<string>):Promise<RecipeDetail> {
  const {detail,etag,rows}=sheet;
  const recipe=structuredClone(detail.recipe);
  const edits=new Map(recipe.ingredients!.map(row=>[row.id,row]));
  let dirty=false;
  for(const [id,cut] of changes){
    const row=edits.get(id);
    if(!row||!rows.has(id)||(sheet.review.has(id)&&!checked?.has(id))||(cut!==undefined&&!isRecipeCut(cut)))throw changed();
    if(sameCut(row.prepCut,cut))continue;
    row.prepCut=cut??null;
    dirty=true;
  }
  if(!dirty)return detail;
  const path='/recipes/'+detail.id;
  const attempt=createAttempt(path,'PUT',recipe,etag);
  // Null is an explicit clear on the wire only. A revision never stores it.
  for(const row of edits.values())if(row.prepCut===null)delete row.prepCut;
  const matches=(data:RecipeDetail)=>data?.id===detail.id&&data.version===detail.version+1&&canonical(data.recipe)===canonical(recipe);
  try{
    const {data}=await api.send<RecipeDetail>(attempt);
    if(matches(data))return data;
  }catch(err){
    if(err instanceof KnowledgeError&&!err.uncertain)throw err;
  }
  // A lost response can leave the write committed. Verify its exact immutable contents, without replaying it.
  const observed=await api.request<RecipeDetail>(path+'/revisions/'+(detail.version+1)).catch(()=>null);
  if(observed&&matches(observed.data))return observed.data;
  throw new KnowledgeError('Recipe save status unknown',0,'recipe_cut_unknown');
}
