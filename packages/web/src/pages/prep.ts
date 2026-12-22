import {recipeLibraryLine,recordValue,translations,supportDetails,word} from './record-display';
import { markContent } from './content-language';
import {renderRecordNotice} from './record-notices';
import {frozenRecipeCut,PREP_LIST_KINDS,PREP_STEP_KINDS,unknownLine,unknownsAt} from './recipe-unknowns';
import { recipeCutText } from './prep-handoff';
/**
 * /prep 备料单（issue #9）：A 版列表为主视图，点配料行进 B 版详情，C 版的时间分组做成筛选 chip。
 * UI 事实源 docs/design/screens-v2.html「备料单」三版；契约见 src/types.ts：render(el, ctx)。
 *
 * 子状态走 hash 第二段（ctx.rest，路由器不解释）：
 *   #/prep                                   列表，日期 = 「今天」（days 里 ≥ 本地今天的第一天；都过去了取最后一天）
 *   #/prep/<date>                            选中日期（第一餐次）
 *   #/prep/<date>/<mealType>                 选中日期 + 餐次（列表）
 *   #/prep/<date>/<mealType>/<ingredientRef> B 版详情
 * timing 筛选不入 hash：模块级状态，切语言 / 切日期时保留。
 *
 * 页面不做任何算术：数量已按份数缩放好；只做单位显示换算（≥ 1000 g → kg、≥ 1000 ml → l，见 formatQty）。
 * 文案：页面私有三语小字典 T（chip 标签、单位、占位、"з відео"…）；乌克兰语动作词只从数据（技法词表）取，
 * 这里没有任何技法词。图片 src 以 http 开头直接用，否则相对 BASE_URL。
 */
import "./prep.css";
import { otherSourceUrl } from "./douyin-work";
import { renderPublishedMeals } from "./published-meals";
import { knowledgeCoverState, type KnowledgeCoverState } from "./knowledge-cover-status";
import type { PublishedAsset } from "../data";
import { hasKitchenQuantity } from "@canteenos/core";

import type {
  AnyDish,
  AnyMenuPlan,
  ImageRef,
  I18nString,
  MealType,
  PrepGroup,
  PrepSheet,
  PrepSheetComponent,
  PrepSheetDay,
  PrepSheetMeal,
  PrepSheetStep,
  Quantity,
  RecipeCut,
  SheetIssue,
  SheetIssueCode,
  Unit,
  TeamMealsProjection,
  ReferenceIssue,
} from "@canteenos/core";
import type { RevisionAsset } from "../api/team-meals";
import { chefOnly } from "./chef-only";
import { append, h, replace } from "../dom";
import { LANG_TAG, pick, type Lang } from "../i18n";
import { displayDate } from "../display-date";
import { hrefOf } from "../router";
import type { PageCtx } from "../types";
import { displayQuantity, formatNumber, kitchenRecipeLabel, localPrepSize, localRecordedAmount, originalAmountText, originalQuantity, quantityParts, recordedAmountText } from "./quantity-text";
export { recordedAmountText };

// ---------------------------------------------------------------------------
// 页面私有文案
// ---------------------------------------------------------------------------

const T = {
  "meal.breakfast": { uk: "Сніданок", zh: "早餐", en: "Breakfast" },
  "meal.lunch": { uk: "Обід", zh: "午餐", en: "Lunch" },
  "meal.dinner": { uk: "Вечеря", zh: "晚餐", en: "Dinner" },
  servings: { uk: "порцій", zh: "份", en: "servings" },

  "nav.dates": { uk: "День", zh: "日期", en: "Day" },
  "nav.meals": { uk: "Прийом їжі", zh: "餐次", en: "Meal" },
  "nav.filter": { uk: "Коли готувати", zh: "备料时机", en: "When to prep" },

  "filter.all": { uk: "Усе", zh: "全部", en: "All" },
  "group.morning": { uk: "Вранці", zh: "早上", en: "Morning" },
  "group.before-service": { uk: "Перед подачею", zh: "出餐前", en: "Before service" },
  "group.day-before": { uk: "Напередодні", zh: "前一天", en: "Day before" },
  "group.at-hand": { uk: "Приправи — під рукою", zh: "调料 · 备在手边", en: "Seasonings — at hand" },

  "photo.none": { uk: "фото ще немає", zh: "还没有照片", en: "no photo yet" },
  "photo.none.long": {
    uk: "Фото ще немає — додати з відео або камери",
    zh: "还没有照片——从视频或相机添加",
    en: "No photo yet — add from video or camera",
  },
  "from.video": { uk: "з відео", zh: "来自视频", en: "from video" },
  "prep.none": { uk: "Спосіб підготовки не вказано", zh: "还没写怎么切", en: "No prep spec yet" },
  "technique.missing": { uk: "Техніку не знайдено", zh: "技法词表里没有", en: "Technique not found" },

  steps: { uk: "Кроки", zh: "步骤", en: "Steps" },
  "steps.related": { uk: "Кроки з цим інгредієнтом", zh: "相关步骤", en: "Steps with this ingredient" },
  "steps.all": { uk: "Усі кроки", zh: "全部步骤", en: "All steps" },
  "steps.none": { uk: "Кроків ще немає", zh: "还没有步骤", en: "No steps yet" },
  "clip.open": { uk: "Відкрити відео на цій секунді", zh: "打开视频到这一秒", en: "Open the video at this second" },

  back: { uk: "Назад до списку", zh: "返回列表", en: "Back to list" },
  "qty.toTaste": { uk: "за смаком", zh: "适量", en: "to taste" },

  "empty.day": { uk: "На цей день нічого готувати", zh: "这天没有备料", en: "Nothing to prep this day" },
  "empty.filter": { uk: "У цей час нічого готувати", zh: "这个时段没有要备的", en: "Nothing to prep at this time" },
  "empty.sheet": { uk: "У цьому плані ще немає днів", zh: "这份计划还没有日期", en: "No days in this plan yet" },
  "notFound.ingredient": { uk: "Інгредієнт не знайдено", zh: "没找到这个配料", en: "Ingredient not found" },

  "issues.sheet": {
    uk: "У даних цього тижня є проблеми: {n}",
    zh: "本周数据有 {n} 处问题",
    en: "Data issues this week: {n}",
  },
  "issue.missing-dish": { uk: "Страву не знайдено", zh: "菜品不存在", en: "Dish not found" },
  "issue.dish-not-active": { uk: "Страва ще не активна", zh: "菜品还没上线", en: "Dish not active yet" },
  "issue.dish-incomplete": { uk: "Страва заповнена не повністю", zh: "菜品资料不全", en: "Dish incomplete" },
  "issue.missing-ingredient": { uk: "Інгредієнт не знайдено", zh: "食材不存在", en: "Ingredient not found" },
  "issue.missing-technique": { uk: "Техніку не знайдено", zh: "技法不存在", en: "Technique not found" },
} as const satisfies Record<string, Record<Lang, string>>;

type Key = keyof typeof T;

