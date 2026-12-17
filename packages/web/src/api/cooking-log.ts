/**
 * 实做记录的接口客户端（ADR-0013 §5）：只对应三个端点，不带缓存、不重试、不存任何东西。
 * 读写都走同一个已登录的传输层；响应在这里核过形状，核不过的一律 bad_response，不交给页面。
 *
 *   view(planId, {revision?})            一份计划在某一版下的格子、记录和次数榜
 *   setRecord(planId, change, condition) 把一格写成目标状态；condition 是保存条件（新建 / 更新）
 *   exportAll()                          所有计划的逐次明细与次数榜（导出的数据源）
 */
import { cookingLeaderboard, cookingLogError, cookingWeekStart } from '@canteenos/core';
import type { CookingExport, CookingRecord, CookingStatus, I18nString, MealType } from '@canteenos/core';
import { ApiError } from './types';
import type { ApiMode, WriteCondition } from './types';
import { HttpTransport, conditionHeaders } from './transport';
import type { HttpApiOptions } from './transport';

/** 页面上的一格。recipeKey 为 null 表示读不到菜谱或它的身份：只能看，不能确认。refs 是这一格在计划里的各行。 */
export interface CookingSlot {
  date: string; mealType: MealType; dishRef: string; recipeKey: string | null; recipeVersion: number | null; name: I18nString | null;
  refs: { dishRef: string; recipeVersion: number | null }[];
}
export interface CookingRank { recipeKey: string; count: number; name: I18nString | null }
/**
 * 已不在这版菜单格子里的实做记录：仍是做过、仍计次。planBlobSha 是它那一版计划的指纹，撤销时带回；那一版读不到为 null。
 * name 是确认当时显示的菜名（Worker 按记录自己的 planRevision 和固定引用解析）：读不到菜谱为 null，页面退回次数榜上的现名。
 */
export interface OffMenuCookingRecord { record: CookingRecord; planBlobSha: string | null; name: I18nString | null }
export interface CookingLogView {
  commit: string;
  /** 格子所依据的菜单版本 */
  revision: string;
  /** 这个版本里计划文件的指纹：勾选时原样带回，Worker 据此拒绝迟到的旧勾选 */
  planBlobSha: string;
  plan: { id: string; name: I18nString | null; weeks: string[] };
  slots: CookingSlot[];
  /** 记录文件的修订；还没确认过为 null（新建用 If-None-Match） */
  blobSha: string | null;
  records: CookingRecord[];
  leaderboard: CookingRank[];
  offMenu: OffMenuCookingRecord[];
  /** 读不出来的别的计划的记录文件数 */
  skipped: number;
}
/** 一次勾选：这一格，加上勾选时看到的那一版计划，和目标状态。 */
export interface CookingChange { date: string; mealType: MealType; dishRef: string; planRevision: string; planBlobSha: string; status: CookingStatus }
/**
 * 一次保存的回执：这次提交、记录文件现在的修订、这份计划现在的记录和次数榜。它只由提交之前的读取和这次提交
 * 的结果组成。planBlobSha 是这次提交之后计划文件的指纹：写入不动计划，它和页面画着的那一版不同，就是别人改了菜单。
 */
export interface CookingWriteResult {
  commit: string; blobSha: string | null; unchanged: boolean; warnings: string[]; planBlobSha: string | null;
  records: CookingRecord[]; leaderboard: CookingRank[];
}
export interface CookingExportResult extends CookingExport { skipped: number }
export interface CookingViewOptions { revision?: string }
export interface CookingLogApi {
  readonly mode: ApiMode;
  sessionKey(): number;
  hasSessionToken(): boolean;
  peekSessionKey(): number | null;
  view(planId: string, opts?: CookingViewOptions): Promise<CookingLogView>;
  setRecord(planId: string, change: CookingChange, condition: WriteCondition): Promise<CookingWriteResult>;
  exportAll(): Promise<CookingExportResult>;
  dispose(): void;
}
export interface CookingLogApiOptions extends HttpApiOptions {}

