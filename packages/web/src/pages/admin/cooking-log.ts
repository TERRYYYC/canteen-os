/**
 * 实做记录页（ADR-0013 §5）：#/admin/cooking-log[/<周一>]?plan=<计划>[&revision=<菜单版本>]
 *
 * 按周、日、餐次画勾选表：一格 = 日期 + 餐次 + 稳定菜谱身份。勾上是「那一次做过」，再点是撤销；
 * 没有记录的格就是未确认。备料勾选和计划行数量都不经过这里。换菜后留下的记录单独列出，仍计次、可撤销。
 *
 * 写入只发目标状态，带点的时候看到的那一版计划（提交号和计划文件指纹）和记录修订（新建 If-None-Match、
 * 更新 If-Match）。同一时间只有一笔未落定的写入，后点的排队，轮到它时仍按点的时候看到的那一版发出。发出之前先核这一格：
 * 前一笔的重读可能已经让页面知道这一格被别人动过——已是目标状态就是完成；从点的时候起被别人改过就不发。
 * 结果不确定（409、断线、5xx）时先 GET 重读比较：已是目标状态就是完成；菜单被别人改了就按最新菜单重画、
 * 由师傅重新点，不替他确认没看过的菜单；记录被别人写过时，只有这一格自己从点的时候起没被动过才带新修订重发一次。
 * 所以连点、重试、刷新、换版本都不会多记，也不会盖掉别人更新的改动。
 *
 * 保存还没落定时，这一页里的应用内跳转先不走，落定了再前往；页面被卸载（后退、换语言）时排队中的照常发完，
 * 没存下的回到这份计划时说明。
 *
 * 应用内只显示次数，不做趋势、评分或经营分析。只有师傅和管理员能到这里，而且只在本机模式（私有存储）下有入口：
 * Worker 的权限矩阵是最终一道，菜单入口和这里的守卫看的是服务给的「能记实做」标志——本机采购账户共享排菜和发布，
 * 但不继承它；托管部署没有私有存储，Worker 对谁都关闭。
 */
import './cooking-log.css';
import { cookingCsv, cookingWeekDays, cookingWeekStart, shiftIsoDate } from '@canteenos/core';
import type { CookingRecord, CookingStatus, MealType } from '@canteenos/core';
import { getCookingLogApi } from '../../api/cooking-log';
import type { CookingChange, CookingLogView, CookingRank, CookingSlot, CookingWriteResult } from '../../api/cooking-log';
import { ApiError, isApiError } from '../../api/types';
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
  changed: ['菜单计划已更新，已换成最新菜单。刚才那一下没有记下，请看过新菜单后再勾。',
    'The menu plan changed and the latest menu is now shown. That click was not saved; check the new menu and mark again.',
    'План меню змінився, тепер показано актуальне меню. Ту позначку не збережено; перегляньте нове меню й відмітьте знову.'],
  changedUndo: ['菜单计划已更新，已换成最新菜单。刚才的撤销没有保存，看过之后再点一次。',
    'The menu plan changed and the latest menu is now shown. That undo was not saved; check it and click again.',
    'План меню змінився, тепер показано актуальне меню. Скасування не збережено; перегляньте й натисніть ще раз.'],
  raced: ['这一格刚被别人改过，已显示最新状态。确认无误后再点一次。', 'Someone else just changed this cell; the latest state is now shown. Click again once you have checked it.',
    'Хтось щойно змінив цю клітинку; тепер показано актуальний стан. Перевірте й натисніть ще раз.'],
  savingNav: ['正在保存，存好后自动前往。', 'Saving; you will be taken there once everything is saved.', 'Зберігаємо; після збереження перейдемо далі.'],
  stranded: ['离开这一页时有 {n} 下没有存下，请核对后再点：', '{n} of your clicks were not saved after you left this page; check and mark again: ',
    'Після того, як ви пішли з цієї сторінки, {n} позначок не збережено; перевірте й позначте знову: '],
  tooLarge: ['实做记录到了保存上限，这次操作没有生效，已存的记录不受影响；已确认过的记录始终可以撤销。请联系管理员处理。',
    'The cooking log has reached its storage limit; this action did not take effect, existing records are untouched and confirmed ones can always be undone. Ask an admin to look at it.',
    'Журнал досяг межі зберігання; ця дія не виконана, наявні записи не змінені, підтверджені завжди можна скасувати. Попросіть адміністратора розібратися.'],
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
/** 这些状态码是明确拒绝：请求没有落盘的可能，不需要重读核实。413 是保存会让记录越过读取上限，Worker 零提交。 */
const DEFINITE = new Set([400, 401, 403, 404, 413, 422, 428]);

