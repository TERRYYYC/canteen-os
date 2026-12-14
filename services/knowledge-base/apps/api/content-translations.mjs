// Translations attached to immutable subjects (ADR-0013 §1–3), addressed with the shared kitchen locator.
// Reading order per field and language: the document's own value (entered by a person or of unknown origin) wins and
// is never returned here; then a machine translation whose source fingerprint matches; otherwise nothing, and the page
// falls back and marks the field. A subject only borrows from itself, older revisions of the same lineage and, for a
// recipe, the candidate it was saved from; never from a later version, an alias or a same-named row.
import { randomUUID } from 'node:crypto';
import { fail } from './errors.mjs';
import { hash } from './validation.mjs';
import { transaction } from './database.mjs';
import { ingredientFields, sourceText, translatableFields } from './kitchen-locator.mjs';
import { checkTranslation } from './translation-checks.mjs';

export const TARGET_LANGS = ['en', 'uk'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9._-]{1,100}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const VERSION = /^[1-9][0-9]{0,8}$/;
const MAX_ENTRIES = 500;
const HAN = /\p{Script=Han}/u;
/** Locator fields without a language slot in the document: only a machine translation can show them in en/uk. */
const PLAIN = new Set(['original', 'kitchenPrep.size']);
// The fields 06 translates: every locator field a page shows. rawText (the recorded source line) is source evidence a
// restricted role never sees, so it is never sent to a translator, attached, written or searched (ADR-0013 §6).
const FIELD_TARGET = { title: 'dish', description: 'dish', name: ['ingredient', 'record'], preparation: 'ingredient', original: 'ingredient',
  'kitchenPrep.note': 'ingredient', 'kitchenPrep.size': 'ingredient', text: 'step' };
export const TRANSLATED_FIELDS = Object.keys(FIELD_TARGET);
const targetOk = (field, kind) => Array.isArray(FIELD_TARGET[field]) ? FIELD_TARGET[field].includes(kind) : FIELD_TARGET[field] === kind;
const key = (targetKind, targetId, field) => `${targetKind}\u0000${targetId}\u0000${field}`;
const rowKey = (row, lang) => `${key(row.target_kind, row.target_id, row.field)}\u0000${lang}\u0000${row.source_hash}`;
const format = document => document?.recipeFormatVersion === '3' ? '3' : 'legacy';

function valueOf(document, target, field) {
  if (target.kind === 'dish') return document?.[field];
  if (target.kind === 'step') return document?.steps?.find(step => step.id === target.stepId)?.text;
  const row = document?.ingredients?.find(item => item.id === target.rowId);
  return field === 'kitchenPrep.note' ? row?.kitchenPrep?.note : row?.[field];
}

/**
 * The located fields of one subject document, with what the job and the readers need: the source and its locator
 * fingerprint, the languages the document already has, whether any translation is needed, and the row context
 * (the row's own name) that helps a translator choose words for its other fields.
 */
export function fieldsOf(kind, document) {
  const located = (kind === 'ingredient' ? ingredientFields(document) : translatableFields(document ?? {})).filter(item => Object.hasOwn(FIELD_TARGET, item.field));
  return located.map(item => {
    const targetId = item.target.rowId ?? item.target.stepId ?? '';
    const value = kind === 'ingredient' ? document?.name : valueOf(document, item.target, item.field);
    const row = item.target.kind === 'ingredient' ? document?.ingredients?.find(entry => entry.id === targetId) : undefined;
    return { targetKind: item.target.kind, targetId, field: item.field, source: item.source,
      context: row && item.field !== 'name' ? sourceText(row.name) ?? '' : '', sourceHash: item.fingerprint,
      present: PLAIN.has(item.field) ? [] : TARGET_LANGS.filter(lang => typeof value?.[lang] === 'string' && value[lang].trim()),
      needed: HAN.test(item.source) };
  });
}

const current = document => ({ names: new Map((document?.ingredients ?? []).map(row => [row.id, sourceText(row.name)])) });

