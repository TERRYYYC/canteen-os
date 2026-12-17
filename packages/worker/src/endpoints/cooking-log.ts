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
 * 同一次的连点、重试、刷新、重新发布都只计一次。
 *
 * 读取上限同时是写入上限：读不出来的文件（单个超过 256 KiB，或文件多于 500 个）写入也不许造出来，
 * 越界就零提交。接受了的确认还始终撤销得了：撤销会让文件长一点，所以接受一次确认之前，先把所有已确认的格
 * 全部撤销之后的大小也量一遍，那也得在上限之内。写入的回执只由提交之前读到的内容和这次提交的结果组成，不在提交之后再读一遍全库：
 * 全库读不了（别的计划的文件数越界）不会把一次已经落盘的保存说成失败。
 *
 * 权限在 auth.ts 的矩阵里：仅 chef / admin，不进本机团队绑定对采购的放宽名单；而且只在本机仓库绑定
 * （私有存储）下开放，托管部署对任何角色都是关闭的，一次仓库都不读。
 *
 * 备料勾选住在采购清单里，排菜和发布写的是计划与发布资料，都不经过这里，也不会生成记录。
 */
import type { AnyDish, AnyMenuPlan, CookingLog, CookingRecord, CookingStatus, I18nString, MealType } from '@canteenos/core';
import {
  applyCookingState, cookingExport, cookingLeaderboard, cookingLogAllUndone, cookingLogError, cookingWeekStart, cookingWeeksOf,
  emptyCookingLog, recipeKeyOf, recipeVersionOf,
} from '@canteenos/core';
import type { Ctx } from '../context.js';
import { githubClient } from '../context.js';
import type { Repository, TreeEntry } from '../github.js';
import { fail, HttpError, validationFailure } from '../http.js';
import { ID_RE } from '../paths.js';
import { writePrecondition } from '../preconditions.js';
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
/** 读取和写入共用的上限。读：超过的文件不读；写：会越界的保存不提交。 */
const MAX_LOG_FILES = 500;
const MAX_LOG_BYTES = 256 * 1024;
const TOO_MANY_FILES = '实做记录的文件太多了，这次没有保存';
const TOO_LARGE_FILE = '这份计划的实做记录太大了，这次没有保存';
const TOO_LARGE_TO_UNDO = '这份计划的实做记录快到上限，再确认就给撤销留不出位置，这次确认没有保存';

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
/**
 * 已不在这版菜单格子里的实做记录（换菜之后留下的）：仍是做过、仍计次；带着它那一版计划的 blobSha，页面据此撤销。
 * name 是确认当时显示的菜名（见 recordedName）：逐条认历史行时要分得出是哪一道菜。
 */
interface OffMenuRecord { record: CookingRecord; planBlobSha: string | null; name: I18nString | null }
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
  const dishAt = async (path: string, sha: string): Promise<AnyDish | null> => remember(sha, async () => {
    try { return parseSource(await gh.getBlobText(sha), 'dish', path) as AnyDish; }
    catch (error) {
      // 单个菜谱文件坏了只让这一格读不到，不拖垮整张表。
      if (error instanceof HttpError && error.errors.every((one) => one.code === 'invalid_source')) return null;
      throw error;
    }
  });
  const dish = async (revision: string, dishRef: string): Promise<AnyDish | null> => {
    const path = dishFile(dishRef), item = await entry(revision, path);
    if (!item || item.type !== 'blob' || item.mode !== '100644') return null;
    return dishAt(path, item.sha);
  };
  return { tree, entry, dish, dishAt, gh };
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

/** 一份已存的记录文件；'too_large' 是超过读取上限，读不出来，但不是数据坏了。 */
type StoredText = CookingLog | 'too_large' | null;