/** 一次写入在整页更新把关那里的票据：发出时领，落定时销。 */
type Ticket = Parameters<AuxiliaryEditHandle['markUnknown']>[0];

/** 一格的键：日期 + 餐次 + 稳定身份，与 Worker 的格子一一对应。读不到身份的菜各算各的，用它的引用区分。 */
const cellKey = (cell: { date: string; mealType: MealType; recipeKey: string | null; dishRef: string }): string =>
  `${cell.date}|${cell.mealType}|${cell.recipeKey ?? `unreadable:${cell.dishRef}`}`;
/** 记录一定有身份：它的键就是它所在那一格的键。 */
const recordKey = (record: CookingRecord): string => `${record.date}|${record.mealType}|${record.recipeKey}`;
const recordOf = (records: CookingRecord[], key: string): CookingRecord | undefined => records.find((record) => recordKey(record) === key);

/**
 * 离开页面之后才落定的写入里有没存下的：原因记在这里，按计划。换周、后退、换语言都会卸载这一页，排队中的写入照常发完，
 * 但那时候已经没有地方给师傅看原因了，所以下一次打开同一份计划的实做记录时说明。
 */
const stranded = new Map<string, string[]>();
const strandedWatchers = new Set<(planId: string) => void>();
const strand = (planId: string, message: string): void => {
  stranded.set(planId, [...stranded.get(planId) ?? [], message]);
  for (const watch of strandedWatchers) watch(planId);
};

/** 导出文件名用本地日期，不用时间戳：师傅找的是「哪一天导出的那份」。 */
export function exportFileName(kind: 'json' | 'csv', isoDate: string): string {
  return `cooking-log${/^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? `-${isoDate}` : ''}.${kind}`;
}

