/**
 * 实做记录（ADR-0013 §5）：师傅确认「那一次做过」的菜，按稳定身份累计次数并导出明细。
 *
 * 这里只有纯函数：不读 Git / 网络 / 时间，由调用方提供确认时读到的菜谱、计划和时钟。
 * 存储形状见 schemas/cooking-log.schema.json，增量合同见 docs/modules/cooking-log.md。
 *  - 一格 = 本地日期 + 餐次 + 菜谱稳定身份；没有记录的格就是「未确认」，不另存默认值。
 *  - 按目标状态写：已是目标状态就不再改，所以同一次的重复点击、重试、刷新都不会多记。
 *  - 确认记下当时这一餐的各个固定引用和计划提交；撤销把状态写成 undone，记录和原确认依据都保留，
 *    次数随时由记录重算。
 *  - 备料勾选、排菜、采购、发布都不经过这里，也不会生成记录。
 */
import { isoWeekOf, mondayOfIsoWeek } from './import/parse-plan-text.js';
import type { CookingLog, CookingRecord, CookingRef, CookingStatus, I18nString, MealType } from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[a-z][a-z0-9-]*$/;
const RECIPE_KEY = /^recipe:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const DISH_KEY = /^dish:([a-z][a-z0-9-]*)$/;
/** 固定版本的知识库菜：kb-<recipeId 去横线>-v<版本>。 */
const FIXED_DISH_REF = /^kb-([0-9a-f]{32})-v([1-9][0-9]*)$/;
const SHA = /^[0-9a-f]{40}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
const MEALS: readonly MealType[] = ['breakfast', 'lunch', 'dinner'];
const LOG_KEYS: readonly string[] = ['cookingLogVersion', 'planId', 'records'];
const RECORD_KEYS: readonly string[] = ['date', 'mealType', 'recipeKey', 'refs', 'planRevision', 'status', 'updatedAt', 'revision'];
const REF_KEYS: readonly string[] = ['dishRef', 'recipeVersion'];

/** 计划里的一格：日期 + 餐次 + 稳定身份。 */
export interface CookingSlot { date: string; mealType: MealType; recipeKey: string }
/**
 * 一次确认所依据的事实：这一格、这一餐里指向同一道菜的各个固定引用（同餐重复行、同一菜谱的几个版本，
 * 各留一个）、当时读到的计划提交。
 */
export interface CookingChange extends CookingSlot { refs: CookingRef[]; planRevision: string }
export interface CookingRank { recipeKey: string; count: number }
/**
 * 导出的一行：一条记录加上它所属的计划和当时可读到的菜名（三语，读不到为 null）。
 * 菜名只用于给人看，次数和核算都不依赖它。
 */
