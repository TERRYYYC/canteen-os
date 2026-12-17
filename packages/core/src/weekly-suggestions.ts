/**
 * Weekly dish suggestions (ADR-0013 §5-§6, docs/modules/weekly-menu-eligibility.md): three or four dishes and a soup
 * per chosen meal, no dish twice in the plan.
 *
 * Pure and deterministic. The same input and seed always give the same result, whatever order the recipes arrive in.
 * Nothing here reads or writes a store: the caller supplies saved recipes with 05's judgment of their exact version,
 * the plan rows and the chef's locks, and applies an adopted result to its own draft.
 *
 * Eligibility is decided per exact recipe version and shared by new suggestions, rows already planned, locks and kept
 * picks: every automatic place needs a valid judgment that the dish stands on its own; a vegetable place needs a
 * vegetable dish explicitly without animal ingredients; a meat place needs 05's explicit meat-slot verdict, consistent
 * with a meat composition and animal ingredients. Missing, unknown, stale or contradictory evidence never fills a
 * place it does not prove; the place is reported as a gap.
 *
 * Matching: every open place is a left vertex, every usable recipe a right vertex; a recipe fills at most one place in
 * the whole plan. Required places (soup, meat, vegetable) are matched before free ones with augmenting paths, so a free
 * place never takes the last recipe a required place needs. The seed only shuffles the recipe order.
 */
import type { I18nString, MealType } from "./types.js";

/** ADR-0013 §2.3: weekly menus classify a recipe by course and composition. Ingredient roles are not dish courses. */
export const DISH_COURSES = ["main", "side", "soup", "staple", "dessert", "other"] as const;
export type DishCourse = (typeof DISH_COURSES)[number];
export const DISH_COMPOSITIONS = ["meat", "vegetable", "mixed", "other"] as const;
export type DishComposition = (typeof DISH_COMPOSITIONS)[number];

/** 05's judgment of one exact recipe version. `null` is an explicit "unknown". */
export interface DishJudgment {
  /** The recipe version this judgment was made for. */
  version: number;
  /**
   * Identifies this judgment: 05's basis fingerprint with the judged values, so the same version judged differently
   * (a person's relabel included) is noticed before adopting and holds a lock.
   */
  fingerprint: string;
  course: DishCourse | null;
  composition: DishComposition | null;
  /** Can be served as a dish on its own: not a sauce, filling, semi-finished part or technique fragment. */
  standalone: boolean | null;
  containsAnimalIngredients: boolean | null;
  /** 05's verdict that meat is a main ingredient of this version, not only a seasoning. */
  meatSlotEligible: boolean | null;
}
/**
 * Why a reader found no usable judgment: never judged, judged for older content, judged without the eligibility
 * fields, or a person's label contradicting the evidence (05 pauses automatic placement until it is resolved).
 */
export type WeeklyWithheld = "missing" | "stale" | "incomplete" | "conflict";
/** Why a saved recipe takes no automatic place. */
export type WeeklyExclusion = WeeklyWithheld | "unknown" | "standalone-unknown" | "not-standalone" | "unsuitable" | "unfixable";

