/**
 * 备料页「要准备的」清单（D0 合同「四条线第一批」第 1 条）。
 * 只读已发布资料：不补数、不缩放。「已备」勾只存在本机 localStorage，只存编号、这一餐要备的用量和日期，不存菜名或配方文字。
 */
import type { I18nString, PrepAction, Quantity, TeamMealsProjection } from '@canteenos/core';
import { h } from '../dom';
import { LANG_TAG, pick, type Lang } from '../i18n';
import { prepAmounts, rawQuantityText, recipeCutDescription, recipeCutLine, recordedSize, recordedTechnique, type FrozenMealRow } from './prep';
import { hasTrailingEquivalent, kitchenRecipeLabel, localPrepSize } from './quantity-text';
import { markContent, untranslated } from './content-language';
import { word } from './record-display';
import { PREP_LIST_KINDS, PREP_LIST_SEASONING_KINDS, frozenRecipeCut, prepAheadLine, prepAheadOf, servingsUnrecordedLine, unknownLine, unknownsAt, type PageHint } from './recipe-unknowns';

/** The store name changes with the key format; v1 keys had no amount segment and cannot be told from the new ones. */
export const PREP_DONE_KEY = 'canteenos.prep.done.v2';
const LEGACY_DONE_KEYS = ['canteenos.prep.done.v1'] as const;
const KEEP_DAYS = 7;
const SECTIONS = ['day-before', 'morning', 'before-service', 'unset', 'seasoning'] as const;
type Section = typeof SECTIONS[number];
type Shape = 'roll-cut' | 'cubes' | 'shreds' | 'slices' | 'minced' | 'strips';

const sectionName: Record<Section, readonly [string, string, string]> = {
  'day-before': ['前一天', 'The day before', 'Напередодні'],
  morning: ['当天早上', 'On the morning of the meal', 'Вранці в день подачі'],
  'before-service': ['出餐前', 'Before service', 'Перед подачею'],
  unset: ['时机未录', 'Timing not recorded', 'Час не записано'],
  seasoning: ['调料 · 备在手边', 'Seasonings · keep at hand', 'Приправи · під рукою'],
};

/**
 * The six common cuts get a drawing. Git word-list techniques are known by id; techniques frozen from the
 * recipe library carry their own ids (kbt-…), so a cut technique with the same Chinese name gets the same drawing.
 */
const SHAPE_BY_ID: Record<string, Shape> = { 'roll-cut-chunks': 'roll-cut', 'small-cubes': 'cubes', 'fine-shreds': 'shreds', 'thin-slices': 'slices', minced: 'minced', strips: 'strips' };
const SHAPE_BY_NAME: Record<string, Shape> = { 滚刀块: 'roll-cut', 丁: 'cubes', 细丝: 'shreds', 薄片: 'slices', 末: 'minced', 条: 'strips' };
const SHAPE_BY_ACTION: Partial<Record<PrepAction, Shape>> = {
  'roll-cut': 'roll-cut', dice: 'cubes', 'small-dice': 'cubes', 'peel-dice': 'cubes',
  shred: 'shreds', 'fine-shred': 'shreds', 'peel-shred': 'shreds', 'along-grain': 'shreds',
  slice: 'slices', 'thin-slice': 'slices', 'peel-slice': 'slices', 'against-grain': 'slices',
  mince: 'minced', strips: 'strips',
};
export function cutShape(technique: { id: string; kind?: string; name?: I18nString } | undefined): Shape | undefined {
  if (!technique) return undefined;
  if (Object.hasOwn(SHAPE_BY_ID, technique.id)) return SHAPE_BY_ID[technique.id];
  const zh = technique.name?.zh?.trim();
  return technique.kind === 'cut' && zh && Object.hasOwn(SHAPE_BY_NAME, zh) ? SHAPE_BY_NAME[zh] : undefined;
}
/** Line drawings in a 40×40 box; the stroke colour comes from prep.css. */
const SHAPE_PATHS: Record<Shape, string> = {
  'roll-cut': 'M6 26 L16 12 L26 22 L16 34 Z M20 30 L30 16 L36 24 L28 34 Z',
  cubes: 'M8 14 h9 v9 h-9 Z M21 14 h9 v9 h-9 Z M14 26 h9 v9 h-9 Z',
  shreds: 'M6 12 L34 12 M6 17 L34 17 M6 22 L34 22 M6 27 L34 27 M6 32 L34 32',
  slices: 'M8 28 L30 8 M12 32 L34 12 M16 36 L36 18',
  minced: 'M10 12 h3 v3 h-3 Z M22 10 h3 v3 h-3 Z M30 18 h3 v3 h-3 Z M14 24 h3 v3 h-3 Z M26 28 h3 v3 h-3 Z M8 33 h3 v3 h-3 Z',
  strips: 'M6 10 H34 V16 H6 Z M6 20 H34 V26 H6 Z M6 30 H34 V36 H6 Z',
};
function drawing(shape: Shape): HTMLElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', SHAPE_PATHS[shape]); path.setAttribute('fill', 'none');
  path.setAttribute('stroke-width', '2'); path.setAttribute('stroke-linejoin', 'round'); path.setAttribute('stroke-linecap', 'round');
  svg.appendChild(path);
  const box = h('span', { class: 'prep-list-shape', 'aria-hidden': 'true', 'data-cut-shape': shape });
  box.appendChild(svg);
  return box;
}

