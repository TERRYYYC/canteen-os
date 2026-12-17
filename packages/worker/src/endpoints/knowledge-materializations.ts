import type { Ctx } from '../context.js';
import { githubClient } from '../context.js';
import { boundedBytes } from '../bounded-body.js';
import type { Repository } from '../github.js';
import { fail, HttpError, refusal, validationFailure, type Words } from '../http.js';
import { contractHash, dependencyIds, recipeMaterializationFiles, type ConflictingUnknowns, type Detail, type KnowledgeTechnique, type PinnedDependencies, type PinnedImage, type RuleReference } from '../knowledge-materialization.js';
import { inspectImage } from '../image-integrity.js';
import { validateEntity } from '../validate.js';
import { commitImmutableFiles } from '../write.js';
import { completeKnowledgeImageRights } from '@canteenos/core';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A JSON answer is only read field by field once it is an object; anything else is an incomplete answer. */
const record=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const KB_URL=/^http:\/\/127\.0\.0\.1:(?:4390|4391|4392)\/?$/;

export async function readKnowledge(ctx:Ctx,path:string):Promise<unknown>{
  const configured=ctx.env.KNOWLEDGE_BASE_URL;
  if(typeof configured!=='string'||!KB_URL.test(configured))throw fail('not_configured',{message:'菜谱知识库尚未连接'});
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10000);
  try{
    const send=ctx.env.__knowledgeFetch??fetch;
    const response=await send(`${configured.replace(/\/$/,'')}/api/v1${path}`,{method:'GET',headers:{'X-KB-Client':'web'},redirect:'manual',signal:controller.signal});
    if(response.status===404)throw fail('not_found');
    if(response.status!==200||!/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type')??''))throw fail('upstream_error',{message:'菜谱知识库未返回完整的审核资料'});
    const bytes=await boundedBytes(response.body,2*1024*1024,controller.signal);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }catch(error){
    if(error instanceof Error&&error.name==='HttpError')throw error;
    throw fail('upstream_error',{message:'菜谱知识库暂时无法读取审核版本'});
  }finally{clearTimeout(timer);}
}

async function readKnowledgeImage(ctx:Ctx,assetId:string,expectedHash:string):Promise<PinnedImage>{
  const configured=ctx.env.KNOWLEDGE_BASE_URL;
  if(typeof configured!=='string'||!KB_URL.test(configured)||!UUID.test(assetId)||!/^[0-9a-f]{64}$/.test(expectedHash))throw fail('invalid_source');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  try{
    const send=ctx.env.__knowledgeFetch??fetch;
    const response=await send(`${configured.replace(/\/$/,'')}/api/v1/assets/${assetId}/content`,{method:'GET',headers:{'X-KB-Client':'web'},redirect:'manual',signal:controller.signal});
    const mime=response.headers.get('Content-Type')??'';
    if(response.status!==200||!/^image\/(?:png|jpeg|webp)(?:;|$)/i.test(mime))throw fail('invalid_source',{message:'知识库图片未返回有效的同版字节'});
    const bytes=await boundedBytes(response.body,8*1024*1024,controller.signal);
    const info=inspectImage(bytes);
    const expectedMime=info?.ext==='jpg'?'image/jpeg':info?`image/${info.ext}`:'';
    if(!info||mime.split(';')[0]?.toLowerCase()!==expectedMime)throw fail('invalid_source',{message:'知识库图片格式不完整'});
    const digest=await crypto.subtle.digest('SHA-256',new Uint8Array(bytes));
    const actual=[...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,'0')).join('');
    if(actual!==expectedHash)throw fail('invalid_source',{message:'知识库图片与固定版本的哈希不一致'});
    return {assetId,bytes,ext:info.ext,rights:{license:''}};
  }catch(error){
    if(error instanceof Error&&error.name==='HttpError')throw error;
    throw fail('invalid_source',{message:'知识库同版图片暂不可用'});
  }finally{clearTimeout(timer);}
}

