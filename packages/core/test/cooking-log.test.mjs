/**
 * 实做记录（ADR-0013 §5）：一格一次、按目标状态写、可撤销、次数榜和导出。
 * 纯函数只收输入，不读 Git / 网络 / 时间；函数通过不证明真实保存或页面已实现。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../dist/index.js';

const A = '009eb043-5f32-4720-a1ae-ba796bf496eb';
const B = '3709289a-7bf0-4ff3-9f78-0b517755a254';
const KEY_A = `recipe:${A}`;
const KEY_B = `recipe:${B}`;
const kb = (id, version) => `kb-${id.replaceAll('-', '')}-v${version}`;
const R1 = '1'.repeat(40);
const R2 = '2'.repeat(40);
const knowledge = (id, version) => ({
  schemaVersion: '3', name: { zh: '汤咖喱' },
  provenance: { source: 'knowledge', recipeId: id, recipeVersion: version, snapshotHash: 'a'.repeat(64) },
});
const legacy = () => ({ name: { zh: '番茄炒蛋' }, provenance: { source: 'video', videoUrl: 'https://example.org/private' } });
const ref = (dishRef, recipeVersion) => ({ dishRef, recipeVersion });
/** 一次确认：默认是周一午餐的 A v1。给 dishRef / recipeVersion 就是只有一个引用；给 refs 就是这一餐里有几个版本。 */
const change = ({ dishRef = kb(A, 1), recipeVersion = 1, refs, ...over } = {}) => ({
  date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A, refs: refs ?? [ref(dishRef, recipeVersion)], planRevision: R1, ...over,
});
const at = (minute) => `2026-12-14T12:${String(minute).padStart(2, '0')}:00.000Z`;
const mark = (log, over, status = 'done', minute = 0) => core.applyCookingState(log, change(over), status, at(minute));
const row = ({ dishRef = kb(A, 1), recipeVersion = 1, ...over } = {}) => ({
  planId: 'week-2026-50', date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A, refs: [ref(dishRef, recipeVersion)],
  planRevision: R1, status: 'done', updatedAt: at(0), revision: 1, name: { zh: '汤咖喱' }, ...over,
});

test('稳定身份：知识库菜按 recipeId，换版本不变；旧菜用独立引用；读不到菜为 null', () => {
  assert.equal(core.recipeKeyOf(knowledge(A, 1), kb(A, 1)), KEY_A);
  assert.equal(core.recipeKeyOf(knowledge(A, 2), kb(A, 2)), KEY_A, '同一菜谱的新版本是同一道菜');
  assert.equal(core.recipeKeyOf(knowledge(B, 1), kb(B, 1)), KEY_B, '另一道菜是另一个身份');
  assert.equal(core.recipeKeyOf(legacy(), 'tomato-egg-stir-fry'), 'dish:tomato-egg-stir-fry');
  assert.equal(core.recipeKeyOf({ name: { zh: '手写菜' } }, 'hand-dish'), 'dish:hand-dish');
  assert.equal(core.recipeKeyOf(null, kb(A, 1)), null, '菜谱文件缺失时不能建立身份');
  assert.equal(core.recipeKeyOf(undefined, kb(A, 1)), null);
  assert.equal(core.recipeKeyOf({ provenance: { source: 'knowledge', recipeId: 'not-a-uuid', recipeVersion: 1 } }, kb(A, 1)), null,
    '身份字段坏了不猜');
  assert.equal(core.recipeVersionOf(knowledge(A, 3)), 3);
  assert.equal(core.recipeVersionOf(legacy()), null);
});

test('一格一次：同一格反复写 done 只有一条记录，不改时间，changed 为 false', () => {
  const first = mark(core.emptyCookingLog('week-2026-50'));
  assert.equal(first.changed, true);
  assert.equal(first.record.status, 'done');
  assert.equal(first.record.revision, 1);
  assert.equal(first.record.updatedAt, at(0));
  assert.equal(first.log.records.length, 1);
  const again = core.applyCookingState(first.log, change(), 'done', at(30));
  assert.equal(again.changed, false);
  assert.deepEqual(again.log, first.log, '重复点击、重试不再写任何字节');
  const third = core.applyCookingState(again.log, change(), 'done', at(45));
  assert.equal(third.changed, false);
  assert.deepEqual(third.log, first.log);
});

