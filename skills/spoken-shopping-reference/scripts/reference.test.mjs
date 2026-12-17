// node --test skills/spoken-shopping-reference/scripts/reference.test.mjs
// 先 `pnpm -C packages/worker build`：这里起的是真正的 Worker（packages/worker/dist），走真实 HTTP，命令行是真实的子进程。
// 全是造出来的厨房数据，不需要也不读任何私有资料。
// 改了命令行或文案后，从仓库根目录重生成提交的读回样本：
//   UPDATE_FIXTURES=1 node --test skills/spoken-shopping-reference/scripts/reference.test.mjs
import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer as createNetServer} from 'node:net';
import {mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import * as core from '../../../packages/core/dist/index.js';
import {FakeRepo, WORKER, TOKENS, bearer, call, makeEnv} from '../../../packages/worker/test/helpers.mjs';
import {createWorkerServer} from '../../../scripts/mac-local/worker-server.mjs';
import {confirmRows, parseArgs, readback} from './reference.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'reference.mjs');
const FIXTURES = path.resolve(HERE, '../fixtures');
const UPDATE = process.env.UPDATE_FIXTURES === '1';
const worker = (await import(WORKER)).default;
const scratch = mkdtempSync(path.join(tmpdir(), 'spoken-reference-skill-'));
after(() => rmSync(scratch, {recursive: true, force: true}));

/**
 * A kitchen-shaped repository: two knowledge recipes for one lunch, so rows carry real snapshot keys.
 * With `dinner` the first dish is also that day's dinner: every row of it is one row standing for two meals.
 * With `ginger` ([original of the first dish, original of the second]) both ginger rows are bound to one standard
 * identity, which is how a saved list groups them: one row with two places.
 * With `mondays` the first dish is also the next Monday's lunch (2026-12-21): each row of it stands for two Mondays.
 */
const hex = id => id.replaceAll('-', '');
const R1 = '11111111-1111-4111-8111-111111111111', R2 = '22222222-2222-4222-8222-222222222222';
const GINGER = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const LIST = 'shop-2026-12-14-skill0001';
const LAMB = '羊腩（备注为带筋整块）', RADISH = '萝卜', PATH = `data/shopping-lists/${LIST}.json`, BASE = `/shopping-list/${LIST}`;
const SELECTION = [{menuPlanRef: 'menu-week-fixture', date: '2026-12-14', mealType: 'lunch'}];
let serial = 0;
const rowId = () => { const n = (++serial).toString(16).padStart(8, '0'); return `${n}-0000-4000-8000-${n.padStart(12, '0')}`; };
function kitchen(repo, { dinner = false, ginger = null, mondays = false } = {}) {
  const files = {'data/techniques.json': '[]'}, dishes = {}, ingredients = {};
  const recipe = (id, name, rows) => {
    const components = rows.map(([zh, originalAmount]) => {
      const row = rowId(), ref = `kbi-${hex(id)}-v1-${hex(row)}`;
      ingredients[ref] = {schemaVersion: '3', name: {zh}, trackStock: false,
        ...(ginger && zh === '姜' ? {canonicalIngredientId: GINGER, canonicalIngredientVersion: 1} : {})};
      files[`data/ingredients/${ref}.json`] = JSON.stringify(ingredients[ref]);
      return {ingredientRef: ref, knowledgeIngredientId: row,
        ...(originalAmount ? {originalAmount, qty: {value: 1, unit: 'g'}, qtySource: {kind: 'specified', by: 'chef', date: '2026-12-01'}} : {})};
    });
    const dishRef = `kb-${hex(id)}-v1`;
    dishes[dishRef] = {schemaVersion: '3', name: {zh: name}, status: 'active', baseServings: 2,
      provenance: {source: 'knowledge', recipeId: id, recipeVersion: 1, snapshotHash: 'a'.repeat(64)}, components, steps: [{text: {zh: '按原片的做法'}}]};
    files[`data/dishes/${dishRef}.json`] = JSON.stringify(dishes[dishRef]);
    return dishRef;
  };
  const first = recipe(R1, '古法羊腩煲', [['冬菇（厨师称香菇）', '100克'], ['蒜（备注为青蒜）', undefined], [LAMB, '4斤'], [RADISH, '750克'], ['姜', ginger ? ginger[0] : '姜片若干']]);
  const second = recipe(R2, '土豆咖喱鸡', [['鸡腿肉', '按原片配比'], ['姜', ginger ? ginger[1] : '姜片若干'], ['蒜', '蒜末若干']]);
  const plan = 'menu-week-fixture';
  const meals = [{date: '2026-12-14', mealType: 'lunch', dishRef: first}, {date: '2026-12-14', mealType: 'lunch', dishRef: second}];
  if (dinner) meals.push({date: '2026-12-14', mealType: 'dinner', dishRef: first});
  if (mondays) meals.push({date: '2026-12-21', mealType: 'lunch', dishRef: first});
  files[`data/menu-plans/${plan}.json`] = JSON.stringify({schemaVersion: '3', meals});
  const revision = repo.commit(files);
  const selection = dinner ? [...SELECTION, {menuPlanRef: plan, date: '2026-12-14', mealType: 'dinner'}]
    : mondays ? [...SELECTION, {menuPlanRef: plan, date: '2026-12-21', mealType: 'lunch'}] : SELECTION;
  return {files, inputs: {menuPlans: {[plan]: JSON.parse(files[`data/menu-plans/${plan}.json`])}, dishes, ingredients, techniques: []}, basis: {sourceRevision: revision, selection}};
}
const freePort = () => new Promise(resolve => { const probe = createNetServer(); probe.listen(0, '127.0.0.1', () => { const {port} = probe.address(); probe.close(() => resolve(port)); }); });

/** One saved list behind the real Worker over real HTTP, and the command line aimed at it. */
async function opened({ dinner = false, ginger = null, mondays = false } = {}) {
  const repo = new FakeRepo(), kitchenFiles = kitchen(repo, { dinner, ginger, mondays }), {env} = makeEnv(repo);
  env.ALLOWED_ORIGIN = 'http://127.0.0.1:1';
  const list = core.createShoppingList(LIST, kitchenFiles.basis, kitchenFiles.inputs, '2');
  const created = await call(worker, env, 'POST', BASE, {headers: {...bearer('buyer'), 'If-None-Match': '*'}, body: list});
  assert.equal(created.status, 200, JSON.stringify(created.body));
  // Every request the Worker answers, without the key it was shown.
  const seen = [];
  const recording = {fetch: async (request, context) => {
    const body = await request.clone().text();
    seen.push({method: request.method, url: new URL(request.url).pathname, body: body ? JSON.parse(body) : undefined,
      headers: Object.fromEntries([...request.headers].filter(([name]) => name !== 'authorization'))});
    return worker.fetch(request, context);
  }};
  const port = await freePort();
  const server = createWorkerServer({worker: recording, env, port, origin: env.ALLOWED_ORIGIN});
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  const apiBase = `http://127.0.0.1:${port}`;
  // Async on purpose: this process is also the server, and a blocking spawn would keep every request waiting.
  const run = (args, {token = TOKENS.buyer} = {}) => new Promise(resolve => {
    const child = spawn(process.execPath, [SCRIPT, ...args, '--api-base', apiBase], {env: {PATH: process.env.PATH, CANTEENOS_TOKEN: token}});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', status => resolve({status, stdout, stderr}));
  });
  const confirms = () => seen.filter(entry => entry.method === 'POST' && entry.url === `${BASE}/reference`);
  const stored = () => JSON.parse(repo.fileText(PATH));
  const close = () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  return {repo, env, list, created, seen, apiBase, run, confirms, stored, kitchenFiles, close};
}
/** A scratch file name inside the test's own folder. */
const scratchFile = name => path.join(scratch, name);
const readbackOf = file => { const draft = JSON.parse(readFileSync(file, 'utf8')); return draft.readback; };
const fixture = (name, text) => {
  const file = path.join(FIXTURES, name);
  if (UPDATE) { mkdirSync(FIXTURES, {recursive: true}); writeFileSync(file, text); }
  return fileExists(file) ? readFileSync(file, 'utf8') : text;
};
const fileExists = file => { try { readFileSync(file, 'utf8'); return true; } catch { return false; } };
const rowOf = (template, label) => template.items.find(item => item.label === label);

test('template: the blank sheet of one saved list, as JSON and as CSV, reads only', async () => {
  const w = await opened();
  try {
    const writes = w.repo.writeCalls().length;
    const csv = await w.run(['template', '--list', LIST, '--out', scratchFile('sheet.csv')]);
    assert.equal(csv.status, 0, csv.stderr);
    const text = readFileSync(scratchFile('sheet.csv'), 'utf8');
    assert.equal(text, fixture('lunch-sheet.csv', text), 'the committed sheet is what the command writes');
    assert.deepEqual(text.split('\n')[0].split(',').map(cell => cell.replaceAll('"', '')), [...core.REFERENCE_CSV_COLUMNS]);
    const rows = text.trim().split('\n').slice(1).map(line => line.split('","').map(cell => cell.replaceAll('"', '')));
    assert.equal(rows.length, 8);
    assert.ok(rows.every(cells => cells[3] === '' && cells[4] === '' && cells[5] === 'keep'), 'the three fill columns start blank');
    const json = await w.run(['template', '--list', LIST, '--out', scratchFile('sheet.json')]);
    assert.equal(json.status, 0, json.stderr);
    const sheet = JSON.parse(readFileSync(scratchFile('sheet.json'), 'utf8'));
    assert.equal(sheet.format, 'shopping-reference-draft/1'); assert.equal(sheet.listId, LIST); assert.equal(sheet.requestId, null);
    assert.deepEqual(Object.keys(rowOf(sheet, LAMB)), ['row', 'dish', 'label', 'original', 'ingredientRef', 'snapshotRefs', 'operation', 'quantity']);
    assert.equal(rowOf(sheet, LAMB).original, '4斤'); assert.equal(rowOf(sheet, LAMB).row, 3);
    assert.equal(w.repo.writeCalls().length, writes, 'exporting writes nothing');
    assert.equal(w.seen.filter(entry => entry.method !== 'GET').length, 0, 'exporting only reads');
    assert.ok(csv.stdout.includes('不要把它交给整份清单的保存接口'));
    assert.equal(csv.stderr, '');
  } finally { await w.close(); }
});

test('the sentence of the main thread reads back one row, the rest untouched, and nothing is written before the confirm', async () => {
  const w = await opened();
  try {
    const writes = w.repo.writeCalls().length;
    const out = scratchFile('main.json');
    const r = await w.run(['preview', '--list', LIST, '--transcript', '十二月十四日午餐，古法羊腩煲的羊腩，这次参考三公斤。萝卜先不改。', '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    const text = readbackOf(out);
    assert.equal(text, fixture('readback-main.txt', text));
    assert.match(text, /12 月 14 日午餐/);
    assert.match(text, /羊腩（备注为带筋整块） · 古法羊腩煲：空白 → 本次参考 3 千克/);
    assert.match(text, /「萝卜先不改」这一项保持不改/);
    assert.match(text, /只改这 1 项，其他 7 项不动。可以确认。$/);
    const draft = JSON.parse(readFileSync(out, 'utf8'));
    assert.match(draft.requestId, /^ref-[0-9a-f-]{36}$/); assert.equal(draft.sheetUsed, null); assert.equal(draft.transcriptUsed, true);
    assert.equal(draft.preview.ready, true); assert.equal(draft.preview.changes.length, 1);
    assert.equal(w.confirms().length, 0, 'a preview never confirms'); assert.equal(w.repo.writeCalls().length, writes, 'a preview writes nothing');
    assert.equal(r.stderr, '');
  } finally { await w.close(); }
});

test('confirm sends the four fields of each ready row under the list’s lock; the same preview file is never saved twice', async () => {
  const w = await opened(), out = scratchFile('set.json');
  try {
    const before = w.stored();
    assert.equal((await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--out', out])).status, 0);
    const withoutYes = await w.run(['confirm', '--list', LIST, '--preview', out]);
    assert.equal(withoutYes.status, 2); assert.equal(w.confirms().length, 0, 'no --yes, no request');
    const draft = JSON.parse(readFileSync(out, 'utf8'));
    const saved = await w.run(['confirm', '--list', LIST, '--preview', out, '--yes']);
    assert.equal(saved.status, 0, saved.stderr);
    assert.match(saved.stdout, /已保存 1 行的本次参考量/);
    const [sent] = w.confirms();
    const lamb = before.items.find(item => item.ingredientRef === draft.preview.changes[0].ingredientRef);
    assert.deepEqual(sent.body, {listId: LIST, shoppingListVersion: '2', expectedBlobSha: w.created.body.blobSha, basis: before.basis,
      requestId: draft.requestId, previewDigest: draft.previewDigest,
      changes: [{ingredientRef: lamb.ingredientRef, snapshotRefs: lamb.snapshotRefs, operation: 'set', quantity: {value: 3, unit: 'kg'}}]});
    assert.deepEqual(Object.keys(sent.body.changes[0]), ['ingredientRef', 'snapshotRefs', 'operation', 'quantity'], 'nothing about how the amount was entered');
    assert.equal(sent.headers['if-match'], w.created.body.blobSha); assert.equal(sent.headers['idempotency-key'], draft.requestId);
    assert.equal(sent.headers.authorization, undefined, 'the key is never recorded');
    const after = w.stored(), target = after.items.find(item => item.ingredientRef === lamb.ingredientRef);
    assert.deepEqual(target.reference, {revision: 1, requestId: draft.requestId, quantity: {value: 3, unit: 'kg'}});
    assert.deepEqual(target.decision, lamb.decision);
    assert.deepEqual(after.items.filter(item => item.ingredientRef !== lamb.ingredientRef), before.items.filter(item => item.ingredientRef !== lamb.ingredientRef));
    assert.deepEqual([after.basis, after.id, after.shoppingListVersion], [before.basis, before.id, before.shoppingListVersion]);
    // The answer is lost and the same file is confirmed again: the same request, recognised, nothing written twice.
    const heads = w.repo.writeCalls().length;
    const again = await w.run(['confirm', '--list', LIST, '--preview', out, '--yes']);
    assert.equal(again.status, 0, again.stderr); assert.match(again.stdout, /之前已经保存过，没有重复写入/);
    assert.equal(w.confirms().length, 2); assert.equal(w.confirms()[1].body.requestId, draft.requestId);
    assert.equal(w.repo.writeCalls().length, heads, 'a replay writes nothing'); assert.deepEqual(w.stored(), after);
    const shown = await w.run(['show', '--list', LIST]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /羊腩（备注为带筋整块） · 古法羊腩煲：本次参考 3 千克（第 1 次写入）/); assert.match(shown.stdout, /其余 7 行没有本次参考量/);
  } finally { await w.close(); }
});

test('undo is the same road: clear by voice, read back what is saved now, confirm, and the row keeps its decision', async () => {
  const w = await opened(), set = scratchFile('s.json'), clear = scratchFile('c.json');
  try {
    await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--out', set]);
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', set, '--yes'])).status, 0);
    const read = await w.run(['preview', '--list', LIST, '--transcript', '清掉刚才羊腩的本次参考量', '--out', clear]);
    assert.equal(read.status, 0, read.stderr);
    assert.match(read.stdout, /本次参考 3 千克 → 清除/); assert.match(read.stdout, /只改这 1 项，其他 7 项不动。可以确认。/);
    assert.equal(w.confirms().length, 1, 'asking to clear is still only a preview');
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', clear, '--yes'])).status, 0);
    const sent = w.confirms()[1].body.changes[0];
    assert.deepEqual([sent.operation, 'quantity' in sent], ['clear', false]);
    const row = w.stored().items.find(item => item.ingredientRef === sent.ingredientRef);
    assert.deepEqual(row.reference, {revision: 2, requestId: w.confirms()[1].body.requestId}); assert.equal(row.decision, 'check');
    assert.match((await w.run(['show', '--list', LIST])).stdout, /已清除（第 2 次写入）/);
    // The other sentence of the dispatch clears the same way.
    const spoken = scratchFile('c2.json');
    await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考两公斤', '--out', scratchFile('s2.json')]);
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', scratchFile('s2.json'), '--yes'])).status, 0);
    const r = await w.run(['preview', '--list', LIST, '--transcript', '清除羊腩本次参考量', '--out', spoken]);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /本次参考 2 千克 → 清除/);
  } finally { await w.close(); }
});

test('a row merged across meals and spoken for one meal is opened up and held; --whole-row takes it whole only on the cook’s word', async () => {
  const w = await opened({ dinner: true }), out = scratchFile('wide.json');
  try {
    const writes = w.repo.writeCalls().length;
    const held = await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--out', out]);
    assert.equal(held.status, 3, held.stderr);
    const text = readbackOf(out), waiting = JSON.parse(readFileSync(out, 'utf8'));
    const row = waiting.preview.changes[0].row;
    assert.equal(text, fixture('readback-scope-wider.txt', text));
    assert.match(text, /这一行还用于别的餐次；参考量是整行一个数，不分摊/);
    assert.match(text, new RegExp(`这一行来自：12 月 14 日午餐 古法羊腩煲（说到的）；12 月 14 日晚餐 古法羊腩煲（没说到）`));
    assert.match(text, new RegExp(`确认作用于整行：再加 --whole-row ${row} 预览，或在录入表里把这一行填成同样的数。只改其中一餐：换一份范围更窄的已存清单再口述。`));
    assert.equal(waiting.preview.ready, false); assert.equal(waiting.wholeRow, undefined);
    assert.deepEqual(waiting.preview.changes[0].uses.map(use => [use.mealType, use.covered]), [['lunch', true], ['dinner', false]]);
    assert.equal(w.confirms().length, 0); assert.equal(w.repo.writeCalls().length, writes, 'nothing is written while the row waits');

    // A row that is not waiting for its scope is a usage error, and the words alone still fill nothing.
    const miss = await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--whole-row', String(row + 1), '--out', out]);
    assert.equal(miss.status, 2); assert.match(miss.stderr, new RegExp(`第 ${row + 1} 行不是被拦下来等确认范围的行`));
    const bare = await w.run(['preview', '--list', LIST, '--whole-row', String(row), '--out', out]);
    assert.equal(bare.status, 2); assert.match(bare.stderr, /--whole-row 要和 --transcript 一起用/);

    // The cook confirms the whole row: the heard amount becomes that row's typed amount and is judged again.
    const taken = await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--whole-row', String(row), '--out', out]);
    assert.equal(taken.status, 0, taken.stderr);
    const draft = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(draft.preview.ready, true);
    assert.deepEqual(draft.preview.changes.map(change => [change.origin, change.operation, change.quantity, change.uses]), [['manual', 'set', { value: 3, unit: 'kg' }, undefined]]);
    assert.deepEqual([draft.wholeRow.row, draft.wholeRow.uses.map(use => [use.mealType, use.covered])], [row, [['lunch', true], ['dinner', false]]]);
    assert.match(draft.readback, new RegExp(`\\n第 ${row} 行 ${LAMB}已确认采用整行：12 月 14 日午餐 古法羊腩煲（说到的）；12 月 14 日晚餐 古法羊腩煲（没说到）。参考量不分摊。$`));
    assert.match(draft.readback, /^清单 \S+ · 12 月 14 日午餐、12 月 14 日晚餐 · 基于已保存的 /,'the scope is read in kitchen order');
    assert.equal(w.repo.writeCalls().length, writes, 'confirming the scope is still only a preview');
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', out, '--yes'])).status, 0);
    const lambRow = w.list.items.find(item => item.ingredientRef === draft.wholeRow.ingredientRef);
    assert.deepEqual(w.confirms()[0].body.changes, [{ ingredientRef: lambRow.ingredientRef, snapshotRefs: lambRow.snapshotRefs, operation: 'set', quantity: { value: 3, unit: 'kg' } }]);
    assert.deepEqual(w.stored().items.find(item => item.ingredientRef === lambRow.ingredientRef).reference.quantity, { value: 3, unit: 'kg' });

    // Both meals named: the row is taken as it stands, with no question.
    const both = await w.run(['preview', '--list', LIST, '--transcript', '这次午餐和晚餐羊腩参考四公斤', '--out', out]);
    assert.equal(both.status, 0, both.stderr);
    assert.doesNotMatch(readbackOf(out), /这一行来自/); assert.equal(JSON.parse(readFileSync(out, 'utf8')).wholeRow, undefined);

    // Clearing is held to the same rule: "lunch only" would also take away what dinner stands for.
    const clearHeld = await w.run(['preview', '--list', LIST, '--transcript', '清除午餐羊腩本次参考量', '--out', out]);
    assert.equal(clearHeld.status, 3);
    assert.match(readbackOf(out), new RegExp(`确认清除整行：再加 --whole-row ${row} 预览，或在录入表里把这一行填成 clear。`));
    const cleared = await w.run(['preview', '--list', LIST, '--transcript', '清除午餐羊腩本次参考量', '--whole-row', String(row), '--out', out]);
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.match(readbackOf(out), new RegExp(`第 ${row} 行 ${LAMB}已确认清除整行：`));
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', out, '--yes'])).status, 0);
    const reference = w.stored().items.find(item => item.ingredientRef === lambRow.ingredientRef).reference;
    assert.deepEqual([reference.revision, 'quantity' in reference], [2, false]);
    assert.equal(w.confirms().length, 2, 'each confirmation is one write');
  } finally { await w.close(); }
});

test('what is said but is not a reference is answered in words and never written', async () => {
  const w = await opened();
  try {
    const writes = w.repo.writeCalls().length;
    const preview = async (text, name) => { const out = scratchFile(name); const r = await w.run(['preview', '--list', LIST, '--transcript', text, '--out', out]); return {r, out, text: r.status === 0 || r.status === 3 ? readbackOf(out) : r.stdout + r.stderr}; };
    const unit = await preview('羊腩 3', 'unit.json');
    assert.equal(unit.r.status, 3); assert.equal(unit.text, fixture('readback-missing-unit.txt', unit.text));
    assert.match(unit.text, /本次参考 3 —— 缺单位/); assert.doesNotMatch(unit.text, /公斤|千克/);
    const refused = await w.run(['confirm', '--list', LIST, '--preview', unit.out, '--yes']);
    assert.equal(refused.status, 3); assert.match(refused.stderr, /还有 1 行没有补齐，不提交/);
    const ginger = await preview('姜来两块', 'ginger.json');
    assert.equal(ginger.r.status, 3); assert.equal(ginger.text, fixture('readback-ginger.txt', ginger.text));
    assert.match(ginger.text, /同名 2 行：古法羊腩煲、土豆咖喱鸡/); assert.match(ginger.text, /这个单位要换算/); assert.doesNotMatch(ginger.text, /克/);
    for (const [words, expected] of [['每份净料 80 克', '每份净料是菜谱用量'], ['片子里是 5 斤', '原方用量没有被改动']]) {
      const heard = await preview(words, 'note.json');
      assert.equal(heard.r.status, 3, words); assert.ok(heard.text.includes(expected), `${words}: ${heard.text}`); assert.match(heard.text, /没有要保存的改动/);
    }
    // A name the list does not have is read back whole, first character included: "麻" opens 麻烦 and "上" opens 上面, and neither is taken off a name.
    for (const name of ['麻油', '上海青']) {
      const unknown = await preview(`${name}参考三公斤`, 'unknown.json');
      assert.equal(unknown.r.status, 3, name); assert.match(unknown.text, new RegExp(`^\\s*${name}：本次参考 3 千克 —— 清单里没有这一项$`, 'm')); assert.doesNotMatch(unknown.text, /\n\s*(油|海青)：/);
    }
    // The words of a request before a row the list has still go with the request.
    const polite = await preview('麻烦给萝卜参考三公斤', 'polite.json');
    assert.equal(polite.r.status, 0, polite.r.stderr); assert.match(polite.text, /^\s*第 4 行 萝卜 · 古法羊腩煲：空白 → 本次参考 3 千克$/m);
    const bare = await preview('给我来三公斤', 'bare.json');
    assert.equal(bare.r.status, 3); assert.match(bare.text, /没有说要改哪一行/); assert.doesNotMatch(bare.text, /\n\s*[给来]+：/);
    // Sol's fourth review: the kitchen's word for 冬菇 is 香菇, and "香菇粉" is a name the list does not have, never that
    // row; a refusal with a breath in it keeps the row; and a negation with something else between it and the change waits.
    const powder = await preview('香菇粉参考三公斤', 'powder.json');
    assert.equal(powder.r.status, 3, powder.r.stderr); assert.match(powder.text, /^\s*香菇粉：本次参考 3 千克 —— 清单里没有这一项$/m);
    const kept = await preview('羊腩先别 清除', 'kept.json');
    assert.equal(kept.r.status, 3); assert.match(kept.text, /这一项保持不改/); assert.match(kept.text, /没有要保存的改动/);
    const unclear = await preview('羊腩不要改清除参考量', 'unclear.json');
    assert.equal(unclear.r.status, 3); assert.match(unclear.text, /羊腩（备注为带筋整块） · 古法羊腩煲：.{0,12} —— 这一句里既说了「不」或「别」，又说了要怎么改/);
    const cancelled = await preview('羊腩参考三公斤。这个不要改了。', 'cancel.json');
    assert.equal(cancelled.r.status, 3); assert.match(cancelled.text, /已取消未确认的修改/); assert.match(cancelled.text, /没有要保存的改动/);
    assert.equal(w.confirms().length, 0, 'none of them reached the confirm'); assert.equal(w.repo.writeCalls().length, writes);
    // Two packs is a reference and is saved; "already bought" is not a purchase status and ticks nothing.
    const packs = await preview('羊腩改成两包，已经买了', 'packs.json');
    assert.equal(packs.r.status, 0, packs.r.stderr); assert.match(packs.text, /空白 → 本次参考 2 包/); assert.match(packs.text, /没有自动打勾/);
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', packs.out, '--yes'])).status, 0);
    const row = w.stored().items.find(item => item.reference);
    assert.deepEqual(row.reference.quantity, {value: 2, unit: 'pack'}); assert.equal(row.decision, 'check');
  } finally { await w.close(); }
});

test('a filled sheet is typed by hand: the three columns travel by row identity, and a sheet that no longer matches stops', async () => {
  const w = await opened();
  try {
    const sheet = scratchFile('sheet.csv'), filled = scratchFile('filled.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', sheet])).status, 0);
    const lines = readFileSync(sheet, 'utf8').trimEnd().split('\n');
    const lambIndex = lines.findIndex((line, index) => index > 0 && line.includes(LAMB));
    // Reordered on purpose: a copied or sorted sheet keeps its identity by row key and snapshots, not by position.
    const lamb = lines[lambIndex].replace('"","","keep"', '"3","kg","set"');
    const reordered = [lines[0], lamb, ...lines.slice(1).filter((_, index) => index + 1 !== lambIndex)].join('\n') + '\n';
    // A CSV travels with the JSON original it was exported with.
    writeFileSync(filled, reordered); writeFileSync(scratchFile('filled.json'), readFileSync(scratchFile('sheet.json')));
    const out = scratchFile('typed.json');
    const r = await w.run(['preview', '--list', LIST, '--sheet', filled, '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /羊腩（备注为带筋整块） · 古法羊腩煲：空白 → 本次参考 3 千克/);
    const draft = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(draft.sheetUsed, filled); assert.equal(draft.transcriptUsed, false); assert.equal(draft.preview.changes[0].origin, 'manual');
    const sent = await w.run(['confirm', '--list', LIST, '--preview', out, '--yes']);
    assert.equal(sent.status, 0, sent.stderr);
    assert.deepEqual(w.confirms()[0].body.changes[0], {ingredientRef: draft.preview.changes[0].ingredientRef, snapshotRefs: draft.preview.changes[0].snapshotRefs, operation: 'set', quantity: {value: 3, unit: 'kg'}});
    assert.deepEqual(w.stored().items.find(item => item.reference).reference.quantity, {value: 3, unit: 'kg'});
    // A sheet with a row the list does not have, or with one missing, is refused here and nothing is sent.
    // It is cut from the list as it is saved now: the sheet of before the confirm is an expired one now, and stops as that.
    // Comparing needs the sheet the service cuts now, so one read is made; what matters is that nothing is judged or written.
    const sentBefore = w.seen.filter(entry => entry.method === 'POST').length, writes = w.repo.writeCalls().length;
    const now = scratchFile('now.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', now])).status, 0);
    const current = readFileSync(now, 'utf8').trimEnd().split('\n');
    writeFileSync(scratchFile('filled.json'), readFileSync(scratchFile('now.json')));
    const stray = current.map((line, index) => index === lambIndex ? line.replace(line.split('","')[7], 'kbri-not-in-this-list') : line).join('\n') + '\n';
    writeFileSync(filled, stray);
    const r1 = await w.run(['preview', '--list', LIST, '--sheet', filled, '--out', scratchFile('x.json')]);
    assert.equal(r1.status, 4); assert.match(r1.stderr, /CSV 和它的 JSON 原件对不上，不是同一次导出/); assert.equal(w.seen.filter(entry => entry.method === 'POST').length, sentBefore, 'a sheet that does not match is not judged');
    const dropped = [current[0], ...current.slice(1).filter((_, index) => index + 1 !== lambIndex)].join('\n') + '\n';
    writeFileSync(filled, dropped);
    assert.equal((await w.run(['preview', '--list', LIST, '--sheet', filled, '--out', scratchFile('x.json')])).status, 4);
    assert.equal(w.seen.filter(entry => entry.method === 'POST').length, sentBefore);
    assert.equal(w.repo.writeCalls().length, writes, 'nothing was written');
    // The JSON sheet takes the same road. Its read-me columns are ignored: what is shown comes from the saved list.
    const blank = scratchFile('blank.json');
    assert.equal((await w.run(['template', '--list', LIST, '--out', blank])).status, 0);
    const sheetJson = JSON.parse(readFileSync(blank, 'utf8'));
    const at = lambIndex - 1;
    sheetJson.items[at] = {...sheetJson.items[at], operation: 'clear', label: '伪造的名字', original: '999斤'};
    writeFileSync(blank, JSON.stringify(sheetJson));
    const viaJson = await w.run(['preview', '--list', LIST, '--sheet', blank, '--out', scratchFile('j.json')]);
    assert.equal(viaJson.status, 0, viaJson.stderr);
    assert.match(viaJson.stdout, /羊腩（备注为带筋整块） · 古法羊腩煲：本次参考 3 千克 → 清除/); assert.doesNotMatch(viaJson.stdout, /伪造|999/);
    assert.equal(JSON.parse(readFileSync(scratchFile('j.json'), 'utf8')).preview.changes[0].origin, 'manual');
  } finally { await w.close(); }
});

