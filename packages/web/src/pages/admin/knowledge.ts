/** Native SQLite library. Drafts survive routes/language changes within one access session. */
import './knowledge.css';
import './knowledge/adoption.css';
import './knowledge/editor.css';
import { recipeWorkLink } from '../douyin-work';
import { createFoodPreviews } from '../local-food-preview';
import { createTeamDraftRows, recipeTable, renderTeamDrafts } from './knowledge/team-drafts';
import { h, replace } from '../../dom';
import type { PageCtx } from '../../types';
import { getAuthSessionVersion, onAuthSessionChange } from '../../admin/token';
import { canAccessFavorites, canAssignPrep } from '../../admin/local-access';
import { onRoute } from '../../router';
import { getKnowledgeApi, KnowledgeError, createAttempt, machineText, originalWords, sourceText, withMachine, type I18n, type MachineLangs, type RecipeDetail, type RecipeList, type Revision, type SourceIllustrationLinks } from '../../api/knowledge';
import { registerAuxiliaryEdits } from '../../view-models/reload-safety';
import { words, button, field, input, select, multilingual, recipeLanguage, section, order, jsonEvidence, safeExternal, type Words } from './knowledge/ui';
import { fresh, editable, dirty, invalidCut, pending, validate, removeStep, saveBody, canteenFormat, changesOnlyCuts, perServing, servingsHeld, type Draft } from './knowledge/model';
import { cutEditor } from './knowledge/cut-editor';
import { originalPreparation, savedCutText } from './knowledge/recipe-view';
import { originalLine, unknownsPanel } from './knowledge/canteen';
import { mediaEditor, readonlyDetail, type MediaView } from './knowledge/media';
import { markContent } from '../content-language';
import {workflowPanel,kitchenFields,workflowBlocked,syncWorkflow,bindingBadge,ingredientHint} from './knowledge/adoption';
import { cancelIngredientReads, startIngredientRead } from './knowledge/ingredient-reads';
import { dishTagLibrary } from './knowledge/dish-tag-library';
import {contractErrorText} from '../../admin/kit';
import { sourceIllustrationPanel, syncSourceIllustrationLinks } from './knowledge/source-illustrations';

const drafts = new Map<string, Draft>();
let mounted: HTMLElement | null = null;
const urls = new Set<string>();
const coverControllers = new Set<AbortController>();
const referenceControllers = new Set<AbortController>();
let coverObserver: IntersectionObserver | null = null;
let previews: ReturnType<typeof createFoodPreviews> | undefined;
function releaseImages(preserveReferenceReads=false) {
  previews?.dispose(); previews=undefined;
  coverObserver?.disconnect(); coverObserver = null;
  for (const controller of coverControllers) controller.abort();
  coverControllers.clear();
  if(!preserveReferenceReads){
    for(const controller of referenceControllers)controller.abort();
    referenceControllers.clear();
  }
  for (const url of urls) URL.revokeObjectURL(url);
  urls.clear();
}
// Only local recipe lists share submitted terms. Leave the URL, history and browser storage clean.
type CatalogSearch = { q: string };
let catalogSearch: CatalogSearch | undefined;
onRoute((route, rest) => {
  cancelIngredientReads();
  releaseImages();
  if (route !== 'admin' || (rest !== 'knowledge' && rest !== 'knowledge/inbox' && rest !== 'knowledge/drafts')) catalogSearch = undefined;
}, false);
onAuthSessionChange(() => {
  cancelIngredientReads();
  catalogSearch = undefined;
  for (const draft of drafts.values()) draft.registration.dispose();
  drafts.clear(); releaseImages();
  if (mounted?.isConnected) replace(mounted);
});
window.addEventListener('beforeunload', event => {
  if ([...drafts.values()].some(d => dirty(d) || d.busy || d.unknown || workflowBlocked(d))) { event.preventDefault(); event.returnValue = ''; }
});
function message(error: unknown, t: Words, lang: PageCtx['lang']): string {
  if (error instanceof KnowledgeError) {
    const primary=contractErrorText(error.code,lang)||error.said(lang)[0];if(primary)return primary;
    if (error.status === 401) return t('访问链接已失效或会话已更换，请重新打开授权链接。', 'Your access link expired or changed. Reopen an authorized link.', 'Посилання доступу недійсне або сеанс змінено. Відкрийте посилання знову.');
    if (error.status === 403) return t('当前权限只能查看菜谱，不能修改。输入仍保留。', 'This access is read only. Your input is preserved.', 'Цей доступ лише для читання. Введені дані збережено.');
    if (error.uncertain) return t('菜谱知识库暂时无法连接。请重试；当前输入已保留。', 'The recipe library is unavailable. Retry; your input is preserved.', 'Бібліотека рецептів недоступна. Спробуйте знову; введені дані збережено.');
    return `${t('操作未完成', 'Request failed', 'Запит не виконано')} (${error.status} / ${error.code}): ${error.message}`;
  }
  return t('操作未完成，请重试。', 'Request failed. Please retry.', 'Запит не виконано. Спробуйте знову.');
}
const href = (id = '') => `#/admin/knowledge${id ? `/${encodeURIComponent(id)}` : ''}`;
function label(value: Record<string, string | undefined> | undefined, lang: string): string { return value?.[lang] || value?.zh || value?.en || value?.uk || ''; }
function status(text: string, error = false): HTMLElement { return h('p', { class: 'kb-status', role: error ? 'alert' : 'status' }, text); }
export async function render(el: HTMLElement, ctx: PageCtx, rest: string): Promise<void> {
  cancelIngredientReads();
  releaseImages();
  const root = h('div', { class: 'kb', 'data-testid': 'knowledge-library' });
  replace(el, root); mounted = root;
  const t = words(ctx.lang), auth = getAuthSessionVersion();
  const active = () => root.isConnected && getAuthSessionVersion() === auth;
  const draftsPage = import.meta.env?.VITE_LOCAL_MODE === '1' && rest === 'drafts';
  if (import.meta.env?.VITE_LOCAL_MODE === '1' && (!rest || rest === 'inbox' || draftsPage)) catalogSearch ??= { q: '' };
  if (rest === 'inbox' || draftsPage) {
    ctx.setReloadCoverage?.('read-only');
    const renderList = !draftsPage && canAccessFavorites() ? (await import('./knowledge/inbox.js')).renderInbox
      : renderTeamDrafts;
    if(!active())return;
    if(draftsPage && canAccessFavorites()){
      root.append(h('a',{class:'kb-link',href:href('inbox')},t('管理个人收藏','Manage personal favorites','Керувати особистим обраним')));
    }
    await renderList(root,ctx,active,catalogSearch);
    return;
  }
  // ADR-0013 §6 (05): proposed standard-ingredient mappings wait for a chef or admin to adopt them in one go.
  if (rest === 'mappings') {
    ctx.setReloadCoverage?.('read-only');
    const { renderMappings } = await import('./knowledge/mappings.js');
    if (active()) await renderMappings(root, ctx, active);
    return;
  }
  const historical=/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/revisions\/([1-9][0-9]*)$/.exec(rest);
  if(historical){
    ctx.setReloadCoverage?.('read-only');
    const [,recipeId,version]=historical;
    root.append(status(t('正在读取固定菜谱版本…','Loading frozen recipe version…','Завантаження версії рецепта…')));
    try{
      const {data}=await getKnowledgeApi().request<RecipeDetail>(`/recipes/${recipeId}/revisions/${version}`);
      if(!active())return;
      if(data.id!==recipeId || data.version!==Number(version))throw new Error('Recipe revision mismatch');
      const view:MediaView={t,lang:ctx.lang,current:active,changed(){},paint(){},error:error=>message(error,t,ctx.lang),image(url,target){
        void getKnowledgeApi().image(url).then(blob=>{
          if(!active()||!target.isConnected)return;
          const objectUrl=URL.createObjectURL(blob);urls.add(objectUrl);
          target.prepend(h('img',{src:objectUrl,alt:t('菜谱图片','Recipe image','Зображення рецепта')}));
        }).catch(error=>{if(active()&&target.isConnected)target.append(status(message(error,t,ctx.lang),true));});
      }};
      replace(root,h('div',{class:'kb-header'},h('h2',{},`${t('菜谱固定版本','Frozen recipe version','Версія рецепта')} v${data.version}`),h('a',{href:href(recipeId)},t('打开当前菜谱','Open current recipe','Відкрити поточний рецепт'))),readonlyDetail(data,view));
    }catch(error){if(active())replace(root,status(message(error,t,ctx.lang),true),h('a',{href:href(recipeId)},t('返回菜谱','Back to recipe','Назад до рецепта')));}
    return;
  }
  if (!rest) { ctx.setReloadCoverage?.(canAccessFavorites() ? 'tracked' : 'read-only'); await library(root, ctx, active, catalogSearch); return; }
  if (rest !== 'new' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rest)) {
    root.append(status(t('无效的菜谱标识。', 'Invalid recipe ID.', 'Недійсний ідентифікатор рецепта.'), true)); ctx.setReloadCoverage?.('read-only'); return;
  }
  const key = rest;
  let draft = drafts.get(key);
  // Keep unsaved input between visits. A translation batch may have been withdrawn, so hide its hints
  // until the editor has re-read the revision being displayed (ADR-0013 §3).
  if (draft?.detail) draft.hintsReady = false;
  if (!draft) {
    root.append(status(t('正在读取菜谱…', 'Loading recipe…', 'Завантаження рецепта…')));
    try {
      const response = key === 'new' ? null : await getKnowledgeApi().request<RecipeDetail>(`/recipes/${key}`);
      if (!active()) { ctx.setReloadCoverage?.('read-only'); return; }
      const recipe = response ? editable(response.data.recipe) : fresh();
      const owner: Draft = { key, recipe, baseline: JSON.stringify(recipe), detail: response?.data, etag: response?.etag || undefined,
        media: response?.data.media || [], sources: response?.data.sourceRecords || response?.data.sources || [], pending: {}, busy: false, unknown: false, conflict: false, error: '', notice: '', generation: 0, historyEpoch: 0,
        registration: registerAuxiliaryEdits({ ownerId: `knowledge:${key}:${crypto.randomUUID()}`, identity: { kind: 'knowledge-recipe', id: key }, operationTracking: 'tickets', read: () => ({ generation: owner.generation, dirty: dirty(owner), phase: owner.unknown||owner.workflow?.unknown ? 'unknown' : owner.busy||owner.workflow?.busy ? 'busy' : 'idle' }) }) };
      draft = owner; drafts.set(key, owner);
    } catch (error) {
      if (active()) replace(root, status(message(error, t, ctx.lang), true), button(t('重新读取', 'Retry', 'Спробувати знову'), () => void render(el, ctx, rest)), h('a', { href: href() }, t('返回菜谱库', 'Back to library', 'До бібліотеки')));
      ctx.setReloadCoverage?.('read-only'); return;
    }
  }
  ctx.setReloadCoverage?.('tracked');
  editor(root, ctx, draft, auth);
}

