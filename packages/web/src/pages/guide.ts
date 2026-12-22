import { h, replace } from '../dom';
import { LANG_TAG, word, type Lang } from '../i18n';
import type { PageRender } from '../types';
import { cutStageText } from './cut-labels';
import { cardURL, cutChart, findEntries, guideAddress, guideEntries, parseGuide, sections,
  type GuideEntry, type GuideKind, type Labels } from './guide-catalog';
import { saveGuideCard } from './guide-card';
import './guide.css';

const byLanguage: Record<Lang, readonly Lang[]> = {
  zh: ['zh', 'uk', 'en'], en: ['en', 'zh', 'uk'], uk: ['uk', 'zh', 'en'],
};
const say = (lang: Lang) => (zh: string, en: string, uk: string) => word(lang, zh, en, uk);

// Only a short-lived key goes into browser history. Never put a search, login, or plan in a guide link.
type ListVisit = { key: string; kind: GuideKind; query: string; from?: string; top?: number; anchor?: string };
const visits = new Map<string, ListVisit>();
let sequence = 0;
let pending: { key: string; address: string } | undefined;
function remember(marker: string, value: string) {
  try { history.replaceState({ ...history.state, [marker]: value }, ''); }
  catch { /* A file viewer may disable history writes. Section links still work. */ }
}

function openList(kind: GuideKind) {
  const known = visits.get(history.state?.guideList);
  if (known?.kind === kind) return known;
  const visit: ListVisit = { key: Date.now() + '-' + ++sequence, kind, query: '' };
  visits.set(visit.key, visit);
  if (visits.size > 16) visits.delete(visits.keys().next().value!);
  remember('guideList', visit.key);
  return visit;
}

function picture(entry: GuideEntry, lang: Lang, large: boolean) {
  const { src, col, row, cols, rows } = entry.image;
  const image = h('img', {
    alt: large ? entry.name[lang] : '', src, decoding: 'async',
    style: 'width:' + cols*100 + '%;height:' + rows*100 + '%;left:' + -col*100 + '%;top:' + -row*100 + '%',
  });
  const frame = h('span', { class: 'kg-image kg-' + entry.kind }, image);
  image.addEventListener('error', () => {
    const w = say(lang);
    replace(frame, h('span', { class: 'kg-unavailable' }, w('图片暂不可用', 'Image unavailable', 'Зображення недоступне')));
  });
  return { frame, image };
}

function labels(labels: Labels, lang: Lang) {
  return h('span', { class: 'kg-labels' }, ...byLanguage[lang].map((code, i) =>
    h(i === 0 ? 'strong' : 'span', { lang: LANG_TAG[code] }, labels[code])));
}

function listCard(entry: GuideEntry, lang: Lang, visit: ListVisit) {
  const link = h('a', { href: guideAddress(entry), class: 'kg-card', 'data-guide-entry': entry.id },
    picture(entry, lang, false).frame, labels(entry.name, lang));
  link.addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    visit.from = guideAddress(entry);
    visit.top = window.scrollY;
    pending = { key: visit.key, address: visit.from };
  });
  return link;
}

function prepStages(lang: Lang) {
  const w = say(lang);
  return h('section', { class: 'kg-stages' },
    h('h2', {}, w('处理阶段与尺寸', 'Timing and sizes', 'Етапи й розміри')),
    h('div', { class: 'kg-grid' }, ...([undefined, 'after-cooking', 'chef-only'] as const).map(stage =>
      labels({ zh: cutStageText(stage, 'zh'), en: cutStageText(stage, 'en'), uk: cutStageText(stage, 'uk') }, lang))),
    h('p', {}, w('片和圈看厚，丝和条看宽，段看长，丁、块、瓣和小朵看大小。尺寸以本餐帮厨单为准，单位为毫米。不清楚时问主厨。',
      'Check thickness for slices and rings, width for strips and matchsticks, length for sections, and size for cubes, chunks, wedges and florets. Follow the prep list in mm. When in doubt, ask the chef.',
      'Для скибочок і кілець важлива товщина, для соломки й смужок — ширина, для відрізків — довжина, а для кубиків, шматків, часточок і суцвіть — розмір. Розміри в міліметрах дивіться у списку завдань. У разі сумніву запитайте шеф-кухаря.')));
}

