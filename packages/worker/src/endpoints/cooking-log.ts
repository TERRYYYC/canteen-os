/**
 * 实做记录（ADR-0013 §5）的三个端点。独立模块：只读原计划，只写 data/cooking-logs/<planId>.json。
 *
 *   GET  /cooking-logs            所有计划的逐次明细与次数榜（导出的数据源）
 *   GET  /cooking-logs/:planId    一份计划在某个版本下按日、餐次排好的格子，已存记录和次数榜
 *   POST /cooking-logs/:planId    把一格写成目标状态
 *
 * 写法沿用清单的约定（team-meals-contract 的「条件头」与「清单原子提交」）：新建 If-None-Match: *，
 * 更新 If-Match，缺头 428；在保存条件下读出当前记录再写，引用级冲突重试一次并对着新提交重跑全部核对。
 * 请求带着勾选时看到的那一版计划（planRevision 与计划文件的 planBlobSha）：版本不可达、内容对不上都拒绝；
 * 新确认（done）还要求当前保存的计划仍是这一份，计划后来改过的迟到勾选一律 409。撤销历史记录
 * （undone）只受记录自身修订（If-Match）控制。目标状态由 core 判定：已是目标状态就零写入，所以
 * 同一次的连点、重试、刷新、重新发布都只计一次。权限在 auth.ts 的矩阵里：仅 chef / admin，
 * 不进本机团队绑定对采购的放宽名单。
 *
 * 备料勾选住在采购清单里，排菜和发布写的是计划与发布资料，都不经过这里，也不会生成记录。
 */
import type { AnyDish, AnyMenuPlan, CookingChange, CookingLog, CookingRecord, CookingStatus, I18nString, MealType } from '@canteenos/core';
import {
  applyCookingState, cookingExport, cookingLeaderboard, cookingLogError, cookingWeekStart, cookingWeeksOf,
  emptyCookingLog, recipeKeyOf, recipeVersionOf,
} from '@canteenos/core';
import type { Ctx } from '../context.js';
import { githubClient } from '../context.js';
import type { Repository, TreeEntry } from '../github.js';
import { fail, HttpError, validationFailure } from '../http.js';
import { ID_RE } from '../paths.js';
import { checkPrecondition, writePrecondition } from '../preconditions.js';
import { FULL_REVISION, resolveRevision } from '../revision.js';
import { stableSerialize } from '../serialize.js';
import { parseSource } from '../source.js';
import type { FieldError } from '../types.js';
import { validateEntity } from '../validate.js';
import { commitSingleFile } from '../write.js';
import { asObject, assertId } from './entities.js';

const DIR = 'data/cooking-logs';
const LOG_FILE_RE = /^data\/cooking-logs\/([a-z][a-z0-9-]*)\.json$/;
const MEALS: readonly MealType[] = ['breakfast', 'lunch', 'dinner'];
const CHANGE_KEYS: readonly string[] = ['date', 'mealType', 'dishRef', 'planRevision', 'planBlobSha', 'status'];
const MAX_LOG_FILES = 500;
const MAX_LOG_BYTES = 256 * 1024;

/**
 * 一次确认请求：这一格是哪天哪餐的哪个菜谱文件，依据勾选时看到的那一版计划（提交号和计划文件的 blobSha），
 * 写成什么状态。
 */
interface ChangeRequest { date: string; mealType: MealType; dishRef: string; planRevision: string; planBlobSha: string; status: CookingStatus }
/**
 * 页面上的一格。recipeKey 为 null 表示读不到菜谱或它的身份，这一格只能看、不能确认。
 * refs 是这一格在计划里的各行（同餐重复行、同一菜谱的几个版本）：只计一次，但每行的固定引用和版本都留着。
 */
interface GridSlot {
  date: string; mealType: MealType; dishRef: string; recipeKey: string | null; recipeVersion: number | null;
  name: I18nString | null; mealIndex: number; refs: { dishRef: string; recipeVersion: number | null }[];
}
/** 已不在这版菜单格子里的实做记录（换菜之后留下的）：仍是做过、仍计次；带着它那一版计划的 blobSha，页面据此撤销。 */
interface OffMenuRecord { record: CookingRecord; planBlobSha: string | null }
interface StoredLog { planId: string; sha: string; log: CookingLog }

const planFile = (planId: string): string => `data/menu-plans/${planId}.json`;
const dishFile = (dishRef: string): string => `data/dishes/${dishRef}.json`;
const logFile = (planId: string): string => `${DIR}/${planId}.json`;