export async function handleKnowledgeMaterialization(ctx:Ctx){
  const candidateId=ctx.params.id??'';
  if(!UUID.test(candidateId)||ctx.url.search)throw fail('bad_id');
  if(!ctx.body||Array.isArray(ctx.body)||typeof ctx.body!=='object')throw fail('bad_json');
  const body=ctx.body as Record<string,unknown>;
  // reviewer / note are still accepted from older pages and ignored: approval is not part of freezing (ADR-0011).
  if(Object.keys(body).some(key=>!['recipeVersion','reviewer','note'].includes(key)))throw fail('bad_json');
  const candidate=record(await readKnowledge(ctx,`/favorites/candidates/${candidateId}`)) as {id?:unknown;recipeId?:string;recipeVersion?:number;effectiveRecipeVersion?:unknown}|null;
  if(!candidate||candidate.id!==candidateId)throw fail('invalid_source');
  // A candidate is usable once it has been saved as a recipe; its source review state is not checked.
  if(!UUID.test(candidate.recipeId??'')||!Number.isSafeInteger(candidate.recipeVersion))throw fail('not_found',{message:'这条候选还没有存成菜谱'});
  // The save keeps the source version and, in the same transaction, the organized one to use. A version the caller
  // names is kept as chosen; a receipt from before the field keeps the source version; a bad value is refused, never
  // replaced by the latest revision.
  const effective=candidate.effectiveRecipeVersion;
  if(effective!==undefined&&(typeof effective!=='number'||!Number.isSafeInteger(effective)||effective<candidate.recipeVersion!))throw fail('invalid_source');
  const version=body.recipeVersion??effective??candidate.recipeVersion;
  if(!Number.isSafeInteger(version)||typeof version!=='number'||version<1||version>1000000)throw fail('bad_json');
  return materializeSavedRecipe(ctx,candidate.recipeId!,version,candidateId);
}

/**
 * Read-only check of one exact version: the same reads, dependency pinning or restoring, image checks, file
 * comparison and pre-write checks as fixing it, without writing. The weekly preview uses it to show only versions
 * that can be fixed and to remember the snapshot each would be fixed with.
 */
export async function handleRecipeMaterializationCheck(ctx:Ctx){
  const recipeId=ctx.params.id??'',version=Number(ctx.params.version);
  if(!UUID.test(recipeId)||ctx.url.search||!/^[1-9][0-9]{0,6}$/.test(ctx.params.version??''))throw fail('bad_id');
  return materializeSavedRecipe(ctx,recipeId,version,undefined,true);
}

export async function handleRecipeMaterialization(ctx:Ctx){
  const recipeId=ctx.params.id??'';
  if(!UUID.test(recipeId)||ctx.url.search)throw fail('bad_id');
  if(!ctx.body||Array.isArray(ctx.body)||typeof ctx.body!=='object')throw fail('bad_json');
  const body=ctx.body as Record<string,unknown>,version=body.recipeVersion,expected=body.expectedSnapshotHash;
  if(Object.keys(body).some(key=>key!=='recipeVersion'&&key!=='expectedSnapshotHash')||!Number.isSafeInteger(version)||typeof version!=='number'||version<1||version>1000000)throw fail('bad_json');
  // 08's weekly adoption names the snapshot the cook was shown: anything else is refused before it is written.
  if(expected!==undefined&&(typeof expected!=='string'||!/^[0-9a-f]{64}$/.test(expected)))throw fail('bad_json');
  return materializeSavedRecipe(ctx,recipeId,version,undefined,false,expected);
}

