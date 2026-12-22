import { isRecipeCut, prepActionHasSize, type PrepAction, type RecipeCut } from '@canteenos/core';
import { h } from '../dom';
import type { Lang } from '../i18n';
import { actionText, cutStageText, recipeCutText, sizeLabel } from './prep-handoff';
import { prepNumber } from './prep-number';
import { word } from './record-display';
import './recipe-cut-picker.css';

type Words = readonly [string, string, string];
type Group = { label: Words; choices: readonly (readonly [PrepAction, ...Words])[] };
// Short labels fit a finger-sized control. The title, preview and handoff use the full instruction.
const common: Group = {
  label: ['常用切法', 'Common cuts', 'Основні способи'],
  choices: [
    ['slice', '片', 'Slices', 'Скибочки'], ['chunks', '块', 'Chunks', 'Шматки'],
    ['segments', '段', 'Sections', 'Відрізки'], ['dice', '丁', 'Cubes', 'Кубики'],
    ['shred', '丝', 'Thin strips', 'Соломка'], ['strips', '条', 'Strips', 'Смужки'],
    ['mince', '末', 'Mince', 'Посікти'], ['whole', '不切', 'Whole', 'Не різати'],
  ],
};
const groups: Group[] = [
  { label: ['片与圈', 'Slices and rings', 'Скибочки й кільця'], choices: [
    ['thin-slice', '薄片', 'Thin slices', 'Тонкі скибочки'], ['thick-slice', '厚片', 'Thick slices', 'Товсті скибочки'],
    ['diagonal-slice', '斜片', 'Diagonal slices', 'Скибочки навскіс'], ['rings', '圈', 'Rings', 'Кільця'],
    ['half-rings', '半圈', 'Half rings', 'Півкільця'],
  ] },
  { label: ['块、丁与段', 'Chunks, cubes and sections', 'Шматки, кубики й відрізки'], choices: [
    ['large-chunks', '大块', 'Large chunks', 'Великі шматки'], ['small-chunks', '小块', 'Small chunks', 'Невеликі шматки'],
    ['roll-cut', '滚刀块', 'Rolling cut', 'Навскіс з поворотом'], ['small-dice', '小丁', 'Small cubes', 'Дрібні кубики'],
    ['wedges', '瓣', 'Wedges', 'Часточки'], ['diagonal-segments', '斜段', 'Diagonal sections', 'Відрізки навскіс'],
  ] },
  { label: ['丝与碎料', 'Strips and finer cuts', 'Соломка й подрібнення'], choices: [
    ['fine-shred', '细丝', 'Fine matchsticks', 'Тонка соломка'], ['coarse-shred', '粗丝', 'Thick matchsticks', 'Груба соломка'],
    ['grate', '擦丝', 'Grate', 'Натерти'], ['crush', '拍碎', 'Crush', 'Розчавити'],
    ['chop', '剁碎', 'Chop', 'Порубати'], ['paste', '捣泥', 'Pound into paste', 'Розтовкти в пасту'],
  ] },
  { label: ['去皮与带皮', 'Skin off or on', 'Зі шкіркою або без'], choices: [
    ['peel-whole', '去皮不切', 'Peel, leave whole', 'Очистити, не різати'],
    ['peel-slice', '去皮切片', 'Peel and slice', 'Очистити й нарізати скибочками'],
    ['peel-dice', '去皮切丁', 'Peel and dice', 'Очистити й нарізати кубиками'],
    ['peel-shred', '去皮切丝', 'Peel, thin strips', 'Очистити й нарізати соломкою'],
    ['peel-large', '去皮切大块', 'Peel, large chunks', 'Очистити й нарізати великими шматками'],
    ['skin-chunks', '带皮切块', 'Chunks, skin on', 'Шматки зі шкіркою'],
    ['skin-segments', '带皮切段', 'Sections, skin on', 'Відрізки зі шкіркою'],
  ] },
  { label: ['剖开与分拆', 'Opening and separating', 'Розрізання й розділення'], choices: [
    ['split', '切开', 'Cut open', 'Розрізати'], ['split-lengthwise', '纵剖', 'Split lengthwise', 'Розрізати вздовж'],
    ['split-deseed', '切开去籽', 'Cut and deseed', 'Розрізати й видалити насіння'],
    ['florets', '掰小朵', 'Small florets', 'На суцвіття'], ['tear', '手撕', 'Tear', 'Порвати руками'],
    ['wash-whole', '洗净不切', 'Wash, leave whole', 'Помити, не різати'],
  ] },
  { label: ['纹理与花刀', 'Grain and scoring', 'Волокна й надрізи'], choices: [
    ['against-grain', '逆纹切片', 'Slice across grain', 'Скибочки поперек волокон'],
    ['along-grain', '顺纹切丝', 'Shred along grain', 'Соломка вздовж волокон'],
    ['score', '划花刀', 'Score', 'Зробити надрізи'], ['slit', '厚处划开', 'Slit thick parts', 'Надрізати товсті місця'],
    ['butterfly', '片开摊平', 'Butterfly', 'Розгорнути як книжку'],
  ] },
];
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
