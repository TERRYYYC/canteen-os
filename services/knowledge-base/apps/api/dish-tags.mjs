// Private search metadata. Nothing here changes a recipe, a planning judgment or a fixed menu.
import { readFileSync } from 'node:fs';
import { currentCandidateOf } from './candidate-order.mjs';
import { transaction } from './database.mjs';
import { suggestDishTags, validDishTags } from './dish-tag-rules.mjs';
import { fail } from './errors.mjs';
import { answerContext } from './kitchen-locator.mjs';
import { canonical, hash, objectBody, uuid } from './validation.mjs';

const rules = hash(['./dish-tag-rules.mjs', '../../contracts/dish-tags.json'].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')));
// Same source words and preparation, even when an edit only added a cover, changed servings, assigned a role
// or linked a standard ingredient. A different recipe or a newly extracted candidate never borrows by title.
const basisOf = recipe => hash({ context: answerContext(recipe), tags: recipe.tags ?? [] });

function validateSubject({ kind, id, version }) {
  uuid(id);
  if (!(kind === 'recipe' ? Number.isSafeInteger(version) && version > 0 :
    kind === 'candidate' && typeof version === 'string' && /^[a-f0-9]{64}$/.test(version))) {
    fail(400, 'INVALID_VERSION', '请指定菜谱版本或候选摘要。');
  }
}
function checkTags(tags) {
  if (!validDishTags(tags)) fail(400, 'INVALID_DISH_TAGS', '菜品标签不符合约定。');
}
function currentRecipe(db, { kind, id, version }) {
  const row = kind === 'recipe'
    ? db.prepare(`SELECT v.document FROM recipes r JOIN recipe_revisions v ON v.recipe_id=r.id AND v.version=r.version
        WHERE r.id=? AND r.version=? AND r.archived_at IS NULL`).get(id, version)
    : db.prepare(`SELECT c.document FROM favorite_candidates c JOIN favorite_source_items i ON i.id=c.source_item_id
        WHERE c.id=? AND c.digest=? AND c.status='needs_review' AND i.state<>'non_recipe' AND c.id=${currentCandidateOf('i.id')}`).get(id, version);
  return row && JSON.parse(row.document).recipe;
}

function latest(db, { kind, id }) {
  return db.prepare('SELECT * FROM dish_tag_revisions WHERE kind=? AND subject_id=? ORDER BY revision DESC LIMIT 1').get(kind, id);
}
function curated(db, { kind, id }, basis) {
  return db.prepare(`SELECT * FROM dish_tag_revisions WHERE kind=? AND subject_id=? AND origin='curated' AND basis=?
    ORDER BY revision DESC LIMIT 1`).get(kind, id, basis);
}
function append(db, { kind, id, version }, revision, basis, origin, tags) {
  db.prepare(`INSERT INTO dish_tag_revisions(kind,subject_id,subject_version,revision,basis,origin,tags)
    VALUES(?,?,?,?,?,?,?)`).run(kind, id, String(version), revision, basis, origin, tags === null ? null : JSON.stringify(tags));
}

// For an offline, controlled import on a local database only. No HTTP client may set the curated origin.
// Process either a single entry or an existing caller-managed transaction. Never replace a chef's choice.
export function insertCuratedDishTags(db, subject) {
  validateSubject(subject);
  checkTags(subject.tags);
  const insert = () => {
    const recipe = currentRecipe(db, subject);
    if (!recipe) return false;
    const prior = latest(db, subject), basis = basisOf(recipe);
    if (prior?.origin === 'chef' && prior.basis === basis) return false;
    const same = curated(db, subject, basis);
    if (same && canonical(JSON.parse(same.tags)) === canonical(subject.tags)) return false;
    append(db, subject, (prior?.revision ?? 0) + 1, basis, 'curated', subject.tags);
    return true;
  };
  return db.isTransaction ? insert() : transaction(db, insert);
}

// Called once inside the existing save transaction after role/binding changes. Carry the curated fallback as
// well as the active chef selection so reset keeps its meaning. The recipe starts its own revision sequence.
export function transferDishTags(db, candidateId, digest, target) {
  const candidate = { kind: 'candidate', id: candidateId, version: digest };
  const last = latest(db, candidate);
  if (!last || last.subject_version !== digest) return;
  const basis = basisOf(target.recipe);
  if (basis !== last.basis) return;
  const recipe = { kind: 'recipe', id: target.subject.recipeId, version: target.subject.version };
  const fallback = curated(db, candidate, basis);
  if (fallback?.subject_version === digest) append(db, recipe, 1, basis, 'curated', JSON.parse(fallback.tags));
  if (last.origin === 'chef') append(db, recipe, fallback ? 2 : 1, basis, 'chef', JSON.parse(last.tags));
}

function project(kitchen, subject, translations) {
  const { kind, id, version } = subject;
  const target = kitchen.entry(kind + ':' + id), recipe = target.recipe;
  const last = latest(kitchen.db, subject);
  let selection;
  if (last) {
    const basis = basisOf(recipe);
    selection = last.basis === basis && last.origin !== 'suggested' ? last : curated(kitchen.db, subject, basis);
  }
  const tags = selection ? JSON.parse(selection.tags) : suggestDishTags(recipe, kitchen.dishView(target).course.value);
  checkTags(tags);
  const title = Object.fromEntries(['zh', 'en', 'uk'].flatMap(lang =>
    typeof recipe.title?.[lang] === 'string' ? [[lang, recipe.title[lang]]] : []));
  const text = translations?.sidecar(subject, recipe, ['title'])?.title;
  const translatedTitle = Object.fromEntries(['en', 'uk'].flatMap(lang =>
    typeof text?.[lang]?.text === 'string' ? [[lang, text[lang].text]] : []));
  return { kind, id, version, title, ...(Object.keys(translatedTitle).length ? { translatedTitle } : {}),
    revision: last?.revision ?? 0, tags, origin: selection?.origin ?? 'suggested' };
}

export function dishTagPage(kitchen, query, translations) {
  const { limit = '50', cursor } = query;
  if (Object.keys(query).some(key => key !== 'limit' && key !== 'cursor') ||
      typeof limit !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(limit)) fail(400, 'INVALID_QUERY', '查询参数不正确。');
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^[0-9a-f]{64}_[1-9][0-9]{0,8}$/.test(cursor))) {
    fail(400, 'INVALID_CURSOR', '分页游标格式不正确。');
  }
  return transaction(kitchen.db, () => {
    const subjects = kitchen.subjectHeaders(), total = subjects.length;
    const { repo } = kitchen;
    // The subject list changes on every recipe edit or candidate promotion. In-place classifications, tag writes
    // and translations also change what the cook sees, even though they do not bump the recipe version.
    const snapshot = hash({ rules, subjects,
      lastTag: repo.one('SELECT kind,subject_id,revision,basis,origin,tags FROM dish_tag_revisions ORDER BY rowid DESC LIMIT 1') ?? null,
      batches: repo.all('SELECT id FROM kitchen_batches ORDER BY id'),
      translations: translations ? {
        batches: repo.all('SELECT job_id,batch_id,disabled_at FROM content_translation_batches ORDER BY job_id,batch_id'),
        lastEntry: repo.one('SELECT id FROM content_translations ORDER BY rowid DESC LIMIT 1')?.id ?? null,
      } : null });
    const offset = cursor ? Number(cursor.slice(65)) : 0;
    if (cursor && cursor.slice(0, 64) !== snapshot) fail(409, 'INDEX_CHANGED', '菜谱或标签已更新，请重新读取。');
    if (cursor && offset >= total) fail(400, 'INVALID_CURSOR', '分页位置不正确。');
    const end = offset + Number(limit);
    const items = subjects.slice(offset, end).map(item => project(kitchen, item, translations));
    return { items, total, nextCursor: end < total ? snapshot + '_' + end : null };
  }, false);
}