test('撤销重算：done → undone → done，修订递增，次数 1 → 0 → 1', () => {
  const done = mark(core.emptyCookingLog('week-2026-50'));
  assert.deepEqual(core.cookingLeaderboard(done.log.records), [{ recipeKey: KEY_A, count: 1 }]);
  const undone = core.applyCookingState(done.log, change(), 'undone', at(10));
  assert.equal(undone.changed, true);
  assert.equal(undone.record.status, 'undone');
  assert.equal(undone.record.revision, 2);
  assert.equal(undone.record.updatedAt, at(10));
  assert.equal(undone.log.records.length, 1, '撤销保留一格一条，不删历史');
  assert.deepEqual(core.cookingLeaderboard(undone.log.records), [], '撤销立即反映在榜单');
  const undoneAgain = core.applyCookingState(undone.log, change(), 'undone', at(20));
  assert.equal(undoneAgain.changed, false);
  assert.deepEqual(undoneAgain.log, undone.log);
  const redone = core.applyCookingState(undone.log, change(), 'done', at(30));
  assert.equal(redone.record.status, 'done');
  assert.equal(redone.record.revision, 3);
  assert.equal(redone.log.records.length, 1);
  assert.deepEqual(core.cookingLeaderboard(redone.log.records), [{ recipeKey: KEY_A, count: 1 }]);
});

test('撤销从没确认过的格：它本来就是未确认，不写也不留记录', () => {
  const empty = core.emptyCookingLog('week-2026-50');
  const undone = core.applyCookingState(empty, change(), 'undone', at(0));
  assert.equal(undone.changed, false);
  assert.equal(undone.log, empty);
  assert.equal(undone.record, null);
  assert.deepEqual(core.cookingLeaderboard(undone.log.records), []);
  const elsewhere = core.applyCookingState(mark(empty).log, change({ date: '2026-12-15' }), 'undone', at(0));
  assert.equal(elsewhere.changed, false, '别的格确认过，也不影响这一格');
  assert.equal(elsewhere.log.records.length, 1);
});

test('同菜不同日、不同餐次分别计', () => {
  let log = core.emptyCookingLog('week-2026-50');
  log = mark(log, {}, 'done', 0).log;                                   // 周一午餐
  log = mark(log, { mealType: 'dinner' }, 'done', 1).log;              // 周一晚餐
  log = mark(log, { date: '2026-12-15' }, 'done', 2).log;              // 周二午餐
  assert.equal(log.records.length, 3);
  assert.deepEqual(core.cookingLeaderboard(log.records), [{ recipeKey: KEY_A, count: 3 }]);
  const onlyDinnerUndone = core.applyCookingState(log, change({ mealType: 'dinner' }), 'undone', at(9));
  assert.deepEqual(core.cookingLeaderboard(onlyDinnerUndone.log.records), [{ recipeKey: KEY_A, count: 2 }]);
  assert.deepEqual(onlyDinnerUndone.log.records.map((record) => [record.date, record.mealType, record.status]).sort(),
    [['2026-12-14', 'dinner', 'undone'], ['2026-12-14', 'lunch', 'done'], ['2026-12-15', 'lunch', 'done']]);
});

test('换菜不继承：原菜的记录保留，新菜是新的一格', () => {
  const before = mark(core.emptyCookingLog('week-2026-50'), { dishRef: kb(A, 1) }).log;
  const after = core.applyCookingState(before, change({ recipeKey: KEY_B, dishRef: kb(B, 1), planRevision: R2 }), 'done', at(5));
  assert.equal(after.log.records.length, 2);
  const kept = core.cookingRecordOf(after.log, { date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A });
  assert.equal(kept.status, 'done');
  assert.equal(kept.planRevision, R1, '历史记录保留原日期、菜和版本');
  assert.deepEqual(core.cookingRecordOf(before, { date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_B }), undefined,
    '换成的新菜默认未确认，不继承原菜的勾选');
});

test('换版本身份不变：v1 记的实做，在 v2 的格子里仍是做过', () => {
  const before = mark(core.emptyCookingLog('week-2026-50'), { dishRef: kb(A, 1), recipeVersion: 1, planRevision: R1 }).log;
  const v2 = { date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A };
  assert.equal(core.cookingRecordOf(before, v2)?.status, 'done');
  const same = core.applyCookingState(before, change({ dishRef: kb(A, 2), recipeVersion: 2, planRevision: R2 }), 'done', at(5));
  assert.equal(same.changed, false, '已是目标状态，不因为换了版本再记一次');
  assert.deepEqual(same.log, before);
});