export class ContentTranslations {
  /** `ingredients` is 05's StandardIngredients: the only reader of standard ingredient revisions. */
  constructor(db, ingredients) { this.db = db; this.ingredients = ingredients; this.names = new Map(); }
  one(sql, ...values) { return this.db.prepare(sql).get(...values); }
  all(sql, ...values) { return this.db.prepare(sql).all(...values); }

  /**
   * Subjects a document may borrow from, nearest first. A standard name is translated per exact revision (the
   * agreement's canonicalIngredientId + canonicalIngredientVersion): a revision without its own translation falls back
   * to the recorded name, never to an earlier version's words.
   */
  lineage(subject) {
    if (subject.kind === 'candidate' || subject.kind === 'ingredient') return [{ kind: subject.kind, id: subject.id, version: String(subject.version), rank: 0 }];
    const subjects = [];
    for (let version = subject.version; version >= 1; version--) subjects.push({ kind: subject.kind, id: subject.id, version: String(version), rank: subject.version - version });
    if (subject.kind === 'recipe') {
      for (const candidate of this.all("SELECT id,digest FROM favorite_candidates WHERE recipe_id=? AND status='approved' AND recipe_version<=? ORDER BY recipe_version DESC,id", subject.id, subject.version)) {
        subjects.push({ kind: 'candidate', id: candidate.id, version: candidate.digest, rank: subject.version });
      }
    }
    return subjects;
  }

  /** Row-name sources of an immutable subject document, for the context check of borrowed row fields. */
  rowNames(subject) {
    const k = `${subject.kind}\u0000${subject.id}\u0000${subject.version}`;
    if (!this.names.has(k)) {
      if (this.names.size > 2000) this.names.clear();
      const document = this.document({ kind: subject.kind, id: subject.id, version: String(subject.version) });
      this.names.set(k, new Map((document?.ingredients ?? []).map(row => [row.id, sourceText(row.name)])));
    }
    return this.names.get(k);
  }

  /**
   * Rows of active batches of the given subjects, best per target/field/language/fingerprint: nearest, then the last
   * written (SQLite rowid: the order rows were written, which two rows of one millisecond still keep). Writes only
   * ever add a correction above the text it replaces, so at one place the last written row is the highest revision;
   * reads, search and the write check all use this one order. A row field other than the name depends on its row ("两根" of a spring onion is
   * not of cinnamon): it is borrowed from another subject only while that subject's row has the same name source.
   * `exclude` ({job, batch}) leaves out one batch's own rows: what readers see apart from it.
   */
  index(subjects, fields = null, current = null, exclude = null) {
    if (!subjects.length) return new Map();
    const allowed = new Map(subjects.map(s => [`${s.kind}\u0000${s.id}\u0000${s.version}`, s]));
    const ids = [...new Set(subjects.map(s => s.id))];
    const rows = this.all(`SELECT ct.*, ct.rowid AS seq FROM content_translations ct JOIN content_translation_batches cb
      ON cb.job_id=ct.job_id AND cb.batch_id=ct.batch_id AND cb.disabled_at IS NULL
      WHERE ct.subject_id IN (${ids.map(() => '?').join(',')})${fields ? ` AND ct.field IN (${fields.map(() => '?').join(',')})` : ''}`, ...ids, ...(fields ?? []));
    const best = new Map();
    for (const row of rows) {
      if (exclude && row.job_id === exclude.job && row.batch_id === exclude.batch) continue;
      const subject = allowed.get(`${row.subject_kind}\u0000${row.subject_id}\u0000${row.subject_version}`);
      if (!subject) continue;
      if (current && row.target_kind === 'ingredient' && row.field !== 'name' && subject.rank > 0 &&
        this.rowNames(subject).get(row.target_id) !== current.names.get(row.target_id)) continue;
      const k = rowKey(row, row.lang), prior = best.get(k), rank = subject.rank;
      if (!prior || rank < prior.rank || (rank === prior.rank && row.seq > prior.row.seq)) best.set(k, { rank, row });
    }
    return best;
  }