function renderList(el: HTMLElement, lang: Lang, kind: GuideKind) {
  const w = say(lang);
  const visit = openList(kind);
  const prompt = w('三语搜索', 'Search in any language', 'Пошук трьома мовами');
  const input = h('input', { type: 'search', placeholder: prompt, 'aria-label': prompt, maxlength: 80, autocomplete: 'off' });
  input.value = visit.query;
  const clear = h('button', { type: 'button', class: 'kg-clear', 'data-guide-reset': '' },
    w('清除', 'Clear', 'Очистити'));
  const tabs = h('div', { class: 'kg-tabs', role: 'group', 'aria-label': w('速查分类', 'Guide sections', 'Розділи довідки') });
  const results = h('div', { class: 'kg-results' });
  const status = h('span', { class: 'sr-only', role: 'status' });
  const controls = new Map<GuideKind, HTMLButtonElement>();
  for (const section of Object.keys(sections) as GuideKind[]) {
    const tab = h('button', { type: 'button', 'data-guide-kind': section }, sections[section][lang]);
    tab.addEventListener('click', () => {
      if (section !== kind) {
        visit.top = window.scrollY;
        visit.from = undefined;
        location.hash = '#/guide/' + section;
      } else {
        input.value = '';
        show();
        window.scrollTo(0, 0);
      }
    });
    controls.set(section, tab);
    tabs.append(tab);
  }

  function show() {
    if (input.value !== visit.query) {
      visit.from = visit.anchor = undefined;
      visit.top = 0;
    }
    visit.query = input.value;
    const searching = Boolean(input.value.trim());
    const items = searching ? findEntries(input.value) : guideEntries.filter(c => c.kind === kind);
    clear.hidden = !input.value;
    for (const [code, button] of controls) button.setAttribute('aria-pressed', String(!searching && code === kind));
    status.textContent = searching ? w('找到 ' + items.length + ' 项', 'Results: ' + items.length, 'Знайдено: ' + items.length) : '';
    replace(results);
    if (!items.length) results.append(h('p', { class: 'kg-empty' },
      w('没找到，试试其他名称。', 'No match. Try another name.', 'Нічого не знайдено. Спробуйте іншу назву.')));
    const byGroup = new Map<string, GuideEntry[]>();
    for (const item of items) {
      const title = item.group[lang];
      if (!byGroup.has(title)) byGroup.set(title, []);
      byGroup.get(title)!.push(item);
    }
    for (const [title, entries] of byGroup) {
      results.append(h('section', { class: 'kg-section' }, h('h2', {}, title),
        h('div', { class: 'kg-grid' }, ...entries.map(entry => listCard(entry, lang, visit)))));
    }
    if (!searching && kind === 'cut') results.append(prepStages(lang));
    if (items.some(item => item.kind !== 'cut')) results.append(h('p', { class: 'kg-note' },
      w('食材为 AI 示意图。品种、部位和规格请与主厨核对。', 'AI illustrations. Check varieties, cuts and sizes with the chef.',
        'Зображення створені ШІ. Уточніть сорт, відруб і розмір у шеф-кухаря.')));
  }
  input.addEventListener('input', () => {
    show();
    if (window.scrollY > 0) window.scrollTo(0, 0);
  });
  clear.addEventListener('click', () => { input.value = ''; show(); input.focus(); window.scrollTo(0, 0); });
  const print = h('button', { type: 'button', class: 'kg-print' }, w('打印', 'Print', 'Друк'));
  print.addEventListener('click', () => window.print());
  el.append(h('div', { class: 'kg-tools' }, tabs, h('div', { class: 'kg-search' }, input, clear), print), status, results);
  show();
  const anchor = visit.anchor;
  visit.anchor = undefined;
  const target = Array.from(results.querySelectorAll<HTMLAnchorElement>('[data-guide-entry]'))
    .find(a => a.getAttribute('href') === (anchor ?? visit.from));
  window.scrollTo(0, visit.top ?? 0);
  if (target) {
    if (!anchor) target.focus({ preventScroll: true });
    target.scrollIntoView({ block: anchor ? 'start' : 'nearest' });
  }
}

// Capture the visible item before the language switch reflows all the rows.
// The app shell and the standalone file each have one persistent language control.
document.querySelector?.('#lang')?.addEventListener('change', () => {
  const visit = visits.get(history.state?.guideList);
  const tools = document.querySelector('.kg-tools');
  if (!visit || !tools) return;
  visit.top = window.scrollY;
  const top = Math.max(0, tools.getBoundingClientRect().bottom,
    document.querySelector('.appbar')?.getBoundingClientRect().bottom ?? 0);
  const first = Array.from(document.querySelectorAll<HTMLAnchorElement>('.kg-card'))
    .find(card => card.getBoundingClientRect().bottom > top + 24);
  visit.anchor = visit.top ? first?.getAttribute('href') ?? undefined : undefined;
  visit.from = undefined;
}, true);