async function readStoredLog(gh: Repository, item: TreeEntry): Promise<StoredText> {
  if (item.type !== 'blob' || item.mode !== '100644') return null;
  return remember(item.sha, async (): Promise<CookingLog | 'too_large' | null> => {
    const bytes = await gh.getBlobBytes(item.sha);
    if (bytes.length > MAX_LOG_BYTES) return 'too_large';
    try { return parseLogText(new TextDecoder().decode(bytes)); }
    catch (error) {
      if (error instanceof HttpError && error.errors.every((one) => one.code === 'invalid_source')) return null;
      throw error;
    }
  });
}

/**
 * head 上的全部实做记录，以及记录文件的个数。strictPlanId 是本次请求自己那份计划：它坏了或读不出来
 * 必须报错，不能在坏数据上继续写；别的计划的坏文件不进榜单，记入 skipped 让页面如实说明。
 */
async function readLogs(snapshots: ReturnType<typeof createSnapshots>, head: string, strictPlanId: string | null) {
  const files = (await snapshots.tree(head)).filter((item) => LOG_FILE_RE.test(item.path));
  if (files.length > MAX_LOG_FILES) throw fail('too_large', { message: TOO_MANY_FILES });
  const stored: StoredLog[] = [];
  let skipped = 0;
  for (const item of files) {
    const planId = LOG_FILE_RE.exec(item.path)![1]!;
    const log = await readStoredLog(snapshots.gh, item);
    if (log === 'too_large') {
      if (planId === strictPlanId) throw fail('too_large', { path: item.path, message: TOO_LARGE_FILE });
      skipped += 1;
      continue;
    }
    if (!log || log.planId !== planId) {
      if (planId === strictPlanId) throw fail('invalid_source', { path: item.path });
      skipped += 1;
      continue;
    }
    stored.push({ planId, sha: item.sha, log });
  }
  return { stored, count: files.length, skipped };
}

/**
 * 次数榜用的菜名：按它各个固定引用依次找，先找 head 上的，再找它那一版计划的。菜名只用于显示，读不到不影响次数。
 * 榜单按稳定身份汇总、显示现在的名字，所以不走 recordedName：别人改了菜名，榜上跟着改。
 */
async function recordName(
  snapshots: ReturnType<typeof createSnapshots>, head: string, record: CookingRecord,
): Promise<I18nString | null> {
  for (const ref of record.refs) {
    const dish = await snapshots.dish(head, ref.dishRef) ?? await snapshots.dish(record.planRevision, ref.dishRef);
    if (dish) return dish.name;
  }
  return null;
}

/**
 * 记录所说的那些版本，一次问清：哪些版本还在 head 的历史里，那一版上各道菜的菜谱文件（和 beside 里点名的文件）各是哪个 blob。
 * 每个版本只问它这一版实际要读的路径：在这一版上确认过的各条记录的各个固定引用的菜谱（beside 的文件每个版本都附上）。
 * 不把所有版本和所有菜谱交叉配对：合同上限内 21,000 个版本、1,800 道菜是 3,780 万对，本机 Worker 的堆撑不住，导出没有应答。
 * 同一版确认过多道菜、一条记录带多个引用的，这一版上的路径都归齐，取名时依次找得到，一个不漏。
 * 逐条看历史行和导出行都要「确认当时那一版」，而多年记录有几千条：仓库适配器一批回答（本机适配器固定开几次 git），
 * 逐条去问在 104 周、4,368 条记录上要两分钟，网页等不了。
 */
