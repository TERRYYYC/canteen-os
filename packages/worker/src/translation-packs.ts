/**
 * Same-version translation packs for frozen KB dishes (ADR-0013 §3, §6).
 *
 * A pack is built from the KB revision the dish was frozen from (its own recipe ID and version, never the latest
 * recipe) and holds an entry only where the source equals the text the frozen files of the same commit show, so a
 * pack never reveals anything the frozen projection does not already show.
 * - A bound row (its frozen ingredient record names canonicalIngredientId + canonicalIngredientVersion) is shown under
 *   that standard name, so its name entry is the translation attached to that standard ingredient revision's
 *   record.name, never the recipe row's own name.
 * - An unbound row's name, and every row's own original amount, preparation and kitchen notes, come from the recipe
 *   revision's row attachments, located by the row ID the dish recorded. An old snapshot without row IDs, and steps
 *   (which frozen dishes keep without IDs), are matched by position within this same snapshot, and only where the
 *   source text is identical.
 * The frozen files are never changed.
 */
import { packSources, type AnyDish, type AnyIngredient, type TranslationPack, type TranslationPackEntry } from '@canteenos/core';

type Localized = { zh?: string; en?: string; uk?: string };
type Attachment = { text?: unknown; origin?: unknown };
type Value = { en?: Attachment; uk?: Attachment };
type RowField = 'name' | 'preparation' | 'original' | 'kitchenPrep.note' | 'kitchenPrep.size';
export type KnowledgeTranslations = {
  title?: Value; description?: Value;
  ingredients?: Record<string, Partial<Record<RowField, Value>>>;
  steps?: Record<string, { text?: Value }>;
};
type KbRow = { id?: string; name?: Localized; preparation?: Localized; amount?: { kind?: string; raw?: string; value?: string; unit?: string };
  originalAmount?: string; kitchenPrep?: { note?: Localized; size?: string } };
export type KnowledgeRevision = { id?: unknown; version?: unknown; recipe?: { title?: Localized; description?: Localized; ingredients?: KbRow[]; steps?: { id?: string; text?: Localized }[] };
  translations?: KnowledgeTranslations };