/** A place in one meal. `any` takes any standalone main or side dish. */
export type WeeklyRole = "soup" | "meat" | "vegetable" | "any";
export interface WeeklySlot { date: string; mealType: MealType }
/** `dishes` main or side dishes, of which at least `meat` meat and `vegetable` vegetable ones, plus `soups` soups. */
export interface WeeklyTemplate { dishes: number; soups: number; meat: number; vegetable: number }
/** One saved recipe at the version a suggestion would fix. `key` is its stable identity across versions. */
export interface WeeklyCandidate {
  key: string;
  recipeId: string;
  version: number;
  title: I18nString;
  /** 05's judgment; used only when it was made for exactly `version`. */
  judgment?: DishJudgment;
  /** Set by the reader when there is no usable judgment. */
  withheld?: WeeklyWithheld;
  /** False when this version cannot be put on a menu (for instance it has no ingredient rows). */
  fixable?: boolean;
}
/** One row already in the plan being edited, anywhere in the plan. `index` is its position in plan.meals. */
export interface WeeklyPlanRow {
  date: string;
  mealType: MealType;
  dishRef: string;
  key: string;
  index: number;
  /** The recipe version this row fixed, when it is a knowledge dish. */
  version?: number;
  /** 05's judgment of that exact version, when the reader has it. */
  judgment?: DishJudgment;
}
/** A dish the chef keeps in one meal while the rest is drawn again, at the version it was shown. */
export interface WeeklyPin {
  date: string; mealType: MealType; key: string; version: number; fingerprint?: string; role?: WeeklyRole;
  /** The place this dish was shown at among the places of its role in that meal, counted from 0: a kept dish goes back there. */
  at?: number;
}
export interface WeeklyInput {
  slots: readonly WeeklySlot[];
  template: WeeklyTemplate;
  candidates: readonly WeeklyCandidate[];
  /** Every row of the plan, including meals that are not being filled: none of these dishes is suggested again. */
  plan: readonly WeeklyPlanRow[];
  /** The chef's locks. One that cannot be kept is reported, never moved to another version or repeated. */
  locks?: readonly WeeklyPin[];
  /** Earlier suggestions to keep while one dish is swapped. Ones that no longer fit are dropped silently. */
  keep?: readonly WeeklyPin[];
  /** Recipe keys the chef turned down in this preview. */
  exclude?: readonly string[];
  seed: string;
}
export type WeeklySource = "existing" | "locked" | "kept" | "suggested";
export interface WeeklyItem {
  /** `extra`: a row already in the meal that fits no remaining place or has no judgment of its version. It stays. */
  role: WeeklyRole | "extra";
  source: WeeklySource;
  key: string;
  candidate?: WeeklyCandidate;
  row?: WeeklyPlanRow;
}
export interface WeeklySlotResult extends WeeklySlot {
  items: WeeklyItem[];
  /** Places left empty, in display order. */
  gaps: WeeklyRole[];
  /** Rows already in this meal with no judgment of the version they fixed: kept, but they fill no place. */
  unverifiedExisting: number;
}
export type WeeklyConflict =
  | { kind: "lock-repeat"; pin: WeeklyPin; rows: WeeklyPlanRow[] }
  | { kind: "lock-duplicate"; pin: WeeklyPin; first: WeeklyPin }
  | { kind: "lock-version"; pin: WeeklyPin; current: number }
  /** The same version was judged again after the lock (a different basis fingerprint). */
  | { kind: "lock-judgment"; pin: WeeklyPin }
  | { kind: "lock-unavailable"; pin: WeeklyPin; reason: WeeklyExclusion | "gone" | "excluded" }
  | { kind: "lock-no-room"; pin: WeeklyPin };
export interface WeeklyGap extends WeeklySlot { role: WeeklyRole }
/** A role with empty places: how many places were open, how many were filled, and how many usable recipes it had. */
export interface WeeklyShortage { role: WeeklyRole; open: number; filled: number; available: number }
export interface WeeklyResult {
  seed: string;
  slots: WeeklySlotResult[];
  gaps: WeeklyGap[];
  shortages: WeeklyShortage[];
  conflicts: WeeklyConflict[];
  /** Dishes the plan already repeats. Reported only; existing rows are never changed. */
  planRepeats: { key: string; rows: WeeklyPlanRow[] }[];
  /** Saved recipes that take no automatic place, with the reason. */
  exclusions: { candidate: WeeklyCandidate; reason: WeeklyExclusion }[];
  /** Saved recipes skipped because the plan already has them, in any version. */
  alreadyPlanned: WeeklyCandidate[];
  counts: { existing: number; locked: number; kept: number; suggested: number; places: number; filled: number };
}