  /** The sidecar of one document: only languages its own fields lack, only fingerprint-valid machine text. */
  sidecar(subject, document, fields = null) {
    const index = this.index(this.lineage(subject), fields, current(document));
    const result = {};
    for (const field of fieldsOf(subject.kind, document)) {
      if (fields && !fields.includes(field.field)) continue;
      for (const lang of TARGET_LANGS) {
        if (!field.needed || field.present.includes(lang)) continue;
        const hit = index.get(`${key(field.targetKind, field.targetId, field.field)}\u0000${lang}\u0000${field.sourceHash}`);
        if (!hit) continue;
        const value = { text: hit.row.text, origin: hit.row.origin };
        if (field.targetKind === 'dish') ((result[field.field] ??= {})[lang] = value);
        else if (field.targetKind === 'record') (((result.record ??= {})[field.field] ??= {})[lang] = value);
        else {
          const group = field.targetKind === 'ingredient' ? (result.ingredients ??= {}) : (result.steps ??= {});
          ((group[field.targetId] ??= {})[field.field] ??= {})[lang] = value;
        }
      }
    }
    return result;
  }

  forRevision(detail) { return this.sidecar({ kind: 'recipe', id: detail.id, version: detail.version }, detail.recipe); }
  forCandidate(candidate) {
    const row = this.one('SELECT digest FROM favorite_candidates WHERE id=?', candidate.id);
    return row ? this.sidecar({ kind: 'candidate', id: candidate.id, version: row.digest }, candidate.recipe) : {};
  }
  forIngredient(detail) { return this.sidecar({ kind: 'ingredient', id: detail.id, version: detail.version }, detail.ingredient); }
  /** Title sidecars for list rows: [{kind,id,version?,title}] → Map(id → {title}). */
  titles(rows) {
    const out = new Map();
    for (const row of rows) {
      const subject = row.kind === 'candidate'
        ? { kind: 'candidate', id: row.id, version: this.one('SELECT digest FROM favorite_candidates WHERE id=?', row.id)?.digest }
        : { kind: 'recipe', id: row.id, version: row.version };
      if (!subject.version) continue;
      const sidecar = this.sidecar(subject, { title: row.title }, ['title']);
      if (sidecar.title) out.set(row.id, { title: sidecar.title });
    }
    return out;
  }

  /** A standard ingredient revision exactly as 05 reads it (its unverified v1 included), or null. */
  ingredientRevision(id, version) {
    try { return this.ingredients.revision(id, version).ingredient ?? null; }
    catch (error) { if (error?.statusCode === 404) return null; throw error; }
  }

  /**
   * Every subject a cook can currently see: the latest visible candidates, current recipes and the current standard
   * ingredient registry. Historical recipe or ingredient revisions are listed only when named (they come from frozen
   * menus and saved lists), so a deleted row or a renamed ingredient still gets its old translation task.
   */
  subjects({ revisions = [], ingredients = [] } = {}, missing = []) {
    const subjects = [];
    for (const row of this.all(`SELECT fc.id,fc.digest,fc.document FROM favorite_candidates fc
      WHERE fc.status='needs_review'
        AND fc.id=(SELECT newer.id FROM favorite_candidates newer WHERE newer.source_item_id=fc.source_item_id ORDER BY newer.created_at DESC,newer.id DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM favorite_source_items i WHERE i.id=fc.source_item_id AND i.state='non_recipe')
      ORDER BY fc.id`)) {
      const document = JSON.parse(row.document).recipe;
      subjects.push({ kind: 'candidate', id: row.id, version: row.digest, document, format: format(document) });
    }
    const named = new Set(revisions.map(r => `${r.id}@${r.version}`));
    for (const row of this.all(`SELECT r.id,r.version,rv.document FROM recipes r JOIN recipe_revisions rv ON rv.recipe_id=r.id AND rv.version=r.version
      WHERE r.archived_at IS NULL ORDER BY r.id`)) {
      named.delete(`${row.id}@${row.version}`);
      const document = JSON.parse(row.document).recipe;
      subjects.push({ kind: 'recipe', id: row.id, version: row.version, document, format: format(document), current: true });
    }
    for (const value of named) {
      const [id, version] = value.split('@');
      const row = this.one('SELECT document FROM recipe_revisions WHERE recipe_id=? AND version=?', id, Number(version));
      if (!row) { missing.push({ kind: 'recipe', id, version }); continue; }
      const document = JSON.parse(row.document).recipe;
      subjects.push({ kind: 'recipe', id, version: Number(version), document, format: format(document), pinned: true });
    }
    const namedIngredients = new Set(ingredients.map(r => `${r.id}@${r.version}`));
    for (const row of this.all('SELECT id,version FROM ingredients ORDER BY id')) {
      namedIngredients.delete(`${row.id}@${row.version}`);
      const document = this.ingredientRevision(row.id, row.version);
      if (document) subjects.push({ kind: 'ingredient', id: row.id, version: row.version, document, format: 'standard', current: true });
    }
    for (const value of namedIngredients) {
      const [id, version] = value.split('@');
      const document = this.ingredientRevision(id, Number(version));
      if (!document) { missing.push({ kind: 'ingredient', id, version }); continue; }
      subjects.push({ kind: 'ingredient', id, version: Number(version), document, format: 'standard', pinned: true });
    }
    return subjects;
  }

