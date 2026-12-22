import { prepActionHasSize } from '@canteenos/core';
import type { Lang } from '../i18n';
import { actionText, common, groups, sizeLabel } from './cut-labels';
import { ingredients } from './guide-ingredients';

export type GuideKind = 'cut' | 'vegetable' | 'meat';
export type Labels = Record<Lang, string>;
export const sections: Record<GuideKind, Labels> = {
  cut: { zh: '刀工', en: 'Cuts', uk: 'Нарізання' },
  vegetable: { zh: '蔬菜', en: 'Vegetables', uk: 'Овочі' },
  meat: { zh: '肉类', en: 'Meat', uk: 'М’ясо' },
};
export type Illustration = { src: string; cols: number; rows: number; col: number; row: number };
export type GuideEntry = {
  kind: GuideKind;
  id: string;
  group: Labels;
  name: Labels;
  aliases?: readonly string[];
  measure?: Labels;
  image: Illustration;
};

// Artwork order is independent of section order, localized labels or search ranking.
const plates: Record<string, string[]> = {
  aromatics: [
    'scallion', 'bunching-onion', 'scallion-white', 'scallion-green',
    'onion', 'garlic-bulb', 'garlic-clove', 'garlic-scape',
    'green-garlic', 'ginger', 'cilantro', 'chili',
  ],
  garden: [
    'napa-cabbage', 'bok-choy', 'cabbage', 'lettuce',
    'spinach', 'celery', 'broccoli', 'cauliflower',
    'potato', 'carrot', 'white-radish', 'lotus-root',
  ],
  pantry: [
    'cucumber', 'zucchini', 'pumpkin', 'tomato',
    'eggplant', 'bell-pepper', 'green-beans', 'bean-sprouts',
    'chicken-breast', 'chicken-thigh', 'chicken-drumstick', 'chicken-wing',
  ],
  butcher: [
    'pork-belly', 'pork-collar', 'pork-tenderloin', 'pork-leg',
    'pork-ribs', 'beef-brisket', 'beef-shank', 'beef-tenderloin',
    'beef-round', 'beef-ribs', 'lamb-ribs', 'lamb-breast',
    'lamb-foreleg', 'lamb-hind-leg', 'lamb-shoulder', 'duck-breast',
  ],
};

const images = new Map<string, Illustration>();
for (const [plate, ids] of Object.entries(plates)) {
  ids.forEach((id, i) => images.set(id, {
    src: './guide/' + plate + '.webp', cols: 4, rows: ids.length / 4, col: i % 4, row: Math.floor(i / 4),
  }));
}

function languages(read: (lang: Lang) => string): Labels {
  return { zh: read('zh'), uk: read('uk'), en: read('en') };
}

const cuts = [common, ...groups].flatMap(({ label: [zh, en, uk], choices }) =>
  choices.map(([id, ...aliases]): GuideEntry => ({
    id, kind: 'cut', group: { zh, en, uk }, aliases,
    name: languages(lang => actionText(id, lang)),
    measure: prepActionHasSize(id) ? languages(lang => sizeLabel(id, lang)) : undefined,
    image: { src: './guide/cuts/' + id + '.svg', cols: 1, rows: 1, col: 0, row: 0 },
  })),
);

export const guideEntries: readonly GuideEntry[] = [
  ...cuts, ...ingredients.map(entry => ({ ...entry, image: images.get(entry.id)! })),
];

// Keep all readings of an ambiguous term visible, with no nearest-name substitution.
const fold = (text: string) => text.normalize('NFKC').toLowerCase().replace(/['’‘ʼ]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const index = guideEntries.map(entry => {
  return { entry, terms: [...Object.values(entry.name), ...entry.aliases ?? []].map(fold),
    group: Object.values(entry.group).map(fold) };
});

const categories = new Map<string, GuideKind>([['菜类','vegetable'], ['切法','cut'], ['肉','meat']]);
for (const kind of Object.keys(sections) as GuideKind[]) {
  for (const term of Object.values(sections[kind])) categories.set(fold(term), kind);
}
// Distinct food names which happen to be fragments of a pictured item.
// A steak is not a rib, and a spice is not a clove of garlic.
const separateFoods = new Set(['牛排', '猪排', '小米', 'whole chicken', 'cloves'].map(fold));

export function findEntries(query: string): GuideEntry[] {
  const key = fold(query);
  if (!key || separateFoods.has(key)) return [];
  const kind = categories.get(key);
  if (kind) return guideEntries.filter(item => item.kind === kind);
  return index.filter(item => item.terms.some(term => term.includes(key))
    || item.group.some(term => item.entry.kind === 'meat' ? term.includes(key) : term === key)).map(item => item.entry);
}

export const guideAddress = ({ kind, id }: GuideEntry) => '#/guide/' + kind + '/' + id;

export function parseGuide(rest: string): { kind: GuideKind; card?: GuideEntry } | undefined {
  if (!rest) return { kind: 'cut' };
  if (rest === 'cut' || rest === 'vegetable' || rest === 'meat') return { kind: rest };
  const card = guideEntries.find(entry => entry.kind + '/' + entry.id === rest);
  if (card) return { kind: card.kind, card };
}

export function cardURL(current: string, card: GuideEntry): string {
  const url = new URL(current);
  url.search = url.username = url.password = '';
  url.hash = guideAddress(card);
  return url.href;
}

export function cutChart(card: GuideEntry): string | undefined {
  if (card.kind !== 'meat') return;
  const species = card.id.split('-')[0];
  const key = species === 'chicken' || species === 'duck' ? 'poultry' : species;
  return 'https://inspection.canada.ca/en/food-labels/labelling/industry/meat-and-poultry-products/meat-cuts/' + key + '#domc';
}