function tt(lang: Lang, key: Key, params?: Record<string, string | number>): string {
  let s: string = T[key][lang];
  if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

const MEAL_TYPES: readonly MealType[] = ["breakfast", "lunch", "dinner"];
/** 分节顺序 = core 的 PREP_GROUP_ORDER（前一天 → 早上 → 开餐前 → 备在手边）；本地复制一份，web 只 import type，core 不进产物 */
const GROUP_ORDER = ["day-before", "morning", "before-service", "at-hand"] as const satisfies readonly PrepGroup[];
/** 筛选 chip 顺序照 issue：全部 / 早上 / 出餐前 / 前一天（分节顺序另按 PREP_GROUP_ORDER） */
const FILTERS: ReadonlyArray<PrepGroup | "all"> = ["all", "morning", "before-service", "day-before"];
const ISSUE_CODES: readonly SheetIssueCode[] = ["missing-dish", "dish-not-active", "dish-incomplete", "missing-ingredient", "missing-technique"];

// ---------------------------------------------------------------------------
// 页内状态（timing 筛选不入 hash；切语言 / 切日期时保留）
// ---------------------------------------------------------------------------

let filter: PrepGroup | "all" = "all";

// ---------------------------------------------------------------------------
// 格式化助手（以后统一抽出）
// ---------------------------------------------------------------------------

/** 本地今天，ISO 日期（build.json 的 builtAt 是构建时刻，不是今天） */
function todayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** "2026-10-05" → 本地日期对象（不经 UTC，避免时区漂移一天） */
function parseIsoDate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 日期 chip 文案：星期 + 日（uk「пн, 5 жовт.」/ zh「10月5日周一」/ en「Mon, Oct 5」） */
function formatDay(iso: string, lang: Lang): string {
  const d = parseIsoDate(iso);
  if (!d) return iso;
  try {
    return new Intl.DateTimeFormat(LANG_TAG[lang], { weekday: "short", day: "numeric", month: "short" }).format(d);
  } catch {
    return iso;
  }
}

/**
 * 数量显示（页面唯一的「换算」，只改显示单位，不改数据）：规则在 quantity-text.ts 的 quantityParts
 *   （不足 1000 克写克，到 1000 写千克，毫升 / 升同理；最多两位小数；正数不显示成 0）；
 *   to-taste / 无 value → 只显示「适量 / за смаком / to taste」（word=true，字号小一档）。
 */
function formatQty(qty: Quantity, lang: Lang): { value: string; unit: string; word: boolean } {
  const parts = quantityParts(qty, lang);
  if (!parts) return { value: tt(lang, "qty.toTaste"), unit: "", word: true };
  return { value: parts.value, unit: parts.unit, word: false };
}

/** 秒 → mm:ss（≥ 1 小时时 h:mm:ss） */
function mmss(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = String(s % 60).padStart(2, "0");
  if (m >= 60) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${r}`;
  return `${String(m).padStart(2, "0")}:${r}`;
}

/** 视频 URL 定位到第 start 秒：YouTube 用 t=<s>s 查询参数，bilibili 用 t=<s>，其它平台用 #t=<s>（媒体片段） */
function clipHref(url: string, start: number): string {
  const s = Math.max(0, Math.floor(start));
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, "");
    if (host === "youtube.com" || host === "youtu.be") u.searchParams.set("t", `${s}s`);
    else if (host === "bilibili.com" || host.endsWith(".bilibili.com") || host === "b23.tv") u.searchParams.set("t", String(s));
    else u.hash = `t=${s}`;
    return u.toString();
  } catch {
    return url;
  }
}

/** 图片地址：http(s) 直接用；仓库内相对路径挂在 BASE_URL 下 */
function imgSrc(src: string): string {
  if (/^https?:\/\//i.test(src)) return src;
  return `${import.meta.env.BASE_URL}${src.replace(/^\/+/, "")}`;
}

/** hash：#/prep/<date>/<mealType>/<ingredientRef>，逐段编码（router 的 hrefOf 会把 "/" 编成 %2F，这里保持可读） */
function prepHref(...segs: string[]): string {
  const rest = segs.filter(Boolean).map(encodeURIComponent).join("/");
  return rest ? `${hrefOf("prep")}/${rest}` : hrefOf("prep");
}

function isMealType(s: string): s is MealType {
  return (MEAL_TYPES as readonly string[]).includes(s);
}

function isIssueCode(s: string): s is SheetIssueCode {
  return (ISSUE_CODES as readonly string[]).includes(s);
}

/** 缺 / 空 I18nString 时回退到 id，不留空白 */
function nameOf(s: I18nString | undefined, lang: Lang, fallback: string): string {
  return pick(s, lang) || fallback;
}

// ---------------------------------------------------------------------------
// 子状态解析
// ---------------------------------------------------------------------------

interface Sel {
  day: PrepSheetDay;
  meal: PrepSheetMeal | null;
  /** B 版：ingredientRef（可能在 components 里找不到 → 显示「没找到」） */
  ingredientRef: string | null;
}

function pickDefaultDay(days: readonly PrepSheetDay[]): PrepSheetDay | null {
  if (days.length === 0) return null;
  const today = todayIso();
  const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return sorted.find((d) => d.date >= today) ?? sorted[sorted.length - 1] ?? null;
}

function resolve(sheet: PrepSheet, rest: string): Sel | null {
  const [dateSeg = "", mealSeg = "", ingSeg = ""] = rest.split("/").filter(Boolean);
  const day = sheet.days.find((d) => d.date === dateSeg) ?? pickDefaultDay(sheet.days);
  if (!day) return null;
  const meal = (isMealType(mealSeg) ? day.meals.find((m) => m.mealType === mealSeg) : undefined) ?? day.meals[0] ?? null;
  const ingredientRef = ingSeg && meal ? ingSeg : null;
  return { day, meal, ingredientRef };
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

export async function render(el: HTMLElement, ctx: PageCtx): Promise<void> {
  if (await renderPublishedMeals(el, ctx, "prep", renderFrozenPrep, renderFrozenPrep, selectFrozenMealRows)) return;
  const { lang } = ctx;
  const status = h("p", { class: "muted" }, ctx.t("data.loading"));
  el.append(status);
  if (!ctx.planId) {
    status.textContent = ctx.t("data.notReady");
    return;
  }
  let sheet: PrepSheet;
  try {
    sheet = await ctx.data.loadPrep(ctx.planId);
  } catch {
    status.textContent = ctx.t("data.notReady");
    return;
  }
  status.remove();
  if (!el.isConnected) return;

  const days = [...sheet.days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const sel = resolve({ ...sheet, days }, ctx.rest);
  const root = h("div", { class: "prep" });
  el.append(root);
  root.append(h("p", { class: "muted", role: "status" }, RAW_COPY.legacy[lang]));

  if (sheet.issues.length > 0) {
    root.append(
      h(
        "div",
        { class: "card notice", role: "status" },
        h("span", { class: "chip warn" }, "⚠", h("span", { class: "n" }, String(sheet.issues.length))),
        h("span", {}, tt(lang, "issues.sheet", { n: sheet.issues.length })),
      ),
    );
  }

  if (!sel) {
    root.append(h("div", { class: "card empty" }, tt(lang, "empty.sheet")));
    return;
  }

  if (sel.ingredientRef && sel.meal) {
    renderDetail(root, ctx, sel.day, sel.meal, sel.ingredientRef);
    try {
      window.scrollTo({ top: 0 });
    } catch {
      /* jsdom 等无滚动实现 */
    }
    return;
  }
  renderList(root, ctx, days, sel.day, sel.meal);
}

/**
 * Raw team-meal presentation boundary. C2a can supply its original frozen SavedView;
 * a future published loader must supply its own verified, deeply frozen projection.
 * Neither entry below fetches current information nor claims that the source is published.
 */
export interface FrozenMealSource {
  readonly mode: "real" | "mock";
  readonly projection: TeamMealsProjection;
}
export interface FrozenMealSelection {
  menuPlanRef?: string;
  date?: string;
  mealType?: MealType;
  /** Position in this fixed plan only; never a persistent menu-row ID. */
  mealIndex?: number;
}
export type FrozenImageResult = RevisionAsset | PublishedAsset;
export interface FrozenMealRenderOptions {
  localApp?: boolean;
  /** Mac team reader only. Never use private frames to repair a public asset. */
  preview?: (box: HTMLElement, dish: NonNullable<FrozenMealRow['dish']>) => void;
  /** Compact task hierarchy for the public Prep entry; other recipe consumers keep their layout. */
  layout?: "cooking";
  /** Publication-owned UI choices only; no recipe data is stored here. */
  disclosureState?: Map<string, boolean>;
  ingredientRef?: string;
  timing?: string;
  onShowAllTimings?: () => void;
  recipeHref?: (row: FrozenMealRow) => string;
  onReference?: (kind: "ingredient" | "dish", id: string) => void;
  lang: Lang;
  selection?: FrozenMealSelection;
  asset?: (query: { revision: string; owner: string; pointer: string }) => Promise<FrozenImageResult>;
  /** The owner resolves the ID in its original catalog or branded publication. */
  techniqueAsset?: (techniqueRef: string) => Promise<FrozenImageResult>;
  href?: (kind: "ingredient" | "dish", id: string) => string;
}
export interface FrozenMealRow {
  readonly menuPlanRef: string;
  readonly mealIndex: number;
  readonly meal: AnyMenuPlan["meals"][number];
  readonly dish: AnyDish | undefined;
}

/** The default on this recipe version is distinct from a confirmed instruction for this meal. */
export function recipeCutDescription(cut: RecipeCut, lang: Lang): string {
  return word(lang, "菜谱切法", "Recipe cut", "Нарізання за рецептом") + " · " + recipeCutText(cut, lang);
}

export function recipeCutLine(cut: RecipeCut, lang: Lang): HTMLElement {
  return h("span", { class: "frozen-recipe-cut", "data-recipe-cut": "", "data-cut-stage": cut.stage }, recipeCutDescription(cut, lang));
}

export const recordedTechnique = (lang: Lang) => word(lang, "原有技法", "Recorded technique", "Записана техніка");
export const recordedSize = (lang: Lang) => word(lang, "原有规格", "Recorded size", "Записаний розмір");

/** A frozen source can carry a scaled conversion of an old KB original. Match the exact
 * occurrence, then separate what the kitchen can prepare from what the recipe recorded. */
export function prepAmounts(projection: TeamMealsProjection, row: FrozenMealRow, componentIndex: number,
  component: NonNullable<AnyDish["components"]>[number], lang?: Lang) {
  const { dish, meal, menuPlanRef, mealIndex } = row;
  const source = projection.collection.items.flatMap(item => item.sources.filter(s =>
    (s.ingredientRef ?? item.ingredientRef) === component.ingredientRef &&
    s.menuPlanRef === menuPlanRef && s.mealIndex === mealIndex && s.componentIndex === componentIndex &&
    s.date === meal.date && s.mealType === meal.mealType && s.dishRef === meal.dishRef))[0];
  const kitchen = dish && hasKitchenQuantity(dish, component) ? component.qty : undefined;
  const recordedZh = recordedAmountText(source?.originalAmount ?? ("originalAmount" in component ? component.originalAmount : undefined));
  // ADR-0013 §3: the same words in the page language when this dish's same-version translation matches them.
  const recorded = lang ? localRecordedAmount(projection.localized, row.meal.dishRef, componentIndex, recordedZh, lang) : recordedZh;
  return { kitchen, scaled: kitchen ? source?.scaledQty : undefined, original: originalQuantity(component), recorded, recordedZh };
}

const RAW_COPY = {
  selectedComponents: { zh: "所选材料与调料", en: "Selected ingredients and seasonings", uk: "Вибрані інгредієнти й приправи" },
  imageUnrecorded: { zh: "图片未录", en: "Image not recorded", uk: "Зображення не записано" },
  imageNeedsImage: { zh: "待补图", en: "Image needed", uk: "Потрібно додати зображення" },
  imageRightsPending: { zh: "还没有照片", en: "No photo yet", uk: "Фото ще немає" },
  externalImage: { zh: "外部图片未固定", en: "External image is not pinned to this version", uk: "Зовнішнє зображення не закріплено за цією версією" },
  title: { zh: "原配方与备料资料", en: "Recipes and preparation", uk: "Рецепти й підготовка" },
  issues: { zh: "资料不全的地方", en: "Missing information", uk: "Неповні дані" },
  "missing-plan": { zh: "排菜计划未找到", en: "Meal plan unavailable", uk: "План харчування недоступний" },
  "empty-selection": { zh: "所选餐次没有排菜", en: "No dishes in the selected meal", uk: "У вибраному прийомі їжі немає страв" },
  "missing-dish": { zh: "菜谱未找到", en: "Recipe unavailable", uk: "Рецепт недоступний" },
  "missing-ingredient": { zh: "食材资料未找到", en: "Ingredient information unavailable", uk: "Дані інгредієнта недоступні" },
  "components-unrecorded": { zh: "尚未录入配料", en: "Ingredients not recorded", uk: "Інгредієнти не записано" },
  "dish-not-active": { zh: "菜谱待完善", en: "Recipe needs review", uk: "Рецепт потребує перевірки" },
  "missing-technique": { zh: "技法资料未找到", en: "Technique information unavailable", uk: "Дані техніки недоступні" },
  source: { zh: "资料版本", en: "Source version", uk: "Версія даних" },
  mock: { zh: "模拟资料，未证明真实保存或发布", en: "Simulation; no real save or publication verified", uk: "Симуляція; реальне збереження й публікацію не підтверджено" },
  legacy: { zh: "此页为按份数生成的备料单，可能未显示缺基准份数的菜谱。完整原配方视图暂不可用。", en: "This is a servings-based prep sheet; recipes without a base count may be absent. The full original-recipe view is not available here yet.", uk: "Це лист підготовки за порціями; рецепти без базової кількості можуть бути відсутні. Перегляд повних оригінальних рецептів тут ще недоступний." },
  original: { zh: "原配方用量，未缩放", en: "Original recipe quantities, unscaled", uk: "Кількості оригінального рецепта, без масштабування" },
  quantityMissing: { zh: "用量未录", en: "Quantity not recorded", uk: "Кількість не записано" },
  taste: { zh: "适量", en: "To taste", uk: "За смаком" },
  missing: { zh: "未录", en: "Not recorded", uk: "Не записано" },
  missingRecord: { zh: "资料未找到，原引用保留", en: "Record unavailable; original reference retained", uk: "Дані недоступні; вихідне посилання збережено" },
  planned: { zh: "计划份数", en: "Planned servings", uk: "Заплановані порції" },
  base: { zh: "原配方基准份数", en: "Original recipe servings", uk: "Базові порції рецепта" },
  status: { zh: "记录状态", en: "Recorded status", uk: "Записаний стан" },
  role: { zh: "材料角色", en: "Ingredient role", uk: "Роль інгредієнта" },
  main: { zh: "主料", en: "Main ingredient", uk: "Основний інгредієнт" },
  seasoning: { zh: "调料", en: "Seasoning", uk: "Приправа" },
  package: { zh: "包装规格", en: "Package size", uk: "Розмір пакування" },
  supplier: { zh: "供应商", en: "Supplier", uk: "Постачальник" },
  technique: { zh: "技法", en: "Technique", uk: "Техніка" },
  size: { zh: "切配规格", en: "Prep size", uk: "Розмір підготовки" },
  timing: { zh: "准备时机", en: "Prep timing", uk: "Час підготовки" },
  note: { zh: "原备注", en: "Original note", uk: "Вихідна примітка" },
  components: { zh: "全部已录食材与调料", en: "All recorded ingredients and seasonings", uk: "Усі записані інгредієнти й приправи" },
  steps: { zh: "完整已录步骤", en: "All recorded steps", uk: "Усі записані кроки" },
  imageLoading: { zh: "正在读取同版图片", en: "Loading same-version image", uk: "Завантаження зображення цієї версії" },
  imageMissing: { zh: "同版图片不可用", en: "Same-version image unavailable", uk: "Зображення цієї версії недоступне" },
  license: { zh: "许可", en: "License", uk: "Ліцензія" },
  author: { zh: "作者", en: "Author", uk: "Автор" },
  provenance: { zh: "配方来源", en: "Recipe source", uk: "Джерело рецепта" },
  clip: { zh: "原视频片段", en: "Source video clip", uk: "Фрагмент оригінального відео" },
  empty: { zh: "所选范围没有已录餐食", en: "No recorded meals in this selection", uk: "У цьому виборі немає записаних страв" },
} as const;
type RawKey = keyof typeof RAW_COPY;
const rawText = (lang: Lang, key: RawKey): string => RAW_COPY[key][lang];
const ownRecord = <T>(map: Record<string, T>, id: string): T | undefined => Object.hasOwn(map, id) ? map[id] : undefined;
function deeplyFrozen(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || typeof value !== "object" || seen.has(value)) return true;
  if (!Object.isFrozen(value)) return false;
  seen.add(value);
  return Object.values(value).every(child => deeplyFrozen(child, seen));
}
/** Presentation selection only; core remains the owner of ingredient collection and estimates. */
export function selectFrozenMealRows(source: FrozenMealSource, selection: FrozenMealSelection = {}): readonly FrozenMealRow[] {
  const projection = source.projection;
  if (!/^[0-9a-f]{40}$/.test(projection.sourceRevision)) throw new Error("Invalid source revision");
  if (projection.projectionVersion !== "1" || !["real", "mock"].includes(source.mode)) throw new Error("Unsupported source format");
  if (!deeplyFrozen(projection)) throw new Error("A deeply frozen source projection is required");
  const rows: FrozenMealRow[] = [];
  for (const [menuPlanRef, plan] of Object.entries(projection.menuPlans)) {
    if (selection.menuPlanRef !== undefined && selection.menuPlanRef !== menuPlanRef) continue;
    for (const [mealIndex, meal] of plan.meals.entries()) {
      if (!projection.selection.some(slot => slot.menuPlanRef === menuPlanRef && slot.date === meal.date && slot.mealType === meal.mealType)) continue;
      if (selection.date !== undefined && selection.date !== meal.date) continue;
      if (selection.mealType !== undefined && selection.mealType !== meal.mealType) continue;
      if (selection.mealIndex !== undefined && selection.mealIndex !== mealIndex) continue;
      rows.push(Object.freeze({ menuPlanRef, mealIndex, meal, dish: ownRecord(projection.dishes, meal.dishRef) }));
    }
  }
  return Object.freeze(rows);
}
export function rawQuantityText(qty: Quantity | undefined, lang: Lang): string {
  if (!qty) return rawText(lang, "quantityMissing");
  if (qty.unit === "to-taste") return rawText(lang, "taste");
  return qty.value === undefined ? rawText(lang, "quantityMissing") : displayQuantity(qty, lang);
}
function rawSafeLink(value: string | undefined): string | null {
  if (!value || !/^https?:\/\//i.test(value)) return null;
  try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) ? url.href : null; } catch { return null; }
}
const frozenPrepDisposers = new WeakMap<HTMLElement, () => void>();
export function selectFrozenIssues(issues: readonly ReferenceIssue[], selection: FrozenMealSelection = {}): readonly ReferenceIssue[] {
  return issues.filter(issue => (Object.keys(selection) as Array<keyof FrozenMealSelection>).every(key => selection[key] === undefined || issue[key] === undefined || issue[key] === selection[key]));
}
/** Empty-view copy only; the core's whole-projection coverage stays unchanged. */
export function hasFrozenSourceGap(issues: readonly ReferenceIssue[]): boolean {
  return issues.some(issue => issue.code === "missing-plan" || issue.code === "missing-dish" || issue.code === "components-unrecorded");
}
export function renderFrozenIssues(issues: readonly ReferenceIssue[], lang: Lang, selection: FrozenMealSelection = {}, projection?: TeamMealsProjection): HTMLElement | null {
  const selected = selectFrozenIssues(issues, selection);
  if (!selected.length) return null;
  return h("details", { class: "raw-issues" }, h("summary", {}, `${rawText(lang, "issues")} · ${selected.length}`), ...selected.map(issue => renderRecordNotice(issue, lang, projection)));
}
/** No IO other than the explicitly injected fixed-version asset reader. */
export function renderFrozenPrep(el: HTMLElement, source: FrozenMealSource, options: FrozenMealRenderOptions): () => void {
  const rows = selectFrozenMealRows(source, options.selection);
  frozenPrepDisposers.get(el)?.();
  const { projection } = source, { lang } = options, t = (key: RawKey): string => rawText(lang, key), cooking = options.layout === "cooking";
  let live = true;
  const urls = new Set<string>();
  const dispose = (): void => {
    if (!live) return;
    live = false; observer.disconnect();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    if (frozenPrepDisposers.get(el) === dispose) frozenPrepDisposers.delete(el);
  };
  const observer = new MutationObserver(() => { if (!el.isConnected) dispose(); });
  observer.observe(document.body, { childList: true, subtree: true });
  frozenPrepDisposers.set(el, dispose);
  const root = h("div", { class: cooking ? "prep prep-cooking" : "prep", "data-frozen-prep": "", "data-source-revision": projection.sourceRevision });
  el.replaceChildren(root);
  const fact = (label: string, value: string | number | undefined): HTMLElement => h("p", {}, h("b", {}, `${label}: `), value === undefined ? t("missing") : String(value));
  // ADR-0013 §3: recipe text (notes, cut size) still in Chinese on an English or Ukrainian page is marked.
  const recordFact = (label: string, value: string | undefined): HTMLElement => h("p", {}, h("b", {}, `${label}: `), value === undefined ? t("missing") : markContent(h("span", {}, value), value, lang));
  const names = (name: I18nString | undefined): HTMLElement => translations(name, lang);
  const external = (url: string | undefined, label: string): HTMLElement => {
    const safe = rawSafeLink(url);
    return safe ? h("a", { href: safe, target: "_blank", rel: "noopener noreferrer" }, label) : h("span", {}, label, `: ${t("missing")}`);
  };
  const sourceLink = (url?: string) => options.localApp ? otherSourceUrl(url) : url;
  const reference = (kind: "dish" | "ingredient", id: string, name: string): HTMLElement => {
    const href = options.href?.(kind, id);
    if (!href?.startsWith("#/")) return markContent(h("span", {}, name), name, lang);
    const link = markContent(h("a", { href }, name), name, lang);
    link.addEventListener("click", () => options.onReference?.(kind, id));
    return link;
  };
  const attention = (message: string, kind: "dish" | "ingredient" | "plan", id: string): HTMLElement => {
    const repair = chefOnly(() => h("a", { href: `#/admin/${kind}/${encodeURIComponent(id)}` }, word(lang, "查看／补齐资料", "View / complete information", "Переглянути / доповнити дані")));
    return h("p", { class: "prep-task-note", role: "status" }, message, repair && " ", repair);
  };
  function originalNote(text: string, key: string): HTMLElement {
    const letters=Array.from(text),limit=lang==="zh"?32:80;
    if(letters.length<=limit)return recordFact(t("note"),text);
    const details=h("details",{class:"prep-original-note","data-prep-note":key},h("summary",{},
      h("span",{class:"prep-note-label"},word(lang,"原备注 · 查看全文","Note · Full text","Примітка · Повний текст")),
      markContent(h("span",{class:"prep-note-excerpt"},`${letters.slice(0,Math.floor(limit*2/3)).join("")}…`),text,lang)),markContent(h("p",{class:"prep-note-full"},text),text,lang));
    details.open=options.disclosureState?.get(key)??false;
    details.addEventListener("toggle",()=>{if(live&&el.isConnected&&details.isConnected)options.disclosureState?.set(key,details.open);});
    return details;
  }
  function image(ref: ImageRef | undefined, owner: string, pointer: string, read?: () => Promise<FrozenImageResult>, support?: HTMLElement, missingCover: KnowledgeCoverState = 'not-recorded'): HTMLElement {
    const box = h("figure", {});
    const load = read ?? (options.asset ? () => options.asset!({ revision: projection.sourceRevision, owner, pointer }) : undefined);
    const missingText=missingCover==='needs-image'?t('imageNeedsImage'):missingCover==='rights-pending'?t('imageRightsPending'):missingCover==='external-unpinned'?t('externalImage'):missingCover==='unavailable'?t('imageMissing'):t('imageUnrecorded');
    const state = h("p", { class: "muted", role: "status" }, ref ? t(load ? "imageLoading" : "imageMissing") : missingText);
    box.append(state);
    if (!ref) { box.setAttribute("data-asset-state", missingCover); return box; }
    const caption=h("details", {}, h("summary", {}, word(lang,"图片来源与许可","Image source and license","Джерело зображення й ліцензія")), `${t("license")}: ${ref.license} · ${t("author")}: ${ref.author ?? t("missing")} · `, external(ref.sourceUrl, word(lang,"查看来源","View source","Переглянути джерело")));
    if(support)support.append(h("div",{class:"prep-image-record"},caption));else box.append(h("figcaption", { class: "muted" },caption));
    if (load) {
      void Promise.resolve().then(load).then(result => {
        if (!live || !el.isConnected) return;
        if ("kind" in result && result.kind === "not-recorded") { box.setAttribute("data-asset-state", "not-recorded"); state.textContent = t("imageUnrecorded"); return; }
        if (result.sourceRevision !== projection.sourceRevision) throw new Error("revision_mismatch");
        if ("kind" in result && result.kind === "external-unpinned") { box.setAttribute("data-asset-state", result.kind); state.textContent = t("externalImage"); (support??box).append(external(result.source.src, result.source.src)); return; }
        box.setAttribute("data-asset-state", "available");
        const url = URL.createObjectURL(result.bytes); urls.add(url);
        const img = h("img", { src: url, alt: "", loading: "lazy" });
        img.style.maxWidth = "100%"; img.style.height = "auto";
        img.addEventListener("error", () => {
          img.remove(); URL.revokeObjectURL(url); urls.delete(url);
          if (live) { box.setAttribute("data-asset-state", "unavailable"); state.textContent = t("imageMissing"); }
        });
        state.textContent = ""; box.prepend(img);
      }).catch(() => { if (live && el.isConnected) { box.setAttribute("data-asset-state", "unavailable"); state.textContent = t("imageMissing"); } });
    }
    return box;
  }
  function technique(ref: string | undefined, dishRef?: string, support?: HTMLElement, key="", label=t("technique")): HTMLElement {
    const record = ref ? projection.techniques.find(item => item.id === ref) : undefined;
    const result = h("div", {}, fact(label, record ? pick(record.name, lang) : ref ? t("missingRecord") : undefined));
    if(record)(support??result).append(names(record.name));
    if(record?.note)result.append(cooking?originalNote(pick(record.note,lang),`${key}/technique-note`):fact(t("note"),pick(record.note,lang)));
    if (record?.image) result.append(image(record.image, "", "", options.techniqueAsset ? () => options.techniqueAsset!(record.id) : async () => { throw new Error("technique_asset_unavailable"); },support));
    if (cooking && ref && !record && dishRef) result.append(attention(word(lang,"技法资料未找到，这一步怎么做问师傅。","Technique information is unavailable; ask the chef how to do this step.","Дані техніки недоступні; запитайте кухаря, як виконати цей крок."), "dish", dishRef));
    return result;
  }
  const sourceInfo = chefOnly(() => h("details", { class: "raw-source" }, h("summary", {}, word(lang,"支持用资料版本","Source version for support","Версія даних для підтримки")), h("code", {}, projection.sourceRevision)));
  if (!cooking) append(root, h("h1", {}, t("title")), sourceInfo);
  if (source.mode === "mock") root.append(h("p", { class: "muted", role: "status" }, t("mock")));
  const selectedIssues = selectFrozenIssues(projection.collection.issues, options.selection);
  const issuePanel = renderFrozenIssues(selectedIssues, lang, {}, projection);
  if (issuePanel && !cooking) root.append(issuePanel);
  if (!rows.length) root.append(h("p", { class: "card empty", role: "status" }, t(hasFrozenSourceGap(selectedIssues) ? "missingRecord" : "empty")));
  const timedComponents = rows.flatMap(row => (row.dish?.components ?? []) as Array<NonNullable<AnyDish['components']>[number]>);
  const matching = timedComponents.filter(component => (!options.ingredientRef || component.ingredientRef === options.ingredientRef) && (!options.timing || options.timing === "all" || component.prep?.timing === options.timing));
  if (options.timing && options.timing !== "all") {
      const unknown = timedComponents.filter(component => !component.prep?.timing).length;
      const hint = h("div", {class:"prep-filter-result", role:"status"});
      if (!matching.length) hint.append(h("p", {}, word(lang,"这个时机没有已录的准备任务。","No preparation tasks recorded for this time.","На цей час не записано завдань підготовки.")));
      if (unknown) hint.append(h("p", {}, `${unknown} ${word(lang,"项准备时机未录，点「查看全部」能看到。","items have no preparation time; view all to see them.","позицій без часу підготовки; перегляньте всі, щоб їх побачити.")}`));
      if (options.onShowAllTimings && (!matching.length || unknown)) {const button=h("button",{type:"button",class:"chip"},word(lang,"查看全部","View all","Переглянути всі"));button.addEventListener("click",()=>{if(live)options.onShowAllTimings?.();});hint.append(button);}
      if (!matching.length || unknown) { hint.append(h("p", {}, word(lang,"下方保留完整做法，不受时机筛选影响。","The full method below is not filtered by preparation time.","Повний спосіб приготування нижче не фільтрується за часом."))); root.append(hint); }
    }
  for (const row of rows) {
    const { meal, dish, menuPlanRef, mealIndex } = row;
    const rowKey=JSON.stringify([menuPlanRef,mealIndex,meal.date,meal.mealType]);
    const section = h("section", { class: "card", "data-recipe-plan": menuPlanRef, "data-recipe-meal-index": mealIndex });
    const context = h("p", { class: "s" }, `${displayDate(meal.date, lang, { weekday: true })} · ${tt(lang, `meal.${meal.mealType}`)}${meal.serviceWindow ? ` · ${meal.serviceWindow}` : ""}`);
    section.append(h("div", { class: "dish-head" }, h("div", {}, h(cooking ? "h1" : "h2", { class: "n" }, reference("dish", meal.dishRef, dish ? pick(dish.name, lang) : t("missingRecord"))), cooking ? null : context)));
    if (!cooking) section.append(fact(t("planned"), meal.plannedServings));
    root.append(section);
    if (!dish) { section.append(cooking ? attention(word(lang,"菜谱未找到，备料和做法可能漏项。","Recipe unavailable; preparation and steps may be incomplete.","Рецепт недоступний; підготовка й кроки можуть бути неповними."), "dish", meal.dishRef) : h("div", { role: "status" }, t("missingRecord"), supportDetails(lang,meal.dishRef))); continue; }
    const owner = `data/dishes/${meal.dishRef}.json`;
    const recipeRecord = h("details", { class: "prep-recipe-record" }, h("summary", {}, word(lang,"配方资料与来源","Recipe record and source","Дані й джерело рецепта")));
    if (cooking) recipeRecord.append(context, fact(t("planned"), meal.plannedServings));
    const cover = image(dish.image, owner, "/image", undefined, undefined, knowledgeCoverState(dish));
    (cooking ? recipeRecord : section).append(names(dish.name), fact(t("base"), dish.baseServings), fact(t("status"), recordValue(dish.status, lang)), h("p", {}, pick(dish.description, lang)), cover);
    if (!dish.image) options.preview?.(cover, dish);
    section.append(h("h3", { class: "section-label" }, cooking && options.ingredientRef ? t("selectedComponents") : t("components")), h("p", { class: "muted prep-quantity-basis" }, t("original")));
    if (cooking && dish.baseServings === undefined) recipeRecord.append(attention(word(lang,"配方基准份数未录，暂不能按计划份数换算；本次用多少问师傅。","Recipe servings are not recorded; quantities cannot be scaled to the plan. Ask the chef how much this meal needs.","Базові порції рецепта не записано; кількості не можна перерахувати за планом. Запитайте кухаря, скільки потрібно."), "dish", meal.dishRef));
    if (cooking && meal.plannedServings === undefined) recipeRecord.append(attention(word(lang,"计划份数未录，无法确认本次用量；此页仍为原配方用量。","Planned servings are not recorded; this meal’s amounts cannot be confirmed. This page shows original quantities.","Порції в плані не записано; потрібну кількість не можна підтвердити. На цій сторінці наведено вихідні кількості."), "plan", menuPlanRef));
    if (cooking && dish.status !== "active") section.append(attention(word(lang,"菜谱还没写完整，材料或做法可能缺项。","The recipe is not finished; ingredients or steps may be missing.","Рецепт ще не дописано; інгредієнтів або кроків може бракувати."), "dish", meal.dishRef));
    if (!dish.components?.length) section.append(cooking ? attention(word(lang,"尚未录入配料，备料清单可能不完整。","Ingredients are not recorded; preparation may be incomplete.","Інгредієнти не записано; підготовка може бути неповною."), "dish", meal.dishRef) : h("p", { class: "muted", role: "status" }, t("missing")));
    if (options.ingredientRef && !dish.components?.some(component => component.ingredientRef === options.ingredientRef)) section.append(h("div", { role: "status" }, t("missingRecord"), supportDetails(lang,options.ingredientRef)));
    for (const [componentIndex, component] of (dish.components ?? []).entries()) {
      if (options.ingredientRef && component.ingredientRef !== options.ingredientRef) continue;
      if (options.timing && options.timing !== "all" && component.prep?.timing !== options.timing) continue;
      const ingredient = ownRecord(projection.ingredients, component.ingredientRef), prep = component.prep;
      const { kitchen, scaled, original, recorded } = prepAmounts(projection, row, componentIndex, component, lang);
      const originalLabel = word(lang, "原方", "Original", "Оригінал");
      const numericOriginal = original?.value !== undefined && (!kitchen || "originalQty" in component);
      const originalText = numericOriginal ? originalAmountText(recorded, original, lang) : recorded;
      let quantityText = originalText ?? rawQuantityText(original, lang);
      if (kitchen && !originalText && !original) {
        quantityText = `${kitchenRecipeLabel(lang)}: ${rawQuantityText(kitchen, lang)}`;
      } else if (scaled || numericOriginal || (!kitchen && original?.unit === "to-taste")) {
        quantityText = `${originalLabel}: ${quantityText}`;
      }
      if (scaled) quantityText = `${word(lang,"本次","This meal","Цей прийом")}: ${rawQuantityText(scaled, lang)} · ${quantityText}`;
      const label = h("h4", {}, reference("ingredient", component.ingredientRef, ingredient ? pick(ingredient.name, lang) : t("missingRecord"))), quantity = markContent(h("p", { class: "num", "data-original-quantity": "" }, quantityText), quantityText, lang);
      const card = h("section", { class: "card", "data-component-index": componentIndex });
      const ingredientRecord = h("details", { class: "prep-ingredient-record" }, h("summary", {}, word(lang,"材料与采购资料","Ingredient and purchase record","Дані інгредієнта й закупівлі")));
      if (cooking) { card.append(h("div", { class: "prep-ingredient-heading" }, label, quantity)); ingredientRecord.append(names(ingredient?.name), fact(t("role"), ingredient?.role ? t(ingredient.role) : undefined)); }
      else card.append(label, names(ingredient?.name), quantity, fact(t("role"), ingredient?.role ? t(ingredient.role) : undefined));
      const recipeCut = frozenRecipeCut(component);
      if (recipeCut) card.append(recipeCutLine(recipeCut, lang));
      if('originalPreparation' in component&&component.originalPreparation){const words=pick(component.originalPreparation,lang);card.append(h('p',{'data-original-preparation':''},`${word(lang,'原方预处理','Original preparation','Підготовка')}: `,markContent(h('span',{},words),words,lang)));}
      if (ingredient?.image) (cooking ? ingredientRecord : card).append(image(ingredient.image, `data/ingredients/${component.ingredientRef}.json`, "/image"));
      if (!ingredient) card.append(cooking ? attention(word(lang,"食材资料未找到。","Ingredient information is unavailable.","Дані інгредієнта недоступні."), "ingredient", component.ingredientRef) : h("p", { role: "status" }, t("missingRecord")),supportDetails(lang,component.ingredientRef));
      const amountAsked = cooking && kitchen?.value === undefined && (kitchen ?? original)?.unit !== "to-taste";
      if (amountAsked) card.append(attention(numericOriginal
        ? word(lang,"原方用量仅供参考，本次用多少问师傅。","The original amount is for reference only. Ask the chef how much this meal needs.","Вихідну кількість наведено для довідки. Запитайте кухаря, скільки потрібно для цього прийому їжі.")
        : recorded
        ? word(lang,"原方用量已记录，暂不能自动换算或按份数计算；本次用多少问师傅。","The original amount is recorded as text and cannot yet be converted or scaled to servings automatically. Ask the chef how much this meal needs.","Вихідну кількість записано текстом; її поки не можна автоматично перерахувати чи масштабувати за порціями. Запитайте кухаря, скільки потрібно.")
        : word(lang,"用量未录，无法确定这项备料量，问师傅。","Quantity is not recorded; the preparation amount is unknown. Ask the chef.","Кількість не записано; потрібний обсяг підготовки невідомий. Запитайте кухаря."), "dish", meal.dishRef));
      // Not said in the video (D3 §4.3): as on the prep list, minus the amount when the card already asks about it above.
      // The card shows no 「还没写怎么切」, so a missing size is said here. No repair link: such dishes are fixed in the KB.
      const unsaid = cooking ? unknownLine(unknownsAt(dish, { component: componentIndex }, PREP_LIST_KINDS, amountAsked ? ["amount"] : []), lang) : "";
      if (unsaid) card.append(h("p", { class: "prep-task-note", role: "status", "data-unknowns": "component" }, unsaid));
      const purchase = h("details", {class:"prep-purchase-details"},h("summary", {},word(lang,"采购资料","Purchase information","Закупівельні дані")),fact(t("package"), ingredient?.purchase ? `${ingredient.purchase.packSize} ${ingredient.purchase.packUnit}` : undefined), fact(t("supplier"), ingredient?.purchase?.supplier));
      (cooking ? ingredientRecord : card).append(purchase);
      if (prep) {
        if (!recipeCut || prep.techniqueRef) (cooking && !prep.techniqueRef ? ingredientRecord : card).append(
          technique(prep.techniqueRef, meal.dishRef, cooking ? ingredientRecord : undefined, `${rowKey}/components/${componentIndex}`, recipeCut ? recordedTechnique(lang) : t("technique")));
        if (!recipeCut || prep.size) (cooking && !prep.size ? ingredientRecord : card).append(
          recordFact(recipeCut ? recordedSize(lang) : t("size"), localPrepSize(projection.localized, meal.dishRef, componentIndex, prep.size, lang)));
        (cooking && !prep.timing ? ingredientRecord : card).append(fact(t("timing"), recordValue(prep.timing, lang)));
        (cooking && !prep.note ? ingredientRecord : card).append(cooking&&prep.note?originalNote(pick(prep.note,lang),`${rowKey}/components/${componentIndex}/prep-note`):recordFact(t("note"), prep.note ? pick(prep.note, lang) : undefined));
        (cooking && !prep.image ? ingredientRecord : card).append(image(prep.image, owner, `/components/${componentIndex}/prep/image`,undefined,cooking?ingredientRecord:undefined));
      }
      if (cooking) card.append(ingredientRecord);
      section.append(card);
    }
    section.append(h("h3", { class: "section-label" }, t("steps")));
    if (!dish.steps?.length) section.append(cooking ? attention(word(lang,"做法尚未录入，无法按记录完成制作。","Method not recorded; the recipe cannot be followed from this record.","Спосіб приготування не записано; за цим записом неможливо приготувати страву."), "dish", meal.dishRef) : h("p", { class: "muted", role: "status" }, t("missing")));
    for (const [stepIndex, step] of (dish.steps ?? []).entries()) {
      const body = h("div", { class: "tx" }, markContent(h("p", {}, pick(step.text, lang)), pick(step.text, lang), lang));
      // On a step the prep page says only how far ahead, cut size and anything else (D3 §4.3, sign-off B3).
      const unsaid = cooking ? unknownLine(unknownsAt(dish, { step: stepIndex }, PREP_STEP_KINDS), lang) : "";
      if (unsaid) body.append(h("p", { class: "prep-task-note", role: "status", "data-unknowns": "step" }, unsaid));
      const stepRecord = h("details", { class: "prep-step-record" }, h("summary", {}, word(lang,"步骤资料","Step record","Дані кроку")), names(step.text));
      if (!cooking) body.append(names(step.text));
      (cooking && !step.techniqueRef ? stepRecord : body).append(technique(step.techniqueRef, meal.dishRef,cooking?stepRecord:undefined,`${rowKey}/steps/${stepIndex}`));
      (cooking && !step.image ? stepRecord : body).append(image(step.image, owner, `/steps/${stepIndex}/image`,undefined,cooking?stepRecord:undefined));
      if (step.clip) {
        const url = sourceLink(step.clip.videoUrl);
        body.append(h("p", {}, `${t("clip")}: ${step.clip.start}s–${step.clip.end}s`,
          url ? h("span", {}, " · ", external(url, word(lang,"查看原视频","View original video","Переглянути вихідне відео"))) : null));
      }
      if (cooking) body.append(stepRecord);
      section.append(h("section", { class: "step", "data-step-index": stepIndex }, h("span", { class: "k" }, String(stepIndex + 1)), body));
    }
    (cooking ? recipeRecord : section).append(fact(t("provenance"), recordValue(dish.provenance?.source, lang)));
    if(dish.provenance?.source==='knowledge'){
      append(cooking ? recipeRecord : section,recipeLibraryLine(lang,dish.provenance.recipeVersion));
      const provenance=dish.provenance;
      append(cooking ? recipeRecord : section,chefOnly(()=>h('a',{href:`#/admin/knowledge/${provenance.recipeId}/revisions/${provenance.recipeVersion}`},word(lang,'打开固定菜谱版本','Open frozen recipe version','Відкрити версію рецепта'))));
    }
    const url = dish.provenance && 'videoUrl' in dish.provenance && sourceLink(dish.provenance.videoUrl);
    if (url) (cooking ? recipeRecord : section).append(external(url, word(lang,"查看配方来源","View recipe source","Переглянути джерело рецепта")));
    if (cooking) section.append(recipeRecord);
  }
  if (cooking) { if (issuePanel) { if (!rows.length) issuePanel.setAttribute("open", ""); root.append(issuePanel); } append(root, sourceInfo); }
  return dispose;
}