async function confirmationHistory(
  snapshots: ReturnType<typeof createSnapshots>, gh: Repository, head: string, records: readonly CookingRecord[], beside: readonly string[] = [],
): Promise<{
  /** 一条记录所说的那一版上某个文件的 blob；那一版已不在历史里，或那一版上没有这个文件，是 null。 */
  blob(record: CookingRecord, path: string): string | null;
  /**
   * 一条记录确认当时显示的菜名：按原确认那一版和它的各个固定引用依次找，不跟着别人后来的改名走——同餐两道菜被改成同名之后，
   * 历史里仍分得出哪一条是哪一道。那一版已不在历史里，或者那一版上找不到这个引用，才退到 head 上的现名。
   * 菜名只用于显示，读不到不影响次数。
   */
  name(record: CookingRecord): Promise<I18nString | null>;
}> {
  const wanted = new Map<string, Set<string>>();
  for (const record of records) {
    let paths = wanted.get(record.planRevision);
    if (!paths) wanted.set(record.planRevision, (paths = new Set(beside)));
    for (const ref of record.refs) paths.add(dishFile(ref.dishRef));
  }
  const files = await gh.filesAt(head, new Map([...wanted].map(([revision, paths]) => [revision, [...paths]])));
  return {
    blob: (record, path) => files.get(record.planRevision)?.get(path) ?? null,
    async name(record) {
      const at = files.get(record.planRevision);
      for (const ref of record.refs) {
        const path = dishFile(ref.dishRef);
        const blob = at?.get(path) ?? null;
        const dish = (blob ? await snapshots.dishAt(path, blob) : null) ?? await snapshots.dish(head, ref.dishRef);
        if (dish) return dish.name;
      }
      return null;
    },
  };
}

/** 榜上每一道菜最近一次改动的那条记录：菜名取它的。 */
function newestPerRecipe(records: readonly CookingRecord[]): Map<string, CookingRecord> {
  const latest = new Map<string, CookingRecord>();
  for (const record of records) {
    const seen = latest.get(record.recipeKey);
    if (!seen || record.updatedAt > seen.updatedAt) latest.set(record.recipeKey, record);
  }
  return latest;
}

/**
 * 次数榜带上菜名。菜名只用于显示：读视图和导出里读不到的错照常抛出（strict）；
 * 保存回执里读不到就是 null，一次已经落盘的保存不因为取名失败而报错。
 */