/** Whether the recipe of one fixed dish is archived now, with the same read and refusals as the fix (the plan write's guard). */
export async function recipeArchivedNow(ctx:Ctx,recipeId:string,version:number):Promise<boolean>{
  return (await readRecipeState(ctx,recipeId,version)).current.archived;
}
/** Which version is current and whether the recipe is archived; any approval record in the reply is ignored (ADR-0011). */
type RecipeState = {recipeId:string;recipeVersion:number;current:{version:number;archived:boolean}};
async function readRecipeState(ctx:Ctx,recipeId:string,version:number):Promise<RecipeState>{
  const value=record(await readKnowledge(ctx,`/recipes/${recipeId}/revisions/${version}/adoption`)) as RecipeState|null;
  if(!value||value.recipeId!==recipeId||value.recipeVersion!==version||!value.current||!Number.isSafeInteger(value.current.version)||value.current.version<version||typeof value.current.archived!=='boolean')throw fail('invalid_source');
  return value;
}
const ARCHIVED='已归档的菜谱不能排进菜单';
/** A version fixed before whose first dependencies or files cannot be shown to be the original (08). */
const unverifiable=()=>refusal('fixed_snapshot_unverifiable',[{path:'',words:{
  zh:'这一版菜谱已经排进过菜单，但核实不了当时用的食材或技法，不能再次固定；要用新的食材资料，请另存菜谱新版本',
  en:'This recipe version is already on a menu, but the ingredients or techniques it was fixed with cannot be verified, so it cannot be fixed again; save a new recipe version to use new ingredient data',
  uk:'Ця версія рецепта вже є в меню, але продукти чи техніки, з якими її додано, не вдається перевірити, тож повторно додати її не можна; щоб використати нові дані продуктів, збережіть нову версію рецепта'}}]);
/** What this version would be fixed with differs from the snapshot the caller checked (08's weekly adoption). */
const snapshotChanged=()=>refusal('snapshot_changed',[{path:'',words:{
  zh:'这一版要固定的内容和你核对时不同（标准食材、技法或已固定的快照变了），没有写入；请重新核对后再采用',
  en:'What this version would be fixed with is not what was checked (a standard ingredient, a technique or the fixed snapshot changed); nothing was written; check it again before adopting',
  uk:'Те, з чим цю версію було б додано, не збігається з перевіреним (змінився стандартний продукт, техніка або зафіксований знімок); нічого не записано; перевірте ще раз перед додаванням'}}]);
const INCOMPLETE='这一版菜谱资料不完整，不能固定到菜单';
/** A list the knowledge base sends whose every entry is an object (absent only where it may be absent). */
const records=(value:unknown,optional=false)=>value===undefined?optional:Array.isArray(value)&&value.every(item=>record(item)!==null);
const RULES_UNREADABLE='师傅规则表格式不对，不能核对按规则填的值';

/** Why a revision cannot be frozen yet, in the kitchen's words (ADR-0012). */
const WORDS={
  unsourced:{zh:'份数按每份记的菜，每个用量都要写明出处',
    en:'For a dish counted per serving, every amount needs its source',
    uk:'Для страви, яку рахують на одну порцію, у кожної кількості має бути вказане джерело'},
  unclassified:{zh:'这一版有还没分类的「视频里没说清」条目，分完类再排进菜单',
    en:'This version has “not said in the video” items that are not sorted into a kind yet; sort them, then put it on a menu',
    uk:'У цій версії є пункти «у відео не сказано», яким ще не дали категорію; спершу розсортуйте їх, тоді додавайте в меню'},
  misplaced:{zh:'「视频里没说清」的条目指向这一版里没有的步骤或材料，改好存成新版本再排进菜单',
    en:'A “not said in the video” item points to a step or ingredient this version does not have; fix it and save a new version, then put it on a menu',
    uk:'Пункт «у відео не сказано» вказує на крок або продукт, якого в цій версії немає; виправте й збережіть нову версію, тоді додавайте в меню'},
  ruleMissing:{zh:'按师傅规则填的值，引用的规则不在规则表里',
    en:'A value filled by a chef rule cites a rule that is not in the rule list',
    uk:'Значення, заповнене за правилом шефа, посилається на правило, якого немає в списку правил'},
  ruleKind:{zh:'按师傅规则填的值引用错了规则：用量要引用每份用量规则，净料率要引用净料率规则，每个多少克要引用每个多少克规则',
    en:'A value filled by a chef rule cites the wrong kind of rule: an amount needs a per-serving rule, a yield a yield rule, grams per piece a grams-per-piece rule',
    uk:'Значення, заповнене за правилом шефа, посилається на правило іншого типу: кількість — на правило на порцію, вихід — на правило виходу, грами на штуку — на правило грамів на штуку'},
  ruleUnit:{zh:'按每份用量规则填的用量，单位要和规则一样',
    en:'An amount filled by a per-serving rule must use the rule\'s unit',
    uk:'Кількість, заповнена за правилом на порцію, має бути в тих самих одиницях, що й правило'},
} satisfies Record<string,Words>;

