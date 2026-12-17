/**
 * This list's spoken or typed reference quantities (ADR-0013 §4).
 *
 * Pure: no storage, clock, network or hashing. The purchase page, the Worker and the dictation Skill
 * all run these same functions, so one set of checks decides what may be saved. A reference belongs to
 * one saved list, its full basis, one row key and that row's snapshots. It never changes a recipe, an
 * estimate or a purchase decision, and the spoken words themselves are never part of anything stored.
 */
import type {
  I18nString, Id, MealType, Quantity, ShoppingBasis, ShoppingItem, ShoppingList,
  ShoppingReference, ShoppingReferenceReceipt, ShoppingSelection, Unit,
} from './types.js';
import { TeamMealsError, normalizeSelection } from './team-meals.js';
import type { IngredientSource, TeamMealsProjection } from './team-meals.js';

export const REFERENCE_DRAFT_FORMAT = 'shopping-reference-draft/1';
export const REFERENCE_PREVIEW_FORMAT = 'shopping-reference-preview/1';
export const REFERENCE_REQUEST_FORMAT = 'shopping-reference-request/1';
const BINDING_FORMAT = 'shopping-reference-binding/2';
/** The idempotency key of one confirmed request: long enough to be unique, safe in a commit trailer. */
export const REFERENCE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
/** Units a reference may be saved in. "to-taste" is a recipe fact, never a definite amount. */
export const REFERENCE_UNITS: readonly Unit[] = ['g', 'kg', 'ml', 'l', 'pcs', 'pack', 'tbsp', 'tsp', 'pinch'];
const NOT_RECORDED = '未录';
const NOT_RECORDED_AMOUNT = '未录用量';

export type ReferenceOperation = 'keep' | 'set' | 'clear';
export interface ReferenceTemplateRow {
  /** 1-based position in the stored list; a reading aid, never an identity. */
  row: number;
  /** Dish names that use this row; a reading aid. */
  dish: string;
  /** Ingredient name as the list shows it; a reading aid. */
  label: string;
  /**
   * The original recipe amounts as text; read only. A row used in one place is its amount alone; one used in several
   * places says each place, its dish and its amount.
   */
  original: string;
  ingredientRef: Id;
  /** Version 2 only: the member snapshots behind the row key. */
  snapshotRefs?: Id[];
  /** Fill column: keep, set or clear. */
  operation: ReferenceOperation;
  /** Fill columns: value and canonical unit; null unless set. */
  quantity: Quantity | null;
}
/** The fillable sheet of one saved list, as exported and as filled in again. */
export interface ReferenceTemplate {
  format: typeof REFERENCE_DRAFT_FORMAT;
  listId: Id;
  shoppingListVersion: ShoppingList['shoppingListVersion'];
  /** Blob of the saved list this sheet was cut from; a confirm must still meet exactly this blob. */
  expectedBlobSha: string;
  basis: ShoppingBasis;
  /** null until a confirm: then the idempotency key of that request. */
  requestId: string | null;
  items: ReferenceTemplateRow[];
}
export type ReferenceReasonCode =
  | 'ambiguous-row' | 'unknown-ingredient' | 'missing-target' | 'missing-unit' | 'unit-unconfirmed'
  | 'scope-mismatch' | 'ambiguous-day' | 'row-scope-wider' | 'duplicate-target'
  | 'invalid-quantity' | 'vague-amount' | 'ambiguous-amount' | 'unclear-request'
  | 'keep' | 'cancel' | 'unchanged' | 'recipe-quantity' | 'original-recipe' | 'purchase-status';
/** Reasons in the order a preview always lists them. */
const REASON_ORDER: ReferenceReasonCode[] = [
  'ambiguous-row', 'unknown-ingredient', 'scope-mismatch', 'ambiguous-day', 'row-scope-wider', 'missing-target',
  'missing-unit', 'unit-unconfirmed', 'ambiguous-amount', 'unclear-request', 'invalid-quantity', 'vague-amount', 'duplicate-target',
];
const NEEDS_INPUT: ReadonlySet<ReferenceReasonCode> = new Set([
  'ambiguous-row', 'unknown-ingredient', 'missing-target', 'missing-unit', 'unit-unconfirmed', 'ambiguous-amount', 'unclear-request',
  'scope-mismatch', 'ambiguous-day', 'row-scope-wider', 'duplicate-target',
]);
const REJECTED: ReadonlySet<ReferenceReasonCode> = new Set(['invalid-quantity', 'vague-amount']);
export type ReferenceChangeStatus = 'ready' | 'needs-input' | 'rejected';
export interface ReferenceCandidate { row: number; dish: string; label: string; ingredientRef: Id; snapshotRefs?: Id[] }
/** How a previewed change was entered: read from the transcript, or typed into the sheet. Shown in the preview, never saved. */
export type ShoppingReferenceOrigin = 'dictation' | 'manual';
/** One requested change. Rows that are not `ready` are shown and never written. */
export interface ReferenceChange {
  /** Empty when the spoken name is not in the list, or could mean several rows. */
  ingredientRef: Id | '';
  snapshotRefs?: Id[];
  operation: 'set' | 'clear';
  /** Only present when the amount is complete and in a canonical unit. */
  quantity?: Quantity;
  origin: ShoppingReferenceOrigin;
  status: ReferenceChangeStatus;
  reasons: ReferenceReasonCode[];
  /** What the saved list holds for this row now. */
  before: ShoppingReference | null;
  row: number;
  dish: string;
  label: string;
  /** A canonical reading of an unconfirmed unit, offered for confirmation only. */
  suggestion?: Quantity;
  /** The spoken number when its unit is missing or unconfirmed. */
  amount?: number;
  /** The rows a bare name could mean. */
  candidates?: ReferenceCandidate[];
  /** The sentence this came from: shown so it can be corrected, and never stored. */
  quote: string;
  /**
   * Every place the row is used, opened up only when the spoken scope covers part of it: the cook then confirms
   * the whole row or dictates again on a narrower saved list. Explanatory, so never part of a confirm.
   */
  uses?: ReferenceChangeUse[];
}
/** One source of a row that was spoken for more narrowly than it is used; `covered` says whether the cook meant this use. */
export interface ReferenceChangeUse extends ReferenceUse { covered: boolean }
/** Something said that is not a change to this list's references. */
export interface ReferenceNote { code: ReferenceReasonCode; quote: string; ingredientRef?: Id }
export interface ReferencePreview {
  format: typeof REFERENCE_PREVIEW_FORMAT;
  listId: Id;
  shoppingListVersion: ShoppingList['shoppingListVersion'];
  expectedBlobSha: string;
  basis: ShoppingBasis;
  /** True only when at least one row changes and nothing is waiting for an answer. */
  ready: boolean;
  changes: ReferenceChange[];
  notes: ReferenceNote[];
}
/** Where a list row is used inside the list's own scope. */
export interface ReferenceUse { date: string; mealType: MealType; dish: string }
export type ReferenceUses = Record<Id, ReferenceUse[]>;
export interface ReferenceContext { uses: ReferenceUses; stored: ShoppingList }
/**
 * The rows a confirm submits: only changed rows, and nothing on them but the row key, its snapshots, the
 * operation and the amount. How the amount was entered (spoken or typed) is the preview's to say, never saved.
 */
export interface ReferenceChangeInput {
  ingredientRef: Id;
  snapshotRefs?: Id[];
  operation: 'set' | 'clear';
  quantity?: Quantity;
}
export type ReferenceRequestKind = 'fresh' | 'replay' | 'mismatch';
/**
 * What a confirm carries beside its rows: the digest of the preview it repeats, the blob its sheet was cut from,
 * and the digest of the whole request. That last one is what a receipt keeps: a retry is the same request only
 * when nothing in it changed, the basis and the list version included.
 */
export interface ReferenceConfirmBinding { previewDigest: string; expectedBlobSha: string; requestDigest: string }
/** How many requests the list keeps receipts of. A retry answers from its receipt long after a lost answer; this is room for that, not a history. */
export const REFERENCE_RECEIPTS_KEPT = 100;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const own = <T>(map: Record<string, T>, key: string): T | undefined => Object.hasOwn(map, key) ? map[key] : undefined;
const display = (name: I18nString | undefined): string => (name?.zh ?? name?.en ?? name?.uk ?? '').trim();
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const sortedRefs = (refs: Id[] | undefined): Id[] => [...(refs ?? [])].sort();
const normalizedBasis = (basis: ShoppingBasis): ShoppingBasis => ({ sourceRevision: basis.sourceRevision, selection: normalizeSelection(basis.selection) });
/** Key-sorted, compact JSON: the same meaning always gives the same text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const orderReasons = (reasons: ReferenceReasonCode[]): ReferenceReasonCode[] =>
  [...new Set(reasons)].sort((a, b) => REASON_ORDER.indexOf(a) - REASON_ORDER.indexOf(b));
const statusOf = (reasons: ReferenceReasonCode[]): ReferenceChangeStatus =>
  reasons.some(reason => REJECTED.has(reason)) ? 'rejected' : reasons.some(reason => NEEDS_INPUT.has(reason)) ? 'needs-input' : 'ready';
const UNIT_ZH: Record<Unit, string> = { g: '克', kg: '千克', ml: '毫升', l: '升', pcs: '个', pack: '包', tbsp: '汤匙', tsp: '茶匙', pinch: '撮', 'to-taste': '适量' };

// ---------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------

/** Cut the blank sheet from a saved list. Names, dishes and row numbers only help a person read it. */
export function exportReferenceTemplate(list: ShoppingList, projection: TeamMealsProjection, expectedBlobSha: string): ReferenceTemplate {
  const items = list.items.map((item, index) => {
    const sources = projection.collection.items.find(value => value.ingredientRef === item.ingredientRef)?.sources ?? [];
    const label = display(own(projection.ingredients, item.snapshotRefs?.[0] ?? item.ingredientRef)?.name);
    const dish = [...new Set(sources.map(source => display(own(projection.dishes, source.dishRef)?.name)).filter(Boolean))];
    return {
      row: index + 1,
      dish: dish.join('、'),
      label: label || item.ingredientRef,
      original: originalsText(sources, projection.dishes),
      ingredientRef: item.ingredientRef,
      ...(item.snapshotRefs ? { snapshotRefs: [...item.snapshotRefs].sort() } : {}),
      operation: 'keep' as const,
      quantity: null,
    };
  });
  return {
    format: REFERENCE_DRAFT_FORMAT, listId: list.id, shoppingListVersion: list.shoppingListVersion,
    expectedBlobSha, basis: normalizedBasis(list.basis), requestId: null, items,
  };
}

/** Every place a row is used, so a spoken date or meal can be checked against the row as a whole. */
export function referenceUses(projection: TeamMealsProjection): ReferenceUses {
  const uses: ReferenceUses = {};
  for (const item of projection.collection.items) {
    const seen = new Set<string>();
    uses[item.ingredientRef] = [];
    for (const source of item.sources) {
      const key = JSON.stringify([source.date, source.mealType, source.dishRef]);
      if (seen.has(key)) continue;
      seen.add(key);
      uses[item.ingredientRef]!.push({ date: source.date, mealType: source.mealType, dish: display(own(projection.dishes, source.dishRef)?.name) });
    }
  }
  return uses;
}

/** The original recipe amount as the recipe recorded it. "未录用量" is the ingest placeholder for "not said". */
function originalText(source: IngredientSource | undefined): string {
  const raw = source?.originalAmount?.trim();
  return raw && raw !== NOT_RECORDED_AMOUNT ? raw : NOT_RECORDED;
}

const MEAL_NAMES: Record<MealType, string> = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐' };
/** "12 月 14 日", said the way the Skill's readback says a date. */
const dayText = (iso: string): string => `${Number(iso.slice(5, 7))} 月 ${Number(iso.slice(8, 10))} 日`;

/**
 * The originals of one row as text, read only. A row used in one place is its amount alone. A row used in several
 * places (a dish with two rows of the same ingredient, or two dishes sharing it) says each place: where it is used,
 * its dish and its amount, in the order the list collects them. The first is not the whole of it, a place where nothing
 * was recorded says so next to the places that have an amount, and the amounts are never added up: they belong to their
 * dishes, and the reference of the row is one number the cook gives, not their sum.
 */
function originalsText(sources: IngredientSource[], dishes: TeamMealsProjection['dishes']): string {
  if (sources.length <= 1) return originalText(sources[0]);
  return sources
    .map(source => `${dayText(source.date)}${MEAL_NAMES[source.mealType]} ${display(own(dishes, source.dishRef)?.name)}：${originalText(source)}`)
    .join('；');
}