test('a filled sheet is judged only against the list it was cut from: once the list was saved in between, the sheet stops, says what was typed, and nothing is judged', async () => {
  const w = await opened();
  try {
    const csv = scratchFile('cut.csv'), json = scratchFile('cut-sheet.json');
    assert.equal((await w.run(['template', '--list', LIST, '--out', csv])).status, 0);
    assert.equal((await w.run(['template', '--list', LIST, '--out', json])).status, 0);
    // The same basis, another operator: 4 kg is confirmed while these two sheets lie half filled.
    const spoken = scratchFile('spoken.json');
    const heard = await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考四公斤', '--out', spoken]);
    assert.equal(heard.status, 0, heard.stderr);
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', spoken, '--yes'])).status, 0);
    const lines = readFileSync(csv, 'utf8').trimEnd().split('\n');
    const lambIndex = lines.findIndex((line, index) => index > 0 && line.includes(LAMB));
    writeFileSync(csv, lines.map((line, index) => index === lambIndex ? line.replace('"","","keep"', '"3","kg","set"') : line).join('\n') + '\n');
    const sheet = JSON.parse(readFileSync(json, 'utf8')), at = sheet.items.findIndex(item => item.label === LAMB);
    sheet.items[at] = {...sheet.items[at], operation: 'set', quantity: {value: 3, unit: 'kg'}};
    writeFileSync(json, JSON.stringify(sheet));
    const judged = w.seen.filter(entry => entry.method === 'POST').length;
    for (const file of [csv, json]) {
      const r = await w.run(['preview', '--list', LIST, '--sheet', file, '--out', scratchFile('x.json')]);
      assert.equal(r.status, 4, r.stdout);
      assert.match(r.stderr, /录入表导出后清单保存过：导出时基于已保存的 [0-9a-f]{12}，现在是 [0-9a-f]{12}。/);
      assert.match(r.stderr, /羊腩（备注为带筋整块）[^。\n]*本次参考 3 千克/, 'what the cook typed is named, to fill it into the new sheet');
      assert.match(r.stderr, /重新导出/);
    }
    assert.equal(w.seen.filter(entry => entry.method === 'POST').length, judged, 'an expired sheet is not judged, so nothing offers 4 → 3');
    // A sheet cut from the list as it is saved now is judged, and reads back the 4 kg that is saved.
    const fresh = scratchFile('fresh-sheet.json');
    assert.equal((await w.run(['template', '--list', LIST, '--out', fresh])).status, 0);
    const cut = JSON.parse(readFileSync(fresh, 'utf8')), row = cut.items.findIndex(item => item.label === LAMB);
    cut.items[row] = {...cut.items[row], operation: 'set', quantity: {value: 3, unit: 'kg'}};
    writeFileSync(fresh, JSON.stringify(cut));
    const now = await w.run(['preview', '--list', LIST, '--sheet', fresh, '--out', scratchFile('y.json')]);
    assert.equal(now.status, 0, now.stderr);
    assert.match(now.stdout, /本次参考 4 千克 → 本次参考 3 千克/);
  } finally { await w.close(); }
});