/**
 * 按 blob 内容哈希记住已解析的资料。Git 的 sha 就是内容：同一个 sha 必是同一份字节，
 * 所以跨请求复用不会读到旧版；固定版本的 kb- 菜谱本来也不会原地修改。上限防止长期运行无限增长。
 */
const memo = new Map<string, Promise<unknown>>();
const MEMO_MAX = 4000;
function remember<T>(sha: string, load: () => Promise<T>): Promise<T> {
  let pending = memo.get(sha) as Promise<T> | undefined;
  if (!pending) {
    pending = load();
    memo.set(sha, pending);
    if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value as string);
    pending.catch(() => { if (memo.get(sha) === pending) memo.delete(sha); });
  }
  return pending;
}

/** 一次请求内的读取：每个提交只读一次整棵树。 */
function createSnapshots(gh: Repository) {
  const trees = new Map<string, Promise<TreeEntry[]>>();
  const tree = (revision: string): Promise<TreeEntry[]> => {
    let pending = trees.get(revision);
    if (!pending) { pending = gh.getTree(revision, true); trees.set(revision, pending); }
    return pending;
  };
  const entry = async (revision: string, path: string): Promise<TreeEntry | undefined> =>
    (await tree(revision)).find((item) => item.path === path);
  const dish = async (revision: string, dishRef: string): Promise<AnyDish | null> => {
    const item = await entry(revision, dishFile(dishRef));
    if (!item || item.type !== 'blob' || item.mode !== '100644') return null;
    return remember(item.sha, async () => {
      try { return parseSource(await gh.getBlobText(item.sha), 'dish', item.path) as AnyDish; }
      catch (error) {
        // 单个菜谱文件坏了只让这一格读不到，不拖垮整张表。
        if (error instanceof HttpError && error.errors.every((one) => one.code === 'invalid_source')) return null;
        throw error;
      }
    });
  };
  return { tree, entry, dish };
}

function parseLogText(text: string): CookingLog {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw fail('invalid_source', { message: '已存资料不是合法 JSON' }); }
  const shape = validateEntity('cooking-log', parsed);
  if (!shape.valid) throw fail('invalid_source', { path: shape.errors[0]?.path ?? '' });
  const error = cookingLogError(parsed);
  if (error !== null) throw fail('invalid_source', { path: error });
  return parsed as CookingLog;
}

async function readStoredLog(gh: Repository, item: TreeEntry): Promise<CookingLog | null> {
  if (item.type !== 'blob' || item.mode !== '100644') return null;
  return remember(item.sha, async () => {
    const bytes = await gh.getBlobBytes(item.sha);
    if (bytes.length > MAX_LOG_BYTES) return null;
    try { return parseLogText(new TextDecoder().decode(bytes)); }
    catch (error) {
      if (error instanceof HttpError && error.errors.every((one) => one.code === 'invalid_source')) return null;
      throw error;
    }
  });
}

/**
 * head 上的全部实做记录。strictPlanId 是本次请求自己那份计划：它坏了必须报错，不能在坏数据上继续写；
 * 别的计划的坏文件不进榜单，记入 skipped 让页面如实说明。
 */
async function readLogs(gh: Repository, head: string, strictPlanId: string | null) {
  const tree = await gh.getTree(head, true);
  const files = tree.filter((item) => LOG_FILE_RE.test(item.path));
  if (files.length > MAX_LOG_FILES) throw fail('too_large', { message: '实做记录的文件数超过单次读取上限' });
  const stored: StoredLog[] = [];
  let skipped = 0;
  for (const item of files) {
    const planId = LOG_FILE_RE.exec(item.path)![1]!;
    const log = await readStoredLog(gh, item);
    if (!log || log.planId !== planId) {
      if (planId === strictPlanId) throw fail('invalid_source', { path: item.path });
      skipped += 1;
      continue;
    }
    stored.push({ planId, sha: item.sha, log });
  }
  return { stored, tree, skipped };
}

/** 次数榜带上菜名：菜名只用于显示，读不到就是 null，不影响次数。 */
async function namedLeaderboard(
  gh: Repository, head: string, records: readonly CookingRecord[],
): Promise<{ recipeKey: string; count: number; name: I18nString | null }[]> {
  const snapshots = createSnapshots(gh);
  await snapshots.tree(head);
  const latest = new Map<string, CookingRecord>();
  for (const record of records) {
    const seen = latest.get(record.recipeKey);
    if (!seen || record.updatedAt > seen.updatedAt) latest.set(record.recipeKey, record);
  }
  return Promise.all(cookingLeaderboard(records).map(async (rank) => {
    const record = latest.get(rank.recipeKey)!;
    const name = await snapshots.dish(head, record.dishRef) ?? await snapshots.dish(record.planRevision, record.dishRef);
    return { ...rank, name: name?.name ?? null };
  }));
}