export const REFERENCE_CSV_SOURCE_COLUMN = '导出来源（只读）';
export const REFERENCE_CSV_COLUMNS = ['原单序号', '菜谱', '食材', '本次参考数值', '单位', '操作', '原方（只读）', '清单行标识（只读）', '快照（只读）', REFERENCE_CSV_SOURCE_COLUMN] as const;
/** The shape of the source column: "ref1-" and the 64 lower-case hex digits of a SHA-256. */
export const REFERENCE_SOURCE = /^ref1-[0-9a-f]{64}$/u;
const cell = (value: string | number): string => `"${String(value).replaceAll('"', '""')}"`;

/**
 * The text the source column of a sheet is cut from: the saved list version the sheet belongs to, and nothing anyone
 * types into it. Rows and their order, dish names, recipe amounts and the request id take no part, so one saved
 * version always gives the same text and a re-export pairs again. Core stays a pure function: the caller hashes these
 * UTF-8 bytes (SHA-256, 64 lower-case hex digits) and writes "ref1-" plus that into every row of the sheet.
 */
export function referenceTemplateSourceText(template: ReferenceTemplate): string {
  const slots = normalizeSelection(template.basis.selection).map(slot => [slot.menuPlanRef, slot.date, slot.mealType]);
  return JSON.stringify([template.format, template.listId, template.shoppingListVersion, template.expectedBlobSha, template.basis.sourceRevision, slots]);
}