test('exporting checks both outputs before it writes one: a filled CSV is never replaced by a blank sheet, whatever lies beside it', async () => {
  const w = await opened();
  try {
    const typed = '原单序号,菜谱,食材,本次参考数值,单位,操作,原方（只读）,清单行标识（只读）,快照（只读）\n1,"a","b","3","kg","set","c","kbi-1","s"\n';
    // A JSON that is not this list's original beside the output name: nothing is written, not even the new CSV.
    const csv = scratchFile('mine.csv'), twin = scratchFile('mine.json');
    writeFileSync(twin, '{"someone":"else"}');
    const foreign = await w.run(['template', '--list', LIST, '--out', csv]);
    assert.equal(foreign.status, 4); assert.match(foreign.stderr, /同名文件 .*不是这份清单的录入表原件/);
    assert.throws(() => readFileSync(csv, 'utf8'), /ENOENT/, 'the CSV is not written when its twin stops the export');
    assert.deepEqual(JSON.parse(readFileSync(twin, 'utf8')), {someone: 'else'});
    // A filled CSV under that name: it is left as it was, whoever owns the JSON beside it.
    writeFileSync(csv, typed);
    const filledBoth = await w.run(['template', '--list', LIST, '--out', csv]);
    assert.equal(filledBoth.status, 4);
    assert.equal(readFileSync(csv, 'utf8'), typed, 'the filled CSV is as it was'); assert.deepEqual(JSON.parse(readFileSync(twin, 'utf8')), {someone: 'else'});
    // The same when the JSON beside it is this list's original: the typed rows are not replaced either.
    const first = scratchFile('first.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', first])).status, 0);
    writeFileSync(csv, typed); writeFileSync(twin, readFileSync(scratchFile('first.json')));
    const again = await w.run(['template', '--list', LIST, '--out', csv]);
    assert.equal(again.status, 4); assert.match(again.stderr, /同名文件 .* 已经填过/);
    assert.equal(readFileSync(csv, 'utf8'), typed);
    // A JSON sheet that was typed into is not replaced either.
    const typedJson = scratchFile('export-typed.json'), blank = scratchFile('export-blank.json');
    assert.equal((await w.run(['template', '--list', LIST, '--out', blank])).status, 0);
    const sheet = JSON.parse(readFileSync(blank, 'utf8'));
    sheet.items[sheet.items.findIndex(item => item.label === LAMB)].operation = 'clear';
    const filled = `${JSON.stringify(sheet)}\n`;
    writeFileSync(typedJson, filled);
    assert.equal((await w.run(['template', '--list', LIST, '--out', typedJson])).status, 4);
    assert.equal(readFileSync(typedJson, 'utf8'), filled);
    // An empty sheet under the name is exported over, as before.
    assert.equal((await w.run(['template', '--list', LIST, '--out', blank])).status, 0);
  } finally { await w.close(); }
});