// ---------- 顶部 chip 行 ----------

function mealLabel(meal: PrepSheetMeal, lang: Lang): HTMLElement[] {
  return [h("span", {}, tt(lang, `meal.${meal.mealType}`)), h("span", { class: "n" }, ` · ${formatNumber(meal.servings, lang, 0)}`)];
}

function dateTabs(days: readonly PrepSheetDay[], current: PrepSheetDay, lang: Lang): HTMLElement {
  const nav = h("nav", { class: "tabs dates", "aria-label": tt(lang, "nav.dates") });
  for (const d of days) {
    const on = d.date === current.date;
    nav.append(
      h(
        "a",
        { class: on ? "chip solid" : "chip", href: prepHref(d.date), "aria-current": on ? "date" : null, "data-date": d.date },
        h("time", { datetime: d.date }, formatDay(d.date, lang)),
      ),
    );
  }
  return nav;
}

function mealTabs(day: PrepSheetDay, current: PrepSheetMeal | null, lang: Lang): HTMLElement {
  const nav = h("nav", { class: "tabs meals", "aria-label": tt(lang, "nav.meals") });
  for (const m of day.meals) {
    const on = current !== null && m.mealType === current.mealType;
    nav.append(
      h(
        "a",
        { class: on ? "chip accent" : "chip", href: prepHref(day.date, m.mealType), "aria-current": on ? "true" : null, "data-meal": m.mealType },
        ...mealLabel(m, lang),
      ),
    );
  }
  return nav;
}