function ingredientFinder(ctx: PageCtx, active: () => boolean): HTMLElement {
  const t = words(ctx.lang), content = h('div', { class: 'kb-index-body' });
  const panel = h('details', { class: 'kb-ingredient-index' },
    h('summary', {}, t('按食材找菜', 'Find recipes by ingredient', 'Знайти рецепти за продуктом'),
      h('small', {}, t('大类、子类与建议分工 · 主厨和管理员', 'Groups, subgroups and suggested cooks · Chefs and admins',
        'Групи, підгрупи й розподіл · Для шеф-кухарів та адміністраторів'))), content);
  let pending: AbortController | undefined;
  panel.addEventListener('toggle', () => {
    pending?.abort(); replace(content);
    if (!panel.open || !active() || !canAccessFavorites()) return;
    const request = pending = startIngredientRead();
    content.append(status(t('正在打开…', 'Opening…', 'Відкриваємо…')));
    void import('./knowledge/ingredient-library.js').then(({ mountIngredientLibrary }) => {
      if (active() && !request.signal.aborted) mountIngredientLibrary(content, ctx.lang, request.signal);
    }).catch(() => {
      if (active() && !request.signal.aborted) replace(content, status(t('无法打开，请收起后重试。',
        'Could not open. Close and retry.', 'Не вдалося відкрити. Згорніть і спробуйте ще раз.'), true));
    });
  });
  return panel;
}