const MEAL_ORDER: Record<MealType, number> = { breakfast: 0, lunch: 1, dinner: 2 };
/** Display order inside a meal: dishes first, the soup last, rows that fill no place after that. */
const DISPLAY: Record<WeeklyItem["role"], number> = { meat: 0, vegetable: 1, any: 2, soup: 3, extra: 4 };
/** Matching order: required places first. Meat, vegetable and soup never compete with each other. */
const PRIORITY: Record<WeeklyRole, number> = { soup: 0, meat: 1, vegetable: 2, any: 3 };
const KB_DISH = /^kb-([0-9a-f]{32})-v([1-9][0-9]*)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const recipeKey = (recipeId: string): string => `recipe:${recipeId}`;
/**
 * Stable identity and fixed version of a plan row's dish. Knowledge dishes are one dish across versions (ADR-0013 §5):
 * the recipe comes from the fixed dish's provenance or from its `kb-<id>-v<n>` reference. Other dishes keep their own.
 */
export function plannedDish(dishRef: string, provenance?: { source?: string; recipeId?: string; recipeVersion?: number } | null): { key: string; version?: number } {
  if (provenance?.source === "knowledge" && typeof provenance.recipeId === "string" && UUID.test(provenance.recipeId))
    return { key: recipeKey(provenance.recipeId), ...(Number.isSafeInteger(provenance.recipeVersion) ? { version: provenance.recipeVersion } : {}) };
  const kb = KB_DISH.exec(dishRef);
  if (kb) { const h = kb[1]!; return { key: recipeKey(`${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`), version: Number(kb[2]) }; }
  return { key: `dish:${dishRef}` };
}
export const stableDishKey = (dishRef: string, provenance?: { source?: string; recipeId?: string } | null): string => plannedDish(dishRef, provenance).key;

export const isDishCourse = (value: unknown): value is DishCourse => typeof value === "string" && (DISH_COURSES as readonly string[]).includes(value);
export const isDishComposition = (value: unknown): value is DishComposition => typeof value === "string" && (DISH_COMPOSITIONS as readonly string[]).includes(value);

/** The places a judged dish can take, most specific first. Empty: no automatic place. */
export function rolesOf(judgment: DishJudgment | undefined): WeeklyRole[] {
  if (!judgment || judgment.standalone !== true) return [];
  if (judgment.course === "soup") return ["soup"];
  if (judgment.course !== "main" && judgment.course !== "side") return [];
  const roles: WeeklyRole[] = [];
  if (judgment.meatSlotEligible === true && judgment.composition === "meat" && judgment.containsAnimalIngredients === true) roles.push("meat");
  if (judgment.composition === "vegetable" && judgment.containsAnimalIngredients === false) roles.push("vegetable");
  roles.push("any");
  return roles;
}
/** Why a candidate takes no automatic place, or null when it can take one. */
export function exclusionOf(candidate: WeeklyCandidate): WeeklyExclusion | null {
  if (candidate.fixable === false) return "unfixable";
  const judgment = candidate.judgment;
  // The version is decided first; a judgment of another version is no judgment of this one.
  if (!judgment || judgment.version !== candidate.version) return candidate.withheld ?? "missing";
  if (judgment.course === null) return "unknown";
  if (judgment.course !== "main" && judgment.course !== "side" && judgment.course !== "soup") return "unsuitable";
  if (judgment.standalone === false) return "not-standalone";
  if (judgment.standalone !== true) return "standalone-unknown";
  return null;
}
export const sameJudgment = (a: DishJudgment | undefined, b: DishJudgment | undefined): boolean =>
  !!a && !!b && a.version === b.version && a.fingerprint === b.fingerprint && a.course === b.course && a.composition === b.composition &&
  a.standalone === b.standalone && a.containsAnimalIngredients === b.containsAnimalIngredients && a.meatSlotEligible === b.meatSlotEligible;

