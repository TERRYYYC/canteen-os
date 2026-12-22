import type { I18n, Lang } from '../../../api/knowledge';
import { h } from '../../../dom';
import { words } from './ui';
import vocab from '../../../../../../services/knowledge-base/contracts/dish-tags.json';
import './dish-tags.css';

export { vocab };
export const dimensions = ['cuisine', 'heat', 'category', 'methods'] as const;
export type Dimension = typeof dimensions[number];
export type DishTags = { cuisine: string; heat: string; category: string; methods: string[] };
export type TagFilter = Partial<Record<Dimension, string>>;
export interface TaggedDish {
  kind: 'recipe' | 'candidate'; id: string; version: number | string; title: I18n; translatedTitle?: I18n;
  revision: number; tags: DishTags; origin: 'suggested' | 'curated' | 'chef';
}
type Page = { items: TaggedDish[]; total: number; nextCursor: string | null };
type Read = <T>(path: string, options?: RequestInit) => Promise<{data:T}>;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const translations = (dim: Dimension): Record<string, Record<Lang, string>> => vocab[dim].values;
const object = (x: unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const names = (x: unknown) => object(x) && Object.entries(x).every(([k, v]) => ['zh', 'uk', 'en'].includes(k) && typeof v === 'string');
const known = (dim: Dimension, key: unknown) => typeof key === 'string' && Object.hasOwn(vocab[dim].values, key);

export function validTaggedDish(x: unknown): x is TaggedDish {
  if (!object(x) || !object(x.tags)) return false;
  const { id, version, title, translatedTitle, origin, revision, tags } = x;
  return typeof id === 'string' && uuid.test(id) && names(title) && (translatedTitle === undefined || names(translatedTitle)) &&
    (x.kind === 'recipe' ? typeof version === 'number' && Number.isSafeInteger(version) && version > 0 :
      x.kind === 'candidate' && typeof version === 'string' && hex.test(version)) &&
    (origin === 'chef' || origin === 'suggested' || origin === 'curated') &&
    typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 &&
    Object.keys(tags).length === 4 && known('cuisine', tags.cuisine) && known('category', tags.category) && known('heat', tags.heat) &&
    Array.isArray(tags.methods) && tags.methods.length <= 16 && tags.methods.every(key => known('methods', key)) &&
    new Set(tags.methods).size === tags.methods.length;
}

/** Reject a partial or mixed snapshot. A fresh tag read must not alter the recipe or the plan. */
export async function readDishTags(request: Read, signal?: AbortSignal): Promise<TaggedDish[]> {
  const seen = new Set<string>(), result = new Map<string, TaggedDish>();
  let cursor: string | null = null, total: number | undefined;
  do {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const path: string = '/kitchen/dish-tags?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const { data }: { data: Page } = await request<Page>(path, { signal });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!Array.isArray(data.items) || data.items.length > 100 || !Number.isSafeInteger(data.total) ||
        data.total < 0 || (total !== undefined && data.total !== total)) throw Error('Invalid dish tag page');
    total = data.total;
    for (const item of data.items) {
      if (!validTaggedDish(item)) throw Error('Invalid dish tag');
      const key = item.kind + ':' + item.id;
      if (result.has(key)) throw Error('Duplicate dish tag');
      result.set(key, item);
    }
    cursor = data.nextCursor;
    if (cursor !== null) {
      if (typeof cursor !== 'string' || !/^[a-f0-9]{64}_[1-9][0-9]{0,8}$/.test(cursor) || seen.has(cursor) ||
          !data.items.length || result.size >= total) throw Error('Inconsistent dish tag page');
      seen.add(cursor);
    }
  } while (cursor);
  if (result.size !== total) throw Error('Incomplete dish tag index');
  return [...result.values()];
}

// Carry the exact version/digest through every lookup. Titles cannot identify a recipe.
export function tagIndex(dishes: readonly TaggedDish[]) {
  const index = new Map<string, TaggedDish>();
  for (const dish of dishes) {
    index.set(dish.kind + ':' + dish.id + ':' + dish.version, dish);
    if (dish.kind === 'recipe') index.set('kb-' + dish.id.replaceAll('-', '') + '-v' + dish.version, dish);
  }
  return index;
}

export function tagsForChoice(index: ReadonlyMap<string, TaggedDish>, choice: string, digest?: string) {
  return index.get(choice.startsWith('candidate:') ? choice + ':' + digest : choice);
}

function values(tags: DishTags, dim: Dimension) {
  return dim === 'methods' ? (tags.methods.length ? tags.methods : ['unknown']) : [tags[dim]];
}
export function matchesDishTags(tags: DishTags, filter: TagFilter) {
  return dimensions.every(dim => !filter[dim] || values(tags, dim).includes(filter[dim]!));
}
export function tagLabel(dim: Dimension, key: string, lang: Lang) {
  return known(dim, key) ? translations(dim)[key]![lang] : vocab.heat.values.unknown[lang];
}

export function tagChips(dish: TaggedDish, lang: Lang, show: readonly Dimension[] = dimensions): HTMLElement {
  const chips = show.flatMap(dim => values(dish.tags, dim).map(key => {
    const label = tagLabel(dim, key, lang), title = vocab[dim].label[lang] + ' · ' + label;
    return h('span', { class: 'dish-tag', 'data-dimension': dim, 'data-tag': key, title },
      key === 'unknown' ? title : label);
  }));
  return h('span', { class: 'dish-tag-list', 'data-origin': dish.origin }, ...chips);
}

/** Counts are computed with the other three facets applied. No zero-result facet is silently relaxed. */
export function tagFilters(lang: Lang, filter: TagFilter, onChange: (next: TagFilter) => void, dishes: readonly TaggedDish[]) {
  const t = words(lang);
  const controls = dimensions.map(dim => {
    const title = vocab[dim].label[lang];
    const next = { ...filter };
    delete next[dim];
    const counts = new Map<string, number>();
    for (const { tags } of dishes) if (matchesDishTags(tags, next)) {
      for (const value of values(tags, dim)) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const keys = new Set([...Object.keys(translations(dim)), 'unknown']);
    const options = [...keys].filter(key => key === filter[dim] || counts.has(key)).map(key =>
      h('option', { value: key, selected: filter[dim] === key }, tagLabel(dim, key, lang) + ' (' + (counts.get(key) ?? 0) + ')'));
    const select = h('select', { 'data-dish-filter': dim, 'aria-label': title, 'data-focus': 'facet-' + dim },
      h('option', { value: '', selected: !filter[dim] }, t('全部', 'All', 'Усі')), ...options);
    select.value = filter[dim] ?? '';
    select.addEventListener('change', () => onChange(select.value ? { ...next, [dim]: select.value } : next));
    return h('label', {}, h('span', {}, title), select);
  });
  const reset = h('button', { type: 'button', class: 'dish-clear-tags', 'data-focus': 'facet-reset',
    disabled: !dimensions.some(dim => filter[dim]) }, t('清除筛选', 'Clear filters', 'Скинути фільтри'));
  reset.addEventListener('click', () => onChange({}));
  return h('div', { class: 'dish-tag-filters', lang }, ...controls, reset,
    filter.heat === 'optional' ? h('small', { class: 'dish-heat-note' }, t(
      '辣椒可选的菜仍可能用到辣酱或蘸料，请核对做法。',
      'With optional chili, sauces or dips can still be spicy. Check the recipe.',
      'Навіть якщо чилі додають за бажанням, соуси можуть бути гострими. Перевірте рецепт.')) : null);
}