// ---------- A：列表 ----------

function renderList(root: HTMLElement, ctx: PageCtx, days: readonly PrepSheetDay[], day: PrepSheetDay, meal: PrepSheetMeal | null): void {
  const { lang } = ctx;
  root.append(dateTabs(days, day, lang));
  if (day.meals.length === 0 || !meal) {
    root.append(h("div", { class: "card empty" }, tt(lang, "empty.day")));
    return;
  }
  root.append(mealTabs(day, meal, lang));
  root.append(dishHead(meal, lang));

  if (meal.issue) {
    root.append(issueCard(meal.issue, lang));
    return;
  }

  // 时机筛选 chip（页内状态）
  const counts = new Map<PrepGroup, number>();
  for (const c of meal.components) counts.set(c.group, (counts.get(c.group) ?? 0) + 1);
  const filters = h("div", { class: "tabs filters", role: "group", "aria-label": tt(lang, "nav.filter") });
  const list = h("div", { class: "list" });
  const buttons: HTMLButtonElement[] = [];
  for (const f of FILTERS) {
    const b = h(
      "button",
      { type: "button", class: "chip", "aria-pressed": f === filter ? "true" : "false", "data-filter": f },
      f === "all" ? tt(lang, "filter.all") : tt(lang, `group.${f}`),
      f === "all" ? null : h("span", { class: "cnt" }, ` · ${formatNumber(counts.get(f) ?? 0, lang, 0)}`),
    );
    b.addEventListener("click", () => {
      filter = f;
      for (const x of buttons) x.setAttribute("aria-pressed", x.dataset["filter"] === f ? "true" : "false");
      fillList(list, meal, day, lang);
    });
    buttons.push(b);
    filters.append(b);
  }
  root.append(filters, list);
  fillList(list, meal, day, lang);

  // 步骤（设计稿 A 版底部）
  root.append(...stepsSection(meal.steps, lang, tt(lang, "steps")));
}