export function validateWeeklyTemplate(template: WeeklyTemplate): string | null {
  const { dishes, soups, meat, vegetable } = template;
  if (![dishes, soups, meat, vegetable].every(n => Number.isSafeInteger(n) && n >= 0)) return "counts must be whole numbers";
  if (dishes < 1 || dishes + soups > 10) return "one to ten places per meal";
  if (meat + vegetable > dishes) return "meat and vegetable minimums exceed the dishes";
  return null;
}

/** FNV-1a over code points, then mulberry32: small, portable and identical in every engine. */
function random(seed: string): () => number {
  let h = 0x811c9dc5;
  for (const ch of seed) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle<T>(items: T[], next: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [items[i], items[j]] = [items[j]!, items[i]!]; }
  return items;
}
function calendarDate(value: string): boolean {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
const slotKey = (slot: WeeklySlot): string => `${slot.date}|${slot.mealType}`;
const bySlot = (a: WeeklySlot, b: WeeklySlot): number => a.date.localeCompare(b.date) || MEAL_ORDER[a.mealType] - MEAL_ORDER[b.mealType];
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Place { slot: number; role: WeeklyRole; order: number; item?: WeeklyItem }

export function suggestWeeklyMenu(input: WeeklyInput): WeeklyResult {
  const invalid = validateWeeklyTemplate(input.template);
  if (invalid) throw new RangeError(`Invalid weekly template: ${invalid}`);
  const { dishes, soups, meat, vegetable } = input.template;

  const slotMap = new Map<string, WeeklySlot>();
  for (const slot of input.slots) {
    if (!calendarDate(slot.date) || !Object.hasOwn(MEAL_ORDER, slot.mealType)) throw new RangeError(`Invalid weekly slot: ${slot.date} ${slot.mealType}`);
    slotMap.set(slotKey(slot), { date: slot.date, mealType: slot.mealType });
  }
  const slots = [...slotMap.values()].sort(bySlot);
  const slotIndex = new Map(slots.map((slot, index) => [slotKey(slot), index]));

  // One candidate per stable identity: several versions of one recipe are one dish. Keep the newest.
  const byKey = new Map<string, WeeklyCandidate>();
  for (const candidate of input.candidates) {
    const prior = byKey.get(candidate.key);
    if (!prior || candidate.version > prior.version) byKey.set(candidate.key, candidate);
  }
  const candidates = [...byKey.values()].sort((a, b) => compare(a.key, b.key));

  const planned = new Map<string, WeeklyPlanRow[]>();
  for (const row of [...input.plan].sort((a, b) => bySlot(a, b) || a.index - b.index)) planned.set(row.key, [...(planned.get(row.key) ?? []), row]);
  const planRepeats = [...planned].filter(([, rows]) => rows.length > 1).map(([key, rows]) => ({ key, rows })).sort((a, b) => compare(a.key, b.key));
  const excluded = new Set(input.exclude ?? []);

  const exclusions: WeeklyResult["exclusions"] = [], alreadyPlanned: WeeklyCandidate[] = [];
  const usable = new Map<string, WeeklyRole[]>();
  for (const candidate of candidates) {
    if (planned.has(candidate.key)) { alreadyPlanned.push(candidate); continue; }
    const reason = exclusionOf(candidate);
    if (reason) { exclusions.push({ candidate, reason }); continue; }
    if (!excluded.has(candidate.key)) usable.set(candidate.key, rolesOf(candidate.judgment));
  }

  // Places per meal, then the rows already there, judged at the version each row fixed.
  const places: Place[] = [];
  const placesOf: Place[][] = slots.map((_, slot) => {
    const own: Place[] = [];
    const add = (role: WeeklyRole, count: number) => { for (let i = 0; i < count; i++) own.push({ slot, role, order: own.length }); };
    add("soup", soups); add("meat", meat); add("vegetable", vegetable); add("any", dishes - meat - vegetable);
    places.push(...own);
    return own;
  });
  const extras: WeeklyItem[][] = slots.map(() => []);
  const unverifiedExisting = slots.map(() => 0);
  const rowsBySlot = new Map<string, WeeklyPlanRow[]>();
  for (const row of input.plan) if (slotIndex.has(slotKey(row))) rowsBySlot.set(slotKey(row), [...(rowsBySlot.get(slotKey(row)) ?? []), row]);
  for (const [key, rows] of rowsBySlot) {
    const slot = slotIndex.get(key)!;
    const ordered = [...rows].sort((a, b) => a.index - b.index);
    const options = ordered.map(row => {
      const verified = row.judgment !== undefined && row.version !== undefined && row.judgment.version === row.version;
      if (!verified) unverifiedExisting[slot]!++;
      return verified ? rolesOf(row.judgment) : [];
    });
    const assigned = matchSmall(placesOf[slot]!, options);
    ordered.forEach((row, at) => {
      const item: WeeklyItem = { role: "extra", source: "existing", key: row.key, row };
      const place = assigned[at];
      if (place === undefined) extras[slot]!.push(item);
      else { item.role = placesOf[slot]![place]!.role; placesOf[slot]![place]!.item = item; }
    });
  }

  // Locks, then kept suggestions, at the version they were shown. A lock that cannot stay is reported and left out.
  const conflicts: WeeklyConflict[] = [];
  const pinned = new Map<string, WeeklyPin>();
  const pin = (entry: WeeklyPin, source: "locked" | "kept") => {
    const report = (conflict: WeeklyConflict) => { if (source === "locked") conflicts.push(conflict); };
    const slot = slotIndex.get(slotKey(entry));
    if (slot === undefined) return;
    const first = pinned.get(entry.key);
    if (first) return report({ kind: "lock-duplicate", pin: entry, first });
    const rows = planned.get(entry.key);
    if (rows) return report({ kind: "lock-repeat", pin: entry, rows });
    const candidate = byKey.get(entry.key);
    if (!candidate) return report({ kind: "lock-unavailable", pin: entry, reason: "gone" });
    // A lock holds its dish until the chef unlocks it or locks the new version: while it conflicts, the same dish is
    // not drawn into this or another place in any version. A kept pick that no longer matches is simply dropped.
    const hold = (conflict: WeeklyConflict) => { if (source === "locked") { usable.delete(entry.key); conflicts.push(conflict); } };
    if (candidate.version !== entry.version) return hold({ kind: "lock-version", pin: entry, current: candidate.version });
    const reason = exclusionOf(candidate);
    if (reason) return report({ kind: "lock-unavailable", pin: entry, reason });
    if (excluded.has(entry.key)) return report({ kind: "lock-unavailable", pin: entry, reason: "excluded" });
    if (entry.fingerprint !== undefined && entry.fingerprint !== candidate.judgment!.fingerprint) return hold({ kind: "lock-judgment", pin: entry });
    const roles = rolesOf(candidate.judgment);
    const free = placesOf[slot]!.filter(place => !place.item);
    const fits = entry.role !== undefined && roles.includes(entry.role);
    // A kept dish goes back to the place it was shown at when that place is free, so that a meal with two free places
    // keeps the order the seed drew them in. One without that place, or whose place is taken, takes the first free place
    // of its role.
    const shownAt = fits ? placesOf[slot]!.filter(place => place.role === entry.role)[entry.at ?? -1] : undefined;
    const place = (shownAt && !shownAt.item ? shownAt : undefined)
      ?? (fits ? free.find(p => p.role === entry.role) : undefined)
      ?? roles.map(role => free.find(p => p.role === role)).find(Boolean);
    if (!place) return hold({ kind: "lock-no-room", pin: entry });
    place.item = { role: place.role, source, key: entry.key, candidate };
    pinned.set(entry.key, entry);
    usable.delete(entry.key);
  };
  const ordered = (list: readonly WeeklyPin[] | undefined) => [...(list ?? [])].sort((a, b) => bySlot(a, b) || compare(a.key, b.key));
  for (const entry of ordered(input.locks)) pin(entry, "locked");
  for (const entry of ordered(input.keep)) pin(entry, "kept");

  // Open places: required roles first, then by day and meal. Shuffle every candidate, then drop the unusable:
  // locking or excluding one dish leaves the others' order alone.
  const open = places.filter(place => !place.item).sort((a, b) => PRIORITY[a.role] - PRIORITY[b.role] || a.slot - b.slot || a.order - b.order);
  const pool = shuffle(candidates.map(c => c.key), random(input.seed)).filter(key => usable.has(key));
  const roleSets = pool.map(key => new Set(usable.get(key)));
  const owner = new Map<number, number>(), holds = new Map<number, number>();
  const take = (p: number, d: number) => { owner.set(d, p); holds.set(p, d); };
  const augment = (p: number, seen: Set<number>): boolean => {
    const role = open[p]!.role;
    // A free recipe first: an earlier place is re-routed only when no free recipe fits.
    for (let d = 0; d < pool.length; d++) if (!owner.has(d) && !seen.has(d) && roleSets[d]!.has(role)) { seen.add(d); take(p, d); return true; }
    for (let d = 0; d < pool.length; d++) {
      if (seen.has(d) || !roleSets[d]!.has(role)) continue;
      seen.add(d);
      if (augment(owner.get(d)!, seen)) { take(p, d); return true; }
    }
    return false;
  };
  open.forEach((_, p) => { augment(p, new Set()); });
  for (const [p, d] of holds) {
    const place = open[p]!, key = pool[d]!;
    place.item = { role: place.role, source: "suggested", key, candidate: byKey.get(key)! };
  }

  const shortages: WeeklyShortage[] = [];
  for (const role of ["soup", "meat", "vegetable", "any"] as const) {
    const mine = open.filter(place => place.role === role);
    const filled = mine.filter(place => place.item).length;
    if (filled < mine.length) shortages.push({ role, open: mine.length, filled, available: pool.filter((_, d) => roleSets[d]!.has(role)).length });
  }

  const gaps: WeeklyGap[] = [];
  const counts = { existing: 0, locked: 0, kept: 0, suggested: 0, places: places.length, filled: 0 };
  const slotResults = slots.map((slot, index) => {
    const own = placesOf[index]!;
    const items = [...own.flatMap(place => place.item ? [place.item] : []), ...extras[index]!]
      .sort((a, b) => DISPLAY[a.role] - DISPLAY[b.role]);
    const empty = own.filter(place => !place.item).map(place => place.role).sort((a, b) => DISPLAY[a] - DISPLAY[b]);
    for (const role of empty) gaps.push({ ...slot, role });
    for (const item of items) counts[item.source]++;
    counts.filled += own.filter(place => place.item).length;
    return { ...slot, items, gaps: empty, unverifiedExisting: unverifiedExisting[index]! };
  });
  return { seed: input.seed, slots: slotResults, gaps, shortages, conflicts, planRepeats, exclusions, alreadyPlanned, counts };
}

/** Rows already in one meal: each takes at most one place, as many rows as possible, specific places first. */
function matchSmall(places: readonly Place[], options: readonly (readonly WeeklyRole[])[]): (number | undefined)[] {
  const holder = new Map<number, number>();
  const assigned: (number | undefined)[] = options.map(() => undefined);
  const fits = (row: number) => options[row]!.flatMap(role => places.flatMap((place, p) => place.role === role ? [p] : []));
  const augment = (row: number, seen: Set<number>): boolean => {
    const own = fits(row);
    const free = own.find(p => !holder.has(p) && !seen.has(p));
    if (free !== undefined) { seen.add(free); holder.set(free, row); return true; }
    for (const p of own) {
      if (seen.has(p)) continue;
      seen.add(p);
      if (augment(holder.get(p)!, seen)) { holder.set(p, row); return true; }
    }
    return false;
  };
  options.forEach((_, row) => { augment(row, new Set()); });
  // An augmenting path can move a row to another place: read the final holders.
  for (const [p, row] of holder) assigned[row] = p;
  return assigned;
}

/** One row an adopted result adds to the draft, with the version, place and judgment the preview used. */
export interface WeeklyAdoptionRow { date: string; mealType: MealType; key: string; recipeId: string; version: number; role: WeeklyRole; judgment: DishJudgment }
/** Rows an adopted result adds to the draft, in plan order: by day and meal, dishes before the soup. */
export function weeklyAdoption(result: WeeklyResult): WeeklyAdoptionRow[] {
  return result.slots.flatMap(slot => slot.items.flatMap(item =>
    item.source !== "existing" && item.candidate?.judgment && item.role !== "extra"
      ? [{ date: slot.date, mealType: slot.mealType, key: item.key, recipeId: item.candidate.recipeId, version: item.candidate.version, role: item.role, judgment: item.candidate.judgment }]
      : []));
}
/** What one meal place shows: the dish, the version and the judgment that put it there. */
const placeOf = (item: WeeklyItem) => {
  const version = item.candidate?.version ?? item.row?.version;
  const judgment = item.candidate?.judgment ?? item.row?.judgment;
  return { existing: item.source === "existing", role: item.role, key: item.key, version, judgment };
};
/**
 * The same entry in another result: a planned row by its draft row (a meal may hold the same dish twice, even at two
 * versions), anything placed by its dish, which the plan holds at most once.
 */
const sameEntry = (item: WeeklyItem) => (other: WeeklyItem) => item.source === "existing"
  ? other.source === "existing" && other.row?.index === item.row?.index
  : other.source !== "existing" && other.key === item.key;
export type WeeklyChangeReason = "gone" | "version" | "judgment" | "place" | "gaps";
/**
 * Differences between the week a cook looked at and the same week computed again from fresh data: every dish in every
 * meal, rows already planned included, with its version and judgment, and the gaps. Adopting goes ahead only when
 * there are none.
 */
export function weekChanges(before: WeeklyResult, after: WeeklyResult, fresh?: readonly WeeklyCandidate[]): { date: string; mealType: MealType; key: string; existing: boolean; reason: WeeklyChangeReason }[] {
  // A dish that left the week is explained by what the library says about it now, when that is given.
  const now = new Map((fresh ?? []).map(candidate => [candidate.key, candidate]));
  const whyGone = (was: ReturnType<typeof placeOf>): WeeklyChangeReason => {
    const latest = now.get(was.key);
    if (!fresh) return "gone";
    if (!latest) return "gone";
    if (latest.version !== was.version) return "version";
    return sameJudgmentOrNone(latest.judgment, was.judgment) ? "place" : "judgment";
  };
  const changes: { date: string; mealType: MealType; key: string; existing: boolean; reason: WeeklyChangeReason }[] = [];
  const afterSlots = new Map(after.slots.map(slot => [slotKey(slot), slot]));
  for (const slot of before.slots) {
    const now = afterSlots.get(slotKey(slot));
    for (const item of slot.items) {
      const was = placeOf(item), same = now?.items.find(sameEntry(item));
      const is = same ? placeOf(same) : undefined;
      const anywhere = after.slots.flatMap(s => s.items).find(sameEntry(item));
      const reason: WeeklyChangeReason | null = !is
        ? (anywhere && placeOf(anywhere).version !== was.version ? "version" : anywhere ? "place" : whyGone(was))
        : is.version !== was.version ? "version"
        : !sameJudgmentOrNone(is.judgment, was.judgment) ? "judgment"
        : is.role !== was.role ? "place" : null;
      if (reason) changes.push({ date: slot.date, mealType: slot.mealType, key: item.key, existing: was.existing, reason });
    }
    if (!changes.length && JSON.stringify(slot.gaps) !== JSON.stringify(now?.gaps ?? null)) changes.push({ date: slot.date, mealType: slot.mealType, key: "", existing: false, reason: "gaps" });
  }
  return changes;
}
const sameJudgmentOrNone = (a: DishJudgment | undefined, b: DishJudgment | undefined) => (!a && !b) || sameJudgment(a, b);
