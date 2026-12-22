import { attachMenuWork } from './douyin-work';
import { createFoodPreviews, menuReference } from './local-food-preview';
import {renderRecordNotice} from './record-notices';
import {publishedPlanPicker} from './published-plan-picker';
import { getAuthSessionVersion, onAuthSessionChange, peekAuthSessionVersion } from '../admin/token';
import { canAssignPrep, canRecordCooking } from '../admin/local-access';
import { chefOnly, hasChefToken } from './chef-only';
import { cookingLogHref } from './cooking-log-link';
import { localTeamSelection, localTeamPicker, loadLocalSavedPlan, type LocalSavedPlan } from './local-saved-plan';
import {displayDate} from '../display-date';
import {supportDetails,word} from './record-display';
/** Page-owned navigation and presentation for C's verified public reader. */
import type { MealType } from '@canteenos/core';
import type { PublishedTeamPlan, Publication } from '../data';
import { PublishedDataError } from '../view-models/published';
import { h, replace } from '../dom';
import { pick, type Lang } from '../i18n';
import { planChoiceLabel, publishedPlanChoice } from '../plan-selection';
import { parseHash } from '../router';
import type { PageCtx } from '../types';
import type { FrozenMealSource, FrozenMealRenderOptions, FrozenMealRow } from './prep';
import { renderPrepList } from './prep-list';