/** The sheet as CSV for a spreadsheet: every cell quoted, LF line ends, the three fill columns blank, the source in every row. */
export function referenceTemplateCsv(template: ReferenceTemplate, source: string): string {
  if (!REFERENCE_SOURCE.test(source)) throw new TeamMealsError('invalid-template', '录入表的导出来源格式不对，请重新导出');
  const lines = [REFERENCE_CSV_COLUMNS.map(cell).join(',')];
  for (const item of template.items) {
    lines.push([item.row, item.dish, item.label, item.quantity?.value ?? '', item.quantity?.unit ?? '', item.operation, item.original,
      item.ingredientRef, item.snapshotRefs?.join('|') ?? '', source].map(cell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/** Minimal CSV reader: quoted cells, doubled quotes, newlines inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') { field += char; continue; }
      if (text[index + 1] === '"') { field += '"'; index++; continue; }
      quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(field); field = '';
      if (row.some(value => value !== '')) rows.push(row);
      row = [];
    } else field += char;
  }
  if (quoted) throw new TeamMealsError('invalid-template', '录入表的引号没有成对，请重新保存为 CSV');
  if (field !== '' || row.length) { row.push(field); if (row.some(value => value !== '')) rows.push(row); }
  return rows;
}

/** The three fill columns of one sheet row: blank is keep, set needs a number and a canonical unit, clear needs blanks. */
function fillValue(item: ReferenceTemplateRow, value: string, unit: string, operation: string): ReferenceTemplateRow {
  const action = operation.trim() || 'keep';
  if (action !== 'keep' && action !== 'set' && action !== 'clear') {
    throw new TeamMealsError('invalid-quantity', `第 ${item.row} 行的操作「${operation}」只能是 set、clear 或留作 keep`);
  }
  const number = value.trim(), symbol = unit.trim();
  if (number === '' && symbol === '') {
    if (action === 'set') throw new TeamMealsError('invalid-quantity', `第 ${item.row} 行选了 set，但没有填数值和单位`);
    return { ...item, operation: action, quantity: null };
  }
  const parsed = Number(number);
  if (number === '' || !Number.isFinite(parsed)) throw new TeamMealsError('invalid-quantity', `第 ${item.row} 行的本次参考数值「${value}」不是数字`);
  if (!REFERENCE_UNITS.some(candidate => candidate === symbol)) {
    throw new TeamMealsError('invalid-quantity', `第 ${item.row} 行的单位「${unit}」不是规范单位（${REFERENCE_UNITS.join('、')}）`);
  }
  if (action === 'keep') throw new TeamMealsError('invalid-quantity', `第 ${item.row} 行保持 keep 时，数值和单位两格要留空`);
  return { ...item, operation: action, quantity: { value: parsed, unit: symbol as Unit } };
}

/** The rows of a sheet's CSV text, header included: quoted cells, doubled quotes, newlines inside quotes; a spreadsheet BOM is harmless. */
export function referenceCsvRows(csv: string): string[][] {
  return parseCsv(String(csv ?? '').replace(/^\uFEFF/u, ''));
}

/**
 * Read a filled CSV copy back into the template it was cut from. Rows are matched by identity, so the copy may be re-sorted.
 * The last column says which saved list version each row was cut from, and every row must carry `source`: the source of
 * the JSON original the sheet was exported with. Rows alone cannot tell two versions of one list apart (the same row key
 * and snapshots serve a lunch sheet and a lunch-and-dinner sheet of one list), so a sheet of another version, or one row
 * of it mixed in, stops here. Whether that original is still the list as it stands now is the caller's next question.
 */
export function mergeReferenceCsv(template: ReferenceTemplate, csv: string, source: string): ReferenceTemplate {
  if (!REFERENCE_SOURCE.test(source)) throw new TeamMealsError('invalid-template', '录入表的导出来源格式不对，请重新导出');
  const rows = referenceCsvRows(csv);
  if (rows.length < 2) throw new TeamMealsError('invalid-template', '录入表是空的，或没有数据行');
  if (sameJson(rows[0], REFERENCE_CSV_COLUMNS.slice(0, -1))) {
    throw new TeamMealsError('invalid-template', '这是九列的旧录入表，没有「导出来源（只读）」一列。请保留填过的文件：给新表换个文件名，按当前清单重新导出一对文件，逐项核对后再填。');
  }
  if (!sameJson(rows[0], REFERENCE_CSV_COLUMNS)) {
    throw new TeamMealsError('invalid-template', '录入表的列名和导出的模板不一致，请从导出的那份开始填');
  }
  const byKey = new Map(template.items.map(item => [`${item.ingredientRef}|${item.snapshotRefs?.join('|') ?? ''}`, item]));
  const filled = new Map<Id, ReferenceTemplateRow>();
  for (const cells of rows.slice(1)) {
    if (cells.length !== REFERENCE_CSV_COLUMNS.length) {
      throw new TeamMealsError('invalid-template', `录入表有 ${cells.length} 列，导出的模板是 ${REFERENCE_CSV_COLUMNS.length} 列`);
    }
    const item = byKey.get(`${cells[7]}|${cells[8]}`);
    if (!item) throw new TeamMealsError('row-changed', `录入表第 ${cells[0]} 行（${cells[7]}）不在这份原件里：这一行不是从它导出的`);
    if (cells[9] !== source) {
      throw new TeamMealsError('sheet-source', cells[9] === ''
        ? `第 ${item.row} 行（${item.label}）没有导出来源：这一行不是从旁边的 JSON 原件导出的`
        : `第 ${item.row} 行（${item.label}）的导出来源和旁边的 JSON 原件不是同一份清单版本：这一行来自另一次导出`);
    }
    if (filled.has(item.ingredientRef)) throw new TeamMealsError('row-changed', `第 ${item.row} 行在录入表里出现了两次`);
    filled.set(item.ingredientRef, fillValue(item, cells[3]!, cells[4]!, cells[5]!));
  }
  const missing = template.items.find(item => !filled.has(item.ingredientRef));
  if (missing) throw new TeamMealsError('row-changed', `原件的第 ${missing.row} 行在录入表里缺失，请用完整的一份再填`);
  return { ...template, items: template.items.map(item => filled.get(item.ingredientRef)!) };
}

// ---------------------------------------------------------------------------
// Spoken words
// ---------------------------------------------------------------------------

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const MAGNITUDES: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
/** 三 → 3, 十二 → 12, 二十 → 20, 一百零五 → 105, 两千五百 → 2500. */
function chineseInteger(text: string): number | undefined {
  let total = 0, current = 0, seen = false;
  for (const char of text) {
    if (Object.hasOwn(DIGITS, char)) { current = DIGITS[char]!; seen = true; }
    else if (Object.hasOwn(MAGNITUDES, char)) { total += (current || (seen ? 0 : 1)) * MAGNITUDES[char]!; current = 0; seen = true; }
    else return undefined;
  }
  return seen ? total + current : undefined;
}
/** 半 → 0.5, 三点五 → 3.5, 零点五 → 0.5; anything else is undefined. */
function chineseNumber(text: string): number | undefined {
  if (text === '半') return 0.5;
  const parts = text.split('点');
  if (parts.length > 2) return undefined;
  const whole = chineseInteger(parts[0] === '' ? '零' : parts[0]!);
  if (whole === undefined) return undefined;
  if (parts.length === 1) return whole;
  if (!parts[1]) return undefined;
  let sum = whole, scale = 0.1;
  for (const char of parts[1]!) {
    if (!Object.hasOwn(DIGITS, char)) return undefined;
    sum += DIGITS[char]! * scale;
    scale /= 10;
  }
  return sum;
}
const CHINESE_NUMBER = /^[零〇一二两三四五六七八九十百千点半]+$/u;
/** A number as heard: with a digit or without one in front of its point ("0.5", ".5"), or in words. */
const NUMBER = /([0-9]+(?:\.[0-9]+)?|\.[0-9]+|[零〇一二两三四五六七八九十百千点半]+)/gu;
const PERCENT = /百分之[零〇一二两三四五六七八九十点0-9]+|[0-9]+(?:\.[0-9]+)?\s*[%％]/u;
const VAGUE = /适量|少许|些许|一点点|一些|若干|来点|来一点|一点|随便|看着放|酌情/u;
/** A real unit with no number anywhere: "羊腩来公斤" is a slip to point out, not silence and not one unit. */
const UNIT_WITHOUT_NUMBER = /公?斤|千克|克|毫升|升|包|汤匙|茶匙|撮|勺/u;
/** Every unit a cook may say, longest forms first. `confirmed` says whether it saves as heard. */
const SPOKEN_UNITS: [RegExp, Unit, confirmed: boolean][] = [
  [/^公斤|^千克|^kg/iu, 'kg', true], [/^克|^g/iu, 'g', true], [/^毫升|^ml/iu, 'ml', true], [/^升|^l/iu, 'l', true],
  [/^个/u, 'pcs', true], [/^包/u, 'pack', true],
  [/^汤匙|^汤勺|^大勺|^tbsp/iu, 'tbsp', true], [/^茶匙|^茶勺|^小勺|^tsp/iu, 'tsp', true], [/^撮|^pinch/iu, 'pinch', true],
  // 斤 and 两 are exact market weights but not contract units; 块, 瓣 … are counts whose meaning varies by kitchen.
  [/^斤/u, 'kg', false], [/^两/u, 'g', false], [/^勺/u, 'tbsp', false],
  [/^[块只条根颗粒片瓣把朵头尾张罐瓶袋盒杯碗盘桶捆扎支段]/u, 'pcs', false],
];
/** The canonical reading of an unconfirmed unit, offered for confirmation only: 一斤 = 500 g, 一两 = 50 g. */
function suggest(spoken: string, unit: Unit, value: number): Quantity {
  if (spoken === '斤') return { value: value / 2, unit: 'kg' };
  if (spoken === '两') return { value: value * 50, unit: 'g' };
  return { value, unit };
}
type QuantityParse =
  | { kind: 'none' } | { kind: 'vague' } | { kind: 'invalid'; why: 'percentage' | 'number' | 'multiple' }
  | { kind: 'number'; value: number; unit?: Unit; unconfirmed: boolean; suggestion?: Quantity; span: [number, number] };
const half = (tail: string): number => tail.startsWith('半') ? 0.5 : 0;
/**
 * Read the first amount in a clause. A number without a unit stays a number: the unit is never assumed.
 * `span` is where the amount sits (number, unit and a trailing 半), so the rest can be read as a name.
 * A second amount in the same clause leaves it unsaid which one was meant, so the clause waits for the cook.
 */
function parseQuantity(text: string): QuantityParse {
  if (PERCENT.test(text)) return { kind: 'invalid', why: 'percentage' };
  // Whether anything after `end` reads as a number too.
  const alone = (end: number): boolean => !text.slice(end).match(NUMBER);
  const several: QuantityParse = { kind: 'invalid', why: 'multiple' };
  for (const match of text.matchAll(NUMBER)) {
    const start = match.index ?? 0;
    // A minus sign before the number, with or without a breath between them: 负 3 公斤 is not three kilograms.
    if (start > 0 && /[-−负]\s*$/u.test(text.slice(0, start))) return { kind: 'invalid', why: 'number' };
    const whole = match[1] ?? '', numberEnd = start + whole.length;
    // 两 is both "two" and 50 g: 十两 is ten units of weight, not the digits 1 and 2.
    const digits = whole.length > 1 && whole.endsWith('两') ? whole.slice(0, -1) : whole;
    // "千克" with no number in front is a unit, not a thousand.
    if (whole === '千' && text.slice(numberEnd).trimStart().startsWith('克')) continue;
    let value = CHINESE_NUMBER.test(digits) ? chineseNumber(digits) : Number(digits);
    if (value === undefined || !Number.isFinite(value)) continue;
    const gap = text.slice(numberEnd);
    const tail = gap.trimStart();
    const tailStart = numberEnd + (gap.length - tail.length);
    const read: QuantityParse = alone(numberEnd) ? { kind: 'number', value, unconfirmed: false, span: [start, numberEnd] } : several;
    for (const [pattern, unit, confirmed] of SPOKEN_UNITS) {
      const hit = pattern.exec(tail);
      if (!hit) continue;
      const extra = half(tail.slice(hit[0].length));
      const amount = value + extra;
      const span: [number, number] = [start, tailStart + hit[0].length + (extra ? 1 : 0)];
      if (!alone(span[1])) return several;
      if (confirmed && unit === 'g' && digits.endsWith('千')) {
        // 三千克 is said as 三·千克. Read as 三千·克 it is the same weight, so the kg form is the one to save.
        value /= 1000;
        return { kind: 'number', value: value + extra, unit: 'kg', unconfirmed: false, span };
      }
      return confirmed
        ? { kind: 'number', value: amount, unit, unconfirmed: false, span }
        : { kind: 'number', value: amount, unconfirmed: true, suggestion: suggest(hit[0], unit, amount), span };
    }
    return read;
  }
  if (VAGUE.test(text)) return { kind: 'vague' };
  return UNIT_WITHOUT_NUMBER.test(text) ? { kind: 'invalid', why: 'number' } : { kind: 'none' };
}

const CN_DIGITS = '[零〇一二三四五六七八九十]{1,3}';
const dayOf = (text: string): number => (/[0-9]/u.test(text) ? Number(text) : chineseInteger(text) ?? NaN);
/** Dates as spoken: 十二月十四日, 12月14日, 12-14, 14号. Each is read, then blanked before amounts are. */
const SPOKEN_DATES: [RegExp, (month: string | undefined, day: string) => { month?: number; day: number }][] = [
  [new RegExp(`(${CN_DIGITS})月(${CN_DIGITS})[日号]`, 'gu'), (month, day) => ({ month: chineseInteger(month!), day: dayOf(day) })],
  [/([0-9]{1,2})月([0-9]{1,2})[日号]/gu, (month, day) => ({ month: Number(month), day: Number(day) })],
  [/(?<![0-9])([0-9]{1,2})[-/]([0-9]{1,2})(?![0-9])/gu, (month, day) => ({ month: Number(month), day: Number(day) })],
  [new RegExp(`(?<![月日号0-9零〇一二三四五六七八九十])(${CN_DIGITS}|[0-9]{1,2})[号](?![0-9])`, 'gu'), (_month, day) => ({ day: dayOf(day) })],
];
/** A day that needs today's date: this module has no clock, so it is reported, never guessed. */
const RELATIVE_DAY = /今天|明天|后天|大后天|昨天|前天|周[一二三四五六日天末]|星期[一二三四五六日天末]|礼拜[一二三四五六日天末]|本周|这周|下周|上周|本礼拜|这礼拜/u;
/** A weekday of this or another week (下周二, 这周一, 本周末): it needs today's date like any relative day. */
const WEEK_SHIFT = /(?:下|上|本|这)(?:周|星期|礼拜)[一二三四五六日天末]?/gu;
/** A plain weekday (周一, 星期三, 礼拜天). It is placed on this list's own dates, which needs no clock. */
const WEEKDAY = /(?<![上下本这每])(?:周|星期|礼拜)([一二三四五六日天])/gu;
/**
 * Every one of a weekday the list has (每个周一, 每一个星期一, 每周一). It names them all, so a list with two Mondays
 * is not asked which one; and it is not a per-serving quantity, whatever "每" it starts with.
 */
const EVERY_WEEKDAY = /每(?:一个|个|一)?(?:周|星期|礼拜)([一二三四五六日天])/gu;
const WEEKDAYS = '日一二三四五六';
const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();
const weekdayWord = (word: string): number => (word === '天' ? 0 : WEEKDAYS.indexOf(word));
/** 午餐肉 is an ingredient, not a meal. */
const SPOKEN_MEALS: [RegExp, MealType][] = [[/午餐(?!肉)|午饭|中饭|中午/gu, 'lunch'], [/晚餐|晚饭|晚上/gu, 'dinner'], [/早餐|早饭|早上/gu, 'breakfast']];
const THIS_LIST = /这次|这一?次|本单|这单|这个单|这批|本次/gu;
const ROW_NUMBER = /第\s*([0-9]{1,4})\s*行/u;
/** The same, as many times as a clause says it ("第7行和第8行都不要"). */
const ROW_NUMBERS = /第\s*([0-9]{1,4})\s*行/gu;
const DISH_PHRASE = /^(.{1,30}?)的(.+)$/u;
/** Request words that never belong to an ingredient name; only used to read a name the list does not have. */
const REQUEST_WORDS = /参考量|本次参考|参考|用量|改成|改为|换成|设为|设成|设置|填写/gu;
/** The same for what a clause asks of a row other than a reference: keeping, clearing, buying. */
const OTHER_ASKS = /清除|清掉|清空|去掉|删掉|删除|撤掉|撤销|抹掉|归零|不改|先不改|暂不改|不用改|不必改|别改|不要改|不动|先不动|保持|已经?买了|买好了|已买|买过|买到|买回来|买|购买|采购/gu;
/**
 * Words of a request that may stand at the very start of what is left of a clause, and go with it: "给我", "麻烦给",
 * "我要". A character that can also open an ingredient's name is not among them ("麻" of 麻油, "上" of 上海青, "加" of
 * 加碘盐, "拿" of 拿铁, "来" of 来檬): a name the list does not have keeps its first character.
 */
const OPENING_REQUEST = /^(?:麻烦|[给帮请问我你他要用备称放记填是为就还也都把将吧啊呢])+/u;
/** The same at the very end: "洋葱来三个" is 洋葱, but a name keeps a character that may be its last. */
const CLOSING_REQUEST = /[要用备称放记填是为就还也都把将吧啊呢]+$/u;
/** Nothing but the words of a request is left ("来", "给我来", "上"): the clause names no row. */
const ONLY_REQUEST = /^[给帮请问我你他麻烦来要用备称拿放加记填上是为就还也都把将吧啊呢]+$/u;
const CANCEL_ALL = /算了|都?不要改|全部取消|都取消|都?不用改/u;
const KEEP = /(?:(?:先|暂)?(?:不|别)|不用|不要|不必)(?:改|动)|保持/u;
/** Taking a saved reference away, in the words a cook may use for it. */
const CLEAR = /清除|清掉|清空|去掉|删掉|删除|撤掉|撤销|抹掉|归零/u;
/** Words that refuse what follows them. */
const NEGATION = '(?:不用|不要|不必|不需要|无需|不|别)';
const NEGATION_WORD = new RegExp(NEGATION, 'u');
/**
 * What may stand between a refusal and the action it refuses, and leave it that action's: a breath ("先别 清除"), a
 * softener, a polite word, and the object said with 把 or 将 ("不要把本次参考量清除", "先不用把参考量清掉"). These are the
 * words of a request only.
 */
const REFUSAL_BRIDGE = '先|暂时|暂且|暂|现在|一会儿|等一会儿|等会儿|等一下|这会儿|再|也|还|都|帮忙|帮我|帮|替我|替|给我|把|将|它|的|本[次单]|这[次单]|参考量|参考|这|那|[次个行条份]';
/** Words that ask for an amount. */
const AMOUNT_ASKS = '要|给|来|称|拿|备|放|加';
/**
 * An amount refused right after it was asked for ("萝卜不要三公斤", "不要再来三公斤"): it is not an amount, and sets
 * nothing. Only the words of a request may stand between the refusal and the amount, as between a refusal and the action
 * it refuses: another name or another amount in between is not one refusal.
 */
const REFUSED_AMOUNT = `${NEGATION}(?:[\\s\\u0000]|${REFUSAL_BRIDGE}|${AMOUNT_ASKS})*(?=[0-9零〇一二两三四五六七八九十百千点.])`;
/** The changes a refusal may be said of: a reference asked, an amount set, a saved one taken away. */
const REFUSED_ACTIONS = '(?:参考|设为|设置|设成|设|填|换成|改为|改成|清除|清掉|清空|去掉|删掉|删除|撤掉|撤销|抹掉|归零)';
const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/**
 * A request refused in the same breath: "不参考", "先不用设为", "先别清除", "不要清掉". It asks nothing of the row,
 * whatever follows it. The refusal is read as far as the action it is said of, across what may stand between the two.
 * For a clause that names a row, that row's own names may be the object in between ("不要把羊腩的参考量清除"). Another
 * row's name or an amount in between is not: the clause then says more than this one refusal, and it is not read as one.
 */
const refusalsOf = (keys: readonly string[]): RegExp => new RegExp(
  `${NEGATION}(?:(?:[\\s\\u0000]|${[REFUSAL_BRIDGE, ...keys.map(escapePattern)].join('|')}))*${REFUSED_ACTIONS}|${REFUSED_AMOUNT}`, 'u');
/**
 * The refusals of a clause that names no row of the list. Built the first time it is asked for: the page imports this
 * module for its other exports, and a pattern built here, at the module's top level, is a call the page's bundle keeps.
 */
let refusalUnnamed: RegExp | undefined;
const unnamedRefusals = (): RegExp => (refusalUnnamed ??= refusalsOf([]));
/**
 * An amount refused right after it was said ("羊腩五公斤不要", "羊腩五公斤先别来"): from the end of the amount to the end
 * of the clause there is nothing but the words of a request and the refusal. Built the first time it is asked for, for
 * the same reason as the unnamed refusals.
 */
let refusalAfterAmount: RegExp | undefined;
const refusedAfterAmount = (scan: string, span: readonly [number, number] | undefined): boolean =>
  !!span && (refusalAfterAmount ??= new RegExp(`^(?:[\\s\\u0000]|${REFUSAL_BRIDGE}|${AMOUNT_ASKS})*${NEGATION}(?:[\\s\\u0000]|${AMOUNT_ASKS}|了)*$`, 'u')).test(scan.slice(span[1]));
/**
 * A withdrawal said on its own: nothing in its clause but a negation ("不要", "先别", "先不动", "不用了", "不对"), "保持", "错了",
 * "不算", said once or again ("不要了不要了"), behind the words a cook opens it with ("还是不要了", "那就不要了", "谢谢不要") and
 * the particles and pointing words it ends with, after any of its words ("不要啦", "撤回吧", "取消了", "撤回刚才说的"). A
 * transcription comma is often only a breath, so one said right after a request takes that request back ("羊腩五公斤，不要").
 * Said of rows, their names are taken out of the clause first (`rowsWithdrawn`), and what stood there is a breath. Built the
 * first time it is asked for, for the same reason as the unnamed refusals.
 */
/** Words that point at what a withdrawal takes back, said before its word of withdrawal or after it ("刚才说的不算", "撤回刚才说的"). */
const WITHDRAWAL_POINTING = '这两?个|那两?个|这些|刚才(?:那句|这句|说的|那个|这个|的)?';
const WITHDRAWAL_OPEN = `还是|那就|就|嗯|哦|呃|谢谢|麻烦|我们|我|全部|全|俩|${WITHDRAWAL_POINTING}`;
const WITHDRAWAL_END = `${REFUSAL_BRIDGE}|了|来|要|用|改|动|对|是|嘛|呀|啦|吧|呢|哈|谢谢`;
/** The words of a withdrawal that are not a refusal. */
const WITHDRAWAL_VERBS = '保持|说?错了|不算数?|撤回|取消|重来|重新来|重新说|当没说';
const WITHDRAWAL_SAID = `(?:${NEGATION}|${WITHDRAWAL_VERBS})(?:[\\s\\u0000]|${WITHDRAWAL_END}|${WITHDRAWAL_POINTING})*`;
let withdrawalAlone: RegExp | undefined;
const bareWithdrawal = (clause: string): boolean => (withdrawalAlone ??= new RegExp(
  `^(?:[\\s\\u0000]|${REFUSAL_BRIDGE}|${WITHDRAWAL_OPEN})*(?:${WITHDRAWAL_SAID})+$`, 'u')).test(clause);
/** A withdrawal said of every request made ("都不要了", "全不要"), and one said of the whole draft ("取消", "重来", "当没说"). */
const WITHDRAWAL_EVERY = /都|全|全部|这两?个|那两?个|这些|俩/u, WITHDRAWAL_ALL = /取消|重来|重新来|重新说|当没说/u;
/**
 * The amounts of a clause that is nothing but refusals and the amounts they refuse, naming no row ("不要五公斤", "别再来五公斤",
 * "五公斤不要", "不要五公斤了不要五公斤"): each says again the amount of the request it takes back, however it is written.
 * From one refusal to the next there is nothing but one amount and the words a request, or a withdrawal on its own, is made
 * of; words alone before the first refusal or behind the last amount are nothing ("都不要五公斤", "不要五公斤了不要了").
 * `undefined` when the clause says anything else, which is read as it always was. Built the first time it is asked for,
 * for the same reason as the unnamed refusals.
 */
let amountWords: RegExp | undefined;
const REFUSALS = new RegExp(NEGATION, 'gu');
const amountsRefused = (scan: string): Quantity[] | undefined => {
  amountWords ??= new RegExp(`^(?:[\\s\\u0000]|${REFUSAL_BRIDGE}|${AMOUNT_ASKS}|${WITHDRAWAL_OPEN}|${WITHDRAWAL_END})*$`, 'u');
  const amounts: Quantity[] = [];
  const segments = scan.split(REFUSALS);
  // No refusal said, no amount refused: a clause of an amount alone asks for it.
  if (segments.length < 2) return undefined;
  for (const segment of segments) {
    if (amountWords.test(segment)) continue;
    const amount = parseQuantity(segment);
    if (amount.kind !== 'number' || !amountWords.test(segment.slice(0, amount.span[0])) || !amountWords.test(segment.slice(amount.span[1]))) return undefined;
    const quantity = readAmount(amount).quantity;
    if (!quantity) return undefined;
    amounts.push(quantity);
  }
  return amounts.length ? amounts : undefined;
};
/**
 * A count at the start of a clause that only points at what is taken back ("这两个都不要", "三个不要"): it is not an amount
 * asked for. The clause is read as a withdrawal with the count left out; "萝卜两个" still asks for two.
 */
const COUNTING = /^(?:这|那)?[零〇一二两三四五六七八九十几]+个/u;
/** Words that join the names of the rows a withdrawal is said of: "羊腩和萝卜都不要", "羊腩、萝卜不要", "羊腩或萝卜不要". */
const JOINED_NAMES = /和|跟|与|及|以及|还有|加上|并|或|、/gu;
const WITHDRAWAL_WORD = new RegExp(`${NEGATION}|保持|错|不算|撤回|取消|重来|重新|当没说`, 'u');
/** A withdrawal that points at rows of the list and cannot be read whole: it is never passed over as a name said on its own. */
const UNREAD_WITHDRAWAL: unique symbol = Symbol('unread');
/**
 * A row named whole beside words that are not read, in a clause with a word of withdrawal: a withdrawal not read whole unless
 * the clause also asks for a change, which it is then read as ("羊腩不要改清除参考量" waits as that clearing).
 */
const UNREAD_NAMED: unique symbol = Symbol('unread-named');
/** Every name the list has with every row that has it, the longest first. */
type NameIndex = readonly (readonly [string, readonly IndexedRow[]])[];
/** One name a clause says: where it stands, a dish said with it included, and every row it may be. */
interface Named { from: number; to: number; rows: readonly IndexedRow[] }
/** For a name several rows share, the row picked for it. Only a row offered for that very name counts. */
const picked = (key: string, sharing: readonly IndexedRow[], picks: ReferencePicks): readonly IndexedRow[] => {
  const chosen = sharing.length > 1 ? sharing.find(entry => own(picks, key) === entry.row.row) : undefined;
  return chosen ? [chosen] : sharing;
};
/**
 * The names a clause that takes back says, each where it stands, read the way a request reads them. "第7行" is that row.
 * A dish said right before a name with 的 ("土豆咖喱鸡的蒜", "不要土豆咖喱鸡的蒜") keeps the name to that dish's rows. It is
 * read before the names are, so a name inside the dish (羊腩 in 古法羊腩煲) is no row of its own; the row's own note before
 * it ("带筋整块的羊腩") is not a dish. The row picked for a name several rows share is that row. Any other name is every row
 * that has it: "蒜" is two rows when two dishes have garlic, and which of them is meant is settled against the draft
 * (`settle`), never by the order of the list. A longer name is read first; a name inside one already read is not read again.
 * A row number past the list, and a dish that has no row of that name, are names the list does not have: they name no row,
 * and no name is read inside them.
 */
function namesSaid(text: string, index: NameIndex, rows: readonly IndexedRow[], picks: ReferencePicks): Named[] {
  const said: Named[] = [];
  const free = (from: number, to: number): boolean => said.every(name => to <= name.from || from >= name.to);
  for (const match of text.matchAll(ROW_NUMBERS)) {
    const row = rows[Number(match[1]) - 1];
    said.push({ from: match.index!, to: match.index! + match[0].length, rows: row ? [row] : [] });
  }
  for (let at = text.indexOf('的'); at >= 0; at = text.indexOf('的', at + 1)) {
    const entry = index.find(([key]) => text.startsWith(key, at + 1));
    if (!entry) continue;
    const [key, sharing] = entry, to = at + 1 + key.length;
    // The longest words right before 的 that a dish of the list is called by.
    for (let from = 0; from < at; from++) {
      const dish = text.slice(from, at);
      if (!free(from, to) || !rows.some(row => row.row.dish.includes(dish))
        || sharing.some(row => row.keys.includes(dish) || row.row.label.includes(dish))) continue;
      said.push({ from, to, rows: picked(key, sharing.filter(row => row.row.dish.includes(dish)), picks) });
      break;
    }
  }
  for (const [key, sharing] of index) {
    for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + 1)) {
      if (free(at, at + key.length)) said.push({ from: at, to: at + key.length, rows: picked(key, sharing, picks) });
    }
  }
  return said;
}
/** The clause with the names that were read in it taken out, each left as a breath. */
function without(text: string, said: readonly Named[]): string {
  let rest = '', at = 0;
  for (const name of [...said].sort((left, right) => left.from - right.from)) { rest += `${text.slice(at, name.from)} `; at = name.to; }
  return rest + text.slice(at);
}
/**
 * Whether a name read in a clause that takes back stands whole in it: what touches it on either side is nothing, a word of the
 * withdrawal itself (a refusal, a word of withdrawal, a word it is opened or ended with, a pointing word), a word joining
 * names, 的, or a breath. Anything else makes it part of a longer name the list does not have ("萝卜叶", "黑胡椒盐", "胡萝卜").
 * Built the first time it is asked for, for the same reason as the unnamed refusals.
 */
let nameEdges: readonly [RegExp, RegExp] | undefined;
const standsWhole = (text: string, name: Named): boolean => {
  nameEdges ??= ((words: string): readonly [RegExp, RegExp] => [new RegExp(`(?:^|${words})$`, 'u'), new RegExp(`^(?:$|${words})`, 'u')])(
    [NEGATION, WITHDRAWAL_VERBS, WITHDRAWAL_OPEN, WITHDRAWAL_END, FILLER_WORDS, JOINED_NAMES.source, '的', '[\\s\\u0000]'].join('|'));
  return nameEdges[0].test(text.slice(0, name.from)) && nameEdges[1].test(text.slice(name.to));
};
/**
 * The names of the rows a withdrawal is said of, when its clause names those rows and nothing else ("羊腩不要", "不要羊腩了",
 * "别动萝卜", "羊腩和萝卜都不要", "土豆咖喱鸡的蒜不要", "不要第7行"), each with every row it may be (`namesSaid`). The names
 * are found one by one, not as the longest name of the clause (`findRows`): rows whose names are not of one length are all
 * taken ("萝卜和鸡腿肉都不要"), and a word joining the names does not hide them. What is left of the clause once they are
 * taken out must be a withdrawal said on its own, with nothing between the names but a word joining them. A name is not
 * judged whole for this, because what is left decides: "萝卜叶不要" leaves 叶 and "别动香菇粉" leaves 粉.
 *
 * When what is left says something more, the clause points at rows and cannot be read whole: a row named whole next to
 * something that is not a row of the list ("萝卜和香菇粉不要"), two rows inside one piece, which is a word joining them
 * that is not one of the joining words ("羊腩加萝卜不要"), or a row named whole beside words that are not read
 * ("土豆咖喱鸡的蒜我想想还是不要了", `UNREAD_NAMED`). What is taken back is not said then, and the sentence waits for the cook
 * (`UNREAD_WITHDRAWAL`). One name the list does not have, on its own, is still no row, and nothing waits: a row found only
 * inside it ("萝卜叶不要", "香菇粉不要") does not stand whole (`standsWhole`).
 */
const rowsWithdrawn = (clause: string, index: NameIndex, rows: readonly IndexedRow[], picks: ReferencePicks): readonly (readonly IndexedRow[])[] | typeof UNREAD_WITHDRAWAL | typeof UNREAD_NAMED | undefined => {
  if (!WITHDRAWAL_WORD.test(clause)) return undefined;
  const named = namesSaid(clause, index, rows, picks).filter(name => name.rows.length);
  if (!named.length) return undefined;
  if (bareWithdrawal(without(clause, named).replace(JOINED_NAMES, ' '))) return named.map(name => name.rows);
  let whole = 0, other = 0;
  for (const piece of clause.split(JOINED_NAMES)) {
    const found = namesSaid(piece, index, rows, picks).filter(name => name.rows.length);
    if (new Set(found.map(name => name.rows.map(entry => entry.row.ingredientRef).join(' '))).size > 1) return UNREAD_WITHDRAWAL;
    const left = without(piece, found);
    if (!left.trim() || bareWithdrawal(left)) whole++;
    else other++;
  }
  return whole && other ? UNREAD_WITHDRAWAL : named.some(name => standsWhole(clause, name)) ? UNREAD_NAMED : undefined;
};
/**
 * What a clause that takes back is said of: the rows it names, each name with every row it may be; every request made, or
 * the whole draft; the one request that asked for the amount it says again; or the request made right before it.
 */
type Withdrawal = { of: 'rows'; names: readonly (readonly IndexedRow[])[] } | { of: 'all' } | { of: 'amount'; quantity: Quantity } | { of: 'last' };
const RECIPE_LANE = /每份|每一份|每人|每个|净料|出成/u;
const ORIGINAL_LANE = /片子里|视频中|视频里|原片|原方|原配方|配方里|配方中|菜谱里|菜谱中/u;
/** A purchase instruction or a purchase status said of a row: never what this list refers to. */
const PURCHASE = /买|购买|采购/u;
/** Words inside a label's note that must never be mistaken for an ingredient ("适量", "未录"). */
const NOT_NAMES = new Set(['适量', '未录', '若干', '少许', '来点', '一点点', '一些', '待核', '未知']);

/** Every way a row may be named: its label, the label without notes, slash parts, and aliases inside notes. */
function rowKeys(label: string): string[] {
  const keys = new Set<string>();
  const add = (value: string | undefined): void => {
    const key = value?.replace(/\s+/gu, '') ?? '';
    if (key && !NOT_NAMES.has(key)) keys.add(key);
  };
  const notes = [...label.matchAll(/[（(]([^）)]*)[）)]/gu)].map(match => match[1]!);
  for (const part of label.replace(/[（(][^）)]*[）)]/gu, '').split('/')) add(part);
  for (const note of notes) {
    // A note can say what the kitchen calls the ingredient: "厨师称香菇" is read as 香菇, besides the row's own name.
    for (const piece of note.split(/[\/、或,，]/u)) {
      add(piece);
      const alias = piece.split(/[称为叫即是]/u).pop();
      if (alias && alias.length >= 2) add(alias);
    }
  }
  return [...keys];
}
interface IndexedRow { row: ReferenceTemplateRow; keys: string[]; refusals: RegExp }
interface Hit {
  hits: IndexedRow[];
  name: string;
  /** The keys each row was found by, among those of the length that won: the clause is judged whole by them. */
  found: ReadonlyMap<IndexedRow, readonly string[]>;
}
/**
 * Rows a clause names. The longest matching name wins; equal best names are a real choice between rows.
 * `within` is the part of the clause a name is looked for in: when the clause says "古法羊腩煲的蒜", that is what
 * stands after 的, so the dish's own name is not searched for a row of its own (羊腩 is not what was named).
 */
