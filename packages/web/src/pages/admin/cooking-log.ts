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
 * 回执和重读都晚一些才落地。落地时这份计划的视图可能已经被别的读取换过（师傅离开后重开这一页）：那时的回执不盖掉页面已经
 * 读到的新状态，冲突后的重读不换掉师傅重开时选的那一版菜单，都按页面此刻画着的再核对一次。这一笔写入的结论照常保留。
 * 再读的这一次又赶上视图被换（师傅接着重开），读回来的判不清先后，就不采用、再读，不设次数：到点硬采用，采用的正是判不清的那一次。
 * 地址点名了菜单版本时，这一页画的就是那一版：成功回执、对账重读和下一笔点击都遵守它，不换成最新版；菜单被别人换过就说明并请师傅回到最新版。
 * 回执不带「已不在这版菜单里」的列表。每一笔成功回执都核这份列表齐不齐，缺了按页面此刻画的这一版补读一次；补读也读不出来时，
 * 这一笔新确认的菜又不在菜单里，列表里就缺它：格子照回执显示，状态栏如实说明并给「重试读取」，读出来才补齐，别的提示不遮掉它。
 *
 * 排队中的写入、它们的结果和这份计划的最新视图记在会话里（PlanLog），不记在页面上。换周、后退、换语言都会卸载这一页，
 * 排队中的照常发完，结果还是送到正在画着这份计划的页面；没有页面的时候，没存下的原因留到下一次打开这份计划时说明。
 * 保存还没落定时，这一页里的应用内跳转先不走：这批操作都存好了才前往，有没存下的就留在这一页，让他看到是哪一格、为什么。
 *
 * 应用内只显示次数，不做趋势、评分或经营分析。只有师傅和管理员能到这里，而且只在本机模式（私有存储）下有入口：
 * Worker 的权限矩阵是最终一道，菜单入口和这里的守卫看的是服务给的「能记实做」标志——本机采购账户共享排菜和发布，
 * 但不继承它；托管部署没有私有存储，Worker 对谁都关闭。
 */
import './cooking-log.css';
import { cookingCsv, cookingWeekDays, cookingWeekStart, shiftIsoDate } from '@canteenos/core';
import type { CookingRecord, CookingStatus, I18nString, MealType } from '@canteenos/core';
import { getCookingLogApi } from '../../api/cooking-log';
import { getTeamMealsApi } from '../../api/team-meals';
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
import { createCatalogNames } from '../catalog-names';
import { markContent } from '../content-language';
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
    'План меню змінився, тепер показано актуальне меню. Ту позначку не збережено; перегляньте нове меню й відмітьте знове.'],
  changedUndo: ['菜单计划已更新，已换成最新菜单。刚才的撤销没有保存，看过之后再点一次。',
    'The menu plan changed and the latest menu is now shown. That undo was not saved; check it and click again.',
    'План меню змінився, тепер показано актуальне меню. Скасування не збережено; перегляньте й натисніть ще раз.'],
  pinnedChanged: ['菜单计划已更新：地址指名的这一版现在是较早的一版，仍照它画着，刚才那一下没有记下。要在最新菜单上勾选，先回到最新版。',
    'The menu plan changed: the version named in the address is now an earlier one and is still shown; that click was not saved. To mark on the latest menu, return to it first.',
    'План меню змінився: версія, зазначена в адресі, тепер старіша й досі показана; ту позначку не збережено. Щоб відмітити в актуальному меню, спершу поверніться до нього.'],
  unsynced: ['刚才那一下已经保存，但这页的记录没能重新读到，「已不在这版菜单里」的列表可能不全。',
    'That click was saved, but this page could not read the records back; the list of dishes no longer on this menu may be incomplete.',
    'Цю позначку збережено, але сторінці не вдалося повторно прочитати записи, тож список страв, яких уже немає в цьому меню, може бути неповним.'],
  readAgain: ['重试读取', 'Read again', 'Прочитати ще раз'],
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
 * 一次要写的目标：菜单上的某一格，或已离开菜单的一条记录。coordinates 是这次点击所依据的那一版计划——点的时候画着的菜单，
 * 或记录自己那一版；排队等前一笔的时候页面换了菜单，这一笔也不跟着换。
 */
interface Target { key: string; date: string; mealType: MealType; dishRef: string; onMenu: boolean; coordinates: { revision: string; planBlobSha: string } }

/** 没存下的原因：合同里的一段文案（latest 带「回到最新版」），或者后台回的错误。说明的时候按页面当时的语言。 */
type Failure = { key: Key; latest?: boolean } | { failure: unknown };