type Presenter = (el: HTMLElement, source: FrozenMealSource, options: FrozenMealRenderOptions) => () => void;
const copy = {
 saved: { zh: '已保存的原配方', en: 'Saved original recipes', uk: 'Збережені оригінальні рецепти' },
 published: { zh: '已发布原配方', en: 'Published original recipes', uk: 'Опубліковані оригінальні рецепти' },
 noPlans: { zh: '本版没有发布计划', en: 'No plans in this publication', uk: 'У цій публікації немає планів' },
 empty: { zh: '此计划没有已录餐食', en: 'No recorded meals in this plan', uk: 'У цьому плані немає записаних страв' },
 unavailable: { zh: '无法读取这版资料', en: 'This version could not be read', uk: 'Не вдалося прочитати цю версію' },
 warning: { zh: '发布资料提示', en: 'Publication notices', uk: 'Зауваження до публікації' },
 dates: { zh: '日期', en: 'Days', uk: 'Дні' }, meals: { zh: '餐次', en: 'Meals', uk: 'Прийоми їжі' },
 dishes: { zh: '菜品', en: 'Dishes', uk: 'Страви' }, back: { zh: '返回备料', en: 'Back to preparation', uk: 'Назад до підготовки' },
 missingDish: { zh: '此日期没有所选菜品', en: 'The selected dish is not recorded on this day', uk: 'Вибрану страву не записано на цей день' },
 chooseSource: { zh: '此材料用于多道菜，请选择原配方', en: 'This ingredient is used in several dishes. Choose its original recipe.', uk: 'Цей інгредієнт є в кількох стравах. Виберіть вихідний рецепт.' },
 missingIngredient: { zh: '此餐次未找到该材料，原引用保留', en: 'Ingredient not found in this meal; original reference retained', uk: 'Інгредієнт не знайдено в цьому прийомі їжі; посилання збережено' },
 close: { zh: '关闭原配方', en: 'Close recipe', uk: 'Закрити рецепт' },
 all: { zh: '全部时机', en: 'All preparation times', uk: 'Усі терміни підготовки' },
 morning: { zh: '当天早上', en: 'On the morning of the meal', uk: 'Вранці в день подачі' },
 'before-service': { zh: '出餐前', en: 'Before service', uk: 'Перед подачею' },
 'day-before': { zh: '前一天', en: 'The day before', uk: 'Напередодні' },
} as const;
const mealNames = {
 breakfast: { zh: '早餐', en: 'Breakfast', uk: 'Сніданок' }, lunch: { zh: '午餐', en: 'Lunch', uk: 'Обід' }, dinner: { zh: '晚餐', en: 'Dinner', uk: 'Вечеря' },
};
const order: MealType[] = ['breakfast', 'lunch', 'dinner'];
const stops = new WeakMap<HTMLElement, () => void>();
type PageChoices = { meal: MealType | null; menuRow?: number; dishes: Map<string, number>; timing: string; timingOpen: boolean; disclosures: Map<string, boolean> };
const newChoices = (): PageChoices => ({ meal:null, dishes:new Map(), timing:'all', timingOpen:false, disclosures:new Map() });
const choices = new WeakMap<Publication, PageChoices>();
// Saved row indexes only make sense within one session, one plan and one revision.
let savedChoices: {planId:string; sourceRevision:string; state:PageChoices} | undefined;
function pageChoices(plan: PublishedTeamPlan | LocalSavedPlan, publication: Publication | null): PageChoices {
  if (plan.kind === 'saved') {
    if (savedChoices?.sourceRevision !== plan.sourceRevision || savedChoices.planId !== plan.planId) {
      savedChoices = {planId:plan.planId, sourceRevision:plan.sourceRevision, state:newChoices()};
    }
    return savedChoices.state;
  }
  const state = choices.get(publication!) ?? newChoices();
  choices.set(publication!,state);
  return state;
}
let openedByLink: string | null = null;
let focusDish: {planId:string;revision:string;index:number} | null = null;
onAuthSessionChange(() => { savedChoices = undefined; openedByLink = focusDish = null; });
const dayToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Returns false only for a verified legacy publication. Never repairs or clones reader handles. */
export async function renderPublishedMeals(el: HTMLElement, ctx: PageCtx, page: 'menu' | 'prep', present: Presenter, recipe: Presenter,
  selectRows: (source: FrozenMealSource, selection?: FrozenMealRenderOptions['selection']) => readonly FrozenMealRow[]): Promise<boolean> {
  stops.get(el)?.();
  let live = true;
  const children: (() => void)[] = [];
  const observer = new MutationObserver(() => { if (!el.isConnected) dispose(); });
  const dispose = () => { if (!live) return; live = false; observer.disconnect(); children.splice(0).forEach(stop => stop()); if (stops.get(el) === dispose) stops.delete(el); };
  stops.set(el, dispose); observer.observe(document.body, { childList: true, subtree: true });
  replace(el);
  const current = () => live && el.isConnected && stops.get(el) === dispose;
  const { publication, lang } = ctx;
  // A separate, session-bound shortcut to saved work. It must neither supply
  // data to the published reader nor delay or replace its content on failure.
  function showPendingMenus() {
    if(page!=='menu'||!ctx.refreshLocalPublication||!hasChefToken()||ctx.rest.includes('/'))return;
    if(!publication && !ctx.planSelection?.teamPlans)return;
    const session=getAuthSessionVersion();
    const panel=h('aside',{class:'local-pending-menus',hidden:true});
    el.prepend(panel);
    children.push(onAuthSessionChange(()=>panel.remove()));
    const active=()=>current()&&panel.isConnected&&peekAuthSessionVersion()===session;
    void import('./local-pending-menus').then(async ({renderPendingMenus})=>{
      if(active())await renderPendingMenus(panel,lang,publication?.manifest.commit ?? '',active,ctx.planSelection);
    }).catch(()=>{
      if(!active())return;
      replace(panel,h('p',{class:'muted',role:'status'},word(lang,'暂时无法读取已保存的菜单，可从「排菜」打开计划。','Saved menus unavailable. Open a plan from Plan meals.','Не вдалося завантажити збережені меню. Відкрийте план у розділі «Планування».')));
      panel.hidden=false;
    });
  }
  const t = (key: keyof typeof copy) => copy[key][lang];
  const status = (state: string, message: string) => replace(el, h('p', { class: 'card', role: 'status', 'data-publication-state': state }, message));
  const failure = (error: unknown) => {
    status(error instanceof PublishedDataError ? error.code : 'unavailable', t('unavailable'));
    if (error instanceof PublishedDataError) el.append(supportDetails(lang,h('p', { class: 'muted', 'data-publication-error': error.code }, `${error.code} · ${error.stage}${error.status === null ? '' : ` · HTTP ${error.status}`}${error.sourceRevision ? ` · ${error.sourceRevision}` : ''}`)));
  };
  const selected = localTeamSelection(ctx);
  let plan: PublishedTeamPlan | LocalSavedPlan;
  if (selected) {
    children.push(onAuthSessionChange(() => { dispose(); replace(el); }));
    status('loading', ctx.t('data.loading'));
    try { plan = await loadLocalSavedPlan(selected); }
    catch (error) { if (current()) failure(error); return true; }
    if (!current()) { plan.dispose(); return true; }
    children.push(plan.dispose);
  } else {
    const picker = localTeamPicker(ctx);
    if (picker) {
      children.push(onAuthSessionChange(() => { dispose(); replace(el); }));
      replace(el, picker);
      return true;
    }
    if (ctx.publicationError) { failure(ctx.publicationError); return true; }
    if (!publication) { status('loading', ctx.t('data.loading')); return true; }
    if (publication.kind === 'legacy') { dispose(); return false; }
    if (!publication.manifest.plans.length) { status('no-plans', t('noPlans')); showPendingMenus(); return true; }
    if (!ctx.planId || !publication.manifest.plans.includes(ctx.planId)) {
      replace(el,publishedPlanPicker(ctx));showPendingMenus();return true;
    }
    status('loading', ctx.t('data.loading'));
    try { plan = await ctx.data.loadPublishedTeamPlan(publication, ctx.planId); }
    catch (error) { if (current()) failure(error); return true; }
    if (!current()) return true;
  }
  const saved = plan.kind === 'saved';
  const dayMenu = page === 'menu' && !!ctx.refreshLocalPublication;
  const source: FrozenMealSource = { mode: plan.kind === 'saved' ? plan.mode : 'real', projection: plan.projection };
  const record = plan.projection.menuPlans[plan.planId]!;
  const root = h('div', { class: page === 'menu' ? 'menu-page menu-publication' : 'prep prep-publication',
    'data-publication-state': record.meals.length ? plan.kind : 'empty-plan',
    [saved ? 'data-saved-plan' : 'data-published-plan']: plan.planId });
  replace(el, root);
  // The Mac plan picker and Plan meals tab already identify and edit this saved plan.
  if (!saved) showPendingMenus();
  const recipeLabel = t(saved ? 'saved' : 'published');
  const infoLabel = saved ? word(lang,'菜单版本','Menu version','Версія меню')
    : word(lang,'发布与支持用资料','Publication and support information','Дані публікації та підтримки');
  const publicationInfo=h('details',{class:page==='menu'?'menu-publication-info':'prep-publication-info'},
    h('summary',{},infoLabel),h('code',{},plan.sourceRevision),plan.kind === 'saved' ? null : h('p',{},plan.builtAt));
  // 菜单回看入口（ADR-0013 §5）：师傅和管理员从正在看的这一版菜单进实做记录，带着计划和这一版的版本号。
  // 看「能记实做」的标志而不是厨房权限：本机采购账户能排菜，但看不到这个入口。会话结束时由 chefOnly 原地移除。
  const cookingEntry=page==='menu'&&canRecordCooking()?chefOnly(()=>h('a',{class:'chip menu-cooking-log',href:cookingLogHref(plan.planId,null,plan.sourceRevision)},
    word(lang,'实做记录','Cooking log','Журнал приготування'))):null;
  if(cookingEntry)publicationInfo.append(cookingEntry);
  const label = pick(record.name,lang)||planChoiceLabel(publishedPlanChoice(plan.planId,record),lang);
  if (saved && page === 'prep' && !ctx.planSelection?.choices?.some(choice=>choice.id===plan.planId)) {
    const state = selected?.pending ? word(lang,'计划中','In planning','У плануванні') : word(lang,'已确定','Confirmed','Підтверджено');
    root.append(h('p',{class:'menu-plan-context'},label,' · ',state));
  } else if (!saved && page==='menu') {
    if (!dayMenu || !ctx.planSelection?.choices?.some(choice=>choice.id===plan.planId))
      root.append(h('p',{class:'menu-plan-context'},label));
    publicationInfo.append(h('p',{'data-published-plan-id':''},`${word(lang,'计划标识','Plan ID','Ідентифікатор плану')}: ${plan.planId}`));
  } else if (!saved) publicationInfo.append(h('p',{},pick(record.name,lang)||plan.planId),h('p',{class:'muted',role:'status'},recipeLabel));
  const issues = plan.kind === 'saved' ? plan.projection.collection.issues : plan.issues;
  const warning = saved ? word(lang,'菜单提示','Menu notices','Зауваження до меню') : t('warning');
  if (issues.length) publicationInfo.append(h('details', {class:'raw-issues', 'data-publication-issues': ''}, h('summary', {}, `${warning} · ${issues.length}`),
    ...issues.map(issue => renderRecordNotice(issue,lang,plan.projection,'data-publication-issue'))));
  if (!record.meals.length) { root.append(h('p', { class: 'card', role: 'status' }, t('empty')),publicationInfo); return true; }
  const memory = pageChoices(plan, publication);
  const all = selectRows(source, { menuPlanRef: plan.planId });
  const slots = plan.projection.selection.filter(slot => slot.menuPlanRef === plan.planId);
  const dates = [...new Set(slots.map(slot => slot.date))].sort();
  const [datePart = '', second = '', ingredientRef = ''] = ctx.rest.split('/');
  const slot=ctx.planSelection?.slot;
  const date = dates.includes(datePart) ? datePart : slot&&dates.includes(slot.date)?slot.date:dates.find(d => d >= dayToday()) ?? dates.at(-1) ?? '';
  const mealTypes = order.filter(type => slots.some(slot => slot.date === date && slot.mealType === type));
  const matchingDishes = all.filter(row => row.meal.date === date && row.meal.dishRef === second);
  // Explicit linked slot constrains duplicate dishes before remembered row/meal choices.
  const linkedMeal=slot?.date===date&&mealTypes.includes(slot.mealType)?slot.mealType:null;
  const linkedDishes=linkedMeal?matchingDishes.filter(row=>row.meal.mealType===linkedMeal):matchingDishes;
  const requestedDish = page === 'menu' ? linkedDishes.find(row => row.mealIndex === memory.menuRow) ?? linkedDishes.find(row => row.meal.mealType === memory.meal) ?? linkedDishes[0] : undefined;
  const rememberedMeal=slot?.mealType??memory.meal;
  let selectedMeal = page === 'menu' ? requestedDish?.meal.mealType ?? (mealTypes.includes(rememberedMeal!) ? rememberedMeal! : mealTypes[0]) : mealTypes.find(type => type === second) ?? (mealTypes.includes(rememberedMeal!)?rememberedMeal!:mealTypes[0]);
  const slotHref=(target:'menu'|'prep',parts:string[],targetMeal:MealType|undefined)=>{
    const displayedSlot=targetMeal?{date:parts[0]??date,mealType:targetMeal}:undefined;
    return ctx.planSelection?.href(target,parts.join('/'),displayedSlot)??`#/${target}${parts.length?'/'+parts.map(encodeURIComponent).join('/'):''}`;
  };
  const href=(target:'menu'|'prep',...parts:string[])=>slotHref(target,parts,
    target==='prep'&&order.includes(parts[1] as MealType)?parts[1] as MealType:selectedMeal);
  const datesNav = h('nav', { class: page === 'menu' ? 'days' : 'tabs dates', 'aria-label': t('dates') }, ...dates.map(d => h('a', { class: d === date ? 'chip accent' : 'chip', href: href(page, d), 'data-date': d, 'aria-current': d === date ? 'date' : null }, ...(page==='menu'?[h('span',{class:'menu-date-weekday'},new Intl.DateTimeFormat(lang==='zh'?'zh-CN':lang==='uk'?'uk-UA':'en-GB',{weekday:'short',timeZone:'UTC'}).format(new Date(`${d}T12:00:00Z`))),h('b',{class:'menu-date-number'},String(Number(d.slice(8))))]:[displayDate(d,lang,{weekday:true})]))));
  const mealsNav = h('nav', { class: 'tabs meals', 'aria-label': t('meals') });
  const dishNav = h('nav', { class: 'tabs', 'aria-label': t('dishes'), 'data-published-dishes': '' });
  const body = h('div', { class: page === 'menu' ? 'menu-body' : 'list' });
  // Prep: the "what to prepare" list comes right after the date and meal, before the dish buttons and full recipes.
  const prepList = h('div', { class: 'prep-list-slot' });
  if(page==='prep' && plan.kind==='published' && plan.prepSuspended)
    root.append(h('p',{class:'card',role:'status','data-prep-suspended':''},word(lang,
      '旧分工已暂停，切配前请先问主厨。','Earlier assignments are on hold. Check with the chef before preparing ingredients.',
      'Попередні завдання призупинено. Перед підготовкою продуктів зверніться до шеф-кухаря.')));
  if (page==='prep') root.append(h('div',{class:'prep-context-controls'},datesNav,mealsNav),prepList,dishNav,body,publicationInfo);
  else if (dayMenu) {
    root.setAttribute('data-menu-day', date);
    root.append(datesNav,body,publicationInfo);
  } else root.append(datesNav, mealsNav, dishNav, body, publicationInfo);
  let stopBody: (() => void) | undefined;
  let stopBoard: (() => void) | undefined;
  // An in-place repaint changes the original recipe/timing only. Retain the last confirmed
  // board revision for this page without changing the fixed recipe or carrying it to another session.
  const boardCursor = {revision:plan.sourceRevision};
  children.push(() => stopBody?.());
  children.push(() => stopBoard?.());
  function options(row?: FrozenMealRow): FrozenMealRenderOptions {
    return { lang, localApp:!!ctx.refreshLocalPublication, ...(page==='prep'?{disclosureState:memory.disclosures}:{}), selection: { menuPlanRef: plan.planId, date, mealType: selectedMeal, ...(row ? { mealIndex: row.mealIndex } : {}) },
      asset: plan.kind === 'saved' ? plan.asset : query => {
        if (query.revision !== plan.sourceRevision) return Promise.reject(new Error('revision_mismatch'));
        const owner = /^data\/(dishes|ingredients)\/([a-z][a-z0-9-]*)\.json$/.exec(query.owner);
        if (!owner) return Promise.reject(new Error('asset_binding_invalid'));
        return ctx.data.loadPublishedAsset(plan, `/${owner[1]}/${owner[2]}${query.pointer}`);
      },
      techniqueAsset: plan.kind === 'saved' ? plan.techniqueAsset : id => {
        const index = plan.projection.techniques.findIndex(technique => technique.id === id);
        return index < 0 ? Promise.reject(new Error('asset_binding_invalid')) : ctx.data.loadPublishedAsset(plan, `/techniques/${index}/image`);
      },
      onReference: kind => { if (!row) return; if (kind === 'ingredient') memory.dishes.set(JSON.stringify([plan.planId, date, selectedMeal]), row.mealIndex); else memory.menuRow = row.mealIndex; },
      href: (kind, id) => kind === 'dish' ? href('menu', date, id) : href('prep', date, selectedMeal ?? '', id),
    };
  }
  function withPreviews(draw: Presenter, target: HTMLElement, opts: FrozenMealRenderOptions) {
    if (plan.kind !== 'saved') return draw(target, source, opts);
    const previews = createFoodPreviews(lang);
    const stop = draw(target, source, {
      ...opts, preview: (box, dish) => previews.observe(box, menuReference(dish), pick(dish.name, lang)),
    });
    return () => { previews.dispose(); stop(); };
  }
  // Only the selected dish gets a lookup. Its lifetime is the same as the
  // recipe body, including in-place prep changes that don't change the route.
  function showRecipe(target: HTMLElement, row?: FrozenMealRow) {
    const opts = options(row);
    const stop = page === 'menu' ? withPreviews(recipe, target, opts) : recipe(target, source, {
      ...opts, layout:'cooking', ingredientRef:ingredientRef || undefined,
      timing:ingredientRef ? undefined : memory.timing, onShowAllTimings:()=>{memory.timing='all';paint();},
    });
    const provenance = row?.dish?.provenance;
    if (!saved || !provenance) return stop;
    const slot = target.querySelector(page === 'menu' ? '.dish-head' : '.prep-recipe-record');
    if (!slot) return stop;
    const stopWork = attachMenuWork(slot, provenance, (zh,en,uk) => word(lang,zh,en,uk));
    return () => { stopWork(); stop(); };
  }
  function paint(): void {
    if (!current()) return;
    if(selectedMeal)ctx.planSelection?.selectSlot?.(date,selectedMeal);
    for(const link of datesNav.querySelectorAll<HTMLAnchorElement>('[data-date]'))link.setAttribute('href',href(page,link.getAttribute('data-date')!));
    stopBoard?.();stopBoard=undefined;
    stopBody?.(); replace(body); replace(dishNav); replace(prepList);
    if (page === 'menu') {
      // A day is one list. Keep the individual meal in each recipe link, including repeated dishes.
      const menuOptions=options();
      stopBody = withPreviews(present, body, { ...menuOptions,
        selection: dayMenu ? {menuPlanRef:plan.planId,date} : menuOptions.selection,
        recipeHref: row => slotHref('menu',[row.meal.date,row.meal.dishRef],row.meal.mealType) });
      for (const link of body.querySelectorAll<HTMLAnchorElement>('[data-recipe-link]')) link.addEventListener('click', () => { openedByLink = link.getAttribute('href'); memory.menuRow = Number(link.getAttribute('data-recipe-index')); });
      if (focusDish) {
        const back=focusDish;
        focusDish=null;
        if(back.planId===plan.planId&&back.revision===plan.sourceRevision&&(!document.activeElement||document.activeElement===document.body||!document.activeElement.isConnected))
          body.querySelector<HTMLElement>(`[data-recipe-index="${back.index}"]`)?.focus();
      }
      return;
    }
    const rows = selectRows(source, { menuPlanRef: plan.planId, date, mealType: selectedMeal });
    const key = JSON.stringify([plan.planId, date, selectedMeal]);
    const candidates = ingredientRef ? rows.filter(item => item.dish?.components?.some(component => component.ingredientRef === ingredientRef)) : rows;
    const row = candidates.find(item => item.mealIndex === memory.dishes.get(key)) ?? (!ingredientRef || candidates.length === 1 ? candidates[0] : undefined);
    for (const item of candidates) {
      const button = h('button', { class: item === row ? 'chip accent' : 'chip', type: 'button', 'data-dish-index': item.mealIndex, 'aria-pressed': item === row ? 'true' : 'false' }, item.dish ? pick(item.dish.name, lang) : item.meal.dishRef);
      button.addEventListener('click', () => { memory.dishes.set(key, item.mealIndex); paint(); }); dishNav.append(button);
    }
    if (ingredientRef && !row) { body.append(h('p', { role: 'status', 'data-ingredient-source-choice': candidates.length ? 'multiple' : 'missing' }, t(candidates.length ? 'chooseSource' : 'missingIngredient'))); return; }
    if (ingredientRef) body.append(h('a', { class: 'chip', href: href('prep', date, selectedMeal ?? '') }, t('back')));
    const content = h('div');
    if (!ingredientRef) {
      const timings = h('div', { class: 'tabs filters', role: 'group', 'aria-label': word(lang,'按准备时机筛选','Filter by preparation time','Фільтр за часом підготовки') });
      for (const timing of ['all', 'morning', 'before-service', 'day-before'] as const) {
        const button = h('button', { type: 'button', class: 'chip', 'data-filter': timing, 'aria-pressed': memory.timing === timing ? 'true' : 'false' }, t(timing));
        button.addEventListener('click', () => { memory.timing = timing; paint(); }); timings.append(button);
      }
      const timingPanel=h('details',{class:'prep-timing-filter'},h('summary',{},word(lang,'准备时机','Preparation time','Час підготовки'),` · ${t(memory.timing as 'all'|'morning'|'before-service'|'day-before')}`),timings);
      timingPanel.open=memory.timingOpen;
      timingPanel.addEventListener('toggle',()=>{if(current()&&timingPanel.isConnected)memory.timingOpen=timingPanel.open;});
      // The timing filter narrows both the list and the recipes below, so it sits above the list.
      prepList.append(timingPanel, renderPrepList({ lang, projection: plan.projection, rows, planId: plan.planId, timing: memory.timing,
        ingredientHref: ref => href('prep', date, selectedMeal ?? '', ref),
        onOpen: mealIndex => memory.dishes.set(key, mealIndex) }));
      const edit=saved&&canAssignPrep(),mealType=selectedMeal;
      if(mealType&&(edit||(!saved&&(ctx.refreshLocalPublication||plan.projection.prepTasks?.length)))){
        const slot=h('section',{class:'kp','data-kitchen-prep':''});
        const originals=[...prepList.children,dishNav,body,publicationInfo] as HTMLElement[];
        const original=(shown:boolean)=>{for(const node of originals)node.hidden=!shown};
        prepList.prepend(slot);
        if(edit)ctx.setReloadCoverage?.('tracked');
        void import('./kitchen-prep').then(({mountKitchenPrep})=>{
          if(!current()||!slot.isConnected)return;
          const stop=mountKitchenPrep(slot,{lang,planId:plan.planId,projection:plan.projection,rows,date,mealType,
            edit,navigationId:ctx.navigationId,original,boardCursor});
          stopBoard=()=>{stop();original(true)};
        }).catch(()=>{
          if(!current()||!slot.isConnected)return;
          original(true);
          replace(slot,h('p',{role:'alert'},word(lang,'分工暂不可用，下方为全部备料。','Assignments unavailable. All ingredients follow.','Розподіл недоступний. Нижче наведено всі продукти.')));
        });
      }
    }
    body.append(content);
    stopBody = showRecipe(content, row);
  }
  if (!dayMenu) for (const type of mealTypes) {
    const windows = [...new Set(all.filter(row => row.meal.date === date && row.meal.mealType === type).map(row => row.meal.serviceWindow).filter(Boolean))];
    const label = `${mealNames[type][lang]}${windows.length ? ` · ${windows.join(' · ')}` : ''}`;
    if (page === 'prep') mealsNav.append(h('a', { class: type === selectedMeal ? 'chip accent' : 'chip', href: href('prep', date, type), 'data-meal': type, 'aria-current': type === selectedMeal ? 'true' : null }, label));
    else {
      const button = h('button', { class: 'chip', type: 'button', 'data-meal': type, 'aria-pressed': type === selectedMeal ? 'true' : 'false' }, h('span',{},mealNames[type][lang]),windows.length?h('small',{},windows.join(' · ')):null);
      button.addEventListener('click', () => { selectedMeal = type; memory.meal = type; for (const b of mealsNav.querySelectorAll('button')) b.setAttribute('aria-pressed', b.getAttribute('data-meal') === type ? 'true' : 'false'); paint(); }); mealsNav.append(button);
    }
  }
  if (page === 'menu' && selectedMeal) memory.meal = selectedMeal;
  paint();
  if (page === 'menu' && second) {
    if (!requestedDish) { root.append(h('p', { role: 'status' }, t('missingDish'))); return true; }
    const close = h('button', { type: 'button', class: 'chip', style: 'min-height:44px;flex:none', 'aria-label': t('close') }, t('close'));
    const content = h('div', { class: 'body', style: 'overflow-wrap:anywhere;min-height:0' });
    const dialog = h('div', { class: 'dsheet menu-recipe-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': recipeLabel, tabindex: '-1' }, close, content);
    const scrim = h('div', { class: 'dsheet-scrim' });
    root.setAttribute('inert', ''); const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; el.append(scrim, dialog);
    children.push(showRecipe(content, requestedDish));
    const rememberRow = () => { focusDish = {planId:plan.planId,revision:plan.sourceRevision,index:requestedDish.mealIndex}; };
    const onBack = () => {
      const next = parseHash(location.hash);
      if (next?.page === 'menu' && (!next.planId || next.planId === plan.planId) && (!next.rest || next.rest === date)) rememberRow();
    };
    const dismiss = () => {
      rememberRow();
      if (openedByLink === location.hash) { openedByLink = null; history.back(); }
      else location.replace(href('menu', date));
    };
    close.addEventListener('click', dismiss); scrim.addEventListener('click', dismiss);
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
      if (event.key === 'Tab') {
        const focusable = [...dialog.querySelectorAll<HTMLElement>('a,button,summary,[tabindex]')].filter(node => node !== dialog && node.getClientRects().length > 0);
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    const teardown = () => {
      root.removeAttribute('inert'); document.body.style.overflow = overflow; scrim.remove(); dialog.remove();
      window.removeEventListener('hashchange', teardown);
      window.removeEventListener('popstate', onBack);
    };
    window.addEventListener('popstate', onBack);
    children.push(teardown); window.addEventListener('hashchange', teardown);
    if (!document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected) dialog.focus();
  }
  return true;
}