test('a stale lock, an edited preview and a reused request number each stop with the difference said, and nothing is written', async () => {
  const w = await opened();
  try {
    const out = scratchFile('a.json');
    assert.equal((await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--out', out])).status, 0);
    const draft = JSON.parse(readFileSync(out, 'utf8'));
    // Someone else saves a decision first: the lock the sheet was cut from no longer matches.
    const changed = core.applyShoppingDecision(w.stored(), w.stored().items[0].ingredientRef, 'buy');
    const other = await call(worker, w.env, 'POST', BASE, {headers: {...bearer('chef'), 'If-Match': w.created.body.blobSha}, body: changed});
    assert.equal(other.status, 200, JSON.stringify(other.body));
    const stale = await w.run(['confirm', '--list', LIST, '--preview', out, '--yes']);
    assert.equal(stale.status, 4); assert.match(stale.stderr, /服务拒绝（409/);
    assert.equal(w.stored().items.some(item => item.reference), false, 'a taken lock writes nothing');
    // The preview file is edited after the fact: its rows no longer match the digest the service judged.
    const fresh = scratchFile('b.json');
    assert.equal((await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--out', fresh])).status, 0);
    const b = JSON.parse(readFileSync(fresh, 'utf8'));
    const edited = structuredClone(b); edited.preview.changes[0].quantity = {value: 4, unit: 'kg'};
    writeFileSync(fresh, JSON.stringify(edited));
    const forged = await w.run(['confirm', '--list', LIST, '--preview', fresh, '--yes']);
    assert.equal(forged.status, 4); assert.match(forged.stderr, /确认的行和预览不一致/);
    assert.equal(w.stored().items.some(item => item.reference), false);
    // The same request number with another value than it already saved: refused as a mismatch, not saved twice.
    assert.equal((await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考三公斤', '--out', out])).status, 0);
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', out, '--yes'])).status, 0);
    const four = scratchFile('four.json');
    assert.equal((await w.run(['preview', '--list', LIST, '--transcript', '这次午餐羊腩参考四公斤', '--out', four])).status, 0);
    const reused = JSON.parse(readFileSync(four, 'utf8')); reused.requestId = JSON.parse(readFileSync(out, 'utf8')).requestId;
    writeFileSync(four, JSON.stringify(reused));
    const mismatch = await w.run(['confirm', '--list', LIST, '--preview', four, '--yes']);
    assert.equal(mismatch.status, 4); assert.match(mismatch.stderr, /这个请求编号保存过别的内容/);
    assert.deepEqual(w.stored().items.find(item => item.reference).reference.quantity, {value: 3, unit: 'kg'});
  } finally { await w.close(); }
});

test('no key, a wrong key or an unknown list stop before anything is asked; the key never appears in any output', async () => {
  const w = await opened();
  try {
    const none = await w.run(['show', '--list', LIST], {token: ''});
    assert.equal(none.status, 2); assert.match(none.stderr, /没有钥匙/); assert.equal(w.seen.length, 0);
    const wrong = await w.run(['show', '--list', LIST], {token: `not-a-key-${'x'.repeat(40)}`});
    assert.equal(wrong.status, 4); assert.match(wrong.stderr, /401/); assert.equal(`${wrong.stdout}${wrong.stderr}`.includes('not-a-key'), false);
    const missing = await w.run(['show', '--list', 'shop-no-such-list']);
    assert.equal(missing.status, 4); assert.match(missing.stderr, /没找到这份清单/);
    const ok = await w.run(['show', '--list', LIST]);
    assert.equal(ok.status, 0);
    for (const output of [ok, wrong, missing]) assert.equal(`${output.stdout}${output.stderr}`.includes(TOKENS.buyer), false, 'the key is never echoed');
    assert.equal(`${ok.stdout}${ok.stderr}`.includes(w.apiBase), false, 'the service address is not echoed either');
    const usage = await w.run(['preview', '--list', LIST]);
    assert.equal(usage.status, 2); assert.match(usage.stderr, /缺少 --out/);
  } finally { await w.close(); }
});

test('the readback names the scope and counts the untouched rows, for a list of any size', () => {
  const change = {ingredientRef: 'kbri-a', status: 'ready', operation: 'set', quantity: {value: 3, unit: 'kg'}, before: null, row: 4, dish: '古法羊腩煲', label: '羊腩', reasons: []};
  const preview = {listId: LIST, expectedBlobSha: 'f'.repeat(40), basis: {selection: SELECTION}, changes: [change], notes: []};
  assert.match(readback(preview, 46), /只改这 1 项，其他 45 项不动。可以确认。$/);
  assert.match(readback(preview, 7), /12 月 14 日午餐/);
  const wide = {...preview, basis: {selection: [...SELECTION, ...SELECTION, ...SELECTION, ...SELECTION]}};
  assert.match(readback(wide, 46), /12 月 14 日午餐、12 月 14 日午餐、12 月 14 日午餐等 4 餐/);
  assert.throws(() => parseArgs(['confirm', '--list', LIST]), /缺少 --preview/);
  assert.throws(() => parseArgs(['template', '--list', LIST, '--out']), /后面要有内容/);
  assert.throws(() => confirmRows({format: 'shopping-reference-confirm-draft/1', listId: LIST, requestId: 'ref-00000001', previewDigest: 'f'.repeat(64), preview: {listId: LIST, ready: false, changes: [{status: 'needs-input', label: '羊腩', reasons: ['missing-unit'], row: 4}]}}), /还有 1 行没有补齐/);
});

test('a sheet is tied to the scope it was cut from: once the list is saved on another basis, the old sheet stops and nothing is judged', async () => {
  const w = await opened({dinner: true});
  try {
    const {basis, inputs} = w.kitchenFiles, onlyLunch = {...basis, selection: basis.selection.filter(slot => slot.mealType === 'lunch')};
    // The list is saved again on another basis through its own write, the way the page saves a scope.
    const saveOn = async scope => {
      const now = await call(worker, w.env, 'GET', `${BASE}/reference-template`, {headers: bearer('buyer')});
      const answer = await call(worker, w.env, 'POST', BASE, {headers: {...bearer('buyer'), 'If-Match': now.body.template.expectedBlobSha}, body: core.createShoppingList(LIST, scope, inputs, '2')});
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
    };
    await saveOn(onlyLunch);
    const json = scratchFile('scope.json'), csv = scratchFile('scope.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', json])).status, 0);
    assert.equal((await w.run(['template', '--list', LIST, '--out', csv])).status, 0);
    const blank = JSON.parse(readFileSync(json, 'utf8')), at = blank.items.findIndex(item => item.label.includes(LAMB));
    writeFileSync(json, JSON.stringify({...blank, items: blank.items.map((item, index) => index === at ? {...item, operation: 'set', quantity: {value: 3, unit: 'kg'}} : item)}));
    const lines = readFileSync(csv, 'utf8').trimEnd().split('\n'), lambIndex = lines.findIndex((line, index) => index > 0 && line.includes(LAMB));
    writeFileSync(csv, lines.map((line, index) => index === lambIndex ? line.replace('"","","keep"', '"3","kg","set"') : line).join('\n') + '\n');
    // The same dish is planned again as that day's dinner: the list is saved on both meals.
    await saveOn(basis);
    const judged = w.seen.filter(entry => entry.method === 'POST').length;
    for (const [file, kind] of [[json, 'JSON'], [csv, 'CSV']]) {
      const r = await w.run(['preview', '--list', LIST, '--sheet', file, '--out', scratchFile('x.json')]);
      assert.equal(r.status, 4, `${kind} sheet cut from the lunch-only list: ${r.stdout}`);
      assert.match(r.stderr, /清单的范围变了/);
    }
    assert.equal(w.seen.filter(entry => entry.method === 'POST').length, judged, 'nothing is judged, so nothing is written');
    // A CSV travels with the JSON original it was exported with: the list, the scope and the saved state are in that file.
    const nowCsv = scratchFile('scope-now.csv'), twin = scratchFile('scope-now.json');
    assert.equal((await w.run(['template', '--list', LIST, '--out', nowCsv])).status, 0);
    assert.ok(fileExists(twin), 'exporting a CSV also writes its JSON original');
    const nowLines = readFileSync(nowCsv, 'utf8').trimEnd().split('\n'), row = nowLines.findIndex((line, index) => index > 0 && line.includes(LAMB));
    writeFileSync(nowCsv, nowLines.map((line, index) => index === row ? line.replace('"","","keep"', '"3","kg","set"') : line).join('\n') + '\n');
    assert.equal((await w.run(['preview', '--list', LIST, '--sheet', nowCsv, '--out', scratchFile('now.json')])).status, 0, 'a sheet cut from the scope saved now goes through');
    unlinkSync(twin);
    const alone = await w.run(['preview', '--list', LIST, '--sheet', nowCsv, '--out', scratchFile('x.json')]);
    assert.equal(alone.status, 4); assert.match(alone.stderr, /JSON 原件/);
  } finally { await w.close(); }
});

test('a shared name is chosen with --row, and the row chosen is still held to the meal the words named', async () => {
  const w = await opened({ dinner: true }), out = scratchFile('pick.json');
  try {
    const writes = w.repo.writeCalls().length;
    const ask = async (args) => { const r = await w.run(['preview', '--list', LIST, '--transcript', '晚餐姜来两个', ...args, '--out', out]); return { r, draft: r.status === 3 || r.status === 0 ? JSON.parse(readFileSync(out, 'utf8')) : null }; };
    const asking = await ask([]);
    assert.equal(asking.r.status, 3, asking.r.stderr);
    assert.match(readbackOf(out), /同名 2 行：古法羊腩煲、土豆咖喱鸡/);
    const candidates = asking.draft.preview.changes[0].candidates;
    const [wide, oneMeal] = ['古法羊腩煲', '土豆咖喱鸡'].map(dish => candidates.find(row => row.dish === dish).row);
    // The row that stands for two meals is held to the dinner that was named, as if the words had named it outright.
    const held = await ask(['--row', String(wide)]);
    assert.equal(held.r.status, 3, held.r.stderr);
    assert.deepEqual([held.draft.preview.ready, held.draft.preview.changes.length, held.draft.preview.changes[0].reasons, held.draft.preview.changes[0].uses.map(use => [use.mealType, use.covered])],
      [false, 1, ['row-scope-wider'], [['lunch', false], ['dinner', true]]]);
    assert.match(readbackOf(out), new RegExp(`这一行来自：12 月 14 日午餐 古法羊腩煲（没说到）；12 月 14 日晚餐 古法羊腩煲（说到的）`));
    // The row of one meal only is asked about, as its own clause would be; the whole row is taken only on the cook's word.
    const other = await ask(['--row', String(oneMeal)]);
    assert.deepEqual([other.r.status, other.draft.preview.changes[0].reasons], [3, ['scope-mismatch']]);
    const whole = await ask(['--row', String(wide), '--whole-row', String(wide)]);
    assert.equal(whole.r.status, 0, whole.r.stderr);
    assert.equal(whole.draft.preview.changes[0].quantity.value, 2);
    // A pick that is not one of the offered rows, or one without the words, is a usage error and changes nothing.
    const miss = await ask(['--row', String([wide, oneMeal].includes(1) ? 2 : 1)]);
    assert.equal(miss.r.status, 2); assert.match(miss.r.stderr, /不是等选择的同名行/);
    const bare = await w.run(['preview', '--list', LIST, '--row', String(wide), '--out', out]);
    assert.equal(bare.status, 2); assert.match(bare.stderr + bare.stdout, /--row 要和 --transcript 一起用|原话|录入表/);
    assert.equal(w.confirms().length, 0); assert.equal(w.repo.writeCalls().length, writes, 'a choice writes nothing');
  } finally { await w.close(); }
});

const sourceOf = template => 'ref1-' + createHash('sha256').update(core.referenceTemplateSourceText(template), 'utf8').digest('hex');
const csvText = rows => rows.map(cells => cells.map(x => `"${String(x).replaceAll('"', '""')}"`).join(',')).join('\n') + '\n';
const jsonText = value => `${JSON.stringify(value, null, 2)}\n`;
const typeLamb = text => text.split('\n').map(line => line.includes(LAMB) ? line.replace('"","","keep"', '"3","kg","set"') : line).join('\n');
const asDinner = original => ({...original, basis: {...original.basis, selection: [...original.basis.selection, {menuPlanRef: 'menu-week-fixture', date: '2026-12-14', mealType: 'dinner'}]}});

test('a CSV is paired with its JSON original before anything is judged: two sheets of one list with the very same rows are told apart by the last column', async () => {
  const w = await opened();
  try {
    const lunch = scratchFile('lunch.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', lunch])).status, 0);
    const lunchCsv = readFileSync(lunch, 'utf8'), lunchJson = readFileSync(scratchFile('lunch.json'), 'utf8'), cut = JSON.parse(lunchJson);
    // The same list cut as a lunch-and-dinner list: the same rows and snapshots, another scope. The two sheets differ in the last column only.
    const dinner = asDinner(cut), dinnerCsv = core.referenceTemplateCsv(dinner, sourceOf(dinner)), other = {...cut, expectedBlobSha: 'f'.repeat(40)};
    const withoutSource = text => text.replace(/,"ref1-[0-9a-f]{64}"\n/g, '\n');
    assert.equal(withoutSource(dinnerCsv), withoutSource(lunchCsv), 'rows alone cannot tell the two sheets apart');
    assert.equal(new Set([sourceOf(cut), sourceOf(dinner), sourceOf(other)]).size, 3);
    const pair = async (csv, json, name) => {
      const sheet = scratchFile(`${name}.csv`), twin = scratchFile(`${name}.json`), out = scratchFile(`${name}-preview.json`);
      writeFileSync(sheet, csv); writeFileSync(twin, json);
      const posts = w.seen.filter(entry => entry.method === 'POST').length, writes = w.repo.writeCalls().length;
      const r = await w.run(['preview', '--list', LIST, '--sheet', sheet, '--out', out]);
      assert.deepEqual([readFileSync(sheet, 'utf8'), readFileSync(twin, 'utf8')], [csv, json], 'both files are left as they were, what was typed included');
      assert.equal(w.seen.filter(entry => entry.method === 'POST').length, posts, 'nothing is judged'); assert.equal(w.repo.writeCalls().length, writes, 'nothing is written');
      assert.throws(() => readFileSync(out, 'utf8'), /ENOENT/, 'no confirmable draft is left behind');
      return r;
    };
    // Each sheet beside the other's original, both ways round; and beside an original of the same scope under another blob.
    for (const [name, csv, json] of [['swapped', typeLamb(lunchCsv), jsonText(dinner)], ['reverse', typeLamb(dinnerCsv), lunchJson], ['other-blob', typeLamb(lunchCsv), jsonText(other)]]) {
      const r = await pair(csv, json, name);
      assert.equal(r.status, 4, r.stdout);
      assert.match(r.stderr, /CSV 和它的 JSON 原件对不上，不是同一次导出：第 1 行（冬菇（厨师称香菇））的导出来源和旁边的 JSON 原件不是同一份清单版本/, name);
      assert.match(r.stderr, /请保留填过的文件：给新表换个文件名，按当前清单重新导出一对文件，核对后再填/, name);
    }
    // The same typed sheet beside its own original is judged: the pairing alone is what stopped the three above.
    const own = scratchFile('own.csv');
    writeFileSync(own, typeLamb(lunchCsv)); writeFileSync(scratchFile('own.json'), lunchJson);
    const judged = await w.run(['preview', '--list', LIST, '--sheet', own, '--out', scratchFile('own-preview.json')]);
    assert.equal(judged.status, 0, judged.stderr); assert.match(judged.stdout, /空白 → 本次参考 3 千克/);
  } finally { await w.close(); }
});