export interface CookingExportRecord extends CookingRecord { planId: string; name: I18nString | null }
export interface CookingExport {
  format: 'canteenos-cooking-log';
  version: 1;
  generatedAt: string;
  commit: string;
  records: CookingExportRecord[];
  leaderboard: CookingRank[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

/** 该日期 UTC 正午的时间戳；不存在或写法不规范的日期（2026-02-30、2026-13-01）为 null。 */
function utcNoon(iso: unknown): number | null {
  if (typeof iso !== 'string') return null;
  const match = ISO_DATE.exec(iso);
  if (!match) return null;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === iso ? at : null;
}

function uuidOfHex(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 菜谱的稳定身份。知识库菜按 recipeId 计，同一菜谱的新版本仍是同一道菜；
 * 缺身份的旧菜用独立的 dish:<dishRef>，不会和别的菜合并。读不到菜或身份字段坏了返回 null，
 * 调用方不能据此写入。
 */
export function recipeKeyOf(dish: { provenance?: unknown } | null | undefined, dishRef: string): string | null {
  if (!isRecord(dish)) return null;
  const provenance = dish.provenance;
  if (isRecord(provenance)) {
    if (provenance.source !== 'knowledge') return ID.test(dishRef) ? `dish:${dishRef}` : null;
    return typeof provenance.recipeId === 'string' && UUID.test(provenance.recipeId) ? `recipe:${provenance.recipeId}` : null;
  }
  return ID.test(dishRef) ? `dish:${dishRef}` : null;
}

/** 确认时的菜谱版本；旧菜和读不到的菜为 null。 */
export function recipeVersionOf(dish: { provenance?: unknown } | null | undefined): number | null {
  const provenance = dish?.provenance;
  if (!isRecord(provenance) || provenance.source !== 'knowledge') return null;
  return isPositiveInteger(provenance.recipeVersion) ? provenance.recipeVersion : null;
}

export function emptyCookingLog(planId: string): CookingLog {
  return { cookingLogVersion: '1', planId, records: [] };
}

function sameSlot(a: CookingSlot, b: CookingSlot): boolean {
  return a.date === b.date && a.mealType === b.mealType && a.recipeKey === b.recipeKey;
}

/** 记录的存储顺序：日期、餐次、稳定身份。数组顺序是数据的一部分，规范化后不再变化。 */
function compareRecords(a: CookingRecord, b: CookingRecord): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1
    : MEALS.indexOf(a.mealType) - MEALS.indexOf(b.mealType)
    || (a.recipeKey < b.recipeKey ? -1 : a.recipeKey > b.recipeKey ? 1 : 0);
}

/** 同一格只留修订最高的一条，再按存储顺序排好。不改传入的记录对象。 */
export function normalizeCookingLog(log: CookingLog): CookingLog {
  const newest = new Map<string, CookingRecord>();
  for (const record of log.records) {
    const key = JSON.stringify([record.date, record.mealType, record.recipeKey]);
    const seen = newest.get(key);
    if (!seen || record.revision > seen.revision || (record.revision === seen.revision && record.updatedAt > seen.updatedAt)) newest.set(key, record);
  }
  return { cookingLogVersion: '1', planId: log.planId, records: [...newest.values()].sort(compareRecords) };
}

/**
 * 把一格写成目标状态。已是目标状态时原样返回（changed=false），所以连点、重试、重放都不会
 * 改时间或修订。其余情况修订加一、时间换成 now：
 *  - 确认（done）记下这一次的依据：这一餐当时的各个固定引用和计划提交；
 *  - 撤销（undone）只改状态、时间和修订，依据仍是原来那次确认的——菜后来换了版本、菜单后来改过，都不改写。
 * 撤销一个从没确认过的格也是原样返回（record 为 null）：没有记录就是未确认，不必为它留一条。
 */
export function applyCookingState(log: CookingLog, change: CookingChange, status: CookingStatus, now: string): { log: CookingLog; changed: boolean; record: CookingRecord | null } {
  if (status !== 'done' && status !== 'undone') throw new RangeError(`unknown cooking status: ${String(status)}`);
  const index = log.records.findIndex((record) => sameSlot(record, change));
  const current = index === -1 ? undefined : log.records[index];
  if (current === undefined && status === 'undone') return { log, changed: false, record: null };
  if (current?.status === status) return { log, changed: false, record: current };
  const record: CookingRecord = current === undefined || status === 'done'
    ? {
      date: change.date, mealType: change.mealType, recipeKey: change.recipeKey,
      refs: change.refs.map((ref) => ({ dishRef: ref.dishRef, recipeVersion: ref.recipeVersion })),
      planRevision: change.planRevision, status, updatedAt: now, revision: (current?.revision ?? 0) + 1,
    }
    : { ...current, status, updatedAt: now, revision: current.revision + 1 };
  const records = current ? log.records.map((item, at) => (at === index ? record : item)) : [...log.records, record];
  return { log: normalizeCookingLog({ ...log, records }), changed: true, record };
}

/**
 * 这份记录里所有已确认的格都撤销之后的记录：它是这份记录以后最大的时候。每一条都走真实的撤销——
 * done 换成 undone、修订加一、时间换成 now。接受一次确认之前拿它量大小：量得下，之后任何一次撤销都不过上限。
 */
export function cookingLogAllUndone(log: CookingLog, now: string): CookingLog {
  let all = log;
  for (const record of log.records) {
    if (record.status === 'done') all = applyCookingState(all, record, 'undone', now).log;
  }
  return all;
}

/** 这一格的记录；没确认过就是 undefined（未确认）。 */
export function cookingRecordOf(source: CookingLog | readonly CookingRecord[], slot: CookingSlot): CookingRecord | undefined {
  const records: readonly CookingRecord[] = 'records' in source ? source.records : source;
  return records.find((record) => sameSlot(record, slot));
}

/** 次数榜：只数 done，跨计划累计；次数降序，同次数按稳定标识排序。应用内只显示这个次数。 */
export function cookingLeaderboard(records: readonly CookingRecord[]): CookingRank[] {
  const counts = new Map<string, number>();
  for (const record of records) if (record.status === 'done') counts.set(record.recipeKey, (counts.get(record.recipeKey) ?? 0) + 1);
  return [...counts].map(([recipeKey, count]) => ({ recipeKey, count }))
    .sort((a, b) => b.count - a.count || (a.recipeKey < b.recipeKey ? -1 : a.recipeKey > b.recipeKey ? 1 : 0));
}

/**
 * 记录自检，补上 JSON Schema 表达不了的三件事：字段之间的身份一致、同一格不重复、
 * 规范写法。返回第一处问题的位置（JSON Pointer），合法为 null。
 * 不核对菜谱文件是否存在：那是写入端点对着真实菜谱做的事。
 */
export function cookingLogError(value: unknown): string | null {
  if (!isRecord(value)) return '';
  if (Object.keys(value).some((key) => !LOG_KEYS.includes(key))) return '';
  if (value.cookingLogVersion !== '1') return '/cookingLogVersion';
  if (typeof value.planId !== 'string' || !ID.test(value.planId)) return '/planId';
  if (!Array.isArray(value.records)) return '/records';
  const seen = new Set<string>();
  for (const [index, raw] of value.records.entries()) {
    const at = `/records/${index}`;
    if (!isRecord(raw) || Object.keys(raw).some((key) => !RECORD_KEYS.includes(key))) return at;
    const record = raw as Record<string, CookingRecord[keyof CookingRecord]>;
    if (utcNoon(record.date) === null) return `${at}/date`;
    if (!MEALS.includes(record.mealType as MealType)) return `${at}/mealType`;
    const recipe = typeof record.recipeKey === 'string' ? RECIPE_KEY.exec(record.recipeKey) : null;
    const legacy = typeof record.recipeKey === 'string' ? DISH_KEY.exec(record.recipeKey) : null;
    if (!recipe && !legacy) return `${at}/recipeKey`;
    if (!Array.isArray(record.refs) || record.refs.length === 0) return `${at}/refs`;
    // 旧菜的身份就是它自己：只有它这一个引用。
    if (legacy && record.refs.length !== 1) return `${at}/refs`;
    if (typeof record.planRevision !== 'string' || !SHA.test(record.planRevision)) return `${at}/planRevision`;
    if (record.status !== 'done' && record.status !== 'undone') return `${at}/status`;
    if (typeof record.updatedAt !== 'string' || !INSTANT.test(record.updatedAt)) return `${at}/updatedAt`;
    if (!isPositiveInteger(record.revision)) return `${at}/revision`;
    const files = new Set<string>();
    for (const [refIndex, rawRef] of record.refs.entries()) {
      const where = `${at}/refs/${refIndex}`;
      if (!isRecord(rawRef) || Object.keys(rawRef).some((key) => !REF_KEYS.includes(key))) return where;
      const ref = rawRef as Record<string, CookingRef[keyof CookingRef]>;
      if (typeof ref.dishRef !== 'string' || !ID.test(ref.dishRef)) return `${where}/dishRef`;
      // 同一个菜谱文件在这一餐出现几次（份数不同）只是一个固定引用。
      if (files.has(ref.dishRef)) return where;
      files.add(ref.dishRef);
      if (ref.recipeVersion !== null && !isPositiveInteger(ref.recipeVersion)) return `${where}/recipeVersion`;
      if (legacy) {
        // 旧菜的身份就是它自己：只有它这一个引用，不能带版本，也不能指向别的文件。
        if (ref.dishRef !== legacy[1]) return `${where}/dishRef`;
        if (ref.recipeVersion !== null) return `${where}/recipeVersion`;
      } else {
        // 知识库菜一定有版本；文件名是固定版本写法时，还必须和身份、版本对得上。
        if (!isPositiveInteger(ref.recipeVersion)) return `${where}/recipeVersion`;
        const fixed = FIXED_DISH_REF.exec(ref.dishRef);
        if (fixed && uuidOfHex(fixed[1]!) !== recipe![1]) return `${where}/dishRef`;
        if (fixed && Number(fixed[2]) !== ref.recipeVersion) return `${where}/recipeVersion`;
      }
    }
    const slot = JSON.stringify([record.date, record.mealType, record.recipeKey]);
    if (seen.has(slot)) return at;
    seen.add(slot);
  }
  return null;
}

// ---- 周 ----

export function shiftIsoDate(iso: string, days: number): string | null {
  const at = utcNoon(iso);
  return at === null || !Number.isInteger(days) ? null : new Date(at + days * DAY_MS).toISOString().slice(0, 10);
}

/** 这个日期所在 ISO 周（周一起始）的周一；日期无效为 null。 */
export function cookingWeekStart(iso: string): string | null {
  const week = typeof iso === 'string' ? isoWeekOf(iso) : null;
  return week ? mondayOfIsoWeek(week.year, week.week) : null;
}

/** 从周一起始的七天；传入的不是周一或日期无效则为 null。 */
export function cookingWeekDays(monday: string): string[] | null {
  if (cookingWeekStart(monday) !== monday) return null;
  const days: string[] = [];
  for (let offset = 0; offset < 7; offset++) days.push(shiftIsoDate(monday, offset)!);
  return days;
}

/** 这些日期覆盖到的周（每个周一个周一日期），排序去重；坏日期跳过。 */
export function cookingWeeksOf(dates: Iterable<string>): string[] {
  const mondays = new Set<string>();
  for (const date of dates) {
    const monday = cookingWeekStart(date);
    if (monday) mondays.add(monday);
  }
  return [...mondays].sort();
}

// ---- 导出 ----

export const COOKING_CSV_COLUMNS = ['planId', 'date', 'mealType', 'recipeKey', 'refs', 'planRevision', 'status', 'updatedAt', 'revision', 'name'] as const;
export const COOKING_CSV_HEADER = COOKING_CSV_COLUMNS.join(',');

/** CSV 一格放不下三语：菜名按应用的回退链取中文，缺中文依次取英文、乌克兰文。 */
export function cookingExportName(name: I18nString | null | undefined): string {
  return name?.zh ?? name?.en ?? name?.uk ?? '';
}

/** 一格的各个固定引用放进一个 CSV 单元格：`文件 id@版本`，分号隔开；旧菜没有版本，只有文件 id。 */
export function cookingRefsCell(refs: readonly CookingRef[]): string {
  return refs.map((ref) => (ref.recipeVersion === null ? ref.dishRef : `${ref.dishRef}@${ref.recipeVersion}`)).join(';');
}

/** 只留三语本身，菜名对象上的其他键不跟着进导出。 */
function pickName(name: unknown): I18nString | null {
  if (!name || typeof name !== 'object') return null;
  const { zh, en, uk } = name as Record<string, unknown>;
  const picked: I18nString = {
    ...(typeof zh === 'string' ? { zh } : {}), ...(typeof en === 'string' ? { en } : {}), ...(typeof uk === 'string' ? { uk } : {}),
  };
  return zh !== undefined || en !== undefined || uk !== undefined ? picked : null;
}

/**
 * 表格软件会把开头的 = + - @ 或控制字符当公式：这样的值前面加一个单引号，其余原样。
 * 开头是不是控制字符按原值判断，不先裁掉空白——先裁的话「制表符 + 普通文字」会被当成普通文字放过去。
 * 以空白开头、随后是 = + - @ 的也加：表格软件读入时可能先去掉那几个空白。
 */
const FORMULA_LEAD = /^[=+\-@\t\r\n]|^[ \t\r\n]*[=+\-@]/;

/** 一个 CSV 单元格：先防公式注入，再按 RFC 4180 给含逗号、引号、制表、换行的值加引号。 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  const guarded = FORMULA_LEAD.test(text) ? `'${text}` : text;
  return /[",\r\n\t]/.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

/** 逐次明细的 CSV：UTF-8 BOM（表格软件按 UTF-8 读中文）、固定表头、CRLF 换行。一格一行，和 JSON 的记录一一对应。 */
export function cookingCsv(rows: readonly CookingExportRecord[]): string {
  const cell = (row: CookingExportRecord, column: typeof COOKING_CSV_COLUMNS[number]): string | number =>
    column === 'name' ? cookingExportName(row.name) : column === 'refs' ? cookingRefsCell(row.refs) : row[column];
  const lines = rows.map((row) => COOKING_CSV_COLUMNS.map((column) => csvCell(cell(row, column))).join(','));
  return `\uFEFF${[COOKING_CSV_HEADER, ...lines].join('\r\n')}\r\n`;
}

/**
 * 逐次明细与次数榜。只带稳定标识、日期、餐次、当时的各个固定引用和计划提交、状态和菜名；传入对象上的
 * 其他字段一律不带出去。榜单由这里的明细重算，所以导出可以直接复算：次数 = 明细里 status 为 done 的行按 recipeKey 计数。
 */
export function cookingExport({ generatedAt, commit, rows }: { generatedAt: string; commit: string; rows: readonly CookingExportRecord[] }): CookingExport {
  const records = rows.map((row): CookingExportRecord => ({
    planId: row.planId, date: row.date, mealType: row.mealType, recipeKey: row.recipeKey,
    refs: row.refs.map((ref) => ({ dishRef: ref.dishRef, recipeVersion: ref.recipeVersion })),
    planRevision: row.planRevision, status: row.status, updatedAt: row.updatedAt,
    revision: row.revision, name: pickName(row.name),
  }));
  return { format: 'canteenos-cooking-log', version: 1, generatedAt, commit, records, leaderboard: cookingLeaderboard(records) };
}
