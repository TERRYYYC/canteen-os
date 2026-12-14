// Translations attached to immutable recipe revisions and favorite candidates (ADR-0013 §1–3).
// Reading order per field and language: the document's own value (entered by a person or of unknown origin)
// wins and is never returned here; then a machine translation whose source fingerprint matches; otherwise nothing,
// and the page falls back and marks the field. A revision only borrows from itself, older revisions of the same
// recipe and the candidate it was saved from, never from a later version.
import { randomUUID } from 'node:crypto';
import { fail } from './errors.mjs';
import { hash } from './validation.mjs';
import { transaction } from './database.mjs';
import { FIELD_TARGET, TARGET_LANGS, fieldKey, locate } from './content-locator.mjs';
import { checkTranslation } from './translation-checks.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9._-]{1,100}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_ENTRIES = 500;
const rowKey = (row, lang) => `${fieldKey(row.target_kind, row.target_id, row.field)}\u0000${lang}\u0000${row.source_hash}`;

export class ContentTranslations {
  constructor(db) { this.db = db; }
  one(sql, ...values) { return this.db.prepare(sql).get(...values); }
  all(sql, ...values) { return this.db.prepare(sql).all(...values); }

  /** Subjects a document may borrow from, nearest first. */
  lineage(subject) {
    if (subject.kind === 'candidate') return [{ kind: 'candidate', id: subject.id, version: subject.version, rank: 0 }];
    const subjects = [];
    for (let version = subject.version; version >= 1; version--) subjects.push({ kind: 'recipe', id: subject.id, version: String(version), rank: subject.version - version });
    for (const candidate of this.all("SELECT id,digest FROM favorite_candidates WHERE recipe_id=? AND status='approved' AND recipe_version<=? ORDER BY recipe_version DESC,id", subject.id, subject.version)) {
      subjects.push({ kind: 'candidate', id: candidate.id, version: candidate.digest, rank: subject.version });
    }
    return subjects;
  }

  /** Active rows of the given subjects, best per field/language/fingerprint: nearest subject, then newest. */
  index(subjects, fields = null) {
    if (!subjects.length) return new Map();
    const allowed = new Map(subjects.map(s => [`${s.kind}\u0000${s.id}\u0000${s.version}`, s.rank]));
    const ids = [...new Set(subjects.map(s => s.id))];
    const rows = this.all(`SELECT ct.* FROM content_translations ct JOIN content_translation_batches cb
      ON cb.job_id=ct.job_id AND cb.batch_id=ct.batch_id AND cb.disabled_at IS NULL
      WHERE ct.subject_id IN (${ids.map(() => '?').join(',')})${fields ? ` AND ct.field IN (${fields.map(() => '?').join(',')})` : ''}`, ...ids, ...(fields ?? []));
    const best = new Map();
    for (const row of rows) {
      const rank = allowed.get(`${row.subject_kind}\u0000${row.subject_id}\u0000${row.subject_version}`);
      if (rank === undefined) continue;
      const key = rowKey(row, row.lang), prior = best.get(key);
      if (!prior || rank < prior.rank || (rank === prior.rank && row.created_at > prior.row.created_at)) best.set(key, { rank, row });
    }
    return best;
  }

