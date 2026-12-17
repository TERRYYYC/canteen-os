/**
 * Same-version read-only translation packs for frozen KB dishes (ADR-0013 §3, schemas/translation-pack.schema.json).
 * A pack never changes the frozen dish, its snapshot hash, prep-check keys or saved lists: it is applied only to a
 * display copy, only when its snapshot hash is the dish's, and only entry by entry where the Chinese source is
 * exactly the text the frozen files show. Everything else falls back to the recorded text.
 */
import type { AnyDish, AnyIngredient, I18nString, Id, TranslationPack, TranslationPackEntry } from './types.js';
import type { TeamMealsProjection } from './team-meals.js';

export type ContentLang = 'en' | 'uk';
/** Display-only translations of plain recorded strings, keyed `${dishRef}${path}`; `zh` is the exact source. */
export type LocalizedStrings = Record<string, I18nString>;

const DISH_REF = /^kb-[0-9a-f]{32}-v[1-9][0-9]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PATH = /^\/(?:name|description|steps\/(?:0|[1-9][0-9]{0,3})\/text|components\/(?:0|[1-9][0-9]{0,3})\/(?:name|originalAmount|originalPreparation|prep\/note|prep\/size))$/;
const text = (value: unknown, max = 20000): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value: object, key: string) => Object.hasOwn(value, key);

/** The schema's rules without a JSON Schema engine (the page bundle stays small). */
export function isTranslationPack(value: unknown): value is TranslationPack {
  if (!record(value) || Object.keys(value).some(k => !['schemaVersion', 'dishRef', 'snapshotHash', 'recipeId', 'recipeVersion', 'entries'].includes(k))) return false;
  if (value.schemaVersion !== '1' || typeof value.dishRef !== 'string' || !DISH_REF.test(value.dishRef) ||
    typeof value.snapshotHash !== 'string' || !/^[0-9a-f]{64}$/.test(value.snapshotHash) ||
    typeof value.recipeId !== 'string' || !UUID.test(value.recipeId) ||
    !Number.isSafeInteger(value.recipeVersion) || (value.recipeVersion as number) < 1 ||
    !Array.isArray(value.entries) || value.entries.length > 2000) return false;
  return value.entries.every(entry => record(entry) && Object.keys(entry).every(k => ['path', 'source', 'en', 'uk'].includes(k)) &&
    typeof entry.path === 'string' && PATH.test(entry.path) && text(entry.source) &&
    (!own(entry, 'en') || text(entry.en)) && (!own(entry, 'uk') || text(entry.uk)) && (own(entry, 'en') || own(entry, 'uk')));
}

const zhOf = (value: I18nString | undefined) => typeof value?.zh === 'string' ? value.zh : undefined;
const recorded = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** The Chinese text at each translatable path of one frozen dish, as its files show it. */
export function packSources(dish: AnyDish, ingredients: Record<Id, AnyIngredient>): Map<string, string> {
  const sources = new Map<string, string>();
  const put = (path: string, source: string | undefined) => { if (source) sources.set(path, source); };
  put('/name', zhOf(dish.name));
  put('/description', zhOf('description' in dish ? dish.description : undefined));
  (dish.components ?? []).forEach((component, index) => {
    const base = `/components/${index}`;
    const ingredient = own(ingredients, component.ingredientRef) ? ingredients[component.ingredientRef] : undefined;
    put(`${base}/name`, zhOf(ingredient?.name));
    if ('originalAmount' in component) put(`${base}/originalAmount`, recorded(component.originalAmount));
    if ('originalPreparation' in component) put(`${base}/originalPreparation`, zhOf(component.originalPreparation));
    put(`${base}/prep/note`, zhOf(component.prep?.note));
    put(`${base}/prep/size`, recorded(component.prep?.size));
  });
  (dish.steps ?? []).forEach((step, index) => put(`/steps/${index}/text`, zhOf(step.text)));
  return sources;
}

/**
 * The entries of a pack that still describe this frozen dish. The pack must name exactly this dish: its reference,
 * snapshot, recipe ID and version (which the reference also encodes); anything else gives none.
 */
