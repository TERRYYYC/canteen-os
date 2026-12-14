import {attachMenuWork,otherSourceUrl} from './douyin-work';
import {recipeLibraryLine,recordValue,supportDetails,word} from './record-display';
/** Read-only raw details from one fixed projection. Scaling remains in core estimates. */
import type { TeamMealsProjection, I18nString, ImageRef, Technique } from '@canteenos/core';
import type { RevisionAsset } from '../api/team-meals';
import { append, h } from '../dom';
import { chefOnly } from './chef-only';
import { pick, type Lang } from '../i18n';
import { action, onDetached, text } from './team-ui';
import {componentAmounts} from './purchase-amounts';
import {displayQuantity,localPrepSize,localRecordedAmount,quantityText,unitName} from './quantity-text';
import {knowledgeCoverState,type KnowledgeCoverState} from './knowledge-cover-status';
import {markContent} from './content-language';
export {quantityText} from './quantity-text';
const copy={
 missing:['未录','Not recorded','Не записано'],qty:['用量未录','Quantity not recorded','Кількість не записано'],taste:['适量','To taste','За смаком'],
 role:['材料角色','Ingredient role','Роль інгредієнта'],main:['主料','Main ingredient','Основний інгредієнт'],seasoning:['调料','Seasoning','Приправа'],
 package:['包装规格','Package size','Розмір упаковки'],supplier:['供应商','Supplier','Постачальник'],price:['记录价格','Recorded price','Записана ціна'],min:['最小起订包数','Minimum packs','Мінімум упаковок'],
 base:['基准单位','Base unit','Базова одиниця'],stock:['资料中的现有量（不是本次判断）','Recorded on hand (separate from this list)','Записаний залишок (окремо від цього списку)'],track:['记录库存','Track stock','Облік запасів'],
 source:['资料版本','Source version','Версія даних'],current:['另看当前资料','View current information separately','Окремо переглянути поточні дані'],
 sources:['哪些菜用到它','Recipes that use this ingredient','У яких стравах використовується'],missingSource:['未找到资料，原引用已保留','Information missing; original reference retained','Даних немає; вихідне посилання збережено'],
 imageMissing:['同版图片不可用','Same-version image unavailable','Зображення цієї версії недоступне'],imageLoading:['正在读取同版图片','Loading same-version image','Завантаження зображення цієї версії'],license:['许可','License','Ліцензія'],author:['作者','Author','Автор'],
 imageUnrecorded:['图片未录','Image not recorded','Зображення не записано'],imageNeedsImage:['待补图','Image needed','Потрібно додати зображення'],imageRightsPending:['还没有照片','No photo yet','Фото ще немає'],imageExternal:['外部图片未固定','External image not pinned','Зовнішнє зображення не закріплено'],
 recipe:['原配方用量，未缩放','Original recipe quantities, unscaled','Початкові кількості рецепта, без масштабування'],baseServings:['原配方基准份数','Original recipe servings','Порції вихідного рецепта'],
 components:['食材与调料','Ingredients and seasonings','Інгредієнти та приправи'],steps:['完整做法','Full method','Повний спосіб приготування'],technique:['技法','Technique','Техніка'],
 provenance:['配方来源','Recipe source','Джерело рецепта'],confidence:['记录的置信度','Recorded confidence','Записана впевненість'],
 size:['切配规格','Prep size','Розмір підготовки'],timing:['准备时机','Prep timing','Час підготовки'],note:['备注','Note','Примітка'],
 languages:['三语原文','Original language versions','Оригінальні мовні версії'],
} as const;
type Key=keyof typeof copy;
const lookup=<T>(map:Record<string,T>,id:string):T|undefined=>Object.hasOwn(map,id)?map[id]:undefined;
const tr=(lang:Lang,key:Key)=>copy[key][lang==='zh'?0:lang==='en'?1:2];
export function safeLink(value:string|undefined):string|null {
  if(!value||!/^https?:\/\//i.test(value))return null;
  try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)?url.href:null;}catch{return null;}
}
export interface DetailOptions {
  localTeam?:boolean;
  lang:Lang;projection:TeamMealsProjection;kind:'ingredient'|'dish';id:string;
  asset:(owner:string,pointer:string)=>Promise<RevisionAsset>;
  techniqueAsset?:(techniqueRef:string)=>Promise<RevisionAsset>;
  href:(kind:'ingredient'|'dish',id:string)=>string;
  /** Opens the live record in the chef back office: shown only while a chef token is present. */
  current?:()=>void;
}
export function renderTeamDetails(el:HTMLElement,options:DetailOptions):()=>void {
  const {lang,projection,kind,id}=options,t=(key:Key)=>tr(lang,key),urls=new Set<string>();let live=true;
  el.classList.add('tm-detail');
  let stopWork:(()=>void)|undefined;
  const dispose=()=>{live=false;stopWork?.();for(const url of urls)URL.revokeObjectURL(url);urls.clear();};
  const stop=onDetached(el,dispose);
  const missing=()=>h('span',{class:'muted'},t('missing'));
  const fact=(label:string,value:string|number|boolean|undefined)=>h('div',{class:'tm-fact'},h('dt',{},label),h('dd',{},value===undefined?missing():typeof value==='boolean'?recordValue(value,lang)!:String(value)));
  // ADR-0013 §3: recipe text is shown in the page language when translated; still the recorded Chinese, it is marked.
  const shown=(tag:'a'|'h2'|'p'|'span'|'dd',attrs:Record<string,string>,value:string)=>markContent(h(tag,attrs,value),value,lang);
  const recordFact=(label:string,value:string|undefined)=>h('div',{class:'tm-fact'},h('dt',{},label),value===undefined?h('dd',{},missing()):shown('dd',{},value));
  const names=(name:I18nString)=>h('details',{class:'tm-detail-languages'},h('summary',{},t('languages')),h('dl',{class:'tm-facts'},...(['zh','en','uk'] as const).map(code=>fact(code.toUpperCase(),name[code]))));
  const link=(url:string|undefined,label:string):HTMLElement=>{const safe=safeLink(url);return safe?h('a',{href:safe,target:'_blank',rel:'noopener noreferrer'},label):h('span',{},label,': ',url??t('missing'));};
  function image(ref:ImageRef|undefined,owner:string,pointer:string,placeholder=false,read?:()=>Promise<RevisionAsset>,missingCover:KnowledgeCoverState='not-recorded'):HTMLElement {
    const box=h('figure',{class:'tm-detail-image'});
    if(!ref){if(placeholder){const key=missingCover==='needs-image'?'imageNeedsImage':missingCover==='rights-pending'?'imageRightsPending':missingCover==='external-unpinned'?'imageExternal':missingCover==='unavailable'?'imageMissing':'imageUnrecorded';box.setAttribute('data-asset-state',missingCover);box.append(h('p',{class:'muted'},t(key)));}return box;}
    const state=h('p',{class:'muted',role:'status'},t('imageLoading'));box.append(state,h('figcaption',{},h('details',{},h('summary',{},word(lang,'图片来源与许可','Image source and license','Джерело зображення й ліцензія')),`${t('license')}: ${ref.license} · ${t('author')}: ${ref.author??t('missing')} · `,link(ref.sourceUrl,word(lang,'查看来源','View source','Переглянути джерело')))));
    void (read?read():options.asset(owner,pointer)).then(result=>{
      if(!live||!el.isConnected)return;
      if(result.sourceRevision!==projection.sourceRevision)throw new Error('revision_mismatch');
      const url=URL.createObjectURL(result.bytes);urls.add(url);
      const img=h('img',{src:url,alt:kind==='dish'?pick(lookup(projection.dishes,id)?.name,lang):pick(lookup(projection.ingredients,id)?.name,lang),loading:'lazy'});
      img.addEventListener('error',()=>{img.remove();state.textContent=t('imageMissing');URL.revokeObjectURL(url);urls.delete(url);});
      state.textContent='';box.prepend(img);
    }).catch(()=>{if(live)state.textContent=t('imageMissing');});return box;
  }
  function technique(id:string|undefined):HTMLElement {
    if(!id)return h('p',{class:'muted'},`${t('technique')}: ${t('missing')}`);
    const value:Technique|undefined=projection.techniques.find(x=>x.id===id);
    return h('div',{},h('p',{},`${t('technique')}: ${value?pick(value.name,lang):t('missingSource')}`),value?names(value.name):null,value?.note?h('p',{},pick(value.note,lang)):null,value?.image?image(value.image,'data/techniques.json','',false,()=>options.techniqueAsset?options.techniqueAsset(id):Promise.reject(new Error('technique_asset_unavailable'))):null);
  }
  function renderSources():void {
    el.append(h('h3',{},t('sources')));
    const sources=projection.collection.items.flatMap(item=>item.sources.filter(source=>(source.ingredientRef??item.ingredientRef)===id));
    for(const source of sources)el.append(h('div',{class:'tm-detail-source-recipe'},`${source.date} · ${text(lang,source.mealType)} · `,shown('a',{href:options.href('dish',source.dishRef)},pick(lookup(projection.dishes,source.dishRef)?.name,lang)||t('missingSource')),supportDetails(lang,`${source.menuPlanRef} / ${source.mealIndex} / ${source.componentIndex}`)));
  }
  const record=kind==='ingredient'?lookup(projection.ingredients,id):lookup(projection.dishes,id);
  append(el,chefOnly(()=>h('details',{class:'tm-source'},h('summary',{},word(lang,'支持用资料版本','Source version for support','Версія даних для підтримки')),h('code',{},projection.sourceRevision))));
  if(!record){el.append(h('p',{role:'alert'},t('missingSource')),supportDetails(lang,id));const current=options.current;if(current)append(el,chefOnly(()=>action(t('current'),current)));if(kind==='ingredient')renderSources();return ()=>{stop();dispose();};}
  el.append(shown('h2',{},pick(record.name,lang)),supportDetails(lang,h('p',{class:'tm-detail-id'},id)));
  const owner=`data/${kind==='dish'?'dishes':'ingredients'}/${id}.json`;
  el.append(image(record.image,owner,'/image',true,undefined,kind==='dish'?knowledgeCoverState(lookup(projection.dishes,id)):'not-recorded'));
  el.append(names(record.name));
  if(kind==='ingredient'){
    const item=lookup(projection.ingredients,id)!,p=item.purchase;
    el.append(h('dl',{class:'tm-facts'},fact(t('role'),item.role?t(item.role):undefined),fact(t('base'),item.baseUnit?unitName(item.baseUnit,lang):undefined),fact(t('supplier'),p?.supplier),fact(t('package'),p?displayQuantity({value:p.packSize,unit:p.packUnit},lang):undefined),fact(t('min'),p?.minPacks),fact(t('price'),p?.lastPrice?`${p.lastPrice.amount} ${p.lastPrice.currency}`:undefined),fact(t('track'),item.trackStock),fact(t('stock'),item.onHand===undefined?undefined:item.baseUnit?displayQuantity({value:item.onHand,unit:item.baseUnit},lang):item.onHand)));
    if(item.externalId)el.append(supportDetails(lang,`Wikidata: ${item.externalId}`));
    renderSources();
  }else{
    const dish=lookup(projection.dishes,id)!;
    el.append(shown('p',{},pick(dish.description,lang)||t('missing')),h('dl',{class:'tm-facts'},fact(t('baseServings'),dish.baseServings),fact(t('provenance'),recordValue(dish.provenance?.source,lang))));
    if(dish.provenance?.source==='knowledge'){
      append(el,recipeLibraryLine(lang,dish.provenance.recipeVersion));
      const provenance=dish.provenance;
      append(el,chefOnly(()=>h('a',{href:`#/admin/knowledge/${provenance.recipeId}/revisions/${provenance.recipeVersion}`},word(lang,'打开固定菜谱版本','Open frozen recipe version','Відкрити версію рецепта'))));
    }
    if(options.localTeam && dish.provenance){
      const head=chefOnly(()=>h('div',{}));
      if(head){
        el.append(head);
        stopWork=attachMenuWork(head,dish.provenance,(zh,en,uk)=>word(lang,zh,en,uk));
      }
    }
    // A limited Mac session can read a shopping list without kitchen access.
    // It must not fall back to the original unverified video URL.
    const filterSources=options.localTeam || import.meta.env?.VITE_LOCAL_MODE==='1';
    const sourceLink=(url?:string)=>filterSources?otherSourceUrl(url):url;
    const original=dish.provenance && 'videoUrl' in dish.provenance && sourceLink(dish.provenance.videoUrl);
    if(original)el.append(link(original,original));
    el.append(h('h3',{},t('components')),h('p',{class:'muted'},t('recipe')));
    if(!dish.components?.length)el.append(h('p',{role:'status'},t('missing')));
    for(const [index,component] of (dish.components??[]).entries()){
      const ingredient=lookup(projection.ingredients,component.ingredientRef),prep=component.prep;
      const {original,kitchen}=componentAmounts(dish,component,lang,localRecordedAmount(projection.localized,id,index,'originalAmount' in component?component.originalAmount:undefined,lang));
      const card=h('section',{class:'tm-card','data-component-index':index},h('h4',{},shown('a',{href:options.href('ingredient',component.ingredientRef)},ingredient?pick(ingredient.name,lang):component.ingredientRef)),
        original?h('p',{},`${word(lang,'原方','Original','Оригінал')}: `,shown('span',{'data-original-amount':''},original)):null,
        kitchen?h('p',{},`${word(lang,'食堂配方','Kitchen recipe','Рецепт кухні')}: ${kitchen}`):null,
        !original&&!kitchen?h('p',{},quantityText(undefined,lang)):null,
        h('p',{class:'muted'},`${t('role')}: ${ingredient?.role?t(ingredient.role):t('missing')}`));
      if(prep)card.append(technique(prep.techniqueRef),h('dl',{class:'tm-facts'},recordFact(t('size'),localPrepSize(projection.localized,id,index,prep.size,lang)),fact(t('timing'),recordValue(prep.timing,lang)),recordFact(t('note'),prep.note?pick(prep.note,lang):undefined)),image(prep.image,owner,`/components/${index}/prep/image`));
      if('originalPreparation' in component&&component.originalPreparation)card.append(h('p',{},`${word(lang,'原方预处理','Original preparation','Підготовка')}: `,shown('span',{},pick(component.originalPreparation,lang))));
      if(component.confidence)card.append(supportDetails(lang,h('small',{},`${t('confidence')}: ${component.confidence.value} · ${component.confidence.source}`)));
      el.append(card);
    }
    el.append(h('h3',{},t('steps')));
    if(!dish.steps?.length)el.append(h('p',{class:'muted'},t('missing')));
    for(const [index,step] of (dish.steps??[]).entries()){
      const card=h('section',{class:'tm-card','data-step-index':index},h('h4',{},String(index+1)),shown('p',{},pick(step.text,lang)),names(step.text),technique(step.techniqueRef),image(step.image,owner,`/steps/${index}/image`));
      if(step.clip){
        const url=sourceLink(step.clip.videoUrl);
        card.append(h('p',{},`${step.clip.start}s–${step.clip.end}s`,url?h('span',{},' · ',link(url,url)):null));
      }
      el.append(card);
    }
  }
  const current=options.current;if(current)append(el,chefOnly(()=>action(t('current'),current)));
  return ()=>{stop();dispose();};
}