const SHA = /^[0-9a-f]{40}$/;
const ID = /^[a-z][a-z0-9-]*$/;
const RECIPE_KEY = /^(?:recipe:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|dish:[a-z][a-z0-9-]*)$/;
/** 真实存在的日期（2026-02-30、2026-13-01 不算） */
const isDate = (value: unknown): value is string => typeof value === 'string' && cookingWeekStart(value) !== null;
const MEALS: readonly string[] = ['breakfast', 'lunch', 'dinner'];
const invalid = () => new ApiError(502, 'bad_response', '');
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isSha = (value: unknown): value is string => typeof value === 'string' && SHA.test(value);

function readPlanId(planId: string): string {
  if (!ID.test(planId)) throw new ApiError(400, 'bad_id', '');
  return planId;
}
function readRevision(revision: string): string {
  if (!SHA.test(revision)) throw new ApiError(400, 'invalid_revision', '');
  return revision;
}
/** 三语里真有的那几种；没有或一个都没有算没有名字。 */
function readName(value: unknown): I18nString | null {
  if (value === null || value === undefined) return null;
  if (!isObject(value)) throw invalid();
  const name: I18nString = {};
  for (const key of ['zh', 'en', 'uk'] as const) if (typeof value[key] === 'string') name[key] = value[key];
  return Object.keys(name).length ? name : null;
}
/** 一组记录按整份记录文件的规则核：字段之间的身份一致、同一格不重复。 */
function readRecords(value: unknown, planId: string): CookingRecord[] {
  if (!Array.isArray(value) || cookingLogError({ cookingLogVersion: '1', planId, records: value }) !== null) throw invalid();
  return value as CookingRecord[];
}
function readRanks(value: unknown): CookingRank[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map((item) => {
    if (!isObject(item) || typeof item.recipeKey !== 'string' || !RECIPE_KEY.test(item.recipeKey) || !isCount(item.count) || item.count < 1) throw invalid();
    return { recipeKey: item.recipeKey, count: item.count, name: readName(item.name) };
  });
}
function readOffMenu(value: unknown, planId: string): OffMenuCookingRecord[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map((item) => {
    if (!isObject(item)) throw invalid();
    const record = readRecords([item.record], planId)[0];
    // 离开菜单格子的只会是仍是 done 的记录；那一版读不到指纹就是 null，页面据此不给撤销。
    if (!record || record.status !== 'done' || !(item.planBlobSha === null || isSha(item.planBlobSha))) throw invalid();
    return { record, planBlobSha: item.planBlobSha, name: readName(item.name) };
  });
}
function readResult(body: unknown, planId: string): CookingWriteResult {
  if (!isObject(body) || body.ok !== true || !isSha(body.commit) || typeof body.unchanged !== 'boolean'
    || !(body.blobSha === null || isSha(body.blobSha)) || !(body.planBlobSha === null || isSha(body.planBlobSha))
    || !Array.isArray(body.warnings) || !body.warnings.every((w) => typeof w === 'string')) throw invalid();
  return {
    commit: body.commit, blobSha: body.blobSha, unchanged: body.unchanged, warnings: body.warnings as string[], planBlobSha: body.planBlobSha,
    records: readRecords(body.records, planId), leaderboard: readRanks(body.leaderboard),
  };
}

class CookingHttpApi implements CookingLogApi {
  readonly mode: ApiMode;
  private readonly transport: HttpTransport;
  constructor(base: string, opts: CookingLogApiOptions) {
    const origin = base.trim();
    this.mode = origin ? 'real' : 'unconfigured';
    this.transport = new HttpTransport(origin, opts);
  }
  sessionKey(): number { return this.transport.sessionKey(); }
  hasSessionToken(): boolean { return this.transport.hasSessionToken(); }
  peekSessionKey(): number | null { return this.transport.peekSessionKey(); }
  dispose(): void { this.transport.dispose(); }