const slotOrder = (a: GridSlot, b: GridSlot): number =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : MEALS.indexOf(a.mealType) - MEALS.indexOf(b.mealType) || a.mealIndex - b.mealIndex;

async function readPlan(gh: Repository, item: TreeEntry | undefined): Promise<AnyMenuPlan> {
  if (!item || item.type !== 'blob' || item.mode !== '100644') throw fail('not_found');
  return parseSource(await gh.getBlobText(item.sha), 'plan', item.path) as AnyMenuPlan;
}

/** 格子的键：日期 + 餐次 + 稳定身份。读不到身份的菜各算各的，不能并成一格。 */
const cellKey = (date: string, mealType: MealType, recipeKey: string | null, dishRef: string): string =>
  JSON.stringify([date, mealType, recipeKey ?? `unreadable:${dishRef}`]);

/** 这一版计划里的全部格子：同一餐里同一道菜的重复行（份数或版本不同）并成一格，各行的引用都留着。 */
async function buildCells(snapshots: ReturnType<typeof createSnapshots>, revision: string, plan: AnyMenuPlan): Promise<Map<string, GridSlot>> {
  const cells = new Map<string, GridSlot>();
  for (const [mealIndex, meal] of plan.meals.entries()) {
    const dish = await snapshots.dish(revision, meal.dishRef);
    const recipeKey = dish ? recipeKeyOf(dish, meal.dishRef) : null;
    const ref = { dishRef: meal.dishRef, recipeVersion: dish ? recipeVersionOf(dish) : null };
    const key = cellKey(meal.date, meal.mealType, recipeKey, meal.dishRef);
    const cell = cells.get(key);
    if (cell) {
      if (!cell.refs.some((seen) => seen.dishRef === ref.dishRef)) cell.refs.push(ref);
      continue;
    }
    cells.set(key, {
      date: meal.date, mealType: meal.mealType, dishRef: meal.dishRef, recipeKey,
      recipeVersion: ref.recipeVersion, name: dish?.name ?? null, mealIndex, refs: [ref],
    });
  }
  return cells;
}

/** 记录里已不在这些格子中的：仍是 done 的才列出，并找出它那一版计划的 blobSha（那一版不可达时为 null）。 */
async function offMenuRecords(
  gh: Repository, snapshots: ReturnType<typeof createSnapshots>, head: string, planId: string,
  records: readonly CookingRecord[], cells: ReadonlyMap<string, GridSlot>,
): Promise<OffMenuRecord[]> {
  const offMenu: OffMenuRecord[] = [];
  for (const record of records) {
    if (record.status !== 'done' || cells.has(cellKey(record.date, record.mealType, record.recipeKey, record.dishRef))) continue;
    let planBlobSha: string | null = null;
    try {
      const at = await resolveRevision(gh, head, record.planRevision);
      planBlobSha = (await snapshots.entry(at, planFile(planId)))?.sha ?? null;
    } catch (error) {
      // 那一版已经读不到：记录照常列出，只是不能从这里撤销。
      if (!(error instanceof HttpError && error.errors.every((one) => one.code === 'revision_unavailable'))) throw error;
    }
    offMenu.push({ record, planBlobSha });
  }
  return offMenu;
}

/** GET /cooking-logs/:planId[?revision=<提交>] */
export async function handleCookingLogView(ctx: Ctx): Promise<unknown> {
  const planId = assertId(ctx.params.planId ?? '');
  const query = ctx.url.searchParams;
  const badQuery = () => fail('invalid_selection', { path: '/revision', message: '版本参数无效，请重新打开实做记录' });
  query.forEach((_value, key) => { if (key !== 'revision') throw badQuery(); });
  if (query.getAll('revision').length > 1) throw badQuery();

  const gh = githubClient(ctx);
  const head = await gh.getHeadSha();
  const revision = await resolveRevision(gh, head, query.get('revision'));
  const snapshots = createSnapshots(gh);
  const planEntry = await snapshots.entry(revision, planFile(planId));
  const plan = await readPlan(gh, planEntry);
  const cells = await buildCells(snapshots, revision, plan);
  const slots = [...cells.values()].sort(slotOrder);

  const { stored, skipped } = await readLogs(gh, head, planId);
  const own = stored.find((item) => item.planId === planId);
  const records = own?.log.records ?? [];
  const leaderboard = await namedLeaderboard(gh, head, stored.flatMap((item) => item.log.records));
  return {
    ok: true, commit: head, revision, planBlobSha: planEntry?.sha ?? null,
    plan: { id: planId, name: plan.name ?? null, weeks: cookingWeeksOf(plan.meals.map((meal) => meal.date)) },
    slots,
    log: { blobSha: own?.sha ?? null, records },
    leaderboard,
    offMenu: await offMenuRecords(gh, snapshots, head, planId, records, cells),
    skipped,
  };
}

