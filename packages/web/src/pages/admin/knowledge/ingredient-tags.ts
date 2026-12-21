import {
  classifyKitchenIngredient, type KitchenClassification, type KitchenOwner,
} from '@canteenos/core/kitchen-catalog';
import { canAccessFavorites } from '../../../admin/local-access';
import {
  displayRecipe, getKnowledgeApi, sourceText, type ContentTranslations, type I18n, type Ingredient, type Lang, type Recipe,
} from '../../../api/knowledge';
import { h } from '../../../dom';
import { pick } from '../../../i18n';
import { markContent } from '../../content-language';
import type { Words } from './ui';
import './ingredient-tags.css';

export type IngredientLine = {
  name: I18n; translatedName?: I18n; standard?: I18n;
  state?: 'bound' | 'proposed' | 'undetermined';
};
export type IngredientTarget = { kind: 'recipe' | 'candidate'; id: string; version: string | number };
export type IndexedDish = IngredientTarget & { title: I18n; translatedTitle?: I18n; ingredients: IngredientLine[] };
export type IngredientPage = { items: IndexedDish[]; total: number; nextCursor: string | null };

export function sameDish(a: IngredientTarget, b: IngredientTarget) {
  return a.kind === b.kind && a.id === b.id && a.version === b.version;
}
function sameName(a?: I18n, b?: I18n): boolean {
  return (['zh', 'en', 'uk'] as const).every(lang => a?.[lang] === b?.[lang]);
}
function sameLines(saved: Ingredient[], indexed: IngredientLine[]): boolean {
  return saved.length === indexed.length && saved.every((row, i) => sameName(row.name, indexed[i]?.name));
}

/** The two parallel reads can see different translation batches for the same immutable recipe. */
export function matchesIndexedRecipe(recipe: Recipe, translations: ContentTranslations | undefined, indexed: IndexedDish) {
  if (!sameName(recipe.title, indexed.title) || !sameLines(recipe.ingredients ?? [], indexed.ingredients)) return false;
  const shown = displayRecipe(recipe, translations);
  return sameName(shown.title, { ...indexed.translatedTitle, ...indexed.title }) &&
    indexed.ingredients.every((line, i) => sameName(shown.ingredients?.[i]?.name, { ...line.translatedName, ...line.name }));
}

function sameProjection(item: IndexedDish, previous: IndexedDish): boolean {
  return sameName(item.title, previous.title) && sameName(item.translatedTitle, previous.translatedTitle)
    && item.ingredients.length === previous.ingredients.length && item.ingredients.every((row, i) => {
      const prior = previous.ingredients[i]!;
      return row.state === prior.state && sameName(row.standard, prior.standard)
        && sameName(row.name, prior.name) && sameName(row.translatedName, prior.translatedName);
    });
}

/** A detail can still be readable after leaving the index. Bindings and translations may also
 * change without a new recipe version, in which case the visible search result must be refreshed. */
export async function currentIndexedDish(target: IngredientTarget | IndexedDish, signal: AbortSignal): Promise<IndexedDish | undefined> {
  if (!canAccessFavorites() || signal.aborted) return;
  const query = new URLSearchParams({ kind: target.kind, id: target.id, version: String(target.version) });
  const { data } = await getKnowledgeApi().request<IngredientPage>('/kitchen/ingredient-index?' + query, { signal });
  const item = data.items[0];
  if (data.total !== 1 || data.items.length !== 1 || data.nextCursor !== null || !item || !sameDish(item, target)) return;
  if ('ingredients' in target && !sameProjection(item, target)) return;
  return item;
}

/** Only explicitly opened versions request a binding preview. No private source fields enter this projection. */
export async function detailLines(
  target: IngredientTarget | IndexedDish | undefined, saved: Ingredient[], signal: AbortSignal,
): Promise<IngredientLine[] | undefined> {
  if (!target || !canAccessFavorites() || signal.aborted) return;
  const item = 'ingredients' in target ? target : await currentIndexedDish(target, signal);
  if (item && sameLines(saved, item.ingredients)) return item.ingredients;
}

export function ownerLabel(owner: KitchenOwner, t: Words): string {
  return owner === 'chef' ? t('建议主厨', 'Chef suggested', 'Шеф-кухар · пропозиція')
    : owner === 'helper' ? t('建议帮厨', 'Helper suggested', 'Помічник · пропозиція')
    : t('先问主厨', 'Ask the chef', 'Уточнити в шеф-кухаря');
}

/** Some generic labels acquire their form from a binding, even across catalog subgroups. */
function conflictsWithBinding(original: KitchenClassification, standard: KitchenClassification): boolean {
  const source = original.subcategory?.id, linked = standard.subcategory?.id;
  if (source === 'lamb-leg' && linked === source) {
    // A generic leg can be specified later, but two explicitly opposite cuts cannot agree.
    const side = (label?: string) => label?.match(/^羊([前后])腿/)?.[1];
    const a = side(original.term), b = side(standard.term);
    return !!a && !!b && a !== b;
  }
  if (!source || !linked || source === linked) return false;
  if (source === 'peppers' && ['hot-peppers', 'sweet-peppers', 'dried-chilies'].includes(linked)) return false;
  if (source === 'pepper' && ['whole-spices', 'ground-spices'].includes(linked) &&
    original.term && standard.term?.startsWith(original.term)) return false;
  if (source === 'mushrooms' && ['fresh-mushrooms', 'dried-mushrooms'].includes(linked) &&
    original.term && standard.term?.endsWith(original.term)) return false;
  return true;
}