// ---- 已备勾：只在本机 ----
let memoryDone: Record<string, string> = {};
/**
 * This page's ticks and unticks that have not reached storage yet (a date, or null for an untick). They sit on top of
 * whatever is stored, so storage is still read in between (another tab's marks show), and the next write that succeeds
 * carries both; it never replaces what is stored with this page's copy alone.
 */
const unsaved = new Map<string, string | null>();
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const cutoffOf = (now: Date) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS));
const fresh = (marks: Record<string, string>, now: Date) => { const cutoff = cutoffOf(now); return Object.fromEntries(Object.entries(marks).filter(([, day]) => day >= cutoff)); };
/** Even reading the `localStorage` property can throw (SecurityError when storage is blocked); then there is no storage. */
function storageOf(): Storage | undefined {
  try { return globalThis.localStorage ?? undefined; } catch { return undefined; }
}
/**
 * What is stored, with this page's unsaved changes on top. Marks older than seven days are neither shown nor kept.
 * Without usable storage the marks live in memory only.
 */
function readDone(now: Date): Record<string, string> {
  const storage = storageOf();
  if (storage) {
    try {
      const raw = storage.getItem(PREP_DONE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      const clean: Record<string, string> = {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) clean[k] = v;
      memoryDone = clean;
      for (const legacy of LEGACY_DONE_KEYS) storage.removeItem(legacy); // old-format marks are not carried over; drop them rather than keep them until they expire
    } catch { /* storage unavailable or unreadable: keep the in-memory copy */ }
  }
  for (const [key, day] of unsaved) { if (day === null) delete memoryDone[key]; else memoryDone[key] = day; }
  memoryDone = fresh(memoryDone, now);
  return { ...memoryDone };
}
/** `next` is what `readDone` just returned with one mark changed; `key` and `day` say which, so only that change waits if the write fails. */
function writeDone(next: Record<string, string>, now: Date, key: string, day: string | null): void {
  memoryDone = fresh(next, now);
  unsaved.set(key, day);
  const storage = storageOf();
  if (storage) try { storage.setItem(PREP_DONE_KEY, JSON.stringify(memoryDone)); unsaved.clear(); } catch { /* quota or blocked: this page keeps its own changes until a write succeeds */ }
}
/** Only kitchen demand belongs in a tick key. A reference-only original has no demand. */
const demandOf = (qty: Quantity | undefined): string => qty ? (qty.value !== undefined ? `${qty.value} ${qty.unit}` : qty.unit) : '';

/** Helper ticks use the existing retention policy, but a separate, task-specific key. */
export function helperCheck(key:string,label:string,change:()=>void) {
  const check=h('input',{type:'checkbox','aria-label':label,'data-helper-check':''});
  check.checked=!!readDone(new Date())[key];
  check.addEventListener('change',()=>{
    const now=new Date(),next=readDone(now);
    if(check.checked)next[key]=dayOf(now);else delete next[key];
    writeDone(next,now,key,next[key]??null);
    change();
  });
  return check;
}

export interface PrepListOptions {
  lang: Lang;
  projection: TeamMealsProjection;
  rows: readonly FrozenMealRow[];
  planId: string;
  timing: string;
  ingredientHref: (ingredientRef: string) => string;
  onOpen?: (mealIndex: number) => void;
  /** Tests only; the page reads the clock when a box is ticked. */
  now?: () => Date;
}

interface Item { key: string; section: Section; node: HTMLElement; done: boolean }

export function renderPrepList(o: PrepListOptions): HTMLElement {
  const { lang, projection } = o, clock = o.now ?? (() => new Date());
  const partner: Lang = lang === 'zh' ? 'uk' : 'zh';
  const w = (zh: string, en: string, uk: string) => word(lang, zh, en, uk);
  // Partner-language text only: no fallback chain, and nothing when it repeats the main text.
  const other = (name: I18nString | undefined, main: string): string | undefined => {
    const text = name?.[partner]?.trim();
    return text && text !== main ? text : undefined;
  };
  const partnerLine = (text: string | undefined) => text ? h('p', { class: 'prep-list-sub', lang: LANG_TAG[partner] }, text) : null;
  const done = readDone(clock());
  const items: Item[] = [];
  const notices: HTMLElement[] = [];
  // ADR-0012 §11 / D3 §4.2: one line per dish that has something to do ahead, then one line for unrecorded servings.
  const ahead: HTMLElement[] = [], noServings: string[] = [], listed = new Set<string>();
  const root = h('section', { class: 'prep-list', 'data-prep-list': '' });
  const count = h('span', { class: 'prep-list-count', 'data-prep-count': '' });
  root.append(h('div', { class: 'prep-list-head' },
    h('h2', {}, w('要准备的', 'What to prepare', 'Що підготувати')),
    h('p', { class: 'muted' }, w('怎么切、切多少', 'how to cut and how much', 'як нарізати і скільки')), count));
  const shown = () => items.filter(i => i.section === 'seasoning' || o.timing === 'all' || i.section === o.timing);
  // The size joins the cut name the way the cut name's own language writes it.
  const sizeSep = (l: Lang) => l === 'zh' ? '，' : ', ';

  const occurrences = new Map<string, number>();
  for (const row of o.rows) {
    const dish = row.dish;
    // Which time this dish appears in the meal: stable when other dishes are added or removed around it.
    const occurrence = occurrences.get(row.meal.dishRef) ?? 0;
    occurrences.set(row.meal.dishRef, occurrence + 1);
    if (!dish) { notices.push(h('p', { class: 'prep-list-notice', role: 'status' }, w('有一道菜的菜谱未找到 · 问师傅', 'A recipe for one dish is missing · ask the chef', 'Рецепт однієї страви не знайдено · спитайте шефа'))); continue; }
    const dishMain = pick(dish.name, lang) || w('菜谱未找到', 'Recipe missing', 'Рецепт не знайдено');
    if (!dish.components?.length) { notices.push(h('p', { class: 'prep-list-notice', role: 'status' }, `${dishMain}：${w('尚未录入配料 · 问师傅', 'ingredients not recorded · ask the chef', 'інгредієнти не записано · спитайте шефа')}`)); continue; }
    const dishOther = other(dish.name, dishMain);
    if (!listed.has(row.meal.dishRef)) {
      listed.add(row.meal.dishRef);
      const line = prepAheadLine(dishMain, prepAheadOf(dish), lang);
      if (line) ahead.push(h('p', { class: 'prep-list-notice', role: 'status', 'data-unknowns': 'prep-ahead' }, line));
      if (dish.baseServings === undefined) noServings.push(dishMain);
    }
    for (const [componentIndex, component] of dish.components.entries()) {
      const ingredient = Object.hasOwn(projection.ingredients, component.ingredientRef) ? projection.ingredients[component.ingredientRef] : undefined;
      const prep = component.prep;
      // A recipe-library dish keeps the role on its row; a shared standard ingredient record has none.
      const role = ('role' in component && component.role) || ingredient?.role;
      const timing = prep?.timing;
      const section: Section = role === 'seasoning' ? 'seasoning' : timing === 'day-before' || timing === 'morning' || timing === 'before-service' ? timing : 'unset';
      const { kitchen, scaled, original: qty, recorded, recordedZh } = prepAmounts(projection, row, componentIndex, component, lang);
      // Ids, positions and the amount to prepare; never names or recipe text. The dish id is a fixed recipe version, so a
      // republished plan with another dish or version does not inherit this mark; the same version republished for other
      // servings changes the amount, so 500 g ready does not pass for 1 kg ready. Languages do not change the key.
      const key = [o.planId, row.meal.date, row.meal.mealType, row.meal.dishRef, occurrence, componentIndex, component.ingredientRef, demandOf(scaled ?? kitchen)].join('|');
      const technique = prep?.techniqueRef ? projection.techniques.find(t => t.id === prep.techniqueRef) : undefined;
      const main = ingredient ? pick(ingredient.name, lang) || w('食材名称未录', 'Ingredient name not recorded', 'Назву інгредієнта не записано') : w('食材资料未找到', 'Ingredient information unavailable', 'Дані інгредієнта недоступні');
      const forText = lang === 'uk' ? `Страва: ${dishMain}` : `${w('用于', 'For', '')} ${dishMain}`;
      const check = h('input', { type: 'checkbox', 'data-prep-done': key, 'aria-label': `${w('已备', 'Ready', 'Готово')}: ${main} · ${forText}` }) as HTMLInputElement;
      check.checked = Boolean(done[key]);
      const item: Item = { key, section, node: undefined as unknown as HTMLElement, done: check.checked };
      const name = markContent(h('a', { class: 'prep-list-name', href: o.ingredientHref(component.ingredientRef), 'data-ingredient-link': component.ingredientRef }, main), main, lang);
      const mark = () => name.setAttribute('class', `prep-list-name${item.done ? ' done' : ''}${untranslated(main, lang) ? ' content-untranslated' : ''}`);
      mark();
      name.addEventListener('click', () => o.onOpen?.(row.mealIndex));
      check.addEventListener('change', () => {
        const now = clock(), next = readDone(now), day = check.checked ? dayOf(now) : null;
        if (day) next[key] = day; else delete next[key];
        writeDone(next, now, key, day);
        item.done = check.checked; mark();
        paintCount();
      });

      // How to cut: technique and size, or plain words when nothing is recorded; the recorded size and
      // original preparation stay visible either way.
      // ADR-0013 §3: the size in the page language when the same-version translation matches the recorded words.
      const sizeIn = (l: Lang) => localPrepSize(projection.localized, row.meal.dishRef, componentIndex, prep?.size, l);
      const size = sizeIn(lang);
      const withSize = (text: string, l: Lang) => { const shown = sizeIn(l); return shown ? `${text}${sizeSep(l)}${shown}` : text; };
      const originalPrep = 'originalPreparation' in component && component.originalPreparation ? pick(component.originalPreparation, lang) : '';
      const cut: (HTMLElement | null)[] = [];
      const recipeCut = frozenRecipeCut(component);
      if (recipeCut) {
        const shape = SHAPE_BY_ACTION[recipeCut.action];
        cut.push(h('p', { class: 'prep-list-cut' }, shape ? drawing(shape) : null, recipeCutLine(recipeCut, lang)),
          partnerLine(recipeCutDescription(recipeCut, partner)));
      }
      if (technique) {
        // A previous technique can differ from the recipe default. Only illustrate the current cut.
        const shape = recipeCut ? undefined : cutShape(technique), cutMain = pick(technique.name, lang);
        cut.push(h('p', { class: recipeCut ? 'prep-list-note' : 'prep-list-cut' }, shape ? drawing(shape) : null,
          recipeCut ? `${recordedTechnique(lang)}: ` : null, cutMain,
          size ? sizeSep(lang) : null, size ? markContent(h('span', { 'data-prep-size': '' }, size), size, lang) : null));
        const cutOther = other(technique.name, cutMain);
        if (cutOther) cut.push(partnerLine(withSize(recipeCut ? `${recordedTechnique(partner)}: ${cutOther}` : cutOther, partner)));
      } else {
        // Seasonings are kept at hand with a rough amount: with no cut recorded there is nothing to ask the chef.
        if (prep?.techniqueRef || (!recipeCut && section !== 'seasoning')) cut.push(h('p', { class: 'prep-list-cut missing' }, prep?.techniqueRef ? w('技法资料未找到', 'Technique information unavailable', 'Дані техніки недоступні') : w('还没写怎么切 · 问师傅', 'No cut written yet · ask the chef', 'Як нарізати — ще не записано · спитайте шефа')));
        if (size) cut.push(h('p', { class: 'prep-list-note' }, `${recipeCut ? recordedSize(lang) : w('大小', 'Size', 'Розмір')}: `, markContent(h('span', { 'data-prep-size': '' }, size), size, lang)));
      }
      if (originalPrep) cut.push(h('p', { class: 'prep-list-note' }, `${w('原方', 'Original', 'За рецептом')}: `, markContent(h('span', {}, originalPrep), originalPrep, lang)));
      const note = prep?.note ? pick(prep.note, lang) : '';

      // How much: this meal's scaled amount; otherwise the original recipe amount, marked as such. The recorded words
      // of the recipe stay beside either, unless they only say the amount shown in another language's words ("500 g"
      // recorded beside 500 g). Beside a scaled amount they are left out only when they equal both the recipe's own
      // quantity and the scaled one: the recipe's 500 g beside this meal's 1 kg is another amount, and words that differ
      // from the recipe's quantity ("1 kg" recorded for 500 g) are a difference for a person to judge, even when they
      // happen to read like this meal's amount. Either way they stay, marked as the original's.
      const squash = (text: string) => text.replace(/\s+/g, '');
      const sameAmount = (own: Quantity | undefined, text: string | undefined) => !!text && (['zh', 'en', 'uk'] as const).some(code => squash(rawQuantityText(own, code)).toLowerCase() === squash(text).toLowerCase());
      const otherWording = (own: Quantity | undefined): string | undefined =>
        recorded && !sameAmount(own, recorded) && !sameAmount(own, recordedZh) ? recorded : undefined;
      let amount: string, original = false, wording: string | undefined, wordingOfOriginal = false, unrecorded = false;
      if (scaled && scaled.unit !== 'to-taste') { amount = rawQuantityText(scaled, lang); wording = otherWording(qty ?? kitchen) ?? otherWording(scaled); wordingOfOriginal = true; }
      else if ((scaled ?? qty)?.unit === 'to-taste') { amount = rawQuantityText({ unit: 'to-taste' }, lang); original = !kitchen; wording = otherWording({ unit: 'to-taste' }); }
      else if (qty?.value !== undefined) {
        amount = rawQuantityText(qty, lang); original = true; wording = otherWording(qty);
        if (wording && hasTrailingEquivalent(wording, amount)) { amount = wording; wording = undefined; }
      }
      else if (recorded) { amount = recorded; original = true; }
      else if (kitchen?.value !== undefined) { amount = rawQuantityText(kitchen, lang); wording = kitchenRecipeLabel(lang); }
      else { amount = rawQuantityText(qty, lang); unrecorded = true; }
      const quantity = h('span', { class: 'prep-list-qty' }, markContent(h('b', { class: 'num' }, amount), amount, lang),
        original ? h('small', { class: 'muted' }, w('原方', 'original', 'за рецептом')) : null,
        wording ? markContent(h('small', { class: 'muted prep-list-wording' }, wordingOfOriginal ? `${w('原方', 'original', 'за рецептом')}: ${wording}` : wording), wording, lang) : null);

      // Not said in the video: this row's cut size, amount, net or gross weight and which kind; seasonings only which kind.
      // 「还没写怎么切」 and 「用量未录」 above already ask the chef, so they are not said twice (D3 §4.1).
      const hints: PageHint[] = [];
      if (!recipeCut && !technique && !prep?.techniqueRef && section !== 'seasoning') hints.push('cut');
      if (unrecorded) hints.push('amount');
      const unsaid = unknownLine(unknownsAt(dish, { component: componentIndex }, section === 'seasoning' ? PREP_LIST_SEASONING_KINDS : PREP_LIST_KINDS, hints), lang);

      const node = h('li', { class: 'prep-list-item', 'data-prep-item': key },
        h('label', { class: 'prep-list-check' }, check),
        h('div', { class: 'prep-list-body' },
          h('div', { class: 'prep-list-top' }, name, quantity),
          partnerLine(ingredient ? other(ingredient.name, main) : undefined),
          ...cut,
          unsaid ? h('p', { class: 'prep-list-note', 'data-unknowns': 'component' }, unsaid) : null,
          note ? markContent(h('p', { class: 'prep-list-note', 'data-prep-note': '' }, note), note, lang) : null,
          markContent(h('p', { class: 'prep-list-for' }, forText), dishMain, lang),
          partnerLine(dishOther)));
      item.node = node; items.push(item);
    }
  }

  const paintCount = () => {
    const visible = shown(), ready = visible.filter(i => i.done).length;
    count.textContent = items.length ? w(`已备 ${ready} / ${visible.length}`, `${ready} of ${visible.length} ready`, `Готово ${ready} з ${visible.length}`) : '';
  };
  const servings = servingsUnrecordedLine(noServings, lang);
  root.append(...notices, ...ahead, ...(servings ? [h('p', { class: 'prep-list-notice', role: 'status', 'data-unknowns': 'servings' }, servings)] : []));
  if (!items.length) {
    if (!notices.length) root.append(h('p', { class: 'muted', role: 'status' }, w('这一餐还没有要准备的材料', 'Nothing to prepare is recorded for this meal', 'Для цього прийому їжі ще не записано, що підготувати')));
    paintCount();
    return root;
  }
  const visible = new Set(shown());
  const hidden = o.timing === 'all' ? 0 : items.filter(i => i.section === 'unset' && !visible.has(i)).length;
  if (hidden) root.append(h('p', { class: 'muted prep-list-hidden', role: 'status' }, w(`另有 ${hidden} 项没写准备时机，选「全部时机」可以看到`, `${hidden} more without a preparation time: choose “All preparation times” to see them`, `Ще без часу підготовки: ${hidden}. Виберіть «Усі терміни підготовки», щоб їх побачити`)));
  for (const section of SECTIONS) {
    const inSection = items.filter(i => i.section === section && visible.has(i));
    if (!inSection.length) continue;
    const [zh, en, uk] = sectionName[section];
    root.append(h('section', { class: 'prep-list-section', 'data-prep-section': section },
      h('h3', { class: 'section-label' }, w(zh, en, uk)), h('ul', {}, ...inSection.map(i => i.node))));
  }
  paintCount();
  return root;
}
