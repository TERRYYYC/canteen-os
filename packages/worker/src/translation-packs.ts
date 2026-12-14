/**
 * Same-version translation packs for frozen KB dishes (ADR-0013 §3). A pack is built from the KB revision the
 * dish was frozen from (its own recipe ID and version, never the latest recipe) and holds an entry only where the
 * KB source text equals the text the frozen files show. The frozen files are never changed.
 */
import { packSources, type AnyDish, type AnyIngredient, type TranslationPack, type TranslationPackEntry } from '@canteenos/core';

type Localized = { zh?: string; en?: string; uk?: string };
type Value = { en?: { text?: unknown }; uk?: { text?: unknown } };
type RowFields = 'name' | 'preparation' | 'amount' | 'kitchenNote' | 'size';
export type KnowledgeTranslations = {
  title?: Value; description?: Value;
  ingredients?: Record<string, Partial<Record<RowFields, Value>>>;
  steps?: Record<string, { text?: Value }>;
};
type KbRow = { id?: string; name?: Localized; preparation?: Localized; amount?: { kind?: string; raw?: string; value?: string; unit?: string };
  originalAmount?: string; kitchenPrep?: { note?: Localized; size?: string } };
export type KnowledgeRevision = { id?: unknown; version?: unknown; recipe?: { title?: Localized; description?: Localized; ingredients?: KbRow[]; steps?: { id?: string; text?: Localized }[] };
  translations?: KnowledgeTranslations };

const DISH_REF = /^kb-([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})-v([1-9][0-9]{0,8})$/;
/** kb-<recipe UUID without dashes>-v<version>: which KB revision a frozen dish came from. */
export function dishRecipe(dishRef: string): { recipeId: string; version: number } | null {
  const match = DISH_REF.exec(dishRef);
  return match ? { recipeId: match.slice(1, 6).join('-'), version: Number(match[6]) } : null;
}

const zh = (value: Localized | undefined) => typeof value?.zh === 'string' && value.zh.trim() ? value.zh.trim() : undefined;
/** The recorded original amount as the frozen dish shows it (same rule as the KB locator and materialization). */
function amountSource(row: KbRow): string | undefined {
  if (row.amount && typeof row.amount === 'object') {
    const raw = typeof row.amount.raw === 'string' ? row.amount.raw.trim() : '';
    if (raw) return raw;
    return row.amount.kind === 'exact' && row.amount.value && row.amount.unit ? `${row.amount.value} ${row.amount.unit}` : undefined;
  }
  return typeof row.originalAmount === 'string' && row.originalAmount.trim() ? row.originalAmount.trim() : undefined;
}
const textOf = (value: { text?: unknown } | undefined) => typeof value?.text === 'string' && value.text.trim() ? value.text.trim() : undefined;

/**
 * The pack for one frozen dish. With `ingredients`, ingredient names are checked against the frozen ingredient files
 * too (required before writing to Git); without them the page still checks each name against its own files.
 */
export function buildTranslationPack(dishRef: string, dish: AnyDish, revision: KnowledgeRevision, ingredients?: Record<string, AnyIngredient>): TranslationPack | null {
  const target = dishRecipe(dishRef);
  const provenance = dish.provenance as { source?: string; recipeId?: string; recipeVersion?: number; snapshotHash?: string } | undefined;
  if (!target || provenance?.source !== 'knowledge' || provenance.recipeId !== target.recipeId || provenance.recipeVersion !== target.version ||
    typeof provenance.snapshotHash !== 'string' || revision.id !== target.recipeId || revision.version !== target.version) return null;
  const recipe = revision.recipe ?? {}, t = revision.translations ?? {};
  const frozen = packSources(dish, ingredients ?? {});
  const entries: TranslationPackEntry[] = [];
  const put = (path: string, kbSource: string | undefined, value: Value | undefined, checkFrozen = true) => {
    const en = textOf(value?.en), uk = textOf(value?.uk);
    if (!kbSource || (!en && !uk) || (checkFrozen && frozen.get(path) !== kbSource)) return;
    entries.push({ path, source: kbSource, ...(en ? { en } : {}), ...(uk ? { uk } : {}) });
  };
  put('/name', zh(recipe.title), t.title);
  put('/description', zh(recipe.description), t.description);
  (dish.components ?? []).forEach((component, index) => {
    const rowId = 'knowledgeIngredientId' in component ? component.knowledgeIngredientId : undefined;
    const row = recipe.ingredients?.[index];
    if (!rowId || !row || row.id !== rowId) return;
    const values = t.ingredients?.[rowId] ?? {}, base = `/components/${index}`;
    put(`${base}/name`, zh(row.name), values.name, ingredients !== undefined);
    put(`${base}/originalAmount`, amountSource(row), values.amount);
    put(`${base}/originalPreparation`, zh(row.preparation), values.preparation);
    put(`${base}/prep/note`, zh(row.kitchenPrep?.note), values.kitchenNote);
    put(`${base}/prep/size`, typeof row.kitchenPrep?.size === 'string' ? row.kitchenPrep.size.trim() || undefined : undefined, values.size);
  });
  (dish.steps ?? []).forEach((_step, index) => {
    const step = recipe.steps?.[index];
    if (step?.id) put(`/steps/${index}/text`, zh(step.text), t.steps?.[step.id]?.text);
  });
  return { schemaVersion: '1', dishRef, snapshotHash: provenance.snapshotHash, recipeId: target.recipeId, recipeVersion: target.version, entries };
}
