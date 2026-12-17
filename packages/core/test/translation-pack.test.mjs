import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { collectIngredientReferences, isTranslationPack, localizeProjection, localizedString, matchingEntries, packSources, projectTeamMeals } from '../dist/index.js';

const RECIPE = '7a1c0de5-0000-4000-8000-00000000c0de', REF = 'kb-7a1c0de500004000800000000000c0de-v1';
const ROW1 = 'aaaaaaaa-0000-4000-8000-000000000001', ROW2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const SNAPSHOT = 'a'.repeat(64), REVISION = 'b'.repeat(40);
const ing = n => `kbi-7a1c0de500004000800000000000c0de-v1-${n}`;
const dish = () => ({ schemaVersion: '3', name: { zh: '汤咖喱' }, status: 'active',
  components: [
    { ingredientRef: ing(1), originalAmount: '100%（原片配方基准）', originalPreparation: { zh: '将较厚肉部划开/展开，抓拌腌料后煎制' }, knowledgeIngredientId: ROW1 },
    { ingredientRef: ing(2), originalAmount: '腌鸡0.5%；汤料另加3克', knowledgeIngredientId: ROW2 },
  ],
  steps: [{ text: { zh: '鸡腿腌制后煎香' } }],
  provenance: { source: 'knowledge', recipeId: RECIPE, recipeVersion: 1, snapshotHash: SNAPSHOT } });
const inputs = () => ({
  menuPlans: { 'week-2026-51': { schemaVersion: '3', id: 'week-2026-51', name: { zh: '菜单' }, meals: [{ date: '2026-12-14', mealType: 'lunch', dishRef: REF }] } },
  dishes: { [REF]: dish() },
  ingredients: { [ing(1)]: { schemaVersion: '3', name: { zh: '手枪腿' }, trackStock: false },
    [ing(2)]: { schemaVersion: '3', name: { zh: '咖喱粉' }, trackStock: false } },
  techniques: [],
});
const pack = (overrides = {}) => ({ schemaVersion: '1', dishRef: REF, snapshotHash: SNAPSHOT, recipeId: RECIPE, recipeVersion: 1, entries: [
  { path: '/name', source: '汤咖喱', en: 'Soup curry', uk: 'Суп-карі' },
  { path: '/components/0/name', source: '手枪腿', en: 'Chicken leg quarter', uk: 'Куряче стегно з гомілкою' },
  { path: '/components/0/originalAmount', source: '100%（原片配方基准）', en: '100% (base of the original recipe)', uk: '100% (основа оригінального рецепта)' },
  { path: '/components/0/originalPreparation', source: '将较厚肉部划开/展开，抓拌腌料后煎制', en: 'Cut open the thick part, toss with the marinade, then pan-fry' },
  { path: '/components/1/name', source: '咖喱粉', en: 'Curry powder', uk: 'Порошок карі' },
  { path: '/components/1/originalAmount', source: '腌鸡0.5%；汤料另加3克', en: '0.5% for marinating the chicken; another 3 g for the soup base', uk: '0,5% для маринування курки; ще 3 г до бульйону' },
  { path: '/steps/0/text', source: '鸡腿腌制后煎香', en: 'Marinate the chicken legs, then pan-fry until fragrant' },
], ...overrides });
const selection = [{ menuPlanRef: 'week-2026-51', date: '2026-12-14', mealType: 'lunch' }];