/** GET /cooking-logs：所有计划的逐次明细与次数榜。JSON 原样下载，CSV 由页面用同一个 core 函数从这份数据生成。 */
export async function handleCookingLogExport(ctx: Ctx): Promise<unknown> {
  const gh = githubClient(ctx);
  const head = await gh.getHeadSha();
  const { stored, skipped } = await readLogs(gh, head, null);
  const snapshots = createSnapshots(gh);
  await snapshots.tree(head);
  const rows = [];
  for (const { planId, log } of stored) {
    for (const record of log.records) {
      const dish = await snapshots.dish(head, record.dishRef) ?? await snapshots.dish(record.planRevision, record.dishRef);
      rows.push({ ...record, planId, name: dish?.name ?? null });
    }
  }
  return { ok: true, ...cookingExport({ generatedAt: new Date(ctx.rt.now()).toISOString(), commit: head, rows }), skipped };
}

const field = (path: string, code: string, message: string): FieldError => ({ path, code, message });

/** 请求体的形状。位置和 code 与其他写入端点的 schema 报错同一写法，页面可以按字段标出来。 */
function readChange(body: unknown): ChangeRequest {
  const record = asObject(body);
  const extra = Object.keys(record).find((key) => !CHANGE_KEYS.includes(key));
  if (extra !== undefined) throw validationFailure([field('', 'additionalProperties', `有一项系统不认识，先删掉再存：${extra}`)]);
  const { date, mealType, dishRef, status, planRevision, planBlobSha } = record;
  if (typeof date !== 'string' || cookingWeekStart(date) === null) throw validationFailure([field('/date', 'format', '日期格式应为 2026-10-19')]);
  if (!MEALS.includes(mealType as MealType)) throw validationFailure([field('/mealType', 'enum', '只能选：早餐 / 午餐 / 晚餐')]);
  if (typeof dishRef !== 'string' || !ID_RE.test(dishRef)) throw validationFailure([field('/dishRef', 'pattern', '格式不对，只能用小写字母、数字和短横线')]);
  if (status !== 'done' && status !== 'undone') throw validationFailure([field('/status', 'enum', '只能选：做过 / 撤销')]);
  // 勾选依据的两项都必带：没看到计划就不能确认。
  const seen = (value: unknown, path: '/planRevision' | '/planBlobSha', what: string): string => {
    if (value === undefined) throw validationFailure([field(path, 'required', `要带上勾选时看到的${what}`)]);
    if (typeof value !== 'string' || !FULL_REVISION.test(value)) throw validationFailure([field(path, 'pattern', `${what}的格式不对，请重新打开实做记录`)]);
    return value;
  };
  return { date, mealType: mealType as MealType, dishRef, status, planRevision: seen(planRevision, '/planRevision', '菜单版本'), planBlobSha: seen(planBlobSha, '/planBlobSha', '菜单内容指纹') };
}

/** 这一格必须在那个版本的计划里，且能读到菜谱、建立稳定身份；否则不能确认。 */
async function resolveSlot(
  gh: Repository, snapshots: ReturnType<typeof createSnapshots>, revision: string, planId: string, change: ChangeRequest,
): Promise<Pick<CookingChange, 'recipeKey' | 'recipeVersion'>> {
  const plan = await readPlan(gh, await snapshots.entry(revision, planFile(planId)));
  const row = plan.meals.find((meal) => meal.date === change.date && meal.mealType === change.mealType && meal.dishRef === change.dishRef);
  if (!row) {
    const day = plan.meals.some((meal) => meal.date === change.date);
    const meal = day && plan.meals.some((item) => item.date === change.date && item.mealType === change.mealType);
    throw fail('invalid_selection', { path: day ? (meal ? '/dishRef' : '/mealType') : '/date', message: '这一格不在这版菜单计划里，请刷新后重试' });
  }
  const dish = await snapshots.dish(revision, change.dishRef);
  const recipeKey = dish ? recipeKeyOf(dish, change.dishRef) : null;
  if (!recipeKey) throw fail('unresolved_reference', { path: '/dishRef', message: '这道菜的菜谱资料不可用，暂时不能确认' });
  return { recipeKey, recipeVersion: dish ? recipeVersionOf(dish) : null };
}