/** Classification can use the approved name. Literal quantities and cuts always come from the recipe itself. */
export function classifyLine(row: IngredientLine) {
  const original = classifyKitchenIngredient(row.name, row.state);
  // A historical purchase link cannot resolve an unspecified animal or a disputed cut.
  const unresolvedMeat = original.group?.id === 'meat' && !original.subcategory;
  if (row.state !== 'bound' || !row.standard || unresolvedMeat) return { original, tag: original };
  const standard = classifyKitchenIngredient(row.standard, 'bound');
  if (conflictsWithBinding(original, standard)) {
    const tag: KitchenClassification = { ...original, subcategory: undefined, defaultOwner: 'ask', question: {
      zh: '原称与绑定的标准食材不一致，请主厨核对。',
      en: 'The recorded name and linked ingredient disagree. Check with the chef.',
      uk: 'Записана назва не збігається з прив’язаним продуктом. Уточніть у шеф-кухаря.',
    } };
    return { original, tag };
  }
  return { original, tag: standard };
}

function labelPath(tag: KitchenClassification, lang: Lang, t: Words) {
  const group = tag.group?.name[lang];
  return group ? group + ' › ' + (tag.subcategory?.name[lang] ?? t('子类待核', 'Check subtype', 'Уточнити підгрупу'))
    : t('食材待辨认', 'Identify ingredient', 'Уточнити продукт');
}

export function suggestion(tag: KitchenClassification, lang: Lang, t: Words, showQuestion = true): HTMLElement {
  const owner = tag.defaultOwner;
  return h('small', { class: 'kb-kitchen-tag', 'data-kitchen-subcategory': tag.subcategory?.id ?? '', 'data-kitchen-owner': owner },
    h('span', {}, labelPath(tag, lang, t)), h('span', { class: 'kb-kitchen-owner' }, ownerLabel(owner, t)),
    showQuestion && owner === 'ask' && tag.question ? h('span', { class: 'kb-kitchen-question' }, tag.question[lang]) : null);
}

export function editorSuggestion(row: IngredientLine, lang: Lang, t: Words): HTMLElement {
  if (!Object.values(row.name).some(name => name.trim())) return h('span');
  const { original, tag } = classifyLine(row);
  const title = [pick(tag.name, lang), pick(original.amount, lang), pick(original.prep, lang)].filter(Boolean).join(' · ');
  return h('div', { class: 'kb-kitchen-hint' },
    title !== row.name[lang] ? markContent(h('small', {}, title), title, lang) : null,
    suggestion(tag, lang, t));
}

/** A translation of the entire phrase belongs with the recorded wording, not beside the count again. */
export function ingredientLabel(original: KitchenClassification, recorded: string, lang: Lang) {
  const parsed = original.amount || original.prep;
  const name = lang === 'zh' || parsed ? pick(original.name, lang) : recorded;
  // A brief translation such as “Garlic” may already omit the source count or form.
  const raw = parsed && name === recorded ? sourceText(original.original) : recorded;
  return { name, raw };
}

/** Keep authored and translated wording, even where a short display name can be split out. */
export function markIngredient(
  node: HTMLElement, saved: Ingredient, shown: Ingredient, hasAmount: boolean, line: IngredientLine | undefined, lang: Lang, t: Words,
) {
  const { original, tag } = classifyLine(line ?? saved);
  const recorded = pick(shown.name, lang);
  const parsed = original.amount || original.prep;
  const { name: label, raw } = ingredientLabel(original, recorded, lang);
  if (original.prep && !pick(shown.preparation, lang).trim()) {
    node.append(h('small', {}, t('原称中的切配', 'Preparation in the name', 'Підготовка за назвою'), ' · ', pick(original.prep, lang)));
  }
  const name = node.querySelector('strong');
  if (name && label !== recorded) {
    name.textContent = label;
    name.removeAttribute('data-untranslated');
    name.removeAttribute('title');
    name.removeAttribute('lang');
    name.classList.remove('content-untranslated');
    markContent(name, label, lang);
  }
  const amount = node.querySelector('.kb-recipe-amount');
  if (amount && original.amount) {
    const literal = pick(original.amount, lang);
    if (!hasAmount) amount.textContent = literal;
    else if (raw !== recorded && amount.textContent !== literal) {
      node.append(h('small', {}, t('原称中的用量', 'Amount in the name', 'Кількість у назві'), ' · ', literal));
    }
  }
  if (label !== raw) {
    node.append(h('small', { class: 'kb-original-name' }, t('原称', 'Original name', 'Записана назва'), ' · ',
      markContent(h('span', {}, raw), raw, lang)));
  }
  const catalogName = pick(tag.name, lang);
  if (catalogName && catalogName !== label && (line?.standard || !shown.name[lang] || parsed)) {
    node.append(h('small', { class: 'kb-original-name' }, t('归类名', 'Catalog name', 'Назва в каталозі'), ' · ',
      markContent(h('span', {}, catalogName), catalogName, lang)));
  }
  node.append(suggestion(tag, lang, t));
}
