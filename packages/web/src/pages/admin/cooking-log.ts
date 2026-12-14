/**
 * 实做记录页（ADR-0013 §5）：#/admin/cooking-log[/<周一>]?plan=<计划>[&revision=<菜单版本>]
 *
 * 按周、日、餐次画勾选表：一格 = 日期 + 餐次 + 稳定菜谱身份。勾上是「那一次做过」，再点是撤销；
 * 没有记录的格就是未确认。备料勾选和计划行数量都不经过这里。换菜后留下的记录单独列出，仍计次、可撤销。
 *
 * 写入只发目标状态，带勾选时看到的那一版计划（提交号和计划文件指纹）和记录修订（新建 If-None-Match、
 * 更新 If-Match）。结果不确定（409、断线、5xx）时先 GET 重读比较：已是目标状态就完成；没到才带新条件
 * 重放一次。所以连点、重试、刷新、换版本都不会多记。
 *
 * 应用内只显示次数，不做趋势、评分或经营分析。只有师傅和管理员能到这里：Worker 的权限矩阵是最终一道，
 * 菜单入口和这里的守卫看的是服务给的「能记实做」标志——本机采购账户共享排菜和发布，但不继承它。
 */
import './cooking-log.css';
import { cookingCsv, cookingWeekDays, cookingWeekStart, shiftIsoDate } from '@canteenos/core';
import type { CookingRecord, CookingStatus, MealType } from '@canteenos/core';
import { getCookingLogApi } from '../../api/cooking-log';
import type { CookingChange, CookingLogView, CookingRank, CookingSlot, CookingWriteResult } from '../../api/cooking-log';
import { isApiError } from '../../api/types';
import type { WriteCondition } from '../../api/types';
import { canRecordCooking } from '../../admin/local-access';
import { apiMessage, busy, errorCard, notice, sessionExpired, topBar } from '../../admin/kit';
import { getAuthSessionVersion, onAuthSessionChange, peekAuthSessionVersion } from '../../admin/token';
import { h, replace } from '../../dom';
import { displayDate, displayDateRange } from '../../display-date';
import { LANG_TAG, pick } from '../../i18n';
import type { Lang } from '../../i18n';
import { localDateIso } from '../../local-date';
import { planHref } from '../../plan-selection';
import type { PageCtx } from '../../types';
import { registerAuxiliaryEdits, type AuxiliaryEditHandle } from '../../view-models/reload-safety';
import { cookingLogHref } from '../cooking-log-link';
import { onDetached } from '../team-ui';

