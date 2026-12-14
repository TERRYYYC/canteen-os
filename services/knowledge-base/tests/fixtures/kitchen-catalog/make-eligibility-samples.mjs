// Dev tool, not part of npm test: real 05 output for 08 (weekly-menu-eligibility c760e06 joint cases). Builds synthetic
// recipes in a temporary KB, runs the local AI job on them, and reads every judgment back per exact version.
//   node tests/fixtures/kitchen-catalog/make-eligibility-samples.mjs [--model <id>]   (run from services/knowledge-base)
// Calls the model through scripts/kitchen-classify.mjs (about 0.1 USD); answers are kept in eligibility-samples.json.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../../apps/api/app.mjs';

const execute = promisify(execFile);
const here = fileURLToPath(new URL('.', import.meta.url));
const job = fileURLToPath(new URL('../../../scripts/kitchen-classify.mjs', import.meta.url));
const model = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : undefined;
const dataDir = await mkdtemp(join(tmpdir(), 'kb-eligibility-samples-'));
const app = await buildApp({ dataDir });
await app.listen({ host: '127.0.0.1', port: 0 });
const base = `http://127.0.0.1:${app.server.address().port}`;
async function call(method, path, body, headers = {}) {
  const response = await fetch(`${base}/api/v1${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(method === 'GET' ? {} : { 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID() }), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error(`${method} ${path} ${response.status} ${JSON.stringify(value).slice(0, 300)}`);
  return value;
}
const row = (zh, preparation) => ({ id: randomUUID(), name: { zh }, amount: { kind: 'unknown' }, ...(preparation ? { preparation: { zh: preparation } } : {}) });
const steps = (...texts) => texts.map(zh => ({ id: randomUUID(), text: { zh } }));
let runs = 0;
async function judge() {
  const dir = await mkdtemp(join(tmpdir(), 'kb-eligibility-plan-'));
  try { await execute(process.execPath, [job, 'run', '--api', base, '--dir', dir, '--yes', ...(model ? ['--model', model] : [])], { timeout: 15 * 60 * 1000 }); runs++; }
  finally { await rm(dir, { recursive: true, force: true }); }
}
const read = (id, version) => call('GET', `/recipes/${id}/revisions/${version}/eligibility`);
const label = async (detail, body) => call('PUT', `/recipes/${detail.id}/classification`, { ...body, note: '合成样例：师傅原标签' }, { 'If-Match': `"v${detail.version}"` });
const edit = async (id, change) => {
  const current = await call('GET', `/recipes/${id}`);
  const response = await fetch(`${base}/api/v1/recipes/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'web', 'Idempotency-Key': randomUUID(), 'If-Match': `"v${current.version}"` },
    body: JSON.stringify(change(structuredClone(current.recipe))) });
  return response.json();
};