test('a damaged sheet stops whole and is kept: an old nine-column sheet, a missing or altered source, one row of another version mixed in, a missing or duplicated row', async () => {
  const w = await opened();
  try {
    const whole = scratchFile('whole.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', whole])).status, 0);
    const rows = core.referenceCsvRows(readFileSync(whole, 'utf8')), original = readFileSync(scratchFile('whole.json'), 'utf8'), idle = 1;
    const lamb = rows.findIndex(cells => cells[2] === LAMB);
    rows[lamb][3] = '3'; rows[lamb][4] = 'kg'; rows[lamb][5] = 'set';
    const other = sourceOf(asDinner(JSON.parse(original))), digit = rows[1][9].slice(0, -1) + (rows[1][9].endsWith('0') ? '1' : '0');
    const withIdle = change => { const table = structuredClone(rows); change(table); return table; };
    const cases = [
      ['nine-columns', structuredClone(rows).map(cells => cells.slice(0, 9)), /九列的旧录入表/],
      ['no-source', withIdle(table => { table[idle][9] = ''; }), /第 1 行（冬菇（厨师称香菇））没有导出来源/],
      ['one-digit', structuredClone(rows).map((cells, index) => index === 0 ? cells : [...cells.slice(0, 9), digit]), /不是同一份清单版本/],
      ['one-row-of-another-version', withIdle(table => { table[idle][9] = other; }), /第 1 行（冬菇（厨师称香菇））的导出来源和旁边的 JSON 原件不是同一份清单版本/],
      ['missing-row', rows.filter((_, index) => index !== idle), /原件的第 1 行在录入表里缺失/],
      ['twice', [...rows, rows[idle]], /第 1 行在录入表里出现了两次/],
    ];
    for (const [name, table, pattern] of cases) {
      const sheet = scratchFile(`${name}.csv`), twin = scratchFile(`${name}.json`), out = scratchFile(`${name}-preview.json`), text = csvText(table);
      writeFileSync(sheet, text); writeFileSync(twin, original);
      const posts = w.seen.filter(entry => entry.method === 'POST').length, writes = w.repo.writeCalls().length;
      const r = await w.run(['preview', '--list', LIST, '--sheet', sheet, '--out', out]);
      assert.equal(r.status, 4, `${name}: ${r.stdout}`);
      assert.match(r.stderr, pattern, name); assert.match(r.stderr, /CSV 和它的 JSON 原件对不上，不是同一次导出/, name);
      assert.equal(readFileSync(sheet, 'utf8'), text, `${name}: the sheet is kept as filled`); assert.equal(readFileSync(twin, 'utf8'), original, `${name}: the original is kept`);
      assert.equal(w.seen.filter(entry => entry.method === 'POST').length, posts, `${name}: nothing is judged`); assert.equal(w.repo.writeCalls().length, writes, `${name}: nothing is written`);
      assert.throws(() => readFileSync(out, 'utf8'), /ENOENT/, `${name}: no confirmable draft is left behind`);
    }
  } finally { await w.close(); }
});

