import { favoriteDouyinUrl } from '@canteenos/core';
import { ingredientList } from './recipe-view';
import { douyinWorkLink } from '../../douyin-work';
import { h, replace } from '../../../dom';
import { onRoute } from '../../../router';
import { onAuthSessionChange } from '../../../admin/token';
import type { PageCtx } from '../../../types';
import { getKnowledgeApi, KnowledgeError, type I18n, type Recipe } from '../../../api/knowledge';
import { contractErrorText } from '../../../admin/kit';
import { bindInboxValue, inboxBuffer, writeInbox } from './inbox-state';
import { SYSTEM_REVIEWER, SYSTEM_NOTE } from './review-label';
import './inbox.css';
import { words, button, field, safeExternal } from './ui';
import { parseFavoritesCsv, type FavoriteCsvRow } from './favorites-csv';

type Batch = { id: string; claimedCount: number; submittedCount: number; validCount: number; insertedCount: number; rejectedCount: number; coverageGap: number; importedAt: string; replayed?: boolean; rejections?: { rowNumber: number; code: string }[] };
type CandidateSummary = { candidateId:string; title:I18n; status:string; ingredientCount:number; stepCount:number; illustrationCount:number; thumbnailAssetId?:string|null; unresolvedCount:number };
type Item = { id: string; platform?: string; contentId: string; kind: 'video' | 'note'; url: string; index: number; author: string; cardAlt: string; displayText: string; state: string; candidateSummary?:CandidateSummary|null; lastError?: string; classification?: { reviewer:string;reason:string;createdAt:string } };
type Capture = { id: string; status: string; method: string; sha256: string; capturedAt: string; evidence: { sourceUrl: string; text?: string; media?: { sha256:string; durationMs:number; byteCount:number; sourceMethod:string }; segments?: { id?:string; kind: string; locator: string; text: string; startMs?:number; endMs?:number }[]; images?: { url: string; role: string; licenseStatus: string; sourceUrl: string; locator?: string }[] } };
type Illustration = { id:string; assetId:string; url:string; sourceMediaSha256:string; frameMs:number; role:'ingredient'|'step'|'finished'; stepId:string; caption:{zh?:string;en?:string;uk?:string}; sourceUrl:string; author:string; rightsState:'unknown' };
const imageControllers=new Set<AbortController>(), imageUrls=new Set<string>();
const previewLoads=new Map<Element,()=>void>();
let previewObserver:IntersectionObserver|null=null;
let imageEpoch=0;
function releaseInboxImages():void { imageEpoch++;previewObserver?.disconnect();previewObserver=null;previewLoads.clear();for(const controller of imageControllers)controller.abort();imageControllers.clear();for(const url of imageUrls)URL.revokeObjectURL(url);imageUrls.clear(); }
onRoute(releaseInboxImages,false);
onAuthSessionChange(releaseInboxImages);
type Candidate = { id: string; captureId: string; status: string; digest?: string; recipe: Recipe; fieldEvidence: unknown; imageCandidates: unknown[]; illustrations?:Illustration[]; unresolved?:string[]; recipeId?: string; recipeVersion?: number; reviewer?: string; reviewNote?: string };
/** #164: the platform is a tag on a favorite, not its own inbox. Unknown codes are shown as recorded, never guessed. */
const PLATFORMS: [code:string, zh:string, en:string, uk:string][] = [
  ['douyin','抖音','Douyin','Douyin'],['bilibili','B站','Bilibili','Bilibili'],
  ['xiaohongshu','小红书','Xiaohongshu','Xiaohongshu'],['wechat_channels','视频号','WeChat Channels','WeChat Channels'],
];
/** The KB list cannot filter by platform, so a platform filter reads every page up to this bound and filters here. */
const PLATFORM_SCAN_PAGES = 30;
const stateName: Record<string, [string,string,string]> = {
  evidence_pending:['等待作品正文','Waiting for source text','Очікування тексту джерела'],
  evidence_ready:['已有作品证据','Source evidence ready','Джерело перевірено'],
  needs_review:['还没存成菜谱','Not saved as a recipe yet','Ще не збережено як рецепт'],
  approved:['已存为菜谱','Saved as a recipe','Збережено як рецепт'],
  blocked_auth:['访问受限','Access restricted','Доступ обмежено'],
  unavailable:['作品不可用','Source unavailable','Джерело недоступне'],
  non_recipe:['非菜谱','Not a recipe','Не рецепт'],
  rejected:['不要了','Set aside','Відкладено'],
};
let inboxGeneration = 0, mountedInbox: HTMLElement | null = null;
onRoute(() => { inboxGeneration++; mountedInbox = null; }, false);
onAuthSessionChange(() => { inboxGeneration++; if (mountedInbox?.isConnected) replace(mountedInbox); });
const lines = (value: string) => value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
const duration = (ms:number) => `${String(Math.floor(ms/60000)).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}`;
function amountLabel(row:NonNullable<Recipe['ingredients']>[number], unknown:string):string {
  const value=row.amount;
  // Format 3 candidates (KB #182) carry only the original wording and its number.
  if(!value)return row.originalAmount||(row.originalQty?`${row.originalQty.value??''} ${row.originalQty.unit}`.trim():'')||unknown;
  if(value.kind==='exact')return `${value.value} ${value.unit}`;
  return value.raw || unknown;
}

function amount(raw: string): { kind: 'unknown'; raw?: string } | { kind: 'to_taste' | 'text'; raw: string } | { kind: 'exact'; value: string; unit: string; raw: string } {
  if (!raw) return { kind:'unknown' };
  if (raw === '适量') return { kind:'to_taste',raw };
  const match = /^(?:([1-9]\d*(?:\.\d+)?)|(0\.\d*[1-9]\d*))\s*(\S.*)$/.exec(raw);
  if (match && !/[\-~～至到]/.test(match[3]!)) return { kind:'exact',value:match[1] ?? match[2]!,unit:match[3]!.trim(),raw };
  return { kind:'text',raw };
}

function recipeProposal(title: string, titleQuote: string, ingredientsText: string, stepsText: string) {
  const ingredients = lines(ingredientsText).map(line => {
    const [name,raw,quote,locator] = line.split('|').map(x => x.trim());
    if (!name || !quote || !locator) throw new Error('每行食材须写：名称 | 原方用量 | 原文引句 | 位置');
    return { value: { id:crypto.randomUUID(),name:{ zh:name },amount:amount(raw ?? ''),rawText:quote }, evidence:{ quote,locator } };
  });
  const steps = lines(stepsText).map(line => {
    const [description,quote,locator] = line.split('|').map(x => x.trim());
    if (!description || !quote || !locator) throw new Error('每行步骤须写：步骤说明 | 原文引句 | 位置');
    return { value:{ id:crypto.randomUUID(),text:{ zh:description } }, evidence:{ quote,locator } };
  });
  if (!title.trim() || !titleQuote.trim()) throw new Error('请填写菜名及菜名的原文引句。');
  return { recipe:{ title:{ zh:title.trim() }, tags:[],ingredients:ingredients.map(x => x.value),steps:steps.map(x => x.value),sources:[],assets:[] },
    fieldEvidence:{ title:{ quote:titleQuote.trim(),locator:'作品正文或字幕' },ingredients:ingredients.map(x => x.evidence),steps:steps.map(x => x.evidence) } };
}

