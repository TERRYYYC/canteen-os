import { newRecipe, type Recipe, type RecipeDetail, type Media, type Source, type Attempt, type Amount, type Ingredient, type QtyUnit, type ValueSource } from '../../../api/knowledge';
import type { AuxiliaryEditHandle, AuxiliaryOperation } from '../../../view-models/reload-safety';
import type { Lang } from '../../../i18n';
export interface Draft {
  key: string; recipe: Recipe; baseline: string; detail?: RecipeDetail; etag?: string;
  media: Media[]; sources: Source[]; pending: Record<string, string>; attempt?: Attempt;
  rightsChanged?: boolean; supportError?: unknown; workflow?: {dirty:boolean;busy:boolean;unknown:boolean};
  busy: boolean; unknown: boolean; conflict: boolean; error: string; notice: string;
  historyEpoch: number; lang?: Lang; entryLanguage?: Lang; mount?: HTMLElement; repaint?: () => void; refresh?: () => Promise<void>; generation: number; registration: AuxiliaryEditHandle; ticket?: AuxiliaryOperation;
  /**
   * ADR-0013 §3: false while the machine translations of `detail` are being read again, e.g. on returning to a draft
   * kept in this tab: a batch may have been withdrawn meanwhile, so hints stay hidden until the displayed version is read.
   */
  hintsReady?: boolean;
  /** Counts reads of the hints; a reply to an older read, or one that arrives after a save or reload, is dropped. */
  hintsRequest?: number;
}
/** The whole revision document: fields this editor does not show (unknowns, later additions) go back unchanged. */
export function editable(recipe: Recipe): Recipe { return structuredClone(recipe); }
export function fresh(): Recipe { return newRecipe(); }
export function pending(draft: Draft): boolean { return Object.entries(draft.pending).some(([key, value]) => key !== 'assetKind' && value.trim()); }
// Editor state belongs to the editable row object, surviving a reorder/repaint but not a new revision.
export const cutDrafts = new WeakMap<Ingredient, { open: boolean; invalidSize?: string; ingredientChanged?: boolean; nameSource?: Lang }>();
export function resetIngredientCut(row: Ingredient): void {
  if (!row.prepCut) return;
  delete row.prepCut;
  cutDrafts.set(row, { open: false, ingredientChanged: true });
}
export function invalidCut(recipe: Recipe): boolean {
  return !!recipe.ingredients?.some(row => cutDrafts.get(row)?.invalidSize !== undefined);
}
export function dirty(draft: Draft): boolean { return JSON.stringify(draft.recipe) !== draft.baseline || invalidCut(draft.recipe) || pending(draft) || !!draft.rightsChanged || !!draft.workflow?.dirty; }
const decimal = /^(?:[1-9][0-9]*(?:\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)$/;
const positive = (value: string | undefined) => !!value && decimal.test(value) && value.length <= 40;
export const QTY_UNITS: readonly QtyUnit[] = ['g', 'kg', 'ml', 'l', 'pcs', 'pack', 'tbsp', 'tsp', 'pinch', 'to-taste'];
export function sourceComplete(source: ValueSource): boolean {
  if (source.kind === 'rule') return /^[a-z][a-z0-9-]*$/.test(source.ruleId);
  return !!source.by.trim() && /^\d{4}-\d{2}-\d{2}$/.test(source.date) && !Number.isNaN(Date.parse(source.date)) && new Date(source.date).toISOString().startsWith(source.date);
}
export function validate(recipe: Recipe): string | null {
  if (invalidCut(recipe)) return 'cut-size';
  const named = (value: object | undefined) => Object.values(value || {}).some(v => typeof v === 'string' && v.trim());
  if (!named(recipe.title)) return 'title';
  if (recipe.baseServings !== undefined && (!Number.isSafeInteger(recipe.baseServings) || recipe.baseServings < 1)) return 'servings';
  for (const row of recipe.ingredients || []) {
    if (!named(row.name)) return 'ingredient';
    if (row.amount?.kind === 'exact' && (!positive(row.amount.value) || !row.amount.unit.trim())) return 'amount';
    if (row.amount && ['to_taste', 'text'].includes(row.amount.kind) && !row.amount.raw?.trim()) return 'raw';
    if (row.qty && (!QTY_UNITS.includes(row.qty.unit) || (row.qty.unit === 'to-taste' ? row.qty.value !== undefined : !positive(row.qty.value)))) return 'qty';
    if (!row.qty !== !row.qtySource || (row.qtySource && !sourceComplete(row.qtySource))) return 'qty-source';
    const lead = row.kitchenPrep?.leadTime;
    if (lead && (!positive(lead.value) || !['min', 'h', 'd'].includes(lead.unit))) return 'lead-time';
  }
  if (recipe.steps?.some(step => !named(step.text))) return 'step';
  for (const ref of recipe.assets || []) {
    if (ref.role === 'step' && !recipe.steps?.some(step => step.id === ref.stepId)) return 'asset-step';
    if (ref.clip && (!Number.isFinite(ref.clip.start) || !Number.isFinite(ref.clip.end) || ref.clip.start < 0 || ref.clip.end <= ref.clip.start)) return 'clip';
  }
  if (recipe.unknowns?.some(item => !placed(recipe, item))) return 'unknown-place';
  return null;
}
/** An unknown points at a step or row by ID; the KB rejects one whose step or row is gone. */
export function placed(recipe: Recipe, item: NonNullable<Recipe['unknowns']>[number]): boolean {
  return (!item.stepId || !!recipe.steps?.some(step => step.id === item.stepId)) && (!item.ingredientRowId || !!recipe.ingredients?.some(row => row.id === item.ingredientRowId));
}
/** Canteen use or a lead time only exists in format 3, so filling one in a legacy recipe upgrades it on save. */
export function canteenFormat(recipe: Recipe): boolean {
  return recipe.recipeFormatVersion === '3' || !!recipe.ingredients?.some(row => row.qty || row.qtySource || row.kitchenPrep?.leadTime);
}
/** ADR-0012 §2: canteen use is entered per serving, so a recipe that has any is counted per serving. */
export const perServing = (recipe: Recipe) => !!recipe.ingredients?.some(row => row.qty);
/**
 * Canteen use already saved against another serving count cannot become per serving by itself: the chef converts the
 * amounts and sets servings to 1. A count that only came with the original (no canteen use yet) is replaced on save.
 */
export function servingsHeld(recipe: Recipe, saved?: Recipe): number | null {
  const held = saved && perServing(saved) && saved.baseServings !== undefined && saved.baseServings !== 1 ? saved.baseServings : null;
  return held !== null && perServing(recipe) && recipe.baseServings !== 1 ? held : null;
}
/** Only this exact edit may keep a legacy serving basis. Reordering, renaming or changing any other field
 * still follows the normal per-serving safeguards. Compare the stored document, never its display translations. */
export function changesOnlyCuts(recipe: Recipe, saved?: Recipe): boolean {
  if (!saved || !recipe.ingredients?.length || recipe.ingredients.length !== saved.ingredients?.length) return false;
  const withoutCuts = ({ ingredients, ...rest }: Recipe) =>
    JSON.stringify({ ...rest, ingredients: ingredients?.map(({ prepCut, ...row }) => row) });
  return recipe.ingredients.some((row, i) => JSON.stringify(row.prepCut) !== JSON.stringify(saved.ingredients![i]!.prepCut))
    && withoutCuts(recipe) === withoutCuts(saved);
}
/**
 * What a save sends (ADR-0012 §1, §2, KB #182). On upgrade each legacy `amount` becomes the display-only original and never
 * `qty`: canteen use comes only from what the chef entered, per serving, so servings become 1 (never worked out from the
 * original). Format 3 always names its unknowns, `[]` when none are left, because the KB refuses a save that leaves them
 * out instead of guessing (409 UNKNOWNS_REQUIRED, K7).
 */
export function saveBody(recipe: Recipe, previous?: Recipe): Recipe {
  const body = structuredClone(recipe);
  // Only a saved row can withdraw a cut. Mark the withdrawal on the PUT, never on a new row or in the draft.
  const recorded = new Set(previous?.ingredients?.filter(row => row.prepCut).map(row => row.id));
  for (const row of body.ingredients ?? []) if (recorded.has(row.id) && !row.prepCut) row.prepCut = null;
  if (!canteenFormat(body) || changesOnlyCuts(recipe, previous)) return body;
  body.recipeFormatVersion = '3';
  if (perServing(body)) body.baseServings = 1;
  for (const row of body.ingredients || []) if (row.amount) { Object.assign(row, original(row.amount)); delete row.amount; }
  body.unknowns ??= [];
  return body;
}
// The unit words the KB importer also reads into `originalQty` (#182); anything else stays words only.
const ORIGINAL_UNITS = new Map<string, [QtyUnit, bigint?]>([['g', ['g']], ['克', ['g']], ['kg', ['kg']], ['千克', ['kg']], ['公斤', ['kg']], ['斤', ['g', 500n]], ['两', ['g', 50n]], ['ml', ['ml']], ['毫升', ['ml']], ['l', ['l']], ['升', ['l']], ['pcs', ['pcs']], ['个', ['pcs']], ['只', ['pcs']]]);
function original(amount: Amount): Pick<Ingredient, 'originalAmount' | 'originalQty'> {
  const words = amount.raw?.trim() ? amount.raw : amount.kind === 'exact' ? `${amount.value} ${amount.unit}` : '';
  if (!words) return {};
  const unit = amount.kind === 'exact' && positive(amount.value) ? ORIGINAL_UNITS.get(amount.unit.trim().toLowerCase()) ?? ORIGINAL_UNITS.get(amount.unit.trim()) : undefined;
  if (!unit || amount.kind !== 'exact') return { originalAmount: words };
  return { originalAmount: words, originalQty: { value: unit[1] ? times(amount.value, unit[1]) : amount.value, unit: unit[0] } };
}
/** Decimal string × whole number without floating point (1.5 斤 → 750 g). */
function times(value: string, factor: bigint): string {
  const [whole = '', fraction = ''] = value.split('.');
  const digits = (BigInt(whole + fraction) * factor).toString().padStart(fraction.length + 1, '0'), cut = digits.length - fraction.length;
  return fraction ? `${digits.slice(0, cut)}.${digits.slice(cut)}`.replace(/\.?0+$/, '') : digits;
}
export function removeStep(recipe: Recipe, id: string): void {
  recipe.steps = recipe.steps?.filter(step => step.id !== id);
  recipe.assets = recipe.assets?.map(asset => {
    if (asset.stepId !== id) return asset;
    const next = { ...asset, role: 'reference' as const }; delete next.stepId; return next;
  });
}