export function matchingEntries(pack: TranslationPack | undefined, dishRef: Id, dish: AnyDish | undefined, ingredients: Record<Id, AnyIngredient>): TranslationPackEntry[] {
  if (!pack || !dish || pack.dishRef !== dishRef) return [];
  const provenance = dish.provenance as { source?: string; snapshotHash?: string; recipeId?: string; recipeVersion?: number } | undefined;
  if (provenance?.source !== 'knowledge' || provenance.snapshotHash !== pack.snapshotHash ||
    provenance.recipeId !== pack.recipeId || provenance.recipeVersion !== pack.recipeVersion ||
    dishRef !== `kb-${pack.recipeId.replaceAll('-', '')}-v${pack.recipeVersion}`) return [];
  const sources = packSources(dish, ingredients);
  return pack.entries.filter(entry => sources.get(entry.path) === entry.source);
}

const add = (value: I18nString, entry: TranslationPackEntry): I18nString => ({
  ...value,
  ...(!value.en && entry.en ? { en: entry.en } : {}),
  ...(!value.uk && entry.uk ? { uk: entry.uk } : {}),
});
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * A display copy of a projection with every matching translation added beside the recorded Chinese. The document's
 * own values win. Plain recorded strings (original amounts, prep sizes) go to `localized`, keyed by dish and path.
 */
export function localizeProjection<T extends TeamMealsProjection>(projection: T, packs: Record<Id, TranslationPack> = {}): T & { localized: LocalizedStrings } {
  const copy = clone(projection) as T & { localized: LocalizedStrings };
  const localized: LocalizedStrings = {};
  const names = new Map<Id, TranslationPackEntry>();
  for (const [dishRef, dish] of Object.entries(copy.dishes)) {
    const entries = matchingEntries(own(packs, dishRef) ? packs[dishRef] : undefined, dishRef, projection.dishes[dishRef], projection.ingredients);
    for (const entry of entries) {
      const [, kind, index, ...rest] = entry.path.split('/');
      const field = rest.join('/');
      if (kind === 'name') dish.name = add(dish.name, entry);
      else if (kind === 'description' && 'description' in dish && dish.description) dish.description = add(dish.description, entry);
      else if (kind === 'steps' && dish.steps?.[Number(index)]) dish.steps[Number(index)]!.text = add(dish.steps[Number(index)]!.text, entry);
      else if (kind === 'components') {
        const component = dish.components?.[Number(index)];
        if (!component) continue;
        if (field === 'name') { if (!names.has(component.ingredientRef)) names.set(component.ingredientRef, entry); }
        else if (field === 'originalPreparation' && 'originalPreparation' in component && component.originalPreparation) component.originalPreparation = add(component.originalPreparation, entry);
        else if (field === 'prep/note' && component.prep?.note) component.prep.note = add(component.prep.note, entry);
        else localized[`${dishRef}${entry.path}`] = add({ zh: entry.source }, entry);
      }
    }
  }
  // Grouped list rows (one recipe row across meals, or one standard ingredient) show their first snapshot's name.
  for (const item of copy.collection.items) {
    const first = item.snapshotRefs?.[0];
    if (first && names.has(first) && !names.has(item.ingredientRef)) names.set(item.ingredientRef, names.get(first)!);
  }
  for (const [ref, ingredient] of Object.entries(copy.ingredients)) {
    const entry = names.get(ref);
    if (entry && zhOf(ingredient.name) === entry.source) ingredient.name = add(ingredient.name, entry);
  }
  copy.localized = localized;
  return copy;
}

/** A recorded plain string in the page language, if a matching translation exists; otherwise the recorded words. */
export function localizedString(projection: { localized?: LocalizedStrings }, dishRef: Id, path: string, recordedText: string, lang: 'zh' | ContentLang): string {
  const value = projection.localized?.[`${dishRef}${path}`];
  if (!value || value.zh !== recordedText || lang === 'zh') return recordedText;
  return value[lang] ?? recordedText;
}
