/**
 * A read-only recipe in the page language (ADR-0013 §3): machine translations beside the document fill only the
 * languages it lacks, untranslated text keeps the recorded words and is marked. Used by the drafts preview and the
 * revision history; nothing here is ever saved back.
 */
import { displayRecipe, machineAmount, machineRowText, type ContentTranslations, type I18n, type Ingredient, type Lang, type Recipe } from '../../../api/knowledge';
import { h } from '../../../dom';
import { pick } from '../../../i18n';
import { markContent } from '../../content-language';
import { recipeCutText } from '../../prep-handoff';
import type { Words } from './ui';
import { startIngredientRead } from './ingredient-reads';
import type { IndexedDish, IngredientTarget } from './ingredient-tags';

const squash = (text: string) => text.replace(/\s+/g, '').toLowerCase();

/** The structured amount a row records: a legacy exact amount or a format 3 original quantity. */
export function structuredAmount(row: Ingredient, t: Words): string | undefined {
  if (row.amount?.kind === 'exact') return `${row.amount.value} ${row.amount.unit}`.trim() || undefined;
  const qty = row.originalQty;
  if (!qty) return undefined;
  return qty.unit === 'to-taste' ? t('适量', 'To taste', 'За смаком') : [qty.value, qty.unit].filter(Boolean).join(' ') || undefined;
}

/** The recorded amount words (legacy `amount.raw`, format 3 `originalAmount`), kept apart from the structured amount. */
export function recordedWords(row: Ingredient): string | undefined {
  const text = (row.amount ? row.amount.raw : row.originalAmount)?.trim();
  return text || undefined;
}

/**
 * The amount of one row: the structured amount and, beside it, the recorded words in the page language when the KB
 * has a matching translation of exactly those words. Both stay visible: 300 g recorded with 「两满勺」 shows
 * "300 g (two full spoonfuls)", never only the translated words.
 */
// Metric unit names a legacy exact amount may record in Chinese; only these are written in the page language.
const METRIC: Record<string, { en: string; uk: string }> = { 克: { en: 'g', uk: 'г' }, 千克: { en: 'kg', uk: 'кг' }, 公斤: { en: 'kg', uk: 'кг' },
  毫克: { en: 'mg', uk: 'мг' }, 毫升: { en: 'ml', uk: 'мл' }, 升: { en: 'l', uk: 'л' } };
function localUnits(row: Ingredient, structured: string, lang: Lang): string {
  if (lang === 'zh' || row.amount?.kind !== 'exact') return structured;
  const unit = METRIC[row.amount.unit.trim()];
  return unit ? `${row.amount.value} ${unit[lang]}`.trim() : structured;
}

export function amountView(row: Ingredient, translations: ContentTranslations | undefined, lang: Lang, t: Words): HTMLElement {
  const structured = structuredAmount(row, t), recorded = recordedWords(row);
  const machine = machineAmount(row, translations, lang);
  // The locator's original words are the recorded words, or the exact value and unit when none were kept: then the
  // structured amount is those words, and English or Ukrainian shows their same-version translation.
  const same = Boolean(structured && (!recorded || squash(recorded) === squash(structured)));
  const lead = structured ? (same && machine ? machine : localUnits(row, structured, lang)) : undefined;
  const words = recorded && !same ? machine ?? recorded : undefined;
  const node = h('span', { class: 'kb-recipe-amount' });
  if (lead) node.append(markContent(h('span', { 'data-amount-structured': '' }, lead), lead, lang));
  if (words) {
    if (lead) node.append(lang === 'zh' ? '（' : ' (');
    node.append(markContent(h('span', { 'data-amount-words': '' }, words), words, lang));
    if (lead) node.append(lang === 'zh' ? '）' : ')');
  }
  if (!lead && !words) node.append(t('用量未说明', 'Amount not specified', 'Кількість не вказано'));
  return node;
}

type Target = IngredientTarget | IndexedDish;

/** Old free text can describe a different cut. Label both sources when they appear together. */
export const originalPreparation = (t: Words) => t('原方处理', 'Original preparation', 'Підготовка за рецептом');
export function savedCutText(row: Ingredient, lang: Lang, t: Words) {
  if (!row.prepCut) return '';
  const cut = recipeCutText(row.prepCut, lang);
  return row.preparation || row.kitchenPrep?.size || row.kitchenPrep?.note || row.rawText
    ? t('菜谱切法', 'Recipe cut', 'Нарізання за рецептом') + ' · ' + cut : cut;
}