test('纯函数：不修改传入的记录或计划', () => {
  const log = mark(core.emptyCookingLog('week-2026-50')).log;
  const snapshot = structuredClone(log);
  core.applyCookingState(log, change(), 'undone', at(9));
  core.applyCookingState(log, change({ recipeKey: KEY_B, dishRef: kb(B, 1) }), 'done', at(9));
  core.cookingLeaderboard(log.records);
  assert.deepEqual(log, snapshot);
  assert.notEqual(core.applyCookingState(log, change(), 'undone', at(9)).log, log);
});

test('空计划是合法的空记录', () => {
  const log = core.emptyCookingLog('week-2026-50');
  assert.deepEqual(log, { cookingLogVersion: '1', planId: 'week-2026-50', records: [] });
  assert.equal(core.cookingLogError(log), null);
  assert.deepEqual(core.cookingLeaderboard(log.records), []);
  assert.equal(core.cookingRecordOf(log, { date: '2026-12-14', mealType: 'lunch', recipeKey: KEY_A }), undefined);
});

test('次数榜：只数 done，按次数降序、同次数按稳定标识排序，跨计划累计', () => {
  let week50 = core.emptyCookingLog('week-2026-50');
  week50 = mark(week50, { recipeKey: KEY_B, dishRef: kb(B, 1) }, 'done', 0).log;
  week50 = mark(week50, { date: '2026-12-15', recipeKey: KEY_B, dishRef: kb(B, 1) }, 'done', 1).log;
  week50 = mark(week50, { date: '2026-12-16', recipeKey: KEY_B, dishRef: kb(B, 1) }, 'done', 2).log;
  week50 = mark(week50, { date: '2026-12-17', recipeKey: KEY_B, dishRef: kb(B, 1) }, 'done', 3).log;
  week50 = core.applyCookingState(week50, change({ date: '2026-12-17', recipeKey: KEY_B, dishRef: kb(B, 1) }), 'undone', at(9)).log;
  let week51 = core.emptyCookingLog('week-2026-51');
  week51 = mark(week51, { planRevision: R2 }, 'done', 0).log;
  week51 = mark(week51, { mealType: 'dinner', planRevision: R2 }, 'done', 1).log;
  week51 = mark(week51, { recipeKey: KEY_B, dishRef: kb(B, 1), planRevision: R2 }, 'done', 2).log;
  week51 = mark(week51, { recipeKey: 'dish:tomato-egg-stir-fry', dishRef: 'tomato-egg-stir-fry', recipeVersion: null, planRevision: R2 }, 'done', 3).log;
  // 汤咖喱（B）：week50 有 4 次 done，撤销 1 次 → 3；week51 再做 1 次 → 跨计划合计 4
  assert.deepEqual(core.cookingLeaderboard([...week50.records, ...week51.records]), [
    { recipeKey: KEY_B, count: 4 },
    { recipeKey: KEY_A, count: 2 },
    { recipeKey: 'dish:tomato-egg-stir-fry', count: 1 },
  ]);
  assert.deepEqual(core.cookingLeaderboard([...week51.records, ...week50.records]), core.cookingLeaderboard([...week50.records, ...week51.records]),
    '与输入顺序无关');
  const tie = core.cookingLeaderboard([
    ...mark(core.emptyCookingLog('p'), { recipeKey: KEY_B, dishRef: kb(B, 1) }).log.records,
    ...mark(core.emptyCookingLog('p'), { recipeKey: KEY_A, dishRef: kb(A, 1) }).log.records,
  ]);
  assert.deepEqual(tie, [{ recipeKey: KEY_A, count: 1 }, { recipeKey: KEY_B, count: 1 }], '同次数按稳定标识，不用菜名');
});

