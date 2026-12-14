// Shared source locator (ADR-0013 §1, §2.3). Classification (05) and translation (06) address the same thing:
//   subject  {kind:'recipe',recipeId,version} | {kind:'candidate',candidateId,digest} | {kind:'ingredient',ingredientId,version}
//   target   {kind:'dish'} | {kind:'ingredient',rowId} | {kind:'step',stepId} | {kind:'record'} (a standard ingredient itself)
//   field    e.g. 'role' / 'course' (05) or 'title' / 'name' / 'text' (06)
//   fingerprint of the source the result depends on.
// A result stays valid for a newer candidate version or the saved recipe while the target keeps its stable id and
// its fingerprint is unchanged; anything else is re-queued. Pure functions only: no database access here.
import { hash } from './validation.mjs';

const LANGS = ['zh', 'en', 'uk'];

/** The source text of a localized value: the first language present in zh → en → uk (docs/i18n.md). */
export function sourceText(value) {
  if (!value || typeof value !== 'object') return null;
  for (const lang of LANGS) if (typeof value[lang] === 'string' && value[lang].trim()) return value[lang].trim();
  return null;
}

/** The original words of an amount, identical for a legacy `amount` and the format 3 `originalAmount` it upgrades to. */
export function originalWords(row) {
  if (typeof row?.originalAmount === 'string') return row.originalAmount.trim();
  const amount = row?.amount;
  if (!amount) return '';
  if (typeof amount.raw === 'string' && amount.raw.trim()) return amount.raw.trim();
  return amount.kind === 'exact' ? `${amount.value} ${amount.unit}` : '';
}

export const fieldFingerprint = value => hash({ v: 1, value: value ?? null });

/** What a row's role and identity depend on: the dish it is in and the row's own words, not its translations. */
export function rowFingerprint(recipe, row) {
  return hash({ v: 1, title: sourceText(recipe.title), name: sourceText(row.name), original: originalWords(row),
    preparation: sourceText(row.preparation), rawText: typeof row.rawText === 'string' ? row.rawText.trim() : '' });
}

const plain = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * Everything a dish judgment (class, standalone, animal ingredients, meat slot) rests on, for one exact recipe version
 * (weekly-menu-eligibility c760e06): title, description, each row's name, original words, canteen amount, role,
 * preparation, raw text and kitchen notes (cut, timing, technique used), and every step. Source text only, so a display
 * translation never changes it. The judgment does not read standard-ingredient records (each row's animal source is
 * judged from its own words), so bindings and record revisions are not part of it: adopting a mapping does not void a
 * judgment. If a judgment ever reads a record, the revision it read must join this basis.
 */
export function judgmentBasis(recipe) {
  return { title: sourceText(recipe.title), description: sourceText(recipe.description),
    rows: (recipe.ingredients ?? []).map(row => ({ name: sourceText(row.name), original: originalWords(row) || null,
      qty: row.qty ? { value: row.qty.value ?? null, unit: row.qty.unit } : null,
      role: row.role && row.role !== 'unspecified' ? row.role : null, preparation: sourceText(row.preparation), rawText: plain(row.rawText),
      kitchen: row.kitchenPrep ? { note: sourceText(row.kitchenPrep.note), size: plain(row.kitchenPrep.size), timing: row.kitchenPrep.timing ?? null,
        techniqueId: row.kitchenPrep.techniqueId ?? null } : null })),
    steps: (recipe.steps ?? []).map(step => ({ text: sourceText(step.text), techniqueId: step.techniqueId ?? null })) };
}

/** The dish judgment fingerprint (v2). v1 covered only title, description and row names, which Sol showed is not proof. */
export const dishFingerprint = recipe => hash({ v: 2, basis: judgmentBasis(recipe) });

/**
 * The dish an AI answer about a row was judged in. The job sends the whole dish, every row with its kitchen notes and every
 * step, so what it says about one row (its role, and its identity) rests on all of it, not on the row alone (Sol's review
 * of de84701, finding 2; Sol's review and Astra's check of 9b8d138): rows told apart only by kitchen notes or steps share
 * one row fingerprint. Roles are left out, so writing a role does not change the context it was judged in; bindings are not
 * part of the basis at all.
 */
export const answerContext = recipe => {
  const basis = judgmentBasis(recipe);
  return hash({ v: 1, basis: { ...basis, rows: basis.rows.map(({ role: _role, ...rest }) => rest) } });
};

/** Every translatable source field of a recipe or candidate document, with its locator target and fingerprint. */
export function translatableFields(recipe) {
  const out = [];
  const add = (target, field, source) => { if (source) out.push({ target, field, source, fingerprint: fieldFingerprint(source) }); };
  add({ kind: 'dish' }, 'title', sourceText(recipe.title));
  add({ kind: 'dish' }, 'description', sourceText(recipe.description));
  for (const row of recipe.ingredients ?? []) {
    const target = { kind: 'ingredient', rowId: row.id };
    add(target, 'name', sourceText(row.name));
    add(target, 'preparation', sourceText(row.preparation));
    add(target, 'original', originalWords(row) || null);
    add(target, 'rawText', typeof row.rawText === 'string' && row.rawText.trim() ? row.rawText.trim() : null);
    add(target, 'kitchenPrep.note', sourceText(row.kitchenPrep?.note));
    add(target, 'kitchenPrep.size', typeof row.kitchenPrep?.size === 'string' && row.kitchenPrep.size.trim() ? row.kitchenPrep.size.trim() : null);
  }
  for (const step of recipe.steps ?? []) add({ kind: 'step', stepId: step.id }, 'text', sourceText(step.text));
  return out;
}

/** Canonical comparison form of a name or attribute: Unicode NFKC, trimmed, inner spaces collapsed, Latin lower case. */
export function normalizeName(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

/** The identity key of a standard ingredient. Different part, purchase form or variety is a different ingredient. */
export function identityKey({ base, part, form, variety }) {
  return ['base', 'part', 'form', 'variety'].map((name, index) => `${name}=${normalizeName([base, part, form, variety][index])}`).join('|');
}

/** A locator subject for a saved recipe revision or an immutable candidate. */
export const recipeSubject = (recipeId, version) => ({ kind: 'recipe', recipeId, version });
export const candidateSubject = (candidateId, digest) => ({ kind: 'candidate', candidateId, digest });
/** A standard ingredient revision. A bound row is published under the standard name, so 06 translates it here. */
export const ingredientSubject = (ingredientId, version) => ({ kind: 'ingredient', ingredientId, version });
export function ingredientFields(ingredient) {
  const name = sourceText(ingredient?.name);
  return name ? [{ target: { kind: 'record' }, field: 'name', source: name, fingerprint: fieldFingerprint(name) }] : [];
}