  /** The sidecar for one document: only languages its own fields lack, only fingerprint-valid machine text. */
  sidecar(subject, recipe, fields = null) {
    const located = locate(recipe).filter(f => !fields || fields.includes(f.field));
    const index = this.index(this.lineage(subject), fields);
    const result = {};
    for (const field of located) {
      for (const lang of TARGET_LANGS) {
        if (!field.needed || field.present.includes(lang)) continue;
        const hit = index.get(`${fieldKey(field.targetKind, field.targetId, field.field)}\u0000${lang}\u0000${field.sourceHash}`);
        if (!hit) continue;
        const value = { text: hit.row.text, origin: hit.row.origin };
        if (field.targetKind === 'recipe') ((result[field.field] ??= {})[lang] = value);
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
  /** Title sidecars for list rows: [{kind,id,version,title}] → Map(id → {title}). */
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

  /** Every object a cook can currently see, plus explicitly named pinned revisions. */
  subjects(revisions = []) {
    const subjects = [];
    for (const row of this.all(`SELECT fc.id,fc.digest,fc.document FROM favorite_candidates fc
      WHERE fc.status='needs_review'
        AND fc.id=(SELECT newer.id FROM favorite_candidates newer WHERE newer.source_item_id=fc.source_item_id ORDER BY newer.created_at DESC,newer.id DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM favorite_source_items i WHERE i.id=fc.source_item_id AND i.state='non_recipe')
      ORDER BY fc.id`)) {
      const document = JSON.parse(row.document);
      subjects.push({ kind: 'candidate', id: row.id, version: row.digest, recipe: document.recipe, format: document.recipe?.recipeFormatVersion === '3' ? '3' : 'legacy' });
    }
    const named = new Set(revisions.map(r => `${r.id}@${r.version}`));
    for (const row of this.all(`SELECT r.id,r.version,rv.document FROM recipes r JOIN recipe_revisions rv ON rv.recipe_id=r.id AND rv.version=r.version
      WHERE r.archived_at IS NULL ORDER BY r.id`)) {
      named.delete(`${row.id}@${row.version}`);
      const detail = JSON.parse(row.document);
      subjects.push({ kind: 'recipe', id: row.id, version: row.version, recipe: detail.recipe, format: detail.recipe?.recipeFormatVersion === '3' ? '3' : 'legacy', current: true });
    }
    for (const key of named) {
      const [id, version] = key.split('@');
      const row = this.one('SELECT document FROM recipe_revisions WHERE recipe_id=? AND version=?', id, Number(version));
      if (!row) fail(404, 'REVISION_NOT_FOUND', '历史版本不存在。');
      const detail = JSON.parse(row.document);
      subjects.push({ kind: 'recipe', id, version: Number(version), recipe: detail.recipe, format: detail.recipe?.recipeFormatVersion === '3' ? '3' : 'legacy', pinned: true });
    }
    return subjects;
  }

  /** Field inventory for the local job: business text only, never sources, media, quotes or review notes. */
  inventory(query) {
    if (!query || typeof query !== 'object' || Object.keys(query).some(k => !['revision', 'scope'].includes(k))) fail(400, 'INVALID_QUERY', '查询参数不正确。');
    const scope = query.scope ?? 'missing';
    if (!['missing', 'all'].includes(scope)) fail(400, 'INVALID_QUERY', '范围只能是 missing 或 all。');
    const raw = query.revision === undefined ? [] : Array.isArray(query.revision) ? query.revision : [query.revision];
    if (raw.length > 100) fail(400, 'INVALID_QUERY', '固定版本最多 100 个。');
    const revisions = raw.map(value => {
      const match = typeof value === 'string' ? /^([0-9a-f-]{36})@([1-9][0-9]{0,8})$/.exec(value) : null;
      if (!match || !UUID.test(match[1])) fail(400, 'INVALID_QUERY', '固定版本格式为 菜谱ID@版本。');
      return { id: match[1], version: Number(match[2]) };
    });
    const items = [];
    for (const subject of this.subjects(revisions)) {
      const index = this.index(this.lineage(subject));
      const fields = [];
      for (const field of locate(subject.recipe)) {
        const status = {};
        for (const lang of TARGET_LANGS) {
          status[lang] = !field.needed ? 'not_needed' : field.present.includes(lang) ? 'document'
            : index.has(`${fieldKey(field.targetKind, field.targetId, field.field)}\u0000${lang}\u0000${field.sourceHash}`) ? 'machine' : 'missing';
        }
        if (scope === 'missing' && !Object.values(status).includes('missing')) continue;
        fields.push({ target: { kind: field.targetKind, id: field.targetId }, field: field.field, source: field.source, context: field.context, sourceHash: field.sourceHash, status });
      }
      const { recipe, ...ref } = subject;
      if (scope === 'all' || fields.length) items.push({ subject: { ...ref, version: String(ref.version), title: recipe?.title ?? {} }, fields });
    }
    return { items, objectCount: items.length };
  }

  document(subject) {
    if (subject.kind === 'candidate') {
      const row = this.one('SELECT digest,document FROM favorite_candidates WHERE id=?', subject.id);
      if (!row || row.digest !== subject.version) return null;
      return JSON.parse(row.document).recipe;
    }
    if (!/^[1-9][0-9]{0,8}$/.test(subject.version)) return null;
    const row = this.one('SELECT document FROM recipe_revisions WHERE recipe_id=? AND version=?', subject.id, Number(subject.version));
    return row ? JSON.parse(row.document).recipe : null;
  }

  /** Writes a batch of machine translations; every entry is judged on its own and reported. */
  write(body, headers) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['job', 'entries'].includes(k))) fail(400, 'INVALID_TRANSLATIONS', '译文批次格式不正确。');
    const job = body.job;
    if (!job || typeof job !== 'object' || Object.keys(job).some(k => !['id', 'batch', 'generator'].includes(k)) ||
      !SLUG.test(job.id ?? '') || !SLUG.test(job.batch ?? '') || typeof job.generator !== 'string' || !job.generator.trim() || job.generator.length > 200) {
      fail(400, 'INVALID_TRANSLATIONS', '需要作业编号、批次编号和生成方式。');
    }
    if (!Array.isArray(body.entries) || !body.entries.length || body.entries.length > MAX_ENTRIES) fail(400, 'INVALID_TRANSLATIONS', `每批 1 到 ${MAX_ENTRIES} 条。`);
    for (const entry of body.entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).some(k => !['subject', 'target', 'field', 'lang', 'sourceHash', 'text'].includes(k)) ||
        !entry.subject || !['candidate', 'recipe'].includes(entry.subject.kind) || !UUID.test(entry.subject.id ?? '') || typeof entry.subject.version !== 'string' ||
        !entry.target || !Object.hasOwn(FIELD_TARGET, entry.field) || FIELD_TARGET[entry.field] !== entry.target.kind ||
        typeof entry.target.id !== 'string' || (entry.target.kind === 'recipe' ? entry.target.id !== '' : !UUID.test(entry.target.id)) ||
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
      const batch = this.one('SELECT generator,disabled_at FROM content_translation_batches WHERE job_id=? AND batch_id=?', job.id, job.batch);
      if (batch && batch.generator !== job.generator) fail(409, 'BATCH_GENERATOR_MISMATCH', '同一批次的生成方式不同。');
      if (batch?.disabled_at) fail(409, 'BATCH_DISABLED', '这个批次已停用。');
      if (!batch) this.db.prepare('INSERT INTO content_translation_batches(job_id,batch_id,generator,created_at) VALUES(?,?,?,?)').run(job.id, job.batch, job.generator.trim(), now);
      const documents = new Map(), counts = {}, results = [];
      body.entries.forEach((entry, index) => {
        const subjectKey = `${entry.subject.kind}\u0000${entry.subject.id}\u0000${entry.subject.version}`;
        if (!documents.has(subjectKey)) {
          const recipe = this.document(entry.subject);
          documents.set(subjectKey, recipe ? new Map(locate(recipe).map(f => [fieldKey(f.targetKind, f.targetId, f.field), f])) : null);
        }
        const fields = documents.get(subjectKey);
        const field = fields?.get(fieldKey(entry.target.kind, entry.target.id, entry.field));
        let status, reasons;
        if (!fields) status = 'missing_subject';
        else if (!field) status = 'missing_target';
        else if (field.sourceHash !== entry.sourceHash) status = 'stale';
        else if (!field.needed) status = 'not_needed';
        else if (field.present.includes(entry.lang)) status = 'protected';
        else {
          reasons = checkTranslation({ field: entry.field, source: field.source, text: entry.text, lang: entry.lang });
          // Only an active row of this job counts as its earlier answer; a withdrawn batch can be answered again.
          const prior = this.one(`SELECT ct.text FROM content_translations ct JOIN content_translation_batches cb
            ON cb.job_id=ct.job_id AND cb.batch_id=ct.batch_id AND cb.disabled_at IS NULL
            WHERE ct.subject_kind=? AND ct.subject_id=? AND ct.subject_version=? AND ct.target_kind=? AND ct.target_id=?
            AND ct.field=? AND ct.lang=? AND ct.source_hash=? AND ct.job_id=?`, entry.subject.kind, entry.subject.id, entry.subject.version, entry.target.kind, entry.target.id,
            entry.field, entry.lang, entry.sourceHash, job.id);
          if (reasons.length) status = 'rejected';
          else if (prior) status = prior.text === entry.text.trim() ? 'unchanged' : 'conflict';
          else {
            this.db.prepare(`INSERT INTO content_translations(id,subject_kind,subject_id,subject_version,target_kind,target_id,field,lang,source_hash,text,origin,job_id,batch_id,created_at)
              VALUES(?,?,?,?,?,?,?,?,?,?,'machine',?,?,?)`).run(randomUUID(), entry.subject.kind, entry.subject.id, entry.subject.version, entry.target.kind,
              entry.target.id, entry.field, entry.lang, entry.sourceHash, entry.text.trim(), job.id, job.batch, now);
            status = 'written';
          }
        }
        counts[status] = (counts[status] ?? 0) + 1;
        results.push({ index, status, ...(reasons?.length ? { reasons } : {}) });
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