async function library(root: HTMLElement, ctx: PageCtx, active: () => boolean, shared?: CatalogSearch) {
  const t = words(ctx.lang), title = t('菜谱知识库', 'Recipe library', 'Бібліотека рецептів');
  const savedRows = shared ? h('tbody') : undefined;
  const results = savedRows ?? h('div', { class: 'kb-grid' });
  const info = h('div'), empty = h('div');
  const more = button(shared ? t('更多已入库','More saved recipes','Ще збережені рецепти') : t('继续加载', 'Load more', 'Завантажити ще'), () => void load(false));
  const candidates=shared?createTeamDraftRows(ctx,active,{previews:()=>previews,changed:showEmpty}):undefined;
  const table=candidates&&savedRows?recipeTable(t,false,savedRows,candidates.rows):undefined;
  function showEmpty(){
    if(!table||!candidates)return;
    table.hidden=!results.children.length&&!candidates.rows.children.length;
    const noResults=table.hidden&&!info.children.length&&!candidates.info.children.length;
    replace(empty,noResults?status(t('没找到符合条件的菜谱。','No matching recipes.','Відповідних рецептів немає.')):null);
  }
  let query = shared?.q ?? '', tag = '', cursor: string | null = null, generation = 0, listEpoch = 0, loading = false;
  type CoverTask = { element: HTMLElement; url: string; name: string; listEpoch: number; visible: boolean; fetching: boolean; queued: boolean; failed: boolean; epoch: number; objectUrl?: string; controller?: AbortController };
  const covers = new Map<Element, CoverTask>(), queue: CoverTask[] = [];
  let imageReads = 0;
  function showImage(element: HTMLElement, src: string, name: string, coverEpoch: number, objectUrl?: string) {
    if (!active() || coverEpoch !== listEpoch || !element.isConnected) return;
    const img = h('img', { alt: `${name} · ${t('封面', 'Cover', 'Обкладинка')}`, loading: 'lazy', ...(objectUrl ? {} : { referrerpolicy: 'no-referrer' }) });
    img.addEventListener('load', () => { if (active() && coverEpoch === listEpoch && img.parentNode === element && img.isConnected) element.setAttribute('data-asset-state', 'available'); });
    img.addEventListener('error', () => {
      if (objectUrl) { URL.revokeObjectURL(objectUrl); urls.delete(objectUrl); }
      if (active() && coverEpoch === listEpoch && img.parentNode === element && img.isConnected) {
        element.setAttribute('data-asset-state', 'unavailable');
        replace(element, h('span', {}, t('图片未载入', 'Image unavailable', 'Зображення недоступне')));
      }
    });
    img.setAttribute('src', src);
    replace(element, img);
  }
  function pumpImages() {
    while (imageReads < 2 && queue.length) {
      const task = queue.shift()!; task.queued = false;
      if (!task.visible || task.fetching || task.failed || task.objectUrl || !active() || task.listEpoch !== listEpoch) continue;
      task.fetching = true; imageReads++;
      const epoch = task.epoch;
      const controller = new AbortController(); task.controller = controller; coverControllers.add(controller);
      void getKnowledgeApi().image(task.url, controller.signal).then(blob => {
        if (!task.visible || task.epoch !== epoch || !active() || task.listEpoch !== listEpoch || !task.element.isConnected) return;
        const objectUrl = URL.createObjectURL(blob); task.objectUrl = objectUrl; urls.add(objectUrl);
        showImage(task.element, objectUrl, task.name, task.listEpoch, objectUrl);
      }).catch(() => {
        if (!task.visible || task.epoch !== epoch || !active() || task.listEpoch !== listEpoch || !task.element.isConnected) return;
        task.failed = true; task.element.setAttribute('data-asset-state', 'unavailable');
        replace(task.element, h('span', {}, t('图片未载入', 'Image unavailable', 'Зображення недоступне')));
      }).finally(() => {
        coverControllers.delete(controller); if (task.controller === controller) task.controller = undefined;
        task.fetching = false; if (task.listEpoch === listEpoch) imageReads--;
        if (task.visible && !task.failed && !task.objectUrl && task.listEpoch === listEpoch) enqueueImage(task);
        pumpImages();
      });
    }
  }
  function enqueueImage(task: CoverTask) { if (!task.queued && !task.fetching && !task.failed && !task.objectUrl) { task.queued = true; queue.push(task); pumpImages(); } }
  function observeImage(task: CoverTask) {
    covers.set(task.element, task);
    if (typeof IntersectionObserver === 'undefined') { task.visible = true; enqueueImage(task); return; }
    if (!coverObserver) coverObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const item = covers.get(entry.target); if (!item) continue;
        item.visible = entry.isIntersecting;
        if (item.visible) { item.element.setAttribute('data-asset-state', 'loading'); enqueueImage(item); }
        else {
          item.epoch++; item.failed = false;
          item.controller?.abort();
          if (item.objectUrl) { URL.revokeObjectURL(item.objectUrl); urls.delete(item.objectUrl); item.objectUrl = undefined; }
          item.element.setAttribute('data-asset-state', 'deferred');
          replace(item.element, h('span', {}, t('图片待显示', 'Image loads on view', 'Зображення завантажиться під час перегляду')));
        }
      }
    }, { rootMargin: '160px 0px' });
    coverObserver.observe(task.element);
  }
  const search = input(query, value => { query = value; }); search.setAttribute('type', 'search');
  const tagInput = input('', value => { tag = value; });
  const searchLabel = shared ? t('菜名或食材', 'Dish or ingredient', 'Страва або інгредієнт') : t('搜索名称或内容', 'Search name or content', 'Пошук за назвою або вмістом');
  const searchAction = t('搜索', 'Search', 'Шукати');
  const submit = shared ? h('button', { type: 'submit', class: 'kb-primary' }, searchAction) : button(searchAction, () => void load(true), true);
  const tagLabel=shared?t('已入库标签','Saved recipe tag','Мітка збереженого рецепта'):t('标签', 'Tag', 'Мітка');
  const tagField = field(tagLabel, tagInput);
  if(shared) {
    search.setAttribute('maxlength','200');
    search.setAttribute('placeholder',t('菜名或食材','Find a recipe','Знайти рецепт'));
    tagInput.setAttribute('placeholder',t('已入库标签','Saved tag','Мітка'));
  }
  const form = shared
    ? h('form', { class: 'kb-catalog-search kb-catalog-all' }, field(searchLabel, search), tagField, submit,
        h('a', { class: 'kb-link', href: href('new') }, t('＋ 新建菜谱', '＋ New recipe', '＋ Новий рецепт')),
        canAccessFavorites() ? h('a', { class: 'kb-link', href: href('mappings'), 'data-testid': 'mappings-link' }, t('标准食材映射待采纳', 'Ingredient mappings to adopt', 'Зіставлення на схвалення')) : null)
    : h('form', { class: 'kb-panel' }, h('div', { class: 'kb-grid' }, field(searchLabel, search), tagField), submit);
  form.addEventListener('submit', event => { event.preventDefault(); void load(true); });
  if (!shared) root.append(h('div', { class: 'kb-header' }, h('h2', {}, title), h('a', { class: 'kb-link', href: href('inbox') }, t('收藏收件箱', 'Favorites inbox', 'Вхідні обраного')), h('a', { class: 'kb-link', href: href('new') }, t('＋ 收藏新做法', '＋ New recipe', '＋ Новий рецепт')), h('a', { class: 'kb-link', href: href('mappings'), 'data-testid': 'mappings-link' }, t('标准食材映射待采纳', 'Ingredient mappings to adopt', 'Зіставлення на схвалення'))),
    h('p', { class: 'kb-muted' }, t('同一道菜可以收藏多款做法，每款独立保存。这里的修改不会自动替换已发布菜单中的版本。', 'Keep several versions of a dish as independent recipes. Edits here do not replace published menu versions.', 'Зберігайте різні способи приготування як окремі рецепти. Зміни тут не замінюють версії в опублікованому меню.')));
  root.append(form);
  if (canAccessFavorites()) root.append(dishTagLibrary(ctx.lang, active));
  if(candidates&&table) {
    if (canAccessFavorites()) root.append(ingredientFinder(ctx, active));
    root.append(info,candidates.info,empty,candidates.toolbar,candidates.receipts,table,more,candidates.more);
  }
  else root.append(info, results, more);
  let filter = { q: '', tag: '' }, seen = new Set<string>();
  async function load(reset: boolean) {
    if (loading && !reset) return;
    const current = ++generation;
    if (reset) { listEpoch++; cursor = null; filter = { q: query.trim(), tag: tag.trim() }; seen = new Set(); covers.clear(); queue.length = 0; imageReads = 0; releaseImages(); replace(results); }
    if (reset && shared) {
      shared.q = filter.q;
      previews=createFoodPreviews(ctx.lang);
    }
    loading = true; more.disabled = true; replace(info, status(t('正在加载…', 'Loading…', 'Завантаження…')));
    more.hidden=true;
    const waiting=reset?candidates?.search(filter.tag?null:filter.q):undefined;
    showEmpty();
    const params = new URLSearchParams({ limit: '20' });
    if (filter.q) params.set('q', filter.q); if (filter.tag) params.set('tag', filter.tag); if (cursor) params.set('cursor', cursor);
    try {
      const { data } = await getKnowledgeApi().request<RecipeList>(`/recipes?${params}`);
      if (!active() || current !== generation) return;
      for (const item of data.items) {
        if (seen.has(item.id)) continue; seen.add(item.id);
        const localCover = item.cover?.kind === 'image' && item.cover.url?.startsWith('/api/v1/assets/');
        const externalCover = !localCover && item.cover?.kind === 'image' ? safeExternal(item.cover.url) : null;
        const cover = h('div', { class: 'kb-card-cover', 'data-asset-state': localCover || externalCover ? 'loading' : item.cover ? 'unavailable' : 'not-recorded' },
          h('span', {}, localCover || externalCover ? t('图片读取中', 'Loading image', 'Завантаження зображення') : item.cover ? t('图片未载入', 'Image unavailable', 'Зображення недоступне') : t('未录图片', 'No image recorded', 'Зображення не записано')));
        // ADR-0013 §3: machine translations beside the saved title fill only languages it lacks, for display.
        const name = label(withMachine(item.title, item.translations?.title), ctx.lang), description = label(item.description, ctx.lang);
        if(shared) {
          if(!item.cover)replace(cover,[...name][0]??'');
          const summary=[...(item.tags||[]),description].filter(Boolean).join(' · ');
          const date=item.updatedAt?new Date(item.updatedAt).toLocaleDateString(ctx.lang):'';
          const link=h('a',{class:'kb-card',href:href(item.id),'data-recipe-id':item.id},cover,
            h('span',{class:'kb-card-body'},markContent(h('strong',{},name),name,ctx.lang),summary&&h('small',{title:summary},summary)));
          results.append(h('tr',{},h('th',{scope:'row'},link),
            h('td',{},[date,`v${item.version}`].filter(Boolean).join(' · ')),
            h('td',{},h('span',{class:'kb-catalog-badge'},t('已入库','Saved','Збережено')))));
          if(!item.cover)previews?.observe(cover,{recipeId:item.id,version:item.version},name);
        } else results.append(h('a', { class: 'kb-card', href: href(item.id), 'data-recipe-id': item.id }, cover,
          h('div', { class: 'kb-card-body' }, markContent(h('h3', {}, name), name, ctx.lang), description && h('p', {}, description),
            h('small', {}, [...(item.tags || []), `v${item.version}`].join(' · ')), h('small', { class: 'kb-identity' }, item.updatedAt ? new Date(item.updatedAt).toLocaleDateString(ctx.lang) : ''))));
        if (localCover) observeImage({ element: cover, url: item.cover!.url, name: label(item.title, ctx.lang), listEpoch, visible: false, fetching: false, queued: false, failed: false, epoch: 0 });
        else if (externalCover) showImage(cover, externalCover, label(item.title, ctx.lang), listEpoch);
      }
      cursor = data.nextCursor;
      replace(info);
      if(!shared&&!seen.size)info.append(
        status(t('这里还没有符合条件的菜谱。收藏里的做法可以直接存为菜谱。','No recipe matches. Recipes from your favorites can be saved directly.','Відповідного рецепта немає. Рецепти з обраного можна зберегти напряму.')),
        h('a',{href:href('inbox')},t('打开收藏','Open favorites','Відкрити обране')));
      more.hidden = !cursor;
    } catch (error) {
      if (active() && current === generation) replace(info, status(message(error, t, ctx.lang), true), button(t('重试', 'Retry', 'Спробувати знову'), () => void load(reset)));
    } finally { if (current === generation) { loading = false; more.disabled = false; showEmpty(); } }
    await waiting;
  }
  await load(true);
}