test('a matching pack adds English and Ukrainian beside the recorded Chinese in a display copy only', () => {
  const source = inputs();
  const projection = projectTeamMeals(source, { sourceRevision: REVISION, selection }, { identity: 'canonical' });
  const before = JSON.stringify(projection);
  const shown = localizeProjection(projection, { [REF]: pack() });
  assert.equal(JSON.stringify(projection), before, 'the frozen projection is untouched');
  assert.deepEqual(shown.dishes[REF].name, { zh: '汤咖喱', en: 'Soup curry', uk: 'Суп-карі' });
  assert.deepEqual(shown.dishes[REF].components[0].originalPreparation, { zh: '将较厚肉部划开/展开，抓拌腌料后煎制', en: 'Cut open the thick part, toss with the marinade, then pan-fry' });
  assert.equal(shown.dishes[REF].components[0].originalAmount, '100%（原片配方基准）', 'recorded words stay as recorded');
  assert.equal(localizedString(shown, REF, '/components/1/originalAmount', '腌鸡0.5%；汤料另加3克', 'uk'), '0,5% для маринування курки; ще 3 г до бульйону');
  assert.equal(localizedString(shown, REF, '/components/1/originalAmount', '腌鸡0.5%；汤料另加3克', 'zh'), '腌鸡0.5%；汤料另加3克');
  assert.equal(localizedString(shown, REF, '/components/1/originalAmount', '别的原话', 'en'), '别的原话', 'a different recorded text is never replaced');
  // Shopping list v2 groups a KB row as kbri-<recipe>-<row>; the group shows the snapshot's translated name.
  const group = shown.collection.items.find(item => item.snapshotRefs?.includes(ing(1)));
  assert.match(group.ingredientRef, /^kbri-/);
  assert.equal(shown.ingredients[group.ingredientRef].name.en, 'Chicken leg quarter');
  assert.equal(shown.ingredients[ing(1)].name.uk, 'Куряче стегно з гомілкою');
  assert.deepEqual(collectIngredientReferences(source, selection), projection.collection, 'collection keys are unchanged');
});

test('a pack for another snapshot gives nothing; an entry whose source differs is dropped; recorded translations win', () => {
  const source = inputs();
  assert.deepEqual(matchingEntries(pack({ snapshotHash: 'c'.repeat(64) }), REF, source.dishes[REF], source.ingredients), []);
  assert.deepEqual(matchingEntries(pack(), 'kb-00000000000000000000000000000000-v1', source.dishes[REF], source.ingredients), []);
  source.dishes[REF].steps[0].text = { zh: '鸡腿腌制后煎至金黄' };
  source.dishes[REF].name = { zh: '汤咖喱', en: 'Japanese soup curry' };
  const shown = localizeProjection(projectTeamMeals(source, { sourceRevision: REVISION, selection }), { [REF]: pack() });
  assert.deepEqual(shown.dishes[REF].steps[0].text, { zh: '鸡腿腌制后煎至金黄' }, 'a changed step is not given the old translation');
  assert.deepEqual(shown.dishes[REF].name, { zh: '汤咖喱', en: 'Japanese soup curry', uk: 'Суп-карі' }, 'the recorded English wins; missing Ukrainian is added');
  assert.equal(packSources(source.dishes[REF], source.ingredients).get('/components/1/name'), '咖喱粉');
});

test('the hand-written pack check agrees with schemas/translation-pack.schema.json', () => {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(JSON.parse(readFileSync(new URL('../../../schemas/translation-pack.schema.json', import.meta.url), 'utf8')));
  const cases = [pack(), pack({ entries: [] }), pack({ extra: true }), pack({ snapshotHash: 'x' }), pack({ recipeVersion: 0 }), pack({ dishRef: 'tomato' }),
    pack({ entries: [{ path: '/components/0/originalText', source: '原话', en: 'x' }] }), pack({ entries: [{ path: '/name', source: '汤咖喱' }] }),
    pack({ entries: [{ path: '/steps/1/text', source: '步骤', uk: 'Крок' }] }), pack({ entries: [{ path: '/name', source: '', en: 'x' }] })];
  for (const value of cases) assert.equal(isTranslationPack(value), validate(value), JSON.stringify(value).slice(0, 120));
  assert.equal(isTranslationPack(pack()), true);
});