/** POST /cooking-logs/:planId */
export async function handleCookingLogWrite(ctx: Ctx): Promise<unknown> {
  const planId = assertId(ctx.params.planId ?? '');
  const change = readChange(ctx.body);
  const precondition = writePrecondition(ctx.request.headers);
  const gh = githubClient(ctx);
  const path = logFile(planId);

  // 在保存条件下读出当前记录，据此算出目标内容；提交时同一个条件会再核一次。
  const head = await gh.getHeadSha();
  const current = await gh.getFile(path, head);
  checkPrecondition(precondition, current);
  let base = emptyCookingLog(planId);
  if (current) {
    const stored = parseLogText(current.text);
    if (stored.planId !== planId) throw fail('invalid_source', { path: `${path}#/planId` });
    base = stored;
  }
  const snapshots = createSnapshots(gh);
  const planBlobAt = async (at: string): Promise<string | null> => (await snapshots.entry(at, planFile(planId)))?.sha ?? null;
  const stale = () => fail('conflict', { path: '/planBlobSha', message: '菜单计划已更新，请按最新菜单重新勾选' });
  // 勾选所依据的那一版计划：提交必须仍在历史可达范围内，内容必须就是看到的这一份（blobSha 相同）。
  // 不可达时错误指向请求里的那个字段。
  const seenPlan = async (at: string): Promise<string> => {
    let revision: string;
    try { revision = await resolveRevision(gh, at, change.planRevision); }
    catch (error) {
      if (error instanceof HttpError && error.errors[0]?.code === 'revision_unavailable') throw fail('revision_unavailable', { path: '/planRevision' });
      throw error;
    }
    if (await planBlobAt(revision) !== change.planBlobSha) throw stale();
    return revision;
  };
  // 新确认只落在当前保存的菜单上：计划后来改过，迟到的旧勾选一律拒绝。撤销历史记录不受此限。
  const onCurrentMenu = async (at: string): Promise<void> => {
    if (change.status === 'done' && await planBlobAt(at) !== change.planBlobSha) throw stale();
  };
  const revision = await seenPlan(head);
  await onCurrentMenu(head);
  const identity = await resolveSlot(gh, snapshots, revision, planId, change);
  const applied = applyCookingState(base, { ...change, ...identity, planRevision: revision }, change.status, new Date(ctx.rt.now()).toISOString());
  const error = cookingLogError(applied.log);
  if (error !== null) throw fail('invalid_source', { path: error });

  let outcome: { commit: string; blobSha: string | null; unchanged: boolean };
  if (applied.changed) {
    outcome = await commitSingleFile(gh, {
      path, bytes: new TextEncoder().encode(stableSerialize(applied.log)),
      subject: (exists) => `data(cooking-log): ${exists ? '更新' : '新增'} ${planId}`,
      role: ctx.role, endpoint: ctx.endpointConcrete, ifMatch: null, precondition,
      // 并发落后时换了提交：计划版本是否仍可达、内容是否仍是这一份、当前菜单是否没变，都对着新提交再核一次。
      verify: async (attemptHead) => { await seenPlan(attemptHead); await onCurrentMenu(attemptHead); },
    });
  } else {
    outcome = { commit: head, blobSha: current?.sha ?? null, unchanged: true };
  }
  const { stored } = await readLogs(gh, outcome.commit, planId);
  const leaderboard = await namedLeaderboard(gh, outcome.commit, stored.flatMap((item) => item.log.records));
  const log = { blobSha: outcome.blobSha, records: applied.log.records };
  // 页面按请求里的那一版计划画格子，离开菜单的记录也按它算。
  const cells = await buildCells(snapshots, revision, await readPlan(gh, await snapshots.entry(revision, planFile(planId))));
  return {
    ok: true, commit: outcome.commit, blobSha: outcome.blobSha, unchanged: outcome.unchanged, warnings: ctx.warnings,
    revision, record: applied.record, log, records: log.records, leaderboard,
    offMenu: await offMenuRecords(gh, snapshots, outcome.commit, planId, log.records, cells),
  };
}
