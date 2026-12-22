import { canAccessFavorites } from '../../../admin/local-access';
import { onAuthSessionChange } from '../../../admin/token';
import {
  createAttempt, getKnowledgeApi, KnowledgeError, type Attempt, type ContentTranslations, type Lang, type Recipe,
} from '../../../api/knowledge';
import { h, replace } from '../../../dom';
import { pick } from '../../../i18n';
import {
  registerAuxiliaryEdits, type AuxiliaryEditHandle, type AuxiliaryEditState, type AuxiliaryOperation,
} from '../../../view-models/reload-safety';
import { markContent } from '../../content-language';
import {
  dimensions, matchesDishTags, readDishTags, tagChips, tagFilters, tagLabel, validTaggedDish, vocab,
  type DishTags, type TaggedDish, type TagFilter,
} from './dish-tags';
import { startIngredientRead } from './ingredient-reads';
import { recipeGrid } from './recipe-view';
import { button, field, select, words } from './ui';
import './dish-tag-library.css';

type Preview = { id: string; version?: number; digest?: string; status?: string; recipe: Recipe; translations?: ContentTranslations };
type Edit = {
  dish: TaggedDish;
  tags: DishTags;
  state: AuxiliaryEditState;
  registration: AuxiliaryEditHandle;
  pending?: { request: Attempt; ticket: AuxiliaryOperation; reset: boolean };
  confirmReset?: boolean;
  error?: unknown;
  conflict?: boolean;
  latest?: TaggedDish | null;
  redraw?: (saved?: TaggedDish, replayed?: boolean) => void;
};

// The editor alone outlives its view. Never persist a catalog, title or pending request in browser storage.
let draft: Edit | undefined;
const sameVersion = (a: TaggedDish, b: TaggedDish) => a.kind === b.kind && a.id === b.id && a.version === b.version;
const sameTags = (a: DishTags, b: DishTags) => a.cuisine === b.cuisine && a.heat === b.heat && a.category === b.category
  && a.methods.length === b.methods.length && a.methods.every(method => b.methods.includes(method));

function begin(dish: TaggedDish): Edit {
  const state: AuxiliaryEditState = { generation: 0, dirty: false, phase: 'idle' };
  const registration = registerAuxiliaryEdits({ ownerId: 'dish-tags:' + crypto.randomUUID(),
    identity: { kind: 'dish-tags', id: dish.kind }, operationTracking: 'tickets', read: () => state });
  return { dish, tags: { ...dish.tags, methods: [...dish.tags.methods] }, registration, state };
}

function finish(edit: Edit) {
  if (draft === edit) draft = undefined;
  edit.state.dirty = false;
  edit.state.phase = 'idle';
  edit.registration.dispose();
}

onAuthSessionChange(() => {
  if (draft) {
    draft.redraw = undefined;
    draft.registration.dispose();
    draft = undefined;
  }
});
window.addEventListener('beforeunload', event => {
  if (draft && (draft.state.dirty || draft.pending)) { event.preventDefault(); event.returnValue = ''; }
});

async function save(edit: Edit, reset = false) {
  if (draft !== edit || edit.state.phase === 'busy' || edit.conflict || !canAccessFavorites()) return;
  const verifying = edit.state.phase === 'unknown';
  const { kind, id, version, revision } = edit.dish;
  const pending = edit.pending ??= {
    request: createAttempt('/kitchen/dish-tags', 'PUT', { kind, id, version, revision, baseTags: edit.dish.tags, tags: reset ? null : edit.tags }),
    ticket: edit.registration.beginOperation('write'), reset,
  };
  edit.state.generation++;
  edit.state.phase = 'busy';
  edit.error = undefined;
  // A failed reset must never turn into a save of the former chef tags.
  edit.confirmReset = pending.reset;
  if (pending.reset) edit.state.dirty = true;
  edit.redraw?.();
  let saved: TaggedDish | undefined, replayed = false;
  try {
    const result = await getKnowledgeApi().send<unknown>(pending.request);
    const data = result.data;
    if (!validTaggedDish(data) || !sameVersion(data, edit.dish) || data.revision !== revision + 1 ||
        (pending.reset ? data.origin === 'chef' : data.origin !== 'chef' || !sameTags(data.tags, edit.tags))) {
      throw new KnowledgeError('Invalid dish tag receipt', 0);
    }
    edit.registration.settleOperation(pending.ticket, 'completed');
    // A PUT receipt omits translations. Only tags change on this exact version, so keep its displayed names.
    saved = { ...edit.dish, revision: data.revision, tags: data.tags, origin: data.origin };
    replayed = result.replayed === 'true';
    finish(edit);
  } catch (error) {
    edit.error = error;
    // A gateway refusal while checking a lost reply says nothing about the first attempt.
    // The KB checks stored receipts before it can return a definitive version or key conflict.
    const conflict = error instanceof KnowledgeError && error.status === 409 &&
      ['TAG_REVISION_CONFLICT', 'VERSION_CONFLICT', 'IDEMPOTENCY_KEY_REUSED'].includes(error.code);
    if (!(error instanceof KnowledgeError) || error.uncertain || error.code === 'session_changed' || (verifying && !conflict)) {
      edit.registration.markUnknown(pending.ticket);
      edit.state.phase = 'unknown';
    } else {
      edit.registration.settleOperation(pending.ticket, 'failed');
      edit.pending = undefined;
      edit.state.phase = 'idle';
      edit.conflict = error.status === 409;
    }
  }
  edit.state.generation++;
  edit.redraw?.(saved, replayed);
}