test('a pack must name exactly this dish: another recipe ID or version gives nothing', () => {
  const source = inputs();
  assert.equal(matchingEntries(pack(), REF, source.dishes[REF], source.ingredients).length, 7);
  assert.deepEqual(matchingEntries(pack({ recipeId: 'aaaaaaaa-0000-4000-8000-0000000000ff' }), REF, source.dishes[REF], source.ingredients), []);
  assert.deepEqual(matchingEntries(pack({ recipeVersion: 2 }), REF, source.dishes[REF], source.ingredients), []);
  const other = structuredClone(source.dishes[REF]);
  other.provenance.recipeVersion = 2;
  assert.deepEqual(matchingEntries(pack(), REF, other, source.ingredients), [], 'a dish file claiming another version');
});

test('two rows bound to one standard ingredient show its one translated name with their own cuts; an unbound same-name row stays apart', () => {
  const STD = 'bbbbbbbb-0000-4000-8000-000000000001', GINGER = `kbi-${STD.replaceAll('-', '')}-v1`;
  const rows = ['aaaaaaaa-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-0000000000a3'];
  const source = inputs();
  source.dishes[REF].components = [
    { ingredientRef: GINGER, canonicalIngredientId: STD, canonicalIngredientVersion: 1, originalAmount: '一块', originalPreparation: { zh: '切片' }, knowledgeIngredientId: rows[0], prep: { size: '两指宽' } },
    { ingredientRef: GINGER, canonicalIngredientId: STD, canonicalIngredientVersion: 1, originalAmount: '一小块', originalPreparation: { zh: '切丝' }, knowledgeIngredientId: rows[1] },
    { ingredientRef: ing(3), originalAmount: '少许', knowledgeIngredientId: rows[2] },
  ];
  source.ingredients = { [GINGER]: { schemaVersion: '3', name: { zh: '生姜' }, trackStock: false, canonicalIngredientId: STD, canonicalIngredientVersion: 1 },
    [ing(3)]: { schemaVersion: '3', name: { zh: '生姜' }, trackStock: false } };
  const bound = { schemaVersion: '1', dishRef: REF, snapshotHash: SNAPSHOT, recipeId: RECIPE, recipeVersion: 1, entries: [
    { path: '/components/0/name', source: '生姜', en: 'Ginger', uk: 'Імбир' },
    { path: '/components/0/originalPreparation', source: '切片', en: 'Sliced', uk: 'Скибочками' },
    { path: '/components/0/prep/size', source: '两指宽', en: 'Two fingers wide', uk: 'Завширшки у два пальці' },
    { path: '/components/1/name', source: '生姜', en: 'Ginger', uk: 'Імбир' },
    { path: '/components/1/originalPreparation', source: '切丝', en: 'Julienned', uk: 'Соломкою' },
    { path: '/components/2/name', source: '生姜', en: 'Fresh ginger (own row)', uk: 'Свіжий імбир (окремий рядок)' },
  ] };
  const projection = projectTeamMeals(source, { sourceRevision: REVISION, selection }, { identity: 'canonical' });
  const shown = localizeProjection(projection, { [REF]: bound });
  assert.equal(shown.ingredients[GINGER].name.en, 'Ginger');
  assert.equal(shown.ingredients[ing(3)].name.en, 'Fresh ginger (own row)');
  assert.equal(shown.dishes[REF].components[0].originalPreparation.en, 'Sliced');
  assert.equal(shown.dishes[REF].components[1].originalPreparation.en, 'Julienned');
  assert.equal(localizedString(shown, REF, '/components/0/prep/size', '两指宽', 'uk'), 'Завширшки у два пальці');
  // Purchasing groups the bound rows by identity; the unbound row of the same name is its own item.
  const groups = shown.collection.items.map(item => [item.ingredientRef.slice(0, 5), item.sources.length, shown.ingredients[item.ingredientRef]?.name.en]);
  assert.deepEqual(groups.sort(), [['kbci-', 2, 'Ginger'], ['kbri-', 1, 'Fresh ginger (own row)']]);
});
