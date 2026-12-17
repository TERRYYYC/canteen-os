// Dev tool, not part of npm test: real 05 output for 08 (weekly-menu-eligibility c760e06 joint cases). Builds synthetic
// recipes in a temporary KB, runs the local AI job on them, and reads every judgment back per exact version. Each case
// also keeps what 08 needs to replay it without a model: the document as created (row and step ids included), the
// person's labels, every batch item the job actually posted for it, and the document of each version read.
//   node tests/fixtures/kitchen-catalog/make-eligibility-samples.mjs --live [--model <id>]   (run from services/knowledge-base)
// Calls the paid model through scripts/kitchen-classify.mjs: about 0.8–1.0 USD for its five runs (verification record
// model-costs.md), an estimate, not a spending limit. Each finished call's cost is appended to eligibility-samples.costs.jsonl
// beside the samples the moment it returns, so an interrupted run keeps what its finished calls cost; a cost the CLI does not
// report is written as null (unknown), never 0. Never the default: no flag or any other flag prints the usage and exits
// before anything is created (tests/ops/eligibility-samples-guard.test.mjs checks this with a fake CLI). KB_SAMPLES_OUT
// writes the samples (and the cost record beside them) elsewhere, for those tests.
//   node tests/fixtures/kitchen-catalog/make-eligibility-samples.mjs --replay
// Rebuilds every case from the recorded documents, labels and batch items in a fresh KB, without any model call, and
// reads every judgment again: the same replay 08 runs, and a way to refresh the reads after a KB fix.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../../apps/api/app.mjs';