/** The things done ahead (dish-v3 prep-ahead actions), as the kitchen says them. */
const AHEAD:Record<string,Words>={
  marinate:{zh:'腌',en:'marinate',uk:'маринувати'},soak:{zh:'泡',en:'soak',uk:'замочити'},
  brine:{zh:'卤',en:'simmer in the spiced broth',uk:'тушкувати в пряному відварі'},rest:{zh:'醒',en:'rest the dough',uk:'дати тісту відпочити'},
  cool:{zh:'晾凉',en:'cool',uk:'остудити'},other:{zh:'另做准备',en:'some other preparation',uk:'інша підготовка'},
};
/**
 * ADR-0012 §11: one place, one kind, one item. Two things to do ahead at one place cannot be one item without
 * dropping one, so the chef points each at the ingredient it is for and saves a new version.
 */
function conflictWords({place,actions}:ConflictingUnknowns):Words{
  const said=(lang:keyof Words)=>actions.map(action=>(AHEAD[action]??AHEAD.other!)[lang]);
  const zh=said('zh'),two=actions.length===2;
  return {
    zh:`${{step:'同一步',component:'同一样材料',dish:'整道菜上'}[place]}有${two?'两':'几'}件要提前做的事（${zh.join('、')}），请在知识库里把它们分别指到${zh.map(a=>`要${a}`).join('、')}的那样材料上，再存成新版本`,
    en:`${{step:'One step',component:'One ingredient',dish:'The whole dish'}[place]} has ${two?'two':'several'} things to do ahead (${said('en').join(', ')}); in the recipe library, point each one at the ingredient it is for, then save a new version`,
    uk:`${{step:'На одному кроці',component:'В одного продукту',dish:'Для всієї страви'}[place]} є ${two?'дві справи':'кілька справ'}, які треба зробити заздалегідь (${said('uk').join(', ')}); у базі рецептів прив’яжіть кожну до продукту, якого вона стосується, і збережіть нову версію`,
  };
}

type ChefRule={id:string;kind:RuleReference['kind'];unit?:string};
/** The chef rules at the head being written on, read like data/techniques.json (missing file: no rules yet). */
async function readChefRules(gh:Repository,head:string):Promise<Map<string,ChefRule>>{
  const file=await gh.getFile('data/chef-rules.json',head);
  let rules:ChefRule[];
  try{rules=file?JSON.parse(file.text):[];}catch{throw fail('invalid_source',{message:RULES_UNREADABLE});}
  if(!validateEntity('chef-rules',rules).valid||new Set(rules.map(rule=>rule.id)).size!==rules.length)throw fail('invalid_source',{message:RULES_UNREADABLE});
  return new Map(rules.map(rule=>[rule.id,rule]));
}

/** ADR-0012 §3: a rule value cites a rule that exists, of its kind, and (per serving) in the qty's unit. Same check as build-data. */
function checkRuleReferences(rules:Map<string,ChefRule>,references:RuleReference[]){
  const problems=references.flatMap(reference=>{
    const rule=rules.get(reference.ruleId);
    const words=!rule?WORDS.ruleMissing:rule.kind!==reference.kind?WORDS.ruleKind
      :reference.unit!==undefined&&rule.unit!==reference.unit?WORDS.ruleUnit:undefined;
    return words?[{path:reference.path,words,detail:reference.ruleId}]:[];
  });
  if(problems.length)throw refusal('rule_reference_invalid',problems);
}