function dishHead(meal: PrepSheetMeal, lang: Lang): HTMLElement {
  const name = nameOf(meal.dish.name, lang, meal.dishRef);
  const img = meal.dish.image
    ? h("img", { src: imgSrc(meal.dish.image.src), alt: "" })
    : h("div", { class: "thumb ph", "aria-hidden": "true" }, tt(lang, "photo.none"));
  return h(
    "div",
    { class: "card" },
    h(
      "div",
      { class: "dish-head" },
      img,
      h(
        "div",
        {},
        h("h2", { class: "n" }, name),
        h("div", { class: "s" }, h("span", { class: "num" }, formatNumber(meal.servings, lang, 0)), ` ${tt(lang, "servings")}`),
      ),
    ),
  );
}

function issueCard(issue: SheetIssue, lang: Lang): HTMLElement {
  const label = isIssueCode(issue.code) ? tt(lang, `issue.${issue.code}`) : issue.code;
  return h(
    "div",
    { class: "card issue", role: "status" },
    h("span", { class: "chip warn" }, "⚠ ", label),
    h("p", { class: "muted" }, issue.message),
  );
}

/** 按 filter 重填列表：主料按 PREP_GROUP_ORDER 分节；调料（at-hand）始终显示在末尾，不受筛选影响 */
function fillList(list: HTMLElement, meal: PrepSheetMeal, day: PrepSheetDay, lang: Lang): void {
  const nodes: Node[] = [];
  let shown = 0;
  for (const g of GROUP_ORDER) {
    if (g === "at-hand") continue;
    if (filter !== "all" && filter !== g) continue;
    const items = meal.components.filter((c) => c.group === g);
    if (items.length === 0) continue;
    shown += items.length;
    nodes.push(
      h("div", { class: "section-label" }, tt(lang, `group.${g}`), ` · ${formatNumber(items.length, lang, 0)}`),
      h("div", { class: "card", "data-group": g }, ...items.map((c) => row(c, day, meal, lang, false))),
    );
  }
  if (shown === 0) {
    nodes.push(h("div", { class: "card empty" }, tt(lang, filter === "all" ? "empty.day" : "empty.filter")));
  }
  const seasonings = meal.components.filter((c) => c.group === "at-hand");
  if (seasonings.length > 0) {
    nodes.push(
      h("div", { class: "section-label" }, tt(lang, "group.at-hand")),
      h("div", { class: "card", "data-group": "at-hand" }, ...seasonings.map((c) => row(c, day, meal, lang, true))),
    );
  }
  replace(list, ...nodes);
}