/** 一次点击，从排进队列到有结论。 */
interface Write {
  target: Target;
  status: CookingStatus;
  /** 点的时候这一格的修订。 */
  seen: number;
  settled: boolean;
  /** 没存下时的原因，按格子留着：同一格重新存好才去掉；师傅看过之后离开这一页，下一次打开也不再提。 */
  failure?: Failure;
  /** 存好了，但提交之前菜单被别人改过：原本看的是最新版，现在画的是较早的一版。 */
  older?: boolean;
  /** 已经在页面上给师傅看过。 */
  shown?: boolean;
  /** 落定的时候没有页面在画这份计划：没人当场看到，下一次打开时说明。 */
  away?: boolean;
  /** 说明时带上「离开这一页时有 n 下没有存下」：stranded 是当时一起没存下的条数。 */
  stranded?: number;
}
/** 一笔有了结论，通知画着这份计划的页面。 */
type Change = { write: Write };

/** 状态栏的一条：一段说明，右侧可带一个动作（链接或按钮）。 */
interface StatusLine { kind: 'warn' | 'info'; text: string; action?: { label: string; href?: string; onClick?: () => void } }

/**
 * 一份计划在这次会话里的实做记录：最新知道的视图、没落定的写入和没存下的原因。换周、后退、换语言都会卸载页面，
 * 这些不跟着走——师傅点过的那一下不能因为换了页面就没有了，结果也要送到他重开的那一页。页面只是它的一个视图。
 * 换了会话（退出、重新登录）就是另一份：旧会话的点击不再发，原因也不再提。
 */
interface PlanLog {
  id: string;
  session: number;
  view: CookingLogView | null;
  /** 没落定的在前；落定后有原因的留在后面。 */
  writes: Write[];
  /** 这次会话里没存下的累计，只增不减：拦下的跳转按它判断等的时候有没有新的没存下。 */
  failures: number;
  /** 视图或写入每有变化加一。读取在途时它变了，读回来的可能比已经知道的旧，这份读取就不采用。 */
  changed: number;
  /**
   * 页面画着的视图有一处没跟着读回来：回执对账的读取失败，只能照回执更新，而这一笔新确认的菜不在页面此刻画的菜单里，
   * 「已不在这版菜单里」缺它。任何一次读回完整视图就清掉；在此之前状态栏说明并给重试读取。
   */
  unsynced: boolean;
  draining: boolean;
  /** 整页更新把关那里的登记：写入的票据由这里领、这里销，页面卸载不影响。 */
  guard: AuxiliaryEditHandle | null;
  /** 正画着这份计划的页面，有变化就逐个叫一遍。revision 是各自地址点名的菜单版本；没点名（看最新）为 null。 */
  pages: Set<{ el: HTMLElement; revision: string | null; sync: (change?: Change) => void }>;
}
const plans = new Map<string, PlanLog>();
const unsettled = (plan: PlanLog): Write[] => plan.writes.filter((write) => !write.settled);
const failed = (plan: PlanLog): Write[] => plan.writes.filter((write) => write.failure);
const watched = (plan: PlanLog): boolean => [...plan.pages].some((page) => page.el.isConnected);
const swap = (plan: PlanLog, view: CookingLogView): void => { plan.view = view; plan.changed++; };
/** 采用一次读回来的完整视图。 */
const adopt = (plan: PlanLog, view: CookingLogView): void => { plan.unsynced = false; swap(plan, view); };
/** 地址点名的菜单版本，以最后画上去的那一页为准；地址没点名（看最新），或者此刻没有页面在画，就是 null。 */
const pinnedOf = (plan: PlanLog): string | null => {
  let pinned: string | null = null;
  for (const page of plan.pages) if (page.el.isConnected) pinned = page.revision;
  return pinned;
};
const touch = (plan: PlanLog, change?: Change): void => { plan.changed++; for (const page of plan.pages) page.sync(change); };