try {
  const cucumberV1 = { title: { zh: '合成样例·凉拌黄瓜' }, ingredients: [row('黄瓜', '拍碎切段'), row('蒜', '拍碎'), row('盐'), row('白醋'), row('香油'), row('白糖')],
    steps: steps('黄瓜拍碎切段。', '加入蒜、盐、白醋、香油和白糖拌匀即可。') };
  const recipes = {
    skin: await call('POST', '/recipes', { title: { zh: '合成样例·麻糍皮（商用蒸制及搅打）' }, ingredients: [row('糯米粉'), row('白糖'), row('玉米淀粉'), row('水')],
      steps: steps('糯米粉、白糖、玉米淀粉加水调匀。', '蒸熟后趁热搅打成团，作为糯米糍的皮备用。') }),
    cucumber: await call('POST', '/recipes', cucumberV1),
    shrimpSide: await call('POST', '/recipes', { title: { zh: '合成样例·虾皮拌菠菜' }, ingredients: [row('菠菜', '焯水切段'), row('虾皮'), row('蒜', '切末'), row('香油'), row('盐')],
      steps: steps('菠菜焯水过凉切段。', '加入虾皮、蒜末、香油和盐拌匀。') }),
    unclearSoup: await call('POST', '/recipes', { title: { zh: '合成样例·清汤萝卜' }, ingredients: [row('白萝卜', '切片'), row('高汤（成分未说明）'), row('盐'), row('葱', '切花')],
      steps: steps('高汤烧开下萝卜片。', '煮软后加盐，撒葱花出锅。') }),
    jia: await call('POST', '/recipes', { title: { zh: '合成样例·甲·芥末老虎菜' }, ingredients: [row('青椒', '切丝'), row('黄瓜', '切丝'), row('香菜', '切段'), row('虾皮', '少许，提鲜'), row('芥末'), row('生抽'), row('醋')],
      steps: steps('青椒、黄瓜、香菜切好装盘。', '芥末、生抽、醋调汁，淋上后撒少许虾皮提鲜。') }),
    yi: await call('POST', '/recipes', { title: { zh: '合成样例·乙·韭菜土豆丝拌牛肉' }, ingredients: [row('牛腱', '卤熟切片'), row('土豆', '切丝焯熟'), row('韭菜', '切段'), row('辣椒油'), row('盐')],
      steps: steps('牛腱卤熟切片，作为主料。', '土豆丝焯熟，与韭菜、牛肉片和辣椒油、盐拌匀。') }),
  };
  await label(recipes.skin, { course: 'side', composition: 'vegetable' });
  await label(recipes.jia, { composition: 'meat' });
  await label(recipes.yi, { composition: 'meat' });
  await judge();

  const cases = {};
  for (const [key, detail] of Object.entries(recipes)) {
    const current = await call('GET', `/recipes/${detail.id}`);
    cases[key] = { recipeId: detail.id, title: current.recipe.title, version: current.version, eligibility: await read(detail.id, current.version) };
  }
  // Derived versions of the cucumber, each from the judged original (roles included): the old vegetable judgment must
  // not carry over. A judgment holds for the exact version it was made on, so the version the job leaves is read back.
  const original = cases.cucumber;
  const judgedOriginal = (await call('GET', `/recipes/${original.recipeId}/revisions/${original.version}`)).recipe;
  const derived = [];
  for (const [change, describe] of [
    [recipe => { recipe.ingredients[3].preparation = { zh: '加入一勺虾皮同拌' }; return recipe; }, '只改「白醋」行的预处理，加入虾皮'],
    [recipe => { recipe.steps[1].text = { zh: '加入蒜、盐、白醋、香油、白糖和炒香的肉末拌匀即可。' }; return recipe; }, '只改第 2 步，加入肉末'],
    [recipe => { recipe.ingredients.push(row('猪肉末', '炒香')); return recipe; }, '单独新增一行猪肉末'],
  ]) {
    const saved = await edit(original.recipeId, () => change(structuredClone(judgedOriginal)));
    const before = await read(original.recipeId, saved.version);
    await judge();
    const judged = await call('GET', `/recipes/${original.recipeId}`);
    derived.push({ change: describe, derivedVersion: saved.version, beforeRejudge: before, judgedVersion: judged.version,
      afterRejudge: await read(original.recipeId, judged.version), originalStillValid: await read(original.recipeId, original.version) });
  }
  const samples = {
    sampleVersion: '1',
    contract: 'services/knowledge-base/docs/KITCHEN-CATALOG.md#5-08-怎么读菜类与资格',
    generator: { job: 'scripts/kitchen-classify.mjs', model: model ?? 'claude CLI default', runs },
    note: 'Real 05 output on synthetic recipes. Read GET /knowledge/recipes/:id/revisions/:version/eligibility (exact version) or the eligibility block of GET /knowledge/kitchen/catalog (current versions). Use a judgment only when status is valid; pass ?fingerprint= at adoption to recheck it.',
    cases, cucumberDerived: derived,
  };
  await writeFile(join(here, 'eligibility-samples.json'), `${JSON.stringify(samples, null, 1)}\n`);
  const brief = e => [e.status, e.course, e.composition, e.standalone, e.containsAnimalIngredients, e.meatSlotEligible, e.conflicts?.join(',') || ''];
  console.log(JSON.stringify({ cases: Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, brief(v.eligibility).join(' ')])),
    derived: derived.map(d => ({ change: d.change, versions: [d.derivedVersion, d.judgedVersion], before: brief(d.beforeRejudge).join(' '), after: brief(d.afterRejudge).join(' '), original: brief(d.originalStillValid).join(' ') })) }, null, 1));
} finally {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
}