function qtyBlock(qty: Quantity, lang: Lang): HTMLElement {
  const q = formatQty(qty, lang);
  return h(
    "div",
    { class: "qty" },
    h("div", { class: q.word ? "v num word" : "v num" }, q.value),
    q.unit ? h("div", { class: "u" }, q.unit) : null,
  );
}

function techLine(c: PrepSheetComponent, lang: Lang): string {
  if (!c.prep) return "";
  const tech = c.prep.techniqueMissing ? `${tt(lang, "technique.missing")}: ${c.prep.techniqueRef}` : nameOf(c.prep.technique.name, lang, c.prep.techniqueRef);
  return c.prep.size ? `${tech}, ${c.prep.size}` : tech;
}

function row(c: PrepSheetComponent, day: PrepSheetDay, meal: PrepSheetMeal, lang: Lang, small: boolean): HTMLElement {
  const name = nameOf(c.name, lang, c.ingredientRef);
  const body = h("div", { class: "body" }, h("div", { class: "name" }, name));
  if (!small) {
    const tech = techLine(c, lang);
    if (tech) append(body, h("div", { class: "tech" }, tech));
    else append(body, h("div", { class: "tech none" }, tt(lang, "prep.none")));
    const note = pick(c.prep?.note, lang);
    if (note) append(body, markContent(h("div", { class: "note" }, note), note, lang));
  }
  const img = c.prep?.image ?? c.image;
  const thumb = small
    ? null
    : img
      ? h("img", { class: "thumb", src: imgSrc(img.src), alt: "", loading: "lazy" })
      : h("div", { class: "thumb ph" }, tt(lang, "photo.none"));
  return h(
    "a",
    { class: small ? "li small" : "li", href: prepHref(day.date, meal.mealType, c.ingredientRef), "data-ingredient": c.ingredientRef },
    thumb,
    body,
    qtyBlock(c.qty, lang),
  );
}