function editor(root: HTMLElement, ctx: PageCtx, draft: Draft, auth: number) {
  draft.lang = ctx.lang;
  const compact = import.meta.env?.VITE_LOCAL_MODE === '1';
  if (compact) root.classList.add('kb-edit-sheet');
  // The first save changes the route and the shell can change locale. Neither changes the language being typed.
  if (compact) draft.entryLanguage ??= ctx.lang;
  const expanded = new Set<string>();
  const t: Words = (zh, en, uk) => words(draft.lang || ctx.lang)(zh, en, uk), api = getKnowledgeApi();
  const heldServings = (count: number) => t(`这道菜的食堂用量是按 ${count} 份记的。先把每行用量换成一份的量，再把份数改成 1，然后保存。`, `This recipe’s canteen amounts were recorded for ${count} servings. Change each amount to one serving, set servings to 1, then save.`, `Кількості для їдальні в цьому рецепті записано на ${count} порцій. Перерахуйте кожну кількість на одну порцію, поставте 1 порцію й тоді збережіть.`);
  const current = () => getAuthSessionVersion() === auth && [...drafts.values()].includes(draft);
  let historyOpen = false, historyLoaded = false, evidenceOpen = false;
  let revisionRequest = 0, historyRequest = 0, seenHistoryEpoch = draft.historyEpoch;
  let history: Revision[] = [], selected: RecipeDetail | undefined, historicalError = '', evidence: unknown;
  let referenceVersion = 0, referenceRequest = 0, references: SourceIllustrationLinks | undefined, referenceError = '';
  // Metadata paints reuse one authenticated read per frame in this rendered revision.
  const referenceReads=new Map<string,{controller:AbortController;blob:Promise<Blob>}>();
  let statusLabel: HTMLElement, saveButton: HTMLButtonElement;
  function changed(repaint = false) { draft.generation++; draft.notice = ''; draft.error = ''; draft.supportError=undefined; if (repaint) paint(); else {
    if(references&&draft.detail){const panel=root.querySelector<HTMLElement>('.kb-source-reference-panel');if(panel)syncSourceIllustrationLinks(panel,references,draft.recipe,draft.detail.recipe,ctx.lang,t);}
    updateStatus();
  } }
  function updateStatus() {
    if (compact) root.classList.toggle('kb-edit-idle', !!draft.detail && !draft.unknown && !draft.busy && !draft.error && !dirty(draft));
    if (statusLabel) statusLabel.textContent = draft.unknown ? t('保存结果待确认', 'Save result unconfirmed', 'Результат збереження не підтверджено')
      : invalidCut(draft.recipe) ? t('请检查切法里的尺寸。', 'Check the cut size.', 'Перевірте розмір нарізання.')
      : dirty(draft) ? t('有内容尚未保存', 'Unsaved changes', 'Є незбережені зміни')
      : compact && !draft.detail ? t('尚未保存', 'Unsaved', 'Не збережено') : t('内容已保存', 'Saved', 'Збережено');
    if (saveButton) saveButton.disabled = draft.busy || workflowBlocked(draft) || !!draft.detail?.archivedAt || invalidCut(draft.recipe) || (!draft.unknown && !!draft.detail && !(JSON.stringify(draft.recipe)!==draft.baseline||pending(draft)||draft.rightsChanged));
    syncWorkflow(draft);
  }
  const view: MediaView = { t, lang: ctx.lang, current, changed, paint, error: error => message(error, t, ctx.lang), image(url, target) {
    void api.image(url).then(blob => {
      if (!current() || !target.isConnected) return;
      const objectUrl = URL.createObjectURL(blob); urls.add(objectUrl);
      target.prepend(h('img', { src: objectUrl, alt: t('菜谱图片', 'Recipe image', 'Зображення рецепта') }));
    }).catch(error => { if (current() && target.isConnected) target.append(status(message(error, t, ctx.lang), true)); });
  } };
  function adopt(detail: RecipeDetail, etag: string | null) {
    // Shared across language/route renders: all lists and snapshots belong to this epoch.
    draft.historyEpoch++;
    // A read or save is the server's word for this version; an older hints read still in flight is dropped.
    draft.hintsReady = true; draft.hintsRequest = (draft.hintsRequest ?? 0) + 1;
    draft.recipe = editable(detail.recipe); draft.baseline = JSON.stringify(draft.recipe); draft.detail = detail;
    draft.etag = etag || undefined; draft.media = detail.media || []; draft.sources = detail.sourceRecords || detail.sources || []; draft.pending = {}; draft.rightsChanged = false; draft.generation++;
    referenceRequest++;referenceVersion=0;references=undefined;referenceError='';
    for(const {controller}of referenceReads.values()){controller.abort();referenceControllers.delete(controller);}referenceReads.clear();
  }
  async function loadReferences(version:number){
    if(!draft.detail)return;
    const recipeId=draft.detail.id,request=++referenceRequest;
    referenceVersion=version;references=undefined;referenceError='';
    try{
      const {data}=await api.request<SourceIllustrationLinks>(`/recipes/${recipeId}/source-illustrations?version=${version}`);
      if(!current()||!root.isConnected||request!==referenceRequest||draft.detail?.version!==version)return;
      if(data.recipeId!==recipeId||data.recipeVersion!==version||!Array.isArray(data.illustrations)||!Array.isArray(data.stepLinks))throw new Error('Reference mapping does not match this recipe revision');
      references=data;
    }catch(error){
      if(!current()||!root.isConnected||request!==referenceRequest||draft.detail?.version!==version)return;
      referenceError=error instanceof KnowledgeError&&error.status===403
        ?t('原片参考图仅师傅可查看。','Source frames are available only to chefs.','Кадри доступні лише шефам.')
        :t('原片参考图暂时无法读取，请重试。','Source frames could not be loaded. Retry.','Не вдалося завантажити кадри. Спробуйте ще раз.');
    }
    if(current()&&root.isConnected&&request===referenceRequest)paint();
  }
  function referenceImage(assetId:string,target:HTMLElement,alt:string){
    const version=draft.detail?.version,key=`${version}/${assetId}`;
    let read=referenceReads.get(key);
    if(!read||read.controller.signal.aborted){const controller=new AbortController();referenceControllers.add(controller);const blob=api.image(`/api/v1/assets/${assetId}/content`,controller.signal);read={controller,blob};referenceReads.set(key,read);void blob.finally(()=>referenceControllers.delete(controller)).catch(()=>{if(referenceReads.get(key)?.controller===controller)referenceReads.delete(key);});}
    const {controller,blob:pendingBlob}=read;
    void pendingBlob.then(blob=>{
      if(controller.signal.aborted||!current()||!target.isConnected||draft.detail?.version!==version)return;
      const objectUrl=URL.createObjectURL(blob);urls.add(objectUrl);
      const image=h('img',{src:objectUrl,alt,loading:'lazy'});
      image.addEventListener('error',()=>{
        if(urls.delete(objectUrl))URL.revokeObjectURL(objectUrl);
        if(!controller.signal.aborted&&target.isConnected){target.setAttribute('data-asset-state','unavailable');replace(target,t('原片图未载入','Source frame unavailable','Кадр недоступний'));}
      });
      target.setAttribute('data-asset-state','available');replace(target,image);
    }).catch(()=>{
      if(!controller.signal.aborted&&current()&&target.isConnected){target.setAttribute('data-asset-state','unavailable');replace(target,t('原片图未载入','Source frame unavailable','Кадр недоступний'));}
    });
  }
  function editorCover(header: HTMLElement) {
    const name = label(draft.recipe.title, ctx.lang);
    const coverId = draft.recipe.assets?.find(ref => ref.role === 'cover')?.assetId;
    const photo = draft.media.find(media => media.kind === 'image' && media.assetId === coverId);
    const src = safeExternal(photo?.url);
    const box = h('div', { class: 'kb-edit-cover' });
    if (src) {
      box.append(h('img', { src, alt: name, referrerpolicy: 'no-referrer' }));
    } else if (photo?.url?.startsWith('/api/v1/assets/')) {
      view.image(photo.url, box);
    } else {
      // The reference panel already requests this exact saved revision. Reuse its
      // authenticated read without adding the frame to the editable recipe assets.
      if (!canAccessFavorites() || !references?.candidateId || references.recipeVersion !== draft.detail?.version) return;
      const image = references.illustrations.find(frame => frame.role === 'finished');
      if (!image || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(image.assetId)) return;
      const target = h('div'), note = t('原片参考图', 'Source frame', 'Кадр оригіналу');
      box.append(target, h('small', {}, note));
      referenceImage(image.assetId, target, name + ' · ' + note);
    }
    header.prepend(box);
  }
  async function save(archive = false) {
    if (draft.busy || workflowBlocked(draft) || draft.detail?.archivedAt) return;
    if (!draft.unknown) {
      if (!archive) {
        const invalid = validate(draft.recipe);
        if (pending(draft) || invalid) {
          const problem: Record<string, string> = {
            'cut-size': t('请检查切法里的尺寸。', 'Check the cut size.', 'Перевірте розмір нарізання.'),
            qty: t('食堂用量要写正数，并选单位。', 'A canteen amount needs a positive number and a unit.', 'Кількість для їдальні: додатне число й одиниця.'),
            'qty-source': t('用量和出处要一起填：实称、指定写谁和哪天，按规则写规则编号。', 'Fill in the amount and its source together: who and when for weighed or set, the rule ID for a rule.', 'Заповніть кількість і джерело разом: хто й коли — для зваженого чи заданого, номер — для правила.'),
            'lead-time': t('提前多久要写正数。', 'How far ahead needs a positive number.', '«За скільки наперед» — додатне число.'),
            'unknown-place': t('有一条“没说清”指向已经删掉的材料或步骤。先删掉那一条再保存。', 'An unclear item points to a removed ingredient or step. Delete that item first.', 'Неясний пункт вказує на вилучений інгредієнт або крок. Спершу видаліть цей пункт.'),
          };
          draft.error = pending(draft) ? t('还有来源或外链素材未添加。请先添加，或清空这些输入。', 'Add the pending source or asset, or clear its fields first.', 'Спочатку додайте джерело чи матеріал або очистіть їхні поля.') : (invalid && problem[invalid]) || t('请检查菜名、食材、数量、步骤及片段；至少一种语言有内容，精确用量是正数，片段结束晚于开始。', 'Check the title, ingredients, amounts, steps and clips. Required text needs one language; exact quantities must be positive and clips must end after they start.', 'Перевірте назву, інгредієнти, кількості, кроки та фрагменти. Обов’язковий текст потрібен хоча б однією мовою; кількості мають бути додатними.'); paint(); return;
        }
      }
      const held = archive || changesOnlyCuts(draft.recipe, draft.detail?.recipe) ? null : servingsHeld(draft.recipe, draft.detail?.recipe);
      if (held !== null) { draft.error = heldServings(held); paint(); return; }
      if (draft.detail && !draft.etag) { draft.error = t('服务未返回保存版本，请重新读取后再保存。', 'The server did not return a version tag. Reload before saving.', 'Сервер не повернув позначку версії. Завантажте знову.'); paint(); return; }
      if (archive && !window.confirm(t('归档会从列表收起这款菜谱，保留历史；未保存修改不会被保存。继续？', 'Archive this recipe and keep its history? Unsaved edits will not be saved.', 'Архівувати рецепт зі збереженням історії? Незбережені зміни не збережуться.'))) return;
      const id = draft.detail?.id;
      draft.attempt = createAttempt(id ? `/recipes/${id}${archive ? '/archive' : ''}` : '/recipes', id && !archive ? 'PUT' : 'POST', archive ? {} : saveBody(draft.recipe, draft.detail?.recipe), draft.etag);
      draft.ticket = draft.registration.beginOperation('write');
    }
    if (!draft.attempt) return;
    draft.busy = true; draft.error = ''; paint();
    try {
      const result = await api.send<RecipeDetail>(draft.attempt);
      if (draft.ticket) draft.registration.settleOperation(draft.ticket, 'completed');
      draft.ticket = undefined;
      if (!current()) return;
      draft.attempt = undefined; draft.unknown = false; draft.conflict = false;
      adopt(result.data, result.etag);
      if (!archive) void refreshTranslations(result.data.id, result.data.version);
      draft.notice = t('已保存，每次修改都有历史版本。', 'Saved. Each edit keeps a historical revision.', 'Збережено. Кожна зміна має історичну версію.');
      if (draft.key === 'new') { drafts.delete('new'); draft.key = result.data.id; drafts.set(draft.key, draft); if (draft.mount?.isConnected && mounted === draft.mount) location.hash = href(draft.key); }
    } catch (error) {
      if (!current()) { if (draft.ticket) draft.registration.settleOperation(draft.ticket, 'failed'); return; }
      const uncertain = error instanceof KnowledgeError && error.uncertain;
      draft.unknown = uncertain;
      // A format refusal is not someone else's newer edit: say what it is and keep the raw reply folded away.
      const refused = error instanceof KnowledgeError && ['UNKNOWNS_REQUIRED', 'FORMAT_DOWNGRADE', 'RECIPE_FORMAT_REQUIRED'].includes(error.code);
      draft.conflict = !refused && error instanceof KnowledgeError && [409, 412].includes(error.status);
      draft.supportError = error instanceof KnowledgeError && !uncertain ? { status: error.status, code: error.code, message: error.message, details: error.details } : undefined;
      if (uncertain && draft.ticket) draft.registration.markUnknown(draft.ticket);
      else { if (draft.ticket) draft.registration.settleOperation(draft.ticket, 'failed'); draft.ticket = undefined; draft.attempt = undefined; }
      draft.error = uncertain ? t('保存结果暂时无法确认。输入已保留；点击“核对保存结果”将重放同一请求，避免重复新建。', 'The save result is unknown. Input is preserved. Check the save result to replay the same request without creating duplicates.', 'Результат збереження невідомий. Дані збережено. Перевірте результат, повторивши той самий запит без дублювання.') : draft.conflict ? t('这款菜谱已有更新。你的输入已保留；先看历史，再决定是否重新读取。', 'This recipe has changed. Your input is preserved. Review history before reloading.', 'Рецепт уже змінено. Ваші дані збережено. Перегляньте історію перед оновленням.') : message(error, t, ctx.lang);
    } finally { draft.busy = false; if (current()) paint(); }
  }
  // A write response carries no machine translations, so its receipt replays byte for byte (ADR-0013 §3). Read the
  // saved revision once more for the hints; if that fails the save still stands and only the hints wait.
  // Shares its order with reloadOnReturn: only the newest read of the hints is applied, so a slow reply from before
  // a withdrawal cannot bring withdrawn hints back after a newer read has dropped them.
  async function refreshTranslations(id: string, version: number) {
    const request = draft.hintsRequest = (draft.hintsRequest ?? 0) + 1;
    try {
      const response = await api.request<RecipeDetail>(`/recipes/${id}/revisions/${version}`);
      if (!current() || request !== draft.hintsRequest || draft.detail?.id !== id || draft.detail.version !== version) return;
      if (response.data.id !== id || response.data.version !== version) return;
      const { translations: _previous, ...kept } = draft.detail;
      draft.detail = response.data.translations ? { ...kept, translations: response.data.translations } : kept;
      draft.hintsReady = true;
      paint();
    } catch { /* hints are optional */ }
  }
  // A chef may have just saved a newer revision from the prep page. Refresh a clean editor on return.
  // A draft with edits or a pending write reads translations for its own exact version as before.
  async function reloadOnReturn() {
    const detail = draft.detail;
    if (!detail) return;
    const { id, version } = detail, request = draft.hintsRequest = (draft.hintsRequest ?? 0) + 1;
    const generation = draft.generation;
    const clean = () => !draft.busy && !draft.unknown && !draft.conflict && !draft.error && !workflowBlocked(draft) && !dirty(draft);
    const latest = canAssignPrep() && clean();
    try {
      const response = await api.request<RecipeDetail>(latest ? `/recipes/${id}` : `/recipes/${id}/revisions/${version}`);
      if (!current() || request !== draft.hintsRequest || draft.detail?.id !== id || draft.detail.version !== version) return;
      if (response.data.id !== id) return;
      if (response.data.version !== version) {
        if (!latest || !Number.isSafeInteger(response.data.version) || response.data.version < version ||
            response.etag !== '"v' + response.data.version + '"' || draft.generation !== generation ||
            !root.isConnected || draft.mount !== root || !clean()) return;
        adopt(response.data, response.etag);
        draft.notice = '';
        paint();
        return;
      }
      const { translations: _previous, ...kept } = draft.detail;
      draft.detail = response.data.translations ? { ...kept, translations: response.data.translations } : kept;
      draft.hintsReady = true;
      paint();
    } catch { /* the hints stay hidden: they could have been withdrawn */ }
  }
  async function loadHistory() {
    historyOpen = !historyOpen; paint();
    if (!historyOpen || historyLoaded || !draft.detail) return;
    await refreshHistory();
  }
  async function refreshHistory() {
    if (!draft.detail) return;
    const request = ++historyRequest, version = draft.detail.version, epoch = draft.historyEpoch;
    try { const response = await api.request<{ items: Revision[] }>(`/recipes/${draft.detail.id}/revisions`); if (!current() || request !== historyRequest || epoch !== draft.historyEpoch || draft.detail.version !== version) return; history = response.data.items; historyLoaded = true; historicalError = ''; }
    catch (error) { if (request === historyRequest && epoch === draft.historyEpoch) historicalError = message(error, t, ctx.lang); }
    if (current() && request === historyRequest && epoch === draft.historyEpoch) paint();
  }
  async function revision(version: number) {
    if (!draft.detail) return;
    const request = ++revisionRequest, epoch = draft.historyEpoch, id = draft.detail.id;
    // Do not leave a previous revision's link clickable during a new read or after a failed one.
    selected = undefined;
    historicalError = '';
    paint();
    try {
      const response = await api.request<RecipeDetail>(`/recipes/${id}/revisions/${version}`);
      if (!current() || request !== revisionRequest || epoch !== draft.historyEpoch) return;
      if (response.data.id !== id || response.data.version !== version) throw new Error('Recipe revision mismatch');
      selected = response.data;
    } catch (error) {
      if (request === revisionRequest && epoch === draft.historyEpoch) historicalError = message(error, t, ctx.lang);
    }
    if (current() && request === revisionRequest && epoch === draft.historyEpoch) paint();
  }
  async function legacy() {
    evidenceOpen = !evidenceOpen;
    if (evidenceOpen && evidence === undefined && draft.detail) {
      try { const response = await api.request<{ evidence: unknown }>(`/recipes/${draft.detail.id}/legacy`); if (!current()) return; evidence = response.data.evidence; }
      catch (error) { draft.error = message(error, t, ctx.lang); }
    }
    if (current()) paint();
  }
  async function reload() {
    if (!draft.detail || draft.busy || draft.unknown || workflowBlocked(draft) || !window.confirm(t('重新读取将放弃当前未保存输入。确定继续？', 'Reload and discard unsaved input?', 'Завантажити знову та відкинути незбережені дані?'))) return;
    const operation = draft.registration.beginOperation('read'); draft.busy = true; paint();
    try { const response = await api.request<RecipeDetail>(`/recipes/${draft.detail.id}`); if (!current()) return; adopt(response.data, response.etag); draft.error = ''; draft.conflict = false; }
    catch (error) { if (current()) draft.error = message(error, t, ctx.lang); }
    finally { draft.registration.settleOperation(operation, 'completed'); draft.busy = false; if (current()) paint(); }
  }
  function paint() {
    if (!current()) return;
    if (!root.isConnected) { if (draft.repaint && draft.repaint !== paint) draft.repaint(); return; }
    if (seenHistoryEpoch !== draft.historyEpoch) {
      seenHistoryEpoch = draft.historyEpoch; historyRequest++; revisionRequest++;
      historyLoaded = false; history = []; selected = undefined; historicalError = '';
      if (historyOpen) void refreshHistory();
    }
    const sourcesVisible = canAccessFavorites();
    if(sourcesVisible&&draft.detail&&referenceVersion!==draft.detail.version)void loadReferences(draft.detail.version);
    releaseImages(true);
    const recipe = draft.recipe;
    // ADR-0013 §3: hints come from the saved revision's machine translations and only while the text they translated is
    // unchanged: the same source as the KB locator reads it (zh → en → uk) and, for a row's other fields, the same row
    // name. The check is repeated when a hint is adopted, because typing does not repaint the editor.
    const saved = draft.detail?.recipe, machine = draft.hintsReady === false ? undefined : draft.detail?.translations;
    const same = (current: I18n | undefined, before: I18n | undefined) => !!sourceText(current) && sourceText(current) === sourceText(before);
    const hintFor = (current: I18n | undefined, before: I18n | undefined, langs: MachineLangs | undefined): I18n | undefined =>
      same(current, before) ? machineText(langs) : undefined;
    const header = h('div', { class: 'kb-header' }, h('div', {}, h('a', { href: href() }, t('← 返回菜谱库', '← Back to library', '← До бібліотеки')), h('h2', {}, label({ ...hintFor(recipe.title, saved?.title, machine?.title), ...recipe.title }, ctx.lang) || t(compact ? '新建菜谱' : '收藏新做法', 'New recipe', 'Новий рецепт')), h('small', {}, draft.detail ? `v${draft.detail.version}` : t('同名也会独立保存', 'A matching name still creates an independent recipe', 'Однакова назва також створює окремий рецепт'))));
    if (compact) editorCover(header);
    const language = draft.entryLanguage;
    const languageBar = language && recipeLanguage(language, t, next => {
      draft.entryLanguage = next;
      paint();
      root.querySelector('.kb-entry-language')?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true });
    });
    if (draft.detail) header.append(button(t('历史版本', 'Revision history', 'Історія версій'), () => void loadHistory()));
    if (compact && draft.detail?.id === draft.key) {
      const link = recipeWorkLink(draft.detail, t);
      if (link) header.append(link);
    }
    if (sourcesVisible && draft.detail) header.append(button(t('导入原文', 'Imported evidence', 'Імпортовані дані'), () => void legacy()));
    const notices = h('div', {}, draft.error ? status(draft.error, true) : null, draft.notice ? status(draft.notice) : null, draft.detail?.archivedAt ? status(t('已归档，内容只读。', 'Archived; read only.', 'Архівовано; лише читання.')) : null);
    if(draft.error&&draft.supportError)notices.append(jsonEvidence(draft.supportError,t('技术支持详情','Support details','Деталі для підтримки')));
    const maintenance = compact && draft.detail ? h('details', { class: 'kb-maintenance' },
      h('summary', {}, t('重新读取与记录信息', 'Reload and record details', 'Оновити й переглянути дані запису'))) : null;
    if (draft.detail && !draft.unknown&&!workflowBlocked(draft)) (maintenance && !draft.conflict ? maintenance : notices).append(button(t('放弃输入并重新读取', 'Discard input and reload', 'Відкинути дані й оновити'), () => void reload()));
    const historical = h('div');
    if (draft.detail) (maintenance || historical).append(jsonEvidence({ recipeId: draft.detail.id, version: draft.detail.version }, t('资料标识', 'Record identifiers', 'Ідентифікатори запису')));
    if (historyOpen) historical.append(section(t('历史版本（只读）', 'Revision history (read only)', 'Історія версій (лише читання)'), h('div', { class: 'kb-actions' }, ...history.map(item => button(`v${item.version} · ${item.createdAt}`, () => void revision(item.version)))), historicalError ? status(historicalError, true) : h('span'), selected ? readonlyDetail(selected, view) : h('p', {}, t('选择版本查看当时内容。', 'Select a revision to inspect its saved content.', 'Виберіть версію, щоб переглянути збережений вміст.'))));
    if (evidenceOpen) historical.append(section(t('导入原文（只读，不随编辑改变）', 'Imported evidence (read only)', 'Імпортовані дані (лише читання)'), evidence ? jsonEvidence(evidence, t('展开完整来源、原始资料和关联记录', 'Expand complete source and original records', 'Розгорнути джерело та оригінальні записи')) : status(t('这款菜谱没有旧系统导入记录。', 'This recipe has no legacy import record.', 'Для цього рецепта немає запису імпорту.'))));
    const workflow=workflowPanel(draft,ctx,current,paint,()=>changed(),language);
    // ADR-0012 §2: canteen use is per serving, so servings are 1 (saveBody writes it); amounts already saved for another count wait for the chef.
    const held = servingsHeld(recipe, draft.detail?.recipe), counted = perServing(recipe) && held === null;
    const canSeeCuts = compact && canAssignPrep(), cutsEnabled = canSeeCuts && !draft.detail?.archivedAt;
    const savedCountUnknown = cutsEnabled && saved && perServing(saved) && saved.baseServings === undefined && recipe.baseServings === undefined;
    const servings = input(counted && !savedCountUnknown ? '1' : recipe.baseServings === undefined ? '' : String(recipe.baseServings), value => { if (!value.trim()) delete recipe.baseServings; else recipe.baseServings = Number(value); changed(); });
    servings.disabled = counted;
    const basis = counted ? [h('p', { class: 'kb-muted', 'data-testid': 'servings-basis' }, t('份数按每份记：填了食堂用量，份数就是 1。', 'Counted per serving: with canteen amounts, servings are 1.', 'Рахують на одну порцію: з кількостями для їдальні порцій — 1.'))] : held !== null ? [h('p', { class: 'kb-muted', 'data-testid': 'servings-basis' }, heldServings(held))] : [];
    if (counted && savedCountUnknown) basis[0]!.textContent = t('原份数未录。只改切法会保留空白，其他修改按每份记。',
      'Servings are unknown. Editing only cuts keeps this blank. Other edits use one serving.',
      'Кількість порцій невідома. Якщо змінити лише нарізання, поле лишиться порожнім. Інші зміни розраховуються на одну порцію.');
    if (cutsEnabled && held !== null) basis[0]!.textContent = t(
      `只改切法会保留原来的 ${held} 份。修改其他内容前，先换算每份用量并把份数改成 1。`,
      `Editing only cuts keeps ${held} servings. For other edits, convert quantities to one serving and set servings to 1.`,
      `Зміна лише нарізання збереже кількість порцій (${held}). Для інших змін перерахуйте кількості на одну порцію та вкажіть 1.`);
    const base = section(t('基本信息', 'Basics', 'Основне'),
      multilingual(t('菜名（至少一种语言）', 'Title (at least one language)', 'Назва (хоча б однією мовою)'), recipe.title, value => { recipe.title = value; changed(); }, false, language, hintFor(recipe.title, saved?.title, machine?.title), () => same(recipe.title, saved?.title)),
      multilingual(t('说明与备注', 'Description and notes', 'Опис і примітки'), recipe.description, value => { if (Object.keys(value).length) recipe.description = value; else delete recipe.description; changed(); }, true, language, hintFor(recipe.description, saved?.description, machine?.description), () => same(recipe.description, saved?.description)),
      h('div', { class: 'kb-grid' }, field(t('标签（逗号分隔）', 'Tags (comma separated)', 'Мітки (через кому)'), input((recipe.tags || []).join(', '), value => { recipe.tags = [...new Set(value.split(/[,，]/).map(v => v.trim()).filter(Boolean))]; changed(); })), field(t('基础份数（未知可留空）', 'Base servings (blank if unknown)', 'Базові порції (порожньо, якщо невідомо)'), servings)), ...basis);
    if (compact) base.classList.add('kb-edit-basics');
    // A legacy recipe becomes format 3 on the save that first gives it canteen use or a lead time (ADR-0012 §1).
    const upgrade = recipe.recipeFormatVersion !== '3' && recipe.ingredients?.length ? [h('p', { class: 'kb-muted', 'data-testid': 'format-upgrade' }, perServing(recipe) ? t('保存后改成按每份记：份数写 1，原来的用量改作原方，只作参考，不算进采购。', 'Saving switches this recipe to per-serving amounts: servings become 1, and the old amounts become the original, for reference only, not counted for purchasing.', 'Після збереження рецепт перейде на кількості на порцію: порцій стане 1, а старі кількості стануть оригіналом, лише для довідки, і не враховуються в закупівлі.') : canteenFormat(recipe) ? t('保存后原来的用量改作原方，只作参考，不算进采购。', 'Saving keeps the old amounts as the original, for reference only, not counted for purchasing.', 'Після збереження старі кількості стануть оригіналом, лише для довідки, і не враховуються в закупівлі.') : t('这道菜还是旧格式。给任何一样材料填了食堂用量或提前多久，保存后原来的用量改作原方，只作参考；填了食堂用量，份数按每份记（1）。', 'This recipe still uses the old format. Once any ingredient gets a canteen amount or a lead time, saving keeps the old amounts as the original, for reference only; with canteen amounts, servings become 1.', 'Цей рецепт ще в старому форматі. Щойно будь-який інгредієнт отримає кількість для їдальні чи час наперед, після збереження старі кількості стануть оригіналом, лише для довідки; з кількостями для їдальні порцій стане 1.'))] : [];
    const group = t('食材与调料', 'Ingredients and seasonings', 'Інгредієнти та приправи');
    const explainLegacy = compact && !canteenFormat(recipe) && upgrade.length > 0;
    const ingredients = section(group, ...(explainLegacy ? [] : upgrade));
    const roleLabel = t('类型', 'Role', 'Роль');
    const prepLabel = t('预处理', 'Preparation', 'Підготовка');
    const originalLabel = t('原方参考', 'Original', 'За рецептом');
    const perLabel = t('每份净料', 'Per serving', 'На порцію');
    const headings = ['#', t('食材名称', 'Ingredient', 'Інгредієнт'), roleLabel, originalLabel, perLabel,
      canSeeCuts ? t('切法与预处理', 'Cut and prep', 'Нарізання й підготовка') : prepLabel, t('操作', 'Actions', 'Дії')];
    const table = compact && recipe.ingredients?.length
      ? h('table', { class: 'kb-ingredients-table', 'aria-label': group, 'data-has-cuts': canSeeCuts },
        h('thead', {}, h('tr', {}, ...headings.map(title => h('th', { scope: 'col' }, title))))) : null;
    if (table) ingredients.append(table);
    const glossary = table ? import('./knowledge/ingredient-tags.js') : null;
    (recipe.ingredients || []).forEach((row, index) => {
      const amount = row.amount;
      const quantity = !amount ? originalLine(row, t) : h('div', { class: 'kb-grid' }, field(t('用量类型', 'Amount type', 'Тип кількості'), select(amount.kind, [['unknown', t('未知', 'Unknown', 'Невідомо')], ['exact', t('精确用量', 'Exact', 'Точна')], ['to_taste', t('适量', 'To taste', 'За смаком')], ['text', t('原文描述', 'Original description', 'Оригінальний опис')]], kind => {
        row.amount = kind === 'exact' ? { kind, value: '', unit: '', ...(amount.raw ? { raw: amount.raw } : {}) } : kind === 'unknown' ? { kind, ...(amount.raw ? { raw: amount.raw } : {}) } : { kind: kind as 'to_taste' | 'text', raw: amount.raw || (kind === 'to_taste' ? t('适量', 'to taste', 'за смаком') : '') }; changed(true);
      })));
      if (amount?.kind === 'exact') quantity.append(field(t('数量（保留原精度）', 'Quantity (preserve precision)', 'Кількість (збереження точності)'), input(amount.value, value => { amount.value = value; changed(); })), field(t('单位', 'Unit', 'Одиниця'), input(amount.unit, value => { amount.unit = value; changed(); })));
      if (amount) quantity.append(field(t('用量原文', 'Original amount text', 'Оригінальний текст кількості'), input(amount.raw || '', value => { amount.raw = value; changed(); })));
      const position = order(recipe.ingredients!, index, () => changed(true), () => { recipe.ingredients!.splice(index, 1); changed(true); }, t, compact);
      const savedRow = saved?.ingredients?.find(item => item.id === row.id), rowMachine = machine?.ingredients?.[row.id];
      // A row's preparation and amount words were translated with its name in view ("两根" of spring onion or of cinnamon).
      const sameName = () => same(row.name, savedRow?.name);
      const hint = h('div');
      const updateHint = () => void glossary?.then(({ editorSuggestion }) => {
        if (!hint.isConnected) return;
        const record = canAccessFavorites() && sameName() ? ingredientHint(draft, row) : { name: row.name };
        replace(hint, editorSuggestion(record, language ?? ctx.lang, words(language ?? ctx.lang), row.prepCut));
      }).catch(() => { if (hint.isConnected) replace(hint); });
      updateHint();
      const cut = cutsEnabled ? cutEditor(row, index, headings.length, ctx.lang, () => { updateHint(); changed(); }) : undefined;
      const savedCut = canSeeCuts && !cut && row.prepCut ? h('small', { 'data-recipe-cut': '' }, savedCutText(row, ctx.lang, t)) : null;
      const name = multilingual(t('食材名称', 'Ingredient name', 'Назва інгредієнта'), row.name,
        value => { if (cut) cut.rename(value); else row.name = value; updateHint(); changed(); }, false, language, hintFor(row.name, savedRow?.name, rowMachine?.name), sameName);
      const role = field(roleLabel, select(row.role || 'unspecified', [['unspecified', t('未分类', 'Unspecified', 'Не визначено')], ['main', t('食材', 'Ingredient', 'Інгредієнт')], ['seasoning', t('调料', 'Seasoning', 'Приправа')]], value => { row.role = value as typeof row.role; changed(); }));
      // The original line is source material: a restricted team view never receives it (the Worker restores it on save),
      // so only someone who may see sources gets the field; an empty box there would invite text that is then replaced.
      const raw = sourcesVisible ? field(t('配料原文', 'Original ingredient text', 'Оригінальний текст інгредієнта'), input(row.rawText || '', value => { row.rawText = value; changed(); }, true)) : null;
      // A disabled one-line editor clips longer original instructions in the archived view.
      const archivedPrep = savedCut && row.preparation ? label(withMachine(row.preparation, rowMachine?.preparation), language ?? ctx.lang) : '';
      const prep = savedCut ? archivedPrep && h('small', { 'data-original-preparation': '' }, originalPreparation(t) + ' · ',
        markContent(h('span', {}, archivedPrep), archivedPrep, language ?? ctx.lang)) : multilingual(prepLabel, row.preparation, value => {
        if (Object.keys(value).length) row.preparation = value; else delete row.preparation;
        if (compact && row.preparation && prep) prep.parentElement?.removeAttribute('data-empty');
        changed();
      }, true, language, sameName() ? hintFor(row.preparation, savedRow?.preparation, rowMachine?.preparation) : undefined,
        () => sameName() && same(row.preparation, savedRow?.preparation));
      // The recorded amount words have no language slot; show their machine translation beside them while they and the
      // row name are unchanged, and hide it as soon as either is edited.
      const savedWords = originalWords(savedRow), wordsUnchanged = () => !!savedWords && originalWords(row) === savedWords && sameName();
      const amountHint = language && language !== 'zh' && wordsUnchanged() ? rowMachine?.original?.[language]?.text : undefined;
      if (amountHint) {
        const hintNote = h('small', { class: 'kb-muted', lang: language, 'data-machine-amount': '' }, `${t('AI 译文', 'AI translation', 'Переклад ШІ')}: ${amountHint}`);
        const sync = () => { if (wordsUnchanged()) hintNote.removeAttribute('hidden'); else hintNote.setAttribute('hidden', ''); };
        quantity.append(hintNote);
        quantity.addEventListener('input', sync); quantity.addEventListener('change', sync); name.addEventListener('input', sync);
      }
      const kitchen = kitchenFields(draft, ctx, changed, index, undefined, language);
      if (!table) {
        ingredients.append(h('div', { class: 'kb-row' }, h('strong', {}, `${index + 1}`), position, name, bindingBadge(draft, row, ctx), role, quantity, raw, prep, kitchen));
        return;
      }
      const original = h('span'), net = h('span');
      // ADR-0013 §3: in English or Ukrainian the original column shows the same-version translation of the recorded
      // words while they and the row name are unchanged, beside any structured amount; words still in Chinese are
      // marked. Display only: the field below keeps the recorded words. The Chinese page shows them as recorded.
      const shownLang = draft.lang || ctx.lang;
      const syncAmounts = () => {
        const format = (qty?: typeof row.qty) => qty?.unit === 'to-taste' ? t('适量', 'To taste', 'За смаком')
          : qty ? `${qty.value ?? ''} ${qty.unit}`.trim() : '';
        const recorded = (amount?.kind === 'exact' ? `${amount.value} ${amount.unit}`.trim() : amount?.raw)
          || row.originalAmount || format(row.originalQty) || '—';
        // The translation belongs to the locator's original words (kitchen-locator.mjs originalWords): shown only when
        // the column shows those same words, apart from spacing ("300克" recorded, "300 克" shown).
        const squash = (text: string) => text.replace(/\s+/g, '');
        const translated = shownLang !== 'zh' && recorded !== '—' && wordsUnchanged() && squash(recorded) === squash(originalWords(row) ?? '')
          ? machine?.ingredients?.[row.id]?.original?.[shownLang]?.text : undefined;
        const text = translated ?? recorded;
        original.replaceChildren(markContent(h('span', { 'data-original-words': '' }, text), text, shownLang));
        net.textContent = format(row.qty) || '—';
        if (original.textContent === '—' && net.textContent === '—') {
          original.setAttribute('data-empty', '');
          net.setAttribute('data-empty', '');
        } else {
          original.removeAttribute('data-empty');
          net.removeAttribute('data-empty');
        }
      };
      syncAmounts();
      const extras = h('tr', { class: 'kb-ingredient-extras', id: `kb-ingredient-${index}` },
        h('td', { colspan: headings.length }, quantity, raw, kitchen));
      extras.addEventListener('input', syncAmounts);
      // The row name is part of what the words were translated with: renaming the row drops the shown translation.
      name.addEventListener('input', syncAmounts);
      const more = button(t('详情', 'Details', 'Деталі'), () => {
        if (expanded.has(row.id)) expanded.delete(row.id); else expanded.add(row.id);
        reveal();
      });
      const reveal = () => {
        extras.hidden = !expanded.has(row.id);
        more.setAttribute('aria-expanded', String(!extras.hidden));
      };
      more.setAttribute('aria-controls', extras.id);
      reveal();
      const summary = h('tr', { class: 'kb-row' }, h('th', { scope: 'row' }, String(index + 1)),
        h('td', { class: 'kb-ingredient-name' }, name, bindingBadge(draft, row, ctx), hint), h('td', { class: 'kb-ingredient-role' }, role),
        h('td', { class: 'kb-original-qty', 'data-label': originalLabel }, original),
        h('td', { class: 'kb-net-qty', 'data-label': perLabel }, net),
        h('td', { class: 'kb-ingredient-prep', 'data-empty': !row.preparation && !savedCut }, cut?.toggle, savedCut, prep),
        h('td', { class: 'kb-ingredient-actions' }, h('div', {}, more, position)));
      table.append(h('tbody', {}, summary, cut?.panel, extras));
    });
    ingredients.append(button(t('＋ 添加食材或调料', '＋ Add ingredient or seasoning', '＋ Додати інгредієнт чи приправу'), () => { (recipe.ingredients ??= []).push({ id: crypto.randomUUID(), name: {}, role: 'unspecified', ...(recipe.recipeFormatVersion === '3' ? {} : { amount: { kind: 'unknown' as const } }) }); changed(true); }));
    if (explainLegacy) ingredients.append(h('details', { class: 'kb-amount-help' },
      h('summary', {}, t('原方与每份用量的区别', 'Original and per-serving amounts', 'Рецепт і кількість на порцію')), ...upgrade));
    const steps = section(t('做法步骤', 'Steps', 'Кроки'));
    (recipe.steps || []).forEach((step, index) => {
      const position = order(recipe.steps!, index, () => changed(true), () => {
        if (recipe.assets?.some(asset => asset.stepId === step.id) && !window.confirm(t('移除步骤后，关联素材将保留为参考资料。继续？', 'Remove this step and keep its assets as references?', 'Вилучити крок і залишити матеріали як довідкові?'))) return;
        removeStep(recipe, step.id); changed(true);
      }, t, compact);
      const technique = kitchenFields(draft, ctx, changed, undefined, index, language);
      steps.append(h('div', { class: compact ? 'kb-row kb-step-line' : 'kb-row' }, h('strong', {}, String(index + 1)), position,
        multilingual(t('步骤说明', 'Step instructions', 'Опис кроку'), step.text, value => { step.text = value; changed(); }, true, language, hintFor(step.text, saved?.steps?.find(item => item.id === step.id)?.text, machine?.steps?.[step.id]?.text), () => same(step.text, saved?.steps?.find(item => item.id === step.id)?.text)),
        compact ? h('details', {}, h('summary', {}, t('技法', 'Technique', 'Техніка')), technique) : technique));
    });
    steps.append(button(t('＋ 添加步骤', '＋ Add step', '＋ Додати крок'), () => { (recipe.steps ??= []).push({ id: crypto.randomUUID(), text: {} }); changed(true); }));
    const disabled=draft.busy||draft.unknown||workflowBlocked(draft)||!!draft.detail?.archivedAt;
    const recipeForm=h('fieldset',{class:'kb-form',disabled},base,ingredients,steps,sourcesVisible && unknownsPanel(recipe,ctx.lang,t,changed));
    const referencePanel=sourcesVisible && draft.detail
      ?referenceError
        ?h('section',{class:'kb-panel kb-source-reference-panel'},h('h3',{},t('原片参考图（只读）','Source video frames (read only)','Кадри оригіналу (лише читання)')),
          status(referenceError,true),button(t('重试参考图','Retry source frames','Повторити кадри'),()=>{referenceVersion=0;paint();}))
        :references
          ?sourceIllustrationPanel(references,recipe,draft.detail.recipe,ctx.lang,t,referenceImage)
          :section(t('原片参考图（只读）','Source video frames (read only)','Кадри оригіналу (лише читання)'),status(t('正在读取原片参考图…','Loading source frames…','Завантаження кадрів…')))
      :null;
    const mediaForm=sourcesVisible && h('fieldset',{class:'kb-form',disabled},...mediaEditor(draft,view));
    statusLabel = h('span', { role: 'status' });
    saveButton = button(draft.unknown ? t('核对保存结果', 'Check save result', 'Перевірити збереження') : t('保存菜谱', 'Save recipe', 'Зберегти рецепт'), () => void save(), true);
    const footer = h('div', { class: 'kb-savebar' }, statusLabel, saveButton);
    replace(root, header, languageBar, notices, historical, workflow, recipeForm, referencePanel, mediaForm, maintenance, footer);
    if (sourcesVisible && draft.detail && !draft.detail.archivedAt) {
      const archive = button(t('归档这款菜谱', 'Archive recipe', 'Архівувати рецепт'), () => void save(true)); archive.disabled = draft.busy || draft.unknown || workflowBlocked(draft); root.append(h('p', {}, archive));
    }
    updateStatus();
  }
  draft.mount = root; draft.repaint = paint;
  // After a decision recorded on the saved version (a clean draft only), take the saved recipe as it now is.
  draft.refresh = async () => { if (!draft.detail) return; const response = await api.request<RecipeDetail>(`/recipes/${draft.detail.id}`); if (current()) adopt(response.data, response.etag); };
  paint();
  if (draft.detail && draft.hintsReady === false) void reloadOnReturn();
}