function findRows(part: string, rows: IndexedRow[], within: string = part, spokenDish?: string): Hit | undefined {
  let best: IndexedRow[] = [], length = 0;
  for (const candidate of rows) {
    const longest = candidate.keys.reduce((max, key) => within.includes(key) ? Math.max(max, key.length) : max, 0);
    if (longest > length) { best = [candidate]; length = longest; }
    else if (longest && longest === length) best.push(candidate);
  }
  if (!best.length) return undefined;
  // "土豆咖喱鸡的蒜" names the dish, which settles a bare name that two dishes share. The dish is taken at its word:
  // when it has no row of that name ("土豆咖喱鸡的萝卜", the radish being the lamb dish's), no other dish's row is taken
  // instead. Words that only point ("刚才的萝卜") are not a dish, nor is a note of the row's own name ("带筋整块的羊腩").
  const said = spokenDish?.replace(FILLER_START, '');
  const dish = said && !FILLER.test(said.replaceAll('的', '')) && !best.some(entry => entry.keys.includes(said) || entry.row.label.includes(said)) ? said : undefined;
  const named = dish ? best.filter(candidate => candidate.row.dish.includes(dish)) : best;
  if (!named.length) return undefined;
  best = named;
  // The name as it was heard is a key that was found, never the row's first key of that length: "香菇粉" found
  // 冬菇（厨师称香菇） by its alias 香菇, and it is the alias that has to stand whole in the clause.
  const found = new Map<IndexedRow, readonly string[]>(best.map(entry => [entry, entry.keys.filter(key => key.length === length && within.includes(key))]));
  return { hits: best, name: found.get(best[0]!)![0] ?? best[0]!.row.label, found };
}
/** Words that only point or fill, or make a request of it ("这个羊腩", "刚才羊腩"). */
const FILLER_WORDS = '那个?|这个?|那|这|份|些|再|把|给|请|帮|我|我们|就|还|另外|然后|接着|最后|还有|和|跟|与|及|加|别的|其他的?|来|看看|说|一下|下|刚才|刚刚|刚|前面|上面|之前|后来|现在|啦|吧|啊|呢|呀|哦|嗯';
/** What may stand before a name in a clause without being part of it. */
const FILLER = new RegExp(`^(?:${FILLER_WORDS})+$`, 'u');
/** The same at the start of what was said before a name ("那个土豆咖喱鸡的萝卜"). */
const FILLER_START = new RegExp(`^(?:${FILLER_WORDS})+`, 'u');
/**
 * What may stand after a name in what is left of a clause: the particle of a phrase ("羊腩的参考量"), a pointing word
 * ("羊腩那个"), the row spoken of again as "it" ("羊腩把它的参考量…"), an adverb, a softening of more than one character
 * ("羊腩暂时不要…", "羊腩等一会儿再…"), or a refusal and the 了 it ends with ("羊腩先", "羊腩先别", "羊腩不要参考了"). Anything
 * else is the rest of a longer name.
 */
