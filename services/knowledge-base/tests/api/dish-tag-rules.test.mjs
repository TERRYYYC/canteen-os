import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestDishTags as suggest, validDishTags } from '../../apps/api/dish-tag-rules.mjs';

const recipe = (zh, ingredients = [], steps = [], tags = []) => ({
  title: { zh }, ingredients: ingredients.map(name => ({ name: { zh: name } })),
  steps: steps.map(text => ({ text: { zh: text } })), tags,
});

test('regional style, recipe type and cooking method are separate dimensions', () => {
  const tags = suggest(recipe('川味小炒牛肉', ['牛肉', '小米辣']));
  assert.deepEqual(tags, { cuisine: 'sichuan', heat: 'spicy', category: 'hot', methods: ['stir_fry'] });
  assert.equal(suggest(recipe('番茄汤')).category, 'soup');
  assert.equal(suggest(recipe('甜品拼盘', [], [], ['甜点'])).category, 'dessert');
  assert.equal(suggest(recipe('苹果', [], ['放入烤箱烤熟']), 'dessert').category, 'dessert');
  assert.equal(suggest(recipe('糖醋鱼', [], [], ['粤菜'])).cuisine, 'cantonese');
  assert.equal(suggest(recipe('辣椒油')).category, 'sauce');
  assert.equal(suggest(recipe('白菜饺子馅')).category, 'prep');
  assert.equal(suggest(recipe('汤面')).category, 'staple');
  assert.equal(suggest(recipe('新疆炒面')).category, 'staple');
  assert.ok(suggest(recipe('徐州卤肉', [], ['煎至金黄，再卤制'])).methods.includes('spiced_braise'));
  assert.equal(suggest(recipe('徐州卤肉')).cuisine, 'jiangsu');
});

test('do not infer spice from absence, black pepper, sweet peppers, or Sichuan alone', () => {
  for (const name of ['胡椒粉', '甜椒', '花椒', '彩椒', '黑胡椒', '灯笼椒']) {
    assert.equal(suggest(recipe('四川炖菜', [name])).heat, 'unknown', name);
  }
  assert.equal(suggest(recipe('不辣版炒饭')).heat, 'none');
  assert.equal(suggest(recipe('炒蛋', ['鸡蛋'], ['放入剁辣椒翻炒'])).heat, 'spicy');
  assert.equal(suggest(recipe('炒蛋', ['辣椒（可选）'])).heat, 'optional');
  assert.equal(suggest(recipe('不辣炒蛋', ['小米辣'])).heat, 'unknown');
  assert.equal(suggest(recipe('炒饭', [], [], ['不辣', '辣'])).heat, 'unknown');
  assert.equal(suggest(recipe('炒饭', ['酱油'], ['不放辣椒'])).heat, 'none');
  assert.equal(suggest(recipe('未定菜式')).category, 'unknown');
  assert.equal(suggest(recipe('未定菜式')).cuisine, 'unknown');
});

test('English and Ukrainian recipes use the same codes and never change the source', () => {
  const source = { title: { uk: 'Гарбузовий суп' }, ingredients: [{ name: { uk: 'Перець чилі' } }] };
  const before = structuredClone(source);
  assert.equal(suggest(source).category, 'soup');
  assert.equal(suggest(source).heat, 'spicy');
  assert.deepEqual(source, before);
  assert.equal(suggest({ title: { en: 'Not spicy chicken stir-fry' } }).heat, 'none');
  assert.equal(suggest({ title: { en: 'Steamed fish' } }).methods[0], 'steam');
  assert.equal(suggest({ title: { en: 'Chicken and mushroom soup' } }).category, 'soup');
});

test('heat follows original words, preserves conflicts, and ignores unrelated optional ingredients', () => {
  assert.equal(suggest({ title: { zh: '香辣鸡', en: 'Not spicy' } }).heat, 'spicy');
  assert.equal(suggest({ steps: [{ text: { zh: '加入辣椒', en: 'No chili' } }] }).heat, 'spicy');
  assert.equal(suggest(recipe('炒肉', [], ['不放辣椒，改加小米辣'])).heat, 'unknown');
  assert.equal(suggest(recipe('炒肉', [], ['不放辣椒改加小米辣'])).heat, 'unknown');
  assert.equal(suggest(recipe('炒肉', ['辣椒'], [], ['不辣'])).heat, 'unknown');
  assert.equal(suggest(recipe('炒肉', [], ['加辣椒，香菜可选'])).heat, 'spicy');
  assert.equal(suggest(recipe('鸡蛋汤', ['甜辣椒'])).heat, 'unknown');
  assert.equal(suggest(recipe('炒肉', ['辣椒可不放'])).heat, 'optional');
  for (const amount of [{ originalAmount: '可选' }, { amount: { kind: 'text', raw: '可省' } }]) {
    assert.equal(suggest({ ingredients: [{ name: { zh: '辣椒' }, ...amount }] }).heat, 'optional');
  }
  assert.equal(suggest(recipe('炒肉', ['辣椒（可省略）'], ['加入小米辣'])).heat, 'unknown');
  assert.equal(suggest({title:{uk:'Негострий салат'}}).heat,'none');
  assert.equal(suggest({title:{en:'Not spicy, with fresh chilies'}}).heat,'unknown');
});


test('validation accepts only known, nonduplicated choices and no freeform metadata', () => {
  const empty = { cuisine: 'unknown', category: 'unknown', heat: 'unknown', methods: [] };
  assert.deepEqual(suggest({}), empty);
  assert.ok(validDishTags(empty));
  assert.ok(validDishTags({ ...empty, methods: ['simmer', 'boil'] }));
  for (const bad of [null, [], {}, { ...empty, origin: 'chef' }, { ...empty, methods: ['boil', 'boil'] },
    { ...empty, heat: 'constructor' }, { ...empty, methods: 'boil' }, { ...empty, methods: ['other text'] },
    { ...empty, cuisine: 'none' }, { ...empty, category: ['hot'] }]) {
    assert.equal(validDishTags(bad), false);
  }
});