  /** Field inventory for the local job: business text only, never sources, media, quotes or review notes. */
  inventory(query) {
    if (!query || typeof query !== 'object' || Object.keys(query).some(k => !['revision', 'ingredient', 'scope'].includes(k))) fail(400, 'INVALID_QUERY', '查询参数不正确。');
    const scope = query.scope ?? 'missing';
    if (!['missing', 'all'].includes(scope)) fail(400, 'INVALID_QUERY', '范围只能是 missing 或 all。');
    const parse = (name, label) => {
      const raw = query[name] === undefined ? [] : Array.isArray(query[name]) ? query[name] : [query[name]];
      if (raw.length > 200) fail(400, 'INVALID_QUERY', `${label}最多 200 个。`);
      return raw.map(value => {
        const match = typeof value === 'string' ? /^([0-9a-f-]{36})@([1-9][0-9]{0,8})$/.exec(value) : null;
        if (!match || !UUID.test(match[1])) fail(400, 'INVALID_QUERY', `${label}格式为 ID@版本。`);
        return { id: match[1], version: Number(match[2]) };
      });
    };
    // A named revision the KB does not have (a frozen file can outlive it) is reported; every readable subject is listed.
    const items = [], missing = [];
    for (const subject of this.subjects({ revisions: parse('revision', '固定菜谱版本'), ingredients: parse('ingredient', '标准食材版本') }, missing)) {
      const index = this.index(this.lineage(subject), null, current(subject.document));
      const fields = [];
      for (const field of fieldsOf(subject.kind, subject.document)) {
        const status = {};
        for (const lang of TARGET_LANGS) {
          status[lang] = !field.needed ? 'not_needed' : field.present.includes(lang) ? 'document'
            : index.has(`${key(field.targetKind, field.targetId, field.field)}\u0000${lang}\u0000${field.sourceHash}`) ? 'machine' : 'missing';
        }
        if (scope === 'missing' && !Object.values(status).includes('missing')) continue;
        fields.push({ target: { kind: field.targetKind, id: field.targetId }, field: field.field, source: field.source, context: field.context, sourceHash: field.sourceHash, status });
      }
      const { document, ...ref } = subject;
      const title = subject.kind === 'ingredient' ? document?.name : document?.title;
      if (scope === 'all' || fields.length) items.push({ subject: { ...ref, version: String(ref.version), title: title ?? {} }, fields });
    }
    return { items, objectCount: items.length, ...(missing.length ? { missing } : {}) };
  }