/** 导出文件名用本地日期，不用时间戳：师傅找的是「哪一天导出的那份」。 */
export function exportFileName(kind: 'json' | 'csv', isoDate: string): string {
  return `cooking-log${/^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? `-${isoDate}` : ''}.${kind}`;
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * 保存成功后的视图。实做记录不改计划，格子照旧；记录和榜单换成回执里的。
 * 「已不在这版菜单里」按页面正画着的这一版菜单算：原来在列表里的换成回执里的新记录，撤销了的去掉。
 * 回执不带这份列表——Worker 不知道页面画的是哪一版菜单，撤销历史菜时它手里的只是那一版旧菜单。
 * 原本看的就是最新版、且这次提交之前菜单没被别人改过，格子依据就跟着提交前进，仍是最新版。
 * 地址点名了版本（pinned）时不跟着提交前进：格子依据停在点名的那一版，下一笔照它落盘；原本是最新就仍当地它是最新。
 * older：原本看的是最新版，但提交之前菜单被别人改过，现在画的已经是较早的一版。
 */
function fromWrite(before: CookingLogView, result: CookingWriteResult, pinned = false): { view: CookingLogView; older: boolean } {
  const wasLatest = before.revision === before.commit;
  const menuSame = result.planBlobSha === before.planBlobSha;
  const stays = wasLatest && menuSame;
  return { older: wasLatest && !menuSame, view: withRecords({ ...before, commit: stays && pinned ? before.revision : result.commit, blobSha: result.blobSha, leaderboard: result.leaderboard,
    revision: stays && !pinned ? result.commit : before.revision }, result.records) };
}
/** 记录换了之后，「已不在这版菜单里」按页面正画着的这一版菜单重算：原来在列表里的换成新记录，撤销了的去掉。 */
function withRecords(view: CookingLogView, records: CookingRecord[]): CookingLogView {
  return { ...view, records, offMenu: view.offMenu.flatMap((entry) => {
    const record = recordOf(records, recordKey(entry.record));
    return record?.status === 'done' ? [{ record, planBlobSha: entry.planBlobSha, name: entry.name }] : [];
  }) };
}
/** 「已不在这版菜单里」齐不齐：记下了、却不在这版菜单格子里的记录，每一条都得在列表里。回执带不来这份列表，照回执更新的视图要问这一句。 */
const offMenuComplete = (view: CookingLogView): boolean => {
  const listed = new Set(view.offMenu.map((entry) => recordKey(entry.record))), painted = new Set(view.slots.map(cellKey));
  return view.records.every((record) => record.status !== 'done' || painted.has(recordKey(record)) || listed.has(recordKey(record)));
};
function revisionFromHash(): string | null {
  const query = location.hash.split('?')[1];
  const revision = query === undefined ? null : new URLSearchParams(query).get('revision');
  return typeof revision === 'string' && REVISION.test(revision) ? revision : null;
}

/** 给整页更新把关的登记：写入的票据由这里领、这里销，页面卸载不影响。 */
const guardOf = (plan: PlanLog): AuxiliaryEditHandle => plan.guard ??= registerAuxiliaryEdits({
  ownerId: `cooking-log/${plan.id}/${crypto.randomUUID()}`, identity: { kind: 'cooking-log', id: plan.id },
  boundary: getCookingLogApi(), operationTracking: 'tickets', read: () => ({ generation: plan.changed, dirty: false, phase: 'idle' }),
});
/** 没有页面也没有没落定的写入，这份登记就不必留着。 */
const retireGuard = (plan: PlanLog): void => {
  if (!plan.guard || plan.pages.size || unsettled(plan).length) return;
  plan.guard.dispose(); plan.guard = null;
};

/** 重读一份视图。读取在途时会话换了，读回来的就不作数。 */
const reread = async (plan: PlanLog, at: string | null): Promise<CookingLogView | null> => {
  try {
    const fresh = await getCookingLogApi().view(plan.id, at === null ? undefined : { revision: at });
    return peekAuthSessionVersion() === plan.session ? fresh : null;
  } catch { return null; }
};

/**
 * 回执对账用的重读：按页面此刻画的这一版读——是最新的就读最新的，否则读那一版。
 * 读取在途时这份计划的视图又被换过，读回来的可能比已经知道的旧：不采用，再读。不设次数——到点硬采用，采用的正是判不清先后的那一次；
 * 换视图的只有师傅自己的重开、换周，停下来就有判得清的一次。读不出来返回 null。
 * 地址点名了版本时这一页画的就是那一版，读回的也是它，不换成最新菜单：成功回执、对账重读和下一笔点击都遵守地址给出的修订。
 * 它原是最新时另读一次最新菜单，只作比对、不采用：Worker 按提交读菜单和菜谱，计划文件的指纹相同只说明计划没变，菜名等仍以点名的那一版为准。
 * 菜单文件没换，页面仍当地它是最新；换了，读回的提交号如实留着，页面知道自己已是较早的一版。
 * menuMoved：最新菜单已知换过（菜单冲突），不必比对，直接读这一页画着的那一版。
 */
async function rereadPainted(plan: PlanLog, menuMoved = false): Promise<CookingLogView | null> {
  for (;;) {
    const before = plan.changed, view = plan.view!, latest = view.revision === view.commit && !menuMoved, pinned = pinnedOf(plan);
    if (pinned !== null) {
      const fresh = await reread(plan, pinned);
      if (!fresh) return null;
      if (plan.changed !== before) continue;
      if (!latest) return fresh;
      // 和页面此刻画着的计划指纹比。比对的那次读取在途视图又换过：重来。读不出来就无从比对，维持页面原本的看法。
      const head = await reread(plan, null);
      if (plan.changed !== before) continue;
      return head && head.planBlobSha !== view.planBlobSha ? fresh : { ...fresh, commit: fresh.revision };
    }
    const fresh = await reread(plan, latest ? null : view.revision);
    if (!fresh || plan.changed === before) return fresh;
  }
}

/**
 * 发出这一笔并等它有结论，结论记在 write 上（older：存好了但画的已是较早的一版；failure：没存下的原因）。
 * seen 是师傅点的时候这一格的修订。结果不确定时先重读比较，不用无锁重试：
 *  - 已是目标状态：完成（那一次其实已经生效）。
 *  - 菜单已改（409 `/planBlobSha`）：按最新菜单重画并说明，不替师傅确认没看过的菜单——要记就重新点。
 *    正在看较早的一版时不重读，提示回到最新版。
 *  - 记录被别人写过：只有这一格自己从点的时候起没被动过（冲突来自别的格）才带重读到的修订重发一次；
 *    这一格也被改过就显示最新状态，由师傅看过再点。
 *  - 断线或服务故障不自动重发，如实提示，等下一次点击。
 * 正常返回＝这一笔有了结论；抛出＝没存下，原因就是抛出的那个错误。
 */
async function attempt(plan: PlanLog, write: Write, guard: AuxiliaryEditHandle, ticket: Ticket): Promise<void> {
  const { target, status, seen } = write;
  const api = getCookingLogApi();
  // 勾选所依据的那一版计划是师傅点的时候看到的那一版：菜单上的格子是当时画着的菜单，离开菜单的记录是它自己那一版。
  // 排队等前一笔的时候页面可能已经换成别的菜单，这一笔不跟着换。
  const change = (): CookingChange => ({ date: target.date, mealType: target.mealType, dishRef: target.dishRef, status,
    planRevision: target.coordinates.revision, planBlobSha: target.coordinates.planBlobSha });
  const condition = (blobSha: string | null): WriteCondition => blobSha === null ? { ifNoneMatch: '*' } : { ifMatch: blobSha };
  const conflict = (failure: unknown): failure is ApiError => isApiError(failure) && failure.code === 'conflict';
  const planMoved = (failure: unknown): boolean => conflict(failure) && failure.errors[0]?.path === '/planBlobSha';
  const apply = (result: CookingWriteResult): void => { const next = fromWrite(plan.view!, result, pinnedOf(plan) !== null); swap(plan, next.view); write.older = next.older; };
  /**
   * 发这一笔并等回执。发出那一刻记下这份计划的代数。回执落地时视图已经被别的读取换过（师傅离开后重开这一页，读到了更新的
   * 记录，或别的计划带来的榜单），回执和那次读取无法判序：回执里的榜单用的是提交之前读到的别的计划，记录文件的指纹判不出
   * 全库榜单的新旧。所以这一笔照常记为存好了，但不拿回执盖掉页面已经读到的：按页面此刻画的这一版再读一次，这次读取在提交之后，以它为准。
   * 再读也读不出来（断线）才按指纹退一步：重开读到的那份还带着发出时的指纹，它在这次提交之前，回执更新，照回执；
   * 否则页面读到的在提交之后（或这次没有改动），已经包含这一笔，留着不动。
   * 视图没换过就照回执更新。回执带不来「已不在这版菜单里」的列表：每一笔成功回执都核一遍这份列表齐不齐——这一笔新确认的菜
   * 可能不在页面此刻画的菜单里（排队的前一笔把菜单换成历史版本时就是这样），缺了按页面此刻画的这一版补读一次；读不出来才如实说明并给重试读取。
   */
  const send = async (): Promise<void> => {
    const before = plan.view!, sent = plan.changed, wasLatest = before.revision === before.commit;
    const result = await api.setRecord(plan.id, change(), condition(before.blobSha));
    /** 读回来了就以读回的为准：记录、次数榜和「已不在这版菜单里」都是按页面此刻画的这一版、在这次提交之后读的。 */
    const adoptRead = (fresh: CookingLogView | null): boolean => {
      if (!fresh) return false;
      adopt(plan, fresh); write.older = wasLatest && fresh.revision !== fresh.commit; return true;
    };
    if (plan.changed !== sent) {
      if (adoptRead(await rereadPainted(plan))) return;
      if (plan.view!.blobSha !== before.blobSha || result.blobSha === before.blobSha) { write.older = wasLatest && plan.view!.revision !== plan.view!.commit; return; }
    } else {
      apply(result);
      if (offMenuComplete(plan.view!) || adoptRead(await rereadPainted(plan))) return;
      plan.unsynced = !offMenuComplete(plan.view!); return;
    }
    apply(result);
    plan.unsynced = !offMenuComplete(plan.view!);
  };
  try {
    await send();
  } catch (caught) {
    if (isApiError(caught) && DEFINITE.has(caught.status)) throw caught;
    guard.markUnknown(ticket);
    const moved = planMoved(caught);
    for (;;) {
      // 较早那一版里的勾选永远落不到当前菜单上：不重读、不重发，请师傅回到最新版。
      if (moved && plan.view!.revision !== plan.view!.commit) { write.failure = { key: 'older', latest: true }; return; }
      // 地址点名了这一版，页面一直当地它是最新；菜单被别人换过，它成了较早的一版。地址还指着它，就不换成最新版：
      // 照它再读一次，让页面知道自己已是较早的一版（读不出来也不影响结论：这一下确实没记下），请师傅回到最新版。
      if (moved && pinnedOf(plan) !== null) {
        const fresh = await rereadPainted(plan, true);
        if (fresh) adopt(plan, fresh);
        write.failure = { key: 'pinnedChanged', latest: true }; return;
      }
      const sent = plan.changed;
      // 菜单改了就重读最新版；其余情况重读正在看的那一版。
      const fresh = await reread(plan, moved ? null : plan.view!.revision);
      if (!fresh) throw caught;                                    // 重读也失败：按没存下处理，如实提示
      // 读回来的视图只在读取在途时这份计划的视图没被换过时采用。换了（师傅离开后重开这一页，读回了所选的那一版），
      // 读回来的可能比已经知道的旧，还会换掉师傅选的菜单：不采用，按页面此刻画着的再读，不设次数（同 rereadPainted）。
      if (plan.changed === sent) { adopt(plan, fresh); break; }
    }
    if ((recordOf(plan.view!.records, target.key)?.status ?? 'undone') === status) return;   // 已是目标状态：那一次其实已经生效
    if (!conflict(caught)) throw caught;
    if (moved) {
      // 菜单改了：已按最新菜单重画。勾选没有记下；撤销历史记录不受当前菜单限制，已经保存。
      const kept = target.onMenu && plan.view!.slots.some((slot) => cellKey(slot) === target.key);
      write.failure = { key: target.onMenu ? (kept ? 'changed' : 'gone') : 'changedUndo' };
      return;
    }
    // 记录冲突，而这一格从点的时候起被别人改过：不重发，免得旧的一次点击盖掉对方更新的改动。
    if ((recordOf(plan.view!.records, target.key)?.revision ?? 0) !== seen) { write.failure = { key: 'raced' }; return; }
    await send();
  }
}

/**
 * 把一格写成目标状态并等它落定。页面已经卸载也照常发完：师傅点过的那一下不能因为换了页面就没有了，同一会话才发。
 * 票据由 PlanLog 领、PlanLog 销：页面卸载了，在途的写入照样拦着整页更新。
 */
async function writeOne(plan: PlanLog, write: Write): Promise<void> {
  const { target, status, seen } = write;
  if (!plan.view || peekAuthSessionVersion() !== plan.session) return;
  // 出队了，发出之前先核这一格。排队等前一笔的时候，前一笔的重读可能已经让页面知道这一格被别人动过：
  // 已是目标状态就是完成，不发；从点的时候起被别人改过就不发，免得带着新指纹盖掉对方更新的改动。
  const now = recordOf(plan.view.records, target.key);
  if ((now?.status ?? 'undone') === status) return;
  if ((now?.revision ?? 0) !== seen) { write.failure = { key: 'raced' }; return; }
  let guard: AuxiliaryEditHandle, ticket: Ticket;
  try { guard = guardOf(plan); ticket = guard.beginOperation('write'); }
  catch { return; }                         // 会话或后台连接已经变了：这一下不再属于当前会话，不发
  try { await attempt(plan, write, guard, ticket); }
  catch (caught) { guard.settleOperation(ticket, 'failed'); write.failure = { failure: caught }; return; }
  guard.settleOperation(ticket, 'completed');
  // 同一格上一次没存下的原因：这一次存好了，不用再提。
  plan.writes = plan.writes.filter((other) => other === write || !other.settled || other.target.key !== target.key);
}

/** 一笔落定（存好了，或者查清没存下并记下原因）才发下一笔。没有页面也把队列走完。 */
async function drain(plan: PlanLog): Promise<void> {
  if (plan.draining) return;
  plan.draining = true;
  try {
    for (let write = unsettled(plan)[0]; write; write = unsettled(plan)[0]) {
      try { await writeOne(plan, write); }
      finally {
        write.settled = true;
        // 没存下，而这时没有页面在画这份计划：没人当场看到，回到这份计划时说明。
        if (write.failure) { plan.failures++; write.away = !watched(plan); }
        // 存好了的这一笔不留；没存下的留在原因里，直到同一格重新存好，或者师傅看过后下一次打开这份计划。
        if (!write.failure) plan.writes = plan.writes.filter((other) => other !== write);
        touch(plan, { write });
      }
    }
  } finally { plan.draining = false; retireGuard(plan); }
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
  // 06 的同版译名（ADR-0013 §3；Astra 对 7fc818b 的复验 P2）：按格子所依据的那一版菜单读团队目录，只取按固定引用匹配上的译文。
  // 只影响显示：格子、记录、导出和计次都照旧；读不到就照旧显示 Worker 给的菜名，英乌界面上标明未翻译。
  const team = getTeamMealsApi();
  const names = createCatalogNames(team, () => { if (live()) paint(); });
  let namesAt: string | null = null;
  function loadNames(at: string): void {
    if (!team.getTranslationPacks || namesAt === at) return;
    namesAt = at;
    team.getCatalog({ revision: at }).then((catalog) => { if (live() && namesAt === at) names.load(catalog); }, () => { /* 译名可有可无：菜名照记录 */ });
  }
  const session = getAuthSessionVersion();
  /** 页面还在、会话没换才继续画：换了会话，后面那一下就不是这位师傅点的了。页面卸载不拦，见 writeOne。 */
  const live = () => el.isConnected && peekAuthSessionVersion() === session;
  /**
   * 这份计划在这次会话里的实做记录：换周、后退、换语言重开的页面接的是同一份，在途的写入和没存下的原因都在；换了会话就换一份。
   * 上一页离开时师傅已经看过的没存下的提示不再提；离开之后才落定的还没人看过，这次打开时说明。
   */
  const previous = plans.get(planId);
  const plan: PlanLog = previous && previous.session === session ? previous
    : { id: planId, session, view: null, writes: [], failures: 0, changed: 0, unsynced: false, draining: false, guard: null, pages: new Set() };
  if (plan !== previous) { previous?.guard?.dispose(); plans.set(planId, plan); }
  else plan.writes = plan.writes.filter((write) => !write.settled || !write.shown);
  /** 这一页自己的第一次读取采用了才画：刚重开时 PlanLog 里可能还是上一次的视图。 */
  let ready = false;
  let monday = week;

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

  // 保存进行中或结果未核实的时候，整页更新会被拦下（票据由 PlanLog 领，见 writeOne）；这一页没有未保存的草稿，其余时候可以随时更新。
  ctx.setReloadCoverage?.('tracked');
  const stopAuth = onAuthSessionChange(() => { if (!canRecordCooking()) replace(root); });

  /**
   * 拦下的应用内跳转。heldFailures 是拦下那一刻这份计划没存下的累计；holdSpoiled：拦下之后出现过要师傅留意的说明。
   * 新标签页打开不卸载这一页，不拦。
   */
  let held: string | null = null;
  let heldFailures = 0;
  let holdSpoiled = false;
  /** bad_response 和 too_large 在共用文案表里没有对的条目（前者落到「连不上后台」，后者说的是照片）：这里如实说。读取、保存、导出都走它。 */
  const messageOf = (failure: unknown): string => {
    if (!isApiError(failure)) return apiMessage(failure, lang);
    return failure.code === 'bad_response' ? t('badResponse') : failure.code === 'too_large' ? t('tooLarge') : apiMessage(failure, lang);
  };
  const latest = (): { label: string; href: string } => ({ label: t('latest'), href: cookingLogHref(planId, monday || null, null) });
  /** 菜单外的目标是不在这版菜单里的历史记录，可能来自任何一年：写全年份，同月同日的两条分得开。 */
  const where = (target: Target): string => `${mealName(target.mealType)} · ${displayDate(target.date, lang, target.onMenu ? {} : { year: true })}`;
  const reason = (failure: Failure): string => 'key' in failure ? text(lang, failure.key) : messageOf(failure.failure);
  const describe = (write: Write): string => `${write.stranded ? t('stranded', { n: write.stranded }) : ''}${where(write.target)}：${reason(write.failure!)}`;
  /**
   * 状态栏：没存下的提示（按格子）最优先，其次是「有一处没跟着读回来」（带着重试读取），再其次是临时的一条说明。
   * 没存下的提示和「重试读取」同时在时各占一行，互不相遮。
   * rendered 记着现在画的是什么，同一份内容不重画。还没给师傅看过的原因在第一次说明时带上「离开这一页时有 n 下没有存下」。
   */
  let rendered: unknown = 'loading';
  /** 这一页的读取序号。点了重试又点一次，两次读取的回应可能乱序回来：只有最后一次读取的结果作数。 */
  let loads = 0;
  let transient: StatusLine | null = null;
  const renderStatus = (): void => {
    if (rendered === 'error') return;
    const failures = failed(plan);
    // 有一处没跟着读回来：照这一页的地址再读一次就是重试（load 自带先后判断）。它自己占一行，没存下的提示再多也不遮住「重试读取」。
    const unread = plan.unsynced ? notice({ kind: 'warn', text: t('unsynced'), action: { label: t('readAgain'), onClick: () => void load() } }) : null;
    let content: StatusLine | null = plan.unsynced ? null : transient;
    if (failures.length) {
      const reasons = failures.map((write) => write.failure!);
      if (reasons.some((failure) => 'failure' in failure && isApiError(failure.failure) && failure.failure.status === 401)) { sessionExpired(el, lang); return; }
      const fresh = failures.filter((write) => !write.shown);
      const away = fresh.filter((write) => write.away);
      if (away.length) away[0]!.stranded = away.length;
      for (const write of fresh) write.shown = true;
      content = { kind: 'warn', text: failures.map(describe).join(' '), action: reasons.some((failure) => 'key' in failure && failure.latest) ? latest() : undefined };
    }
    if (!content && !unread) { if (rendered !== 'none') replace(statusBox); rendered = 'none'; return; }
    const stamp = JSON.stringify([content, Boolean(unread)]);
    if (stamp === rendered) return;
    replace(statusBox, ...(content ? [notice(content)] : []), ...(unread ? [unread] : []));
    rendered = stamp;
  };
  /** 要师傅留意并重新操作的说明：拦下的跳转不再自动前往；下一次保存成功就清掉，免得他照着重新勾过之后还挂着「没有记下」。 */
  const warn = (message: string, action?: { label: string; href: string }): void => {
    if (held !== null) holdSpoiled = true;
    transient = { kind: 'warn', text: message, action };
    renderStatus();
  };
  const inform = (message: string): void => { transient = { kind: 'info', text: message }; renderStatus(); };
  /**
   * 保存还没落定时，这一页里的应用内跳转先不走：页面一卸载，师傅看到的「正在保存」就没了。点了先记下地址，状态栏说明在等保存。
   * 等这批操作逐笔有了结论再决定去不去：都存好了才前往；这批里有没存下的就留在这一页，状态栏正说明是哪一格、为什么。
   */
  const hold = (event: Event, href: string): void => {
    const mouse = event as MouseEvent;
    if (!unsettled(plan).length || mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || mouse.altKey || mouse.button) return;
    event.preventDefault();
    held = href; heldFailures = plan.failures; holdSpoiled = false;
    inform(t('savingNav'));
  };
  const syncHold = (): void => {
    if (held === null) return;
    if (unsettled(plan).length) { if (!holdSpoiled && plan.failures === heldFailures) inform(t('savingNav')); return; }
    const href = holdSpoiled || plan.failures !== heldFailures ? null : held;
    held = null;
    if (href !== null) location.hash = href;
  };
  /** 这份计划有变化（保存中的格子、有了结论）：重画，状态栏跟着变，拦下的跳转再看能不能放行。 */
  const sync = (change?: Change): void => {
    if (!live()) return;
    // 保存成功就清掉上一条要师傅留意的说明（师傅照着重新勾过了）；存好了但画的已是较早的一版，如实说明。
    if (change && !change.write.failure) { if (transient?.kind === 'warn') transient = null; if (change.write.older) warn(t('older'), latest()); }
    paint(); renderStatus(); syncHold();
  };
  const page = { el, sync, revision };
  plan.pages.add(page);
  onDetached(el, () => {
    stopAuth(); plan.pages.delete(page);
    if (!plan.pages.size && !plan.writes.length) plans.delete(planId);
    retireGuard(plan);
  });
  // 返回菜单这一类页面里的链接也拦：捕获阶段先于链接自己的跳转。换周链接另有直接的监听，两处做的是同一件事。
  el.addEventListener('click', (event) => {
    const href = (event.target as Element | null | undefined)?.closest?.('a[href]')?.getAttribute('href');
    if (href?.startsWith('#/')) hold(event, href);
  }, true);
  const weekday = (date: string): string => new Intl.DateTimeFormat(LANG_TAG[lang], { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  /**
   * Worker 给的菜名，换上它的一个固定引用的同版译文：只认中文原文正是这个名字的那一份，所以确认当时的名字、次数榜上的现名都不会被
   * 目录里别的名字顶替。没有就是原来的名字。
   */
  const translated = (name: I18nString | null, refs: readonly string[]): I18nString | null => {
    if (!name?.zh) return name;
    for (const ref of refs) { const found = names.name(ref, undefined); if (found?.zh === name.zh) return found; }
    return name;
  };
  /** 本页上一道菜（同一个 recipeKey）的各个固定引用：格子里的和菜单外记录里的。 */
  const refsOf = (recipeKey: string): string[] => [
    ...plan.view!.slots.filter((slot) => slot.recipeKey === recipeKey).flatMap((slot) => [slot.dishRef, ...slot.refs.map((ref) => ref.dishRef)]),
    ...plan.view!.offMenu.filter((entry) => entry.record.recipeKey === recipeKey).flatMap((entry) => entry.record.refs.map((ref) => ref.dishRef)),
  ];
  /** 榜单里有这道菜的名字；不在榜单（从没做过）就退回它的引用。 */
  const nameOf = (recipeKey: string, fallback: string): string => pick(translated(plan.view!.leaderboard.find((rank) => rank.recipeKey === recipeKey)?.name ?? null, refsOf(recipeKey)), lang) || fallback;
  /** 显示出来的菜名：英乌界面上仍是记录的中文就标明未翻译，文字不改。 */
  const named = (name: string): HTMLElement => markContent(h('span', {}, name), name, lang);
  /** 这一格排队中或在途的写入要写成的状态；没有就是 undefined。 */
  const savingStatus = (key: string): CookingStatus | undefined => unsettled(plan).find((write) => write.target.key === key)?.status;

  function slotNode(slot: CookingSlot): HTMLElement {
    const key = cellKey(slot);
    const record = recordOf(plan.view!.records, key);
    const saving = savingStatus(key);
    const state = !slot.recipeKey ? 'unavailable' : saving ? 'pending' : record?.status ?? 'unconfirmed';
    const name = pick(translated(slot.name, [slot.dishRef, ...slot.refs.map((ref) => ref.dishRef)]), lang) || slot.dishRef;
    const input = h('input', {
      type: 'checkbox', 'data-cooking-cell': key, 'data-date': slot.date, 'data-meal': slot.mealType, 'data-dish': slot.dishRef,
      'aria-label': `${name} · ${mealName(slot.mealType)} · ${weekday(slot.date)}`,
      disabled: state === 'unavailable' || state === 'pending', 'aria-busy': saving ? 'true' : null,
    });
    input.checked = (saving ?? record?.status) === 'done';
    if (slot.recipeKey) {
      input.addEventListener('click', () => {
        const current = plan.view && recordOf(plan.view.records, key);
        save({ key, date: slot.date, mealType: slot.mealType, dishRef: slot.dishRef, onMenu: true,
          coordinates: { revision: plan.view!.revision, planBlobSha: plan.view!.planBlobSha } }, current?.status === 'done' ? 'undone' : 'done');
      });
    }
    const note = state === 'undone' ? t('undone') : state === 'unavailable' ? t('unavailable') : state === 'pending' ? t('saving') : null;
    return h('label', { class: 'adm-cooking-slot', 'data-state': state }, input,
      markContent(h('span', { class: 'adm-cooking-name' }, name), name, lang), note === null ? null : h('small', {}, note));
  }

  function paint(): void {
    if (!ready || !plan.view) return;
    const view = plan.view;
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
    // 历史行的菜名是确认当时显示的那一个（Worker 按原确认那一版解析），不跟着别人后来的改名走；没有就退回次数榜上的现名，再退回文件 id。
    // 日期写全年份：一份计划可以跨年，同月同日同餐的两条记录不带年份就一模一样。
    const offMenuNames = view.offMenu.map((entry) => pick(translated(entry.name, entry.record.refs.map((ref) => ref.dishRef)), lang) || nameOf(entry.record.recipeKey, entry.record.refs[0]!.dishRef));
    const offMenuWhen = view.offMenu.map((entry) => `${mealName(entry.record.mealType)} · ${displayDate(entry.record.date, lang, { year: true })} · `);
    const offMenuLabels = view.offMenu.map((_, at) => `${offMenuWhen[at]}${offMenuNames[at]}`);
    // 原确认的菜名本来就相同的几行，光看文字分不出该撤销哪一条：行尾各附上稳定身份。日期、餐次加稳定身份至多一条记录，附上之后一定分得开。
    const sameLabel = new Set(offMenuLabels.filter((text, at) => offMenuLabels.indexOf(text) !== at));
    for (const [at, { record, planBlobSha }] of view.offMenu.entries()) {
      const first = record.refs[0]!;
      const row = h('div', { class: 'adm-cooking-off-row', 'data-off-recipe': record.recipeKey },
        h('span', {}, offMenuWhen[at], named(offMenuNames[at]!), sameLabel.has(offMenuLabels[at]!) ? ` · ${record.recipeKey}` : null));
      if (planBlobSha !== null) {
        const undo = h('button', { type: 'button', class: 'adm-btn adm-btn-ghost adm-cooking-undo', 'data-cooking-undo': '',
          disabled: savingStatus(recordKey(record)) !== undefined }, t('undo'));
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
      named(nameOf(rank.recipeKey, rank.recipeKey)), h('b', { class: 'adm-cooking-count' }, String(rank.count))))));
    replace(body, nav, grid, view.offMenu.length ? offMenu : null, board,
      h('details', { class: 'adm-cooking-version' }, h('summary', {}, t('version')), h('code', {}, view.revision),
        view.commit !== view.revision ? h('p', {}, t('older')) : null));
    if (focused) body.querySelector<HTMLElement>(`[data-cooking-cell="${focused}"]`)?.focus();
  }

  async function load(): Promise<void> {
    const seq = ++loads;
    try {
      const before = plan.changed;
      const next = await api.view(planId, revision === null ? undefined : { revision });
      if (!live() || seq !== loads) return;
      // 读取在途时这份计划有写入落定或重读过：读回来的可能比已经知道的旧（比如重开时上一页的在途写入刚好存好了），重读。
      if (plan.changed !== before) { void load(); return; }
      adopt(plan, next);
      loadNames(next.revision);
      // 默认看计划里正在过的这一周；计划不含本周就看排菜的第一周。
      const current = cookingWeekStart(localDateIso());
      monday = week || next.plan.weeks.find((start) => start === current) || next.plan.weeks[0] || current!;
      ready = true;
      transient = null;
      // 读出格子就退出错误态：错误卡片和重试按钮撤掉，之后的提示（包括保存没存下的原因）照常显示。
      rendered = null;
      ctx.setReloadCoverage?.('tracked');
      paint(); renderStatus();
      if (next.skipped > 0) inform(t('skipped', { n: next.skipped }));
    } catch (failure) {
      if (!live() || seq !== loads) return;
      if (isApiError(failure) && failure.status === 401) { sessionExpired(el, lang); return; }
      transient = null;
      replace(statusBox, errorCard(messageOf(failure), () => void load()));
      rendered = 'error';
      ctx.setReloadCoverage?.('read-only');
    }
  }

  /** 点一下：记下目标状态和当时这一格的修订，排进这份计划的队列。这一格已在保存或已排队就不再记，也不多发请求。 */
  function save(target: Target, status: CookingStatus): void {
    if (!plan.view || !live() || unsettled(plan).some((write) => write.target.key === target.key)) return;
    plan.writes.push({ target, status, seen: recordOf(plan.view.records, target.key)?.revision ?? 0, settled: false });
    paint();
    void drain(plan);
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