const copy = {
  title: ['实做记录', 'Cooking log', 'Журнал приготування'],
  back: ['返回菜单', 'Back to menu', 'Назад до меню'],
  loading: ['正在读取…', 'Loading…', 'Завантаження…'],
  noPlan: ['先在上方选一份菜单计划。', 'Choose a menu plan above first.', 'Спершу виберіть план меню вище.'],
  badWeek: ['这一周的地址不对。', 'That week address is not valid.', 'Адреса цього тижня неправильна.'],
  open: ['打开实做记录', 'Open the cooking log', 'Відкрити журнал'],
  week: ['周次', 'Week', 'Тиждень'],
  prevWeek: ['上一周', 'Previous week', 'Попередній тиждень'],
  nextWeek: ['下一周', 'Next week', 'Наступний тиждень'],
  currentWeek: ['回到本周', 'Back to this week', 'Повернутися до цього тижня'],
  plannedWeek: ['回到排菜的那一周', 'Go to the planned week', 'До тижня зі стравами'],
  emptyWeek: ['这一周没有排菜。', 'No dishes are planned this week.', 'Цього тижня страв не заплановано.'],
  emptyDay: ['这天没排菜', 'No dishes planned', 'Страв не заплановано'],
  breakfast: ['早餐', 'Breakfast', 'Сніданок'],
  lunch: ['午餐', 'Lunch', 'Обід'],
  dinner: ['晚餐', 'Dinner', 'Вечеря'],
  undone: ['已撤销', 'Undone', 'Скасовано'],
  unavailable: ['菜谱资料读不到，暂时不能确认', 'Recipe unavailable; it cannot be marked yet', 'Рецепт недоступний; позначити поки не можна'],
  saving: ['正在保存…', 'Saving…', 'Зберігається…'],
  board: ['次数榜', 'Times cooked', 'Скільки разів готували'],
  boardEmpty: ['还没有确认过任何一道菜。', 'No dish has been marked as cooked yet.', 'Ще жодної страви не відмічено.'],
  offMenu: ['已不在这版菜单里，仍计为做过', 'No longer on this menu; still counted as cooked', 'Уже немає в цьому меню; досі зараховано'],
  undo: ['撤销', 'Undo', 'Скасувати'],
  exportJson: ['导出 JSON', 'Export JSON', 'Експортувати JSON'],
  exportCsv: ['导出 CSV', 'Export CSV', 'Експортувати CSV'],
  exporting: ['正在导出…', 'Exporting…', 'Експортування…'],
  skipped: ['有 {n} 份计划的实做记录读不出来，次数榜和导出不含它们。',
    'The records of {n} plans could not be read; the counts and exports leave them out.',
    'Записи {n} планів не вдалося прочитати; підсумки й експорт їх не містять.'],
  version: ['菜单版本', 'Menu version', 'Версія меню'],
  older: ['正在看较早的一版菜单，勾选记录始终是当前的。要在最新菜单上勾选，先回到最新版。',
    'You are viewing an earlier menu version; records are always current. To mark on the latest menu, return to it first.',
    'Ви дивитеся старішу версію меню, записи завжди актуальні. Щоб відмітити в актуальному меню, спершу поверніться до нього.'],
  latest: ['回到最新版', 'Back to the latest menu', 'До актуальної версії'],
  gone: ['菜单计划已更新：这一格已不在最新菜单里，没有记下。', 'The menu plan changed: this dish is no longer on the current menu, so it was not marked.',
    'План меню змінився: цієї страви вже немає в актуальному меню, тому її не відмічено.'],
  forbidden: ['只有师傅和管理员能查看和勾选实做记录。', 'Only chefs and admins can view and mark the cooking log.', 'Лише шеф і адміністратори можуть переглядати й відмічати журнал.'],
  badResponse: ['后台回的实做记录读不懂，这一下没有记。请刷新页面再看。', "The back office returned a cooking log that can't be read; nothing was marked. Reload the page and check.",
    'Журнал із сервера не читається; нічого не відмічено. Оновіть сторінку й перевірте.'],
} as const;
type Key = keyof typeof copy;
const text = (lang: Lang, key: Key, params: Record<string, string | number> = {}): string => {
  let line: string = copy[key][lang === 'zh' ? 0 : lang === 'en' ? 1 : 2];
  for (const [name, value] of Object.entries(params)) line = line.replaceAll(`{${name}}`, String(value));
  return line;
};
const MEALS: readonly MealType[] = ['breakfast', 'lunch', 'dinner'];
const REVISION = /^[0-9a-f]{40}$/;
/** 这些状态码是明确拒绝：请求没有落盘的可能，不需要重读核实。 */
const DEFINITE = new Set([400, 401, 403, 404, 422, 428]);

/** 一格的键：日期 + 餐次 + 稳定身份，与 Worker 的格子一一对应。读不到身份的菜各算各的。 */
const cellKey = (cell: { date: string; mealType: MealType; recipeKey: string | null; dishRef: string }): string =>
  `${cell.date}|${cell.mealType}|${cell.recipeKey ?? `unreadable:${cell.dishRef}`}`;
const recordOf = (records: CookingRecord[], key: string): CookingRecord | undefined => records.find((record) => cellKey(record) === key);

/** 导出文件名用本地日期，不用时间戳：师傅找的是「哪一天导出的那份」。 */
export function exportFileName(kind: 'json' | 'csv', isoDate: string): string {
  return `cooking-log${/^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? `-${isoDate}` : ''}.${kind}`;
}