// ---------- 步骤 ----------

function clipNode(clip: NonNullable<PrepSheetStep["clip"]>, lang: Lang, placement: "step" | "photo"): HTMLElement {
  const photo = placement === "photo";
  const text = photo ? `${tt(lang, "from.video")} ${mmss(clip.start)}` : `${mmss(clip.start)}–${mmss(clip.end)}`;
  const attrs = { class: photo ? "src" : "clip" };
  const url = import.meta.env?.VITE_LOCAL_MODE === "1" ? otherSourceUrl(clip.videoUrl) : rawSafeLink(clip.videoUrl);
  if (!url) return h("span", attrs, text);
  return h("a", { ...attrs, href: clipHref(url, clip.start), target: "_blank", rel: "noopener noreferrer",
    referrerpolicy: "no-referrer", title: tt(lang, "clip.open") }, text);
}

function stepsSection(steps: readonly PrepSheetStep[], lang: Lang, label: string): HTMLElement[] {
  if (steps.length === 0) return [h("div", { class: "section-label" }, label), h("div", { class: "card empty" }, tt(lang, "steps.none"))];
  const card = h("div", { class: "card steps" });
  for (const s of steps) {
    const tx = h("div", { class: "tx" }, h("span", {}, pick(s.text, lang)));
    if (s.clip) append(tx, h("div", {}, clipNode(s.clip, lang, "step")));
    card.append(h("div", { class: "step" }, h("div", { class: "k" }, String(s.n)), tx));
  }
  return [h("div", { class: "section-label" }, `${label} · ${formatNumber(steps.length, lang, 0)}`), card];
}