test('a sheet of the saved version pairs again: whole rows may be re-sorted and carry a BOM, quotes or line breaks in the reading columns; only the fill columns are judged', async () => {
  const w = await opened();
  try {
    const first = scratchFile('first.csv'), again = scratchFile('again.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', first])).status, 0);
    assert.equal((await w.run(['template', '--list', LIST, '--out', again])).status, 0);
    assert.equal(readFileSync(again, 'utf8'), readFileSync(first, 'utf8'), 'one saved version always gives the same sheet');
    assert.equal(readFileSync(scratchFile('again.json'), 'utf8'), readFileSync(scratchFile('first.json'), 'utf8'));
    const rows = core.referenceCsvRows(readFileSync(first, 'utf8')), lamb = rows.findIndex(cells => cells[2] === LAMB);
    rows[lamb][3] = '2500'; rows[lamb][4] = 'g'; rows[lamb][5] = 'set';
    // Reading columns are the spreadsheet's business: a quote and a line break in them change nothing.
    rows[lamb][1] = '古法羊腩煲（"改"过的阅读列）'; rows[lamb][2] = `${LAMB}\n第二行`; rows[lamb][6] = '4斤\n（约）';
    const sorted = scratchFile('sorted.csv'), text = '\uFEFF' + csvText([rows[0], ...rows.slice(1).reverse()]);
    writeFileSync(sorted, text); writeFileSync(scratchFile('sorted.json'), readFileSync(scratchFile('first.json')));
    const out = scratchFile('sorted-preview.json'), r = await w.run(['preview', '--list', LIST, '--sheet', sorted, '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /羊腩（备注为带筋整块） · 古法羊腩煲：空白 → 本次参考/);
    assert.doesNotMatch(r.stdout, /过的阅读列|第二行|（约）/, 'what is shown comes from the saved list, never from a reading column');
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', out, '--yes'])).status, 0);
    assert.deepEqual(w.stored().items.find(item => item.reference).reference.quantity, {value: 2500, unit: 'g'});
  } finally { await w.close(); }
});