/** Read, at freeze time, the exact ingredient and technique revisions this recipe revision uses. */
async function readDependencies(ctx:Ctx,detail:Detail):Promise<PinnedDependencies>{
  const {ingredientIds,techniqueIds}=dependencyIds(detail);
  if(ingredientIds.length+techniqueIds.length>200||[...ingredientIds,...techniqueIds].some(id=>!UUID.test(id)))throw fail('invalid_source',{message:'菜谱引用的食材或技法不完整，不能固定到菜单'});
  const pinned=async (kind:'ingredients'|'techniques',id:string)=>{
    const current=(record(await readKnowledge(ctx,`/${kind}/${id}`))??{}) as {id?:string;version?:number};
    if(current.id!==id||!Number.isSafeInteger(current.version)||current.version!<1)throw fail('invalid_source',{message:'菜谱引用的食材或技法不完整，不能固定到菜单'});
    const revision=(record(await readKnowledge(ctx,`/${kind}/${id}/revisions/${current.version}`))??{}) as {id?:string;version?:number;ingredient?:Record<string,unknown>;technique?:KnowledgeTechnique;createdAt?:string};
    if(revision.id!==id||revision.version!==current.version)throw fail('invalid_source',{message:'菜谱引用的食材或技法不完整，不能固定到菜单'});
    return revision;
  };
  const ingredients:PinnedDependencies['ingredients']=[];
  for(const id of ingredientIds){
    const revision=await pinned('ingredients',id);
    if(!revision.ingredient||typeof revision.ingredient!=='object')throw fail('invalid_source',{message:'菜谱引用的食材或技法不完整，不能固定到菜单'});
    ingredients.push({id,version:revision.version!,ingredient:revision.ingredient,...(typeof revision.createdAt==='string'?{createdAt:revision.createdAt}:{})});
  }
  const techniques:PinnedDependencies['techniques']=[];
  for(const id of techniqueIds){
    const revision=await pinned('techniques',id);
    const technique=revision.technique;
    if(!technique||!['cut','heat','pretreat'].includes(technique.kind)||!technique.name)throw fail('invalid_source',{message:'菜谱引用的食材或技法不完整，不能固定到菜单'});
    techniques.push({id,hash:await contractHash(technique),technique});
  }
  return {ingredients,techniques};
}

type Frozen={dish:{components?:unknown;steps?:unknown;provenance:{snapshotHash:string}};techniques:unknown[]};
/** The dish this exact recipe version was frozen as, if any, read at one head together with the technique list. */
async function frozenDish(gh:Repository,recipeId:string,version:number):Promise<Frozen|null>{
  const head=await gh.getHeadSha();
  const file=await gh.getFile(`data/dishes/kb-${recipeId.replaceAll('-','')}-v${version}.json`,head);
  if(!file)return null;
  let parsed:unknown;
  try{parsed=JSON.parse(file.text);}catch{throw unverifiable();}
  // Shape first: a dish that is not an object cannot be compared, so it cannot be shown to be the original.
  const dish=record(parsed) as Frozen['dish']|null;
  if(!dish||!validateEntity('dish',dish).valid)throw unverifiable();
  const source=record((dish as {provenance?:unknown}).provenance) as {source?:unknown;recipeId?:unknown;recipeVersion?:unknown;snapshotHash?:unknown}|null;
  if(source?.source!=='knowledge'||source.recipeId!==recipeId||source.recipeVersion!==version||typeof source.snapshotHash!=='string'||!/^[0-9a-f]{64}$/.test(source.snapshotHash))
    throw unverifiable();
  const list=await gh.getFile('data/techniques.json',head);
  let techniques:unknown;
  try{techniques=list?JSON.parse(list.text):[];}catch{throw unverifiable();}
  if(!Array.isArray(techniques))throw unverifiable();
  return {dish,techniques};
}

/**
 * The revisions a recipe version was first frozen with, as its dish records them. Ingredients by canonical id and
 * version, read back from the KB by that number: the Git file is a projection and cannot rebuild the hash.
 * Techniques by the hash in their reference, from the technique list of the same commit. Anything that cannot be
 * shown to be the original is refused; it is never filled in from the current KB.
 */
