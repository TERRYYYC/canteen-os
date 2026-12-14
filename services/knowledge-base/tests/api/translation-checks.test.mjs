import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTranslation } from '../../apps/api/translation-checks.mjs';

const check = (source, text, lang = 'en', field = 'amount') => checkTranslation({ field, source, text, lang });

test('100%, 1%, 0.5%, 3 g and negation survive or the translation is rejected', () => {
  assert.deepEqual(check('100%（原片配方基准）', '100% (base of the original recipe)'), []);
  assert.deepEqual(check('1%（原片配方比例）', '1% (original recipe ratio)'), []);
  assert.deepEqual(check('1%（原片配方比例）', '1 % (пропорція оригінального рецепта)', 'uk'), []);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '0.5% for marinating the chicken; another 3 g for the soup base'), []);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '0,5% для маринування курки; ще 3 г до бульйону', 'uk'), []);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '5% for the chicken; 3 g for the soup'), ['number_missing:0.5']);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '0.5 for the chicken; another 3 for the soup'), ['percent_missing', 'unit_missing:g']);
  assert.deepEqual(check('100%（原片配方基准）', '100％（原片配方基准）'), ['untranslated_chinese', 'percent_missing']);
  assert.deepEqual(check('无糖酸奶', 'Unsweetened yogurt', 'en', 'name'), []);
  assert.deepEqual(check('无糖酸奶', 'Йогурт без цукру', 'uk', 'name'), []);
  assert.deepEqual(check('无糖酸奶', 'Yogurt', 'en', 'name'), ['negation_missing']);
  assert.deepEqual(check('汤汁用半碗；姜水及调浆另有水，未定量', 'Half a bowl for the sauce; extra water for the ginger water and slurry'), ['negation_missing', 'uncertainty_missing']);
});

test('ratios, decimals in Ukrainian and metric units are kept', () => {
  assert.deepEqual(check('原话“水和糯米粉的比例是1:0.45”', 'Quoted: “the ratio of water to glutinous rice flour is 1:0.45”'), []);
  assert.deepEqual(check('原话“水和糯米粉的比例是1:0.45”', 'Дослівно: «співвідношення води й борошна — 1:0,45»', 'uk'), []);
  assert.deepEqual(check('原话“水和糯米粉的比例是1:0.45”', 'Quoted: water and flour, 1 and 0.45'), ['ratio_missing:1:0.45']);
  assert.deepEqual(check('110克（东古和红烧酱油3∶1）', '110 g (Donggu and braising soy sauce 3:1)'), []);
  assert.deepEqual(check('2千克', '2 kg'), []);
  assert.deepEqual(check('2千克', '2 g'), ['unit_missing:kg']);
  assert.deepEqual(check('5斤', '5 jin (1 jin = 500 g)'), []);
});

test('words that only look negative or uncertain are not forced to carry a marker', () => {
  assert.deepEqual(check('鸡腿腌料及汤底分别使用', 'Used separately for the chicken-leg marinade and the soup base', 'en', 'preparation'), []);
  assert.deepEqual(check('加水没过肉', 'Add water to cover the meat', 'en', 'text'), []);
  assert.deepEqual(check('不同部位分开切', 'Cut the different parts separately', 'en', 'preparation'), []);
  assert.deepEqual(check('不到0.5克', 'less than 0.5 g'), []);
  assert.deepEqual(check('不到0.5克', 'менше ніж 0,5 г', 'uk'), []);
  assert.deepEqual(check('不到0.5克', '0.5 g'), ['negation_missing']);
  assert.deepEqual(check('身份待确认', 'Identity to be verified', 'en', 'name'), []);
  assert.deepEqual(check('一点点', 'трішки', 'uk'), []);
  assert.deepEqual(check('一点点', 'a little bit'), []);
  assert.deepEqual(check('大小差不多', 'About the same size', 'en', 'preparation'), []);
  assert.deepEqual(check('疑似沙葱', 'Sounds like shazong (desert chives)', 'en', 'name'), []);
  assert.deepEqual(check('待卤荤素食材', 'Meat and vegetables to be braised in master stock', 'en', 'name'), []);
  assert.deepEqual(check('无糖', 'без цукру', 'uk', 'name'), []);
  // "until" is not a negation: dropping 未定量 is still caught when the only near-miss word is "until".
  assert.deepEqual(check('炖至软烂，水量未定量', 'Stew until tender', 'en', 'text'), ['negation_missing', 'uncertainty_missing']);
  assert.deepEqual(check('身份待确认', 'Identity', 'en', 'name'), ['uncertainty_missing']);
  // A Ukrainian word that starts like a negation is not one: ніжки (legs), чистий (clean).
  assert.deepEqual(check('鸡腿腌制后煎香，汤料未定量', 'Замаринувати ніжки й обсмажити', 'uk', 'text'), ['negation_missing', 'uncertainty_missing']);
});