  async view(planId: string, opts: CookingViewOptions = {}): Promise<CookingLogView> {
    readPlanId(planId);
    const revision = opts.revision === undefined ? '' : `?revision=${readRevision(opts.revision)}`;
    const body = await this.transport.request<Record<string, unknown>>({ method: 'GET', path: `/cooking-logs/${encodeURIComponent(planId)}${revision}` });
    if (!isObject(body) || body.ok !== true || !isSha(body.commit) || !isSha(body.revision) || !isSha(body.planBlobSha)) throw invalid();
    const plan = body.plan;
    if (!isObject(plan) || plan.id !== planId || !Array.isArray(plan.weeks) || !plan.weeks.every(isDate)) throw invalid();
    if (!Array.isArray(body.slots)) throw invalid();
    const slots: CookingSlot[] = body.slots.map((item) => {
      if (!isObject(item) || !isDate(item.date) || typeof item.mealType !== 'string' || !MEALS.includes(item.mealType)
        || typeof item.dishRef !== 'string' || !ID.test(item.dishRef) || !(item.recipeKey === null || typeof item.recipeKey === 'string' && RECIPE_KEY.test(item.recipeKey))
        || !(item.recipeVersion === null || isCount(item.recipeVersion) && item.recipeVersion >= 1) || !Array.isArray(item.refs)) throw invalid();
      return {
        date: item.date, mealType: item.mealType as MealType, dishRef: item.dishRef, recipeKey: item.recipeKey as string | null,
        recipeVersion: item.recipeVersion as number | null, name: readName(item.name),
        refs: item.refs.map((ref) => {
          if (!isObject(ref) || typeof ref.dishRef !== 'string' || !ID.test(ref.dishRef) || !(ref.recipeVersion === null || isCount(ref.recipeVersion) && ref.recipeVersion >= 1)) throw invalid();
          return { dishRef: ref.dishRef, recipeVersion: ref.recipeVersion as number | null };
        }),
      };
    });
    const log = body.log;
    if (!isObject(log) || !(log.blobSha === null || isSha(log.blobSha)) || !isCount(body.skipped)) throw invalid();
    return {
      commit: body.commit, revision: body.revision, planBlobSha: body.planBlobSha,
      plan: { id: planId, name: readName(plan.name), weeks: plan.weeks as string[] },
      slots, blobSha: log.blobSha, records: readRecords(log.records, planId),
      leaderboard: readRanks(body.leaderboard), offMenu: readOffMenu(body.offMenu, planId), skipped: body.skipped,
    };
  }

  async setRecord(planId: string, change: CookingChange, condition: WriteCondition): Promise<CookingWriteResult> {
    readPlanId(planId);
    // 保存条件先在本机核形状：不对就一次请求都不发（428 / 400 与 Worker 同码）。
    const result = await this.transport.request<Record<string, unknown>>({
      method: 'POST', path: `/cooking-logs/${encodeURIComponent(planId)}`, json: change, headers: conditionHeaders(condition),
    });
    return readResult(result, planId);
  }

  async exportAll(): Promise<CookingExportResult> {
    const body = await this.transport.request<Record<string, unknown>>({ method: 'GET', path: '/cooking-logs' });
    if (!isObject(body) || body.ok !== true || body.format !== 'canteenos-cooking-log' || body.version !== 1
      || typeof body.generatedAt !== 'string' || Number.isNaN(Date.parse(body.generatedAt)) || !isSha(body.commit) || !isCount(body.skipped)) throw invalid();
    if (!Array.isArray(body.records)) throw invalid();
    const records: CookingExport['records'] = body.records.map((item) => {
      if (!isObject(item) || typeof item.planId !== 'string' || !ID.test(item.planId)) throw invalid();
      const { planId, name, ...record } = item;
      readRecords([record], planId);
      return { ...(record as unknown as CookingRecord), planId, name: readName(name) };
    });
    const leaderboard = readRanks(body.leaderboard).map(({ recipeKey, count }) => ({ recipeKey, count }));
    // 榜单必须能由这份明细重算；对不上就不是一份可核算的导出。
    const recounted = cookingLeaderboard(records);
    if (recounted.length !== leaderboard.length || recounted.some((rank, at) => rank.recipeKey !== leaderboard[at]!.recipeKey || rank.count !== leaderboard[at]!.count)) throw invalid();
    return { format: 'canteenos-cooking-log', version: 1, generatedAt: body.generatedAt, commit: body.commit, records, leaderboard, skipped: body.skipped };
  }
}

export function createCookingLogApi(base: string, opts: CookingLogApiOptions = {}): CookingLogApi {
  return new CookingHttpApi(base, opts);
}
let instance: CookingLogApi | undefined;
export function getCookingLogApi(): CookingLogApi {
  const raw: unknown = import.meta.env.VITE_WORKER_URL;
  return instance ??= createCookingLogApi(typeof raw === 'string' ? raw : '');
}