test('记录自检：重复格、坏修订、身份与引用不一致、未知状态都报出位置', () => {
  const good = mark(core.emptyCookingLog('week-2026-50')).log;
  assert.equal(core.cookingLogError(good), null);
  const cases = [
    [null, ''],
    ['x', ''],
    [{ ...good, cookingLogVersion: '2' }, '/cookingLogVersion'],
    [{ ...good, planId: 'Bad_Id' }, '/planId'],
    [{ ...good, records: {} }, '/records'],
    [{ ...good, extra: 1 }, ''],
    [{ ...good, records: [{ ...good.records[0], date: '2026-02-30' }] }, '/records/0/date'],
    [{ ...good, records: [{ ...good.records[0], mealType: 'snack' }] }, '/records/0/mealType'],
    [{ ...good, records: [{ ...good.records[0], recipeKey: 'name:汤咖喱' }] }, '/records/0/recipeKey'],
    [{ ...good, records: [{ ...good.records[0], planRevision: 'abc' }] }, '/records/0/planRevision'],
    [{ ...good, records: [{ ...good.records[0], status: 'maybe' }] }, '/records/0/status'],
    [{ ...good, records: [{ ...good.records[0], updatedAt: '2026-12-14 12:00' }] }, '/records/0/updatedAt'],
    [{ ...good, records: [{ ...good.records[0], revision: 0 }] }, '/records/0/revision'],
    [{ ...good, records: [{ ...good.records[0], refs: [] }] }, '/records/0/refs'],
    [{ ...good, records: [{ ...good.records[0], refs: '../etc' }] }, '/records/0/refs'],
    [{ ...good, records: [{ ...good.records[0], refs: [{ dishRef: '../etc', recipeVersion: 1 }] }] }, '/records/0/refs/0/dishRef'],
    [{ ...good, records: [{ ...good.records[0], refs: [{ dishRef: kb(A, 1), recipeVersion: 1, note: '私人备注' }] }] }, '/records/0/refs/0'],
    [{ ...good, records: [{ ...good.records[0], refs: [ref(kb(A, 1), 1), ref(kb(A, 1), 1)] }] }, '/records/0/refs/1'],
    [{ ...good, records: [{ ...good.records[0], refs: [{ dishRef: kb(A, 1), recipeVersion: 0 }] }] }, '/records/0/refs/0/recipeVersion'],
    [{ ...good, records: [{ ...good.records[0], refs: [{ dishRef: kb(A, 1), recipeVersion: 2 }] }] }, '/records/0/refs/0/recipeVersion'],
    [{ ...good, records: [{ ...good.records[0], refs: [{ dishRef: kb(A, 1), recipeVersion: null }] }] }, '/records/0/refs/0/recipeVersion'],
    [{ ...good, records: [{ ...good.records[0], refs: [{ dishRef: kb(B, 1), recipeVersion: 1 }] }] }, '/records/0/refs/0/dishRef'],
    [{ ...good, records: [{ ...good.records[0], recipeKey: KEY_B }] }, '/records/0/refs/0/dishRef'],
    [{ ...good, records: [{ ...good.records[0], recipeKey: 'dish:tomato-egg-stir-fry' }] }, '/records/0/refs/0/dishRef'],
    [{ ...good, records: [{ ...good.records[0], note: '私人备注' }] }, '/records/0'],
    [{ ...good, records: [good.records[0], good.records[0]] }, '/records/1'],
    // 旧菜引用：recipeKey 指向自己，只有这一个引用，版本为空
    [{ ...good, records: [{ ...good.records[0], recipeKey: 'dish:tomato-egg-stir-fry', refs: [ref('tomato-egg-stir-fry', 1)] }] }, '/records/0/refs/0/recipeVersion'],
    [{ ...good, records: [{ ...good.records[0], recipeKey: 'dish:other-dish', refs: [ref('tomato-egg-stir-fry', null)] }] }, '/records/0/refs/0/dishRef'],
    [{ ...good, records: [{ ...good.records[0], recipeKey: 'dish:tomato-egg-stir-fry', refs: [ref('tomato-egg-stir-fry', null), ref(kb(A, 1), 1)] }] }, '/records/0/refs'],
  ];
  for (const [value, path] of cases) {
    const error = core.cookingLogError(value);
    assert.equal(typeof error, 'string', `应当报错：${JSON.stringify(value).slice(0, 90)}`);
    assert.equal(error, path, JSON.stringify(value).slice(0, 90));
  }
  const legacyRecord = { ...good.records[0], recipeKey: 'dish:tomato-egg-stir-fry', refs: [ref('tomato-egg-stir-fry', null)] };
  assert.equal(core.cookingLogError({ ...good, records: [legacyRecord] }), null);
  // 知识库菜也可以存在别的文件名下：没有菜文件就核不了对应关系，只要键和版本各自成形就接受，由写入端点对着真实菜谱核对
  assert.equal(core.cookingLogError({ ...good, records: [{ ...good.records[0], refs: [ref('custom-knowledge-dish', 1)] }] }), null);
  // 同餐里同一菜谱的两个版本各留一个引用，是合法的一格
  assert.equal(core.cookingLogError({ ...good, records: [{ ...good.records[0], refs: [ref(kb(A, 1), 1), ref(kb(A, 2), 2)] }] }), null);
});