test('exporting never replaces a sheet someone has begun, not even one filled cell of the three fill columns; the pair is left as it was', async () => {
  const w = await opened();
  try {
    const csv = scratchFile('begun.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', csv])).status, 0);
    const twin = scratchFile('begun.json'), before = readFileSync(twin, 'utf8'), rows = core.referenceCsvRows(readFileSync(csv, 'utf8'));
    rows[1][3] = '2500';
    const begun = csvText(rows);
    writeFileSync(csv, begun);
    const r = await w.run(['template', '--list', LIST, '--out', csv]);
    assert.equal(r.status, 4); assert.match(r.stderr, /已经填过（1 行有改动）/);
    assert.deepEqual([readFileSync(csv, 'utf8'), readFileSync(twin, 'utf8')], [begun, before], 'both files are as they were');
    // The JSON original on its own: a number typed with the row still on keep is work too.
    const sheet = JSON.parse(before);
    sheet.items[0] = {...sheet.items[0], quantity: {value: 2500, unit: 'g'}};
    const half = JSON.stringify(sheet);
    writeFileSync(twin, half);
    const guarded = await w.run(['template', '--list', LIST, '--out', twin]);
    assert.equal(guarded.status, 4); assert.match(guarded.stderr, /已经填过（1 行有改动）/); assert.equal(readFileSync(twin, 'utf8'), half);
  } finally { await w.close(); }
});

test('a filled sheet of another list under the same name is not replaced by a blank one, as the JSON output or as the JSON beside a CSV; a blank one of another list is', async () => {
  const w = await opened();
  try {
    const other = scratchFile('other.json'), OTHER = 'shop-2026-12-14-skill0002';
    assert.equal((await w.run(['template', '--list', LIST, '--out', other])).status, 0);
    const sheet = JSON.parse(readFileSync(other, 'utf8'));
    sheet.listId = OTHER;
    sheet.items[0] = {...sheet.items[0], operation: 'set', quantity: {value: 2500, unit: 'g'}};
    const filled = JSON.stringify(sheet);
    writeFileSync(other, filled);
    const r = await w.run(['template', '--list', LIST, '--out', other]);
    assert.equal(r.status, 4); assert.match(r.stderr, /另一份清单（shop-2026-12-14-skill0002）填过的录入表（1 行有改动）/);
    assert.equal(readFileSync(other, 'utf8'), filled, 'the other list’s sheet is as it was');
    // The JSON beside a CSV output is someone else's: nothing is written, the CSV neither.
    const csv = scratchFile('beside.csv'), twin = scratchFile('beside.json');
    writeFileSync(twin, filled);
    const beside = await w.run(['template', '--list', LIST, '--out', csv]);
    assert.equal(beside.status, 4); assert.equal(fileExists(csv), false); assert.equal(readFileSync(twin, 'utf8'), filled);
    // A blank sheet of another list is not work: it is replaced, as asked.
    const blankOther = scratchFile('blank-other.json');
    writeFileSync(blankOther, JSON.stringify({...sheet, items: sheet.items.map(item => ({...item, operation: 'keep', quantity: null}))}));
    assert.equal((await w.run(['template', '--list', LIST, '--out', blankOther])).status, 0);
    assert.equal(JSON.parse(readFileSync(blankOther, 'utf8')).listId, LIST);
  } finally { await w.close(); }
});

test('a row typed with a clearing and an amount beside it is neither: the contradiction reaches the judge and is refused, in a JSON sheet and in a CSV, and nothing is confirmed', async () => {
  const w = await opened();
  try {
    // A reference is saved first, so that a clearing of this row would be a change that could be confirmed.
    const first = scratchFile('set.json');
    const spoken = await w.run(['preview', '--list', LIST, '--transcript', '羊腩参考三公斤', '--out', first]);
    assert.equal(spoken.status, 0, spoken.stderr);
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', first, '--yes'])).status, 0);
    const writes = w.repo.writeCalls().length, posts = w.confirms().length;
    const kept = /第 3 行 羊腩（备注为带筋整块） · 古法羊腩煲：清除 —— 清除旁边还留着数值或单位/;
    // JSON: the amount typed beside the clearing is not dropped on the way to the service.
    const blank = scratchFile('both.json');
    assert.equal((await w.run(['template', '--list', LIST, '--out', blank])).status, 0);
    const sheet = JSON.parse(readFileSync(blank, 'utf8')), at = sheet.items.findIndex(item => item.label === LAMB);
    sheet.items[at] = {...sheet.items[at], operation: 'clear', quantity: {value: 3, unit: 'kg'}};
    writeFileSync(blank, JSON.stringify(sheet));
    const viaJson = await w.run(['preview', '--list', LIST, '--sheet', blank, '--out', scratchFile('both-preview.json')]);
    assert.equal(viaJson.status, 3, viaJson.stderr); assert.match(viaJson.stdout, kept); assert.doesNotMatch(viaJson.stdout, /将保存/);
    assert.notEqual((await w.run(['confirm', '--list', LIST, '--preview', scratchFile('both-preview.json'), '--yes'])).status, 0);
    // CSV: the same typing, with the same refusal.
    const csv = scratchFile('contradiction.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', csv])).status, 0);
    const lambIndex = readFileSync(csv, 'utf8').trimEnd().split('\n').findIndex((line, index) => index > 0 && line.includes(LAMB));
    const rows = core.referenceCsvRows(readFileSync(csv, 'utf8'));
    rows[lambIndex][3] = '3'; rows[lambIndex][4] = 'kg'; rows[lambIndex][5] = 'clear';
    writeFileSync(csv, csvText(rows));
    const viaCsv = await w.run(['preview', '--list', LIST, '--sheet', csv, '--out', scratchFile('contradiction-csv.json')]);
    assert.equal(viaCsv.status, 3, viaCsv.stderr); assert.match(viaCsv.stdout, kept); assert.doesNotMatch(viaCsv.stdout, /将保存/);
    assert.notEqual((await w.run(['confirm', '--list', LIST, '--preview', scratchFile('contradiction-csv.json'), '--yes'])).status, 0);
    assert.deepEqual([w.confirms().length, w.repo.writeCalls().length], [posts, writes], 'nothing was confirmed or written');
    // A row left on keep with an amount beside it is refused before anything is judged, as the CSV sheet refuses it.
    writeFileSync(blank, JSON.stringify({...sheet, items: sheet.items.map((item, index) => index === at ? {...item, operation: 'keep'} : item)}));
    const onKeep = await w.run(['preview', '--list', LIST, '--sheet', blank, '--out', scratchFile('keep.json')]);
    assert.equal(onKeep.status, 4); assert.match(onKeep.stderr, /保持 keep 时不要带 quantity/);
  } finally { await w.close(); }
});