const TRAILING = /(?:的话|这里|这边|(?:这|那)一?[行条个]|暂时|暂且|现在|等一会儿|等会儿|等一下|这会儿|[的呀哦嗯啦嘛哈吧啊呢要先暂都也再还就不别用要必无没改动词来备称放记填是为都把将它了])+$/u;
/**
 * Whether the name found is only part of a longer name the cook said: "黑胡椒盐" is not the row 盐, and "萝卜叶" is not
 * the row 萝卜. What stands before the name must be nothing, a pointing word or a filler, or the dish it is spoken of
 * ("古法羊腩煲的羊腩"); what stands after it only `TRAILING`. A name followed by 的 speaks of the row named before it
 * ("刚才羊腩的…"), whatever stands before it. The end of a name is not judged when its amount could not be read whole
 * and its digits are still standing after it. When in doubt this asks: an unknown name waits for the cook, and a row is
 * never written on a guess.
 */
function insideLongerName(key: string, leftover: string, judgedEnd = true): boolean {
  const at = leftover.lastIndexOf(key);
  if (at < 0) return false;
  if (judgedEnd && leftover.slice(at + key.length).replace(TRAILING, '')) return true;
  if (at === 0) return false;
  if (leftover.slice(at + key.length).startsWith('的')) return false;
  const before = leftover.slice(0, at);
  return !/的$/u.test(before) && !FILLER.test(before);
}
/**
 * Of the rows a clause names, those a name of which stands whole in it, each judged by a key it was found by
 * (`judgedEnd` as for `insideLongerName`). A row found by an alias is judged by that alias: in "香菇粉" the alias
 * 香菇 does not stand whole, so the row 冬菇（厨师称香菇） is not named. The name of what is left is the key that stood whole.
 */
function wholeRows(found: Hit, leftover: string, judgedEnd: boolean): Hit | undefined {
  const whole: [IndexedRow, string][] = [];
  for (const entry of found.hits) {
    const key = found.found.get(entry)!.find(heard => !insideLongerName(heard, leftover, judgedEnd));
    if (key) whole.push([entry, key]);
  }
  return whole.length ? { hits: whole.map(([entry]) => entry), name: whole[0]![1], found: found.found } : undefined;
}
interface Scope {
  /** A date or a meal was named. */
  stated: boolean;
  /** A named day or meal is not one of the list's own, or needs today's date to be placed. */
  mismatch: boolean;
  /** The clause says a scope of its own, whether or not it can be placed: it is not about the whole list. */
  spoken: boolean;
  dates: Set<string>; meals: Set<MealType>;
  /**
   * The dates of a plain weekday the list has more than once, when no date was said: "周一" of a list with two Mondays
   * does not say which. They are in `dates` too, so a row used on one of them only is still that row whole.
   */
  unsettled: ReadonlySet<string>;
  covers: (date: string, meal: MealType) => boolean;
}
/** Every date and every meal named together must be the list's own slots: a meal the list has on no named day is off it. */
function offList(dates: Set<string>, meals: Set<MealType>, selection: ShoppingSelection[]): boolean {
  // A day named without a meal covers the slots the list has on that day. Only a meal that was named has to be one of them,
  // so a list of Monday lunch and Tuesday dinner is not asked for a Monday dinner nobody mentioned.
  if (!meals.size) return false;
  const days = dates.size ? [...dates] : [...new Set(selection.map(slot => slot.date))];
  return days.some(date => [...meals].some(meal => !selection.some(slot => slot.date === date && slot.mealType === meal)));
}
const NO_DATES: ReadonlySet<string> = new Set();
function scopeOf(dates: Set<string>, meals: Set<MealType>, selection: ShoppingSelection[], mismatch = false, unsettled: ReadonlySet<string> = NO_DATES): Scope {
  return {
    stated: dates.size > 0 || meals.size > 0,
    mismatch: mismatch || ((dates.size > 0 || meals.size > 0) && offList(dates, meals, selection)),
    spoken: dates.size > 0 || meals.size > 0 || mismatch,
    dates, meals, unsettled,
    covers: (date, meal) => (!dates.size || dates.has(date)) && (!meals.size || meals.has(meal)),
  };
}
/** One scope laid over another: date and meal are the overlay's where it states them, the base's otherwise. */
function combine(base: Scope, overlay: Scope, selection: ShoppingSelection[]): Scope {
  const dates = overlay.dates.size ? overlay.dates : base.dates;
  // A weekday left unsettled on either side stays unsettled while its dates are still the ones named.
  const unsettled = new Set([...dates].filter(date => base.unsettled.has(date) || overlay.unsettled.has(date)));
  return scopeOf(dates, overlay.meals.size ? overlay.meals : base.meals, selection, base.mismatch || overlay.mismatch, unsettled);
}
/**
 * The dates and meals a clause names, resolved against the list's own slots. A plain weekday is every date of
 * that weekday in the list; where that is more than one date and no date was said, it is left for the cook to settle.
 * A day that needs today's date is marked, never guessed.
 */