async function restoreDependencies(ctx:Ctx,detail:Detail,{dish,techniques}:Frozen):Promise<PinnedDependencies>{
  const {ingredientIds,techniqueIds}=dependencyIds(detail);
  const components=(Array.isArray(dish.components)?dish.components:[]) as {canonicalIngredientId?:unknown;canonicalIngredientVersion?:unknown;prep?:{techniqueRef?:unknown}}[];
  const steps=(Array.isArray(dish.steps)?dish.steps:[]) as {techniqueRef?:unknown}[];
  const versions=new Map<string,number>();
  for(const component of components){
    const id=component.canonicalIngredientId,version=component.canonicalIngredientVersion;
    if(id===undefined)continue;
    if(typeof id!=='string'||!UUID.test(id)||typeof version!=='number'||!Number.isSafeInteger(version)||version<1||(versions.has(id)&&versions.get(id)!==version))throw unverifiable();
    versions.set(id,version);
  }
  if(JSON.stringify([...versions.keys()].sort())!==JSON.stringify(ingredientIds))throw unverifiable();
  const ingredients:PinnedDependencies['ingredients']=[];
  for(const id of ingredientIds){
    const version=versions.get(id)!;
    let revision:{id?:string;version?:number;ingredient?:Record<string,unknown>;createdAt?:string}|null;
    try{revision=record(await readKnowledge(ctx,`/ingredients/${id}/revisions/${version}`));}
    catch(error){if(error instanceof HttpError&&error.status===404)throw unverifiable();throw error;}
    if(!revision||revision.id!==id||revision.version!==version||!revision.ingredient||typeof revision.ingredient!=='object')throw unverifiable();
    ingredients.push({id,version,ingredient:revision.ingredient,...(typeof revision.createdAt==='string'?{createdAt:revision.createdAt}:{})});
  }
  const refs=new Set([...components.map(component=>component.prep?.techniqueRef),...steps.map(step=>step.techniqueRef)].filter((ref):ref is string=>typeof ref==='string'));
  if([...refs].some(ref=>!techniqueIds.some(id=>ref.startsWith(`kbt-${id.replaceAll('-','')}-`))))throw unverifiable();
  const restored:PinnedDependencies['techniques']=[];
  for(const id of techniqueIds){
    const prefix=`kbt-${id.replaceAll('-','')}-`,mine=[...refs].filter(ref=>ref.startsWith(prefix));
    const entry=mine.length===1?techniques.find(item=>(item as {id?:unknown})?.id===mine[0]) as ({id:string}&KnowledgeTechnique)|undefined:undefined;
    if(!entry)throw unverifiable();
    const {id:_ref,...technique}=entry;
    const hash=await contractHash(technique);
    if(`${prefix}${hash.slice(0,12)}`!==entry.id)throw unverifiable();
    restored.push({id,hash,technique:technique as KnowledgeTechnique});
  }
  return {ingredients,techniques:restored};
}