  document(subject) {
    if (subject.kind === 'candidate') {
      const row = this.one('SELECT digest,document FROM favorite_candidates WHERE id=?', subject.id);
      return row && row.digest === subject.version ? JSON.parse(row.document).recipe : null;
    }
    if (!VERSION.test(subject.version)) return null;
    if (subject.kind === 'ingredient') return this.ingredientRevision(subject.id, Number(subject.version));
    const row = this.one('SELECT document FROM recipe_revisions WHERE recipe_id=? AND version=?', subject.id, Number(subject.version));
    return row ? JSON.parse(row.document).recipe : null;
  }

  /**
   * Writes one batch of machine translations; every entry is judged on its own, when it is written, and reported.
   * Without `job.revises` a batch fills gaps: a place a reader already sees machine text at (written there, or
   * borrowed from an earlier revision) is kept and reported `filled`, with the batch that shows, so an answer that
   * arrives late never replaces text another batch put there after collect. This batch's own rows (an earlier part of
   * it) never count as another batch's.
   * With `job.revises` (ID `<that job>.r<n>`, recorded on the batch when it is first written) the batch corrects that
   * job's batch of the same ID, place by place: only where that original batch itself wrote a row (`not_in_batch`
   * otherwise), and only over the original's text or a correction recorded with a lower number (`superseded` by a
   * higher one, `filled` by any other batch, a borrowed text included). A place left truly missing (the original
   * withdrawn) is restored. Names and keys alone never make a correction.
   */
  write(body, headers) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['job', 'entries'].includes(k))) fail(400, 'INVALID_TRANSLATIONS', '译文批次格式不正确。');
    const job = body.job;
    if (!job || typeof job !== 'object' || Object.keys(job).some(k => !['id', 'batch', 'generator', 'revises'].includes(k)) ||
      !SLUG.test(job.id ?? '') || !SLUG.test(job.batch ?? '') || typeof job.generator !== 'string' || !job.generator.trim() || job.generator.length > 200) {
      fail(400, 'INVALID_TRANSLATIONS', '需要作业编号、批次编号和生成方式。');
    }
    const revises = job.revises;
    const numberOf = id => id.startsWith(`${revises}.r`) && /^[1-9][0-9]{0,5}$/.test(id.slice(revises.length + 2)) ? Number(id.slice(revises.length + 2)) : null;
    if (revises !== undefined && (typeof revises !== 'string' || !SLUG.test(revises) || numberOf(job.id) === null)) {
      fail(400, 'INVALID_TRANSLATIONS', '更正要写明所修订的作业，作业编号为「原作业.r序号」。');
    }
    const revision = revises === undefined ? null : numberOf(job.id);
    // The number of a row's batch in the corrected batch's line: 0 the original, n its correction recorded as `.r<n>`,
    // null anything else (another batch, or an ordinary batch named like a correction).
    const recorded = new Map();
    const lineNumber = row => {
      if (row.batch_id !== job.batch) return null;
      if (row.job_id === revises) return 0;
      if (!recorded.has(row.job_id)) recorded.set(row.job_id, this.one('SELECT revises FROM content_translation_batches WHERE job_id=? AND batch_id=?', row.job_id, row.batch_id)?.revises ?? null);
      return recorded.get(row.job_id) === revises ? numberOf(row.job_id) : null;
    };
    if (!Array.isArray(body.entries) || !body.entries.length || body.entries.length > MAX_ENTRIES) fail(400, 'INVALID_TRANSLATIONS', `每批 1 到 ${MAX_ENTRIES} 条。`);
    for (const entry of body.entries) {
      const target = entry?.target;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).some(k => !['subject', 'target', 'field', 'lang', 'sourceHash', 'text'].includes(k)) ||
        !entry.subject || !['candidate', 'recipe', 'ingredient'].includes(entry.subject.kind) || !UUID.test(entry.subject.id ?? '') || typeof entry.subject.version !== 'string' ||
        !target || !Object.hasOwn(FIELD_TARGET, entry.field) || !targetOk(entry.field, target.kind) || (entry.subject.kind === 'ingredient') !== (target.kind === 'record') ||
        typeof target.id !== 'string' || (['dish', 'record'].includes(target.kind) ? target.id !== '' : !UUID.test(target.id)) ||
        !TARGET_LANGS.includes(entry.lang) || !DIGEST.test(entry.sourceHash ?? '') || typeof entry.text !== 'string') {
        fail(400, 'INVALID_TRANSLATIONS', '译文条目格式不正确。');
      }
    }
    const requestHash = hash({ method: 'POST', path: '/api/v1/translations', body });
    return transaction(this.db, () => {
      const receipt = this.one('SELECT request_hash,http_status,response FROM write_receipts WHERE actor=? AND request_key=?', headers.actor, headers.key);
      if (receipt) {
        if (receipt.request_hash !== requestHash) fail(409, 'IDEMPOTENCY_KEY_REUSED', '这个请求键已用于不同内容，请使用新请求键。');
        return { status: receipt.http_status, body: JSON.parse(receipt.response), replayed: true };
      }
      const now = new Date().toISOString();
      const batch = this.one('SELECT generator,disabled_at,revises FROM content_translation_batches WHERE job_id=? AND batch_id=?', job.id, job.batch);
      if (batch && batch.generator !== job.generator) fail(409, 'BATCH_GENERATOR_MISMATCH', '同一批次的生成方式不同。');
      if (batch && (batch.revises ?? null) !== (revises ?? null)) fail(409, 'BATCH_REVISES_MISMATCH', '同一批次是否为更正、更正哪个作业，要与首次写入时一致。');
      if (batch?.disabled_at) fail(409, 'BATCH_DISABLED', '这个批次已停用。');
      if (revises !== undefined) {
        // The corrected batch is an original one of that job: a correction never revises another correction.
        const original = this.one('SELECT revises FROM content_translation_batches WHERE job_id=? AND batch_id=?', revises, job.batch);
        if (!original || original.revises !== null) fail(409, 'REVISED_BATCH_NOT_FOUND', '要更正的原批不存在；revises 要写原作业。');
      }
      if (!batch) this.db.prepare('INSERT INTO content_translation_batches(job_id,batch_id,generator,created_at,revises) VALUES(?,?,?,?,?)').run(job.id, job.batch, job.generator.trim(), now, revises ?? null);
      const documents = new Map(), shown = new Map(), counts = {}, results = [];
      body.entries.forEach((entry, index) => {
        const subjectKey = `${entry.subject.kind}\u0000${entry.subject.id}\u0000${entry.subject.version}`;
        if (!documents.has(subjectKey)) {
          const document = this.document(entry.subject);
          documents.set(subjectKey, document ? { document, fields: new Map(fieldsOf(entry.subject.kind, document).map(f => [key(f.targetKind, f.targetId, f.field), f])) } : null);
        }
        const loaded = documents.get(subjectKey);
        const field = loaded?.fields.get(key(entry.target.kind, entry.target.id, entry.field));
        let status, reasons, by;
        if (!loaded) status = 'missing_subject';
        else if (!field) status = 'missing_target';
        else if (field.sourceHash !== entry.sourceHash) status = 'stale';
        else if (!field.needed) status = 'not_needed';
        else if (field.present.includes(entry.lang)) status = 'protected';
        else {
          reasons = checkTranslation({ field: entry.field, source: field.source, text: entry.text, lang: entry.lang });
          // Only an active row of this job counts as its earlier answer; a withdrawn batch can be answered again. `by`
          // tells which batch of the job holds it (this batch's own row first), so the job never counts another
          // batch's place as this batch's.
          const prior = this.one(`SELECT ct.text,ct.job_id,ct.batch_id FROM content_translations ct JOIN content_translation_batches cb
            ON cb.job_id=ct.job_id AND cb.batch_id=ct.batch_id AND cb.disabled_at IS NULL
            WHERE ct.subject_kind=? AND ct.subject_id=? AND ct.subject_version=? AND ct.target_kind=? AND ct.target_id=?
            AND ct.field=? AND ct.lang=? AND ct.source_hash=? AND ct.job_id=? ORDER BY ct.batch_id=? DESC, ct.created_at DESC, ct.id DESC`,
            entry.subject.kind, entry.subject.id, entry.subject.version, entry.target.kind, entry.target.id, entry.field, entry.lang, entry.sourceHash, job.id, job.batch);
          if (reasons.length) status = 'rejected';
          else if (prior) {
            status = prior.text === entry.text.trim() ? 'unchanged' : 'conflict';
            by = { job: prior.job_id, batch: prior.batch_id };
          }
          else {
            // What a reader sees at this place now, apart from this batch's own rows: still a gap, or kept.
            if (!shown.has(subjectKey)) {
              const subject = { kind: entry.subject.kind, id: entry.subject.id, version: entry.subject.kind === 'candidate' ? entry.subject.version : Number(entry.subject.version) };
              shown.set(subjectKey, this.index(this.lineage(subject), null, current(loaded.document), { job: job.id, batch: job.batch }));
            }
            const hit = shown.get(subjectKey).get(`${key(entry.target.kind, entry.target.id, entry.field)}\u0000${entry.lang}\u0000${entry.sourceHash}`);
            // A correction reaches only a place its original batch itself wrote (a row there, withdrawn or not).
            const wrote = revises === undefined || this.one(`SELECT 1 FROM content_translations WHERE subject_kind=? AND subject_id=? AND subject_version=? AND target_kind=?
              AND target_id=? AND field=? AND lang=? AND source_hash=? AND job_id=? AND batch_id=?`, entry.subject.kind, entry.subject.id, entry.subject.version,
              entry.target.kind, entry.target.id, entry.field, entry.lang, entry.sourceHash, revises, job.batch);
            const line = hit && revises !== undefined ? lineNumber(hit.row) : null;
            if (!wrote) status = 'not_in_batch';
            else if (hit && (line === null || line > revision)) {
              status = line === null ? 'filled' : 'superseded';
              by = { job: hit.row.job_id, batch: hit.row.batch_id };
            } else {
              this.db.prepare(`INSERT INTO content_translations(id,subject_kind,subject_id,subject_version,target_kind,target_id,field,lang,source_hash,text,origin,job_id,batch_id,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,'machine',?,?,?)`).run(randomUUID(), entry.subject.kind, entry.subject.id, entry.subject.version, entry.target.kind,
                entry.target.id, entry.field, entry.lang, entry.sourceHash, entry.text.trim(), job.id, job.batch, now);
              status = 'written';
            }
          }
        }
        counts[status] = (counts[status] ?? 0) + 1;
        results.push({ index, status, ...(reasons?.length ? { reasons } : {}), ...(by ? { by } : {}) });
      });
      const response = { job: job.id, batch: job.batch, counts, results };
      this.db.prepare('INSERT INTO write_receipts(actor,request_key,request_hash,http_status,response,created_at) VALUES(?,?,?,?,?,?)').run(headers.actor, headers.key, requestHash, 200, JSON.stringify(response), now);
      return { status: 200, body: response, replayed: false };
    });
  }

  /** ADR-0013 consequences: attached records can be withdrawn per batch; rows stay for the record. */
  disable(jobId, batchId, body) {
    if (!SLUG.test(jobId) || !SLUG.test(batchId)) fail(400, 'INVALID_BATCH', '批次编号不正确。');
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'reason') ||
      typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500) fail(400, 'INVALID_BATCH', '停用批次需要原因。');
    return transaction(this.db, () => {
      const batch = this.one('SELECT * FROM content_translation_batches WHERE job_id=? AND batch_id=?', jobId, batchId);
      if (!batch) fail(404, 'BATCH_NOT_FOUND', '批次不存在。');
      if (!batch.disabled_at) this.db.prepare('UPDATE content_translation_batches SET disabled_at=?,disabled_reason=? WHERE job_id=? AND batch_id=?').run(new Date().toISOString(), body.reason.trim(), jobId, batchId);
      const row = this.one('SELECT * FROM content_translation_batches WHERE job_id=? AND batch_id=?', jobId, batchId);
      return { job: row.job_id, batch: row.batch_id, generator: row.generator, disabledAt: row.disabled_at, reason: row.disabled_reason };
    });
  }
}