/** 一次要写的目标：菜单上的某一格，或已离开菜单的一条记录（coordinates 是它自己那一版计划）。 */
interface Target { key: string; date: string; mealType: MealType; dishRef: string; onMenu: boolean; coordinates: { revision: string; planBlobSha: string } }

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
function revisionFromHash(): string | null {
  const query = location.hash.split('?')[1];
  const revision = query === undefined ? null : new URLSearchParams(query).get('revision');
  return typeof revision === 'string' && REVISION.test(revision) ? revision : null;
}

export async function render(el: HTMLElement, ctx: PageCtx, rest: string): Promise<void> {
  const lang = ctx.lang;
  const t = (key: Key, params?: Record<string, string | number>) => text(lang, key, params);
  const mealName = (mealType: MealType): string => text(lang, mealType);
  const [week = '', ...extra] = rest.split('/');
  const kitchen = canRecordCooking();
  const chosen = ctx.planId;
  // 入口和分发器已经拦过，这里是最后一道：不是厨房会话就什么都不读。
  if (!kitchen || !chosen || extra.length > 0 || (week !== '' && cookingWeekDays(week) === null)) {
    el.append(h('div', { class: 'adm adm-cooking card', role: 'alert' },
      h('p', {}, !kitchen ? t('forbidden') : !chosen ? t('noPlan') : t('badWeek')),
      kitchen && chosen ? h('a', { class: 'chip solid', href: cookingLogHref(chosen) }, t('open')) : null));
    ctx.setReloadCoverage?.('read-only');
    return;
  }
  const planId = chosen;

  const revision = revisionFromHash();
  const api = getCookingLogApi();
  const session = getAuthSessionVersion();
  const live = () => el.isConnected && peekAuthSessionVersion() === session;
  let view: CookingLogView | null = null;
  let monday = week;
  /** 保存中的格：键 → 目标状态。保存中不能再点，也不多记。 */
  const pending = new Map<string, CookingStatus>();

  const exportButtons = (['json', 'csv'] as const).map((kind) => {
    const button = h('button', { type: 'button', class: 'adm-btn', 'data-cooking-export': kind }, t(kind === 'json' ? 'exportJson' : 'exportCsv'));
    button.addEventListener('click', () => void exportAs(kind, button));
    return button;
  });
  const statusBox = h('div', { class: 'adm-cooking-status' }, h('p', { class: 'muted', role: 'status' }, t('loading')));
  const body = h('div', { class: 'adm-cooking-body' });
  const root = h('div', { class: 'adm adm-cooking', 'data-cooking-log': planId },
    topBar({ back: planHref('menu', '', planId), backLabel: t('back'), title: t('title'), actions: exportButtons }), statusBox, body);
  el.append(root);

  // 保存进行中或结果未核实的时候，整页更新会被拦下；这一页没有未保存的草稿，其余时候可以随时更新。
  let generation = 0;
  const reload: AuxiliaryEditHandle = registerAuxiliaryEdits({
    ownerId: `cooking-log/${planId}/${crypto.randomUUID()}`, identity: { kind: 'cooking-log', id: planId }, boundary: api, operationTracking: 'tickets',
    read: () => ({ generation, dirty: false, phase: 'idle' }),
  });
  ctx.setReloadCoverage?.('tracked');
  const stopAuth = onAuthSessionChange(() => { if (!canRecordCooking()) replace(root); });
  onDetached(el, () => { stopAuth(); reload.dispose(); });

  const warn = (message: string, action?: { label: string; href: string }): void => replace(statusBox, notice({ kind: 'warn', text: message, action }));
  const inform = (message: string): void => replace(statusBox, notice({ kind: 'info', text: message }));
  /** 保存成功后的视图。实做记录不改计划：原本看的就是最新版时，格子依据跟着提交前进，仍是最新版；原本看的是旧版就还是旧版。 */
  const fromWrite = (result: CookingWriteResult): void => {
    const current = view!.revision === view!.commit;
    view = { ...view!, commit: result.commit, revision: current ? result.commit : view!.revision, blobSha: result.blobSha,
      records: result.records, leaderboard: result.leaderboard, offMenu: result.offMenu };
  };
  /** bad_response 在共用文案表里没有条目，落到「连不上后台」并不属实：这里如实说。 */
  const messageOf = (failure: unknown): string => isApiError(failure) && failure.code === 'bad_response' ? t('badResponse') : apiMessage(failure, lang);
  const weekday = (date: string): string => new Intl.DateTimeFormat(LANG_TAG[lang], { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  /** 榜单里有这道菜的名字；不在榜单（从没做过）就退回它的引用。 */
  const nameOf = (recipeKey: string, fallback: string): string => pick(view!.leaderboard.find((rank) => rank.recipeKey === recipeKey)?.name, lang) || fallback;

  function slotNode(slot: CookingSlot): HTMLElement {
    const key = cellKey(slot);
    const record = recordOf(view!.records, key);
    const saving = pending.get(key);
    const state = !slot.recipeKey ? 'unavailable' : saving ? 'pending' : record?.status ?? 'unconfirmed';
    const input = h('input', {
      type: 'checkbox', 'data-cooking-cell': key, 'data-date': slot.date, 'data-meal': slot.mealType, 'data-dish': slot.dishRef,
      'aria-label': `${pick(slot.name, lang) || slot.dishRef} · ${mealName(slot.mealType)} · ${weekday(slot.date)}`,
      disabled: state === 'unavailable' || state === 'pending', 'aria-busy': saving ? 'true' : null,
    });
    input.checked = (saving ?? record?.status) === 'done';
    if (slot.recipeKey) {
      input.addEventListener('click', () => {
        const current = view && recordOf(view.records, key);
        void save({ key, date: slot.date, mealType: slot.mealType, dishRef: slot.dishRef, onMenu: true,
          coordinates: { revision: view!.revision, planBlobSha: view!.planBlobSha } }, current?.status === 'done' ? 'undone' : 'done');
      });
    }
    const note = state === 'undone' ? t('undone') : state === 'unavailable' ? t('unavailable') : state === 'pending' ? t('saving') : null;
    return h('label', { class: 'adm-cooking-slot', 'data-state': state }, input,
      h('span', { class: 'adm-cooking-name' }, pick(slot.name, lang) || slot.dishRef), note === null ? null : h('small', {}, note));
  }

  function paint(): void {
    if (!view) return;
    // 整表重画后把焦点放回原来那一格，键盘连着勾不会掉到页面顶部。
    const focused = (document.activeElement as { dataset?: { cookingCell?: string } } | null)?.dataset?.cookingCell;
    root.setAttribute('data-cooking-week', monday);
    const days = cookingWeekDays(monday)!;
    const inWeek = (date: string): boolean => date >= days[0]! && date <= days[6]!;
    const latest = cookingLogHref(planId, monday, null);
    const nav = h('nav', { class: 'adm-cooking-week', 'aria-label': t('week') },
      h('h3', { class: 'adm-cooking-range' }, displayDateRange(days[0]!, days[6]!, lang)),
      h('a', { class: 'chip', href: cookingLogHref(planId, shiftIsoDate(monday, -7), revision), 'data-cooking-week-link': 'prev' }, t('prevWeek')),
      h('a', { class: 'chip', href: cookingLogHref(planId, shiftIsoDate(monday, 7), revision), 'data-cooking-week-link': 'next' }, t('nextWeek')),
      monday === cookingWeekStart(localDateIso()) ? null
        : h('a', { class: 'chip', href: cookingLogHref(planId, cookingWeekStart(localDateIso()), revision), 'data-cooking-week-link': 'current' }, t('currentWeek')),
      view.plan.weeks.includes(monday) ? null
        : h('a', { class: 'chip accent', href: view.plan.weeks[0] ? cookingLogHref(planId, view.plan.weeks[0], revision) : latest, 'data-cooking-week-link': 'planned' }, t('plannedWeek')));
    const grid = h('div', { class: 'adm-cooking-days' });
    if (!view.slots.some((slot) => inWeek(slot.date))) grid.append(h('p', { class: 'card muted adm-cooking-empty', role: 'status' }, t('emptyWeek')));
    for (const date of days) {
      const daySlots = view.slots.filter((slot) => slot.date === date);
      const day = h('section', { class: 'adm-cooking-day', 'data-date': date, 'aria-labelledby': `adm-cooking-day-${date}` },
        h('h4', { id: `adm-cooking-day-${date}` }, h('span', { class: 'adm-cooking-weekday' }, weekday(date)), h('b', {}, displayDate(date, lang))));
      if (!daySlots.length) day.append(h('p', { class: 'muted adm-cooking-day-empty' }, t('emptyDay')));
      for (const meal of MEALS) {
        const rows = daySlots.filter((slot) => slot.mealType === meal);
        if (rows.length) day.append(h('div', { class: 'adm-cooking-meal' }, h('span', { class: 'adm-cooking-meal-name' }, mealName(meal)), ...rows.map(slotNode)));
      }
      grid.append(day);
    }
    const offMenu = h('section', { class: 'adm-cooking-off-menu', 'data-cooking-off-menu': '', 'aria-labelledby': 'adm-cooking-off-title' },
      h('h3', { id: 'adm-cooking-off-title' }, t('offMenu')));
    for (const { record, planBlobSha } of view.offMenu) {
      const row = h('div', { class: 'adm-cooking-off-row' },
        h('span', {}, `${mealName(record.mealType)} · ${displayDate(record.date, lang)} · ${nameOf(record.recipeKey, record.dishRef)}`));
      if (planBlobSha !== null) {
        const undo = h('button', { type: 'button', class: 'adm-btn adm-btn-ghost adm-cooking-undo', 'data-cooking-undo': '',
          disabled: pending.has(cellKey(record)) }, t('undo'));
        undo.addEventListener('click', () => void save({ key: cellKey(record), date: record.date, mealType: record.mealType, dishRef: record.dishRef, onMenu: false,
          coordinates: { revision: record.planRevision, planBlobSha } }, 'undone'));
        row.append(undo);
      }
      offMenu.append(row);
    }
    const board = h('section', { class: 'adm-cooking-board', 'data-cooking-board': '', 'aria-labelledby': 'adm-cooking-board-title' },
      h('h3', { id: 'adm-cooking-board-title' }, t('board')));
    if (!view.leaderboard.length) board.append(h('p', { class: 'muted' }, t('boardEmpty')));
    else board.append(h('ol', {}, ...view.leaderboard.map((rank: CookingRank) => h('li', { 'data-recipe': rank.recipeKey },
      h('span', {}, nameOf(rank.recipeKey, rank.recipeKey)), h('b', { class: 'adm-cooking-count' }, String(rank.count))))));
    replace(body, nav, grid, view.offMenu.length ? offMenu : null, board,
      h('details', { class: 'adm-cooking-version' }, h('summary', {}, t('version')), h('code', {}, view.revision),
        view.commit !== view.revision ? h('p', {}, t('older')) : null));
    if (focused) body.querySelector<HTMLElement>(`[data-cooking-cell="${focused}"]`)?.focus();
  }

  async function load(): Promise<void> {
    try {
      const next = await api.view(planId, revision === null ? undefined : { revision });
      if (!live()) return;
      view = next;
      // 默认看计划里正在过的这一周；计划不含本周就看排菜的第一周。
      const current = cookingWeekStart(localDateIso());
      monday = week || next.plan.weeks.find((start) => start === current) || next.plan.weeks[0] || current!;
      replace(statusBox);
      ctx.setReloadCoverage?.('tracked');
      paint();
      if (next.skipped > 0) inform(t('skipped', { n: next.skipped }));
    } catch (failure) {
      if (!live()) return;
      if (isApiError(failure) && failure.status === 401) { sessionExpired(el, lang); return; }
      replace(statusBox, errorCard(apiMessage(failure, lang), () => void load()));
      ctx.setReloadCoverage?.('read-only');
    }
  }

  async function reread(at: string | null): Promise<CookingLogView | null> {
    try {
      const fresh = await api.view(planId, at === null ? undefined : { revision: at });
      return live() ? fresh : null;
    } catch { return null; }
  }

  /**
   * 把一格写成目标状态。结果不确定时先重读比较，不用无锁重试：
   *  - 已是目标状态：完成（那一次其实已经生效）。
   *  - 菜单已改：这一格还在最新菜单里就按最新坐标重放一次；已被换走就按最新菜单重画并说明。
   *  - 记录被别人写过：带重读到的修订重放一次。断线或服务故障不自动重发，等下一次点击。
   */
  async function save(target: Target, status: CookingStatus): Promise<void> {
    if (!view || !live() || pending.has(target.key)) return;
    const ticket = reload.beginOperation('write');
    pending.set(target.key, status); generation++; paint();
    const change = (): CookingChange => ({ date: target.date, mealType: target.mealType, dishRef: target.dishRef, status,
      planRevision: target.onMenu ? view!.revision : target.coordinates.revision, planBlobSha: target.onMenu ? view!.planBlobSha : target.coordinates.planBlobSha });
    const condition = (blobSha: string | null): WriteCondition => blobSha === null ? { ifNoneMatch: '*' } : { ifMatch: blobSha };
    const stalePlan = (failure: unknown): boolean => isApiError(failure) && failure.code === 'conflict' && failure.errors[0]?.path === '/planBlobSha';
    const settle = async (failure: unknown): Promise<void> => {
      const conflict = isApiError(failure) && failure.code === 'conflict';
      const planChanged = stalePlan(failure);
      const latest = { label: t('latest'), href: cookingLogHref(planId, monday, null) };
      // 较早那一版里的勾选永远落不到当前菜单上：不重读、不重放，请师傅回到最新版。
      if (planChanged && view!.revision !== view!.commit) { warn(t('older'), latest); return; }
      // 当前视图下计划改了就重读最新版；其余情况重读正在看的那一版。
      const fresh = await reread(planChanged ? null : view!.revision);
      if (!fresh) throw failure;                                      // 重读也失败：按没存下处理，如实提示
      view = fresh;
      if ((recordOf(fresh.records, target.key)?.status ?? 'undone') === status) return;
      if (!conflict) throw failure;
      if (target.onMenu && !fresh.slots.some((slot) => cellKey(slot) === target.key)) { warn(t('gone'), latest); return; }
      fromWrite(await api.setRecord(planId, change(), condition(fresh.blobSha)));
    };
    try {
      try { fromWrite(await api.setRecord(planId, change(), condition(view.blobSha))); }
      catch (caught) {
        if (isApiError(caught) && DEFINITE.has(caught.status)) throw caught;
        reload.markUnknown(ticket);
        await settle(caught);
      }
      reload.settleOperation(ticket, 'completed');
    } catch (caught) {
      reload.settleOperation(ticket, 'failed');
      if (!live()) return;
      if (isApiError(caught) && caught.status === 401) sessionExpired(el, lang);
      else if (!stalePlan(caught)) warn(messageOf(caught));
    } finally {
      pending.delete(target.key); generation++;
      if (live()) paint();
    }
  }

  async function exportAs(kind: 'json' | 'csv', button: HTMLButtonElement): Promise<void> {
    const done = busy(button, t('exporting'));
    try {
      const exported = await api.exportAll();
      if (!live()) return;
      // 下载的就是 Worker 给的那份文档；CSV 由页面用 core 的同一个函数从这份明细生成，二者同源。
      const { skipped, ...file } = exported;
      const blob = kind === 'json'
        ? new Blob([`${JSON.stringify(file, null, 2)}\n`], { type: 'application/json;charset=utf-8' })
        : new Blob([cookingCsv(file.records)], { type: 'text/csv;charset=utf-8' });
      download(blob, exportFileName(kind, localDateIso()));
      if (skipped > 0) inform(t('skipped', { n: skipped }));
    } catch (failure) {
      if (!live()) return;
      if (isApiError(failure) && failure.status === 401) sessionExpired(el, lang);
      else warn(messageOf(failure));
    } finally { done(); }
  }

  await load();
}