async function materializeSavedRecipe(ctx:Ctx,recipeId:string,version:number,candidateId?:string,dryRun=false,expectedSnapshotHash?:string){
  // Archive is checked just before writing, so a revision frozen before it was archived still replays as unchanged.
  // The answer says whether the recipe is archived: a replay of its history is no ground to put it in a new plan.
  const {current}=await readRecipeState(ctx,recipeId,version);
  const detail=record(await readKnowledge(ctx,`/recipes/${recipeId}/revisions/${version}`)) as Detail|null;
  if(!detail||detail.id!==recipeId||detail.version!==version||!record(detail.recipe))throw fail('invalid_source');
  // Shapes first: every list read below holds objects, and an image address is text, or the version is incomplete.
  if(!records(detail.recipe.ingredients)||!records(detail.recipe.steps)||!records(detail.recipe.assets,true)||!records(detail.media,true)
    ||(detail.media??[]).some(item=>item.url!==undefined&&typeof item.url!=='string'))throw fail('invalid_source',{message:INCOMPLETE});
  const gh=githubClient(ctx);
  // A version frozen before is checked against what it was frozen with; it is never rebuilt from today's ingredients.
  // Only a new recipe revision takes a renamed ingredient or a new technique.
  const frozen=await frozenDish(gh,recipeId,version);
  const dependencies=frozen?await restoreDependencies(ctx,detail,frozen):await readDependencies(ctx,detail);
  const pinnedImages:PinnedImage[]=[];
  const media=detail.media??[];
  const used=new Set((detail.recipe.assets??[]).filter(ref=>ref.role==='cover'||ref.role==='step').map(ref=>ref.assetId));
  if(used.size>20)throw fail('invalid_source',{message:'此版本图片超过 20 张，请先整理菜谱'});
  let imageBytes=0;
  for(const item of media){
    if(!used.has(item.assetId)||item.kind!=='image'||item.status!=='ready'||
      !item.url?.startsWith('/api/v1/assets/')||!completeKnowledgeImageRights(item.rights))continue;
    const match=/^\/api\/v1\/assets\/([0-9a-f-]{36})\/content$/.exec(item.url);
    if(!match||match[1]!==item.assetId||!/^[0-9a-f]{64}$/.test(item.sha256??''))throw fail('invalid_source',{message:'菜谱图片缺少可核对的素材哈希'});
    const image=await readKnowledgeImage(ctx,item.assetId,item.sha256!);
    imageBytes+=image.bytes.length;
    if(imageBytes>32*1024*1024)throw fail('invalid_source',{message:'此版本图片合计超过 32 MiB'});
    image.rights=item.rights!;
    pinnedImages.push(image);
  }
  let materialized;
  try{materialized=await recipeMaterializationFiles(detail,dependencies,pinnedImages);}catch{throw fail('invalid_source',{message:INCOMPLETE});}
  for(const file of materialized.files){
    const kind=file.path.startsWith('data/dishes/')?'dish':'ingredient';
    const checked=validateEntity(kind,JSON.parse(file.text));
    if(!checked.valid)throw validationFailure(checked.errors);
  }
  if(frozen&&materialized.snapshotHash!==frozen.dish.provenance.snapshotHash)throw unverifiable();
  if(expectedSnapshotHash!==undefined&&materialized.snapshotHash!==expectedSnapshotHash)throw snapshotChanged();
  const outcome=await commitImmutableFiles(gh,[...materialized.files.map(file=>({path:file.path,bytes:new TextEncoder().encode(file.text)})),...materialized.imageFiles],
    {subject:`data(knowledge): 固定菜谱 ${materialized.dishRef}`,role:ctx.role,endpoint:ctx.endpointConcrete,techniques:materialized.techniques,dryRun,beforeWrite:async head=>{
      // Recheck just before the write: a recipe archived in the meantime is never frozen.
      if((await readRecipeState(ctx,recipeId,version)).current.archived)throw fail('review_required',{message:ARCHIVED});
      // ADR-0012 §1: a legacy revision whose servings say 1 has qty taken from the original recipe, with no source.
      // Like the archive check, this only stops new writes: a version written before still replays as unchanged.
      if(materialized.unsourcedQuantities.length)throw refusal('quantity_source_required',materialized.unsourcedQuantities.map(path=>({path,words:WORDS.unsourced})));
      // ADR-0012 §11: an item goes on the menu with its kind and place. One with no kind waits for #184 (never
      // guessed as "other"); one pointing at a step or row this version lacks has no place to go.
      if(materialized.misplacedUnknowns.length)throw refusal('recipe_unknowns_misplaced',materialized.misplacedUnknowns.map(path=>({path,words:WORDS.misplaced})));
      if(materialized.unclassifiedUnknowns.length)throw refusal('recipe_unknowns_unclassified',materialized.unclassifiedUnknowns.map(path=>({path,words:WORDS.unclassified})));
      // One place, one kind (D3 §2.2): neither action is dropped; the chef splits them in the KB.
      if(materialized.conflictingUnknowns.length)throw refusal('recipe_unknowns_conflicting',materialized.conflictingUnknowns.map(conflict=>({path:conflict.path,words:conflictWords(conflict)})));
      if(materialized.ruleReferences.length)checkRuleReferences(await readChefRules(gh,head),materialized.ruleReferences);
    }});
  // fixed: complete and identical; repair: a frozen version with parts that can be restored; new: never fixed.
  if(dryRun)return {ok:true,check:true,state:outcome.unchanged?'fixed':frozen?'repair':'new',dishRef:materialized.dishRef,recipeId,recipeVersion:detail.version,
    snapshotHash:materialized.snapshotHash,unresolvedCount:materialized.unresolvedCount,commit:outcome.commit,archived:current.archived};
  return {ok:true,dishRef:materialized.dishRef,recipeId,recipeVersion:detail.version,
    ...(candidateId?{candidateId}:{}),snapshotHash:materialized.snapshotHash,unresolvedCount:materialized.unresolvedCount,
    commit:outcome.commit,unchanged:outcome.unchanged,archived:current.archived};
}