test('确认保留当时各固定引用；撤销沿用原确认依据，不换成撤销时的版本和菜单提交', () => {
  const both = [ref(kb(A, 1), 1), ref(kb(A, 2), 2)];
  const done = core.applyCookingState(core.emptyCookingLog('week-2026-50'), change({ refs: both, planRevision: R1 }), 'done', at(0));
  assert.deepEqual(done.record.refs, both, '同餐的 v1、v2 都留在这一格里');
  both.push(ref(kb(A, 3), 3));
  assert.deepEqual(done.log.records[0].refs, [ref(kb(A, 1), 1), ref(kb(A, 2), 2)], '存下的是副本，改传入的引用不影响记录');
  both.splice(2, 1);
  // 菜单后来把这道菜切到只剩 v2，师傅在这一版上撤销：请求带的是 v2 和新的计划提交
  const undone = core.applyCookingState(done.log, change({ refs: [ref(kb(A, 2), 2)], planRevision: R2 }), 'undone', at(10));
  assert.equal(undone.changed, true);
  assert.deepEqual(undone.record, { ...done.log.records[0], status: 'undone', updatedAt: at(10), revision: 2 },
    '撤销只改状态、时间和修订');
  assert.deepEqual(undone.record.refs, both);
  assert.equal(undone.record.planRevision, R1);
  assert.deepEqual(core.cookingLeaderboard(undone.log.records), []);
  // 撤销之后重新确认是一次新的确认：依据换成这一次看到的
  const redone = core.applyCookingState(undone.log, change({ refs: [ref(kb(A, 2), 2)], planRevision: R2 }), 'done', at(20));
  assert.deepEqual(redone.record, { ...done.record, refs: [ref(kb(A, 2), 2)], planRevision: R2, updatedAt: at(20), revision: 3 });
  assert.equal(core.cookingLogError(redone.log), null);
});

test('规范化：按键稳定排序，重复格只留修订最高的一条', () => {
  const first = mark(core.emptyCookingLog('week-2026-50'), { date: '2026-12-16' }, 'done', 0).log.records[0];
  const second = mark(core.emptyCookingLog('week-2026-50'), { date: '2026-12-15' }, 'done', 0).log.records[0];
  const newer = { ...first, status: 'undone', revision: 4, updatedAt: at(9) };
  const normalized = core.normalizeCookingLog({ cookingLogVersion: '1', planId: 'week-2026-50', records: [first, second, newer] });
  assert.deepEqual(normalized.records.map((record) => [record.date, record.status]), [['2026-12-15', 'done'], ['2026-12-16', 'undone']]);
  assert.equal(core.cookingLogError(normalized), null);
  assert.equal(core.cookingLogError({ cookingLogVersion: '1', planId: 'week-2026-50', records: [first, second] }), null,
    '规范化后的顺序就是存储顺序');
});

