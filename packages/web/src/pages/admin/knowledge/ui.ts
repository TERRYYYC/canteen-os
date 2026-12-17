import { h } from '../../../dom';
import { getLang, LANG_NAME, type Lang } from '../../../i18n';
import type { I18n } from '../../../api/knowledge';
export const words = (lang: Lang) => (zh: string, en: string, uk: string) => ({ zh, en, uk })[lang];
export type Words = ReturnType<typeof words>;
export function button(text: string, action: () => void, primary = false): HTMLButtonElement {
  const el = h('button', { type: 'button', class: primary ? 'kb-primary' : '' }, text);
  el.addEventListener('click', action); return el;
}
export function field(text: string, control: HTMLElement): HTMLLabelElement { if(['INPUT','TEXTAREA','SELECT'].includes(control.tagName)&&!control.getAttribute('aria-label'))control.setAttribute('aria-label',text); return h('label', { class: 'kb-field' }, h('span', {}, text), control); }
export function input(value: string, change: (value: string) => void, multiline = false): HTMLInputElement | HTMLTextAreaElement {
  const el = multiline ? h('textarea', { rows: 3 }) : h('input', { type: 'text' });
  el.value = value; el.addEventListener('input', () => change(el.value)); return el;
}
export function select(value: string, options: [string, string][], change: (value: string) => void): HTMLSelectElement {
  const el = h('select', {}, ...options.map(([id, text]) => h('option', { value: id }, text)));
  el.value = value; el.addEventListener('change', () => change(el.value)); return el;
}
const entryLanguages: Lang[] = ['zh', 'en', 'uk'];
export function recipeLanguage(language: Lang, t: Words, choose: (next: Lang) => void): HTMLElement {
  const label = t('录入语言', 'Recipe language', 'Мова рецепта');
  const choices = entryLanguages.map(lang => {
    const control = button(LANG_NAME[lang], () => { if (lang !== language) choose(lang); });
    control.setAttribute('lang', lang);
    control.setAttribute('aria-pressed', String(lang === language));
    return control;
  });
  return h('div', { class: 'kb-entry-language', role: 'group', 'aria-label': label, 'data-testid': 'recipe-language' },
    h('strong', {}, label), h('div', {}, ...choices),
    h('small', {}, t('灰字仅供参考，不会存为译文。', 'Grey hints are not saved as translations.', 'Сірі підказки не зберігаються як переклад.')));
}
/**
 * `hint` holds machine translations of the saved text (ADR-0013 §3). They appear only as grey hints in an empty
 * field and are saved only if a person adopts them; nothing is filled in automatically. `valid` is asked again at
 * the moment of adoption: once the source text (or, for a row's other fields, the row name) has changed since the
 * hint was made, the hint is removed instead of adopted.
 */
export function multilingual(title: string, value: I18n | undefined, change: (value: I18n) => void, multiline = false, language?: Lang, hint?: I18n, valid?: () => boolean): HTMLElement {
  const local = { ...value };
  const languages = language ? [language] : entryLanguages;
  return h('fieldset', { class: language ? 'kb-languages kb-one-language' : 'kb-languages' }, h('legend', {}, title), ...languages.map(lang => {
    const name = LANG_NAME[lang];
    const control = input(local[lang] || '', text => {
      if (text.trim()) local[lang] = text; else delete local[lang]; change({ ...local });
    }, multiline);
    const machine = !local[lang] ? hint?.[lang] : undefined;
    if (language) {
      control.setAttribute('aria-label', title + ' · ' + name);
      control.setAttribute('lang', lang);
      // Never seed a missing translation with the text of another language.
      const other = entryLanguages.find(key => key !== lang && local[key]);
      if (machine) { control.setAttribute('placeholder', machine); control.setAttribute('data-machine-hint', ''); }
      else if (other) control.setAttribute('placeholder', local[other]!);
    } else if (machine) { control.setAttribute('placeholder', machine); control.setAttribute('data-machine-hint', ''); }
    if (!machine) return field(name, control);
    const t = words(getLang());
    const note = h('small', { class: 'kb-muted' }, t('灰字是 AI 译文，采用后才保存', 'The grey text is an AI translation; it is saved only if you use it', 'Сірий текст — переклад ШІ; він зберігається, лише якщо ви його використаєте'));
    const adopt = button(t('采用 AI 译文', 'Use AI translation', 'Використати переклад ШІ'), () => {
      if (valid && !valid()) {
        // The text it translated has changed in this editor: the hint no longer describes it.
        if (control.getAttribute('placeholder') === machine) control.removeAttribute('placeholder');
        control.removeAttribute('data-machine-hint');
        note.textContent = t('原文已改，AI 译文不再适用', 'The source changed; the AI translation no longer applies', 'Оригінал змінено; переклад ШІ більше не підходить');
        note.setAttribute('data-machine-stale', '');
        adopt.remove();
        return;
      }
      (control as HTMLInputElement).value = machine;
      local[lang] = machine; change({ ...local });
      adopt.remove();
    });
    adopt.setAttribute('data-adopt-machine', lang);
    return h('div', { class: 'kb-machine-field' }, field(name, control), note, adopt);
  }));
}
export function section(title: string, ...children: HTMLElement[]): HTMLElement { return h('section', { class: 'kb-panel' }, h('h3', {}, title), ...children); }
export function order<T>(items: T[], index: number, change: () => void, remove: () => void, t: Words, compact = false): HTMLElement {
  const up = button(t('上移', 'Move up', 'Вгору'), () => { [items[index - 1], items[index]] = [items[index]!, items[index - 1]!]; change(); });
  const down = button(t('下移', 'Move down', 'Вниз'), () => { [items[index + 1], items[index]] = [items[index]!, items[index + 1]!]; change(); });
  up.disabled = index === 0; down.disabled = index === items.length - 1;
  const drop = button(t('移除', 'Remove', 'Вилучити'), remove);
  if (compact) {
    for (const [item, glyph] of [[up, '↑'], [down, '↓'], [drop, '×']] as const) {
      item.setAttribute('aria-label', item.textContent!);
      item.setAttribute('title', item.textContent!);
      item.textContent = glyph;
    }
  }
  return h('div', { class: compact ? 'kb-actions kb-row-order' : 'kb-actions' }, up, down, drop);
}
export function safeExternal(url?: string): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null; } catch { return null; }
}
export function jsonEvidence(value: unknown, title: string): HTMLElement {
  return h('details', { class: 'kb-evidence' }, h('summary', {}, title), h('pre', {}, JSON.stringify(value, null, 2)));
}