/** A standard ingredient revision as the KB returns it with `translations=1`. */
export type StandardRevision = { id?: unknown; version?: unknown; ingredient?: { name?: Localized }; translations?: { record?: { name?: Value } } };
/** The standard ingredient a frozen ingredient record is bound to, if any: `${id}@${version}`. */
export function boundStandard(ingredient: AnyIngredient | undefined): { id: string; version: number; key: string } | null {
  const record = ingredient as { schemaVersion?: string; canonicalIngredientId?: unknown; canonicalIngredientVersion?: unknown } | undefined;
  if (record?.schemaVersion !== '3' || typeof record.canonicalIngredientId !== 'string' || !UUID.test(record.canonicalIngredientId) ||
    !Number.isSafeInteger(record.canonicalIngredientVersion) || (record.canonicalIngredientVersion as number) < 1) return null;
  return { id: record.canonicalIngredientId, version: record.canonicalIngredientVersion as number, key: `${record.canonicalIngredientId}@${record.canonicalIngredientVersion}` };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DISH_REF = /^kb-([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})-v([1-9][0-9]{0,8})$/;
/** kb-<recipe UUID without dashes>-v<version>: which KB revision a frozen dish came from. */
export function dishRecipe(dishRef: string): { recipeId: string; version: number } | null {
  const match = DISH_REF.exec(dishRef);
  return match ? { recipeId: match.slice(1, 6).join('-'), version: Number(match[6]) } : null;
}

/** The shared locator's source of a localized value (kitchen-locator.mjs sourceText): first of zh → en → uk, trimmed. */
function sourceText(value: Localized | undefined): string | undefined {
  for (const lang of ['zh', 'en', 'uk'] as const) {
    const text = value?.[lang];
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return undefined;
}
/** The shared locator's original words (kitchen-locator.mjs originalWords), as the frozen dish records them. */
function originalWords(row: KbRow): string | undefined {
  if (typeof row.originalAmount === 'string') return row.originalAmount.trim() || undefined;
  const amount = row.amount;
  if (!amount) return undefined;
  if (typeof amount.raw === 'string' && amount.raw.trim()) return amount.raw.trim();
  return amount.kind === 'exact' ? `${amount.value} ${amount.unit}` : undefined;
}
const textOf = (value: Attachment | undefined) => value?.origin === 'machine' &&
  typeof value.text === 'string' && value.text.trim() ? value.text.trim() : undefined;

/**
 * The pack for one frozen dish, checked entry by entry against its frozen files (`ingredients` holds the frozen
 * ingredient records its components refer to, from the same commit) and the standard ingredient revisions its bound
 * rows name (`standards`, keyed `${id}@${version}`, read with their translations).
 */
export function buildTranslationPack(dishRef: string, dish: AnyDish, revision: KnowledgeRevision, ingredients: Record<string, AnyIngredient>,
  standards: Record<string, StandardRevision | null> = {}): TranslationPack | null {
  const target = dishRecipe(dishRef);
  const provenance = dish.provenance as { source?: string; recipeId?: string; recipeVersion?: number; snapshotHash?: string } | undefined;
  if (!target || provenance?.source !== 'knowledge' || provenance.recipeId !== target.recipeId || provenance.recipeVersion !== target.version ||
    typeof provenance.snapshotHash !== 'string' || revision.id !== target.recipeId || revision.version !== target.version) return null;
  const recipe = revision.recipe ?? {}, t = revision.translations ?? {};
  const frozen = packSources(dish, ingredients);
  const entries: TranslationPackEntry[] = [];
  const put = (path: string, source: string | undefined, value: Value | undefined) => {
    const en = textOf(value?.en), uk = textOf(value?.uk);
    if (!source || (!en && !uk) || frozen.get(path) !== source) return;
    entries.push({ path, source, ...(en ? { en } : {}), ...(uk ? { uk } : {}) });
  };
  put('/name', sourceText(recipe.title), t.title);
  put('/description', sourceText(recipe.description), t.description);
  const rows = recipe.ingredients ?? [];
  (dish.components ?? []).forEach((component, index) => {
    const rowId = 'knowledgeIngredientId' in component ? component.knowledgeIngredientId : undefined;
    const row = rowId ? rows.find(item => item.id === rowId) : rows[index];
    const base = `/components/${index}`;
    const bound = boundStandard(Object.hasOwn(ingredients, component.ingredientRef) ? ingredients[component.ingredientRef] : undefined);
    if (bound) {
      const standard = Object.hasOwn(standards, bound.key) ? standards[bound.key] : null;
      if (standard && standard.id === bound.id && standard.version === bound.version) put(`${base}/name`, sourceText(standard.ingredient?.name), standard.translations?.record?.name);
    } else if (row?.id) put(`${base}/name`, sourceText(row.name), t.ingredients?.[row.id]?.name);
    if (!row?.id) return;
    const values = t.ingredients?.[row.id] ?? {};
    put(`${base}/originalAmount`, originalWords(row), values.original);
    put(`${base}/originalPreparation`, sourceText(row.preparation), values.preparation);
    put(`${base}/prep/note`, sourceText(row.kitchenPrep?.note), values['kitchenPrep.note']);
    put(`${base}/prep/size`, typeof row.kitchenPrep?.size === 'string' ? row.kitchenPrep.size.trim() || undefined : undefined, values['kitchenPrep.size']);
  });
  (dish.steps ?? []).forEach((_step, index) => {
    const step = recipe.steps?.[index];
    if (step?.id) put(`/steps/${index}/text`, sourceText(step.text), t.steps?.[step.id]?.text);
  });
  return { schemaVersion: '1', dishRef, snapshotHash: provenance.snapshotHash, recipeId: target.recipeId, recipeVersion: target.version, entries };
}