test('周：周一起始的七天，跨年周不断', () => {
  assert.deepEqual(core.cookingWeekDays('2026-12-14'), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  assert.deepEqual(core.cookingWeekDays('2026-12-28'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.deepEqual(core.cookingWeekDays('2027-01-04'), ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09', '2027-01-10']);
  assert.equal(core.cookingWeekStart('2026-12-14'), '2026-12-14');
  assert.equal(core.cookingWeekStart('2026-12-20'), '2026-12-14', '周日属于同一周');
  assert.equal(core.cookingWeekStart('2027-01-01'), '2026-12-28', '跨年：1 月 1 日属于上一年的第 53 周');
  assert.equal(core.cookingWeekStart('2026-01-01'), '2025-12-29', '2026-01-01 属于 2025 年第 1 周');
  assert.equal(core.cookingWeekStart('2026-02-30'), null);
  assert.equal(core.cookingWeekStart('x'), null);
  assert.equal(core.cookingWeekStart(''), null);
  assert.equal(core.cookingWeekDays('2026-13-01'), null);
  assert.equal(core.shiftIsoDate('2026-12-31', 1), '2027-01-01');
  assert.equal(core.shiftIsoDate('2026-12-14', -7), '2026-12-07');
  assert.equal(core.shiftIsoDate('2028-02-28', 1), '2028-02-29', '闰年');
  assert.equal(core.shiftIsoDate('2026-02-30', 1), null);
  assert.deepEqual(core.cookingWeeksOf(['2026-12-20', '2026-12-14', '2026-12-28', '2027-01-02', '2026-12-15']),
    ['2026-12-14', '2026-12-28'], '只给有菜的周，按周一日期排序去重');
  assert.deepEqual(core.cookingWeeksOf([]), []);
  assert.deepEqual(core.cookingWeeksOf(['bad', '2026-12-14']), ['2026-12-14'], '坏日期跳过');
});

test('CSV：UTF-8 BOM、固定表头、CRLF、含逗号引号换行的字段加引号；一格一行，各固定引用放在一格', () => {
  const both = row({ refs: [ref(kb(A, 1), 1), ref(kb(A, 2), 2)] });
  const csv = core.cookingCsv([row(), both, row({ status: 'undone', revision: 2, name: { zh: '番茄, 鸡蛋 "炒"\n第二行' } })]);
  assert.equal(csv.charCodeAt(0), 0xfeff, 'BOM 让表格软件按 UTF-8 读中文');
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.at(-1), '', '末行也有 CRLF');
  assert.equal(lines[0], core.COOKING_CSV_HEADER);
  assert.equal(lines[0], 'planId,date,mealType,recipeKey,refs,planRevision,status,updatedAt,revision,name');
  assert.equal(lines[1], `week-2026-50,2026-12-14,lunch,${KEY_A},${kb(A, 1)}@1,${R1},done,${at(0)},1,汤咖喱`);
  assert.equal(lines[2], `week-2026-50,2026-12-14,lunch,${KEY_A},${kb(A, 1)}@1;${kb(A, 2)}@2,${R1},done,${at(0)},1,汤咖喱`,
    '同餐的 v1、v2 在同一行里都留着，不拆成两行');
  assert.equal(lines[3], `week-2026-50,2026-12-14,lunch,${KEY_A},${kb(A, 1)}@1,${R1},undone,${at(0)},2,"番茄, 鸡蛋 ""炒""\n第二行"`);
  assert.equal(core.cookingCsv([]), `\ufeff${core.COOKING_CSV_HEADER}\r\n`, '没有记录只有表头');
  assert.equal(core.cookingCsv([row({ recipeKey: 'dish:tomato-egg-stir-fry', dishRef: 'tomato-egg-stir-fry', recipeVersion: null, name: null })]).split('\r\n')[1],
    `week-2026-50,2026-12-14,lunch,dish:tomato-egg-stir-fry,tomato-egg-stir-fry,${R1},done,${at(0)},1,`, '旧菜没有版本就只有文件 id；空值留空，不写 null');
  assert.equal(core.cookingRefsCell([ref(kb(A, 1), 1)]), `${kb(A, 1)}@1`);
  // CSV 一列放不下三语：按应用的回退链取中文，缺中文依次取英文、乌克兰文
  assert.deepEqual([row({ name: { zh: '汤', en: 'Soup' } }), row({ name: { en: 'Soup' } }), row({ name: { en: 'Soup', uk: 'Суп' } }), row({ name: { uk: 'Суп' } })]
    .map((item) => core.cookingCsv([item]).split('\r\n')[1].split(',').at(-1)), ['汤', 'Soup', 'Soup', 'Суп']);
  assert.equal(core.cookingExportName(null), '');
});

test('CSV 防公式注入：以 = + - @ 或控制字符开头的值前面加单引号，普通值不动', () => {
  for (const value of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1', '\n=1', ' =1+1', '\t@cmd', '\t番茄炒蛋', '\n番茄炒蛋', '\r番茄炒蛋']) {
    // 含控制字符的值按 RFC 4180 整格加引号，单引号在引号里面
    const text = core.csvCell(value).replace(/^"/, '').replace(/"$/, '').replaceAll('""', '"');
    assert.ok(text.startsWith(`'`), `${JSON.stringify(value)} → ${JSON.stringify(core.csvCell(value))}`);
    assert.equal(text, `'${value}`, '只加一个单引号，内容不变');
  }
  // 合同说的「以制表、换行开头」按原值判断：普通文字前面带一个制表符或换行，也要加单引号
  assert.equal(core.csvCell('\t番茄炒蛋'), `"'${'\t'}番茄炒蛋"`);
  assert.equal(core.csvCell('\r\n番茄炒蛋'), `"'${'\r\n'}番茄炒蛋"`);
  assert.equal(core.csvCell('番茄炒蛋\t'), `"番茄炒蛋${'\t'}"`, '不在开头的制表符不当公式，只因为含制表符而加引号');
  assert.equal(core.csvCell('=1+1'), "'=1+1");
  assert.equal(core.csvCell('a,b'), '"a,b"');
  assert.equal(core.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(core.csvCell('line\nbreak'), '"line\nbreak"');
  for (const value of ['汤咖喱', '2026-12-14', '2026-12-14T12:00:00.000Z', KEY_A, kb(A, 1), R1, 'done', '3', '0', '']) {
    assert.equal(core.csvCell(value).replace(/^"|"$/g, '').replaceAll('""', '"'), value, `${JSON.stringify(value)} 原样保留`);
  }
  assert.equal(core.csvCell('-'), "'-", '单独一个减号也不留给表格软件解释');
  assert.equal(core.csvCell('番茄-鸡蛋'), '番茄-鸡蛋', '不在开头的减号不动');
  assert.equal(core.csvCell('汤咖喱 =1'), '汤咖喱 =1');
  const csv = core.cookingCsv([row({ name: { zh: '=HYPERLINK("http://evil.example")' } }), row({ name: { en: '+cmd' } })]);
  const lines = csv.slice(1).split('\r\n');
  assert.ok(lines[1].endsWith(`,"'=HYPERLINK(""http://evil.example"")"`), lines[1]);
  assert.ok(lines[2].endsWith(`,+cmd`.replace('+', "'+")), lines[2]);
  for (const line of lines.slice(1, -1)) {
    for (const cell of line.split(',')) assert.ok(!/^[=+\-@\t\r\n]/.test(cell), `没有单元格以公式字符开头：${line}`);
  }
});

/** 测试里的小 CSV 解析：只认本导出会产生的形状（BOM、CRLF、双引号转义）。 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = text.slice(1).replaceAll('\r\n', '\n');
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  const header = rows.shift();
  return rows.map((values) => Object.fromEntries(header.map((key, index) => [key, values[index]])));
}

test('导出可核算：从 CSV 明细按稳定标识数 done 行，等于次数榜；从 JSON 重算也一样', () => {
  let week50 = core.emptyCookingLog('week-2026-50');
  week50 = mark(week50, {}, 'done', 0).log;
  week50 = mark(week50, { date: '2026-12-15' }, 'done', 1).log;
  week50 = mark(week50, { mealType: 'dinner', date: '2026-12-16' }, 'done', 2).log;
  week50 = mark(week50, { date: '2026-12-17', recipeKey: KEY_B, dishRef: kb(B, 1) }, 'done', 3).log;
  week50 = mark(week50, { date: '2026-12-18', recipeKey: KEY_B, dishRef: kb(B, 1) }, 'done', 4).log;
  week50 = core.applyCookingState(week50, change({ date: '2026-12-17', recipeKey: KEY_B, dishRef: kb(B, 1) }), 'undone', at(9)).log;
  const week51 = mark(core.emptyCookingLog('week-2026-51'), { planRevision: R2 }, 'done', 0).log;
  const records = [...week50.records, ...week51.records];
  const rows = records.map((record) => ({ ...record, planId: record.planRevision === R1 ? 'week-2026-50' : 'week-2026-51', name: null }));
  const expected = core.cookingLeaderboard(records);

  const fromCsv = new Map();
  for (const parsed of parseCsv(core.cookingCsv(rows))) {
    if (parsed.status !== 'done') continue;
    fromCsv.set(parsed.recipeKey, (fromCsv.get(parsed.recipeKey) ?? 0) + 1);
  }
  assert.deepEqual([...fromCsv].map(([recipeKey, count]) => ({ recipeKey, count })).sort((a, b) => b.count - a.count || a.recipeKey.localeCompare(b.recipeKey)), expected);
  assert.equal(expected.reduce((sum, rank) => sum + rank.count, 0), parseCsv(core.cookingCsv(rows)).filter((parsed) => parsed.status === 'done').length,
    '总次数 = 明细里 done 的行数');
  assert.equal(parseCsv(core.cookingCsv(rows)).length, records.length, '每条记录一行，撤销的也在');

  const exported = core.cookingExport({ generatedAt: at(0), commit: R1, rows });
  assert.deepEqual(exported.leaderboard, expected);
  assert.deepEqual(exported.records.map((record) => record.recipeKey), rows.map((record) => record.recipeKey));
  const recounted = new Map();
  for (const record of exported.records) if (record.status === 'done') recounted.set(record.recipeKey, (recounted.get(record.recipeKey) ?? 0) + 1);
  assert.deepEqual([...recounted].map(([recipeKey, count]) => ({ recipeKey, count })), expected, 'JSON 里的榜单可以由 JSON 里的明细重算');
  assert.equal(exported.format, 'canteenos-cooking-log');
  assert.equal(exported.version, 1);
});

test('JSON 导出：同一输入同一输出；只带稳定标识、日期、餐次、版本、状态和三语菜名，不带凭据或私有来源', () => {
  const rows = [row(), row({ name: { zh: '=1+1' } })];
  const first = JSON.stringify(core.cookingExport({ generatedAt: at(0), commit: R1, rows }));
  const second = JSON.stringify(core.cookingExport({ generatedAt: at(0), commit: R1, rows: structuredClone(rows) }));
  assert.equal(first, second, '键序稳定，内容相同就不产生新版本');
  assert.deepEqual(JSON.parse(first).records[1].name, { zh: '=1+1' }, 'JSON 里菜名保持三语对象，不在这一层压成一种语言');
  const text = JSON.stringify(core.cookingExport({
    generatedAt: at(0), commit: R1,
    rows: [row({
      // 导出行只能带这些字段；传入多余字段也不外泄
      name: { zh: '汤咖喱', note: 'PRIVATE_NAME_NOTE', sourceUrl: 'https://example.org/PRIVATE_NAME_URL' },
      provenance: { sourceUrl: 'https://example.org/PRIVATE_SOURCE_URL', candidateId: 'PRIVATE_CANDIDATE', review: { note: 'PRIVATE_NOTE' } },
      token: 'PRIVATE_TOKEN', sourceRecords: ['PRIVATE_TRANSCRIPT'], originalText: 'PRIVATE_RAW',
    })],
  }));
  for (const secret of ['PRIVATE_SOURCE_URL', 'PRIVATE_CANDIDATE', 'PRIVATE_NOTE', 'PRIVATE_TOKEN', 'PRIVATE_TRANSCRIPT', 'PRIVATE_RAW', 'PRIVATE_NAME_NOTE', 'PRIVATE_NAME_URL', 'provenance', 'token']) {
    assert.ok(!text.includes(secret), `导出不带 ${secret}`);
  }
  assert.deepEqual(JSON.parse(text).records[0].name, { zh: '汤咖喱' }, '菜名对象只留三语本身');
  assert.deepEqual(JSON.parse(text).records[0].refs, [ref(kb(A, 1), 1)], '各固定引用随记录导出');
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['commit', 'format', 'generatedAt', 'leaderboard', 'records', 'version']);
  assert.deepEqual(Object.keys(JSON.parse(text).records[0]).sort(),
    ['date', 'mealType', 'name', 'planId', 'planRevision', 'recipeKey', 'refs', 'revision', 'status', 'updatedAt']);
  assert.deepEqual(core.cookingExport({ generatedAt: at(0), commit: R1, rows: [] }).leaderboard, []);
});

test('全部撤销之后是这份记录最大的时候：已确认的都变成撤销、修订加一，已是撤销的不动；单独撤销任何一格都不比它大', () => {
  let log = core.emptyCookingLog('week-2026-50');
  const at12 = (date, mealType, key) => ({ date, mealType, recipeKey: key, refs: [ref(key === KEY_A ? kb(A, 1) : kb(B, 1), 1)], planRevision: R1 });
  log = core.applyCookingState(log, at12('2026-12-14', 'lunch', KEY_A), 'done', at(0)).log;
  log = core.applyCookingState(log, at12('2026-12-14', 'dinner', KEY_B), 'done', at(0)).log;
  log = core.applyCookingState(log, at12('2026-12-15', 'lunch', KEY_A), 'done', at(0)).log;
  log = core.applyCookingState(log, at12('2026-12-14', 'dinner', KEY_B), 'undone', at(1)).log;
  const all = core.cookingLogAllUndone(log, at(2));
  assert.deepEqual(all.records.map((record) => [record.date, record.mealType, record.status, record.revision, record.updatedAt]), [
    ['2026-12-14', 'lunch', 'undone', 2, at(2)], ['2026-12-14', 'dinner', 'undone', 2, at(1)], ['2026-12-15', 'lunch', 'undone', 2, at(2)],
  ], '已是撤销的那一条不动：修订和时间都还是它撤销时的');
  assert.deepEqual(all.records.map((record) => record.planRevision), [R1, R1, R1], '撤销不改原来那次确认的依据');
  assert.deepEqual(log.records.map((record) => record.status), ['done', 'undone', 'done'], '不改传入的记录');
  for (const [index, record] of log.records.entries()) {
    const one = core.applyCookingState(log, record, 'undone', at(3)).log;
    assert.ok(JSON.stringify(one).length <= JSON.stringify(all).length, `只撤销第 ${index} 条不比全部撤销之后大`);
  }
  assert.deepEqual(core.cookingLogAllUndone(core.emptyCookingLog('week-2026-50'), at(2)).records, [], '没有记录时还是空的');
});