export function setDishTags(kitchen, body, headers) {
  if (headers.actor !== 'web') fail(403, 'PERSON_ONLY', '人工标签只经团队入口填写。');
  objectBody(body, ['kind', 'id', 'version', 'revision', 'baseTags', 'tags']);
  validateSubject(body);
  checkTags(body.baseTags);
  if (body.tags !== null) checkTags(body.tags);
  if (!Number.isSafeInteger(body.revision) || body.revision < 0 || body.revision === Number.MAX_SAFE_INTEGER) {
    fail(400, 'INVALID_VERSION', '标签修订号不正确。');
  }
  const digest = hash({ method: 'PUT', path: '/api/v1/kitchen/dish-tags', ifMatch: headers.match, body });
  return transaction(kitchen.db, () => {
    const { repo } = kitchen;
    const receipt = repo.one('SELECT request_hash,response FROM write_receipts WHERE actor=? AND request_key=?', headers.actor, headers.key);
    if (receipt) {
      if (receipt.request_hash !== digest) fail(409, 'IDEMPOTENCY_KEY_REUSED', '请求键已用于不同内容。');
      return { item: JSON.parse(receipt.response), replayed: true };
    }
    const recipe = currentRecipe(kitchen.db, body);
    if (!recipe || (headers.version !== null && headers.version !== body.version)) {
      fail(409, 'VERSION_CONFLICT', '菜谱或候选已变化，请重新读取后再修改。');
    }
    // A classification change can affect suggestions without a recipe or tag revision.
    // Check the choices the editor actually displayed, after replay and in the write transaction.
    const previous = project(kitchen, body);
    if (previous.revision !== body.revision || canonical(previous.tags) !== canonical(body.baseTags)) {
      fail(409, 'TAG_REVISION_CONFLICT', '标签已变化，请重新读取后再修改。');
    }
    append(kitchen.db, body, body.revision + 1, basisOf(recipe), body.tags === null ? 'suggested' : 'chef', body.tags);
    const item = project(kitchen, body);
    repo.run('INSERT INTO write_receipts(actor,request_key,request_hash,http_status,response) VALUES(?,?,?,200,?)',
      headers.actor, headers.key, digest, JSON.stringify(item));
    return { item, replayed: false };
  });
}