export async function renderInbox(root: HTMLElement, ctx: PageCtx, active: () => boolean, shared?: { q: string }): Promise<void> {
  releaseInboxImages();
  const generation = ++inboxGeneration; mountedInbox = root;
  const current = () => generation === inboxGeneration && active();
  ctx.setReloadCoverage?.('tracked');
  const t = words(ctx.lang), api = getKnowledgeApi();
  const platformText=(code?:string)=>{const p=PLATFORMS.find(row=>row[0]===code);return p?t(p[1],p[2],p[3]):(code||t('平台未记录','Platform not recorded','Платформу не записано'));};
  const errorText = (error: unknown): string => {
    if (error instanceof KnowledgeError) {
      if (error.status === 401) return t('访问会话已失效或更换，请重新打开师傅链接。','Your access session expired or changed. Reopen the chef link.','Сеанс доступу закінчився або змінився. Відкрийте посилання шефа.');
      if (error.status === 403) return t('当前权限不能执行此操作，输入已保留。','This access cannot perform this action. Your input is preserved.','Цей доступ не дозволяє дію. Введені дані збережено.');
      if (error.uncertain) return t('操作结果暂时无法确认，输入已保留。请核对或重试原请求。','The result is unconfirmed. Your input is preserved. Check or retry the original request.','Результат не підтверджено. Дані збережено. Перевірте або повторіть початковий запит.');
      return contractErrorText(error.code, ctx.lang) ?? t('操作未完成，输入已保留；可展开查看具体原因。','The action failed. Your input is preserved; expand the details for the cause.','Дію не виконано. Дані збережено; розгорніть подробиці.');
    }
    return error instanceof Error ? error.message : t('请求未完成，请重试。','Request failed. Retry.','Запит не виконано. Повторіть.');
  };
  function showError(target: HTMLElement, error: unknown) {
    replace(target, h('p', {role:'alert'}, errorText(error)), error instanceof Error ? h('details',{class:'kb-inbox-error-support'},h('summary',{},t('查看错误详情','Error details','Подробиці помилки')),
      h('pre',{},error instanceof KnowledgeError ? JSON.stringify({status:error.status,code:error.code,message:error.message,details:error.details},null,2) : error.message)) : null);
  }
  const stateText=(value:string)=>{const labels=stateName[value];return labels?t(...labels):t('待处理','To do','Потрібно обробити');};
  const titleText=(value:I18n|undefined)=>value?.[ctx.lang]||value?.zh||value?.en||value?.uk||'';
  const importBuffer=inboxBuffer('favorites-import');
  importBuffer.refresh=()=>{if(current()){updateImportControls();importRetryNotice();if(!importBuffer.error)void Promise.all([loadBatches(),loadItems(true)]);}};
  let csvRows=importBuffer.extras.csvRows as FavoriteCsvRow[]|undefined, prepared=importBuffer.extras.prepared as Batch|undefined, loading=false, cursor:string|null=null, searchTerm=shared?.q ?? '', platformFilter='all', listEpoch=0, fileReadEpoch=0;
  const info = h('div'), cards = h('div', { class:'kb-inbox-list' }), batchInfo = h('div');
  const localCatalog = import.meta.env?.VITE_LOCAL_MODE === '1';
  const searchInput=h('input',{type:'search',placeholder:t('例如：陈皮排骨','For example: tangerine peel ribs','Наприклад: реберця')}) as HTMLInputElement;
  searchInput.value=searchTerm;
  function search() {
    searchTerm=searchInput.value.trim();
    if(shared)shared.q=searchTerm;
    void loadItems(true);
  }
  const searchButton=button(localCatalog ? t('搜索收藏','Search favorites','Шукати в обраному') : t('搜索菜名','Search recipe names','Пошук за назвою'),search);
  const searchForm=h('form',{class:'kb-inbox-search'},field(localCatalog ? t('按菜名、食材、做法、作品文字或作者搜索','Search by dish, ingredient, method, source text or creator','Шукати за назвою, інгредієнтом, способом приготування, текстом чи автором') : t('按菜名搜索','Search by recipe name','Пошук за назвою'),searchInput),searchButton);
  searchForm.addEventListener('submit',event=>{event.preventDefault();search();});
  let stateFilter='';
  const states=h('div',{class:'kb-inbox-platforms',role:'group','aria-label':t('菜谱状态','Recipe status','Стан рецепта')});
  for(const [value,label] of [
    ['',t('全部收藏','All favorites','Усе обране')],
    ['needs_review',localCatalog ? t('待整理','To organize','До опрацювання') : t('菜谱草稿','Recipe drafts','Чернетки рецептів')],
    ['approved',t('已存为菜谱','Saved as a recipe','Збережено як рецепт')],
    ['evidence_ready',t('仅有原始资料','Source only','Лише джерело')],
  ] as const){
    const chip=button(label,()=>{
      if(stateFilter===value)return;
      stateFilter=value;
      for(const other of states.querySelectorAll('button'))other.setAttribute('aria-pressed',String(other===chip));
      void loadItems(true);
    });
    chip.setAttribute('aria-pressed',String(value===stateFilter));states.append(chip);
  }
  const platformChips=h('div',{class:'kb-inbox-platforms',role:'group','aria-label':t('平台','Platform','Платформа')});
  for(const [code,label] of [['all',t('全部','All','Усі')],...PLATFORMS.map(row=>[row[0],t(row[1],row[2],row[3])])] as [string,string][]){
    const chip=button(label,()=>{if(platformFilter===code)return;platformFilter=code;for(const other of platformChips.querySelectorAll('button'))other.setAttribute('aria-pressed',String(other===chip));void loadItems(true);});
    chip.setAttribute('aria-pressed',String(code===platformFilter));chip.setAttribute('data-platform',code);platformChips.append(chip);
  }
  const file = h('input',{ type:'file',accept:'.csv,text/csv' }) as HTMLInputElement;
  const claimed = h('input',{ type:'number',min:'0',step:'1' }) as HTMLInputElement;
  bindInboxValue(importBuffer,'claimed',claimed,'');
  const inspect = button(t('检查 CSV','Inspect CSV','Перевірити CSV'),()=>void prepare(),true);
  const apply = button(t('确认入箱','Add to inbox','Додати до вхідних'),()=>void importRows()); apply.disabled = !prepared || importBuffer.busy || importBuffer.unknown;
  const more = button(t('继续加载','Load more','Завантажити ще'),()=>void loadItems(false)); more.hidden = true;
  if(!localCatalog)root.append(h('div',{class:'kb-header'},h('h2',{},t('收藏','Favorites','Обране')),h('a',{class:'kb-link',href:'#/admin/knowledge'},t('返回菜谱库','Back to recipe library','До бібліотеки рецептів'))),
    h('p',{class:'kb-muted'},t('找到想要的菜，存为菜谱，再在菜谱里排进菜单。保存菜谱不会自动发布菜单。','Find a dish, save it as a recipe, then put it on a menu from the recipe. Saving never publishes a menu.','Знайдіть страву, збережіть як рецепт, потім додайте в меню з рецепта. Збереження не публікує меню.')));
  root.append(h('section',{class:'kb-panel'},!localCatalog && h('h3',{},t('找一款做法','Find a recipe','Знайти рецепт')),searchForm,states,
      localCatalog ? h('details',{class:'kb-platform-filter'},h('summary',{},t('按平台筛选','Filter by platform','Фільтр за платформою')),platformChips) : platformChips,
      !localCatalog && h('p',{class:'kb-muted'},t('列表显示原片参考图与做法摘要。','The list shows source-frame previews and recipe summaries.','Список показує кадри оригіналу й короткий опис.'))),
    h('section',{class:'kb-panel'},h('h3',{},t('收藏作品','Favorites','Обрані матеріали')),cards,more),
    h('details',{class:'kb-panel kb-inbox-import'},h('summary',{},t('导入抖音收藏 CSV（管理）','Import Douyin favorites CSV (administration)','Імпорт CSV обраного Douyin (керування)')),
      h('div',{class:'kb-inbox-import-body'},h('div',{class:'kb-actions'},field(t('CSV 文件','CSV file','Файл CSV'),file),field(t('收藏夹页面计数','Collection count','Кількість у колекції'),claimed),inspect,apply),
        h('p',{class:'kb-muted'},t('检查不会写库。卡片文字只作为线索，不能直接批准成菜谱。','Inspection does not write. Card text is a lead, not verified recipe evidence.','Перевірка не записує дані. Текст картки — лише підказка.')),info,batchInfo)));
  if (import.meta.env?.VITE_LOCAL_MODE === '1') {
    const panel = h('details', {class:'kb-panel'});
    const counts = h('p', {role:'status'});
    const inboxTotals = h('p', {class:'kb-muted'});
    const start = button(t('解析「吃的」收藏夹','Process food favorites','Обробити кулінарну колекцію'), () => void refresh(true));
    start.hidden = true;
    panel.append(h('summary', {}, t('本机解析','Local processing','Локальна обробка')), counts, inboxTotals, start);
    root.append(panel);
    type BatchProgress = {configured:boolean; running:boolean; canStart:boolean; processed:number; total:number; existing:number; candidates:number; evidence:number; failed:number;inbox?:{recipes:number;sourceOnly:number;unavailable:number;skipped:number;pending:number}};
    async function refresh(begin = false) {
      if (!current() || !panel.isConnected) return;
      start.disabled = true;
      try {
        if (begin) await api.request('/favorites/processing', {method:'POST'});
        const {data} = await api.request<BatchProgress>('/favorites/processing');
        if (!current() || !panel.isConnected) return;
        start.hidden = !data.canStart || !data.configured;
        start.disabled = data.running;
        if(data.running)panel.open=true;
        const state = data.running ? t('正在解析','Processing','Виконується')
          : (data.total && data.processed < data.total ? t('已中断，可接续','Interrupted, ready to resume','Перервано, можна продовжити') : t('空闲','Idle','Очікує'));
        counts.textContent = data.configured
          ? t(`本批${state} · 已检查 ${data.processed}/${data.total}，失败 ${data.failed}`,
              `Batch: ${state} · checked ${data.processed}/${data.total}, ${data.failed} failed`,
              `Пакет: ${state} · перевірено ${data.processed}/${data.total}, помилок ${data.failed}`)
          : t('请先配置本机收藏解析环境。','Configure local favorites processing first.','Спершу налаштуйте локальну обробку.');
        const live = data.inbox;
        inboxTotals.textContent = live ? t(
          `「吃的」现有 ${live.recipes} 条带菜谱、${live.sourceOnly} 条仅有原文、${live.skipped} 条已排除、${live.unavailable} 条来源不可用、${live.pending} 条待处理。`,
          `Food favorites: ${live.recipes} with recipes, ${live.sourceOnly} source only, ${live.skipped} excluded, ${live.unavailable} unavailable, ${live.pending} pending.`,
          `Колекція «吃的»: ${live.recipes} з рецептами, ${live.sourceOnly} лише з джерелом, ${live.skipped} виключено, ${live.unavailable} недоступно, ${live.pending} очікують.`) : '';
        if (data.running) window.setTimeout(() => void refresh(), 15000);
      } catch (error) {
        if (current()) { counts.textContent = errorText(error); start.disabled = false; }
      }
    }
    void refresh();
  }
  function updateImportControls(){const locked=importBuffer.busy||importBuffer.unknown;file.disabled=locked;claimed.disabled=locked;inspect.disabled=locked||loading;apply.disabled=locked||loading||!importBuffer.extras.prepared;}
  updateImportControls();
  file.addEventListener('change',async()=>{if(importBuffer.busy||importBuffer.unknown)return;const epoch=++fileReadEpoch;importBuffer.generation++;delete importBuffer.extras.file;delete importBuffer.extras.csvRows;prepared=undefined;delete importBuffer.extras.prepared;apply.disabled=true;csvRows=undefined;replace(info);
    const selected=file.files?.[0];if(!selected)return;
    try { const parsed=parseFavoritesCsv(await selected.text());if(!current()||epoch!==fileReadEpoch)return;csvRows=parsed;importBuffer.extras.file=selected;importBuffer.extras.csvRows=csvRows;importBuffer.generation++;replace(info,h('p',{role:'status'},`${selected.name} · ${csvRows.length} ${t('条卡片','cards','карток')}`)); }
    catch(error){if(current()&&epoch===fileReadEpoch)replace(info,h('p',{role:'alert'},errorText(error))); }
  });
  claimed.addEventListener('input',()=>{prepared=undefined;delete importBuffer.extras.prepared;apply.disabled=true;});
  const retainedFile=importBuffer.extras.file as File|undefined;
  if(retainedFile)replace(info,h('p',{role:'status'},`${t('已选择文件','Selected file','Вибраний файл')}: ${retainedFile.name}`));
  function importRetryNotice(){if(importBuffer.error)showError(info,importBuffer.error);if(importBuffer.unknown)info.append(button(t('核对或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void retryImport()));}
  importRetryNotice();
  async function prepare() {
    if (importBuffer.busy||importBuffer.unknown)return;
    if (!csvRows || loading) { if (!csvRows) replace(info,h('p',{role:'alert'},t('请先选择收藏 CSV。','Choose a favorites CSV first.','Спочатку виберіть CSV.'))); return; }
    const count=Number(claimed.value);if(!claimed.value.trim()||!Number.isSafeInteger(count)||count<0){replace(info,h('p',{role:'alert'},t('页面计数必须是非负整数。','The collection count must be a whole number.','Кількість має бути цілим числом.')));return;}
    const inspectionGeneration=importBuffer.generation;loading=true;updateImportControls();
    try { const { data }=await api.request<Batch>('/favorites/import/prepare',{method:'POST',body:JSON.stringify({folder:csvRows[0]?.folder??'吃的',claimedCount:count,rows:csvRows})});
      if(!current()||inspectionGeneration!==importBuffer.generation)return;prepared=data;importBuffer.extras.prepared=data;apply.disabled=false;
      replace(info,h('p',{role:'status'},`${t('有效','Valid','Коректні')} ${data.validCount} · ${t('坏行','Rejected rows','Відхилені рядки')} ${data.rejectedCount} · ${t('差额待查','Gap to inspect','Різниця')} ${data.coverageGap}`),
        ...(data.rejections?.length?[h('details',{},h('summary',{},t('查看坏行','View rejected rows','Переглянути відхилення')),h('pre',{},JSON.stringify(data.rejections,null,2)))]:[])); }
    catch(error){if(current())replace(info,h('p',{role:'alert'},errorText(error)));}
    finally{loading=false;if(current())updateImportControls();}
  }
  async function importRows() {
    if(!prepared||!csvRows||loading||importBuffer.busy||importBuffer.unknown)return;loading=true;file.disabled=true;claimed.disabled=true;inspect.disabled=true;apply.disabled=true;
    try {const data=await writeInbox<Batch>(importBuffer,'/favorites/import/apply',{folder:csvRows[0]?.folder??'吃的',claimedCount:Number(claimed.value),rows:csvRows},['claimed']);
      delete importBuffer.extras.file;
      if(!current())return;replace(info,h('p',{role:'status'},`${t('已入箱','Imported','Імпортовано')} ${data.validCount} · ${t('本次新建','New this time','Нових')} ${data.replayed?0:data.insertedCount} · ${t('差额待查','Gap','Різниця')} ${data.coverageGap}${data.replayed?` · ${t('重复导入已识别','Repeat import recognized','Повторний імпорт розпізнано')}`:''}`));await Promise.all([loadBatches(),loadItems(true)]);}
    catch(error){if(current()){showError(info,error);if(importBuffer.unknown)info.append(button(t('核对或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void retryImport()));}}
    finally{loading=false;if(current())updateImportControls();}
  }
  async function retryImport(){if(importBuffer.busy)return;try{await writeInbox(importBuffer);delete importBuffer.extras.file;if(current()){replace(info,h('p',{role:'status'},t('原导入请求已确认。','Original import confirmed.','Початковий імпорт підтверджено.')));await Promise.all([loadBatches(),loadItems(true)]);}}catch(error){if(current())importRetryNotice();}finally{if(current())updateImportControls();}}
  async function loadBatches(){try{const {data}=await api.request<{items:Batch[]}>('/favorites/imports');if(!current())return;
    const latest=data.items[0];replace(batchInfo,latest?h('p',{class:'kb-status'},`${t('收藏卡片入箱','Source cards imported','Імпортовано картки джерел')}: ${latest.validCount}/${latest.claimedCount} · ${t('差额','Gap','Різниця')} ${latest.coverageGap} · ${t('坏行','Rejected','Відхилено')} ${latest.rejectedCount} · ${t('这是收藏 CSV 覆盖数，不是已解析菜谱数。','This counts imported CSV cards, not analyzed recipes.','Це кількість карток CSV, а не проаналізованих рецептів.')}`):h('p',{class:'kb-muted'},t('尚未导入收藏。','No favorites imported yet.','Ще нічого не імпортовано.')));
  }catch(error){if(current())replace(batchInfo,h('p',{role:'alert'},errorText(error)));}}
  async function loadItems(reset:boolean){if(reset){listEpoch++;releaseInboxImages();cursor=null;replace(cards);}const epoch=listEpoch;
    // No folder filter: favorites from every platform and collection are listed; the platform is a tag (#164).
    const page=async(limit:number,after:string|null)=>{
      const params=new URLSearchParams({limit:String(limit)});
      if(stateFilter)params.set('state',stateFilter);
      if(searchTerm){
        params.set('q',searchTerm);
        if(localCatalog)params.set('scope','source');
      }
      if(after)params.set('cursor',after);
      return (await api.request<{items:Item[];nextCursor:string|null}>(`/favorites/items?${params}`)).data;
    };
    try{
      // truncated: the platform scan stopped at its page limit, so a later page may still hold matches.
      let shown=0,truncated=false;
      if(platformFilter==='all'){const data=await page(50,cursor);if(!current()||epoch!==listEpoch)return;
        for(const item of data.items)cards.append(renderItem(item));shown=data.items.length;cursor=data.nextCursor;more.hidden=!cursor;}
      else{more.hidden=true;let after:string|null=null,pages=0;
        do{const data=await page(100,after);if(!current()||epoch!==listEpoch)return;
          for(const item of data.items)if(item.platform===platformFilter){cards.append(renderItem(item));shown++;}after=data.nextCursor;pages++;}
        while(after&&pages<PLATFORM_SCAN_PAGES);
        truncated=!!after;
        if(truncated&&shown)cards.append(h('p',{class:'kb-muted'},t('收藏太多，这里只按平台筛了前 3000 条。','Too many favorites: only the first 3000 were filtered by platform.','Забагато обраного: за платформою відфільтровано лише перші 3000.')));}
      if(reset&&!shown)cards.append(h('p',{class:'kb-muted'},localCatalog && searchTerm ? (truncated ? t('已筛的作品里没有匹配的收藏。','No matching favorites in the scanned items.','Серед переглянутих немає збігів.') : t('没有匹配的收藏。','No matching favorites.','Немає відповідного обраного.')) : truncated?(searchTerm?t('已筛的前 3000 条里没有找到这个菜名的草稿，后面的还没筛。','No candidate in the first 3000 favorites matches that recipe name; the rest were not filtered.','Серед перших 3000 обраних рецептів за цією назвою немає; решту не фільтрували.'):t('已筛的前 3000 条里没有这个平台的收藏，后面的还没筛。','None of the first 3000 favorites is from this platform; the rest were not filtered.','Серед перших 3000 обраних немає жодного з цієї платформи; решту не фільтрували.')):searchTerm?t('没有找到这个菜名的草稿。','No candidate matches that recipe name.','За цією назвою рецептів не знайдено.'):platformFilter!=='all'?t('这个平台还没有收藏。','No favorites from this platform yet.','З цієї платформи ще немає обраного.'):t('收件箱还没有作品。','The inbox is empty.','Вхідні порожні.')));
    }catch(error){if(current()&&epoch===listEpoch)cards.append(h('p',{role:'alert'},errorText(error)));}}
  function previewImage(assetId:string,title:string):{element:HTMLElement;dispose:()=>void}{
    const frame=h('span',{class:'kb-inbox-preview','data-asset-state':'loading'},t('原片参考图读取中','Loading source frame','Завантаження кадру'));
    const controller=new AbortController(),epoch=imageEpoch;let objectUrl:string|undefined,started=false;
    imageControllers.add(controller);
    function dispose(){previewObserver?.unobserve(frame);previewLoads.delete(frame);controller.abort();imageControllers.delete(controller);if(objectUrl&&imageUrls.delete(objectUrl))URL.revokeObjectURL(objectUrl);objectUrl=undefined;}
    function load(){if(started||controller.signal.aborted||epoch!==imageEpoch||!current()||!frame.isConnected)return;started=true;
      void api.image(`/api/v1/assets/${assetId}/content`,controller.signal).then(blob=>{
        if(controller.signal.aborted||epoch!==imageEpoch||!current()||!frame.isConnected)return;
        objectUrl=URL.createObjectURL(blob);imageUrls.add(objectUrl);
        const img=h('img',{src:objectUrl,alt:`${title} · ${t('原片参考图，使用权待核实','Source frame, rights unverified','Кадр оригіналу, права не перевірено')}`,loading:'lazy'});
        img.addEventListener('error',()=>{if(!controller.signal.aborted){dispose();frame.setAttribute('data-asset-state','unavailable');replace(frame,t('原片参考图未载入','Source frame unavailable','Кадр недоступний'));}});
        frame.setAttribute('data-asset-state','available');replace(frame,img);
      }).catch(()=>{if(!controller.signal.aborted&&epoch===imageEpoch&&frame.isConnected){frame.setAttribute('data-asset-state','unavailable');replace(frame,t('原片参考图未载入','Source frame unavailable','Кадр недоступний'));}}).finally(()=>imageControllers.delete(controller));
    }
    if(typeof IntersectionObserver==='undefined')queueMicrotask(load);
    else{
      if(!previewObserver)previewObserver=new IntersectionObserver(entries=>{for(const entry of entries){if(!entry.isIntersecting)continue;const ready=previewLoads.get(entry.target);if(ready){previewObserver?.unobserve(entry.target);previewLoads.delete(entry.target);ready();}}},{rootMargin:'160px 0px'});
      previewLoads.set(frame,load);
      queueMicrotask(()=>{if(!controller.signal.aborted&&epoch===imageEpoch&&frame.isConnected)previewObserver?.observe(frame);});
    }
    return {element:frame,dispose};
  }
  function renderItem(item:Item):HTMLElement{
    const body=h('div');let disposePreview=()=>{};
    function summaryParts():HTMLElement[]{
      const candidate=item.candidateSummary,title=titleText(candidate?.title);
      const status=stateText(item.state==='non_recipe'?item.state:candidate?.status??item.state);
      const original = localCatalog ? (item.cardAlt || item.displayText || '').replace(/\s+/g,' ').trim() : '';
      const sourceTitle = original.startsWith(item.author+'：') ? original.slice(item.author.length+1).trim() : original;
      const label=h('span',{class:'kb-inbox-summary-text'},h('strong',{},title||sourceTitle.slice(0,95)||`#${item.index} · ${item.author}`),
        h('small',{},h('span',{class:'kb-inbox-platform','data-platform':item.platform??''},platformText(item.platform)),` · ${status} · #${item.index} · ${item.author} · ${item.kind==='note'?t('图文','Photo post','Фото'):t('视频','Video','Відео')}`));
      if(!candidate)return [h('span',{class:'kb-inbox-badge'},status),label];
      label.append(h('small',{},`${candidate.ingredientCount} ${t('项食材','ingredients','інгредієнтів')} · ${candidate.stepCount} ${t('步做法','steps','кроків')} · ${candidate.illustrationCount} ${t('张原片参考图','source frames','кадрів оригіналу')}`));
      const assetId=candidate.thumbnailAssetId;
      if(assetId&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(assetId)){
        const preview=previewImage(assetId,title||t('菜谱','Recipe','Рецепт'));disposePreview=preview.dispose;
        return [preview.element,label];
      }
      return [h('span',{class:'kb-inbox-preview','data-asset-state':'not-recorded'},t('无参考图','No source frame','Немає кадру')),label];
    }
    const summary=h('summary',{},...summaryParts());
    const detail=h('details',{class:'kb-inbox-item'},summary,body);let loaded=false,detailGeneration=0;
    const buffer=inboxBuffer(`source:${item.id}`);
    const refresh=()=>{if(current()&&detail.isConnected&&detail.open)void loadDetail();};
    buffer.refresh=refresh;
    const detailImageDisposers=new Set<()=>void>();
    detail.addEventListener('toggle',()=>{if(detail.open&&!loaded){loaded=true;void loadDetail();}});
    async function loadDetail(){const readGeneration=++detailGeneration;for(const dispose of detailImageDisposers)dispose();detailImageDisposers.clear();replace(body,h('p',{},t('正在读取证据…','Loading evidence…','Завантаження…')));
      try{const [itemReply,captures,candidates]=await Promise.all([api.request<Item>(`/favorites/items/${item.id}`),api.request<{items:Capture[]}>(`/favorites/items/${item.id}/captures`),api.request<{items:Candidate[]}>(`/favorites/items/${item.id}/candidates`)]);
        if(!current()||!detail.isConnected||readGeneration!==detailGeneration)return;Object.assign(item,itemReply.data);
        const previous=item.candidateSummary;
        // The detail endpoint orders candidates newest first, just like the list.
        const selected=candidates.data.items[0];
        if(selected){
          const illustrations=selected.illustrations??[];
          item.candidateSummary={candidateId:selected.id,title:selected.recipe.title,status:selected.status,
            ingredientCount:selected.recipe.ingredients?.length??0,stepCount:selected.recipe.steps?.length??0,
            illustrationCount:illustrations.length,thumbnailAssetId:previous?.candidateId===selected.id?previous.thumbnailAssetId??null:null,
            unresolvedCount:selected.unresolved?.length??0};
        }else item.candidateSummary=null;
        disposePreview();disposePreview=()=>{};replace(summary,...summaryParts());
        paint(captures.data.items,candidates.data.items);
      }catch(error){if(current()&&detail.isConnected&&readGeneration===detailGeneration)replace(body,h('p',{role:'alert'},errorText(error)),button(t('重试','Retry','Повторити'),()=>void loadDetail()));}}
    function originalUrl() {
      return item.platform === 'douyin' ? favoriteDouyinUrl(item) : safeExternal(item.url);
    }
    function paint(captures:Capture[],candidates:Candidate[]){
      const link=originalUrl();
      const postText=h('textarea',{rows:'6',placeholder:t('粘贴人工核对的原帖正文或字幕','Paste checked post text or transcript','Вставте перевірений текст')}) as HTMLTextAreaElement;
      const locator=h('input',{type:'text',value:'作品正文'}) as HTMLInputElement;
      const method=h('select',{},h('option',{value:'manual_post'},t('原作品正文','Original post text','Текст допису')),h('option',{value:'manual_transcript'},t('人工字幕','Manual transcript','Субтитри'))) as HTMLSelectElement;
      const images=h('textarea',{rows:'3',placeholder:'图片 URL | preview/finished/step/ingredient | unknown/granted/restricted | 位置'}) as HTMLTextAreaElement;
      const captureNotice=h('div');
      const captureButton=button(t('保存作品证据','Save source evidence','Зберегти доказ'),()=>void saveCapture());
      const cardButton=button(t('记录卡片为待核验线索','Save card as unverified lead','Зберегти картку як підказку'),()=>void saveCard());
      const failureText=h('input',{type:'text',placeholder:t('例如：匿名请求 HTTP 403','For example: anonymous request HTTP 403','Наприклад: HTTP 403')}) as HTMLInputElement;
      const failureType=h('select',{},h('option',{value:'blocked_auth'},t('需要授权 / 访问受限','Access restricted','Доступ обмежено')),h('option',{value:'unavailable'},t('作品不可用','Post unavailable','Допис недоступний'))) as HTMLSelectElement;
      const failureButton=button(t('记录采集失败','Record capture failure','Записати помилку'),()=>void saveFailure());
      const nonRecipeReviewer=h('input',{type:'text',placeholder:t('审核人','Reviewer','Рецензент')}) as HTMLInputElement;
      const nonRecipeReason=h('input',{type:'text',placeholder:t('为什么不是配方','Why this is not a recipe','Чому це не рецепт')}) as HTMLInputElement;
      const ready=captures.filter(c=>c.status==='ready');
      const readyCapture=(localCatalog && item.kind==='video' ? ready.find(c=>c.evidence.media) : undefined) ?? ready[0];
      const nonRecipeButton=button(t('标为非菜谱','Mark non-recipe','Не рецепт'),()=>void classify());nonRecipeButton.disabled=!readyCapture||item.state==='approved'||item.state==='non_recipe';
      const imageInfo=captures.flatMap(c=>c.evidence.images??[]).map(i=>h('li',{},`${i.role} · ${i.licenseStatus} · `,h('a',{href:i.url,target:'_blank',rel:'noopener noreferrer'},i.url)));
      const management=h('details',{class:'kb-inbox-management'},h('summary',{},t('采集补录与管理','Source collection and administration','Збирання джерел і керування')),
        h('div',{class:'kb-inbox-management-body'},h('p',{class:'kb-muted'},t('维护来源时展开；这里的记录不代替厨房核定。','Expand to maintain sources. These records do not grant kitchen approval.','Розгорніть для роботи з джерелами. Ці записи не замінюють кухонне схвалення.')),
          h('details',{},h('summary',{},t('收藏卡片原文（未核验）','Saved card text (unverified)','Текст картки (неперевірено)')),h('pre',{},item.cardAlt),h('pre',{},item.displayText)),
          h('div',{class:'kb-actions'},cardButton),field(t('作品正文或字幕','Post text or transcript','Текст або субтитри'),postText),
          h('div',{class:'kb-actions'},field(t('来源位置','Source location','Місце джерела'),locator),field(t('来源方式','Evidence type','Тип джерела'),method),captureButton),
          field(t('图片候选：URL | 角色 | 许可状态 | 位置（可留空）','Image candidates: URL | role | license | locator (optional)','Зображення: URL | роль | дозвіл | місце'),images),captureNotice,
          h('h4',{},t('记录访问失败或非菜谱','Record access failure or non-recipe','Записати помилку або не рецепт')),
          h('div',{class:'kb-actions'},failureType,failureText,failureButton),
          h('p',{class:'kb-muted'},t('非菜谱判断需要先核对作品正文。','Non-recipe decisions require checked post evidence.','Для рішення потрібен перевірений допис.')),
          h('div',{class:'kb-actions'},nonRecipeReviewer,nonRecipeReason,nonRecipeButton),
          h('h4',{},t('已存证据','Saved evidence','Збережені докази')),
          ...captures.map(c=>h('details',{},h('summary',{},`${c.status==='card_only'?t('卡片线索','Card lead','Картка'):c.status} · ${c.method} · ${c.capturedAt}`),
            c.evidence.media?h('p',{class:'kb-muted'},`${t('完整媒体','Full media','Повне відео')} ${duration(c.evidence.media.durationMs)} · SHA-256 ${c.evidence.media.sha256}`):null,
            h('pre',{},c.evidence.text??''),h('details',{},h('summary',{},t('展开音画记录','Timed source observations','Записи джерела')),h('pre',{},JSON.stringify(c.evidence.segments??[],null,2))),h('small',{},c.sha256))),
          ...(imageInfo.length?[h('h4',{},t('图片候选（不自动当成菜照）','Image candidates','Кандидати зображень')),h('ul',{},...imageInfo)]:[]),
          h('h4',{},t('手动生成待审核草稿','Create a review draft manually','Створити чернетку вручну')),proposalForm(captures)));
      const localSource=localCatalog && readyCapture && (readyCapture.evidence.media || readyCapture.evidence.segments?.some(s=>s.kind==='image_text'));
      const unavailable=!readyCapture||item.state==='blocked_auth'||item.state==='unavailable'||item.kind==='note'&&!localSource&&!candidates.length;
      const recovery=button(t('补充来源或记录采集失败','Add source or record capture failure','Додати джерело або записати помилку'),()=>{management.open=true;management.scrollIntoView({block:'start'});postText.focus();});
      const sourcePlayer=!candidates.length && localCatalog && readyCapture?.evidence.media
        ? originalPlayer(readyCapture.evidence.media.sha256) : undefined;
      const shownCandidates=localCatalog ? candidates.slice(0,1) : candidates;
      let otherDrafts:HTMLDetailsElement|null=null;
      if(localCatalog && candidates.length>1){
        const n=candidates.length-1;
        const other=h('details',{},h('summary',{},t(`其他草稿（${n}）`,`Other proposals (${n})`,`Інші чернетки (${n})`)));
        other.addEventListener('toggle',()=>{
          if(other.open && other.childElementCount===1)other.append(...candidates.slice(1).map(c=>candidateView(c,captures)));
        });
        otherDrafts=other;
      }
      replace(body,
        localCatalog && item.kind==='note' && (item.platform==='douyin' || !item.platform) && readyCapture ? galleryViewer():null,
        sourcePlayer?.element ?? null,
        !candidates.length && readyCapture?.evidence.segments?.length
          ? sourceTranscript(readyCapture.evidence.segments,sourcePlayer?.playFrom) : null,
        ...(candidates.length?[h('h4',{},localCatalog ? t('菜谱','Recipes','Рецепти') : t('待审核菜谱草稿','Recipe proposals','Чернетки рецептів')),...shownCandidates.map(c=>candidateView(c,captures,true)),otherDrafts]:[h('p',{class:'kb-muted'},localSource ? t('原文已入箱，还没有菜谱草稿。','Source captured. No recipe draft yet.','Джерело збережено. Чернетки рецепта ще немає.') : t('还没有菜谱草稿，请补充已核对的来源资料。','No recipe draft yet. Add checked source evidence.','Чернетки ще немає. Додайте перевірене джерело.'))]),
        unavailable?h('section',{class:'kb-inbox-recovery'},h('p',{role:'status'},!readyCapture?t('尚无完整来源，不能确认这份草稿。','The complete source is missing; this draft cannot be confirmed.','Повного джерела немає; чернетку не можна підтвердити.'):t('采集需要处理，可补充来源或记录失败原因。','The source needs attention. Add evidence or record the capture failure.','Джерело потребує уваги. Додайте докази або запишіть помилку.')),
          item.lastError?h('p',{role:'alert'},item.lastError):null,recovery):null,
        link?h('a',{href:link,target:'_blank',rel:'noopener noreferrer'},t('打开原作品','Open original post','Відкрити оригінал')):h('span',{},item.url),
        item.classification?h('p',{class:'kb-status'},`${t('非菜谱判定','Non-recipe decision','Не рецепт')}: ${item.classification.reason} · ${item.classification.reviewer}`):null,management);
      for(const [key,control]of Object.entries({postText,locator,method,images,failureText,failureType,nonRecipeReviewer,nonRecipeReason}))bindInboxValue(buffer,key,control);
      function attemptNotice(target:HTMLElement){if(buffer.error)showError(target,buffer.error);if(buffer.unknown)target.append(button(t('核对或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void retry()));}
      async function retry(){if(buffer.busy)return;try{await writeInbox(buffer);if(current())await loadDetail();}catch(error){if(current()){showError(captureNotice,error);attemptNotice(captureNotice);}}}
      if(buffer.error)attemptNotice(captureNotice);
      for(const b of [captureButton,cardButton,failureButton,nonRecipeButton])b.disabled=b.disabled||buffer.busy||buffer.unknown;
      async function saveCapture(){if(!current()||buffer.busy||buffer.unknown)return;const text=postText.value.trim();if(!text){replace(captureNotice,h('p',{role:'alert'},t('请先填写核对过的原文。','Add checked source text first.','Спочатку додайте перевірений текст.')));return;}
        captureButton.disabled=true;try{const imageRows=lines(images.value).map(line=>{const [url,role,licenseStatus,imageLocator]=line.split('|').map(x=>x.trim());
          if(!url||!['preview','finished','step','ingredient'].includes(role??'')||!['unknown','granted','restricted'].includes(licenseStatus??''))throw new Error('图片须写 URL | preview/finished/step/ingredient | unknown/granted/restricted | 位置');
          return {url,role,licenseStatus,sourceUrl:item.url,locator:imageLocator??''};});
          await writeInbox(buffer,`/favorites/items/${item.id}/captures`,{method:method.value,status:'ready',evidence:{sourceUrl:item.url,text,segments:[{kind:method.value==='manual_post'?'post_text':'subtitle',locator:locator.value.trim()||'作品正文',text}],images:imageRows}},['postText','locator','method','images']);if(current())await loadDetail();}
        catch(error){if(current()){showError(captureNotice,error);attemptNotice(captureNotice);}}finally{captureButton.disabled=buffer.busy||buffer.unknown;}}
      async function saveCard(){if(!current()||buffer.busy||buffer.unknown)return;cardButton.disabled=true;try{await writeInbox(buffer,`/favorites/items/${item.id}/captures`,{method:'card',status:'card_only',evidence:{sourceUrl:item.url,text:item.cardAlt}});if(current())await loadDetail();}
        catch(error){if(current()){showError(captureNotice,error);attemptNotice(captureNotice);}}finally{cardButton.disabled=buffer.busy||buffer.unknown;}}
      async function saveFailure(){if(!current()||buffer.busy||buffer.unknown)return;failureButton.disabled=true;try{await writeInbox(buffer,`/favorites/items/${item.id}/captures`,{method:'platform_error',status:failureType.value,evidence:{sourceUrl:item.url,error:failureText.value.trim()}},['failureType','failureText']);if(current())await loadDetail();}
        catch(error){if(current()){showError(captureNotice,error);attemptNotice(captureNotice);}}finally{failureButton.disabled=buffer.busy||buffer.unknown;}}
      async function classify(){if(!current()||buffer.busy||buffer.unknown||!readyCapture)return;nonRecipeButton.disabled=true;try{await writeInbox(buffer,`/favorites/items/${item.id}/classify`,{decision:'non_recipe',captureId:readyCapture.id,reviewer:nonRecipeReviewer.value,reason:nonRecipeReason.value},['nonRecipeReviewer','nonRecipeReason']);if(current())await loadDetail();}
        catch(error){if(current()){showError(captureNotice,error);attemptNotice(captureNotice);}}finally{nonRecipeButton.disabled=buffer.busy||buffer.unknown;}}
    }
    function proposalForm(captures:Capture[]):HTMLElement{
      if(item.state==='non_recipe')return h('p',{class:'kb-muted'},stateText(item.state));
      const eligible=captures.filter(c=>['ready','card_only'].includes(c.status));if(!eligible.length)return h('p',{class:'kb-muted'},t('先保存来源证据或卡片线索。','Save evidence or a card lead first.','Спочатку збережіть доказ або картку.'));
      const captureSelect=h('select',{},...eligible.map(c=>h('option',{value:c.id},`${c.status} · ${c.capturedAt}`))) as HTMLSelectElement;
      const title=h('input',{type:'text'}) as HTMLInputElement,titleQuote=h('input',{type:'text'}) as HTMLInputElement;
      const ingredients=h('textarea',{rows:'5',placeholder:'食材名 | 原方用量 | 原文引句 | 位置'}) as HTMLTextAreaElement;
      const steps=h('textarea',{rows:'5',placeholder:'步骤说明 | 原文引句 | 位置'}) as HTMLTextAreaElement;
      const feedback=h('div'),create=button(t('生成待审核草稿','Create review draft','Створити чернетку'),()=>void propose(),true);
      const proposalBuffer=inboxBuffer(`proposal:${item.id}`);
      proposalBuffer.refresh=refresh;
      for(const [key,control]of Object.entries({captureSelect,title,titleQuote,ingredients,steps}))bindInboxValue(proposalBuffer,key,control);
      create.disabled=proposalBuffer.busy||proposalBuffer.unknown;
      async function propose(){if(!current()||proposalBuffer.busy||proposalBuffer.unknown)return;create.disabled=true;try{
        const selected=eligible.find(c=>c.id===captureSelect.value)!;
        const attempt={captureId:selected.id,...recipeProposal(title.value,titleQuote.value,ingredients.value,steps.value),imageCandidates:(selected.evidence.images??[]).map(i=>({url:i.url,role:i.role,licenseStatus:i.licenseStatus}))};
        await writeInbox(proposalBuffer,`/favorites/items/${item.id}/candidates`,attempt,['captureSelect','title','titleQuote','ingredients','steps']);if(current())await loadDetail();
      }catch(error){if(current()){showError(feedback,error);if(proposalBuffer.unknown)feedback.append(button(t('核对或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void retryProposal()));}}finally{create.disabled=proposalBuffer.busy||proposalBuffer.unknown;}}
      async function retryProposal(){if(proposalBuffer.busy)return;try{await writeInbox(proposalBuffer);if(current())await loadDetail();}catch(error){if(current())proposalNotice();}}
      function proposalNotice(){if(proposalBuffer.error)showError(feedback,proposalBuffer.error);if(proposalBuffer.unknown)feedback.append(button(t('核对或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void retryProposal()));}
      proposalNotice();
      return h('div',{class:'kb-inbox-proposal'},field(t('使用哪次来源','Evidence version','Версія доказу'),captureSelect),field(t('菜名','Recipe name','Назва рецепта'),title),
        field(t('菜名的原文引句','Title quote','Цитата назви'),titleQuote),field(t('食材：每行名称 | 原方用量 | 引句 | 位置','Ingredients: name | original amount | quote | locator','Інгредієнти'),ingredients),
        field(t('步骤：每行步骤 | 引句 | 位置','Steps: action | quote | locator','Кроки'),steps),create,feedback);
    }
    function sourceFigure(image:Illustration):HTMLElement {
      const caption=image.caption[ctx.lang]??image.caption.zh??image.caption.en??image.caption.uk??'';
      const picture=h('div',{class:'kb-reference-picture'}), figure=h('figure',{class:'kb-reference-image','data-role':image.role,'data-step-id':image.stepId},picture,
        h('figcaption',{},caption,h('small',{},`${image.author} · ${t('原片参考图','Source video frame','Кадр оригіналу')} · ${t('使用权待核实','Rights not verified','Права не перевірено')}`)));
      let controller:AbortController|undefined,objectUrl:string|undefined,disposed=false;
      function revoke(){if(objectUrl&&imageUrls.delete(objectUrl))URL.revokeObjectURL(objectUrl);objectUrl=undefined;}
      detailImageDisposers.add(()=>{disposed=true;controller?.abort();if(controller)imageControllers.delete(controller);revoke();});
      function failed(){revoke();if(current()&&figure.isConnected)replace(picture,h('p',{role:'alert'},t('图片未加载，可重试。','Image did not load. Retry.','Зображення не завантажено. Спробуйте знову.')),button(t('重试图片','Retry image','Повторити зображення'),()=>void load()));}
      async function load(){
        if(disposed||!current()||!figure.isConnected)return;
        controller?.abort();revoke();const currentEpoch=imageEpoch,read=new AbortController();controller=read;imageControllers.add(read);
        replace(picture,h('p',{role:'status'},t('正在加载原片图…','Loading source frame…','Завантаження кадру…')));
        try{
          const blob=await api.image(image.url,read.signal);
          if(read.signal.aborted||currentEpoch!==imageEpoch||!current()||!figure.isConnected)return;
          objectUrl=URL.createObjectURL(blob);imageUrls.add(objectUrl);
          const img=h('img',{src:objectUrl,alt:caption,loading:'lazy'});
          img.addEventListener('error',()=>{if(currentEpoch===imageEpoch&&!read.signal.aborted)failed();});
          replace(picture,img);
        }catch{if(!read.signal.aborted&&currentEpoch===imageEpoch)failed();}
        finally{imageControllers.delete(read);}
      }
      queueMicrotask(()=>void load());
      return figure;
    }
    function galleryViewer():HTMLElement {
      const frame=h('div');
      let number=0,total=0,url:string|undefined,read:AbortController|undefined;
      const previous=button(t('上一页','Previous page','Попередня сторінка'),()=>void show(number-1));
      const next=button(t('下一页','Next page','Наступна сторінка'),()=>void show(number+1));
      const count=h('span',{'aria-live':'polite'});
      const controls=h('div',{class:'kb-actions'},previous,count,next);
      const open=button(t('查看本机原图','View local images','Переглянути локальні зображення'),()=>void show(1));
      const panel=h('div',{},open,frame,controls);
      controls.hidden=true;
      function release(){if(url && imageUrls.delete(url))URL.revokeObjectURL(url);url=undefined;}
      detailImageDisposers.add(()=>{read?.abort();release();});
      async function show(target:number){
        const controller=new AbortController();
        read=controller;imageControllers.add(controller);
        open.disabled=previous.disabled=next.disabled=true;
        try{
          const result=await api.galleryPage(item.contentId,target,controller.signal);
          if(!current()||!panel.isConnected||controller.signal.aborted)return;
          number=target;total=result.total;release();
          url=URL.createObjectURL(result.blob);imageUrls.add(url);
          const label=t(`第 ${number} / ${total} 页`,`Page ${number} of ${total}`,`Сторінка ${number} із ${total}`);
          const picture=h('img',{src:url,alt:label});picture.style.maxWidth='100%';
          replace(frame,picture);count.textContent=label;open.hidden=true;controls.hidden=false;
        }catch{
          if(current() && panel.isConnected && !controller.signal.aborted){
            count.textContent=t('本机原图未载入，可重试。','Local image unavailable. Retry.','Зображення не завантажено. Спробуйте ще раз.');
            controls.hidden=false;
          }
        }finally{
          imageControllers.delete(controller);open.disabled=false;previous.disabled=number<=1;next.disabled=number>=total;
        }
      }
      return panel;
    }
    function sourceTranscript(segments:NonNullable<Capture['evidence']['segments']>,playFrom?: (ms:number)=>void):HTMLElement {
      const panel=h('details',{},h('summary',{},t('查看已解析的原文','Read source observations','Прочитати записи джерела')));
      panel.addEventListener('toggle',()=>{
        if(!panel.open || panel.childElementCount>1)return;
        const rows=h('div');
        const label=t('在原文中查找','Find in source','Пошук у джерелі');
        const search=h('input',{type:'search',placeholder:label,'aria-label':label});
        function render(){
          const term=search.value.trim().toLocaleLowerCase();
          const matches=segments.filter(s=>s.text.toLocaleLowerCase().includes(term));
          replace(rows,...matches.map(s=>{
            const ms=s.startMs;
            const time=playFrom && typeof ms==='number' && Number.isFinite(ms) && ms>=0
              ? button(t(`从 ${duration(ms)} 播放`,`Play from ${duration(ms)}`,`Відтворити з ${duration(ms)}`),()=>playFrom(ms)) : null;
            return h('p',{},time,h('small',{},s.locator+' '),s.text);
          }));
          if(!matches.length)rows.append(h('p',{role:'status'},t('原文中没有匹配项。','No matching observations.','Немає збігів у джерелі.')));
        }
        search.addEventListener('input',render);
        panel.append(search,rows);
        render();
      });
      return panel;
    }
    function originalPlayer(hash:string) {
      const element=h('div');
      const read=new AbortController();
      let url:string|undefined, player:HTMLVideoElement|undefined, loading=false, requestedMs=0;
      detailImageDisposers.add(()=>{read.abort(); if(url){URL.revokeObjectURL(url); imageUrls.delete(url);}});
      function seek(){
        if(!player || player.readyState<1 || read.signal.aborted)return;
        player.currentTime=Math.min(requestedMs/1000,player.duration);
        void player.play().catch(()=>{});
      }
      async function playFrom(ms:number){
        requestedMs=ms;
        if(player){seek(); return;}
        if(loading)return;
        loading=true;
        play.disabled=true;
        try{
          const video=await api.original(hash,read.signal);
          if(read.signal.aborted || !current() || !element.isConnected)return;
          url=URL.createObjectURL(video); imageUrls.add(url);
          player=h('video',{controls:true,playsinline:true});
          player.style.maxWidth='100%';
          player.addEventListener('loadedmetadata',seek,{once:true});
          player.src=url;
          replace(element,player);
        }catch{
          if(!read.signal.aborted)replace(element,play,h('p',{role:'alert'},t('本机原片未载入，可重试。','Could not load the local video. Try again.','Не вдалося завантажити відео. Спробуйте ще раз.')));
        }finally{loading=false;play.disabled=false;}
      }
      const play=button(t('播放本机原片','Play local video','Відтворити локальне відео'),()=>void playFrom(0));
      element.append(play);
      return {element,playFrom};
    }
    function candidateView(candidate:Candidate,captures:Capture[],latest=false):HTMLElement{
      const source=captures.find(c=>c.id===candidate.captureId);
      const reviewBuffer=inboxBuffer(`review:${candidate.id}`);
      reviewBuffer.refresh=refresh;
      const result=h('div');
      function reviewError(error:unknown){showError(result,error);if(reviewBuffer.unknown)result.append(button(t('确认或重试原请求','Check or retry original request','Перевірити або повторити початковий запит'),()=>void retryReview()));}
      async function review(decision:'approve'|'reject'){
        if(reviewBuffer.busy||reviewBuffer.unknown)return;
        // The version on screen goes with the decision: a newer or different candidate answers 409 instead of saving (ADR-0013 §6).
        try{await writeInbox(reviewBuffer,`/favorites/candidates/${candidate.id}/review`,{decision,reviewer:SYSTEM_REVIEWER,note:SYSTEM_NOTE,...(candidate.digest?{digest:candidate.digest}:{})});if(current())await loadDetail();}
        catch(error){if(current())reviewError(error);}}
      async function retryReview(){if(reviewBuffer.busy)return;try{await writeInbox(reviewBuffer);if(current())await loadDetail();}catch(error){if(current())reviewError(error);}}
      if(reviewBuffer.error)reviewError(reviewBuffer.error);
      const completeVideo = originalUrl();
      const originalLink = item.platform === 'douyin' && localCatalog
        ? douyinWorkLink(completeVideo, t)
        : completeVideo && h('a',{href:completeVideo,target:'_blank',rel:'noopener noreferrer',class:'kb-full-video'},
            t('▶ 观看完整原视频','▶ Watch the complete source video','▶ Переглянути повне відео'));
      const ingredients=candidate.recipe.ingredients??[],steps=candidate.recipe.steps??[],unresolved=candidate.unresolved??[];
      const illustrations=candidate.illustrations??[];
      const sourceImages=(role:Illustration['role'],stepId?:string)=>illustrations.filter(image=>image.role===role&&(!stepId||image.stepId===stepId)).map(sourceFigure);
      const row=h('details',{class:'kb-inbox-candidate',open:true},h('summary',{},`${titleText(candidate.recipe.title)} · ${stateText(candidate.status)}`),
        h('div',{class:'kb-full-recipe'},
          h('div',{class:'kb-full-recipe-head'},h('h3',{},titleText(candidate.recipe.title)),
            h('p',{class:'kb-muted'},candidate.recipe.baseServings
              ?`${t('原方','Original yield','Оригінал')} ${candidate.recipe.baseServings} ${t('份','servings','порцій')}`
              :t('原方没说几份','The source does not say how many servings','Джерело не вказує кількість порцій')),
            import.meta.env?.VITE_LOCAL_MODE==='1' && source?.evidence.media ? originalPlayer(source.evidence.media.sha256).element:null,
            originalLink || h('span',{},item.url),
            source?.evidence.media?h('small',{},`${t('视频','Video','Відео')} ${duration(source.evidence.media.durationMs)}`):h('span')),
          h('div',{class:'kb-full-recipe-grid'},
            h('section',{},h('h4',{},`${t('全部食材与调料','All ingredients and seasonings','Усі інгредієнти')} · ${ingredients.length}`),
              localCatalog ? ingredientList(candidate.recipe, undefined, ctx.lang, t, latest && candidate.digest && candidate.status === 'needs_review'
                ? { kind: 'candidate', id: candidate.id, version: candidate.digest } : undefined)
              : h('ul',{class:'kb-recipe-ingredients'},...ingredients.map(ingredient=>h('li',{class:'kb-recipe-ingredient'},
                h('strong',{},titleText(ingredient.name)),
                h('span',{},amountLabel(ingredient,t('用量未说明','Amount not stated','Кількість не вказана'))),
                ingredient.preparation?h('small',{},titleText(ingredient.preparation)):h('span')))),h('div',{class:'kb-reference-images'},...sourceImages('ingredient'))),
            h('section',{},h('h4',{},`${t('完整做法','Complete method','Повний спосіб')} · ${steps.length}`),
              h('ol',{class:'kb-recipe-steps'},...steps.map(step=>h('li',{class:'kb-recipe-step','data-step-id':step.id},h('p',{},titleText(step.text)),...sourceImages('step',step.id)))),h('div',{class:'kb-reference-images kb-reference-finished'},...sourceImages('finished')))),
          unresolved.length?h('section',{class:'kb-recipe-unresolved'},h('h4',{},`${t('视频里没说清的地方','What the video leaves unclear','Що у відео не уточнено')} · ${unresolved.length}`),
            h('ul',{},...unresolved.slice(0,10).map(value=>h('li',{},value))),
            unresolved.length>10?h('details',{},h('summary',{},`${t('更多没说清的地方','More unclear points','Більше неуточненого')} · ${unresolved.length-10}`),
              h('ul',{},...unresolved.slice(10).map(value=>h('li',{},value)))):null):h('span'),
          h('details',{class:'kb-recipe-technical'},h('summary',{},t('查看 AI 提取依据与媒体指纹','AI extraction evidence and media hash','Докази витягу та хеш відео')),
            h('pre',{},JSON.stringify({fieldEvidence:candidate.fieldEvidence,imageCandidates:candidate.imageCandidates,illustrations:candidate.illustrations,media:source?.evidence.media},null,2)))));
      if(candidate.recipeId){
        row.append(h('section',{class:'kb-inbox-next'},h('h4',{},t('已存为菜谱','Saved as a recipe','Збережено як рецепт')),
          h('p',{},t('打开菜谱可以修改用量和切法，再排进菜单。','Open the recipe to adjust amounts and cuts, then put it on a menu.','Відкрийте рецепт, щоб змінити кількості й нарізання, потім додайте його в меню.')),
          h('a',{class:'kb-full-video',href:`#/admin/knowledge/${candidate.recipeId}`},t('打开菜谱','Open recipe','Відкрити рецепт'))));
      } else if(candidate.status==='needs_review'&&item.state!=='non_recipe'){
        // ADR-0011: no source review in the app. The KB's only call that turns a candidate into a linked recipe is its
        // review call, so it is sent with a fixed system label that says nobody reviewed it here, never a person's name.
        const save=button(t('存为菜谱','Save as recipe','Зберегти як рецепт'),()=>void review('approve'),true);
        const reject=button(t('不要这条','Set aside','Відкласти'),()=>void review('reject'));
        save.disabled=source?.status!=='ready'||reviewBuffer.busy||reviewBuffer.unknown;reject.disabled=reviewBuffer.busy||reviewBuffer.unknown;
        row.append(h('section',{class:'kb-inbox-source-review'},h('h4',{},t('存为菜谱','Save as recipe','Зберегти як рецепт')),
          h('p',{class:'kb-muted'},t('存下来的就是上面这份完整做法，视频里没说清的用量和时间继续保留为未知。','The complete recipe above is saved as it is; amounts and times the video leaves unclear stay unknown.','Зберігається повний рецепт вище; неуточнені у відео кількості й час залишаються невідомими.')),
          h('div',{class:'kb-actions'},save,reject),
          source?.status!=='ready'?h('p',{role:'alert'},t('作品资料还没取全，暂时不能存为菜谱。','The source is not fully captured yet, so it cannot be saved as a recipe.','Джерело ще не зібрано повністю, тож зберегти рецепт поки не можна.')):null,result));
      }
      return row;
    }
    return detail;
  }
  await Promise.all([loadBatches(),loadItems(true)]);
}
