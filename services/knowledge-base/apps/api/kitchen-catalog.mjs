// Kitchen catalog (ADR-0013 §2.2-2.4): AI classifies ingredient roles, binds rows to shared standard ingredients and
// gives each dish a course and composition. Saved recipes receive results as a new immutable revision; candidates keep
// their original document and receive them when saved. Every conclusion keeps its locator, fingerprint and basis.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { fail } from './errors.mjs';
import { hash, recipeBody } from './validation.mjs';
import { transaction } from './database.mjs';
import { currentCandidateOf } from './candidate-order.mjs';
import { transferDishTags } from './dish-tags.mjs';
import { ingredientBody } from './standard-ingredients.mjs';
import { dishFingerprint, answerContext, identityKey, ingredientFields, normalizeName, rowFingerprint, sourceText, translatableFields } from './kitchen-locator.mjs';
import { MAX_DISH_CHARS, contentRow, dishContent, dishInput, inputDigest, inputSize } from './kitchen-input.mjs';

const schema = JSON.parse(readFileSync(new URL('../../contracts/kitchen-catalog.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
ajv.addSchema(schema);
const checkBatch = ajv.compile({ $ref: `${schema.$id}#/$defs/batch` });
const checkHuman = ajv.compile({ $ref: `${schema.$id}#/$defs/humanClassification` });

const DISH_FIELDS = ['course', 'composition'];
const ROW_FIELDS = ['role', 'ingredient'];
const GAP = new Set(['missing', 'stale']);
// Meat and poultry differ by part: breast, bone-in leg and "chicken, part not said" are three things to buy.
const NEEDS_PART = new Set(['meat', 'poultry']);
// A job that states with each item what it sent (kitchen-classify version 3 on); see sawWholeDish.
const fromVersion3 = generator => generator?.name === 'kitchen-classify' && Number(generator.version) >= 3;
const VAGUE = /^(未明|不明|未知|不详|未说明|未注明|部位未明|部位不明|待核|身份待核|unknown|unspecified|n\/a|none|-)$/i;
const MAX_ALIASES = 50;
const json = JSON.stringify;
const page64 = value => Buffer.from(json(value)).toString('base64url');
// A person's write is their own request: the same content sent again under a new key is a new write (Sol, finding 5).
// Only write_receipts replays, by request key. AI batches stay content-addressed: the same answers apply once.
const personBatch = headers => hash({ kind: 'person', actor: headers.actor, key: headers.key });

function cursorOf(value, filter) {
  if (value === undefined) return undefined;
  try {
    if (typeof value !== 'string' || value.length > 1000 || !/^[A-Za-z0-9_-]+$/.test(value)) throw Error();
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (parsed.filter !== filter || typeof parsed.after !== 'string' || parsed.after.length > 120) throw Error();
    return parsed.after;
  } catch { fail(400, 'INVALID_CURSOR', '分页游标不属于当前查询。'); }
}
function limitOf(value, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > max) fail(400, 'INVALID_LIMIT', `每页数量必须为 1 到 ${max}。`);
  return Number(value);
}
function onlyKeys(query, keys) {
  if (!query || typeof query !== 'object' || Object.keys(query).some(key => !keys.includes(key))) fail(400, 'INVALID_QUERY', '查询参数不正确。');
}

export class KitchenCatalog {
  constructor(repo, ingredients) { this.repo = repo; this.ingredients = ingredients; this.db = repo.db; }

  // ---- current subjects (the shared denominator for 05 and 06) ----
  // Every unarchived saved recipe at its current version, plus the latest candidate of each source still waiting to be
  // saved. Non-recipe sources, rejected and historical candidates never come back (ADR-0013 §2.1).
  // The current candidate of a source is its latest: newest first, two made in the same millisecond in the order they were
  // made in (rowid), as the save decides it too (favorites.mjs).
  subjectHeaders() {
    return this.repo.all(`SELECT 'candidate' AS kind, c.id AS id, c.digest AS version FROM favorite_source_items i
      JOIN favorite_candidates c ON c.id=${currentCandidateOf('i.id')}
      WHERE i.state<>'non_recipe' AND c.status='needs_review'
      UNION ALL SELECT 'recipe', id, version FROM recipes WHERE archived_at IS NULL
      ORDER BY kind, id`);
  }
  subjectKeys() { return this.subjectHeaders().map(row => `${row.kind}:${row.id}`); }
  entry(key) {
    const [kind, id] = key.split(':');
    if (kind === 'recipe') return this.recipeTarget(id, this.repo.recipeRow(id).version);
    const row = this.repo.one('SELECT id,digest,source_item_id,document FROM favorite_candidates WHERE id=?', id);
    return { kind: 'candidate', subject: { kind: 'candidate', candidateId: row.id, digest: row.digest }, sourceItemId: row.source_item_id,
      lineage: `source:${row.source_item_id}`, recipe: JSON.parse(row.document).recipe };
  }
  recipeTarget(id, version) {
    const doc = JSON.parse(this.repo.one('SELECT document FROM recipe_revisions WHERE recipe_id=? AND version=?', id, version).document);
    return { kind: 'recipe', subject: { kind: 'recipe', recipeId: id, version }, lineage: `recipe:${id}`, recipe: doc.recipe };
  }

  // Where a row's results may come from: its own source, or the source it was saved from. Two dishes that happen to
  // share a row id and words never borrow each other's results.
  lineagesOf(target) {
    if (target.subject.kind === 'candidate') return [target.lineage];
    return [target.lineage, ...this.repo.all("SELECT DISTINCT source_item_id FROM favorite_candidates WHERE recipe_id=? AND status='approved'", target.subject.recipeId)
      .map(row => `source:${row.source_item_id}`)];
  }
  // The one check for every AI answer about a row, its role or its identity (Sol's review of 9b8d138; Astra's check of the
  // same commit): it speaks for the row only in the dish it was judged in, with the same rows in the same places and the
  // same words everywhere (other rows, kitchen notes, steps; roles aside), all of it seen. Batch writes, reads, proposals,
  // rule reuse, candidate previews, saving a candidate and restoring automatic matching all go through it.
  speaksFor(result, here) {
    const seen = this.judgedShape(result);
    return Boolean(seen) && seen.ids === here.ids && seen.context === here.context && this.sawWholeDish(result);
  }
  shapeOf(recipe) { return { ids: json((recipe?.ingredients ?? []).map(row => row.id)), context: answerContext(recipe ?? {}) }; }
  // The newest AI answer about one row that still speaks for the dish as it is now. Older ones stay recorded; they keep the
  // row from reading as never judged.
  answerFor(rowId, field, fingerprint, lineages, here) {
    return this.repo.all(`SELECT id,rowid AS seq,lineage,row_id,fingerprint,value,basis,batch_id,subject_kind,subject_id,subject_version,subject_digest FROM kitchen_results WHERE row_id=? AND field=? AND fingerprint=? AND origin='ai' AND lineage IN (${lineages.map(() => '?').join(',')})
      ORDER BY rowid DESC`, rowId, field, fingerprint, ...lineages).find(result => this.speaksFor(result, here)) ?? null;
  }
  // A person's explicit choice for one row (bind, or explicitly not bind), traced by lineage and row id, never by
  // fingerprint: reopening, new cuts, reordering, reruns and late results cannot override it. 'auto' gives it back.
  humanDecision(rowId, lineages) {
    const row = this.repo.one(`SELECT value,basis FROM kitchen_results WHERE row_id=? AND field='ingredient' AND origin='human' AND lineage IN (${lineages.map(() => '?').join(',')})
      ORDER BY rowid DESC LIMIT 1`, rowId, ...lineages);
    if (!row) return null;
    const basis = JSON.parse(row.basis);
    return basis.decision === 'auto' ? null : { value: row.value, basis };
  }
  // A person's role for one row (Astra's design 003e519): set by hand, or set back to 未分类 (value null). Traced by
  // lineage and row id like a binding decision, and kept apart from it.
  humanRole(rowId, lineages) {
    return this.repo.one(`SELECT value,basis FROM kitchen_results WHERE row_id=? AND field='role' AND origin='human' AND lineage IN (${lineages.map(() => '?').join(',')})
      ORDER BY rowid DESC LIMIT 1`, rowId, ...lineages) ?? null;
  }
  // The rows whose current role the AI job actually wrote into a saved recipe: the revision where each row's current role
  // began was written by the job (actor 'agent'), never by a person (Astra's check of 510c615). An answer that merely
  // agrees with a role a person set, at creation or on a row added in an edit, does not make that role AI's own.
  // Revisions are immutable, so the answer for one recipe version never changes and is kept in a small cache.
  aiFilledRoles(recipeId, version) {
    const key = `${recipeId}@${version}`;
    if (this.roleCache?.has(key)) return this.roleCache.get(key);
    const roleOf = row => (row.role && row.role !== 'unspecified' ? row.role : null);
    const revisions = this.repo.all('SELECT version,actor,document FROM recipe_revisions WHERE recipe_id=? AND version<=? ORDER BY version DESC', recipeId, version);
    const rolesAt = revision => new Map((JSON.parse(revision.document).recipe?.ingredients ?? []).map(row => [row.id, roleOf(row)]));
    const open = new Map([...(revisions.length ? rolesAt(revisions[0]) : new Map())].filter(([, role]) => role)), began = new Map();
    for (const revision of revisions) {
      const roles = rolesAt(revision);
      for (const [rowId, role] of [...open]) if (roles.get(rowId) === role) began.set(rowId, revision.actor); else open.delete(rowId);
      if (!open.size) break;
    }
    const filled = new Set([...began].filter(([, actor]) => actor === 'agent').map(([rowId]) => rowId));
    this.roleCache ??= new Map();
    if (this.roleCache.size > 2000) this.roleCache.clear();
    this.roleCache.set(key, filled);
    return filled;
  }
  rowField(rowId, field, fingerprint, documentValue, lineages, here, aiFilled = false) {
    if (field === 'ingredient') {
      const human = this.humanDecision(rowId, lineages);
      if (human) return { value: human.value, status: 'human', origin: 'human', decision: human.basis.decision };
    }
    if (field === 'role') {
      const human = this.humanRole(rowId, lineages);
      if (human) return { value: human.value, status: 'human', origin: 'human' };
    }
    const result = this.answerFor(rowId, field, fingerprint, lineages, here);
    const basis = result ? JSON.parse(result.basis) : undefined;
    if (!documentValue && result?.value === null && basis?.outcome === 'proposed')
      return { value: null, status: 'proposed', origin: 'ai', proposal: { key: basis.key, standardName: basis.identity?.standardName?.zh } };
    if (documentValue) {
      // A role is AI's own only if the job wrote it; then it is judged again once its basis changes. A person's role, or
      // one of unknown origin, is kept, even when an answer happens to agree.
      if (field === 'role' && !aiFilled) return { value: documentValue, status: 'kept', origin: null };
      if (result?.value === documentValue) return { value: documentValue, status: 'classified', origin: 'ai' };
      // AI's own role with no answer that still speaks for this dish (it changed since, or the job saw it cut): judged again,
      // and a new answer may replace it.
      if (field === 'role' && !result) return { value: documentValue, status: 'stale', origin: 'ai' };
      return { value: documentValue, status: 'kept', origin: null };
    }
    if (result) return { value: result.value, status: result.value === null ? 'unknown' : 'recorded', origin: 'ai',
      ...(result.value === null && basis ? { reason: basis.outcome ?? 'unspecified', ...(basis.identity?.reason ? { note: basis.identity.reason } : basis.text ? { note: basis.text } : {}),
        ...(basis.conflictWith ? { proposed: basis.identity?.standardName?.zh, conflictWith: basis.conflictWith } : {}) } : {}) };
    const old = this.repo.one(`SELECT 1 FROM kitchen_results WHERE row_id=? AND field=? AND lineage IN (${lineages.map(() => '?').join(',')}) LIMIT 1`, rowId, field, ...lineages);
    return { value: null, status: old ? 'stale' : 'missing', origin: null };
  }
  rowView(recipe, row, lineages, here, filled = new Set()) {
    const fingerprint = rowFingerprint(recipe, row);
    // The content fields come from the one builder the job's input and the knowledge base's check of it share.
    return { rowId: row.id, ...contentRow(row), fingerprint,
      role: this.rowField(row.id, 'role', fingerprint, row.role && row.role !== 'unspecified' ? row.role : null, lineages, here, filled.has(row.id)),
      ingredient: this.rowField(row.id, 'ingredient', fingerprint, row.ingredientId ?? null, lineages, here) };
  }
  humanDish(lineage, field) {
    return this.repo.one('SELECT value,basis FROM kitchen_results WHERE lineage=? AND field=? AND origin=\'human\' AND row_id IS NULL ORDER BY rowid DESC LIMIT 1', lineage, field);
  }
  // The AI judgment that counts for one exact version: the newest made on this fingerprint and these very row ids, in
  // order (versions can share a fingerprint with swapped ids). Class, composition and eligibility all come from this one
  // judgment, so they never mix answers from different judgments (08's relay of Sol's review of 3c5c868).
  aiJudgment(lineage, recipe, fingerprint) {
    const current = json((recipe.ingredients ?? []).map(item => item.id));
    return this.repo.all("SELECT id,rowid AS seq,lineage,row_id,batch_id,value,basis,subject_kind,subject_id,subject_version,subject_digest FROM kitchen_results WHERE lineage=? AND field='course' AND origin='ai' AND fingerprint=? AND row_id IS NULL ORDER BY rowid DESC", lineage, fingerprint)
      .find(result => json(this.judgedRowIds(result)) === current && this.sawWholeDish(result)) ?? null;
  }
  // A judgment, or an answer about a row, counts only if it provably rests on the whole dish, by what the job that sent it
  // could have left out (Sol's reviews of de84701, finding 3, 9b8d138, finding 3, and 17c1ae5, finding 1; Astra's boundary,
  // catalog-17c1ae5.json). Otherwise the dish or the row is judged again; the old receipt itself stays.
  // - From version 3 every item states the digest of the dish content it sent, and the batch gate compared it with the
  //   subject's own content (sentWhole): a stored version-3 answer rests on the whole dish.
  // - Version 2 sent every step unless the input passed the size limit, then none. Its name-conflict retry re-asked the
  //   conflicting rows with hints that were never recorded, which can take a dish over the limit; so its answers about a row
  //   that had a name conflict in an earlier batch prove nothing. Whole-dish answers never came from the retry.
  // - Version 1, and anything else, also cut steps at 30 of 240 characters.
  // An adoption judges nothing itself (Sol's review of 17c1ae5, finding 2): it counts only while the proposal it adopted would.
  sawWholeDish(result) {
    const generator = this.generatorOf(result.batch_id);
    if (generator.name === 'adoption') return this.adoptionStands(result);
    if (fromVersion3(generator)) return true;
    const recipe = this.judgedDocument(result);
    return Boolean(recipe) && this.legacyWhole(generator, recipe) && !(result.row_id && this.conflictBefore(this.resultLineages(result), result.row_id, result.seq, result.batch_id));
  }
  // The batch gate's half: whether what a job sent for one item was the whole of the subject it names.
  sentWhole(generator, seen, item) {
    if (fromVersion3(generator)) return item.input?.digest === inputDigest(dishInput(dishContent(seen)));
    return this.legacyWhole(generator, seen);
  }
  legacyWhole(generator, recipe) {
    if (this.inputSizeOf(recipe) > MAX_DISH_CHARS) return false;
    if (generator.name === 'kitchen-classify' && generator.version === '2') return true;
    const steps = recipe.steps ?? [];
    return steps.length <= 30 && steps.every(step => (sourceText(step.text) ?? '').length <= 240);
  }
  // The size of a stored document's input as the job measured it. Documents are cached per exact subject (judgedDocument)
  // and never change, so the size is kept per document.
  inputSizeOf(recipe) {
    this.sizeCache ??= new WeakMap();
    if (!this.sizeCache.has(recipe)) this.sizeCache.set(recipe, inputSize(dishInput(dishContent(recipe))));
    return this.sizeCache.get(recipe);
  }
  // A name conflict on this row, recorded before the answer and in another batch: the answer may be the conflict retry's.
  conflictBefore(lineages, rowId, before = Number.MAX_SAFE_INTEGER, batchId = null) {
    return Boolean(this.repo.one(`SELECT 1 FROM kitchen_results WHERE lineage IN (${lineages.map(() => '?').join(',')}) AND row_id=? AND field='ingredient' AND rowid<? AND batch_id IS NOT ?
      AND json_extract(basis,'$.outcome')='name-conflict' LIMIT 1`, ...lineages, rowId, before, batchId));
  }
  resultLineages(result) { return this.lineagesOf({ subject: { kind: result.subject_kind, recipeId: result.subject_id }, lineage: result.lineage }); }
  // The proposal an adoption confirmed for this row must speak for the dish the adoption bound, by the same rules; one
  // adopted under older rules that cannot leaves the row open. The adoption's receipt and record, a binding already written
  // into a revision, and anything already fixed stay as they are.
  // - From this fix on the adoption records the very result the preview offered: one batch can hold answers for two
  //   candidates of one source with the same row, words, identity and lineage (Sol's review of 890fdba, finding 2).
  // - An older adoption names no result: it stands if a proposal of the same identity for the same row and words, recorded
  //   before it (in the batch it names, if it names one), speaks for the dish; that is the one the preview would offer.
  adoptionStands(result) {
    const basis = JSON.parse(result.basis), shape = this.judgedShape(result);
    if (!shape) return false;
    const columns = 'id,rowid AS seq,lineage,row_id,fingerprint,value,basis,batch_id,subject_kind,subject_id,subject_version,subject_digest';
    if (basis.proposalResult) {
      const source = this.repo.one(`SELECT ${columns} FROM kitchen_results WHERE id=? AND row_id=? AND field='ingredient' AND origin='ai'`, basis.proposalResult, result.row_id);
      return Boolean(source) && this.speaksFor(source, shape);
    }
    const lineages = this.resultLineages(result);
    return this.repo.all(`SELECT ${columns} FROM kitchen_results WHERE row_id=? AND field='ingredient' AND origin='ai' AND fingerprint=? AND lineage IN (${lineages.map(() => '?').join(',')})
      AND rowid<? AND json_extract(basis,'$.outcome')='proposed' AND json_extract(basis,'$.key')=? AND (? IS NULL OR batch_id=?) ORDER BY rowid DESC`,
      result.row_id, result.fingerprint, ...lineages, result.seq, basis.key ?? null, basis.proposal ?? null, basis.proposal ?? null).some(source => this.speaksFor(source, shape));
  }
  generatorOf(batchId) {
    if (this.generatorCache?.has(batchId)) return this.generatorCache.get(batchId);
    const row = this.repo.one('SELECT generator FROM kitchen_batches WHERE id=?', batchId);
    if (!row) return {}; // not cached: a batch is recorded only once its items are applied
    this.generatorCache ??= new Map();
    if (this.generatorCache.size > 2000) this.generatorCache.clear();
    this.generatorCache.set(batchId, JSON.parse(row.generator));
    return this.generatorCache.get(batchId);
  }
  // One field of the judgment found above, from its exact subject: one batch can carry answers for two candidate versions of
  // the same source with the same words, which share a lineage and a fingerprint (Sol's review of 510c615, finding 2).
  judgmentField(judgment, field) {
    if (field === 'course') return judgment;
    return this.repo.one(`SELECT value,basis,batch_id FROM kitchen_results WHERE batch_id=? AND subject_kind=? AND subject_id=? AND subject_version IS ? AND subject_digest IS ?
      AND field=? AND origin='ai' AND row_id IS NULL ORDER BY rowid DESC LIMIT 1`, judgment.batch_id, judgment.subject_kind, judgment.subject_id, judgment.subject_version, judgment.subject_digest, field);
  }
  dishField(lineage, field, fingerprint, judgment) {
    const human = this.humanDish(lineage, field);
    if (human) return { value: human.value, status: human.value === null ? 'unknown' : 'classified', origin: 'human' };
    const ai = judgment ? this.judgmentField(judgment, field) : null;
    if (ai) return { value: ai.value, status: ai.value === null ? 'unknown' : 'classified', origin: 'ai', basis: JSON.parse(ai.basis).text };
    const old = this.repo.one('SELECT 1 FROM kitchen_results WHERE lineage=? AND field=? AND row_id IS NULL LIMIT 1', lineage, field);
    return { value: null, status: old ? 'stale' : 'missing', origin: null };
  }
  // A saved version is judged exactly as stored. A candidate is judged as it will be saved: its recorded roles and
  // authorized bindings overlaid by the same rule the save applies (applyOnTransfer), so the fingerprints agree.
  effectiveRecipe(target, lineages = this.lineagesOf(target)) {
    if (target.subject.kind === 'recipe') return target.recipe;
    const recipe = structuredClone(target.recipe), here = this.shapeOf(target.recipe);
    for (const row of recipe.ingredients ?? []) {
      const print = rowFingerprint(target.recipe, row);
      if (!row.role || row.role === 'unspecified') {
        const role = this.answerFor(row.id, 'role', print, lineages, here)?.value;
        if (role) row.role = role;
      }
      if (!row.ingredientId && !this.humanDecision(row.id, lineages)) {
        const id = this.answerFor(row.id, 'ingredient', print, lineages, here)?.value;
        if (id && this.repo.one('SELECT 1 FROM ingredients WHERE id=?', id)) row.ingredientId = id;
      }
    }
    return recipe;
  }
  judgmentPrint(target, lineages) { return dishFingerprint(this.effectiveRecipe(target, lineages)); }
  // weekly-menu-eligibility (c760e06): a judgment is valid only for the exact basis it was made on. The meat slot is
  // derived here from the version's own roles: only a flesh ingredient used as a main makes it true; flesh used only to
  // season makes it false; a flesh row whose role nobody could decide leaves it unknown. A person's meat label alone,
  // or "contains animal" alone, never makes it true.
  eligibility(lineage, recipe, fingerprint, composition, judgment = this.aiJudgment(lineage, recipe, fingerprint)) {
    // The animal evidence is keyed by row id, which the content fingerprint does not cover: a judgment applies only if
    // every id still names the same content as on the version it was made on, i.e. the same ids in the same order (Sol's
    // review of d62bdb2, finding 1). Swapped or replaced ids leave a gap until the version is judged again.
    const judged = judgment ? JSON.parse(judgment.basis).judgment : undefined;
    if (!judged) {
      const old = this.repo.one("SELECT 1 FROM kitchen_results WHERE lineage=? AND field='course' AND origin='ai' AND row_id IS NULL LIMIT 1", lineage);
      return { basisFingerprint: fingerprint, status: old ? 'stale' : 'missing', standalone: null, containsAnimalIngredients: null, meatSlotEligible: null, conflicts: [] };
    }
    const rows = (recipe.ingredients ?? []).map(item => ({ role: item.role && item.role !== 'unspecified' ? item.role : null, animal: judged.animal?.[item.id] ?? null }));
    const contains = rows.some(item => item.animal === 'flesh' || item.animal === 'other') || judged.containsAnimalIngredients === true ? true
      : judged.containsAnimalIngredients === false && rows.every(item => item.animal === 'none') ? false : null;
    const value = composition.value;
    const meatSlot = value === null || contains === null ? null
      : value !== 'meat' || contains === false ? false
      : rows.some(item => item.animal === 'flesh' && item.role === 'main') ? true
      : rows.some(item => (item.animal === 'flesh' || item.animal === null) && item.role === null) ? null
      : rows.some(item => item.animal === null && item.role === 'main') ? null
      : rows.some(item => item.animal === 'flesh' || item.animal === 'other') ? false
      : null; // animal ingredients only in the steps: no row for a main to rest on
    const conflicts = composition.origin === 'human' && ((value === 'vegetable' && contains === true) || (value === 'meat' && contains === false)) ? ['composition'] : [];
    return { basisFingerprint: fingerprint, status: 'valid', standalone: judged.standalone ?? null, containsAnimalIngredients: contains, meatSlotEligible: meatSlot,
      ...(judged.animalBasis ? { animalBasis: judged.animalBasis } : {}), conflicts };
  }
  // The exact subject a result was recorded on (a saved revision or an immutable candidate). Both never change, so the
  // document and its shape are cached by exact subject.
  judgedShape(result) {
    const key = `${result.subject_kind}:${result.subject_id}@${result.subject_version ?? result.subject_digest}`;
    if (this.shapeCache?.has(key)) return this.shapeCache.get(key);
    const recipe = this.judgedDocument(result), shape = recipe ? this.shapeOf(recipe) : null;
    this.shapeCache ??= new Map();
    if (this.shapeCache.size > 2000) this.shapeCache.clear();
    this.shapeCache.set(key, shape);
    return shape;
  }
  judgedDocument(result) {
    const key = `${result.subject_kind}:${result.subject_id}@${result.subject_version ?? result.subject_digest}`;
    if (this.documentCache?.has(key)) return this.documentCache.get(key);
    const recipe = this.readDocument(result);
    this.documentCache ??= new Map();
    if (this.documentCache.size > 2000) this.documentCache.clear();
    this.documentCache.set(key, recipe);
    return recipe;
  }
  readDocument(result) {
    const source = result.subject_kind === 'recipe'
      ? this.repo.one('SELECT document FROM recipe_revisions WHERE recipe_id=? AND version=?', result.subject_id, result.subject_version)
      : this.repo.one('SELECT document FROM favorite_candidates WHERE id=?', result.subject_id);
    return source ? JSON.parse(source.document).recipe ?? null : null;
  }
  judgedRowIds(result) {
    const recipe = this.judgedDocument(result);
    return recipe ? (recipe.ingredients ?? []).map(item => item.id) : null;
  }
  dishView(target, lineages = this.lineagesOf(target)) {
    const recipe = this.effectiveRecipe(target, lineages);
    const fingerprint = dishFingerprint(recipe);
    const judgment = this.aiJudgment(target.lineage, recipe, fingerprint);
    const course = this.dishField(target.lineage, 'course', fingerprint, judgment), composition = this.dishField(target.lineage, 'composition', fingerprint, judgment);
    return { fingerprint, course, composition, eligibility: this.eligibility(target.lineage, recipe, fingerprint, composition, judgment) };
  }
  view(target) {
    const { recipe } = target, lineages = this.lineagesOf(target), dish = this.dishView(target, lineages);
    const filled = target.subject.kind === 'recipe' ? this.aiFilledRoles(target.subject.recipeId, target.subject.version) : new Set();
    const here = this.shapeOf(recipe), rows = (recipe.ingredients ?? []).map(row => this.rowView(recipe, row, lineages, here, filled));
    const gaps = [...DISH_FIELDS.filter(field => GAP.has(dish[field].status)).map(field => `dish.${field}`),
      ...(dish.eligibility.status === 'valid' ? [] : ['dish.judgment']),
      ...rows.flatMap(row => ROW_FIELDS.filter(field => GAP.has(row[field].status)).map(field => `row:${row.rowId}.${field}`))];
    return { subject: target.subject, lineage: target.lineage, ...(target.sourceItemId ? { sourceItemId: target.sourceItemId } : {}),
      title: recipe.title, ...(recipe.description ? { description: recipe.description } : {}), dish, rows,
      steps: (recipe.steps ?? []).map(step => ({ stepId: step.id, text: step.text })), fields: translatableFields(recipe), gaps };
  }

  subjects(query) {
    onlyKeys(query, ['scope', 'cursor', 'limit']);
    const scope = query.scope ?? 'all';
    if (!['all', 'pending'].includes(scope)) fail(400, 'INVALID_QUERY', '范围只能是 all 或 pending。');
    const filter = hash({ kind: 'kitchen-subjects', scope }), after = cursorOf(query.cursor, filter), limit = limitOf(query.limit, 20, 50);
    return transaction(this.db, () => {
      const items = [];
      let last;
      for (const key of this.subjectKeys()) {
        if (after && key <= after) continue;
        if (items.length === limit) return { items, nextCursor: page64({ after: last, filter }) };
        const view = this.view(this.entry(key));
        if (scope === 'pending' && !view.gaps.length) continue;
        items.push(view); last = key;
      }
      return { items, nextCursor: null };
    }, false);
  }

  registry() {
    return transaction(this.db, () => ({ items: this.repo.all(`SELECT i.id,i.version,i.name,i.aliases,ii.identity_key,ii.attributes FROM ingredients i
      LEFT JOIN ingredient_identities ii ON ii.ingredient_id=i.id ORDER BY i.id`).map(row => ({ id: row.id, version: row.version,
      name: JSON.parse(row.name), aliases: JSON.parse(row.aliases), fields: ingredientFields({ name: JSON.parse(row.name) }),
      identity: row.identity_key ? { key: row.identity_key, attributes: JSON.parse(row.attributes) } : null })) }), false);
  }

  // ---- AI batch ----
  applyBatch({ path, headers, body }) {
    if (headers.actor !== 'agent') fail(403, 'AGENT_BATCH_ONLY', 'AI 归类批次只接受本机作业提交；人工修改请改菜谱或菜类。');
    if (!checkBatch(body)) fail(400, 'INVALID_KITCHEN_BATCH', '归类批次不符合约定。', checkBatch.errors.slice(0, 12).map(e => ({ path: e.instancePath, rule: e.keyword })));
    const subjects = new Set();
    for (const item of body.items) {
      const key = item.subject.kind === 'recipe' ? `recipe:${item.subject.recipeId}` : `candidate:${item.subject.candidateId}`;
      if (subjects.has(key)) fail(422, 'DUPLICATE_SUBJECT', '同一批次中同一菜谱或候选只能出现一次。');
      subjects.add(key);
      const rows = (item.rows ?? []).map(row => row.rowId);
      if (new Set(rows).size !== rows.length) fail(422, 'DUPLICATE_ROW', '同一菜谱的食材行不能重复。');
    }
    const digest = hash({ path, body });
    return transaction(this.db, () => {
      const receipt = this.repo.one('SELECT request_hash,http_status,response FROM write_receipts WHERE actor=? AND request_key=?', headers.actor, headers.key);
      if (receipt) {
        if (receipt.request_hash !== digest) fail(409, 'IDEMPOTENCY_KEY_REUSED', '请求键已用于不同内容。');
        return { status: receipt.http_status, body: JSON.parse(receipt.response), replayed: true };
      }
      const prior = this.repo.one('SELECT receipt FROM kitchen_batches WHERE digest=?', digest);
      if (prior) return { status: 200, body: JSON.parse(prior.receipt), replayed: true };
      if (headers.replayOnly) fail(409, 'NO_RECEIPT', '这个请求键没有已写回的回执，什么也没有写入。');
      const ctx = { batchId: randomUUID(), now: new Date().toISOString(), origin: 'ai', names: this.nameIndex(), aliases: new Map(), created: [], revised: [] };
      const prepared = body.items.map(item => this.prepare(item, body.generator));
      this.planIdentities(prepared, ctx);
      const items = prepared.map(entry => this.applyItem(entry, ctx));
      this.reviseAliases(ctx);
      const result = { batchId: ctx.batchId, digest, generator: body.generator, createdAt: ctx.now, items, created: ctx.created, revised: ctx.revised, counts: counts(items) };
      this.repo.run('INSERT INTO kitchen_batches(id,digest,actor,generator,receipt,created_at) VALUES(?,?,?,?,?,?)', ctx.batchId, digest, headers.actor, json(body.generator), json(result), ctx.now);
      this.repo.run('INSERT INTO write_receipts(actor,request_key,request_hash,http_status,response,created_at) VALUES(?,?,?,?,?,?)', headers.actor, headers.key, digest, 201, json(result), ctx.now);
      return { status: 201, body: result, replayed: false };
    });
  }

  batch(id) {
    const row = this.repo.one('SELECT receipt FROM kitchen_batches WHERE id=?', id);
    if (!row) fail(404, 'KITCHEN_BATCH_NOT_FOUND', '归类批次不存在。');
    return JSON.parse(row.receipt);
  }

  // Resolve the current target. A candidate saved after the job collected it is checked against the saved recipe.
  prepare(item, generator) {
    const subject = item.subject;
    let target;
    if (subject.kind === 'recipe') {
      const row = this.repo.one('SELECT id,version,archived_at FROM recipes WHERE id=?', subject.recipeId);
      if (!row) return { item, outcome: 'missing' };
      if (row.archived_at) return { item, outcome: 'archived' };
      target = this.recipeTarget(row.id, row.version);
    } else {
      const row = this.repo.one('SELECT * FROM favorite_candidates WHERE id=?', subject.candidateId);
      if (!row) return { item, outcome: 'missing' };
      if (row.digest !== subject.digest) fail(422, 'CANDIDATE_DIGEST_MISMATCH', '候选摘要与记录不符。');
      if (row.status === 'rejected') return { item, outcome: 'rejected' };
      if (row.status === 'approved') {
        const saved = this.repo.one('SELECT id,version,archived_at FROM recipes WHERE id=?', row.recipe_id);
        if (!saved || saved.archived_at) return { item, outcome: 'archived' };
        target = { ...this.recipeTarget(saved.id, saved.version), savedFrom: subject };
      } else target = { kind: 'candidate', subject, lineage: `source:${row.source_item_id}`, recipe: JSON.parse(row.document).recipe };
    }
    // What the job collected is the subject it sent: a saved revision, or the immutable candidate (Sol's review of 9b8d138,
    // Astra's check of the same commit). Its answers about rows count only if the dish now is that same dish (speaksFor:
    // same rows in the same places, same words; roles aside) and it saw all of it. Otherwise nothing it says about a row is
    // recorded or applied, whether or not it came with a dish answer, so a late answer cannot be taken for one on this version.
    const seen = this.judgedDocument(subject.kind === 'recipe' ? { subject_kind: 'recipe', subject_id: subject.recipeId, subject_version: subject.version }
      : { subject_kind: 'candidate', subject_id: subject.candidateId, subject_digest: subject.digest });
    const was = seen ? this.shapeOf(seen) : null, here = this.shapeOf(target.recipe);
    // ...and what it sent was that whole dish (Sol's review of 17c1ae5, finding 1): from version 3 the digest it states for
    // the item must be the subject's own; an older job only where it could not have cut anything (sentWhole), and not about
    // a row that already had a name conflict, which its retry re-asked with hints it never recorded.
    const fits = Boolean(was) && was.ids === here.ids && was.context === here.context && this.sentWhole(generator, seen, item);
    const lineages = this.lineagesOf(target);
    const byId = new Map((target.recipe.ingredients ?? []).map(row => [row.id, row]));
    const rows = (item.rows ?? []).map(result => {
      const row = byId.get(result.rowId);
      const proven = fromVersion3(generator) || !this.conflictBefore(lineages, result.rowId);
      return { result, row, fresh: fits && proven && Boolean(row) && rowFingerprint(target.recipe, row) === result.fingerprint };
    });
    // The whole-dish answer rested on the rows it carries (their roles and animal sources, keyed by row id). An answer whose
    // rows no longer hold the same content under those ids (ids swapped after the job collected it) is refused with them,
    // even though the content fingerprint cannot tell (Sol's review of 510c615, finding 1).
    // ...and it saw them in their places: an answer that carries rows (the job sends every row with a whole-dish answer) must
    // carry exactly the dish's rows now, in order. Two rows told apart only by kitchen notes have one row fingerprint, so
    // freshness alone cannot see their ids swapped (Sol's review of de84701, finding 1). An answer without rows has no
    // evidence keyed by row id to misplace.
    const now = json((target.recipe.ingredients ?? []).map(row => row.id)), answered = json((item.rows ?? []).map(row => row.rowId));
    const inPlace = !(item.rows ?? []).length || answered === now;
    // A whole-dish answer is held to the same proof as the rows, with or without rows of its own (Sol's review of 890fdba,
    // finding 1): an answer that carries none must not pass because there is nothing to check.
    return { item, target, rows, dishFresh: item.dish ? fits && item.dish.fingerprint === this.judgmentPrint(target) && inPlace && rows.every(row => row.fresh) : false };
  }

  nameIndex() {
    const names = new Map();
    for (const row of this.repo.all('SELECT id,name,aliases FROM ingredients')) {
      for (const name of [sourceText(JSON.parse(row.name)), ...JSON.parse(row.aliases)]) this.claim(names, name, row.id);
    }
    return names;
  }
  claim(names, name, id) {
    const key = normalizeName(name);
    if (!key) return;
    if (!names.has(key)) names.set(key, new Set());
    names.get(key).add(id);
  }

  // Trusted binding (ADR-0013 §2.4): an exact identity key match, or a new record when its name is unique. A name
  // claimed by another identity is a conflict, never a merge; meat and poultry without a part stay with the row.
  planIdentities(prepared, ctx) {
    const proposals = [];
    for (const entry of prepared) for (const row of entry.rows ?? []) {
      if (!row.fresh) continue;
      const identity = row.result.identity;
      if (identity.status !== 'identified') { row.binding = { outcome: 'undetermined' }; continue; }
      const words = [identity.base, identity.part, identity.form, identity.variety, identity.standardName.zh].filter(Boolean).map(x => x.trim());
      if (NEEDS_PART.has(identity.category) && (!identity.part || VAGUE.test(identity.part.trim()))) { row.binding = { outcome: 'part-unknown' }; continue; }
      if (words.some(word => VAGUE.test(word))) { row.binding = { outcome: 'undetermined' }; continue; }
      const attributes = { category: identity.category, base: identity.base.trim(),
        ...Object.fromEntries(['part', 'form', 'variety'].filter(name => identity[name]).map(name => [name, identity[name].trim()])) };
      proposals.push({ row, attributes, key: identityKey(attributes), name: identity.standardName.zh.trim(), entry });
    }
    const keysByName = new Map();
    for (const proposal of proposals) {
      const name = normalizeName(proposal.name);
      if (!keysByName.has(name)) keysByName.set(name, new Set());
      keysByName.get(name).add(proposal.key);
    }
    for (const proposal of proposals) {
      // An adopted rule (an identity a person has authorized) is reused automatically; it is unique by its key.
      const existing = this.repo.one('SELECT ingredient_id FROM ingredient_identities WHERE identity_key=?', proposal.key);
      if (existing) { proposal.row.binding = { outcome: 'bound', ingredientId: existing.ingredient_id, key: proposal.key }; continue; }
      const name = normalizeName(proposal.name);
      if (ctx.names.has(name) || keysByName.get(name).size > 1) {
        // Keep who holds the name, so people and a retry can see what it collided with.
        proposal.row.binding = { outcome: 'name-conflict', key: proposal.key, conflictWith: [...(ctx.names.get(name) ?? [])].sort() };
        continue;
      }
      // A new mapping changes what merges in purchasing: it stays a proposal until a chef or admin adopts it (ADR-0013 §6).
      proposal.row.binding = { outcome: 'proposed', key: proposal.key };
    }
  }

  insertResult(ctx, target, rowId, field, value, fingerprint, basis) {
    const recipe = target.subject.kind === 'recipe';
    this.repo.run(`INSERT INTO kitchen_results(id,batch_id,subject_kind,subject_id,subject_version,subject_digest,lineage,row_id,field,value,origin,fingerprint,basis,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, randomUUID(), ctx.batchId, target.subject.kind, recipe ? target.subject.recipeId : target.subject.candidateId,
      recipe ? target.subject.version : null, recipe ? null : target.subject.digest, target.lineage, rowId, field, value, ctx.origin, fingerprint, json(basis), ctx.now);
  }

  applyItem(entry, ctx) {
    if (entry.outcome) return { subject: entry.item.subject, outcome: entry.outcome };
    const { item, target } = entry;
    const out = { subject: item.subject, ...(target.savedFrom ? { savedAs: target.subject } : {}), outcome: 'accepted' };
    const updates = new Map(), here = this.shapeOf(target.recipe);
    out.rows = entry.rows.map(({ result, row, fresh, binding }) => {
      if (!fresh) return { rowId: result.rowId, role: 'stale', binding: 'stale' };
      const role = result.role === 'unspecified' ? null : result.role;
      const ingredientId = binding.outcome === 'bound' ? binding.ingredientId : null;
      // The row's role as it stood before this batch: a person's, AI's own on a changed basis (stale), or otherwise kept.
      const lineages = this.lineagesOf(target), hasRole = Boolean(row.role && row.role !== 'unspecified');
      const roleBefore = target.kind === 'candidate' ? null : this.rowField(row.id, 'role', result.fingerprint, hasRole ? row.role : null, lineages, here,
        this.aiFilledRoles(target.subject.recipeId, target.subject.version).has(row.id));
      this.insertResult(ctx, target, row.id, 'role', role, result.fingerprint, { text: result.roleBasis });
      this.insertResult(ctx, target, row.id, 'ingredient', ingredientId, result.fingerprint,
        { outcome: binding.outcome, identity: result.identity, ...(binding.key ? { key: binding.key } : {}), ...(binding.conflictWith ? { conflictWith: binding.conflictWith } : {}) });
      if (ingredientId) {
        if (!ctx.aliases.has(ingredientId)) ctx.aliases.set(ingredientId, []);
        ctx.aliases.get(ingredientId).push(sourceText(row.name));
      }
      const extra = ingredientId ? { ingredientId } : {};
      if (target.kind === 'candidate') return { rowId: row.id, role: role ? 'recorded' : 'unknown', binding: ingredientId ? 'recorded' : binding.outcome, ...extra };
      const change = {}, decided = Boolean(this.humanDecision(row.id, lineages)), personRole = roleBefore.status === 'human';
      // Never over a person; over AI's own role only when its basis changed (Astra's design 003e519).
      if (!personRole && (!hasRole || roleBefore.status === 'stale') && role && role !== row.role) change.role = role;
      // AI's own role on a changed basis, answered as unknown now: the outdated value goes rather than keep counting
      // (e.g. for the meat slot) (Sol's review of 510c615, finding 3).
      if (!personRole && hasRole && roleBefore.status === 'stale' && !role) change.role = 'unspecified';
      if (!row.ingredientId && ingredientId && !decided) change.ingredientId = ingredientId;
      if (Object.keys(change).length) updates.set(row.id, change);
      return { rowId: row.id, role: personRole ? 'human' : change.role === 'unspecified' ? 'cleared' : change.role ? 'applied' : hasRole ? 'kept' : role ? 'applied' : 'unknown',
        binding: decided ? 'human' : row.ingredientId ? 'kept' : ingredientId ? 'bound' : binding.outcome, ...extra };
    });
    let after = target;
    if (target.kind === 'recipe' && updates.size) {
      out.revision = this.writeRevision(target, updates, `kitchen-${ctx.batchId}-${target.subject.recipeId}`);
      after = this.recipeTarget(target.subject.recipeId, out.revision.version);
    }
    if (item.dish) {
      out.dish = {};
      if (!entry.dishFresh) for (const field of DISH_FIELDS) out.dish[field] = 'stale';
      else {
        // The answer judged the dish with its own roles, so it is recorded against the dish as this batch leaves it.
        // It is recorded even under a person's class (read time prefers the person) so standalone and animal stay known.
        const fingerprint = this.judgmentPrint(after);
        const judgment = { standalone: item.dish.standalone ?? null, containsAnimalIngredients: item.dish.containsAnimalIngredients ?? null,
          ...(item.dish.animalBasis ? { animalBasis: item.dish.animalBasis } : {}),
          animal: Object.fromEntries(entry.rows.filter(row => row.fresh).map(row => [row.row.id, row.result.animal ?? null])) };
        for (const field of DISH_FIELDS) {
          this.insertResult(ctx, after, null, field, item.dish[field], fingerprint, { text: item.dish.basis, ...(field === 'course' ? { judgment } : {}) });
          out.dish[field] = this.humanDish(target.lineage, field) ? 'protected' : item.dish[field] === null ? 'unknown' : 'classified';
        }
      }
    }
    return out;
  }

  // The same business write as the editor: version condition, format rules and reference checks (ADR-0013 §1).
  writeRevision(target, updates, key, actor = 'agent') {
    const { recipeId, version } = target.subject;
    const recipe = structuredClone(target.recipe);
    for (const row of recipe.ingredients) for (const [field, value] of Object.entries(updates.get(row.id) ?? {})) {
      if (value === undefined) delete row[field]; else row[field] = value;
    }
    // An authorized write by this module is not a person's per-row decision, so the binding hook is not called.
    const saved = this.repo.write({ method: 'PUT', path: `/api/v1/recipes/${recipeId}`, headers: { actor, key, match: `"v${version}"`, version },
      recipe: recipeBody(recipe), id: recipeId, unknownsSent: true }, { inTransaction: true, catalogRevision: true });
    return { recipeId, version: saved.body.version };
  }

  // Synonyms seen in this batch become aliases: one new standard-ingredient revision per record at most.
  reviseAliases(ctx) {
    for (const [id, names] of ctx.aliases) {
      const current = this.ingredients.current(id), revision = this.ingredients.revision(id, current.version);
      const existing = revision.ingredient.aliases ?? [], own = normalizeName(sourceText(revision.ingredient.name)), added = [];
      for (const name of names) {
        const normal = normalizeName(name);
        if (!normal || normal === own || existing.length + added.length >= MAX_ALIASES) continue;
        if ([...existing, ...added].some(alias => normalizeName(alias) === normal)) continue;
        if ([...(ctx.names.get(normal) ?? [])].some(other => other !== id)) continue;
        added.push(name.trim());
      }
      if (!added.length) continue;
      const body = this.ingredients.appendRevision(id, current.version, ingredientBody({ ...revision.ingredient, aliases: [...existing, ...added] }), ctx.now);
      for (const name of added) this.claim(ctx.names, name, id);
      ctx.revised.push({ ingredientId: id, version: body.version, aliasesAdded: added });
    }
  }

  // ---- saving a candidate (called inside the review transaction) ----
  applyOnTransfer({ candidateId, digest, sourceItemId, recipeId }) {
    let target = this.recipeTarget(recipeId, this.repo.recipeRow(recipeId).version);
    const ctx = { batchId: null, now: new Date().toISOString(), origin: 'ai' };
    // Only answers that speak for the dish as saved move along: a candidate edited before saving, or answers judged on
    // another candidate of the same source, leave the rows to be judged again (Sol's review of 9b8d138, finding 2).
    const updates = new Map(), lineages = this.lineagesOf(target), here = this.shapeOf(target.recipe);
    for (const row of target.recipe.ingredients ?? []) {
      const rowPrint = rowFingerprint(target.recipe, row), change = {};
      if (!row.role || row.role === 'unspecified') {
        const role = this.answerFor(row.id, 'role', rowPrint, lineages, here)?.value;
        if (role) change.role = role;
      }
      if (!row.ingredientId && !this.humanDecision(row.id, lineages)) {
        const ingredientId = this.answerFor(row.id, 'ingredient', rowPrint, lineages, here)?.value;
        if (ingredientId && this.repo.one('SELECT 1 FROM ingredients WHERE id=?', ingredientId)) change.ingredientId = ingredientId;
      }
      if (Object.keys(change).length) updates.set(row.id, change);
    }
    const revision = updates.size ? this.writeRevision(target, updates, `kitchen-transfer-${candidateId}`) : null;
    if (revision) target = this.recipeTarget(recipeId, revision.version);
    transferDishTags(this.db, candidateId, digest, target);
    // The candidate was judged as it would be saved; the saved version has the same basis and the same row ids, so the
    // judgment made on those very rows moves along, class and composition together (not another candidate's of the
    // same source item that happens to share the words).
    const fingerprint = this.judgmentPrint(target), judgment = this.aiJudgment(`source:${sourceItemId}`, target.recipe, fingerprint);
    for (const field of judgment ? DISH_FIELDS : []) {
      const result = this.judgmentField(judgment, field);
      if (!result) continue;
      this.insertResult({ ...ctx, batchId: result.batch_id }, target, null, field, result.value, fingerprint,
        { ...JSON.parse(result.basis), migratedFrom: { candidateId, digest } });
    }
    return revision;
  }

  // ---- a person's binding choices (bc59641: 纠正一行) ----
  // Called by every person's recipe save (actor web). A binding that differs from the previous revision is that
  // person's explicit decision for this row only: bound to a record, or explicitly not bound. Kept with the revision.
  recordHumanBindings({ id, version, previous, recipe }) {
    const before = new Map((previous?.ingredients ?? []).map(row => [row.id, row.ingredientId ?? null]));
    const decisions = (recipe.ingredients ?? []).filter(row => (row.ingredientId ?? null) !== (before.get(row.id) ?? null))
      .map(row => ({ rowId: row.id, value: row.ingredientId ?? null, decision: row.ingredientId ? 'bind' : 'unbind', fingerprint: rowFingerprint(recipe, row) }));
    // A role a person changed on an edit, including back to 未分类, is that person's role from now on (Astra's design
    // 003e519). A first save records none: its roles are of unknown origin, which are kept anyway.
    const roleOf = row => (row.role && row.role !== 'unspecified' ? row.role : null);
    const earlier = new Map((previous?.ingredients ?? []).map(row => [row.id, roleOf(row)]));
    const roles = previous ? (recipe.ingredients ?? []).filter(row => earlier.has(row.id) && earlier.get(row.id) !== roleOf(row))
      .map(row => ({ rowId: row.id, value: roleOf(row), decision: roleOf(row) ? 'set' : 'clear', fingerprint: rowFingerprint(recipe, row) })) : [];
    if (!decisions.length && !roles.length) return;
    const target = this.recipeTarget(id, version), ctx = { batchId: randomUUID(), now: new Date().toISOString(), origin: 'human' };
    for (const item of decisions) this.insertResult(ctx, target, item.rowId, 'ingredient', item.value, item.fingerprint, { decision: item.decision, via: 'recipe-save', version });
    for (const item of roles) this.insertResult(ctx, target, item.rowId, 'role', item.value, item.fingerprint, { decision: item.decision, via: 'recipe-save', version });
    const receipt = { recipeId: id, version, decisions: decisions.map(({ fingerprint, ...rest }) => rest), roles: roles.map(({ fingerprint, ...rest }) => rest) };
    this.repo.run('INSERT INTO kitchen_batches(id,digest,actor,generator,receipt,created_at) VALUES(?,?,?,?,?,?)', ctx.batchId, hash({ kind: 'recipe-save', ...receipt }), 'web',
      json({ name: 'person', via: 'recipe-save' }), json(receipt), ctx.now);
  }
  // A person's explicit decision for one row (bc59641), from 详情 → 对应的标准食材. 'unbind' keeps the row on its own line
  // and out of every merge until a new choice or 'auto'; it is a recorded decision, not just an empty ingredientId, so it
  // also covers a row that was never bound but has a proposal. 'auto' gives the row back to automatic matching (the only
  // other way, besides choosing a standard in the editor, to lift a person's protection). Choosing is a normal save.
  decide(recipeId, body, headers, path) {
    if (headers.actor !== 'web') fail(403, 'PERSON_ONLY', '食材绑定的人工决定只经团队入口，由师傅或管理员操作。');
    onlyKeys(body, ['rowId', 'decision', 'note']);
    const rowId = typeof body.rowId === 'string' ? body.rowId : '', decision = body.decision ?? 'auto';
    if (!/^[0-9a-f-]{36}$/.test(rowId) || !['auto', 'unbind'].includes(decision) || (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000)))
      fail(400, 'INVALID_DECISION', '请指定本菜谱的食材行，以及「不绑定」(unbind) 或「恢复自动匹配」(auto)。');
    const digest = hash({ path, ifMatch: headers.match, body });
    return transaction(this.db, () => {
      const receipt = this.repo.one('SELECT request_hash,http_status,response FROM write_receipts WHERE actor=? AND request_key=?', headers.actor, headers.key);
      if (receipt) { if (receipt.request_hash !== digest) fail(409, 'IDEMPOTENCY_KEY_REUSED', '请求键已用于不同内容。'); return { status: receipt.http_status, body: JSON.parse(receipt.response), replayed: true }; }
      const current = this.repo.recipeRow(recipeId);
      if (current.archived_at) fail(409, 'RECIPE_ARCHIVED', '菜谱已归档。');
      if (current.version !== headers.version) fail(409, 'VERSION_CONFLICT', '菜谱已被修改，请重新读取。', { currentVersion: current.version });
      const target = this.recipeTarget(recipeId, current.version), row = target.recipe.ingredients.find(item => item.id === rowId);
      if (!row) fail(422, 'ROW_NOT_IN_RECIPE', '这一行不属于这份菜谱。');
      const ctx = { batchId: randomUUID(), now: new Date().toISOString(), origin: 'human' }, note = body.note ? { note: body.note } : {};
      let view;
      if (decision === 'unbind') {
        // Bound: a new revision without the binding, and the decision recorded on it. Never bound: the decision alone.
        const revision = row.ingredientId ? this.writeRevision(target, new Map([[rowId, { ingredientId: undefined }]]), `unbind-${ctx.batchId}`, 'web') : null;
        const at = revision ? this.recipeTarget(recipeId, revision.version) : target, saved = at.recipe.ingredients.find(item => item.id === rowId);
        this.insertResult(ctx, at, rowId, 'ingredient', null, rowFingerprint(at.recipe, saved), { decision: 'unbind', via: 'decision', version: at.subject.version, ...note });
        view = { recipeId, version: at.subject.version, rowId, decision: 'unbind' };
      } else {
        this.insertResult(ctx, target, rowId, 'ingredient', null, rowFingerprint(target.recipe, row), { decision: 'auto', ...note });
        // Back to automatic matching: the row takes what an adopted rule gives it now, right away (no model run), and a
        // standard picked by hand goes (Sol's review of d62bdb2, finding 5). Without a rule the row is unbound again and
        // its proposal, if any, shows again.
        const found = this.answerFor(rowId, 'ingredient', rowFingerprint(target.recipe, row), this.lineagesOf(target), this.shapeOf(target.recipe))?.value ?? null;
        const ingredientId = found && this.repo.one('SELECT 1 FROM ingredient_identities WHERE ingredient_id=?', found) ? found : null;
        const revision = (row.ingredientId ?? null) === ingredientId ? null
          : this.writeRevision(target, new Map([[rowId, { ingredientId: ingredientId ?? undefined }]]), `restore-${ctx.batchId}`, 'web');
        view = { recipeId, version: revision?.version ?? current.version, rowId, decision: 'auto', ...(ingredientId ? { ingredientId } : {}) };
      }
      this.repo.run('INSERT INTO kitchen_batches(id,digest,actor,generator,receipt,created_at) VALUES(?,?,?,?,?,?)', ctx.batchId, personBatch(headers), 'web', json({ name: 'person', via: `decision-${decision}` }), json(view), ctx.now);
      this.repo.run('INSERT INTO write_receipts(actor,request_key,request_hash,http_status,response,created_at) VALUES(?,?,?,?,?,?)', headers.actor, headers.key, digest, 200, json(view), ctx.now);
      return { status: 200, body: view, replayed: false };
    });
  }

  // ---- proposals and batch adoption (ADR-0013 §6) ----
  // Every current, still-valid proposal grouped by identity key, with the rows it would merge and what changes.
  proposalGroups() {
    const groups = new Map();
    for (const key of this.subjectKeys()) {
      const target = this.entry(key), lineages = this.lineagesOf(target), here = this.shapeOf(target.recipe);
      for (const row of target.recipe.ingredients ?? []) {
        if (row.ingredientId || this.humanDecision(row.id, lineages)) continue;
        const print = rowFingerprint(target.recipe, row), result = this.answerFor(row.id, 'ingredient', print, lineages, here);
        const basis = result && result.value === null ? JSON.parse(result.basis) : undefined;
        if (basis?.outcome !== 'proposed') continue;
        const identity = basis.identity;
        if (!groups.has(basis.key)) groups.set(basis.key, { key: basis.key, attributes: { category: identity.category, base: identity.base.trim(),
          ...Object.fromEntries(['part', 'form', 'variety'].filter(name => identity[name]).map(name => [name, identity[name].trim()])) }, names: new Map(), rows: [], batches: new Set() });
        const group = groups.get(basis.key);
        // Each row's use in its own dish: the saved role, or for a candidate the role recorded for it (its document never changes).
        const role = this.rowField(row.id, 'role', print, row.role && row.role !== 'unspecified' ? row.role : null, lineages, here).value ?? 'unspecified';
        // The batch (and so the rule) is the one behind this very result, chosen under this row's own lineage.
        group.rows.push({ subject: target.subject, title: target.recipe.title, rowId: row.id, name: row.name, role, fingerprint: print, batchId: result.batch_id, resultId: result.id });
        group.names.set(identity.standardName.zh.trim(), (group.names.get(identity.standardName.zh.trim()) ?? 0) + 1);
        group.batches.add(result.batch_id);
      }
    }
    const names = this.nameIndex(), ruleOf = new Map(), list = [...groups.values()].map(group => {
      const standardName = [...group.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      const dishes = new Set(group.rows.map(row => JSON.stringify(row.subject))).size;
      for (const id of group.batches) if (!ruleOf.has(id)) ruleOf.set(id, JSON.parse(this.repo.one('SELECT generator FROM kitchen_batches WHERE id=?', id)?.generator ?? '{}'));
      const rules = [...new Map([...group.batches].map(id => [json(ruleOf.get(id)), ruleOf.get(id)])).values()];
      const view = { key: group.key, standardName, attributes: group.attributes, nameVariants: [...group.names.keys()], dishes, rows: group.rows,
        // Before: every row is its own purchase line. After: one line under the standard name, across these dishes.
        mergeEffect: { beforeLines: group.rows.length, afterLines: 1, standardName }, rules,
        ...(names.has(normalizeName(standardName)) ? { conflict: { reason: 'name-taken', with: [...names.get(normalizeName(standardName))].sort() } } : {}) };
      // What a chef confirms (Astra's design 003e519, Sol's review of d62bdb2 finding 4): the identity and name, and per
      // row its exact subject (recipe and version, or candidate and digest), row id, fingerprint, batch and rule, in a
      // stable order. Any of them changing after the preview (a new version, a transfer, another rule) changes the digest.
      const subjectRef = subject => subject.kind === 'recipe' ? ['recipe', subject.recipeId, subject.version] : ['candidate', subject.candidateId, subject.digest];
      // ...and the very proposal result: one batch can answer two candidates of one source alike (Sol's review of 890fdba).
      const scope = group.rows.map(row => [subjectRef(row.subject), row.rowId, row.fingerprint, row.batchId, row.resultId, ruleOf.get(row.batchId)]).sort((a, b) => json(a).localeCompare(json(b)));
      return { ...view, digest: hash({ v: 3, key: view.key, standardName, attributes: group.attributes, scope }) };
    });
    const byName = new Map();
    for (const group of list) byName.set(normalizeName(group.standardName), [...(byName.get(normalizeName(group.standardName)) ?? []), group.key]);
    for (const group of list) if (!group.conflict && byName.get(normalizeName(group.standardName)).length > 1) group.conflict = { reason: 'same-name-other-identity', with: byName.get(normalizeName(group.standardName)).filter(key => key !== group.key) };
    return list.sort((a, b) => b.dishes - a.dishes || a.key.localeCompare(b.key));
  }
  // Rows whose identity AI could not settle (or meat and poultry without a part): listed apart for people, never merged.
  undeterminedRows() {
    const rows = [];
    for (const key of this.subjectKeys()) {
      const target = this.entry(key), lineages = this.lineagesOf(target), here = this.shapeOf(target.recipe);
      for (const row of target.recipe.ingredients ?? []) {
        if (row.ingredientId || this.humanDecision(row.id, lineages)) continue;
        const result = this.answerFor(row.id, 'ingredient', rowFingerprint(target.recipe, row), lineages, here);
        const basis = result && result.value === null ? JSON.parse(result.basis) : undefined;
        if (basis && ['undetermined', 'part-unknown'].includes(basis.outcome))
          rows.push({ subject: target.subject, title: target.recipe.title, rowId: row.id, name: row.name, reason: basis.outcome, ...(basis.identity?.reason ? { note: basis.identity.reason } : {}) });
      }
    }
    return rows;
  }
  proposals(query) {
    onlyKeys(query, []);
    return transaction(this.db, () => {
      const groups = this.proposalGroups(), undetermined = this.undeterminedRows();
      // The same wording under more than one proposed identity: a suspected synonym for a person to look at. Nothing is
      // merged by name (Astra's design 003e519); adoption never turns such a wording into an alias either.
      const byName = new Map();
      for (const group of groups) for (const name of new Set([group.standardName, ...group.rows.map(row => sourceText(row.name))].map(normalizeName).filter(Boolean)))
        byName.set(name, [...(byName.get(name) ?? []), group]);
      // Groups that merely share a standard name are a name conflict (listed with the conflicts), so a wording counts only
      // if at least one of its groups knows it as a row's wording rather than its own standard name.
      const suspectedSynonyms = [...byName.entries()].filter(([name, list]) => list.length > 1 && list.some(group => normalizeName(group.standardName) !== name))
        .map(([name, list]) => ({ name, groups: list.map(group => ({ key: group.key, standardName: group.standardName, attributes: group.attributes })) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { groups, previewDigest: hash(groups.map(group => group.digest)), undetermined: { rows: undetermined }, suspectedSynonyms,
        totals: { groups: groups.length, rows: groups.reduce((n, group) => n + group.rows.length, 0), conflicts: groups.filter(group => group.conflict).length,
          undetermined: undetermined.length, suspectedSynonyms: suspectedSynonyms.length } };
    }, false);
  }
  // A chef or admin adopts a previewed set of proposals in one go. The preview digest must still match what is proposed
  // now; the operator, rule versions and exact scope are kept with every new record. Rows then bind (saved recipes get
  // a new revision, candidates when saved); rows a person decided by hand are left alone.
  adopt(body, headers, path) {
    if (headers.actor !== 'web') fail(403, 'PERSON_ONLY', '采纳只经团队入口，由师傅或管理员操作。');
    onlyKeys(body, ['groups', 'operator', 'note']);
    const picked = Array.isArray(body.groups) ? body.groups : [];
    if (!picked.length || picked.length > 200 || picked.some(group => !group || typeof group !== 'object' || Object.keys(group).some(k => !['key', 'digest'].includes(k)) ||
      typeof group.key !== 'string' || group.key.length > 400 || typeof group.digest !== 'string' || !/^[0-9a-f]{64}$/.test(group.digest)) ||
      new Set(picked.map(group => group.key)).size !== picked.length || typeof body.operator !== 'string' || !body.operator.trim() || body.operator.length > 200 ||
      (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000))) fail(400, 'INVALID_ADOPTION', '采纳需要预览中的建议及其摘要，以及操作者。');
    const digest = hash({ path, body });
    return transaction(this.db, () => {
      const receipt = this.repo.one('SELECT request_hash,http_status,response FROM write_receipts WHERE actor=? AND request_key=?', headers.actor, headers.key);
      if (receipt) { if (receipt.request_hash !== digest) fail(409, 'IDEMPOTENCY_KEY_REUSED', '请求键已用于不同内容。'); return { status: receipt.http_status, body: JSON.parse(receipt.response), replayed: true }; }
      // Each previewed group must still be exactly what is proposed now (same rows, same fingerprints, same name).
      const all = new Map(this.proposalGroups().map(group => [group.key, group])), selected = picked.map(group => all.get(group.key));
      const changed = picked.filter((group, index) => selected[index]?.digest !== group.digest).map(group => group.key);
      if (changed.length) fail(409, 'PREVIEW_CHANGED', '建议在预览后有变化，请重新预览后再采纳。', { keys: changed });
      const conflicts = selected.filter(group => group.conflict || selected.some(other => other !== group && normalizeName(other.standardName) === normalizeName(group.standardName)));
      if (conflicts.length) fail(409, 'NAME_CONFLICT', '有建议的标准名与其他标准食材重复，不能直接采纳。', { keys: conflicts.map(group => group.key) });
      const ctx = { batchId: randomUUID(), now: new Date().toISOString(), origin: 'ai', names: this.nameIndex() };
      // A row name becomes an alias only if no current proposal wants it as a standard name and no other proposed
      // identity has a row of that name: never one name as a standard name and an alias, nor an alias of two records.
      const proposed = [...all.values()], standardNames = new Set(proposed.map(group => normalizeName(group.standardName))), seenIn = new Map();
      for (const group of proposed) for (const normal of new Set(group.rows.map(row => normalizeName(sourceText(row.name))).filter(Boolean))) seenIn.set(normal, (seenIn.get(normal) ?? 0) + 1);
      const created = [], applied = [], skipped = [], revisions = new Map();
      for (const group of selected) {
        const aliases = [];
        for (const row of group.rows) {
          const name = sourceText(row.name), normal = normalizeName(name);
          if (normal && !standardNames.has(normal) && seenIn.get(normal) === 1 && !aliases.some(a => normalizeName(a) === normal) && !ctx.names.has(normal) && aliases.length < MAX_ALIASES) aliases.push(name.trim());
        }
        const record = this.ingredients.createRecord(ingredientBody({ name: { zh: group.standardName }, aliases, trackStock: false }), ctx.now);
        this.repo.run('INSERT INTO ingredient_identities(ingredient_id,identity_key,attributes,batch_id,basis,created_at) VALUES(?,?,?,?,?,?)', record.id, group.key, json(group.attributes), ctx.batchId,
          json({ adoptedBy: body.operator.trim(), ...(body.note ? { note: body.note } : {}), previewDigest: group.digest, rules: group.rules,
            scope: group.rows.map(row => ({ subject: row.subject, rowId: row.rowId })) }), ctx.now);
        for (const name of [group.standardName, ...aliases]) this.claim(ctx.names, name, record.id);
        created.push({ ingredientId: record.id, name: group.standardName, key: group.key, rows: group.rows.length });
        for (const row of group.rows) {
          const target = row.subject.kind === 'recipe' ? this.recipeTarget(row.subject.recipeId, this.repo.recipeRow(row.subject.recipeId).version) : this.entry(`candidate:${row.subject.candidateId}`);
          const current = target.recipe.ingredients.find(item => item.id === row.rowId);
          if (!current || rowFingerprint(target.recipe, current) !== row.fingerprint || current.ingredientId || this.humanDecision(row.rowId, this.lineagesOf(target))) { skipped.push({ rowId: row.rowId, reason: 'changed' }); continue; }
          this.insertResult(ctx, target, row.rowId, 'ingredient', record.id, row.fingerprint, { outcome: 'bound', adoptedIn: ctx.batchId, key: group.key, proposalResult: row.resultId });
          if (target.subject.kind === 'recipe') revisions.set(target.subject.recipeId, [...(revisions.get(target.subject.recipeId) ?? []), [row.rowId, record.id]]);
          applied.push({ subject: row.subject, rowId: row.rowId, ingredientId: record.id });
        }
      }
      const written = [];
      for (const [recipeId, rows] of revisions) {
        const target = this.recipeTarget(recipeId, this.repo.recipeRow(recipeId).version);
        written.push(this.writeRevision(target, new Map(rows.map(([rowId, ingredientId]) => [rowId, { ingredientId }])), `adopt-${ctx.batchId}-${recipeId}`, 'web'));
      }
      const result = { adoptionId: ctx.batchId, operator: body.operator.trim(), groups: picked, createdAt: ctx.now, created, applied, skipped, revisions: written };
      this.repo.run('INSERT INTO kitchen_batches(id,digest,actor,generator,receipt,created_at) VALUES(?,?,?,?,?,?)', ctx.batchId, personBatch(headers), 'web', json({ name: 'adoption', operator: body.operator.trim() }), json(result), ctx.now);
      this.repo.run('INSERT INTO write_receipts(actor,request_key,request_hash,http_status,response,created_at) VALUES(?,?,?,?,?,?)', headers.actor, headers.key, digest, 201, json(result), ctx.now);
      return { status: 201, body: result, replayed: false };
    });
  }

  // ---- reads for weekly planning (08) and people ----
  classificationOf(recipeId, version) {
    const target = this.recipeTarget(recipeId, version), dish = this.dishView(target);
    // A recipe without ingredient rows cannot be pinned to a menu; counts let the planner skip it (ADR-0013 §5).
    const { eligibility, ...classification } = dish;
    return { recipeId, version, title: target.recipe.title, course: dish.course.value, composition: dish.composition.value, classification, eligibility,
      ingredientCount: (target.recipe.ingredients ?? []).length, stepCount: (target.recipe.steps ?? []).length };
  }
  // 08's read-only precheck for one exact version: valid only if the judgment was made on this version's basis.
  // A fingerprint sent by the caller that no longer matches answers stale, so a preview never outlives its basis.
  versionEligibility(recipeId, version, query) {
    onlyKeys(query, ['fingerprint']);
    if (query.fingerprint !== undefined && (typeof query.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(query.fingerprint))) fail(400, 'INVALID_QUERY', '依据指纹格式不正确。');
    return transaction(this.db, () => {
      this.repo.recipeRow(recipeId);
      if (!this.repo.one('SELECT 1 FROM recipe_revisions WHERE recipe_id=? AND version=?', recipeId, version)) fail(404, 'REVISION_NOT_FOUND', '历史版本不存在。');
      const view = this.classificationOf(recipeId, version);
      const eligibility = query.fingerprint && query.fingerprint !== view.eligibility.basisFingerprint
        ? { ...view.eligibility, status: 'stale', standalone: null, containsAnimalIngredients: null, meatSlotEligible: null } : view.eligibility;
      return { recipeId, version, ...eligibility, course: view.course, composition: view.composition, classification: view.classification };
    }, false);
  }
  // Each row's binding as people see it (bc59641): bound (by a person, an adopted rule, or an earlier choice), proposed
  // (waiting for a chef or admin to adopt it), unbound by a person, or none (not judged yet, or nothing usable to propose).
  bindingOf(target, row, lineages, here = this.shapeOf(target.recipe)) {
    const field = this.rowField(row.id, 'ingredient', rowFingerprint(target.recipe, row), row.ingredientId ?? null, lineages, here);
    if (row.ingredientId) {
      const record = this.repo.one('SELECT name FROM ingredients WHERE id=?', row.ingredientId);
      return { state: 'bound', by: field.status === 'human' ? 'person' : field.status === 'classified' ? 'rule' : 'existing', ingredientId: row.ingredientId,
        ...(record ? { standardName: sourceText(JSON.parse(record.name)) } : {}) };
    }
    if (field.status === 'human') return { state: 'unbound', by: 'person' };
    if (field.status === 'proposed') return { state: 'proposed', standardName: field.proposal.standardName, key: field.proposal.key };
    return { state: 'none', ...(field.status === 'missing' ? {} : { reason: field.status === 'unknown' ? field.reason : field.status }) };
  }
  classification(recipeId) {
    return transaction(this.db, () => {
      const version = this.repo.recipeRow(recipeId).version, target = this.recipeTarget(recipeId, version), lineages = this.lineagesOf(target), here = this.shapeOf(target.recipe);
      return { ...this.classificationOf(recipeId, version), rows: (target.recipe.ingredients ?? []).map(row => ({ rowId: row.id, name: row.name, binding: this.bindingOf(target, row, lineages, here) })) };
    }, false);
  }
  catalog(query) {
    onlyKeys(query, ['cursor', 'limit']);
    const filter = hash({ kind: 'kitchen-catalog' }), after = cursorOf(query.cursor, filter), limit = limitOf(query.limit, 50, 100);
    return transaction(this.db, () => {
      const rows = this.repo.all(`SELECT id,version,updated_at FROM recipes WHERE archived_at IS NULL ${after ? 'AND id>?' : ''} ORDER BY id LIMIT ?`, ...(after ? [after] : []), limit + 1);
      const page = rows.slice(0, limit);
      return { items: page.map(row => ({ ...this.classificationOf(row.id, row.version), updatedAt: row.updated_at })),
        nextCursor: rows.length > limit ? page64({ after: page.at(-1).id, filter }) : null };
    }, false);
  }

  setHuman(recipeId, body, headers, path) {
    if (headers.actor !== 'web') fail(403, 'PERSON_ONLY', '人工菜类只经团队入口填写。');
    if (!checkHuman(body)) fail(400, 'INVALID_CLASSIFICATION', '菜类不符合约定。', checkHuman.errors.slice(0, 12).map(e => ({ path: e.instancePath, rule: e.keyword })));
    if (!DISH_FIELDS.some(field => Object.hasOwn(body, field))) fail(400, 'INVALID_CLASSIFICATION', '请至少填写菜类或荤素。');
    const digest = hash({ path, ifMatch: headers.match, body });
    return transaction(this.db, () => {
      const receipt = this.repo.one('SELECT request_hash,http_status,response FROM write_receipts WHERE actor=? AND request_key=?', headers.actor, headers.key);
      if (receipt) {
        if (receipt.request_hash !== digest) fail(409, 'IDEMPOTENCY_KEY_REUSED', '请求键已用于不同内容。');
        return { status: receipt.http_status, body: JSON.parse(receipt.response), replayed: true };
      }
      const row = this.repo.recipeRow(recipeId);
      if (row.archived_at) fail(409, 'RECIPE_ARCHIVED', '菜谱已归档。');
      if (row.version !== headers.version) fail(409, 'VERSION_CONFLICT', '菜谱已被修改，请重新读取后再定菜类。', { currentVersion: row.version });
      const target = this.recipeTarget(recipeId, row.version), ctx = { batchId: randomUUID(), now: new Date().toISOString(), origin: 'human' };
      const fingerprint = this.judgmentPrint(target);
      for (const field of DISH_FIELDS) if (Object.hasOwn(body, field)) this.insertResult(ctx, target, null, field, body[field], fingerprint, { ...(body.note ? { note: body.note } : {}) });
      const view = this.classificationOf(recipeId, row.version);
      this.repo.run('INSERT INTO kitchen_batches(id,digest,actor,generator,receipt,created_at) VALUES(?,?,?,?,?,?)', ctx.batchId, personBatch(headers), headers.actor, json({ name: 'person' }), json(view), ctx.now);
      this.repo.run('INSERT INTO write_receipts(actor,request_key,request_hash,http_status,response,created_at) VALUES(?,?,?,?,?,?)', headers.actor, headers.key, digest, 200, json(view), ctx.now);
      return { status: 200, body: view, replayed: false };
    });
  }

  // Coverage and every open item, against the same denominator as the job (ADR-0013: report actual coverage).
  report() {
    return transaction(this.db, () => {
      const views = this.subjectKeys().map(key => this.view(this.entry(key)));
      const tally = () => ({});
      const bump = (bucket, key) => { bucket[key] = (bucket[key] ?? 0) + 1; };
      const coverage = { dish: { course: tally(), composition: tally() }, rows: { role: tally(), ingredient: tally() } };
      const values = { course: tally(), composition: tally(), role: tally() };
      const pending = [];
      // Candidates and saved recipes are counted apart, each row in the four binding states people see (bc59641).
      const byKind = Object.fromEntries(['candidate', 'recipe'].map(kind => [kind, { dishes: 0, rows: 0, binding: { bound: 0, proposed: 0, unbound: 0, none: 0 }, role: tally() }]));
      const bindingState = field => field.status === 'human' ? (field.value ? 'bound' : 'unbound') : field.status === 'proposed' ? 'proposed'
        : ['classified', 'kept', 'recorded'].includes(field.status) && field.value ? 'bound' : 'none';
      let rows = 0, steps = 0;
      for (const view of views) {
        rows += view.rows.length; steps += view.steps.length;
        const kind = byKind[view.subject.kind];
        kind.dishes++; kind.rows += view.rows.length;
        for (const row of view.rows) { kind.binding[bindingState(row.ingredient)]++; bump(kind.role, row.role.status); }
        const open = { subject: view.subject, title: view.title, dish: {}, rows: [] };
        for (const field of DISH_FIELDS) {
          const state = view.dish[field];
          bump(coverage.dish[field], state.status);
          if (state.value) bump(values[field], state.value);
          if (state.status !== 'classified') open.dish[field] = state.status;
        }
        for (const row of view.rows) {
          bump(coverage.rows.role, row.role.status);
          bump(coverage.rows.ingredient, row.ingredient.status);
          if (row.role.value) bump(values.role, row.role.value);
          const roleOpen = !['classified', 'kept', 'recorded'].includes(row.role.status);
          const bindingOpen = !['classified', 'kept', 'recorded'].includes(row.ingredient.status);
          if (roleOpen || bindingOpen) open.rows.push({ rowId: row.rowId, name: row.name,
            ...(roleOpen ? { role: row.role.status } : {}), ...(bindingOpen ? { ingredient: row.ingredient.status, ...(row.ingredient.reason ? { reason: row.ingredient.reason } : {}),
              ...(row.ingredient.note ? { note: row.ingredient.note } : {}), ...(row.ingredient.conflictWith ? { proposed: row.ingredient.proposed, conflictWith: row.ingredient.conflictWith } : {}) } : {}) });
        }
        if (Object.keys(open.dish).length || open.rows.length) pending.push(open);
      }
      const count = sql => this.repo.one(sql).n;
      const groups = this.proposalGroups();
      return { generatedAt: new Date().toISOString(),
        denominators: { subjects: { candidate: views.filter(v => v.subject.kind === 'candidate').length, recipe: views.filter(v => v.subject.kind === 'recipe').length }, rows, steps },
        coverage, byKind, values, standardIngredients: { total: count('SELECT count(*) n FROM ingredients'), withIdentity: count('SELECT count(*) n FROM ingredient_identities') },
        // Classification, proposals and adopted bindings are counted apart (bc59641).
        proposals: { groups: groups.length, rows: groups.reduce((n, group) => n + group.rows.length, 0), conflicts: groups.filter(group => group.conflict).length },
        adoptedRules: count('SELECT count(*) n FROM ingredient_identities'),
        humanDecisions: count("SELECT count(*) n FROM kitchen_results WHERE origin='human' AND field='ingredient'"),
        judgments: views.reduce((acc, view) => ({ ...acc, [view.dish.eligibility.status]: (acc[view.dish.eligibility.status] ?? 0) + 1 }), {}),
        batches: count('SELECT count(*) n FROM kitchen_batches'), pending };
    }, false);
  }
}

function counts(items) {
  const out = { items: items.length, accepted: 0, rows: {}, dish: {} };
  for (const item of items) {
    if (item.outcome === 'accepted') out.accepted++;
    for (const row of item.rows ?? []) for (const key of ['role', 'binding']) out.rows[`${key}:${row[key]}`] = (out.rows[`${key}:${row[key]}`] ?? 0) + 1;
    for (const [field, value] of Object.entries(item.dish ?? {})) out.dish[`${field}:${value}`] = (out.dish[`${field}:${value}`] ?? 0) + 1;
  }
  return out;
}