export function ingredientList(saved: Recipe, translations: ContentTranslations | undefined, lang: Lang, t: Words, target?: Target): HTMLElement {
  const recipe = displayRecipe(saved, translations);
  const text = (value: I18n | undefined) => pick(value, lang);
  const marked = <T extends HTMLElement>(node: T, value: string) => markContent(node, value, lang);
  const rows = (recipe.ingredients ?? []).map(row => {
    const size = row.kitchenPrep?.size?.trim();
    const sizeText = size ? machineRowText(row, translations, 'kitchenPrep.size', lang) ?? size : '';
    const note = row.kitchenPrep?.note ? text(row.kitchenPrep.note) : '';
    const preparation = text(row.preparation);
    const recorded = (attr: string, label: string, value: string) => row.prepCut
      ? h('small', { [attr]: '' }, label + ' · ', marked(h('span', {}, value), value))
      : marked(h('small', { [attr]: '' }, value), value);
    return h('li', { class: 'kb-recipe-ingredient' },
      marked(h('strong', {}, text(row.name)), text(row.name)),
      amountView(row, translations, lang, t),
      row.prepCut ? h('small', { 'data-recipe-cut': '', lang }, savedCutText(row, lang, t)) : null,
      preparation ? recorded('data-original-preparation', originalPreparation(t), preparation) : null,
      sizeText ? h('small', { 'data-kitchen-size': '' },
        row.prepCut ? t('原有规格', 'Recorded size', 'Записаний розмір') + ' · ' : t('切配尺寸', 'Cut size', 'Розмір нарізання') + ': ',
        marked(h('span', {}, sizeText), sizeText)) : null,
      note ? recorded('data-kitchen-note', t('原有备注', 'Recorded note', 'Записана примітка'), note) : null);
  });
  const list = h('ul', { class: 'kb-recipe-ingredients' }, ...rows);
  if (rows.length && import.meta.env?.VITE_LOCAL_MODE === '1') {
    const container = h('div', { class: 'kb-ingredients-read' }, list);
    const read = startIngredientRead();
    const current = () => !read.signal.aborted && list.isConnected;
    void import('./ingredient-tags.js').then(async ({ detailLines, markIngredient }) => {
      if (!current()) return;
      const lines = await detailLines(target, saved.ingredients ?? [], read.signal).catch(() => undefined);
      if (!current()) return;
      if (!lines) container.prepend(h('p', { class: 'kb-muted' },
        t('按原称建议归类，未核对本版绑定。', 'Suggestions use the recorded names. Version links are unverified.',
          'Поради за записаними назвами. Зв’язки цієї версії не перевірено.')));
      rows.forEach((node, i) => {
        const original = saved.ingredients![i]!, shown = recipe.ingredients![i]!;
        markIngredient(node, original, shown, Boolean(structuredAmount(shown, t) || recordedWords(shown)), lines?.[i], lang, t);
      });
    }).catch(() => {
      if (current()) container.prepend(h('p', { class: 'kb-muted' }, t('暂时无法显示分类建议。', 'Suggestions unavailable.', 'Поради тимчасово недоступні.')));
    }).finally(() => read.abort());
    return container;
  }
  return list;
}

/** The ingredients and method of a recipe, as the drafts preview and the revision history show them. */
export function recipeGrid(saved: Recipe, translations: ContentTranslations | undefined, lang: Lang, t: Words, target?: Target): HTMLElement {
  const recipe = displayRecipe(saved, translations);
  const text = (value: I18n | undefined) => pick(value, lang);
  const marked = <T extends HTMLElement>(node: T, value: string) => markContent(node, value, lang);
  return h('div', { class: 'kb-full-recipe-grid' },
    h('section', {}, h('h4', {}, t('食材', 'Ingredients', 'Інгредієнти')), ingredientList(saved, translations, lang, t, target)),
    h('section', {}, h('h4', {}, t('做法', 'Method', 'Приготування')),
      h('ol', { class: 'kb-recipe-steps' }, ...(recipe.steps ?? []).map(step => marked(h('li', { class: 'kb-recipe-step' }, text(step.text)), text(step.text))))));
}

/** A saved revision for reading: title, description, ingredients and method in the page language. */
export function readableRevision(saved: Recipe, translations: ContentTranslations | undefined, lang: Lang, t: Words, target?: Target): HTMLElement {
  const recipe = displayRecipe(saved, translations);
  const title = pick(recipe.title, lang), description = recipe.description ? pick(recipe.description, lang) : '';
  return h('div', { class: 'kb-full-recipe', 'data-readable-revision': '' },
    markContent(h('h3', {}, title), title, lang),
    description ? markContent(h('p', {}, description), description, lang) : null,
    recipeGrid(saved, translations, lang, t, target));
}
