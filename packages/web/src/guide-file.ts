// Separate entry for a cook sharing the public cards without the application or a network.
import './tokens.css';
import './styles.css';
import { getLang, LANG_TAG, type Lang } from './i18n';
import { guideEntries } from './pages/guide-catalog';
import { renderGuide } from './pages/guide';

const images: Record<string,string> = JSON.parse(document.querySelector('#guide-images')!.textContent!);
for (const card of guideEntries) {
  const src = images[card.image.src];
  if (!src) throw new Error('Missing guide illustration');
  card.image.src = src;
}

const outlet = document.querySelector<HTMLElement>('.outlet')!;
const langSelector = document.querySelector<HTMLSelectElement>('#lang')!;
const heading = document.querySelector('h1')!;
const title = { zh: '厨房三语速查', uk: 'Кухонний довідник', en: 'Kitchen guide' };
langSelector.value = getLang();
function update() {
  const lang = langSelector.value as Lang;
  document.documentElement.lang = LANG_TAG[lang];
  document.title = heading.textContent = title[lang];
  langSelector.setAttribute('aria-label', { zh: '语言', en: 'Language', uk: 'Мова' }[lang]);
  const rest = location.hash.startsWith('#/guide/') ? location.hash.slice('#/guide/'.length) : '';
  outlet.replaceChildren();
  renderGuide(outlet, { lang, rest });
}
langSelector.addEventListener('change', update);
window.addEventListener('hashchange', update);
update();
