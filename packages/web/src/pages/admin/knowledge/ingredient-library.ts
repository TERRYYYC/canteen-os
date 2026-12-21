import {
  classifyKitchenIngredient, isKitchenCatalogQuery, kitchenGroups, kitchenSubcategories,
  kitchenSubcategoryById, matchesKitchenIngredient, type KitchenOwner,
} from '@canteenos/core/kitchen-catalog';
import {
  getKnowledgeApi, KnowledgeError, sourceText, type ContentTranslations, type I18n, type Lang, type Recipe,
} from '../../../api/knowledge';
import { h, replace } from '../../../dom';
import { pick } from '../../../i18n';
import { markContent } from '../../content-language';
import {
  classifyLine, currentIndexedDish, ingredientLabel, matchesIndexedRecipe, ownerLabel, suggestion, translationWarning,
  type IndexedDish, type IngredientPage,
} from './ingredient-tags';
import { recipeGrid } from './recipe-view';
import { button, field, select, words } from './ui';
import './ingredient-library.css';

type Preview = { id: string; version?: number; digest?: string; status?: string; recipe: Recipe; translations?: ContentTranslations };
type Filters = { text: string; group: string; sub: string; owner: string };

function englishCount(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function nameForPage(name: I18n, translated: I18n | undefined, lang: Lang) {
  return name[lang]?.trim() || translated?.[lang]?.trim() || pick(name, lang);
}

function prepare(dish: IndexedDish, lang: Lang) {
  return { dish, title: nameForPage(dish.title, dish.translatedTitle, lang),
    lines: dish.ingredients.map(line => {
      const named = nameForPage(line.name, line.translatedName, lang);
      const classified = classifyLine(line);
      const recordedNames = classified.tag.subcategory ? [] : Object.values({ ...line.translatedName, ...line.name }).map(s => s.toLowerCase());
      return { ...ingredientLabel(classified, named, lang), ...classified, recordedNames };
    }) };
}
type Prepared = ReturnType<typeof prepare>;
type Line = Prepared['lines'][number];

function matchesName({ tag, original, raw }: Line, text: string) {
  return matchesKitchenIngredient(tag, text) ||
    (tag !== original && (!tag.subcategory || original.subcategory?.id === tag.subcategory.id) && matchesKitchenIngredient(original, text)) ||
    // A translated label must not override the catalog's decision about the recorded ingredient.
    (raw.toLocaleLowerCase() === text.toLocaleLowerCase() &&
      (raw === sourceText(original.original) || !isKitchenCatalogQuery(text)));
}

function reviewing(filter: Filters) {
  return filter.sub === '?' || filter.group === '?';
}

function matches(line: Line, filter: Filters) {
  const { tag } = line;
  if (filter.group && (tag.group?.id ?? '?') !== filter.group) return false;
  if (filter.sub && (tag.subcategory?.id ?? '?') !== filter.sub) return false;
  if (filter.owner && filter.owner !== tag.defaultOwner) return false;
  // Literal mentions help the chef investigate uncertain rows without widening normal catalog searches.
  return !filter.text || matchesName(line, filter.text) ||
    (reviewing(filter) && line.recordedNames.some(name => name.includes(filter.text.toLowerCase())));
}

/** Read one coherent snapshot. A page change or error never leaves a partial result marked as complete. */
async function readAll(signal: AbortSignal, progress: (count: number, total: number) => void): Promise<IndexedDish[]> {
  const seen = new Set<string>(), dishes = new Map<string, IndexedDish>();
  let cursor: string | null = null, total: number | undefined;
  do {
    const path: string = '/kitchen/ingredient-index?limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const data: IngredientPage = (await getKnowledgeApi().request<IngredientPage>(path, { signal })).data;
    if (signal.aborted) return [];
    if (total === undefined) total = data.total;
    if (!Number.isSafeInteger(total) || total !== data.total) throw Error('Index changed');
    for (const item of data.items) {
      const key = item.kind + '/' + item.id;
      if (dishes.has(key)) throw Error('Repeated recipe');
      dishes.set(key, item);
    }
    progress(dishes.size, total);
    cursor = data.nextCursor;
    if (cursor) {
      if (seen.has(cursor) || !data.items.length || dishes.size >= total) throw Error('Inconsistent page');
      seen.add(cursor);
    }
  } while (cursor);
  if (total !== dishes.size) throw Error('Incomplete page');
  return [...dishes.values()];
}

export function mountIngredientLibrary(host: HTMLElement, lang: Lang, signal: AbortSignal) {
  const t = words(lang), filter: Filters = { text: '', group: '', sub: '', owner: '' };
  function waitNotice(error: unknown) {
    if (!(error instanceof KnowledgeError) || error.status !== 429) return;
    const minutes = error.retryAfterSeconds && Math.ceil(error.retryAfterSeconds / 60);
    return minutes ? t(`读取过于频繁，请约 ${minutes} 分钟后再试。`,
      `Too many requests. Try again in about ${minutes} min.`,
      `Забагато запитів. Повторіть спробу приблизно через ${minutes} хв.`)
      : t('读取过于频繁，请稍后再试。', 'Too many requests. Try again later.', 'Забагато запитів. Повторіть спробу пізніше.');
  }
  const feedback = h('div', { class: 'kb-index-status' });
  const results = h('div', { class: 'kb-index-results' });
  const stats = h('p', { role: 'status', class: 'kb-index-count' });
  const refresh = button(t('重新读取', 'Refresh', 'Оновити'), () => void load());
  refresh.classList.add('kb-index-refresh');
  let open: { close(): void } | undefined;
  let catalog: Prepared[] = [];
  const current = () => host.isConnected && !signal.aborted;
  signal.addEventListener('abort', () => open?.close(), { once: true });

  const query = h('input', { type: 'search', class: 'kb-index-query', maxlength: 128,
    placeholder: t('如羊肉、葱、蒜', 'Try lamb or garlic', 'Наприклад, баранина або часник') });
  query.addEventListener('input', () => { filter.text = query.value.trim(); show(); });
  const group = select('', [['', t('全部大类', 'All groups', 'Усі групи')],
    ...kitchenGroups.map(x => [x.id, x.name[lang]] as [string, string]), ['?', t('待辨认', 'Unidentified', 'Невідомі')]], value => {
    filter.group = value; filter.sub = ''; setSubgroups(); show();
  });
  group.classList.add('kb-index-group');
  const sub = select('', [], value => { filter.sub = value; show(); });
  sub.classList.add('kb-index-sub');
  function setSubgroups() {
    const list = kitchenSubcategories.filter(item => !filter.group || item.groupId === filter.group);
    replace(sub, h('option', { value: '' }, t('全部子类', 'All subgroups', 'Усі підгрупи')),
      ...list.map(item => h('option', { value: item.id }, item.name[lang])),
      h('option', { value: '?' }, t('子类待核', 'Check subgroup', 'Уточнити підгрупу')));
    sub.value = filter.sub;
  }
  setSubgroups();
  const ownerOptions: KitchenOwner[] = ['helper', 'chef', 'ask'];
  const owner = select('', [['', t('不限', 'All', 'Усі')],
    ...ownerOptions.map(key => [key, ownerLabel(key, t)] as [string, string])], value => { filter.owner = value; show(); });
  owner.classList.add('kb-index-owner');

  function search(text: string) {
    query.value = text; filter.text = text;
    show();
  }
  function reset(text = '') {
    filter.group = filter.sub = filter.owner = group.value = owner.value = '';
    setSubgroups(); search(text);
  }
  const examples = [t('羊肉', 'Lamb', 'Баранина'), t('葱', 'Scallion', 'Зелена цибуля'),
    t('洋葱', 'Onion', 'Ріпчаста цибуля'), t('蒜', 'Garlic', 'Часник')];
  const controls = h('div', { class: 'kb-index-controls' },
    h('div', { class: 'kb-index-filters' },
      field(t('食材名称', 'Ingredient', 'Продукт'), query), field(t('大类', 'Group', 'Група'), group),
      field(t('子类', 'Subgroup', 'Підгрупа'), sub), field(t('建议分工', 'Suggested cook', 'Кому доручити'), owner)),
    h('div', { class: 'kb-index-examples' }, ...examples.map(example => button(example, () => reviewing(filter) ? search(example) : reset(example))),
      button(t('清空筛选', 'Clear filters', 'Очистити фільтри'), () => reset())));
  replace(host, h('div', { class: 'kb-index-scope' }, feedback, refresh), controls, stats, results);

  async function load() {
    if (!current() || refresh.disabled) return;
    open?.close(); catalog = []; controls.hidden = true; refresh.disabled = true;
    replace(stats); replace(results);
    const progress = h('p', { role: 'status' }, t('正在读取食材…', 'Reading ingredients…', 'Завантажуємо продукти…'));
    replace(feedback, progress);
    try {
      const entries = await readAll(signal, (n, total) => { progress.textContent = t(`已读 ${n} / ${total}`, `Read ${n} / ${total}`, `Прочитано ${n} / ${total}`); });
      if (!current()) return;
      const saved = entries.filter(x => x.kind === 'recipe').length, drafts = entries.length - saved;
      const total = entries.reduce((sum, x) => sum + x.ingredients.length, 0);
      const time = new Date().toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
      const sort = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
      catalog = entries.map(x => prepare(x, lang)).sort((a, b) => sort.compare(a.title, b.title));
      replace(feedback, h('strong', {}, t(`已入库 ${saved} 道 · 待整理 ${drafts} 道 · 食材 ${total} 行`,
        `${saved} saved · ${englishCount(drafts, 'draft')} · ${englishCount(total, 'ingredient row')}`,
        `Збережені · ${saved} / Чернетки · ${drafts} / Рядки продуктів · ${total}`)),
        h('small', {}, t(`${time} 读取全库。筛选独立于上方搜索。分工仅供参考。`,
          `Full library as of ${time}. Filters work independently of the search above. Assignments are suggestions.`,
          `Уся бібліотека станом на ${time}. Фільтри незалежні від пошуку вище. Розподіл орієнтовний.`)));
      controls.hidden = false; show();
    } catch (error) {
      if (!current()) return;
      const note = error instanceof KnowledgeError && error.status === 409
        ? t('菜谱库已更新，请重新读取。', 'The library changed. Refresh to search again.', 'Бібліотека змінилася. Оновіть пошук.')
        : t('无法读取完整食材列表，请重试。', 'Could not load all ingredients. Retry.', 'Не вдалося завантажити всі продукти. Спробуйте ще раз.');
      replace(feedback, h('p', { role: 'alert' }, waitNotice(error) ?? note));
    } finally { refresh.disabled = false; }
  }

  function show() {
    open?.close();
    const hits = catalog.map(entry => ({ ...entry, lines: entry.lines.filter(row => matches(row, filter)) })).filter(entry => entry.lines.length);
    const rows = hits.reduce((sum, entry) => sum + entry.lines.length, 0);
    stats.textContent = rows ? t(`找到 ${hits.length} 道菜，匹配 ${rows} 行食材`,
      `${englishCount(hits.length, 'recipe')} · ${englishCount(rows, 'matching row')}`,
      `Рецепти · ${hits.length} / Збіги в рядках · ${rows}`) : t('没有匹配的食材。', 'No matching ingredients.', 'Збігів немає.');
    if (reviewing(filter)) stats.append(' · ', t('也可查原称和译名中的部分文字。',
      'Also matches parts of recorded names and translations.', 'Можна шукати й за частиною записаної назви чи перекладу.'));
    replace(results);
    if (!rows && filter.text && classifyKitchenIngredient(filter.text).term === '蒜头') {
      const text = t(reviewing(filter) ? '蒜' : '大蒜', 'Garlic', 'Часник');
      const broader = { ...filter, text };
      if (catalog.some(entry => entry.lines.some(row => matches(row, broader)))) {
        results.append(button(t(`改查“${text}”`, `Search for “${text}”`, `Шукати «${text}»`), () => search(text)));
      }
    }
    // A recipe may name the requested cut while leaving its exact identity unresolved.
    // Offer a separate name search without counting it as an established subgroup.
    const label = kitchenSubcategoryById(filter.sub)?.name[lang];
    if (label && !rows && catalog.some(entry => entry.lines.some(row =>
      !row.tag.subcategory && matchesName(row, label)))) {
      const check = button(t(`查看原称含“${label}”的待核行`, `Check unresolved names for “${label}”`,
        `Уточнити записані назви для «${label}»`), () => reset(label));
      check.classList.add('kb-index-check-names');
      results.append(check);
    }
    let count = 0;
    const add = () => {
      const batch = hits.slice(count, count + 8);
      for (const entry of batch) results.append(result(entry));
      count += batch.length;
      if (count < hits.length) {
        const more = button(t('更多菜谱', 'More recipes', 'Ще рецепти'), () => { more.remove(); add(); });
        results.append(more);
      }
    };
    add();
  }

  function rowView(line: Line) {
    const { raw, name, original, tag } = line;
    const canonical = pick(tag.name, lang);
    const extra = [pick(original.amount, lang), pick(original.prep, lang)].filter(Boolean);
    const note = canonical && canonical !== name && canonical !== raw ? canonical : '';
    return h('li', { class: 'kb-index-row' },
      h('span', {}, markContent(h('strong', {}, name), name, lang), extra.length ? ' · ' + extra.join(' · ') : null,
        note ? markContent(h('small', {}, ' › ' + note), note, lang) : null,
        name !== raw ? h('small', { class: 'kb-original-name' }, t('原称', 'Original name', 'Записана назва'), ' · ',
          markContent(h('span', {}, raw), raw, lang)) : null, translationWarning(line.disputed, t)),
      suggestion(tag, lang, t, false));
  }

  function result({ dish, title, lines }: Prepared) {
    const saved = dish.kind === 'recipe';
    const scope = saved ? t('已入库', 'Saved', 'Збережено') + ' · v' + dish.version : t('待整理', 'Draft', 'Чернетка');
    const read = t('查看做法', 'View recipe', 'Відкрити рецепт');
    const preview = h('div', { class: 'kb-index-preview', id: 'index-' + dish.kind + '-' + dish.id });
    const control = button(read, () => void toggle());
    control.classList.add('kb-index-open');
    control.setAttribute('aria-expanded', 'false');
    control.setAttribute('aria-controls', preview.id);
    async function toggle() {
      if (!current()) return;
      const wasOpen = control.getAttribute('aria-expanded') === 'true';
      open?.close();
      if (wasOpen) return;
      const request = new AbortController();
      open = { close() {
        request.abort(); open = undefined;
        control.textContent = read; control.setAttribute('aria-expanded', 'false'); replace(preview);
      } };
      control.setAttribute('aria-expanded', 'true');
      control.textContent = t('收起做法', 'Close recipe', 'Згорнути рецепт');
      const visible = () => current() && !request.signal.aborted && preview.isConnected;
      replace(preview, h('p', { role: 'status' }, t('正在读取做法…', 'Loading recipe…', 'Завантажуємо рецепт…')));
      try {
        const path = saved ? `/recipes/${dish.id}/revisions/${dish.version}` : `/favorites/candidates/${dish.id}`;
        const [{ data }, indexed] = await Promise.all([
          getKnowledgeApi().request<Preview>(path, { signal: request.signal }),
          currentIndexedDish(dish, request.signal),
        ]);
        if (!visible()) return;
        if (!indexed || data.id !== dish.id || (saved ? data.version !== dish.version : data.digest !== dish.version || data.status !== 'needs_review')
          || !matchesIndexedRecipe(data.recipe, data.translations, indexed)) throw Error('Stale dish');
        replace(preview, recipeGrid(data.recipe, data.translations, lang, t, indexed),
          saved ? h('a', { class: 'kb-link', href: '#/admin/knowledge/' + dish.id },
            t('编辑当前菜谱', 'Edit current recipe', 'Редагувати поточний рецепт')) : null);
      } catch (error) {
        if (visible()) replace(preview, h('p', { role: 'alert' }, waitNotice(error) ?? t('无法核对这版做法，请重新读取食材列表。',
          'This version could not be verified. Refresh the list.', 'Не вдалося перевірити версію рецепта. Оновіть список.')));
      }
    }
    const limit = filter.text || filter.group || filter.sub || filter.owner ? lines.length : 3;
    return h('article', { class: 'kb-index-result' },
      h('div', { class: 'kb-index-title' }, markContent(h('h4', {}, title), title, lang), h('small', {}, scope), control),
      h('ul', {}, ...lines.slice(0, limit).map(rowView)),
      lines.length > limit ? h('small', { class: 'kb-muted' }, t(`另有 ${lines.length - limit} 行，展开做法查看全部`,
        `${englishCount(lines.length - limit, 'more row')} in the recipe`, `Ще рядків у рецепті · ${lines.length - limit}`)) : null, preview);
  }
  void load();
}