async function namedLeaderboard(
  snapshots: ReturnType<typeof createSnapshots>, head: string, records: readonly CookingRecord[], strict: boolean,
): Promise<{ recipeKey: string; count: number; name: I18nString | null }[]> {
  if (strict) await snapshots.tree(head);
  const latest = newestPerRecipe(records);
  return Promise.all(cookingLeaderboard(records).map(async (rank) => {
    const found = await recordName(snapshots, head, latest.get(rank.recipeKey)!).catch((error: unknown) => {
      if (strict) throw error;
      return null;
    });
    return { ...rank, name: found };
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

/**
 * 记录里已不在这些格子中的：仍是 done 的才列出，并找出它那一版计划的 blobSha（那一版不在历史里时为 null）。
 * 那一版已经读不到：记录照常列出，只是不能从这里撤销，菜名退到现名。
 */
async function offMenuRecords(
  snapshots: ReturnType<typeof createSnapshots>, gh: Repository, head: string, planId: string,
  records: readonly CookingRecord[], cells: ReadonlyMap<string, GridSlot>,
): Promise<OffMenuRecord[]> {
  const offMenu: OffMenuRecord[] = [];
  for (const record of records) {
    const onMenu = cells.has(cellKey(record.date, record.mealType, record.recipeKey, record.refs[0]!.dishRef));
    if (record.status !== 'done' || onMenu) continue;
    offMenu.push({ record, planBlobSha: null, name: null });
  }
  if (!offMenu.length) return offMenu;
  const plan = planFile(planId);
  const history = await confirmationHistory(snapshots, gh, head, offMenu.map((entry) => entry.record), [plan]);
  for (const entry of offMenu) {
    entry.planBlobSha = history.blob(entry.record, plan);
    entry.name = await history.name(entry.record);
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

  const { stored, skipped } = await readLogs(snapshots, head, planId);
  const own = stored.find((item) => item.planId === planId);
  const records = own?.log.records ?? [];
  const leaderboard = await namedLeaderboard(snapshots, head, stored.flatMap((item) => item.log.records), true);
  return {
    ok: true, commit: head, revision, planBlobSha: planEntry?.sha ?? null,
    plan: { id: planId, name: plan.name ?? null, weeks: cookingWeeksOf(plan.meals.map((meal) => meal.date)) },
    slots,
    log: { blobSha: own?.sha ?? null, records },
    leaderboard,
    offMenu: await offMenuRecords(snapshots, gh, head, planId, records, cells),
    skipped,
  };
}

/**
 * GET /cooking-logs：所有计划的逐次明细与次数榜。JSON 原样下载，CSV 由页面用同一个 core 函数从这份数据生成。
 * 逐条的菜名是确认当时显示的那一个，不跟着后来的改名走；导出是原始依据，要能对回当时确认的是哪道菜。
 * 几千条记录问一次仓库（confirmationHistory）：页面下载这两个文件的请求有时限。
 */
export async function handleCookingLogExport(ctx: Ctx): Promise<unknown> {
  const gh = githubClient(ctx);
  const head = await gh.getHeadSha();
  const snapshots = createSnapshots(gh);
  const { stored, skipped } = await readLogs(snapshots, head, null);
  await snapshots.tree(head);
  const all = stored.flatMap(({ planId, log }) => log.records.map((record) => ({ planId, record })));
  const history = await confirmationHistory(snapshots, gh, head, all.map((row) => row.record));
  const rows = [];
  for (const { planId, record } of all) rows.push({ ...record, planId, name: await history.name(record) });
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

/**
 * 请求指的那一行必须在那个版本的计划里；它所在的格子要能读到菜谱、建立稳定身份，否则不能确认。
 * 返回整个格子：确认记下的是这一餐当时的各个固定引用，不只是被点到的那一行。
 */
async function resolveCell(
  gh: Repository, snapshots: ReturnType<typeof createSnapshots>, revision: string, planId: string, change: ChangeRequest,
): Promise<GridSlot & { recipeKey: string }> {
  const plan = await readPlan(gh, await snapshots.entry(revision, planFile(planId)));
  if (!plan.meals.some((meal) => meal.date === change.date && meal.mealType === change.mealType && meal.dishRef === change.dishRef)) {
    const day = plan.meals.some((meal) => meal.date === change.date);
    const meal = day && plan.meals.some((item) => item.date === change.date && item.mealType === change.mealType);
    throw fail('invalid_selection', { path: day ? (meal ? '/dishRef' : '/mealType') : '/date', message: '这一格不在这版菜单计划里，请刷新后重试' });
  }
  const dish = await snapshots.dish(revision, change.dishRef);
  const recipeKey = dish ? recipeKeyOf(dish, change.dishRef) : null;
  if (!recipeKey) throw fail('unresolved_reference', { path: '/dishRef', message: '这道菜的菜谱资料不可用，暂时不能确认' });
  const cells = await buildCells(snapshots, revision, plan);
  return cells.get(cellKey(change.date, change.mealType, recipeKey, change.dishRef)) as GridSlot & { recipeKey: string };
}

/** POST /cooking-logs/:planId */
export async function handleCookingLogWrite(ctx: Ctx): Promise<unknown> {
  const planId = assertId(ctx.params.planId ?? '');
  const change = readChange(ctx.body);
  const precondition = writePrecondition(ctx.request.headers);
  const gh = githubClient(ctx);
  const path = logFile(planId);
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
  // 写入所依据的那个提交上，计划文件的指纹。写入不动计划文件，所以它也是提交之后的指纹。
  let currentPlanBlob: string | null = null;
  // 新确认只落在当前保存的菜单上：计划后来改过，迟到的旧勾选一律拒绝。撤销历史记录不受此限。
  const onCurrentMenu = (): void => {
    if (change.status === 'done' && currentPlanBlob !== change.planBlobSha) throw stale();
  };

  // 当前记录和全库都在这一个提交上读出来：保存条件、文件数上限和回执里的次数榜都据此。
  const head = await gh.getHeadSha();
  let { stored, count } = await readLogs(snapshots, head, planId);
  const own = stored.find((item) => item.planId === planId);
  // 与 commitSingleFile 同一条保存条件：先在这里核，核不过就不往下读计划。
  if ('create' in precondition ? own !== undefined : own?.sha !== precondition.match) throw fail('conflict');

  /** 对着提交 at 把勾选依据核一遍。basisHead 记最后一次核对所在的提交：回执里的全库和计划指纹都按它。 */
  let basisHead = head;
  const check = async (at: string): Promise<string> => {
    basisHead = at;
    currentPlanBlob = await planBlobAt(at);
    const revision = await seenPlan(at);
    onCurrentMenu();
    return revision;
  };
  const revision = await check(head);
  const cell = await resolveCell(gh, snapshots, revision, planId, change);
  const now = new Date(ctx.rt.now()).toISOString();
  const applied = applyCookingState(own?.log ?? emptyCookingLog(planId),
    { date: cell.date, mealType: cell.mealType, recipeKey: cell.recipeKey, refs: cell.refs, planRevision: revision },
    change.status, now);
  const error = cookingLogError(applied.log);
  if (error !== null) throw fail('invalid_source', { path: error });

  let outcome: { commit: string; blobSha: string | null; unchanged: boolean };
  if (!applied.changed) {
    outcome = { commit: head, blobSha: own?.sha ?? null, unchanged: true };
  } else {
    const bytes = new TextEncoder().encode(stableSerialize(applied.log));
    // 接受了的确认要始终撤销得了。撤销会让文件长一点（done 换成 undone、修订号加长），所以接受一次确认之前，
    // 先量这份记录把所有已确认的格全部撤销之后的大小——那是它以后最大的时候——也得在上限之内。
    const undoneBytes = change.status === 'done' ? new TextEncoder().encode(stableSerialize(cookingLogAllUndone(applied.log, now))).length : 0;
    // 写入和读取用同一条上限：这次保存会让文件超过读取上限，就不提交。
    const withinLimits = (): void => {
      if (bytes.length > MAX_LOG_BYTES) throw fail('too_large', { path: '/status', message: TOO_LARGE_FILE });
      if (undoneBytes > MAX_LOG_BYTES) throw fail('too_large', { path: '/status', message: TOO_LARGE_TO_UNDO });
      if (count + (own ? 0 : 1) > MAX_LOG_FILES) throw fail('too_large', { path: '/status', message: TOO_MANY_FILES });
    };
    withinLimits();
    outcome = await commitSingleFile(gh, {
      path, bytes,
      subject: (exists) => `data(cooking-log): ${exists ? '更新' : '新增'} ${planId}`,
      role: ctx.role, endpoint: ctx.endpointConcrete, ifMatch: null, precondition,
      // 并发落后时换了提交：全库换成新提交上的（同一份计划只会由本请求推进，保存条件已保证），文件数、
      // 计划版本是否仍可达、内容是否仍是这一份、当前菜单是否没变，都对着新提交再核一次。
      verify: async (attemptHead) => {
        if (attemptHead !== head) {
          const again = await readLogs(snapshots, attemptHead, planId);
          stored = again.stored;
          count = again.count;
        }
        withinLimits();
        await check(attemptHead);
      },
    });
  }

  // 回执只由提交之前读到的内容和这次提交的结果组成：别的计划的记录是提交之前读到的，这一份换成刚写的。
  const others = stored.filter((item) => item.planId !== planId).flatMap((item) => item.log.records);
  return {
    ok: true, commit: outcome.commit, blobSha: outcome.blobSha, unchanged: outcome.unchanged, warnings: ctx.warnings,
    record: applied.record, records: applied.log.records,
    leaderboard: await namedLeaderboard(snapshots, basisHead, [...others, ...applied.log.records], false),
    // 页面据此判断它画着的那一版菜单在这次提交之后是不是仍是最新。
    planBlobSha: currentPlanBlob,
  };
}