/**
 * 一次要写的目标：菜单上的某一格，或已离开菜单的一条记录。coordinates 是这次点击所依据的那一版计划——点的时候画着的菜单，
 * 或记录自己那一版；排队等前一笔的时候页面换了菜单，这一笔也不跟着换。
 */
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
  /** 同一会话才继续发：换了会话，后面那一下就不是这位师傅点的了。页面卸载不拦，见 writeOne。 */
  const sessionLive = (): boolean => peekAuthSessionVersion() === session;
  const live = () => el.isConnected && sessionLive();
  let view: CookingLogView | null = null;
  let monday = week;
  /** 保存中的格：键 → 目标状态。保存中不能再点，也不多记。 */
  const pending = new Map<string, CookingStatus>();
  /**
   * 排队等着保存的点击，seen 是点的时候这一格的修订。同一时间只有一笔未落定的写入：后点的等前一笔落定再发，
   * 响应就总是按先后到达，较早的响应盖不掉新状态。
   */
  const queue: { target: Target; status: CookingStatus; seen: number }[] = [];
  let draining = false;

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

  /** 状态栏里如果是「要师傅留意并重新操作」的提示（warned），下一次保存成功就清掉，免得他照提示重新勾过之后还挂着「没有记下」。 */
  let warned = false;
  const warn = (message: string, action?: { label: string; href: string }): void => { warned = true; replace(statusBox, notice({ kind: 'warn', text: message, action })); };
  const inform = (message: string): void => replace(statusBox, notice({ kind: 'info', text: message }));
  /** 离开这一页之后才落定的写入里有没存下的：回到这份计划时说明是哪一下没存下、为什么。 */
  const reportStranded = (): void => {
    const messages = stranded.get(planId);
    if (!view || !messages?.length || !live()) return;
    stranded.delete(planId);
    warn(`${t('stranded', { n: messages.length })}${messages.join(' ')}`);
  };
  const watchStranded = (at: string): void => { if (at === planId) reportStranded(); };
  strandedWatchers.add(watchStranded);
  onDetached(el, () => { stopAuth(); reload.dispose(); strandedWatchers.delete(watchStranded); });
  /**
   * 保存还没落定时，这一页里的应用内跳转先不走：页面一卸载，师傅看到的「正在保存」就没了。点了先记下地址，状态栏说明在等保存，
   * 队列落定、都存好了再前往；有没存下的就留在这一页，让他看到是哪一下、为什么。
   */
  let held: string | null = null;
  const hold = (event: Event, href: string): void => {
    const mouse = event as MouseEvent;
    // 新标签页打开不卸载这一页，不拦。
    if (!pending.size || mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || mouse.altKey || mouse.button) return;
    event.preventDefault();
    held = href;
    inform(t('savingNav'));
  };
  const release = (): void => {
    if (pending.size || held === null) return;
    const href = warned ? null : held;
    held = null;
    if (href !== null) location.hash = href;
  };
  // 返回菜单这一类页面里的链接也这样处理：捕获阶段先于链接自己的跳转。换周链接另有直接的监听，两处做的是同一件事。
  el.addEventListener('click', (event) => {
    const href = (event.target as Element | null | undefined)?.closest?.('a[href]')?.getAttribute('href');
    if (href?.startsWith('#/')) hold(event, href);
  }, true);
  /**
   * 保存成功后的视图。实做记录不改计划，格子照旧；记录和榜单换成回执里的。
   * 「已不在这版菜单里」按页面正画着的这一版菜单算：原来在列表里的换成回执里的新记录，撤销了的去掉。
   * 回执不带这份列表——Worker 不知道页面画的是哪一版菜单，撤销历史菜时它手里的只是那一版旧菜单。
   * 原本看的就是最新版、且这次提交之前菜单没被别人改过，格子依据就跟着提交前进，仍是最新版。
   * 返回 true：原本看的是最新版，但提交之前菜单被别人改过，现在画的已经是较早的一版。
   */
  const fromWrite = (result: CookingWriteResult): boolean => {
    const wasLatest = view!.revision === view!.commit;
    const menuSame = result.planBlobSha === view!.planBlobSha;
    view = { ...view!, commit: result.commit, blobSha: result.blobSha, records: result.records, leaderboard: result.leaderboard,
      revision: wasLatest && menuSame ? result.commit : view!.revision,
      offMenu: view!.offMenu.flatMap((entry) => {
        const record = recordOf(result.records, recordKey(entry.record));
        return record?.status === 'done' ? [{ record, planBlobSha: entry.planBlobSha }] : [];
      }) };
    return wasLatest && !menuSame;
  };
  /** bad_response 和 too_large 在共用文案表里没有对的条目（前者落到「连不上后台」，后者说的是照片）：这里如实说。读取、保存、导出都走它。 */
  const messageOf = (failure: unknown): string => {
    if (!isApiError(failure)) return apiMessage(failure, lang);
    return failure.code === 'bad_response' ? t('badResponse') : failure.code === 'too_large' ? t('tooLarge') : apiMessage(failure, lang);
  };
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
        save({ key, date: slot.date, mealType: slot.mealType, dishRef: slot.dishRef, onMenu: true,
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
    /** 换周的链接：保存还没落定时点了先不走（hold）。 */
    const weekLink = (kind: 'prev' | 'next' | 'current' | 'planned', at: string, label: string, accent = false): HTMLElement => {
      const link = h('a', { class: accent ? 'chip accent' : 'chip', href: at, 'data-cooking-week-link': kind }, label);
      link.addEventListener('click', (event) => hold(event, at));
      return link;
    };
    const nav = h('nav', { class: 'adm-cooking-week', 'aria-label': t('week') },
      h('h3', { class: 'adm-cooking-range' }, displayDateRange(days[0]!, days[6]!, lang)),
      weekLink('prev', cookingLogHref(planId, shiftIsoDate(monday, -7), revision), t('prevWeek')),
      weekLink('next', cookingLogHref(planId, shiftIsoDate(monday, 7), revision), t('nextWeek')),
      monday === cookingWeekStart(localDateIso()) ? null
        : weekLink('current', cookingLogHref(planId, cookingWeekStart(localDateIso()), revision), t('currentWeek')),
      view.plan.weeks.includes(monday) ? null
        : weekLink('planned', view.plan.weeks[0] ? cookingLogHref(planId, view.plan.weeks[0], revision) : latest, t('plannedWeek'), true));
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
      const first = record.refs[0]!;
      const row = h('div', { class: 'adm-cooking-off-row' },
        h('span', {}, `${mealName(record.mealType)} · ${displayDate(record.date, lang)} · ${nameOf(record.recipeKey, first.dishRef)}`));
      if (planBlobSha !== null) {
        const undo = h('button', { type: 'button', class: 'adm-btn adm-btn-ghost adm-cooking-undo', 'data-cooking-undo': '',
          disabled: pending.has(recordKey(record)) }, t('undo'));
        undo.addEventListener('click', () => save({ key: recordKey(record), date: record.date, mealType: record.mealType, dishRef: first.dishRef, onMenu: false,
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
      replace(statusBox, errorCard(messageOf(failure), () => void load()));
      ctx.setReloadCoverage?.('read-only');
    }
  }

  async function reread(at: string | null): Promise<CookingLogView | null> {
    try {
      const fresh = await api.view(planId, at === null ? undefined : { revision: at });
      return sessionLive() ? fresh : null;
    } catch { return null; }
  }

  /** 点一下：记下目标状态和当时这一格的修订，排进队列。这一格已在保存或已排队就不再记，也不多发请求。 */
  function save(target: Target, status: CookingStatus): void {
    if (!view || !live() || pending.has(target.key)) return;
    pending.set(target.key, status); generation++; paint();
    queue.push({ target, status, seen: recordOf(view.records, target.key)?.revision ?? 0 });
    if (!draining) { draining = true; void drain(); }
  }

  /** 一笔落定（保存成功，或者已经查清没存下并说明原因）才发下一笔。页面卸载了也把队列走完，只是不再重画。 */
  async function drain(): Promise<void> {
    try {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try { await writeOne(next.target, next.status, next.seen); }
        finally {
          pending.delete(next.target.key); generation++;
          if (live()) { paint(); if (held !== null && !warned) inform(t('savingNav')); }
        }
      }
    } finally {
      draining = false;
      // 拦下的跳转等队列落定再放行；页面已经卸载就不放了，那时放行会把师傅带到他早已离开的地方。
      if (live()) release(); else held = null;
    }
  }

  /**
   * 发出这一笔并等它有结论。seen 是师傅点的时候这一格的修订。结果不确定时先重读比较，不用无锁重试：
   *  - 已是目标状态：完成（那一次其实已经生效）。
   *  - 菜单已改（409 `/planBlobSha`）：按最新菜单重画并说明，不替师傅确认没看过的菜单——要记就重新点。
   *    正在看较早的一版时不重读，提示回到最新版。
   *  - 记录被别人写过：只有这一格自己从点的时候起没被动过（冲突来自别的格）才带重读到的修订重发一次；
   *    这一格也被改过就显示最新状态，由师傅看过再点。
   *  - 断线或服务故障不自动重发，如实提示，等下一次点击。
   * 正常返回＝这一笔有了结论（存好了，或者查清没存下并说明了原因）；抛出＝没存下、要显示原因。
   */
  async function attempt(target: Target, status: CookingStatus, seen: number, ticket: Ticket | null): Promise<void> {
    // 勾选所依据的那一版计划是师傅点的时候看到的那一版：菜单上的格子是当时画着的菜单，离开菜单的记录是它自己那一版。
    // 排队等前一笔的时候页面可能已经换成别的菜单，这一笔不跟着换。
    const change = (): CookingChange => ({ date: target.date, mealType: target.mealType, dishRef: target.dishRef, status,
      planRevision: target.coordinates.revision, planBlobSha: target.coordinates.planBlobSha });
    const condition = (blobSha: string | null): WriteCondition => blobSha === null ? { ifNoneMatch: '*' } : { ifMatch: blobSha };
    const conflict = (failure: unknown): failure is ApiError => isApiError(failure) && failure.code === 'conflict';
    const planMoved = (failure: unknown): boolean => conflict(failure) && failure.errors[0]?.path === '/planBlobSha';
    const latest = { label: t('latest'), href: cookingLogHref(planId, monday, null) };
    const apply = (result: CookingWriteResult): void => {
      if (warned) { replace(statusBox); warned = false; }
      if (fromWrite(result) && live()) warn(t('older'), latest);
    };
    try {
      apply(await api.setRecord(planId, change(), condition(view!.blobSha)));
    } catch (caught) {
      if (isApiError(caught) && DEFINITE.has(caught.status)) throw caught;
      if (ticket) reload.markUnknown(ticket);
      const moved = planMoved(caught);
      // 较早那一版里的勾选永远落不到当前菜单上：不重读、不重发，请师傅回到最新版。
      if (moved && view!.revision !== view!.commit) { warn(t('older'), latest); return; }
      // 菜单改了就重读最新版；其余情况重读正在看的那一版。
      const fresh = await reread(moved ? null : view!.revision);
      if (!fresh) throw caught;                                      // 重读也失败：按没存下处理，如实提示
      view = fresh;
      if ((recordOf(fresh.records, target.key)?.status ?? 'undone') === status) return;   // 已是目标状态：那一次其实已经生效
      if (!conflict(caught)) throw caught;
      if (moved) {
        // 菜单改了：已按最新菜单重画。勾选没有记下；撤销历史记录不受当前菜单限制，已经保存。
        const kept = target.onMenu && fresh.slots.some((slot) => cellKey(slot) === target.key);
        warn(t(target.onMenu ? (kept ? 'changed' : 'gone') : 'changedUndo'));
        return;
      }
      // 记录冲突，而这一格从点的时候起被别人改过：不重发，免得旧的一次点击盖掉对方更新的改动。
      if ((recordOf(fresh.records, target.key)?.revision ?? 0) !== seen) { warn(t('raced')); return; }
      apply(await api.setRecord(planId, change(), condition(fresh.blobSha)));
    }
  }

  /**
   * 把一格写成目标状态并等它落定。页面已经卸载也照常发完：师傅点过的那一下不能因为换了页面就没有了，同一会话才发。
   * 页面在的时候，无论哪种结局都落定这张票据：留着不落定，这一页的整页更新会一直被拦。
   */
  async function writeOne(target: Target, status: CookingStatus, seen: number): Promise<void> {
    if (!view || !sessionLive()) return;
    // 出队了，发出之前先核这一格。排队等前一笔的时候，前一笔的重读可能已经让页面知道这一格被别人动过：
    // 已是目标状态就是完成，不发；从点的时候起被别人改过就不发，免得带着新指纹盖掉对方更新的改动。
    const now = recordOf(view.records, target.key);
    if ((now?.status ?? 'undone') === status) return;
    if ((now?.revision ?? 0) !== seen) {
      if (live()) warn(t('raced')); else strand(planId, t('raced'));
      return;
    }
    const ticket = live() ? reload.beginOperation('write') : null;
    try { await attempt(target, status, seen, ticket); }
    catch (caught) {
      if (ticket) reload.settleOperation(ticket, 'failed');
      if (!live()) {
        // 页面已经卸载：没有地方当场说明，记下来，回到这份计划时给师傅看。
        if (sessionLive()) strand(planId, messageOf(caught));
        return;
      }
      if (isApiError(caught) && caught.status === 401) sessionExpired(el, lang);
      else warn(messageOf(caught));
      return;
    }
    if (ticket) reload.settleOperation(ticket, 'completed');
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
  reportStranded();
}
