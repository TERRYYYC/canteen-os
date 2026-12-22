import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/pages/guide-ingredients.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'browser',
});
const { ingredients } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const byId = new Map(ingredients.map(item => [item.id, item]));

test('every illustrated ingredient has a distinct key, a trilingual name and a translated group', () => {
  assert.equal(byId.size, ingredients.length);
  for (const item of ingredients) {
    assert.match(item.id, /^[a-z]+(?:-[a-z]+)*$/);
    for (const label of [item.group, item.name]) {
      assert.match(label.zh, /\p{Script=Han}/u, item.id);
      assert.match(label.en, /[a-z]/i, item.id);
      assert.match(label.uk, /\p{Script=Cyrillic}/u, item.id);
    }
  }
  for (const lang of ['zh', 'en', 'uk']) {
    assert.equal(new Set(ingredients.map(item => item.name[lang])).size, ingredients.length, lang);
  }
  assert.ok(ingredients.some(item => item.kind === 'vegetable' && item.name.zh === '番茄'));
  for (const group of ['猪肉', '牛肉', '羊肉', '禽肉']) {
    assert.ok(ingredients.some(item => item.kind === 'meat' && item.group.zh === group), group);
  }
});

test('the pictures distinguish onion and garlic parts, and different poultry joints', () => {
  for (const [id, zh, uk] of [
    ['scallion', '小葱', /зелена цибуля/i], ['bunching-onion', '大葱', /батун/],
    ['scallion-white', '葱白', /біла частина/i], ['scallion-green', '葱绿', /зелена частина/i],
    ['onion', '洋葱', /ріпчаста цибуля/i], ['garlic-bulb', '蒜头', /головка часнику/i],
    ['garlic-clove', '蒜瓣', /зубчик/i], ['garlic-scape', '蒜薹', /стрілки/],
    ['green-garlic', '蒜苗', /молодий часник/i], ['chicken-thigh', '鸡大腿', /стегно/],
    ['chicken-drumstick', '鸡小腿', /гомілка/],
  ]) {
    const item = byId.get(id);
    assert.equal(item?.name.zh, zh, id);
    assert.match(item.name.uk, uk, id);
  }
});

test('the breast needs confirmation in all languages and is distinct from ribs, legs and shoulder', () => {
  const ribs = byId.get('lamb-ribs');
  assert.equal(ribs?.name.zh, '羊排');
  assert.match(ribs.name.en, /ribs/i);
  assert.match(ribs.name.uk, /ребра/i);
  const breast = byId.get('lamb-breast');
  assert.match(breast.name.zh, /羊腩.*核.*部位/);
  assert.match(breast.name.en, /breast.*confirm cut/i);
  assert.match(breast.name.uk, /грудинка.*уточнити відруб/i);
  assert.match(byId.get('lamb-foreleg').name.uk, /передня/i);
  assert.match(byId.get('lamb-hind-leg').name.uk, /задня/i);
  assert.match(byId.get('lamb-shoulder').name.uk, /лопатка/i);
});

test('common alternative names lead to the intended picture without crossing cuts', () => {
  for (const [alias, id] of [
    ['西红柿', 'tomato'], ['Томат', 'tomato'], ['包菜', 'cabbage'], ['马铃薯', 'potato'],
    ['蒜苔', 'garlic-scape'], ['青蒜', 'green-garlic'], ['琵琶腿', 'chicken-drumstick'],
    ['lamb ribs', 'lamb-ribs'], ['mutton breast', 'lamb-breast'], ['牛腱', 'beef-shank'],
  ]) {
    assert.deepEqual(ingredients.filter(item => item.aliases?.includes(alias)).map(item => item.id), [id], alias);
  }
});

test('general leg names keep both pictured cuts available', () => {
  for (const [queries, ids] of [
    [['羊腿', 'lamb leg', 'mutton leg'], ['lamb-foreleg', 'lamb-hind-leg']],
    [['鸡腿', 'chicken leg', 'куряча ніжка'], ['chicken-thigh', 'chicken-drumstick']],
  ]) {
    for (const query of queries) {
      const matches = ingredients.filter(item => item.aliases?.includes(query)).map(item => item.id);
      assert.deepEqual(new Set(matches), new Set(ids), query);
    }
  }
});