test('a row two dishes share shows every original in both exports: which dish said nothing and which said an amount; a reference typed or spoken for it changes that and nothing else', async () => {
  // The first dish never recorded an amount for ginger, the second says 90 克. Both places must be seen, in that order and in the other.
  const w = await opened({ginger: [undefined, '90克']}), writes = w.repo.writeCalls().length;
  try {
    const json = scratchFile('orig.json'), csv = scratchFile('orig.csv');
    assert.equal((await w.run(['template', '--list', LIST, '--out', json])).status, 0);
    assert.equal((await w.run(['template', '--list', LIST, '--out', csv])).status, 0);
    const sheet = JSON.parse(readFileSync(json, 'utf8')), ginger = rowOf(sheet, '姜');
    const both = '12 月 14 日午餐 古法羊腩煲：未录；12 月 14 日午餐 土豆咖喱鸡：90克';
    assert.deepEqual([ginger.dish, ginger.snapshotRefs.length, ginger.original], ['古法羊腩煲、土豆咖喱鸡', 2, both]);
    const lines = readFileSync(csv, 'utf8').trimEnd().split('\n'), source = lines[ginger.row].split('","')[9].slice(0, -1);
    assert.equal(lines[ginger.row], `"${ginger.row}","古法羊腩煲、土豆咖喱鸡","姜","","","keep","${both}","${ginger.ingredientRef}","${ginger.snapshotRefs.join('|')}","${source}"`);
    // Type 3 kg on that row: the confirm carries the row key, its two snapshots and the amount, nothing of the originals.
    const typed = scratchFile('orig-typed.csv');
    writeFileSync(typed, lines.map((line, index) => index === ginger.row ? line.replace('"","","keep"', '"3","kg","set"') : line).join('\n') + '\n');
    writeFileSync(scratchFile('orig-typed.json'), readFileSync(json));
    const out = scratchFile('orig-preview.json');
    const p = await w.run(['preview', '--list', LIST, '--sheet', typed, '--out', out]);
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /姜 · 古法羊腩煲、土豆咖喱鸡：空白 → 本次参考 3 千克/);
    assert.equal(w.repo.writeCalls().length, writes, 'the exports and the preview wrote nothing');
    const before = w.stored(), plain = before.items.find(item => item.ingredientRef === ginger.ingredientRef);
    const r = await w.run(['confirm', '--list', LIST, '--preview', out, '--yes']);
    assert.equal(r.status, 0, r.stderr);
    const {reference, ...rest} = w.stored().items.find(item => item.ingredientRef === ginger.ingredientRef);
    assert.deepEqual([reference.revision, reference.quantity, w.confirms()[0].body.changes.length], [1, {value: 3, unit: 'kg'}, 1]);
    assert.deepEqual(w.confirms()[0].body.changes[0], {ingredientRef: ginger.ingredientRef, snapshotRefs: [...ginger.snapshotRefs].sort(), operation: 'set', quantity: {value: 3, unit: 'kg'}});
    assert.deepEqual(rest, plain, 'the row itself, its decision and its snapshots, is as it was');
    const afterTyped = w.repo.writeCalls().length;
    assert.ok(afterTyped > writes, 'the typed confirm wrote');
    w.stored().items.forEach((item, index) => { if (item.ingredientRef !== ginger.ingredientRef) assert.deepEqual(item, before.items[index]); });
    // Said for the same row: 4 kg by voice saves on top of it, and reopening still reads both places.
    const said = scratchFile('orig-said.json');
    assert.equal((await w.run(['preview', '--list', LIST, '--transcript', '姜参考四公斤', '--out', said])).status, 0);
    assert.match(readbackOf(said), /姜 · 古法羊腩煲、土豆咖喱鸡：本次参考 3 千克 → 本次参考 4 千克/);
    assert.equal(w.repo.writeCalls().length, afterTyped, 'the spoken preview wrote nothing');
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', said, '--yes'])).status, 0);
    const afterSpoken = w.repo.writeCalls().length;
    assert.equal(afterSpoken - afterTyped, afterTyped - writes, 'the spoken confirm wrote what the typed one did');
    const show = await w.run(['show', '--list', LIST]);
    assert.equal(show.status, 0, show.stderr);
    assert.match(show.stdout, new RegExp(`第 ${ginger.row} 行 姜 · 古法羊腩煲、土豆咖喱鸡：本次参考 4 千克（第 2 次写入）`));
    const again = scratchFile('orig-again.json');
    assert.equal((await w.run(['template', '--list', LIST, '--out', again])).status, 0);
    const reopened = rowOf(JSON.parse(readFileSync(again, 'utf8')), '姜');
    assert.deepEqual([reopened.original, reopened.operation, reopened.quantity], [both, 'keep', null], 'the reference is not typed back into a fresh sheet');
    assert.equal(w.repo.writeCalls().length, afterSpoken, 'reading back wrote nothing');
  } finally { await w.close(); }
});

test('a weekday the list has more than once waits for the date: the row is opened up, taking it whole is not the way, and "every Monday" saves it', async () => {
  // 2026-12-14 and 2026-12-21 are both Mondays, and the first dish is both lunches: its radish row stands for two Mondays.
  const w = await opened({mondays: true}), sheet = scratchFile('mondays-sheet.json');
  try {
    assert.equal((await w.run(['template', '--list', LIST, '--out', sheet])).status, 0);
    const radish = rowOf(JSON.parse(readFileSync(sheet, 'utf8')), RADISH).row, held = scratchFile('mondays.json');
    const r = await w.run(['preview', '--list', LIST, '--transcript', '周一的萝卜参考三公斤', '--out', held]);
    const text = readbackOf(held);
    assert.equal(r.status, 3, r.stderr);
    assert.match(text, /萝卜 · 古法羊腩煲：本次参考 3 千克 —— 清单里有不止一个这一天，没说是哪一天/);
    assert.match(text, /这一行来自：12 月 14 日午餐 古法羊腩煲（没说到）；12 月 21 日午餐 古法羊腩煲（没说到）/);
    assert.match(text, /说清楚是哪一天的日期（例如「12 月 14 日」）再预览；这几天的同一行都要改，就说「每个周几」。参考量是整行一个数，不分摊。/);
    assert.doesNotMatch(text, /--whole-row/);
    // Taking the row whole answers nothing here: the day itself is what is missing.
    const wrong = await w.run(['preview', '--list', LIST, '--transcript', '周一的萝卜参考三公斤', '--whole-row', String(radish), '--out', scratchFile('mondays-whole.json')]);
    assert.equal(wrong.status, 2); assert.match(wrong.stderr, /不是被拦下来等确认范围的行/);
    const every = scratchFile('mondays-every.json');
    assert.equal((await w.run(['preview', '--list', LIST, '--transcript', '每个周一的萝卜参考三公斤', '--out', every])).status, 0);
    assert.match(readbackOf(every), /只改这 1 项，其他 \d+ 项不动。可以确认。$/);
    assert.equal((await w.run(['confirm', '--list', LIST, '--preview', every, '--yes'])).status, 0);
    assert.deepEqual(w.stored().items.find(item => item.reference)?.reference.quantity, {value: 3, unit: 'kg'});
    // A meal a row is not used for is said so next to the meals it is used for: it is the words that need correcting, not the row.
    // (The first dish is lunch and dinner that day; chicken is in the second dish, lunch only.)
    const both = await opened({dinner: true}), off = scratchFile('dinner-off.json');
    try {
      assert.equal((await both.run(['preview', '--list', LIST, '--transcript', '晚餐的鸡腿肉参考三公斤', '--out', off])).status, 3);
      assert.match(readbackOf(off), /鸡腿肉 · 土豆咖喱鸡：本次参考 3 千克 —— 说的日期或餐次不在这份清单里/);
      assert.match(readbackOf(off), /这一行来自：12 月 14 日午餐 土豆咖喱鸡（没说到）/);
      assert.match(readbackOf(off), /核对日期或餐次后再说一次：这一行只用于上面这些餐次/);
      assert.doesNotMatch(readbackOf(off), /--whole-row/);
    } finally { await both.close(); }
  } finally { await w.close(); }
});
