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
import { ingredientBody } from './standard-ingredients.mjs';
import { dishFingerprint, identityKey, ingredientFields, normalizeName, originalWords, rowFingerprint, sourceText, translatableFields } from './kitchen-locator.mjs';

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
const VAGUE = /^(未明|不明|未知|不详|未说明|未注明|部位未明|部位不明|待核|身份待核|unknown|unspecified|n\/a|none|-)$/i;
const MAX_ALIASES = 50;
const json = JSON.stringify;
const page64 = value => Buffer.from(json(value)).toString('base64url');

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
  subjectKeys() {
    const candidates = this.repo.all(`SELECT c.id FROM favorite_source_items i
      JOIN favorite_candidates c ON c.id=(SELECT n.id FROM favorite_candidates n WHERE n.source_item_id=i.id ORDER BY n.created_at DESC,n.id DESC LIMIT 1)
      WHERE i.state<>'non_recipe' AND c.status='needs_review'`).map(row => `candidate:${row.id}`);
    const recipes = this.repo.all('SELECT id FROM recipes WHERE archived_at IS NULL').map(row => `recipe:${row.id}`);
    return [...candidates, ...recipes].sort();
  }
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
  latestRow(rowId, field, fingerprint, lineages) {
    return this.repo.one(`SELECT value,basis FROM kitchen_results WHERE row_id=? AND field=? AND fingerprint=? AND origin='ai' AND lineage IN (${lineages.map(() => '?').join(',')})
      ORDER BY rowid DESC LIMIT 1`, rowId, field, fingerprint, ...lineages);
  }
  rowField(rowId, field, fingerprint, documentValue, lineages) {
    const result = this.latestRow(rowId, field, fingerprint, lineages);
    const basis = result ? JSON.parse(result.basis) : undefined;
    if (documentValue) return result?.value === documentValue ? { value: documentValue, status: 'classified', origin: 'ai' } : { value: documentValue, status: 'kept', origin: null };
    if (result) return { value: result.value, status: result.value === null ? 'unknown' : 'recorded', origin: 'ai',
      ...(result.value === null && basis ? { reason: basis.outcome ?? 'unspecified', ...(basis.identity?.reason ? { note: basis.identity.reason } : basis.text ? { note: basis.text } : {}),
        ...(basis.conflictWith ? { proposed: basis.identity?.standardName?.zh, conflictWith: basis.conflictWith } : {}) } : {}) };
    const old = this.repo.one(`SELECT 1 FROM kitchen_results WHERE row_id=? AND field=? AND lineage IN (${lineages.map(() => '?').join(',')}) LIMIT 1`, rowId, field, ...lineages);
    return { value: null, status: old ? 'stale' : 'missing', origin: null };
  }
  rowView(recipe, row, lineages) {
    const fingerprint = rowFingerprint(recipe, row);
    return { rowId: row.id, name: row.name, original: originalWords(row), ...(row.preparation ? { preparation: row.preparation } : {}),
      ...(typeof row.rawText === 'string' && row.rawText.trim() ? { rawText: row.rawText } : {}), fingerprint,
      role: this.rowField(row.id, 'role', fingerprint, row.role && row.role !== 'unspecified' ? row.role : null, lineages),
      ingredient: this.rowField(row.id, 'ingredient', fingerprint, row.ingredientId ?? null, lineages) };
  }
  humanDish(lineage, field) {
    return this.repo.one('SELECT value,basis FROM kitchen_results WHERE lineage=? AND field=? AND origin=\'human\' AND row_id IS NULL ORDER BY rowid DESC LIMIT 1', lineage, field);
  }
  dishField(lineage, field, fingerprint) {
    const human = this.humanDish(lineage, field);
    if (human) return { value: human.value, status: human.value === null ? 'unknown' : 'classified', origin: 'human' };
    const ai = this.repo.one('SELECT value,basis FROM kitchen_results WHERE lineage=? AND field=? AND origin=\'ai\' AND fingerprint=? AND row_id IS NULL ORDER BY rowid DESC LIMIT 1', lineage, field, fingerprint);
    if (ai) return { value: ai.value, status: ai.value === null ? 'unknown' : 'classified', origin: 'ai', basis: JSON.parse(ai.basis).text };
    const old = this.repo.one('SELECT 1 FROM kitchen_results WHERE lineage=? AND field=? AND row_id IS NULL LIMIT 1', lineage, field);
    return { value: null, status: old ? 'stale' : 'missing', origin: null };
  }
  // The standard ingredients and techniques a version refers to, as a judgment uses them: name and identity.
  judgmentContext(recipe) {
    const identities = {}, techniques = {};
    for (const row of recipe.ingredients ?? []) if (row.ingredientId && !identities[row.ingredientId]) {
      const record = this.repo.one('SELECT i.name,ii.attributes FROM ingredients i LEFT JOIN ingredient_identities ii ON ii.ingredient_id=i.id WHERE i.id=?', row.ingredientId);
      identities[row.ingredientId] = record ? { id: row.ingredientId, name: sourceText(JSON.parse(record.name)), attributes: record.attributes ? JSON.parse(record.attributes) : null } : { id: row.ingredientId };
    }
    for (const id of [...(recipe.ingredients ?? []).map(row => row.kitchenPrep?.techniqueId), ...(recipe.steps ?? []).map(step => step.techniqueId)].filter(Boolean)) {
      if (techniques[id]) continue;
      const record = this.repo.one('SELECT kind,name FROM techniques WHERE id=?', id);
      techniques[id] = record ? { id, kind: record.kind, name: sourceText(JSON.parse(record.name)) } : { id };
    }
    return { identities, techniques };
  }
  // A saved version is judged exactly as stored. A candidate is judged as it will be saved: its recorded roles and
  // authorized bindings overlaid by the same rule the save applies (applyOnTransfer), so the fingerprints agree.
  effectiveRecipe(target, lineages = this.lineagesOf(target)) {
    if (target.subject.kind === 'recipe') return target.recipe;
    const recipe = structuredClone(target.recipe);
    for (const row of recipe.ingredients ?? []) {
      const print = rowFingerprint(target.recipe, row);
      if (!row.role || row.role === 'unspecified') {
        const role = this.latestRow(row.id, 'role', print, lineages)?.value;
        if (role) row.role = role;
      }
      if (!row.ingredientId) {
        const id = this.latestRow(row.id, 'ingredient', print, lineages)?.value;
        if (id && this.repo.one('SELECT 1 FROM ingredients WHERE id=?', id)) row.ingredientId = id;
      }
    }
    return recipe;
  }
  judgmentPrint(target, lineages) {
    const recipe = this.effectiveRecipe(target, lineages);
    return dishFingerprint(recipe, this.judgmentContext(recipe));
  }
  // weekly-menu-eligibility (c760e06): a judgment is valid only for the exact basis it was made on. The meat slot is
  // derived here from the version's own roles: only a flesh ingredient used as a main makes it true; flesh used only to
  // season makes it false; a flesh row whose role nobody could decide leaves it unknown. A person's meat label alone,
  // or "contains animal" alone, never makes it true.
  eligibility(lineage, recipe, fingerprint, composition) {
    const row = this.repo.one("SELECT basis FROM kitchen_results WHERE lineage=? AND field='course' AND origin='ai' AND fingerprint=? AND row_id IS NULL ORDER BY rowid DESC LIMIT 1", lineage, fingerprint);
    const judged = row ? JSON.parse(row.basis).judgment : undefined;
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
  dishView(target, lineages = this.lineagesOf(target)) {
    const recipe = this.effectiveRecipe(target, lineages);
    const fingerprint = dishFingerprint(recipe, this.judgmentContext(recipe));
    const course = this.dishField(target.lineage, 'course', fingerprint), composition = this.dishField(target.lineage, 'composition', fingerprint);
    return { fingerprint, course, composition, eligibility: this.eligibility(target.lineage, recipe, fingerprint, composition) };
  }
  view(target) {
    const { recipe } = target, lineages = this.lineagesOf(target), dish = this.dishView(target, lineages);
    const rows = (recipe.ingredients ?? []).map(row => this.rowView(recipe, row, lineages));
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
      const ctx = { batchId: randomUUID(), now: new Date().toISOString(), origin: 'ai', names: this.nameIndex(), aliases: new Map(), created: [], revised: [] };
      const prepared = body.items.map(item => this.prepare(item));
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
  prepare(item) {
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
    const byId = new Map((target.recipe.ingredients ?? []).map(row => [row.id, row]));
    const rows = (item.rows ?? []).map(result => {
      const row = byId.get(result.rowId);
      return { result, row, fresh: Boolean(row) && rowFingerprint(target.recipe, row) === result.fingerprint };
    });
    return { item, target, rows, dishFresh: item.dish ? item.dish.fingerprint === this.judgmentPrint(target) : false };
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
    const creating = new Map();
    for (const proposal of proposals) {
      const existing = this.repo.one('SELECT ingredient_id FROM ingredient_identities WHERE identity_key=?', proposal.key);
      if (existing) { proposal.row.binding = { outcome: 'bound', ingredientId: existing.ingredient_id, key: proposal.key }; continue; }
      const name = normalizeName(proposal.name);
      if (ctx.names.has(name) || keysByName.get(name).size > 1) {
        // Keep who holds the name, so people and a retry can see what it collided with.
        proposal.row.binding = { outcome: 'name-conflict', key: proposal.key, conflictWith: [...(ctx.names.get(name) ?? [])].sort() };
        continue;
      }
      if (!creating.has(proposal.key)) creating.set(proposal.key, []);
      creating.get(proposal.key).push(proposal);
    }
    for (const [key, group] of creating) {
      const first = group[0];
      const aliases = [];
      for (const proposal of group) for (const name of [proposal.name, sourceText(proposal.row.row.name)]) {
        const normal = normalizeName(name);
        if (normal && normal !== normalizeName(first.name) && !aliases.some(a => normalizeName(a) === normal) && !ctx.names.has(normal) && aliases.length < MAX_ALIASES) aliases.push(name.trim());
      }
      const record = this.ingredients.createRecord(ingredientBody({ name: { zh: first.name }, aliases, trackStock: false }), ctx.now);
      this.repo.run('INSERT INTO ingredient_identities(ingredient_id,identity_key,attributes,batch_id,basis,created_at) VALUES(?,?,?,?,?,?)',
        record.id, key, json(first.attributes), ctx.batchId, json({ standardName: first.name, text: first.row.result.identity.basis,
          rows: group.slice(0, 20).map(p => ({ subject: p.entry.target.subject, rowId: p.row.result.rowId })) }), ctx.now);
      for (const name of [first.name, ...aliases]) this.claim(ctx.names, name, record.id);
      ctx.created.push({ ingredientId: record.id, name: first.name, key, aliases });
      for (const proposal of group) proposal.row.binding = { outcome: 'bound', ingredientId: record.id, key, created: true };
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
    const updates = new Map();
    out.rows = entry.rows.map(({ result, row, fresh, binding }) => {
      if (!fresh) return { rowId: result.rowId, role: 'stale', binding: 'stale' };
      const role = result.role === 'unspecified' ? null : result.role;
      const ingredientId = binding.outcome === 'bound' ? binding.ingredientId : null;
      this.insertResult(ctx, target, row.id, 'role', role, result.fingerprint, { text: result.roleBasis });
      this.insertResult(ctx, target, row.id, 'ingredient', ingredientId, result.fingerprint,
        { outcome: binding.outcome, identity: result.identity, ...(binding.key ? { key: binding.key } : {}), ...(binding.conflictWith ? { conflictWith: binding.conflictWith } : {}) });
      if (ingredientId) {
        if (!ctx.aliases.has(ingredientId)) ctx.aliases.set(ingredientId, []);
        ctx.aliases.get(ingredientId).push(sourceText(row.name));
      }
      const extra = ingredientId ? { ingredientId } : {};
      if (target.kind === 'candidate') return { rowId: row.id, role: role ? 'recorded' : 'unknown', binding: ingredientId ? 'recorded' : binding.outcome, ...extra };
      const hasRole = Boolean(row.role && row.role !== 'unspecified'), change = {};
      if (!hasRole && role) change.role = role;
      if (!row.ingredientId && ingredientId) change.ingredientId = ingredientId;
      if (Object.keys(change).length) updates.set(row.id, change);
      return { rowId: row.id, role: hasRole ? 'kept' : role ? 'applied' : 'unknown', binding: row.ingredientId ? 'kept' : ingredientId ? 'bound' : binding.outcome, ...extra };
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
  writeRevision(target, updates, key) {
    const { recipeId, version } = target.subject;
    const recipe = structuredClone(target.recipe);
    for (const row of recipe.ingredients) Object.assign(row, updates.get(row.id) ?? {});
    const saved = this.repo.write({ method: 'PUT', path: `/api/v1/recipes/${recipeId}`, headers: { actor: 'agent', key, match: `"v${version}"`, version },
      recipe: recipeBody(recipe), id: recipeId, unknownsSent: true }, { inTransaction: true });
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
    const updates = new Map(), lineages = this.lineagesOf(target);
    for (const row of target.recipe.ingredients ?? []) {
      const rowPrint = rowFingerprint(target.recipe, row), change = {};
      if (!row.role || row.role === 'unspecified') {
        const role = this.latestRow(row.id, 'role', rowPrint, lineages)?.value;
        if (role) change.role = role;
      }
      if (!row.ingredientId) {
        const ingredientId = this.latestRow(row.id, 'ingredient', rowPrint, lineages)?.value;
        if (ingredientId && this.repo.one('SELECT 1 FROM ingredients WHERE id=?', ingredientId)) change.ingredientId = ingredientId;
      }
      if (Object.keys(change).length) updates.set(row.id, change);
    }
    const revision = updates.size ? this.writeRevision(target, updates, `kitchen-transfer-${candidateId}`) : null;
    if (revision) target = this.recipeTarget(recipeId, revision.version);
    // The candidate was judged as it would be saved; the saved version has the same basis, so its judgment moves along.
    const fingerprint = this.judgmentPrint(target);
    for (const field of DISH_FIELDS) {
      const result = this.repo.one("SELECT * FROM kitchen_results WHERE lineage=? AND field=? AND origin='ai' AND fingerprint=? AND row_id IS NULL ORDER BY rowid DESC LIMIT 1",
        `source:${sourceItemId}`, field, fingerprint);
      if (!result) continue;
      this.insertResult({ ...ctx, batchId: result.batch_id }, target, null, field, result.value, fingerprint,
        { ...JSON.parse(result.basis), migratedFrom: { candidateId, digest } });
    }
    return revision;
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
  classification(recipeId) {
    return transaction(this.db, () => this.classificationOf(recipeId, this.repo.recipeRow(recipeId).version), false);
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
      const prior = this.repo.one('SELECT receipt FROM kitchen_batches WHERE digest=?', digest);
      if (prior) return { status: 200, body: JSON.parse(prior.receipt), replayed: true };
      const target = this.recipeTarget(recipeId, row.version), ctx = { batchId: randomUUID(), now: new Date().toISOString(), origin: 'human' };
      const fingerprint = this.judgmentPrint(target);
      for (const field of DISH_FIELDS) if (Object.hasOwn(body, field)) this.insertResult(ctx, target, null, field, body[field], fingerprint, { ...(body.note ? { note: body.note } : {}) });
      const view = this.classificationOf(recipeId, row.version);
      this.repo.run('INSERT INTO kitchen_batches(id,digest,actor,generator,receipt,created_at) VALUES(?,?,?,?,?,?)', ctx.batchId, digest, headers.actor, json({ name: 'person' }), json(view), ctx.now);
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
      let rows = 0, steps = 0;
      for (const view of views) {
        rows += view.rows.length; steps += view.steps.length;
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
      return { generatedAt: new Date().toISOString(),
        denominators: { subjects: { candidate: views.filter(v => v.subject.kind === 'candidate').length, recipe: views.filter(v => v.subject.kind === 'recipe').length }, rows, steps },
        coverage, values, standardIngredients: { total: count('SELECT count(*) n FROM ingredients'), withIdentity: count('SELECT count(*) n FROM ingredient_identities') },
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