export function dishTagLibrary(lang: Lang, active: () => boolean): HTMLElement {
  const t = words(lang);
  const body = h('div', { class: 'kb-tag-body' });
  const panel = h('details', { class: 'kb-dish-tags', lang },
    h('summary', {}, t('按标签选菜', 'Find dishes by tag', 'Знайти страви за мітками'),
      h('small', {}, t('菜系、辣度、菜型与做法 · 已入库和待整理', 'Cuisine, spiciness, dish type and method · Saved recipes and drafts',
        'Кухня, гострота, тип і спосіб приготування · Збережені рецепти й чернетки'))), body);
  let read: AbortController | undefined;
  function toggle() {
    if (!panel.open) { read?.abort(); replace(body); return; }
    if (!active() || !canAccessFavorites() || (read && !read.signal.aborted)) return;
    read = startIngredientRead();
    mount(body, lang, read.signal, () => panel.open && active() && canAccessFavorites());
  }
  panel.addEventListener('toggle', toggle);
  if (draft) { panel.open = true; queueMicrotask(toggle); }
  return panel;
}

function mount(body: HTMLElement, lang: Lang, signal: AbortSignal, active: () => boolean) {
  const t = words(lang), current = () => !signal.aborted && active();
  const title = (dish: TaggedDish) => pick({ ...dish.translatedTitle, ...dish.title }, lang);
  const kind = (dish: TaggedDish) => dish.kind === 'recipe'
    ? t('已入库', 'Saved', 'Збережено') + ' · v' + dish.version : t('待整理', 'Draft', 'Чернетка');
  const origin = (dish: TaggedDish) => dish.origin === 'chef'
    ? t('主厨设置', 'Set by chef', 'Вибір шеф-кухаря') : t('建议', 'Suggested', 'Пропозиція');
  const status = (text: string, alert = false) => h('p', { class: 'kb-status', role: alert ? 'alert' : 'status' }, text);
  const retry = t('重新读取', 'Refresh', 'Оновити');
  const search = h('input', { type: 'search', maxlength: 128,
    placeholder: t('中、英、乌文', '3 languages', 'Три мови') });
  const facets = h('div'), results = h('div'), count = h('div', { class: 'kb-tag-count', role: 'status', tabindex: -1 });
  const notice = h('div', { role: 'status', class: 'kb-tag-notice' });
  let dishes: TaggedDish[] | undefined, filter: TagFilter = {}, limit = 20, checking = false;
  let closePreview: (() => void) | undefined;
  signal.addEventListener('abort', () => {
    closePreview?.();
    if (draft?.redraw === redraw) draft.redraw = undefined;
  }, { once: true });

  function errorText(error: unknown) {
    if (error instanceof KnowledgeError) {
      if (error.status === 429) return t('请求过于频繁，请稍后重试。', 'Too many requests. Try again later.', 'Забагато запитів. Спробуйте пізніше.');
      if (error.status === 401 || error.status === 403) return t('请使用主厨或管理员的登录链接。', 'Sign in as a chef or admin.', 'Увійдіть як шеф-кухар або адміністратор.');
      if (error.status === 409) return t('菜谱或标签有更新，请重新读取。', 'Recipes or tags changed. Refresh the list.', 'Рецепти або мітки змінилися. Оновіть список.');
    }
    return t('暂时无法读取全部标签，请重试。', 'Could not load all tags. Try again.', 'Не вдалося завантажити всі мітки. Спробуйте ще раз.');
  }

  async function load(conflict?: Edit) {
    if (!current() || checking) return;
    closePreview?.();
    checking = true;
    const loading = t('正在读取全部菜品标签…', 'Loading all dish tags…', 'Завантаження всіх міток страв…');
    if (conflict) { conflict.error = undefined; redraw(); }
    else replace(body, status(loading));
    try {
      dishes = await readDishTags(getKnowledgeApi().request, signal);
    } catch (error) {
      if (!current()) return;
      checking = false;
      if (conflict) { conflict.error = error; redraw(); }
      else replace(body, status(errorText(error), true), button(retry, () => void load()));
      return;
    }
    if (!current()) return;
    checking = false;
    if (conflict) {
      conflict.latest = dishes.find(d => sameVersion(d, conflict.dish)) ?? null;
      redraw();
    } else list();
  }

  function list(focus?: TaggedDish) {
    if (!dishes) { void load(); return; }
    replace(body, h('div', { class: 'kb-tag-search' }, field(t('全库菜名', 'Dish name', 'Назва страви'), search),
      button(retry, () => { replace(notice); void load(); })), facets, count, notice, results);
    show(focus);
  }

  search.addEventListener('input', () => { limit = 20; replace(notice); show(); });
  function show(focus?: TaggedDish) {
    if (!dishes || !current()) return;
    closePreview?.();
    const key = document.activeElement?.getAttribute?.('data-focus');
    const query = search.value.trim().toLowerCase();
    const named = query ? dishes.filter(dish => Object.values({ ...dish.translatedTitle, ...dish.title })
      .some(name => name.toLowerCase().includes(query))) : dishes;
    replace(facets, tagFilters(lang, filter, next => { filter = next; limit = 20; replace(notice); show(); }, named));
    const hits = named.filter(dish => matchesDishTags(dish.tags, filter));
    const total = hits.length;
    count.textContent = !dishes.length ? t('还没有菜谱或待整理的做法。', 'No recipes or drafts yet.', 'Ще немає рецептів або чернеток.')
      : total ? t('符合条件的菜品 ' + total + ' / ' + dishes.length, 'Dishes found · ' + total + ' / ' + dishes.length,
        'Знайдено страв · ' + total + ' / ' + dishes.length)
      : t('没找到符合条件的菜品。试试更短的菜名或减少筛选条件。', 'No matches. Try a shorter name or fewer filters.',
        'Збігів немає. Спробуйте коротшу назву або менше фільтрів.');
    replace(results);
    let target: HTMLElement | undefined;
    for (const dish of hits.slice(0, limit)) {
      const { row, edit } = result(dish);
      if (focus && sameVersion(dish, focus)) target = edit;
      results.append(row);
    }
    if (total > limit) results.append(button(t('更多菜品', 'More dishes', 'Ще страви'), () => {
      const next = hits[limit];
      limit += 20;
      show(next);
    }));
    if (focus) (target ?? count).focus();
    else if (key) facets.querySelector<HTMLElement>('[data-focus="' + key + '"]')?.focus({ preventScroll: true });
  }

  function result(dish: TaggedDish) {
    const name = title(dish), preview = h('div', { class: 'kb-tag-preview' });
    const view = t('查看做法', 'View recipe', 'Відкрити рецепт');
    const read = button(view, () => void togglePreview());
    read.setAttribute('aria-expanded', 'false');
    async function togglePreview() {
      if (!current()) return;
      const opened = read.getAttribute('aria-expanded') === 'true';
      closePreview?.();
      if (opened) return;
      const request = new AbortController();
      closePreview = () => {
        request.abort();
        closePreview = undefined;
        read.textContent = view;
        read.setAttribute('aria-expanded', 'false');
        replace(preview);
      };
      read.setAttribute('aria-expanded', 'true');
      read.textContent = t('收起做法', 'Close recipe', 'Згорнути рецепт');
      replace(preview, status(t('正在读取做法…', 'Loading recipe…', 'Завантаження рецепта…')));
      const saved = dish.kind === 'recipe';
      const path = saved ? '/recipes/' + dish.id + '/revisions/' + dish.version : '/favorites/candidates/' + dish.id;
      try {
        // A superseded candidate may still have a readable needs_review record. Verify current membership as well.
        const { currentIndexedDish, matchesIndexedRecipe } = await import('./ingredient-tags.js');
        if (!current() || request.signal.aborted) return;
        const [{ data }, indexed] = await Promise.all([
          getKnowledgeApi().request<Preview>(path, { signal: request.signal }),
          currentIndexedDish(dish, request.signal),
        ]);
        if (!current() || request.signal.aborted) return;
        if (!indexed || data.id !== dish.id || (saved ? data.version !== dish.version : data.digest !== dish.version || data.status !== 'needs_review')
            || !matchesIndexedRecipe(data.recipe, data.translations, indexed)
            || pick({ ...indexed.translatedTitle, ...indexed.title }, lang) !== name) throw Error('Stale preview');
        replace(preview, recipeGrid(data.recipe, data.translations, lang, t, indexed));
      } catch (error) {
        if (current() && !request.signal.aborted) replace(preview, status(error instanceof KnowledgeError && [401, 403, 429].includes(error.status)
          ? errorText(error) : t('无法核对这版做法，请重新读取列表。', 'Could not verify this recipe version. Refresh the list.',
            'Не вдалося перевірити цю версію рецепта. Оновіть список.'), true));
      }
    }
    const edit = button(t('编辑标签', 'Edit tags', 'Змінити мітки'), () => {
      if (!current() || draft) return;
      closePreview?.();
      draft = begin(dish);
      redraw();
      body.querySelector('select')?.focus();
    });
    const row = h('article', { class: 'kb-tag-result' }, h('div', { class: 'kb-tag-row' },
      h('div', {}, markContent(h('h4', {}, name), name, lang), h('small', {}, kind(dish), ' · ', origin(dish))),
      tagChips(dish, lang), h('div', { class: 'kb-actions' }, read, edit)), preview);
    return { row, edit };
  }

  function redraw(saved?: TaggedDish, replayed = false) {
    if (!current()) return;
    if (saved) {
      // A replay confirms that write, but the recipe may already have changed again.
      const index = dishes?.findIndex(dish => sameVersion(dish, saved)) ?? -1;
      if (!replayed && dishes && index >= 0) dishes[index] = saved;
      else dishes = undefined;
      const name = title(saved);
      notice.textContent = replayed
        ? t('已核实上次保存，列表显示当前标签。', 'Previous save confirmed. The list shows current tags.',
          'Попереднє збереження підтверджено. У списку наведено актуальні мітки.')
        : saved.origin === 'chef' ? t(name + ' · 标签已保存', name + ' · Tags saved', name + ' · Мітки збережено')
          : t(name + ' · 已恢复建议', name + ' · Suggestions restored', name + ' · Пропозиції відновлено');
      list(saved);
      return;
    }
    if (!draft) return;
    const edit = draft;
    edit.redraw = redraw;
    const locked = !!edit.pending || !!edit.conflict || !!edit.confirmReset;
    const name = title(edit.dish);
    const editor = h('section', { class: 'kb-tag-editor' }, markContent(h('h3', {}, name), name, lang),
      h('small', {}, kind(edit.dish), ' · ', origin(edit.dish)),
      h('p', {}, t('仅保存这道菜的标签，原菜谱和菜单保持不变。', 'Only these tags will change. The recipe and menu stay the same.',
        'Зміняться лише мітки цієї страви. Рецепт і меню залишаться без змін.')));
    function changed() {
      edit.state.dirty = !sameTags(edit.tags, edit.dish.tags);
      edit.state.generation++;
    }
    const singles = h('div', { class: 'kb-tag-singles' });
    for (const dim of dimensions) {
      if (dim === 'methods') continue;
      const options = Object.keys(vocab[dim].values).map(key => [key, tagLabel(dim, key, lang)] as [string, string]);
      const control = select(edit.tags[dim], options, value => { edit.tags[dim] = value; changed(); });
      control.disabled = locked;
      singles.append(field(vocab[dim].label[lang], control));
    }
    const methods = h('fieldset', {}, h('legend', {}, vocab.methods.label[lang],
      t(' · 可多选，未选时待确认', ' · Select any, or leave unconfirmed', ' · Виберіть кілька або залиште без уточнення')));
    const choices = h('div', { class: 'kb-tag-choices' });
    const boxes: HTMLInputElement[] = [];
    function restrict() {
      for (const box of boxes) box.disabled = locked || (!box.checked && edit.tags.methods.length >= 16);
    }
    for (const key of Object.keys(vocab.methods.values)) {
      const box = h('input', { type: 'checkbox', value: key, checked: edit.tags.methods.includes(key) });
      boxes.push(box);
      box.addEventListener('change', () => {
        edit.tags.methods = boxes.filter(item => item.checked).map(item => item.value);
        changed(); restrict();
      });
      choices.append(h('label', {}, box, tagLabel('methods', key, lang)));
    }
    restrict();
    methods.append(choices);
    const actions = h('div', { class: 'kb-actions' });
    editor.append(singles, methods);
    const discard = () => {
      if (!current() || draft !== edit || edit.pending || checking) return;
      finish(edit);
      if (edit.conflict && !edit.latest) dishes = undefined;
      list(edit.dish);
    };
    const cancel = t('取消', 'Cancel', 'Скасувати');
    const confirm = t('确认恢复建议', 'Confirm reset', 'Підтвердити відновлення');
    const cause = edit.error instanceof KnowledgeError && [401, 403, 429].includes(edit.error.status) ? errorText(edit.error) : '';
    if (edit.state.phase === 'busy') {
      editor.append(status(t('正在保存标签…', 'Saving tags…', 'Збереження міток…')));
    } else if (edit.state.phase === 'unknown') {
      editor.append(status([cause, t('暂时无法确认是否已保存。核对时会沿用原请求。', 'The save result is unknown. Check it using the same request.',
        'Результат збереження невідомий. Перевірте його тим самим запитом.')].filter(Boolean).join(' '), true));
      actions.append(button(t('核对保存结果', 'Check save result', 'Перевірити результат збереження'), () => void save(edit), true));
    } else if (edit.conflict) {
      if (checking) editor.append(status(t('正在核对最新标签…', 'Checking current tags…', 'Перевіряємо поточні мітки…')));
      else {
        if (edit.latest === null) editor.append(status(t('这版做法已更新或移出菜谱库。请返回列表选择最新版本。',
          'This version changed or left the library. Return to the list to choose the current version.',
          'Цю версію змінено або вилучено. Виберіть актуальну версію зі списку.'), true));
        else if (edit.latest) {
          const alreadyReset = edit.confirmReset && edit.latest.origin !== 'chef';
          const explanation = alreadyReset
            ? t('这道菜已使用建议标签。', 'This dish already uses suggested tags.', 'Для цієї страви вже застосовано запропоновані мітки.')
            : edit.confirmReset
              ? t('主厨标签有更新。请核对下方的新标签，再确认是否恢复建议。', 'Chef tags changed. Review the new tags below before confirming the reset.',
                'Мітки шеф-кухаря змінилися. Перевірте нові мітки нижче, перш ніж підтвердити відновлення пропозицій.')
              : t('请核对最新标签。保留自己的选择后，仍需点击保存。', 'Review the current tags. If you keep your choices, save them separately.',
                'Перевірте актуальні мітки. Якщо залишите свій вибір, збережіть його окремо.');
          editor.append(status(explanation, !alreadyReset), tagChips(edit.latest, lang));
          if (!alreadyReset) actions.append(button(edit.confirmReset ? confirm : t('保留我的选择', 'Keep my choices', 'Залишити мій вибір'), () => {
            if (!edit.latest || draft !== edit || !current()) return;
            edit.dish = edit.latest;
            edit.conflict = false;
            edit.latest = undefined;
            if (edit.confirmReset) {
              edit.tags = { ...edit.dish.tags, methods: [...edit.dish.tags.methods] };
              void save(edit, true);
            } else { changed(); redraw(); }
          }, true));
        } else {
          editor.append(status(edit.error ? errorText(edit.error) : t('菜谱或标签已变化。你的选择已保留。',
            'The recipe or tags changed. Your choices are preserved.', 'Рецепт або мітки змінилися. Ваш вибір збережено.'), true));
          actions.append(button(t('核对最新标签', 'Check current tags', 'Перевірити актуальні мітки'), () => void load(edit), true));
        }
        actions.append(button(t('放弃修改并返回', 'Discard and return', 'Відкинути зміни й повернутися'), discard));
      }
    } else if (edit.confirmReset) {
      if (edit.error) editor.append(status(cause || t('未能恢复建议，请重试。', 'Reset failed. Try again.',
        'Не вдалося відновити пропозиції. Спробуйте ще раз.'), true));
      editor.append(status(t('恢复后，这道菜将重新使用建议标签。', 'This dish will use suggested tags again.',
        'Для цієї страви знову використовуватимуться запропоновані мітки.')));
      actions.append(button(confirm, () => void save(edit, true), true),
        button(cancel, () => { edit.confirmReset = false; edit.error = undefined; changed(); redraw(); }));
    } else {
      if (edit.error) editor.append(status(cause || t('标签未保存，已保留你的选择。请重试。', 'Tags were not saved. Your choices are preserved. Try again.',
          'Мітки не збережено. Ваш вибір залишився. Спробуйте ще раз.'), true));
      actions.append(button(t('保存标签', 'Save tags', 'Зберегти мітки'), () => void save(edit), true), button(cancel, discard));
      if (edit.dish.origin === 'chef') actions.append(button(t('恢复建议', 'Restore suggestions', 'Відновити пропозиції'),
        () => { edit.confirmReset = true; edit.error = undefined; redraw(); }));
    }
    editor.append(actions);
    replace(body, editor);
  }

  if (draft) redraw();
  else void load();
}
