/**
 * Same-version translation packs on the publish page (ADR-0013 §3). Translations reach guests only through a
 * publication: writing the packs is one saved change that then appears in the unpublished list and is reviewed
 * and published like any other. Team pages already read the packs live; frozen dishes are never changed.
 */
import { h, replace } from '../../dom';
import type { Lang } from '../../i18n';
import type { AdminApi, TranslationPackSummary } from '../../api/client';
import { word } from '../record-display';

export function translationPackPanel(api: AdminApi, lang: Lang, afterWrite: () => void, current: () => boolean): HTMLElement | null {
  if (!api.translationPacks) return null;
  const w = (zh: string, en: string, uk: string) => word(lang, zh, en, uk);
  const box = h('section', { class: 'adm-pub-section adm-pub-translations', 'data-translation-packs': 'loading' });
  let last: TranslationPackSummary | undefined, busy = false;
  const paint = (error?: string) => {
    const missing = last?.dishes.filter(d => d.unavailable).length ?? 0, changed = last?.changed ?? 0;
    box.setAttribute('data-translation-packs', error ? 'error' : !last ? 'loading' : changed ? 'changed' : 'current');
    const action = h('button', { type: 'button', class: 'btn', 'data-write-translation-packs': '' }, busy ? w('正在写入…', 'Writing…', 'Записуємо…') : w('写入译文包', 'Write translation packs', 'Записати пакети перекладів'));
    if (busy) action.setAttribute('disabled', '');
    action.addEventListener('click', () => void write());
    replace(box, h('h3', { class: 'section-label' }, w('英乌译文', 'English and Ukrainian translations', 'Переклади англійською й українською')),
      h('p', { role: 'status' }, error ? error : !last ? w('正在核对固定菜谱的译文…', 'Checking translations of fixed recipes…', 'Перевіряємо переклади закріплених рецептів…')
        : changed ? w(`${changed} 道固定菜谱有新的英乌译文，写入后随下次发布给访客。`, `${changed} fixed recipes have new translations; write them, then publish to show them to guests.`, `Нові переклади для закріплених рецептів: ${changed}. Запишіть їх і опублікуйте, щоб їх побачили гості.`)
        : w('固定菜谱的英乌译文已写入发布资料。', 'Translations of fixed recipes are already in the publication data.', 'Переклади закріплених рецептів уже є в даних публікації.')),
      missing ? h('p', { class: 'muted' }, w(`${missing} 道菜谱在知识库找不到同版修订，按原文显示。`, `${missing} recipes have no same-version record in the recipe library and show as recorded.`, `Для ${missing} рецептів у бібліотеці немає тієї самої версії; їх показано як записано.`)) : null,
      last && changed ? action : null);
  };
  async function check() {
    try { last = await api.translationPacks!(true); if (current()) paint(); }
    catch { if (current()) paint(w('暂时无法核对译文，稍后再试。', 'Translations cannot be checked right now; try again later.', 'Зараз не вдається перевірити переклади; спробуйте пізніше.')); }
  }
  async function write() {
    if (busy) return;
    busy = true; paint();
    try { last = { ...(await api.translationPacks!(false)), changed: 0 }; if (current()) afterWrite(); }
    catch { if (current()) { busy = false; paint(w('写入未完成，改动列表会显示实际结果。', 'Writing did not finish; the change list shows what was saved.', 'Запис не завершено; список змін покаже фактичний результат.')); afterWrite(); } return; }
    busy = false;
    if (current()) paint();
  }
  paint();
  void check();
  return box;
}
