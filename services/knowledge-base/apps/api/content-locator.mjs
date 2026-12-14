// One source locator for local AI tasks over recipe text (ADR-0013 §2.2–2.3).
// A field is addressed by its subject (candidate + digest, or recipe + version), a stable target
// (the recipe itself, an ingredient row ID or a step ID), the field name and a fingerprint of its source.
// Classification (05) and translation (06) can share these addresses and still write separate fields.
import { createHash } from 'node:crypto';

export const TARGET_LANGS = ['en', 'uk'];
/** Field → target kind. I18n fields have a document slot per language; amount and size are plain strings. */
export const FIELD_TARGET = { title: 'recipe', description: 'recipe', name: 'ingredient', preparation: 'ingredient', amount: 'ingredient', kitchenNote: 'ingredient', size: 'ingredient', text: 'step' };
const PLAIN_FIELDS = new Set(['amount', 'size']);
const HAN = /\p{Script=Han}/u;

const zh = value => value && typeof value === 'object' && typeof value.zh === 'string' ? value.zh.trim() : '';
const slots = value => value && typeof value === 'object' ? TARGET_LANGS.filter(lang => typeof value[lang] === 'string' && value[lang].trim()) : [];

/** Only text with Chinese characters needs a translation; "1.5 g" or "Oreo" reads the same in every language. */
export const needsTranslation = source => HAN.test(source);

/**
 * The recorded original amount exactly as a frozen dish shows it (knowledge-materialization.ts):
 * a legacy row's words, or its exact value and unit when no words were kept; a format 3 row's originalAmount.
 * An unrecorded legacy amount is a page placeholder, not recipe text.
 */
export function amountSource(row) {
  if (row?.amount && typeof row.amount === 'object') {
    const raw = typeof row.amount.raw === 'string' ? row.amount.raw.trim() : '';
    if (raw) return raw;
    return row.amount.kind === 'exact' && row.amount.value && row.amount.unit ? `${row.amount.value} ${row.amount.unit}` : '';
  }
  return typeof row?.originalAmount === 'string' ? row.originalAmount.trim() : '';
}

/** Changing the source or the row name a phrase depends on ("一块" ginger vs tofu) invalidates the translation. */
export function fingerprint(field, source, context = '') {
  return createHash('sha256').update(JSON.stringify(['v1', field, source, context])).digest('hex');
}

/** Every translatable field of one recipe document, in document order. */
export function locate(recipe) {
  const fields = [];
  const add = (targetKind, targetId, field, source, context, value) => {
    if (!source) return;
    fields.push({ targetKind, targetId, field, source, context, sourceHash: fingerprint(field, source, context),
      present: PLAIN_FIELDS.has(field) ? [] : slots(value), needed: needsTranslation(source) });
  };
  add('recipe', '', 'title', zh(recipe?.title), '', recipe?.title);
  add('recipe', '', 'description', zh(recipe?.description), '', recipe?.description);
  for (const row of Array.isArray(recipe?.ingredients) ? recipe.ingredients : []) {
    if (typeof row?.id !== 'string') continue;
    const name = zh(row.name);
    add('ingredient', row.id, 'name', name, '', row.name);
    add('ingredient', row.id, 'preparation', zh(row.preparation), name, row.preparation);
    add('ingredient', row.id, 'amount', amountSource(row), name);
    add('ingredient', row.id, 'kitchenNote', zh(row.kitchenPrep?.note), name, row.kitchenPrep?.note);
    add('ingredient', row.id, 'size', typeof row.kitchenPrep?.size === 'string' ? row.kitchenPrep.size.trim() : '', name);
  }
  for (const step of Array.isArray(recipe?.steps) ? recipe.steps : []) {
    if (typeof step?.id === 'string') add('step', step.id, 'text', zh(step.text), '', step.text);
  }
  return fields;
}

export const fieldKey = (targetKind, targetId, field) => `${targetKind}\u0000${targetId}\u0000${field}`;