function renderDetail(el: HTMLElement, lang: Lang, card: GuideEntry) {
  const w = say(lang);
  const back = h('a', { class: 'kg-back', href: '#/guide/' + card.kind },
    w('返回速查', 'Back to guide', 'До довідки'));
  if (pending?.address === guideAddress(card)) remember('guideSource', pending.key);
  pending = undefined;
  const sourceKey = history.state?.guideSource;
  if (visits.has(sourceKey)) {
    // Only traverse history for an in-tab visit from this list. Shared links return to the section.
    back.addEventListener('click', event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (history.state?.guideSource === sourceKey) {
        event.preventDefault();
        history.back();
      }
    });
  }
  const { frame, image } = picture(card, lang, true);
  const measure = card.measure;
  const dimensions = measure && h('div', { class: 'kg-measure', 'data-guide-measure': '' },
    ...byLanguage[lang].map(code => h('span', { lang: LANG_TAG[code] }, measure[code])),
    h('strong', {}, w('毫米', 'mm', 'мм')));
  const note = card.kind === 'cut'
    ? w('图示只说明切法，具体要求看本餐帮厨单。', 'Illustration only. Follow the prep list for this meal.',
       'Це приклад. Звіртеся із завданням на цей прийом їжі.')
    : card.kind === 'meat'
      ? w('AI 示意图。部位和规格请与主厨核对。', 'AI illustration. Check the exact cut with the chef.',
         'Зображення створене ШІ. Уточніть відруб у шеф-кухаря.')
      : w('AI 示意图，品种和外观可能不同。', 'AI illustration. Varieties may look different.',
         'Зображення створене ШІ. Різні сорти можуть відрізнятися.');
  const source = cutChart(card);
  const message = h('p', { class: 'kg-message', role: 'status' });
  const save = h('button', { type: 'button', 'data-guide-save': '', class: 'kg-primary' }, w('保存图卡', 'Save image', 'Зберегти картку'));
  const copy = h('button', { type: 'button', 'data-guide-copy': '' }, w('复制链接', 'Copy link', 'Копіювати посилання'));
  const fallback = h('input', { readonly: true, hidden: true, 'aria-label': w('图卡链接', 'Card link', 'Посилання на картку') });
  copy.addEventListener('click', async () => {
    const url = cardURL(location.href, card);
    const local = import.meta.env?.VITE_LOCAL_MODE === '1';
    fallback.hidden = true;
    try {
      await navigator.clipboard.writeText(url);
      message.textContent = local
        ? w('已复制本机链接。发到手机请保存图卡。', 'Local link copied. Save the image to share it with another device.',
            'Скопійовано локальне посилання. Щоб надіслати на телефон, збережіть картку.')
        : w('已复制链接', 'Link copied', 'Посилання скопійовано');
    } catch {
      fallback.value = url;
      fallback.hidden = false;
      message.textContent = w('请手动复制下方链接，跨设备请保存图卡。', 'Copy the link below or save the image to share.',
        'Скопіюйте посилання нижче або збережіть картку.');
      fallback.select();
    }
  });
  save.addEventListener('click', async () => {
    save.disabled = true;
    fallback.hidden = true;
    message.textContent = '';
    try {
      await saveGuideCard(card, image, byLanguage[lang]);
    } catch {
      message.textContent = w('图片未能保存，请重新打开图卡或截图。', 'Could not save the image. Reopen this card or take a screenshot.',
        'Не вдалося зберегти картку. Відкрийте її знову або зробіть знімок екрана.');
    } finally { save.disabled = false; }
  });
  const info = h('div', { class: 'kg-caption' }, h('p', { class: 'kg-group' }, card.group[lang]),
    h('h2', {}, labels(card.name, lang)), dimensions, h('p', { class: 'kg-note' }, note),
    source && h('a', { class: 'kg-source', href: source, target: '_blank', rel: 'noopener noreferrer' },
      w('查看分割部位图（加拿大食品检验局，英文）', 'Cut diagram from the Canadian Food Inspection Agency',
        'Схема розрубу від Канадського агентства з інспекції харчових продуктів (англ.)')),
    h('div', { class: 'kg-actions' }, save, location.protocol !== 'file:' && copy), message, fallback);
  el.append(back, h('article', { class: 'kg-detail' }, frame, info));
  window.scrollTo(0, 0);
}

export const render: PageRender = (el, ctx) => {
  ctx.setReloadCoverage?.('read-only');
  renderGuide(el, ctx);
};

export function renderGuide(el: HTMLElement, ctx: { lang: Lang; rest: string }) {
  const route = parseGuide(ctx.rest);
  el.classList.add('kg-page');
  if (route?.card) return renderDetail(el, ctx.lang, route.card);
  pending = undefined;
  if (route) return renderList(el, ctx.lang, route.kind);
  const w = say(ctx.lang);
  el.append(h('p', { class: 'kg-empty' }, w('找不到这张图卡。', 'Card not found.', 'Картку не знайдено.')),
    h('a', { href: '#/guide', class: 'kg-back' }, w('返回速查', 'Back to guide', 'До довідки')));
}
