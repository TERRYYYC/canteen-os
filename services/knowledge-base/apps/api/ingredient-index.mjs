// Chef-only, read-only projection. Do not return subject views: they carry private source and decision evidence.
import { transaction } from './database.mjs';
import { fail } from './errors.mjs';
import { rowFingerprint } from './kitchen-locator.mjs';
import { hash } from './validation.mjs';

const names = value => Object.fromEntries(['zh', 'en', 'uk'].filter(lang => typeof value?.[lang] === 'string')
  .map(lang => [lang, value[lang]]));
function translated(key, text) {
  const result = {};
  for (const lang of ['en', 'uk']) if (typeof text?.[lang]?.text === 'string') result[lang] = text[lang].text;
  return Object.keys(result).length ? { [key]: result } : {};
}

function project(kitchen, translations, standards, subject) {
  const { kind, id, version } = subject;
  const target = kitchen.entry(`${kind}:${id}`), recipe = target.recipe;
  const lineages = kitchen.lineagesOf(target), here = kitchen.shapeOf(recipe);
  const sidecar = translations?.sidecar(subject, recipe, ['title', 'name']);
  const ingredients = (recipe.ingredients ?? []).map(row => {
    const item = { name: names(row.name), ...translated('translatedName', sidecar?.ingredients?.[row.id]?.name) };
    if (row.ingredientId) {
      const standard = standards.get(row.ingredientId);
      return standard ? { ...item, state: 'bound', standard } : { ...item, state: 'undetermined' };
    }
    const field = kitchen.rowField(row.id, 'ingredient', rowFingerprint(recipe, row), null, lineages, here);
    // Candidates never receive writes. Like effectiveRecipe(), only preview a valid automatic binding when
    // there is no human decision and the record still exists. Do not turn a proposal into a standard.
    if (kind === 'candidate' && field.status === 'recorded' && standards.has(field.value)) {
      return { ...item, state: 'bound', standard: standards.get(field.value) };
    }
    if (field.status === 'proposed') return { ...item, state: 'proposed' };
    return field.status === 'missing' ? item : { ...item, state: 'undetermined' };
  });
  return { kind, id, version, title: names(recipe.title), ...translated('translatedTitle', sidecar?.title), ingredients };
}

export function ingredientIndex(kitchen, query, translations) {
  const { limit = '50', cursor, kind, id, version } = query;
  const focused = ['kind', 'id', 'version'].some(key => Object.hasOwn(query, key));
  const allowed = focused ? ['kind', 'id', 'version'] : ['cursor', 'limit'];
  if (Object.keys(query).some(key => !allowed.includes(key)) ||
      typeof limit !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(limit)) fail(400, 'INVALID_QUERY', '查询参数不正确。');
  if (focused && (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ||
    typeof version !== 'string' || !(kind === 'recipe' ? /^[1-9][0-9]{0,15}$/.test(version) && Number.isSafeInteger(Number(version))
      : kind === 'candidate' && /^[a-f0-9]{64}$/.test(version)))) fail(400, 'INVALID_QUERY', '请指定菜谱或候选的准确版本。');
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^[0-9a-f]{64}_[1-9][0-9]{0,8}$/.test(cursor))) {
    fail(400, 'INVALID_CURSOR', '分页游标格式不正确。');
  }
  return transaction(kitchen.db, () => {
    const { repo } = kitchen;
    const subjects = kitchen.subjectHeaders(), total = subjects.length;
    const directory = repo.all('SELECT id,name FROM ingredients ORDER BY id');
    const standards = new Map(directory.map(row => [row.id, names(JSON.parse(row.name))]));
    if (focused) {
      const match = subjects.find(row => row.kind === kind && row.id === id && String(row.version) === version);
      if (!match) fail(409, 'INDEX_CHANGED', '菜谱库已更新，请重新读取食材索引。');
      return { items: [project(kitchen, translations, standards, match)], total: 1, nextCursor: null };
    }
    // A translation batch may receive more parts under the same header. Rows are append-only
    // (migration 008), so the newest row's unique ID also changes on every successful append.
    const snapshot = hash({ subjects, directory, batches: repo.all('SELECT id FROM kitchen_batches ORDER BY id'),
      translations: translations ? {
        batches: repo.all('SELECT job_id,batch_id,disabled_at FROM content_translation_batches ORDER BY job_id,batch_id'),
        lastEntry: repo.one('SELECT id FROM content_translations ORDER BY rowid DESC LIMIT 1')?.id ?? null,
      } : null });
    const offset = cursor ? Number(cursor.slice(65)) : 0;
    if (cursor && cursor.slice(0, 64) !== snapshot) fail(409, 'INDEX_CHANGED', '菜谱库已更新，请重新读取食材索引。');
    if (cursor && offset >= total) fail(400, 'INVALID_CURSOR', '分页位置不正确。');
    const end = offset + Number(limit);
    const items = subjects.slice(offset, end).map(subject => project(kitchen, translations, standards, subject));
    return { items, total, nextCursor: end < total ? snapshot + '_' + end : null };
  }, false);
}