function readScope(text: string, selection: ShoppingSelection[]): Scope {
  // What the words name outright: a date, or every one of a weekday.
  const said = new Set<string>(), meals = new Set<MealType>();
  let rest = text, mismatch = false;
  for (const [pattern, read] of SPOKEN_DATES) {
    for (const match of [...rest.matchAll(pattern)]) {
      const spoken = read(match[1], match[2] ?? match[1]!);
      const hits = selection.filter(slot => (spoken.month === undefined || Number(slot.date.slice(5, 7)) === spoken.month)
        && Number(slot.date.slice(8, 10)) === spoken.day);
      if (!hits.length) mismatch = true;
      for (const slot of hits) said.add(slot.date);
      rest = rest.replace(match[0], ' ');
    }
  }
  for (const match of [...rest.matchAll(EVERY_WEEKDAY)]) {
    const hits = selection.filter(slot => weekdayOf(slot.date) === weekdayWord(match[1]!));
    if (!hits.length) mismatch = true;
    for (const slot of hits) said.add(slot.date);
    rest = rest.replace(match[0], ' ');
  }
  const dates = new Set(said), unsettled = new Set<string>();
  for (const match of [...rest.matchAll(WEEKDAY)]) {
    const hits = selection.filter(slot => weekdayOf(slot.date) === weekdayWord(match[1]!));
    if (!hits.length) mismatch = true;
    if (said.size) {
      // "12月14日周一": the weekday only agrees with the date already named and brings no other date.
      for (const slot of hits) if (said.has(slot.date)) dates.add(slot.date);
    } else if (hits.length > 1) {
      // A list with two Mondays: "周一" is the cook's to settle, by the date or by "每个周一".
      for (const slot of hits) { unsettled.add(slot.date); dates.add(slot.date); }
    } else if (hits.length) dates.add(hits[0]!.date);
    rest = rest.replace(match[0], ' ');
  }
  if (RELATIVE_DAY.test(rest)) mismatch = true;
  // `match`, not `test`: these patterns are global, and `test` would resume from where the last clause stopped.
  for (const [pattern, meal] of SPOKEN_MEALS) if (rest.match(pattern)) meals.add(meal);
  return scopeOf(dates, meals, selection, mismatch, unsettled);
}
/** Stands where a date, a weekday, a meal or "this list" was taken out of a clause, so the particle after it can go with it. */
const BLANKED = '\u0000';
/** The clause with its row number, dates, weekdays, meals and "this list" words removed: only an amount is left to read. */
function blankScope(text: string): string { return blankScopeWords(text.replace(ROW_NUMBER, ' ')); }
/** The clause with its dates, weekdays, meals and "this list" words removed, its row numbers left where they stand. */
function blankScopeWords(text: string): string {
  let rest = text;
  for (const [pattern] of SPOKEN_DATES) rest = rest.replace(pattern, BLANKED);
  // A day of another week, a plain weekday, or "tomorrow" cannot be read as an amount: the digit inside 下周二 or 周二 is part of the day.
  rest = rest.replace(EVERY_WEEKDAY, BLANKED).replace(WEEK_SHIFT, BLANKED).replace(WEEKDAY, BLANKED).replace(new RegExp(RELATIVE_DAY.source, 'gu'), BLANKED);
  for (const [pattern] of SPOKEN_MEALS) rest = rest.replace(pattern, BLANKED);
  return rest.replace(THIS_LIST, BLANKED);
}
/** What is left of a clause once its amount and the words of a request are gone: a name, or nothing. */
function leftoverName(scan: string, span: [number, number] | undefined): string {
  const name = (span ? scan.slice(0, span[0]) + scan.slice(span[1]) : scan)
    // "周一的牛肉": the 的 belongs to the day that was taken out, not to the name the cook said.
    .replace(new RegExp(`${BLANKED}\\s*的`, 'gu'), '')
    .replace(REQUEST_WORDS, '').replace(OTHER_ASKS, '').replace(/[\s,，。；;:：、!！?？\u0000]/gu, '');
  // Only the words of a request are left: nothing names a row.
  if (ONLY_REQUEST.test(name)) return '';
  // A character that opens a name as well as a request ("麻" before the row 油) stays on the name, so the longer name
  // is read as the longer name it is, never as that row.
  return name.replace(OPENING_REQUEST, '').replace(CLOSING_REQUEST, '');
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

interface RowRequest { operation: 'set' | 'clear'; amount: QuantityParse }
interface Read { reasons: ReferenceReasonCode[]; quantity?: Quantity; suggestion?: Quantity; amount?: number }
/** Judge an amount alone: can it be saved, and if not, what is missing? */
function readAmount(amount: QuantityParse): Read {
  // Two amounts were said where one was meant: the cook says which, and nothing is read as the first.
  if (amount.kind === 'invalid' && amount.why === 'multiple') return { reasons: ['ambiguous-amount'] };
  if (amount.kind === 'invalid' || amount.kind === 'none') return { reasons: ['invalid-quantity'] };
  if (amount.kind === 'vague') return { reasons: ['vague-amount'] };
  if (!(amount.value > 0) || !Number.isFinite(amount.value)) return { reasons: ['invalid-quantity'], amount: amount.value };
  const reasons: ReferenceReasonCode[] = [];
  if (!amount.unit && !amount.unconfirmed) reasons.push('missing-unit');
  if (amount.unconfirmed) reasons.push('unit-unconfirmed');
  return {
    reasons,
    ...(amount.unit && !amount.unconfirmed ? { quantity: { value: amount.value, unit: amount.unit } } : {}),
    ...(amount.unconfirmed ? { suggestion: amount.suggestion } : {}),
    ...(!amount.unit || amount.unconfirmed ? { amount: amount.value } : {}),
  };
}
/** Meals in the order a cook reads them; the projection's own key order puts dinner before lunch. */
const MEAL_RANK: Record<MealType, number> = { breakfast: 0, lunch: 1, dinner: 2 };
/**
 * Judge one request against one known row. Returns null when it would change nothing
 * (the caller turns that into a note), otherwise the change with its status.
 */
function judge(row: ReferenceTemplateRow, request: RowRequest, options: {
  stored: ShoppingReference | null; uses: ReferenceUse[]; scope: Scope | null; origin: ShoppingReferenceOrigin; quote: string;
  extra?: ReferenceReasonCode[];
}): ReferenceChange | null {
  const read = request.operation === 'set' ? readAmount(request.amount) : { reasons: [] as ReferenceReasonCode[] };
  const reasons = [...read.reasons, ...(options.extra ?? [])];
  const { uses, scope } = options;
  let wider: ReferenceChangeUse[] | undefined;
  if (scope?.mismatch) reasons.push('scope-mismatch');
  if (scope?.stated && uses.length) {
    // A weekday the list has more than once, said without a date, settles nothing for a row that stands on two of its
    // dates: which Monday was meant is the cook's to say. A row used on one of those dates only is that row whole.
    const across = new Set(uses.map(use => use.date).filter(date => scope.unsettled.has(date)));
    const askDay = across.size > 1;
    if (askDay) reasons.push('ambiguous-day');
    // A reference is one number for the whole row, so the spoken scope must cover everywhere the row is used,
    // whether the row is being set or cleared: clearing "lunch only" would also take away what dinner stands for.
    const covers = (use: ReferenceUse) => scope.covers(use.date, use.mealType) && !(askDay && scope.unsettled.has(use.date));
    const covered = uses.filter(covers).length;
    if (!askDay && !covered) reasons.push('scope-mismatch');
    else if (!askDay && covered < uses.length) reasons.push('row-scope-wider');
    // The row is opened up so the cook sees every meal it stands for before confirming the whole row.
    if (covered < uses.length) wider = uses.map(use => ({ ...use, covered: covers(use) }))
      .sort((a, b) => a.date.localeCompare(b.date, 'en') || MEAL_RANK[a.mealType] - MEAL_RANK[b.mealType] || a.dish.localeCompare(b.dish, 'en'));
  }
  const ordered = orderReasons(reasons);
  // A saved amount comes back from the service with its keys in the schema's order, the heard one in the parser's: the
  // same amount is the same amount. Offered as a change, it would only be refused at the confirm as nothing to save.
  if (!ordered.length && (request.operation === 'set' ? canonical(options.stored?.quantity) === canonical(read.quantity) : !options.stored?.quantity)) return null;
  return {
    ingredientRef: row.ingredientRef, ...(row.snapshotRefs ? { snapshotRefs: [...row.snapshotRefs] } : {}),
    operation: request.operation, ...(read.quantity ? { quantity: read.quantity } : {}),
    origin: options.origin, status: statusOf(ordered), reasons: ordered,
    before: options.stored ? clone(options.stored) : null,
    row: row.row, dish: row.dish, label: row.label,
    ...(read.suggestion ? { suggestion: read.suggestion } : {}), ...(read.amount !== undefined ? { amount: read.amount } : {}),
    quote: options.quote,
    ...(wider ? { uses: wider } : {}),
  };
}

/** For a name that several rows share, the row the cook meant: by the name as it was heard, and the row's number. */
export type ReferencePicks = Record<string, number>;

/**
 * What a transcript and a filled sheet would change, read against the saved list the template came from.
 * Nothing here writes. Every request ends as a `ready` change, a change waiting for an answer, a
 * rejected one, or a note; `ready` on a preview means a confirm may save all of it and nothing else.
 *
 * The words are read clause by clause. A date or a meal qualifies the clause it is in and the clauses after
 * it in the same sentence. A clause that names a row the list does not have never falls back on the row
 * named before it. `picks` settles a name that several rows share; the row picked is then judged exactly
 * as if the words had named it, under the scope they stated.
 */
export function previewReferenceChanges(template: ReferenceTemplate, transcript: string | undefined, context: ReferenceContext, picks: ReferencePicks = {}): ReferencePreview {
  if (!template || template.format !== REFERENCE_DRAFT_FORMAT || !Array.isArray(template.items)) {
    throw new TeamMealsError('invalid-template', '这不是导出的录入模板（shopping-reference-draft/1）');
  }
  const stored = new Map(context.stored.items.map(item => [item.ingredientRef, item.reference ?? null]));
  const usesFor = (ref: Id): ReferenceUse[] => own(context.uses, ref) ?? [];
  const rows: IndexedRow[] = template.items.map(row => { const keys = rowKeys(row.label); return { row, keys, refusals: refusalsOf(keys) }; });
  // Every name the list has with every row that has it, the longest first, by which the rows a withdrawal names are found.
  const sharing = new Map<string, IndexedRow[]>();
  for (const row of rows) for (const key of row.keys) { const named = sharing.get(key); if (named) named.push(row); else sharing.set(key, [row]); }
  const nameIndex: NameIndex = [...sharing].sort((left, right) => right[0].length - left[0].length);
  const changes: ReferenceChange[] = [], notes: ReferenceNote[] = [];
  /**
   * The row a clause that takes back is said of, among the rows its name may be, and the requests of this draft it takes
   * back. A name of one row is that row, with every request made of it. A name several rows share is the one of them this
   * draft asked for ("土豆咖喱鸡的蒜参考三公斤，蒜不要" takes back the curry's garlic, and names no other garlic as kept), a
   * request that said the name and still waits for its row included. With requests of more than one of them it is not said
   * which is meant (`undefined`): nothing is taken back on a guess. With none, nothing is taken back and no row is named.
   */
  const settle = (named: readonly IndexedRow[]): { ingredientRef?: Id; asked: ReferenceChange[] } | undefined => {
    const refs = new Set(named.map(entry => entry.row.ingredientRef));
    const asked = changes.filter(change => change.ingredientRef ? refs.has(change.ingredientRef)
      : refs.size > 1 && !!change.candidates?.length && change.candidates.every(candidate => refs.has(candidate.ingredientRef)));
    if (new Set<unknown>(asked.map(change => change.ingredientRef || change)).size > 1) return undefined;
    const ingredientRef = refs.size === 1 ? named[0]!.row.ingredientRef : asked[0]?.ingredientRef;
    return { ...(ingredientRef ? { ingredientRef } : {}), asked };
  };
  const cancelNote = (quote: string): void => { if (!notes.some(note => note.code === 'cancel')) notes.push({ code: 'cancel', quote }); };
  const selection = template.basis.selection;
  // With no date and no meal named, a clause is about the whole list.
  const whole = readScope('', selection);
  /** Only a row offered for that very name counts; a pick for anything else settles nothing. */
  const pickedRow = (hit: Hit): Hit => {
    if (hit.hits.length < 2) return hit;
    const chosen = hit.hits.find(entry => picks[hit.name] === entry.row.row);
    return chosen ? { hits: [chosen], name: hit.name, found: hit.found } : hit;
  };
  /** What is asked of no row at all is a change waiting for an answer, never only a note: the preview cannot be confirmed past it. */
  const unnamed = (label: string, amount: QuantityParse, clear: boolean, quote: string, scope?: Scope): void => {
    const read = clear ? { reasons: [] as ReferenceReasonCode[] } : readAmount(amount);
    const reasons = orderReasons([label ? 'unknown-ingredient' : 'missing-target', ...read.reasons,
      ...(scope?.unsettled.size ? ['ambiguous-day' as const] : [])]);
    changes.push({
      ingredientRef: '', operation: clear ? 'clear' : 'set', origin: 'dictation', status: statusOf(reasons), reasons,
      before: null, row: 0, dish: '', label,
      ...(read.quantity ? { quantity: read.quantity } : {}), ...(read.suggestion ? { suggestion: read.suggestion } : {}),
      ...(read.amount !== undefined ? { amount: read.amount } : {}),
      quote,
    });
  };
  // The row a bare amount is for, with the scope that row was named under; and a name the list does not have,
  // which the bare amount right after it is asked of instead.
  let target: { hit: Hit; scope: Scope } | undefined, stranger: string | undefined;
  // What the clause before asked, of the requests still in the draft; and a withdrawal said after a request that was not
  // made right before it. It is not said which request is withdrawn then, and nothing of the draft is confirmed on a guess.
  let askedSeen = new Set<ReferenceChange>(), waitsForCook = false;
  // The amount of the clause right before, when that clause was a bare amount ("羊腩五公斤，五公斤"): a withdrawal on its
  // own behind it says that amount again.
  let bareBefore: Quantity | undefined;

  for (const raw of (transcript ?? '').normalize('NFKC').split(/(?<=[。！？;!?])/u)) {
    const sentence = raw.trim();
    if (!sentence) continue;
    const quote = sentence.replace(/[。！？;!?]+$/u, '').trim();
    // A date or a meal stated in one clause holds for the clauses after it, and for this sentence only.
    let opening: Scope | undefined;
    bareBefore = undefined;
    for (const part of quote.split(',').map(piece => piece.trim()).filter(Boolean)) {
      const scan = blankScope(part);
      // A breath the transcription put between words ("重新 说", "取 消", "这 两个不要") is no word: what a clause takes back,
      // its day and its meal are read from it without them. An amount is still read from the clause as it was said, so two
      // numbers a breath apart are never read as one.
      const flat = part.replace(/\s+/gu, '');
      const askedBefore = changes.filter(change => !askedSeen.has(change));
      askedSeen = new Set(changes);
      const number = ROW_NUMBER.exec(part);
      const indexed = number ? rows[Number(number[1]) - 1] : undefined;
      const own = readScope(flat, selection);
      // "第4行" names a row outright; anything else is read by its names.
      const amount = parseQuantity(scan);
      const wantsAmount = amount.kind !== 'none';
      const clear = CLEAR.test(part) && !wantsAmount;
      const leftover = leftoverName(scan, amount.kind === 'number' ? amount.span : undefined);
      // "古法羊腩煲的蒜" names the row after 的. The dish before it is not searched for a name of its own.
      const dish = DISH_PHRASE.exec(leftover);
      const found: Hit | undefined = number ? (indexed ? { hits: [indexed], name: indexed.row.label, found: new Map<IndexedRow, readonly string[]>([[indexed, [indexed.row.label]]]) } : undefined)
        : findRows(part, rows, dish?.[2] ? dish[2] : part, dish?.[1]);
      // A name is not read inside a longer one: "黑胡椒盐" is a name the list does not have, never the row 盐; "萝卜叶"
      // is never the row 萝卜. Each row is judged by a name it was found by, an alias included. The end of a name is
      // judged only when its amount was read whole, or none was asked.
      const stood = found ? wholeRows(found, leftover, amount.kind === 'number' || amount.kind === 'none') : undefined;
      const hit = stood ? pickedRow(stood) : undefined;
      if (hit) stranger = undefined;
      // The clause names a row by its number or by a name, whether or not the list has it.
      const named = !!number || leftover !== '';
      // The clause before, when it was a bare amount; then what this clause is for the one after it.
      const amountSaidAlone = bareBefore;
      bareBefore = wantsAmount && amount.kind === 'number' && !hit && !named && !CLEAR.test(part) ? readAmount(amount).quantity : undefined;
      // A clause's own date and meal are laid over the sentence's opening ones. With none of its own, a row it
      // names takes the opening scope, and a bare amount takes the scope its row was named under.
      const scope = own.spoken ? combine(opening ?? own, own, selection)
        : hit ? (opening ?? whole)
        : target ? combine(target.scope, opening ?? target.scope, selection)
        : (opening ?? whole);
      if (own.spoken) opening = scope;
      // "每个周一" names a day; it is not "每个" of a per-serving quantity.
      if (RECIPE_LANE.test(part.replace(EVERY_WEEKDAY, ' '))) { notes.push({ code: 'recipe-quantity', quote }); continue; }
      if (ORIGINAL_LANE.test(part)) { notes.push({ code: 'original-recipe', quote }); continue; }
      // "买三公斤羊腩" is a purchase instruction, however definite its amount: it never sets what this list refers to.
      if (PURCHASE.test(part) && !part.match(REQUEST_WORDS)) {
        // A status said of a row ("羊腩已经买了") still names it for a bare amount after it; an instruction of its own does not.
        if (!wantsAmount && hit) target = { hit, scope };
        notes.push({ code: 'purchase-status', quote }); continue;
      }
      // "算了" withdraws everything not yet confirmed; it never touches what is saved.
      if (CANCEL_ALL.test(flat) && !hit && !wantsAmount) {
        if (changes.length) changes.splice(0);
        cancelNote(quote);
        target = undefined;
        continue;
      }
      // A refused request is a keep whatever amount follows the refusal; "先不改" is one only when no amount is asked.
      // The refusal is read up to the action it is said of, with what may stand between the two for the rows named.
      // It is also a refusal when it is said right after the amount ("羊腩五公斤不要").
      const refusing = (hit ? hit.hits.some(entry => entry.refusals.test(part)) : unnamedRefusals().test(part))
        || refusedAfterAmount(scan, amount.kind === 'number' ? amount.span : undefined);
      // What a clause that takes back is said of, read once and judged against the draft below, whatever its words. An
      // amount refused in a clause that is nothing but refusals and amounts ("不要五公斤", "别再来五公斤", "不要五公斤了不要
      // 五公斤") says again the amount of the request it takes back; so does one in words that are none of those shapes
      // ("五公斤的话不要"), naming no row and no action: a refusal of an amount is never a keep beside a request left ready.
      // A count that only points ("这两个都不要") is left out of the clause first, and is never that amount; a clause that
      // asked for an amount otherwise, or that refused an action, is not read as a withdrawal of rows or of the request
      // before it. A bare amount in the clause right before is an amount said again in a clause of its own: a withdrawal on
      // its own behind it ("羊腩五公斤，五公斤，不要") takes back the request for that amount.
      const pointed = flat.replace(COUNTING, '');
      // A clause that names no row and is nothing but refusals and the amounts they refuse, whatever words it is said with
      // and whether the refusals are ones the actions refused are read by: it is read here. The amounts, each said once
      // however many times it is said.
      const unnamedRefusal = pointed === flat && refusing && !hit;
      const refused = pointed === flat && wantsAmount && !hit
        ? [...new Map((amountsRefused(scan) ?? []).map(quantity => [canonical(quantity), quantity])).values()] : undefined;
      // In words that are none of the shapes the amounts refused are read by, with no word of request or of an action: the refusal still says again an amount, and it is judged against the draft all the same.
      const plain = unnamedRefusal && !part.match(REQUEST_WORDS) && !CLEAR.test(part) && !KEEP.test(part);
      const again = refused?.length === 1 ? refused[0] : plain && amount.kind === 'number' ? readAmount(amount).quantity : undefined;
      // A withdrawal of rows said by their numbers ("第7行和第8行都不要"): the digits of a second number are no amount asked.
      const numbered = (flat.match(ROW_NUMBERS)?.length ?? 0) > 1 && WITHDRAWAL_WORD.test(flat);
      const said = numbered ? flat : pointed === flat ? (!wantsAmount && !refusing ? flat : undefined) : (!clear ? pointed : undefined);
      // A date, a meal or "这次" said with it only says when the row is used ("午餐羊腩不要", "十二月十四日午餐的羊腩不要"): a
      // reference is one for the whole row, so the withdrawal is read without them. A breath the transcription put between its
      // words ("土豆咖喱鸡 的 蒜不要") is read as a request reads it (`leftoverName`): it is no word, and it divides no name.
      const heard = said === undefined ? undefined : blankScopeWords(said).replace(/\s+/gu, '');
      const ofRows = heard === undefined ? undefined : rowsWithdrawn(heard, nameIndex, rows, picks);
      const bare = heard !== undefined && bareWithdrawal(heard);
      // Said on its own with a day or a meal that is not the whole list ("午餐不要" of a list of lunch and dinner, "明天不要"),
      // it may be said of a request other than the one right before it: which is meant is not said.
      const partly = bare && own.spoken && (scope.mismatch || !selection.every(slot => scope.covers(slot.date, slot.mealType)));
      const withdrawal: Withdrawal | undefined = again ? { of: 'amount', quantity: again }
        : ofRows && ofRows !== UNREAD_WITHDRAWAL && ofRows !== UNREAD_NAMED ? { of: 'rows', names: ofRows }
        : bare && !partly ? (WITHDRAWAL_ALL.test(flat) || WITHDRAWAL_EVERY.test(flat) ? { of: 'all' }
          : amountSaidAlone ? { of: 'amount', quantity: amountSaidAlone } : { of: 'last' })
        : undefined;
      // A withdrawal that points at rows of the list and cannot be read whole ("萝卜和香菇粉不要", "羊腩加萝卜不要"; a row named
      // whole beside words that are not read, when the clause asks for no change of its own), that takes back two amounts in
      // one clause ("不要五公斤不要三公斤"), or that is said on its own of part of the list: which are meant is not said, and
      // nothing of the draft is confirmed on a guess. With nothing asked there is nothing it could take back wrongly, so nothing waits.
      const unread = ofRows === UNREAD_WITHDRAWAL || (ofRows === UNREAD_NAMED && !clear && !flat.match(REQUEST_WORDS));
      if (unread || partly || (refused && new Set(refused.map(canonical)).size > 1)) {
        if (changes.length) waitsForCook = true;
        target = undefined;
        continue;
      }
      if (withdrawal) {
        // Said of rows ("羊腩五公斤，羊腩不要", "羊腩五公斤，萝卜不要"): their requests are taken back and the rows named as
        // kept, whatever else was asked: the rows are said, so nothing is guessed. A name several rows share is the one of
        // them this draft asked for (`settle`); asked of more than one of them, it is not said which, nothing of the clause
        // is taken back, and the sentence waits for the cook. Said of every request ("都不要了") or of the whole draft
        // ("取消"), it is as "算了".
        if (withdrawal.of === 'rows') {
          const settled = withdrawal.names.map(settle);
          if (settled.every((entry): entry is NonNullable<typeof entry> => !!entry)) {
            const kept = new Set<string>();
            for (const { ingredientRef, asked } of settled) {
              for (const change of asked) if (changes.includes(change)) changes.splice(changes.indexOf(change), 1);
              if (kept.has(ingredientRef ?? '')) continue;
              kept.add(ingredientRef ?? '');
              notes.push({ code: 'keep', ...(ingredientRef ? { ingredientRef } : {}), quote });
            }
          } else if (changes.length) waitsForCook = true;
          stranger = undefined;
        } else if (withdrawal.of === 'all') {
          changes.splice(0);
          cancelNote(quote);
        } else {
          // Said on its own, it takes back the request made right before it, the way "萝卜先不改" takes back an earlier
          // request for its row. Said again with its amount, it takes back the one request that asked for that amount,
          // whichever row made it. With two requests of one amount, with none made of it while something else was asked, or
          // with a request made earlier that was not made right before it, it is not said which one is meant: nothing of
          // the draft is confirmed on a guess, and the sentence waits for the cook. With nothing asked there is nothing it
          // can take back: it asks nothing.
          const same = withdrawal.of === 'amount'
            ? changes.filter(change => change.quantity && canonical(change.quantity) === canonical(withdrawal.quantity))
            : askedBefore;
          // The requests of one row for one amount are one request, made once or said again in a clause of its own.
          if (new Set(same.map(change => `${change.ingredientRef}|${change.quantity ? canonical(change.quantity) : ''}`)).size === 1) {
            const withdrawn = same[0]!;
            for (const change of [...same]) changes.splice(changes.indexOf(change), 1);
            notes.push({ code: 'keep', ...(withdrawn.ingredientRef ? { ingredientRef: withdrawn.ingredientRef } : {}), quote });
          } else if (changes.length) waitsForCook = true;
          else if (withdrawal.of === 'amount') notes.push({ code: 'keep', quote });
        }
        target = undefined;
        continue;
      }
      if (((KEEP.test(part) && !CLEAR.test(part)) || refusing) && (!wantsAmount || refusing)) {
        // "萝卜先不改": nothing is asked of this row, and an earlier request for it in this draft is withdrawn too. A name
        // several rows share is settled against the draft as a withdrawal's is ("蒜先别清除", "蒜不要三公斤"); asked of more
        // than one of them, nothing is taken back and the sentence waits. It is not what a bare amount after it is for either.
        const taken = hit ? settle(hit.hits) : { asked: [] as ReferenceChange[] };
        target = undefined;
        if (!taken) {
          if (changes.length) waitsForCook = true;
          continue;
        }
        for (const change of taken.asked) changes.splice(changes.indexOf(change), 1);
        // A refusal of an amount in a shape that is read by none of the above ("不要五公斤和三公斤"), naming no row and no
        // action: it is not said which request it takes back, and none is left ready on a guess.
        if (!taken.ingredientRef && plain && wantsAmount && amount.kind !== 'vague' && changes.length) waitsForCook = true;
        notes.push({ code: 'keep', ...(taken.ingredientRef ? { ingredientRef: taken.ingredientRef } : {}), quote });
        continue;
      }
      if (!wantsAmount && !clear) {
        // A name on its own only sets the target for what follows. A name the list does not have ends that target
        // instead of leaving the row named before it open: the amount after it is asked of this name, never of that row.
        if (hit) target = { hit, scope };
        else if (named) { target = undefined; stranger = number ? `第 ${number[1]} 行` : leftover; }
        continue;
      }
      // A clause that names something the list does not have is about that, never about the row named before it.
      const chosen = hit ?? (named ? undefined : target?.hit);
      if (hit) target = { hit, scope };
      if (!chosen) {
        const asked = named ? (number ? `第 ${number[1]} 行` : leftover) : stranger;
        stranger = undefined;
        unnamed(asked ?? '', amount, clear, quote, scope); continue;
      }
      if (chosen.hits.length > 1) {
        const read = clear ? { reasons: [] as ReferenceReasonCode[] } : readAmount(amount);
        changes.push({
          ingredientRef: '', operation: clear ? 'clear' : 'set', origin: 'dictation',
          status: statusOf(['ambiguous-row', ...read.reasons]), reasons: orderReasons(['ambiguous-row', ...read.reasons]),
          before: null, row: 0, dish: '', label: chosen.name,
          ...(read.quantity ? { quantity: read.quantity } : {}), ...(read.suggestion ? { suggestion: read.suggestion } : {}),
          ...(read.amount !== undefined ? { amount: read.amount } : {}),
          candidates: chosen.hits.map(({ row }) => ({ row: row.row, dish: row.dish, label: row.label, ingredientRef: row.ingredientRef,
            ...(row.snapshotRefs ? { snapshotRefs: [...row.snapshotRefs] } : {}) })),
          quote,
        });
        continue;
      }
      const row = chosen.hits[0]!.row;
      // A negation and a change of this row are said in one clause, and it is not said which change the negation is of:
      // "不要改清除", "不是参考三公斤", "羊腩不是三公斤". That is not read on a guess: the change waits for the cook, and
      // nothing is cleared or set. It is the same with no word of request as with one: an amount is said as plainly
      // without it. A 不 or a 别 inside the row's own name, or the dish's, is no refusal.
      const outside = [...chosen.found.get(chosen.hits[0]!) ?? [], ...(dish?.[1] ? [dish[1]] : [])].reduce((text, key) => text.replace(key, ' '), part);
      const unclear = !refusing && NEGATION_WORD.test(outside);
      const judged = judge(row, { operation: clear ? 'clear' : 'set', amount },
        { stored: stored.get(row.ingredientRef) ?? null, uses: usesFor(row.ingredientRef), scope, origin: 'dictation', quote, ...(unclear ? { extra: ['unclear-request'] } : {}) });
      if (judged) {
        changes.push(judged);
        // A request made for a row this sentence kept a moment before ("羊腩和萝卜不要，羊腩五公斤") is the cook's last word
        // on it: the keep said before is not left beside it.
        const kept = notes.findIndex(note => note.code === 'keep' && note.ingredientRef === row.ingredientRef && note.quote === quote);
        if (kept >= 0) notes.splice(kept, 1);
      } else notes.push({ code: 'unchanged', ingredientRef: row.ingredientRef, quote });
    }
  }

  // The typed path: whatever the sheet's own fill columns hold.
  const answered = new Set<string>();
  for (const item of template.items) {
    if (item.operation === 'keep') continue;
    const quantity = item.quantity;
    const amount: QuantityParse = item.operation === 'set' && isReferenceQuantity(quantity)
      ? { kind: 'number', value: quantity.value, unit: quantity.unit, unconfirmed: false, span: [0, 0] }
      : { kind: 'invalid', why: 'number' };
    // A clear with a number typed beside it is not a clear; say so instead of guessing which one was meant.
    const judged = judge(item, { operation: item.operation, amount },
      { stored: stored.get(item.ingredientRef) ?? null, uses: usesFor(item.ingredientRef), scope: null, origin: 'manual', quote: '',
        extra: item.operation === 'clear' && quantity ? ['invalid-quantity'] : [] });
    if (judged) changes.push(judged);
    else notes.push({ code: 'unchanged', ingredientRef: item.ingredientRef, quote: '' });
    // A valid typed row is an answer for its row, whether it changes the saved value or repeats it.
    if (!judged || judged.status === 'ready') answered.add(item.ingredientRef);
  }
  // A row answered by hand settles what the words left open for it: a missing unit, a unit to convert, a name two
  // rows share. That spoken request leaves the preview; what the words could save on their own is never overwritten.
  for (let index = changes.length - 1; index >= 0; index--) {
    const spoken = changes[index]!;
    if (spoken.status === 'ready' || !(spoken.ingredientRef ? answered.has(spoken.ingredientRef)
      : (spoken.candidates ?? []).some(candidate => answered.has(candidate.ingredientRef)))) continue;
    changes.splice(index, 1);
  }

  // Two saveable answers for one row, by voice or by hand, are a question, never a last-write-wins.
  // A request that is still waiting for its unit or its row blocks the whole preview on its own.
  const saveable = new Map<string, number>();
  for (const change of changes) if (change.ingredientRef && change.status === 'ready') saveable.set(change.ingredientRef, (saveable.get(change.ingredientRef) ?? 0) + 1);
  for (const change of changes) {
    if (!change.ingredientRef || (saveable.get(change.ingredientRef) ?? 0) < 2) continue;
    change.reasons = orderReasons([...change.reasons, 'duplicate-target']);
    change.status = statusOf(change.reasons);
  }
  if (waitsForCook) for (const change of changes) {
    change.reasons = orderReasons([...change.reasons, 'unclear-request']);
    change.status = statusOf(change.reasons);
  }
  return {
    format: REFERENCE_PREVIEW_FORMAT, listId: template.listId, shoppingListVersion: template.shoppingListVersion,
    expectedBlobSha: template.expectedBlobSha, basis: normalizedBasis(template.basis),
    ready: changes.length > 0 && changes.every(change => change.status === 'ready'),
    changes, notes,
  };
}

/** What the binding reads of a row: a preview's ready rows and a confirm's submitted rows both fit. */
interface BoundRow { ingredientRef: Id | ''; snapshotRefs?: Id[]; operation: 'set' | 'clear'; quantity?: Quantity; before: ShoppingReference | null }
/** The whole verdict of a preview: whether it was ready throughout, and every requested row with how it stood. */
interface Verdict { ready: boolean; rows: readonly { ingredientRef: string | null; snapshotRefs: readonly string[]; operation: string; status: string }[] }
/** One requested row, named by what a confirm may repeat. */
const verdictRow = (change: { ingredientRef?: string | null; snapshotRefs?: readonly string[]; operation: string; status: string }): Verdict['rows'][number] =>
  ({ ingredientRef: change.ingredientRef ?? null, snapshotRefs: [...(change.snapshotRefs ?? [])].sort(), operation: change.operation, status: change.status });

/** The exact text a confirm is bound to: the list, its blob and basis, and every row that may be written. */
function bindingText(list: { id: Id; shoppingListVersion: ShoppingList['shoppingListVersion']; basis: ShoppingBasis }, expectedBlobSha: string, rows: readonly BoundRow[], verdict: Verdict): string {
  const stored = (reference: ShoppingReference | null): unknown => reference
    ? { revision: reference.revision, ...(reference.quantity ? { quantity: { value: reference.quantity.value, unit: reference.quantity.unit } } : {}) } : null;
  return canonical({
    format: BINDING_FORMAT, listId: list.id, shoppingListVersion: list.shoppingListVersion, expectedBlobSha, basis: normalizedBasis(list.basis),
    changes: rows.map(row => ({
      ingredientRef: row.ingredientRef, ...(row.snapshotRefs ? { snapshotRefs: [...row.snapshotRefs].sort() } : {}),
      operation: row.operation, ...(row.quantity ? { quantity: { value: row.quantity.value, unit: row.quantity.unit } } : {}),
      before: stored(row.before),
    })),
    // The whole verdict is bound too. A confirm repeats it as ready throughout, so a preview with a waiting row never matches.
    verdict: { ready: verdict.ready, rows: verdict.rows },
  });
}
export function referencePreviewBinding(preview: ReferencePreview): string {
  return bindingText({ id: preview.listId, shoppingListVersion: preview.shoppingListVersion, basis: preview.basis }, preview.expectedBlobSha,
    preview.changes.filter(change => change.status === 'ready'), { ready: preview.ready, rows: preview.changes.map(verdictRow) });
}

/**
 * The binding a confirm must carry, rebuilt from what is saved now: the same text the preview's ready
 * rows produced, so a confirm that was edited after the preview no longer matches its digest.
 */
export function referenceConfirmBinding(list: ShoppingList, changes: ReferenceChangeInput[], expectedBlobSha: string): string {
  const saved = new Map(list.items.map(item => [item.ingredientRef, item.reference ?? null]));
  return bindingText(list, expectedBlobSha, changes.map(change => ({ ...change, before: saved.get(change.ingredientRef) ?? null })),
    { ready: true, rows: changes.map(change => verdictRow({ ...change, status: 'ready' })) });
}
/** Everything a confirm carries, as the text its request digest is taken over. */
export interface ReferenceRequestBindingInput {
  listId: Id;
  shoppingListVersion: ShoppingList['shoppingListVersion'];
  basis: ShoppingBasis;
  expectedBlobSha: string;
  requestId: string;
  previewDigest: string;
  changes: ReferenceChangeInput[];
}
/**
 * One text for a whole confirm: the list, its version, the basis, the blob, the key, the preview digest and the
 * rows. A receipt keeps the digest of this text and no rows, so a list does not grow with its confirms.
 */
export function referenceRequestBinding(input: ReferenceRequestBindingInput): string {
  return canonical({
    format: REFERENCE_REQUEST_FORMAT, listId: input.listId, shoppingListVersion: input.shoppingListVersion, basis: normalizedBasis(input.basis),
    expectedBlobSha: input.expectedBlobSha, requestId: input.requestId, previewDigest: input.previewDigest,
    changes: input.changes.map(change => ({
      ingredientRef: change.ingredientRef, ...(change.snapshotRefs ? { snapshotRefs: sortedRefs(change.snapshotRefs) } : {}),
      operation: change.operation, ...(change.quantity ? { quantity: { value: change.quantity.value, unit: change.quantity.unit } } : {}),
    })),
  });
}

// ---------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------

/** A positive number in a canonical unit: the only kind of amount a reference may hold. */
type DefiniteQuantity = Quantity & { value: number };
const isReferenceQuantity = (quantity: unknown): quantity is DefiniteQuantity => {
  if (!quantity || typeof quantity !== 'object') return false;
  const { value, unit } = quantity as Quantity;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && REFERENCE_UNITS.some(candidate => candidate === unit);
};

/**
 * Check a confirm's rows against the saved list and find each one. The rows of a new request are checked here;
 * a retry is answered from its receipt instead, whatever has since become of its rows.
 */
export function locateReferenceChanges(list: ShoppingList, changes: ReferenceChangeInput[], requestId: string): { item: ShoppingItem; change: ReferenceChangeInput }[] {
  if (typeof requestId !== 'string' || !REFERENCE_REQUEST_ID.test(requestId)) {
    throw new TeamMealsError('invalid-request', '请求 ID 要 8 到 128 位，只能用字母、数字、点、下划线、冒号和短横线');
  }
  if (!Array.isArray(changes) || !changes.length) throw new TeamMealsError('empty-changes', '没有要保存的行');
  const position = (item: ShoppingItem): string => `第 ${list.items.indexOf(item) + 1} 行`;
  const seen = new Set<string>();
  return changes.map(change => {
    const item = list.items.find(candidate => candidate.ingredientRef === change?.ingredientRef);
    if (!item) throw new TeamMealsError('row-missing', `这一行不在清单里：${String(change?.ingredientRef)}`);
    // The row key alone is not enough: the members behind it must be exactly the ones the sheet showed.
    if (!sameJson(sortedRefs(change.snapshotRefs), sortedRefs(list.shoppingListVersion === '2' ? item.snapshotRefs : undefined))) {
      throw new TeamMealsError('row-changed', `${position(item)}的成员快照和清单不一致：行可能被拆分或合并，请重新导出模板`);
    }
    if (seen.has(item.ingredientRef)) throw new TeamMealsError('duplicate-row', `${position(item)}提交了两次`);
    seen.add(item.ingredientRef);
    if (change.operation === 'set') {
      if (!isReferenceQuantity(change.quantity)) throw new TeamMealsError('invalid-quantity', `${position(item)}要保存一个正数和一个规范单位`);
    } else if (change.operation === 'clear') {
      if (change.quantity !== undefined && change.quantity !== null) throw new TeamMealsError('invalid-quantity', `${position(item)}清除时不能带数量`);
    } else throw new TeamMealsError('invalid-request', `${position(item)}的操作只能是 set 或 clear`);
    return { item, change };
  });
}

/**
 * The binding every confirm carries. Both parts must be there, or a receipt could not be matched to what it
 * recorded; their shape is the route's to check before the rows ever reach here.
 */
function readBinding(binding: ReferenceConfirmBinding): ReferenceConfirmBinding {
  const { previewDigest, expectedBlobSha, requestDigest } = binding ?? {};
  if (typeof previewDigest !== 'string' || !previewDigest || typeof expectedBlobSha !== 'string' || !expectedBlobSha
    || typeof requestDigest !== 'string' || !requestDigest) {
    throw new TeamMealsError('invalid-request', '确认要带预览摘要、切表时的 blob 和请求摘要');
  }
  return { previewDigest, expectedBlobSha, requestDigest };
}

/** A confirm's receipt: its key and the digest of the whole request, as the route took that digest. */
const receiptOf = (requestId: string, binding: ReferenceConfirmBinding): ShoppingReferenceReceipt => ({ requestId, requestDigest: binding.requestDigest });

/** The list as it would be after one confirmed request. The input list is not modified. */
export function applyReferenceChanges(list: ShoppingList, changes: ReferenceChangeInput[], requestId: string, binding: ReferenceConfirmBinding): ShoppingList {
  const recorded = readBinding(binding);
  const result = clone(list);
  const located = locateReferenceChanges(list, changes, requestId);
  for (const { item, change } of located) {
    const target = result.items.find(candidate => candidate.ingredientRef === item.ingredientRef)!;
    target.reference = {
      revision: (target.reference?.revision ?? 0) + 1, requestId,
      ...(change.operation === 'set' ? { quantity: { value: change.quantity!.value, unit: change.quantity!.unit } } : {}),
    };
  }
  // The receipt lands in the same write as the rows it names, and it belongs to the list rather than to a row: a row
  // keeps only the request that wrote it last, while a retry of any recorded request must still be answered.
  result.referenceReceipts = [
    ...(list.referenceReceipts ?? []).filter(receipt => receipt.requestId !== requestId),
    receiptOf(requestId, recorded),
  ].slice(-REFERENCE_RECEIPTS_KEPT);
  return result;
}

/**
 * Whether a request carrying `requestId` is new, is a retry of a request already saved with exactly this
 * content, or reuses a key for something else (which must be refused, not applied twice). The receipt is read
 * before anything is judged about the saved list, so a retry is answered after its rows were edited again,
 * cleared or moved to another basis, and a key reused with another digest is refused. The digest covers the
 * whole request; the route takes it, over everything the request carried.
 */
export function classifyReferenceRequest(list: ShoppingList, changes: ReferenceChangeInput[], requestId: string, binding: ReferenceConfirmBinding): ReferenceRequestKind {
  if (typeof requestId !== 'string' || !REFERENCE_REQUEST_ID.test(requestId)) {
    throw new TeamMealsError('invalid-request', '请求 ID 要 8 到 128 位，只能用字母、数字、点、下划线、冒号和短横线');
  }
  if (!Array.isArray(changes) || !changes.length) throw new TeamMealsError('empty-changes', '没有要保存的行');
  const receipt = list.referenceReceipts?.find(entry => entry.requestId === requestId);
  if (receipt) return receipt.requestDigest === readBinding(binding).requestDigest ? 'replay' : 'mismatch';
  // A row still naming the key, with no receipt to show what that request saved: refused, never applied a second time.
  if (list.items.some(item => item.reference?.requestId === requestId)) return 'mismatch';
  return 'fresh';
}