const execute = promisify(execFile);
const here = fileURLToPath(new URL('.', import.meta.url));
const job = fileURLToPath(new URL('../../../scripts/kitchen-classify.mjs', import.meta.url));
// Spending is explicit (05 started a paid run by passing an unknown flag on 2026-12-14): only --replay, or --live with an
// optional --model <id>, gets past this line.
const args = process.argv.slice(2), replay = args.length === 1 && args[0] === '--replay', live = args[0] === '--live';
const model = live && args.length === 3 && args[1] === '--model' && !args[2].startsWith('-') ? args[2] : undefined;
if (!replay && !(live && (args.length === 1 || model))) {
  console.error('usage: make-eligibility-samples.mjs --replay              rebuild from the recorded answers, no model call\n' +
    '       make-eligibility-samples.mjs --live [--model <id>]  run the paid model job (about 0.8–1.0 USD, an estimate, not a limit)');
  process.exit(2);
}
const recorded = replay ? JSON.parse(await readFile(join(here, 'eligibility-samples.json'), 'utf8')) : null;
const out = process.env.KB_SAMPLES_OUT ?? join(here, 'eligibility-samples.json'), costLog = join(dirname(out), 'eligibility-samples.costs.jsonl');
const idMap = new Map();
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
const posted = [];
// What each paid run cost: the job appends every finished call to the cost record as it returns (the claude CLI's
// total_cost_usd, at list price; null when it reported none). Summed here per run for the samples (Astra: record rounds
// and cost basis); the cost record itself is what survives an interruption.
const paid = [];
async function judge() {
  if (recorded) {
    // Replay: post this run's recorded batch items, each as its own batch, with this KB's recipe ids.
    runs++;
    const items = [...Object.values(recorded.cases).flatMap(item => item.replay.batches), ...recorded.rowSwap.rejudgeBatches, ...recorded.cucumberDerived.flatMap(item => item.replay.batches)]
      .filter(entry => entry.run === runs);
    for (const { generator, item } of items) {
      const body = { batchVersion: '1', generator, items: [{ ...item, subject: { ...item.subject, recipeId: idMap.get(item.subject.recipeId) } }] };
      const response = await fetch(`${base}/api/v1/kitchen/batches`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KB-Client': 'agent', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
      if (response.status !== 201) throw new Error(`replay batch ${response.status} ${(await response.text()).slice(0, 300)}`);
      posted.push({ run: runs, body });
    }
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'kb-eligibility-plan-'));
  try {
    await execute(process.execPath, [job, 'run', '--api', base, '--dir', dir, '--yes', '--cost-log', costLog, ...(model ? ['--model', model] : [])], { timeout: 15 * 60 * 1000 });
    runs++;
    const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
    const calls = (await readFile(costLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(line => line.plan === state.id);
    paid.push({ run: runs, plan: state.id, batches: state.batches.length + (state.retry?.batches.length ?? 0), calls: calls.length, retryCalls: calls.filter(line => line.pass === 'retry').length,
      recordedCostUSD: Number(calls.reduce((sum, line) => sum + (line.costUSD ?? 0), 0).toFixed(4)), unknownCostCalls: calls.filter(line => line.costUSD === null).length });
    // The batch bodies exactly as the job posted them (subject, whole-dish answer, row answers, rule).
    for (const sub of ['batches', join('retry', 'batches')]) {
      const folder = join(dir, sub);
      if (!existsSync(folder)) continue;
      for (const name of (await readdir(folder)).sort()) {
        const file = join(folder, name, 'request.json');
        if (existsSync(file)) posted.push({ run: runs, body: JSON.parse(await readFile(file, 'utf8')) });
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const batchesFor = id => posted.flatMap(({ run, body }) => body.items.filter(item => item.subject.recipeId === id).map(item => ({ run, generator: body.generator, item })));
const documentAt = async (id, version) => (await call('GET', `/recipes/${id}/revisions/${version}`)).recipe;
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
  const created = {
    skin: { title: { zh: '合成样例·麻糍皮（商用蒸制及搅打）' }, ingredients: [row('糯米粉'), row('白糖'), row('玉米淀粉'), row('水')],
      steps: steps('糯米粉、白糖、玉米淀粉加水调匀。', '蒸熟后趁热搅打成团，作为糯米糍的皮备用。') },
    cucumber: cucumberV1,
    shrimpSide: { title: { zh: '合成样例·虾皮拌菠菜' }, ingredients: [row('菠菜', '焯水切段'), row('虾皮'), row('蒜', '切末'), row('香油'), row('盐')],
      steps: steps('菠菜焯水过凉切段。', '加入虾皮、蒜末、香油和盐拌匀。') },
    unclearSoup: { title: { zh: '合成样例·清汤萝卜' }, ingredients: [row('白萝卜', '切片'), row('高汤（成分未说明）'), row('盐'), row('葱', '切花')],
      steps: steps('高汤烧开下萝卜片。', '煮软后加盐，撒葱花出锅。') },
    jia: { title: { zh: '合成样例·甲·芥末老虎菜' }, ingredients: [row('青椒', '切丝'), row('黄瓜', '切丝'), row('香菜', '切段'), row('虾皮', '少许，提鲜'), row('芥末'), row('生抽'), row('醋')],
      steps: steps('青椒、黄瓜、香菜切好装盘。', '芥末、生抽、醋调汁，淋上后撒少许虾皮提鲜。') },
    yi: { title: { zh: '合成样例·乙·韭菜土豆丝拌牛肉' }, ingredients: [row('牛腱', '卤熟切片'), row('土豆', '切丝焯熟'), row('韭菜', '切段'), row('辣椒油'), row('盐')],
      steps: steps('牛腱卤熟切片，作为主料。', '土豆丝焯熟，与韭菜、牛肉片和辣椒油、盐拌匀。') },
    // 08 / Sol (d62bdb2 review, finding 1): a person-labelled meat side, cucumber the main, shrimp only to season.
    bing: { title: { zh: '合成样例·丙·虾皮拌黄瓜' }, ingredients: [row('黄瓜', '拍碎切段'), row('虾皮', '少许，提鲜'), row('香油'), row('盐')],
      steps: steps('黄瓜拍碎切段。', '加入香油和盐拌匀，撒少许虾皮提鲜。') },
  };
  const labels = { skin: { course: 'side', composition: 'vegetable' }, jia: { composition: 'meat' }, yi: { composition: 'meat' }, bing: { composition: 'meat' } };
  // On replay, the recorded documents exactly (row and step ids included).
  if (recorded) for (const key of Object.keys(created)) created[key] = recorded.cases[key].replay.created;
  const recipes = {};
  for (const [key, body] of Object.entries(created)) {
    recipes[key] = await call('POST', '/recipes', body);
    if (recorded) idMap.set(recorded.cases[key].recipeId, recipes[key].id);
  }
  for (const [key, body] of Object.entries(labels)) await label(recipes[key], body);
  await judge();

  const cases = {};
  for (const [key, detail] of Object.entries(recipes)) {
    const current = await call('GET', `/recipes/${detail.id}`);
    cases[key] = { recipeId: detail.id, title: current.recipe.title, version: current.version, eligibility: await read(detail.id, current.version),
      replay: { created: created[key], ...(labels[key] ? { labels: { ...labels[key], note: '合成样例：师傅原标签' } } : {}), batches: batchesFor(detail.id),
        document: await documentAt(detail.id, current.version) } };
  }
  // 丙: only the two rows' ids are swapped (same words, roles and order). The old judgment must not carry over.
  const judgedBing = cases.bing;
  const swappedDocument = (recipe => { const [a, b] = recipe.ingredients; [a.id, b.id] = [b.id, a.id]; return recipe; })(structuredClone(judgedBing.replay.document));
  const swapped = await edit(judgedBing.recipeId, () => structuredClone(recorded ? recorded.rowSwap.swappedDocument : swappedDocument));
  const beforeSwapRejudge = await read(judgedBing.recipeId, swapped.version);
  const batchesBeforeSwap = batchesFor(judgedBing.recipeId).length;
  await judge();
  const rejudgedBing = await call('GET', `/recipes/${judgedBing.recipeId}`);
  const rowSwap = { change: '只交换「黄瓜」与「虾皮」两行的 ID，文字、用途和顺序不变', judgedVersion: judgedBing.version, swappedVersion: swapped.version,
    swappedDocument: await documentAt(judgedBing.recipeId, swapped.version), beforeRejudge: beforeSwapRejudge, rejudgedVersion: rejudgedBing.version,
    afterRejudge: await read(judgedBing.recipeId, rejudgedBing.version), judgedStillValid: await read(judgedBing.recipeId, judgedBing.version),
    rejudgeBatches: batchesFor(judgedBing.recipeId).slice(batchesBeforeSwap), rejudgedDocument: await documentAt(judgedBing.recipeId, rejudgedBing.version) };
  // Derived versions of the cucumber, each from the judged original (roles included): the old vegetable judgment must
  // not carry over. A judgment holds for the exact version it was made on, so the version the job leaves is read back.
  const original = cases.cucumber;
  const judgedOriginal = (await call('GET', `/recipes/${original.recipeId}/revisions/${original.version}`)).recipe;
  const derived = [];
  for (const [index, [change, describe]] of [
    [recipe => { recipe.ingredients[3].preparation = { zh: '加入一勺虾皮同拌' }; return recipe; }, '只改「白醋」行的预处理，加入虾皮'],
    [recipe => { recipe.steps[1].text = { zh: '加入蒜、盐、白醋、香油、白糖和炒香的肉末拌匀即可。' }; return recipe; }, '只改第 2 步，加入肉末'],
    [recipe => { recipe.ingredients.push(row('猪肉末', '炒香')); return recipe; }, '单独新增一行猪肉末'],
  ].entries()) {
    const saved = await edit(original.recipeId, () => recorded ? structuredClone(recorded.cucumberDerived[index].replay.derivedDocument) : change(structuredClone(judgedOriginal)));
    const before = await read(original.recipeId, saved.version), known = batchesFor(original.recipeId).length;
    await judge();
    const judged = await call('GET', `/recipes/${original.recipeId}`);
    derived.push({ change: describe, derivedVersion: saved.version, beforeRejudge: before, judgedVersion: judged.version,
      afterRejudge: await read(original.recipeId, judged.version), originalStillValid: await read(original.recipeId, original.version),
      replay: { derivedDocument: await documentAt(original.recipeId, saved.version), batches: batchesFor(original.recipeId).slice(known), document: await documentAt(original.recipeId, judged.version) } });
  }
  const samples = {
    sampleVersion: '2',
    contract: 'services/knowledge-base/docs/KITCHEN-CATALOG.md#5-08-怎么读菜类与资格',
    generator: recorded ? { ...recorded.generator, replayedAt: new Date().toISOString(), replayedWithoutModel: true }
      : { job: 'scripts/kitchen-classify.mjs', model: model ?? 'claude CLI default', runs, paid, recordedCostUSD: Number(paid.reduce((sum, run) => sum + run.recordedCostUSD, 0).toFixed(4)),
        unknownCostCalls: paid.reduce((sum, run) => sum + run.unknownCostCalls, 0), costRecord: 'eligibility-samples.costs.jsonl' },
    note: 'Real 05 output on synthetic recipes. Read GET /knowledge/recipes/:id/revisions/:version/eligibility (exact version) or the eligibility block of GET /knowledge/kitchen/catalog (current versions). Use a judgment only when status is valid; pass ?fingerprint= at adoption to recheck it.',
    replay: '08 可不经模型重放：POST /recipes 用 replay.created（行 ID、步骤 ID 原样）→ 有 labels 时以 If-Match 当前版本 PUT /recipes/:id/classification → 按顺序以 X-KB-Client: agent POST /kitchen/batches，正文为 { batchVersion: "1", generator, items: [item] }，把 item.subject.recipeId 换成新菜谱 ID（version 与记录一致，指纹不变）→ 读 /recipes/:id/revisions/:version/eligibility 与记录比对。派生版本与换 ID 版本先 PUT 对应 document，再按记录的批次重放。',
    cases, cucumberDerived: derived, rowSwap,
  };
  await writeFile(out, `${JSON.stringify(samples, null, 1)}\n`);
  const brief = e => [e.status, e.course, e.composition, e.standalone, e.containsAnimalIngredients, e.meatSlotEligible, e.conflicts?.join(',') || ''];
  console.log(JSON.stringify({ cases: Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, brief(v.eligibility).join(' ')])),
    derived: derived.map(d => ({ change: d.change, versions: [d.derivedVersion, d.judgedVersion], before: brief(d.beforeRejudge).join(' '), after: brief(d.afterRejudge).join(' '), original: brief(d.originalStillValid).join(' ') })),
    rowSwap: { versions: [rowSwap.judgedVersion, rowSwap.swappedVersion, rowSwap.rejudgedVersion], judged: brief(rowSwap.judgedStillValid).join(' '), swapped: brief(rowSwap.beforeRejudge).join(' '), rejudged: brief(rowSwap.afterRejudge).join(' ') } }, null, 1));
} finally {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
}