/**
 * 与该配料相关的步骤（数据里没有配料 ↔ 步骤的显式关联，这里是启发式）：
 *   - 步骤技法 = 该配料的备料技法；或
 *   - 步骤文本（任一语言）含配料名（任一语言）：整名，或名字里 ≥ 3 字母的词（≥ 5 字母只取前 5 字母做词干，
 *     兼容乌语 / 英语的词形变化：томат→томати、цибул→цибулею、egg→eggs）。
 */
const LANGS3 = ["uk", "zh", "en"] as const;

function nameKeys(name: I18nString): string[] {
  const keys = new Set<string>();
  for (const l of LANGS3) {
    const whole = (name[l] ?? "").trim().toLowerCase();
    if (whole.length >= 2) keys.add(whole);
    for (const w of whole.split(/[\s,.;:()]+/)) {
      if (w.length >= 5) keys.add(w.slice(0, 5));
      else if (w.length >= 3) keys.add(w);
    }
  }
  return [...keys];
}

function relatedSteps(c: PrepSheetComponent, steps: readonly PrepSheetStep[]): PrepSheetStep[] {
  const keys = nameKeys(c.name);
  return steps.filter((s) => {
    if (c.prep && s.techniqueRef && s.techniqueRef === c.prep.techniqueRef) return true;
    const texts = LANGS3.map((l) => (s.text[l] ?? "").toLowerCase());
    return keys.some((k) => texts.some((t) => t.includes(k)));
  });
}

// ---------- B：详情 ----------

function renderDetail(root: HTMLElement, ctx: PageCtx, day: PrepSheetDay, meal: PrepSheetMeal, ingredientRef: string): void {
  const { lang } = ctx;
  const listHref = prepHref(day.date, meal.mealType);
  root.append(h("a", { class: "back", href: listHref }, tt(lang, "back")));
  root.append(
    h(
      "nav",
      { class: "tabs" },
      h("a", { class: "chip solid", href: prepHref(day.date) }, h("time", { datetime: day.date }, formatDay(day.date, lang))),
      h("a", { class: "chip accent", href: listHref }, h("span", {}, nameOf(meal.dish.name, lang, meal.dishRef)), h("span", { class: "n" }, ` · ${formatNumber(meal.servings, lang, 0)}`)),
    ),
  );

  const c = meal.components.find((x) => x.ingredientRef === ingredientRef);
  if (!c) {
    root.append(h("div", { class: "card empty" }, `${tt(lang, "notFound.ingredient")}: ${ingredientRef}`));
    return;
  }

  const related = relatedSteps(c, meal.steps);
  const firstClip = related.find((s) => s.clip)?.clip;
  const q = formatQty(c.qty, lang);
  const img = c.prep?.image ?? c.image;

  const card = h("div", { class: "card pc" });
  if (img) {
    const media = h("div", { class: "media" }, h("img", { src: imgSrc(img.src), alt: "" }), h("div", { class: "ov" }));
    if (firstClip) media.append(clipNode(firstClip, lang, "photo"));
    media.append(h("div", { class: "qv num" }, q.value, q.unit ? h("small", {}, q.unit) : null));
    card.append(media);
  } else {
    card.append(
      h(
        "div",
        { class: "ph" },
        h("b", { class: "num" }, q.value, q.unit ? " " : null, q.unit ? h("span", {}, q.unit) : null),
        h("span", {}, tt(lang, "photo.none.long")),
      ),
    );
  }

  const cap = h("div", { class: "cap" }, h("h2", { class: "name" }, nameOf(c.name, lang, c.ingredientRef)));
  if (c.prep) {
    const tech = h("div", { class: "tech" });
    if (c.prep.techniqueMissing) tech.append(h("span", { class: "chip warn" }, `${tt(lang, "technique.missing")}: ${c.prep.techniqueRef}`));
    else tech.append(h("span", { class: "chip accent" }, nameOf(c.prep.technique.name, lang, c.prep.techniqueRef)));
    if (c.prep.size) tech.append(h("span", { class: "chip" }, c.prep.size));
    tech.append(h("span", { class: "chip ghost" }, tt(lang, `group.${c.group}`)));
    cap.append(tech);
    const note = pick(c.prep.note, lang);
    if (note) cap.append(markContent(h("div", { class: "note" }, note), note, lang));
  } else if (!c.isSeasoning) {
    cap.append(h("div", { class: "tech" }, h("span", { class: "chip ghost" }, tt(lang, "prep.none"))));
  } else {
    cap.append(h("div", { class: "tech" }, h("span", { class: "chip ghost" }, tt(lang, "group.at-hand"))));
  }
  card.append(cap);
  root.append(card);

  // 该配料相关步骤；没有相关的就给全部步骤（不留空）
  if (related.length > 0) root.append(...stepsSection(related, lang, tt(lang, "steps.related")));
  else root.append(...stepsSection(meal.steps, lang, tt(lang, "steps.all")));
}
