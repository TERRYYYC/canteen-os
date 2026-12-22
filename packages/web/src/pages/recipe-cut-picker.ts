import { isRecipeCut, prepActionHasSize, type PrepAction, type RecipeCut } from '@canteenos/core';
import { h } from '../dom';
import type { Lang } from '../i18n';
import { actionText, cutStageText, recipeCutText, sizeLabel } from './prep-handoff';
import { prepNumber } from './prep-number';
import { word } from './record-display';
import { common, groups, type Group, type Words } from './cut-labels';
import './recipe-cut-picker.css';

const shortLabels = new Map([common, ...groups].flatMap(group =>
  group.choices.map(([action, ...labels]) => [action, labels] as const)));
export function cutButtonText(cut: RecipeCut, lang: Lang): string {
  const short = word(lang, ...shortLabels.get(cut.action)!);
  const action = lang === 'zh' && short.length === 1 ? actionText(cut.action, lang) : short;
  const size = cut.sizeMm ? String(cut.sizeMm).replace('.', lang === 'uk' ? ',' : '.') + word(lang, '毫米', '\u00a0mm', '\u00a0мм') : '';
  return [action, size, cut.stage ? cutStageText(cut.stage, lang) : ''].filter(Boolean).join(' · ');
}

interface PickerOptions {
  lang: Lang;
  initial?: RecipeCut;
  /** Only for editors that repaint an unfinished field. Text stays out of the recipe. */
  draft?: { invalidSize?: string };
  onChange: (cut: RecipeCut | undefined, valid: boolean) => void;
}

/** Edits a draft only. No save, assignment, inferred action or guessed size. */
export function recipeCutPicker({ lang, initial, onChange, draft = {} }: PickerOptions): HTMLElement {
  const w = (...text: Words) => word(lang, ...text);
  let action = initial?.action, stage = initial?.stage;
  const actions = new Map<PrepAction, HTMLButtonElement>();
  function choices(group: Group, main = false) {
    const label = w(...group.label);
    return h('div', { class: 'rc-group', role: 'group', 'aria-label': label, 'data-cut-common': main },
      !main && h('span', {}, label),
      ...group.choices.map(([id, ...short]) => {
        const button = h('button', { type: 'button', 'data-cut-action': id, title: actionText(id, lang) }, w(...short));
        button.addEventListener('click', () => {
          if (action !== id) size.value = '';
          action = id;
          more.open = false;
          sync(true);
          if (!main) summary.focus();
        });
        actions.set(id, button);
        return button;
      }));
  }
  const quick = choices(common, true);
  const summary = h('summary');
  const more = h('details', { 'data-cut-more': '' }, summary, ...groups.map(group => choices(group)));
  const size = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-cut-size': '',
    placeholder: w('选填', 'Optional', 'За потреби') });
  size.value = draft.invalidSize ?? String(initial?.sizeMm ?? '').replace('.', lang === 'uk' ? ',' : '.');
  size.addEventListener('input', () => sync(true));
  const dimension = h('span');
  const input = h('label', { class: 'rc-size' }, dimension, size, w('毫米', 'mm', 'мм'));
  const stages = ([undefined, 'after-cooking', 'chef-only'] as const).map(value => {
    const control = h('button', { type: 'button', 'data-cut-stage': value ?? 'prep' }, cutStageText(value, lang));
    control.addEventListener('click', () => { stage = value; sync(true); });
    return { value, control };
  });
  const clear = h('button', { type: 'button', 'data-cut-clear': '' }, w('清除切法', 'Clear cut', 'Прибрати спосіб'));
  clear.addEventListener('click', () => {
    action = undefined; stage = undefined; size.value = '';
    sync(true);
    actions.get('slice')!.focus();
  });
  const controls = h('div', { class: 'rc-controls' }, input,
    h('div', { class: 'rc-stages', role: 'group', 'aria-label': w('处理阶段', 'Stage', 'Етап') }, ...stages.map(s => s.control)), clear);
  const error = h('div', { role: 'alert', class: 'rc-error' });
  const preview = h('div', { 'data-cut-preview': '', lang: 'uk', role: 'status' });
  function sync(notify: boolean) {
    for (const [id, button] of actions) button.setAttribute('aria-pressed', String(action === id));
    const chosen = action && !common.choices.some(([id]) => id === action) ? word(lang, ...shortLabels.get(action)!) : '';
    summary.textContent = [w('更多切法', 'More cuts', 'Інші способи'), chosen].filter(Boolean).join(' · ');
    controls.hidden = !action;
    input.hidden = size.disabled = !action || !prepActionHasSize(action);
    dimension.textContent = action ? sizeLabel(action, lang) : '';
    const mm = !size.disabled && size.value.trim() ? prepNumber(size.value, lang) : undefined;
    const cut = action ? { action, ...(mm !== undefined && mm !== 'ambiguous' ? { sizeMm: mm } : {}), ...(stage ? { stage } : {}) } : undefined;
    const valid = (!cut || isRecipeCut(cut)) && mm !== 'ambiguous' && (notify || draft.invalidSize === undefined);
    for (const { value, control } of stages) {
      control.setAttribute('aria-pressed', String(value === stage));
      control.disabled = !valid;
    }
    draft.invalidSize = valid ? undefined : size.value;
    size.setAttribute('aria-invalid', String(!valid));
    error.hidden = valid;
    error.textContent = valid ? '' : mm === 'ambiguous'
      ? w('逗号有歧义，请用小数点。', 'Use a decimal point to avoid ambiguity.', 'Використайте десяткову крапку.')
      : w('请输入 0.1 至 1000 毫米，最多三位小数。', 'Enter 0.1 to 1000 mm, up to three decimal places.', 'Введіть від 0,1 до 1000 мм, до трьох десяткових знаків.');
    preview.hidden = !cut || !valid;
    const text = cut && valid ? recipeCutText(cut, 'uk') : '';
    if (valid && cut?.sizeMm) {
      const start = text.lastIndexOf(' · ') + 3;
      preview.replaceChildren(document.createTextNode(text.slice(0, start)), h('span', { class: 'rc-measure' }, text.slice(start)));
    } else preview.textContent = text;
    if (notify) onChange(valid ? cut : undefined, valid);
  }
  sync(false);
  return h('div', { class: 'recipe-cut-picker', 'data-recipe-cut-picker': '', lang },
    quick, more, controls, error, preview);
}
