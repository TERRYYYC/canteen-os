import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTranslation } from '../../apps/api/translation-checks.mjs';

const check = (source, text, lang = 'en', field = 'original') => checkTranslation({ field, source, text, lang });

test('counted kitchen measures keep the amount, range and unit together in both languages', () => {
  const missed = [];
  for (const [source, en, uk, field] of [
    ['一把蒜', '1 clove of garlic', '1 зубчик часнику', 'name'],
    ['蒜一把', 'garlic', 'часник', 'name'],
    ['一把', '2 handfuls', 'дві жмені'],
    ['一小把', 'half a handful', 'пів жмені'],
    ['两把', 'a handful', 'жменя'],
    ['两勺', '1 spoonful', 'одна ложка'],
    ['两勺', 'two tablespoons', 'дві чайні ложки'],
    ['加一勺油', 'Add a tablespoon of oil.', 'Додати одну столову ложку олії.', 'text'],
    ['一把', 'a handful (2 cloves)', 'жменя (2 зубчики)'],
    ['一把', 'several handfuls', 'кілька жмень'],
    ['一勺半', 'a spoonful', 'ложка'],
    ['一勺', 'a table spoon', 'одна чайна ложка'],
    ['一勺', 'a spoonful (1 tbsp)', 'ложка (1 ч. л.)'],
    ['五六个', '50', '50 шт.'],
    ['两个', 'one', 'один'],
    ['五六个蒜片', '50 slices of garlic', '50 скибочок часнику', 'name'],
    ['一把蒜', 'a handful of garlic (2 cloves)', 'жменя часнику (2 зубчики)', 'name'],
    ['半勺', '2 spoonfuls', 'дві ложки'],
    ['五六片', '50 slices', '50 скибочок'],
    ['五六片', '5 slices', 'шість скибочок'],
    ['两瓣蒜', '2 handfuls of garlic', '2 жмені часнику', 'name'],
    ['2勺', '2 slices', '2 скибочки'],
    ['3片', '3 cloves', '3 зубчики'],
    ['加一把蒜和两勺油', 'Add two handfuls of garlic and a spoonful of oil.', 'Додати дві жмені часнику й ложку олії.', 'text'],
    ['一把蒜加1个鸡蛋', 'a handful of garlic', 'жменя часнику', 'text'],
    ['一把', 'two generous handfuls', 'дві добрі жмені'],
    ['两克', 'two millilitres', 'два мілілітри'],
    ['两克', '2 ml', '2 мл'],
    ['20毫升', '20 g', '20 г'],
  ]) {
    for (const [lang, text] of [['en', en], ['uk', uk]]) {
      if (!check(source, text, lang, field).length) missed.push([source, text]);
    }
  }
  assert.deepEqual(missed, []);
});

test('a garlic head, a clove and a handful are distinct, without extra counts or invented weights', () => {
  const missed = [];
  for (const [source, en, uk, field = 'name'] of [
    ['一头蒜', '2 cloves of garlic', '2 зубчики часнику'],
    ['一头蒜', 'two bulbs of garlic', 'дві головки часнику'],
    ['一头', '1 clove', '1 зубчик', 'original'],
    ['两头蒜', 'a garlic head', 'головка часнику'],
    ['一把蒜', 'a handful of garlic (1 bulb)', 'жменя часнику (одна головка)'],
    ['一把蒜', 'a handful of garlic (two heads)', 'жменя часнику (дві головки)'],
    ['一把蒜', 'a handful of garlic (five grams)', 'жменя часнику (п’ять грамів)'],
    ['一把蒜', 'a handful of garlic (half a gram)', 'жменя часнику (пів грама)'],
    ['一把蒜', 'a handful of garlic (a gram)', 'жменя часнику (один грам)'],
    ['一把蒜', 'a handful of garlic (1 bulb)', 'жменя часнику (1 головка)', 'original'],
    ['一把蒜', 'a handful of garlic (five grams)', 'жменя часнику (п’ять грамів)', 'original'],
    ['一把蒜', 'a handful of garlic (two teaspoons)', 'жменя часнику (дві чайні ложки)'],
    ['一把蒜', 'a handful of garlic (five)', 'жменя часнику (п’ять)'],
    ['一把', 'a handful (five grams)', 'жменя (пʼять грамів)', 'original'],
    ['一头蒜', 'a head of garlic, twenty grams', 'головка часнику, двадцять грамів'],
    ['两瓣蒜', 'two cloves of garlic, six millilitres', 'два зубчики часнику, шість мілілітрів'],
    ['五克蒜', 'five grams of garlic (one bulb)', 'п’ять грамів часнику (одна головка)'],
    ['蒜五克', 'five grams of garlic (two ml)', 'п’ять грамів часнику (два мл)'],
  ]) {
    for (const [lang, text] of [['en', en], ['uk', uk]]) {
      if (!check(source, text, lang, field).length) missed.push([source, text]);
    }
  }
  assert.deepEqual(missed, []);
});

test('accepts kitchen wording, fractions, ranges and names with incidental numerals', () => {
  for (const [source, en, uk, field] of [
    ['一把蒜', 'a handful of garlic', 'жменя часнику', 'name'],
    ['一头蒜', '1 head of garlic', 'головка часнику', 'name'],
    ['一头蒜', 'a whole garlic bulb', 'ціла головка часнику', 'name'],
    ['两头蒜', 'two heads of garlic', 'дві головки часнику', 'name'],
    ['大蒜两头', '2 bulbs of garlic', '2 голівки часнику', 'name'],
    ['半头蒜', 'half a head of garlic', 'пів головки часнику', 'name'],
    ['一头', 'a bulb', 'головка'],
    ['一把蒜（5克）', 'a handful of garlic (5 g)', 'жменя часнику (5 г)', 'name'],
    ['蒜五克', 'five grams of garlic (5 g)', 'п’ять грамів часнику (5 г)', 'name'],
    ['一公斤', 'one kilogram (1000 g)', 'один кілограм (1000 г)'],
    ['二十五克蒜', 'twenty-five grams of garlic', 'двадцять п’ять грамів часнику', 'name'],
    ['二百克', 'two hundred grams', 'двісті грамів'],
    ['蒜切掉两头', 'Trim both ends of the garlic', 'Зрізати обидва кінці часнику', 'preparation'],
    ['每碗8至12片', '8 to 12 slices per bowl', 'від 8 до 12 скибочок на миску'],
    ['300克，两满勺', '300 g, 2 full spoonfuls', '300 г, 2 повні ложки'],
    ['末段称两个', '2 (stated in the final segment)', '2 (сказано наприкінці)'],
    ['两头切掉', 'Trim both ends', 'Зрізати обидва кінці', 'preparation'],
    ['蒜一把', 'garlic, one handful', 'часник — одна жменя', 'name'],
    ['两把', 'two handfuls', 'дві жмені'],
    ['两瓣蒜', 'two cloves of garlic', 'два зубчики часнику', 'name'],
    ['一小把', 'a small handful', 'невелика жменя'],
    ['五六片', 'five or six slices', 'п’ять або шість скибочок'],
    ['五六片', '5–6 slices', '5–6 скибок'],
    ['两勺', 'two spoonfuls', 'дві ложки'],
    ['两勺', 'two big spoonfuls', 'дві великі ложки'],
    ['一勺半', 'one and a half spoonfuls', 'півтори ложки'],
    ['一勺半', '1½ spoonfuls', '1,5 ложки'],
    ['一个半勺', '1 1/2 spoonfuls', 'півтори ложки'],
    ['一又二分之一勺', 'one and a half spoonfuls', '1,5 ложки'],
    ['1/2勺', 'half a spoonful', 'пів ложки'],
    ['半勺', 'half of a spoonful', 'половина ложки'],
    ['2勺', 'two spoonfuls', 'дві ложки'],
    ['2克', 'two grams', 'два грами'],
    ['五六个', 'five or six', '5 або 6 шт.'],
    ['半个', '½ onion', '½ цибулини'],
    ['两根', 'two stalks', 'два стебла'],
    ['一把蒜', 'a handful of garlic cloves', 'жменя зубчиків часнику', 'name'],
    ['半勺', '1/2 spoonful', 'пів ложки'],
    ['半勺', 'half a spoonful', 'половина ложки'],
    ['一把到一把半', 'one to one and a half handfuls', 'від однієї до півтори жмені'],
    ['三四片，又说两三片', '3 or 4 leaves, also says 2 or 3', '3 або 4 листки, також сказано 2 або 3'],
    ['加一把蒜和两勺油', 'Add a handful of garlic and two spoonfuls of oil.', 'Додати жменю часнику й дві ложки олії.', 'text'],
    ['两克', 'two grams', 'два грами'],
    ['五花肉', 'pork belly', 'свиняча грудинка', 'name'],
    ['八角', 'star anise', 'бадьян', 'name'],
    ['十三香', 'thirteen-spice powder', 'суміш тринадцяти спецій', 'name'],
    ['三杯鸡', 'Sanbeiji', 'Саньбейцзі', 'title'],
    ['九大碗', 'nine-bowl banquet', 'дев’ять мисок', 'title'],
  ]) {
    assert.deepEqual(check(source, en, 'en', field), [], source + ' → ' + en);
    assert.deepEqual(check(source, uk, 'uk', field), [], source + ' → ' + uk);
  }
});

test('100%, 1%, 0.5%, 3 g and negation survive or the translation is rejected', () => {
  assert.deepEqual(check('100%（原片配方基准）', '100% (base of the original recipe)'), []);
  assert.deepEqual(check('1%（原片配方比例）', '1% (original recipe ratio)'), []);
  assert.deepEqual(check('1%（原片配方比例）', '1 % (пропорція оригінального рецепта)', 'uk'), []);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '0.5% for marinating the chicken; another 3 g for the soup base'), []);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '0,5% для маринування курки; ще 3 г до бульйону', 'uk'), []);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '5% for the chicken; 3 g for the soup'), ['number_missing:0.5']);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '0.5 for the chicken; another 3 for the soup'), ['quantity_missing:0.5%', 'quantity_missing:3g']);
  assert.deepEqual(check('100%（原片配方基准）', '100％（原片配方基准）'), ['untranslated_chinese', 'quantity_missing:100%']);
  assert.deepEqual(check('无糖酸奶', 'Unsweetened yogurt', 'en', 'name'), []);
  assert.deepEqual(check('无糖酸奶', 'Йогурт без цукру', 'uk', 'name'), []);
  assert.deepEqual(check('无糖酸奶', 'Yogurt', 'en', 'name'), ['negation_missing']);
  assert.deepEqual(check('汤汁用半碗；姜水及调浆另有水，未定量', 'Half a bowl for the sauce; extra water for the ginger water and slurry'), ['negation_missing', 'uncertainty_missing']);
});

test('a swapped value and unit, a lost second percent sign and a split range are rejected (Sol P1-5)', () => {
  // Every number and every unit is still there, but they belong to the wrong quantity.
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '3%; add another 0.5 g'), ['quantity_missing:0.5%', 'quantity_missing:3g']);
  assert.deepEqual(check('腌鸡0.5%；汤料另加3克', '3% для курки; ще 0,5 г до бульйону', 'uk'), ['quantity_missing:0.5%', 'quantity_missing:3g']);
  // The first percent sign no longer stands for the second.
  assert.deepEqual(check('盐1%，糖2%', 'salt 1%, sugar 2'), ['quantity_missing:2%']);
  assert.deepEqual(check('盐1%，糖2%', 'сіль 1%, цукор 2', 'uk'), ['quantity_missing:2%']);
  assert.deepEqual(check('盐1%，糖2%', 'сіль 1%, цукор 2 відсотки', 'uk'), []);
  // A range is one quantity: split in two, or with one end dropped, it says something else.
  assert.deepEqual(check('腌制20～30分钟', 'Marinate for 20 minutes, then 30 minutes', 'en', 'text'), ['quantity_missing:20-30min']);
  assert.deepEqual(check('腌制20～30分钟', 'Маринувати 20 хвилин, потім ще 30 хвилин', 'uk', 'text'), ['quantity_missing:20-30min']);
  assert.deepEqual(check('腌制20～30分钟', 'Marinate for 30 minutes', 'en', 'text'), ['number_missing:20']);
  assert.deepEqual(check('腌制20～30分钟', 'Marinate for 20–30 hours', 'en', 'text'), ['quantity_missing:20-30min']);
  assert.deepEqual(check('200度烤10分钟', 'Roast at 10°C for 200 minutes', 'en', 'text'), ['quantity_missing:200°C', 'quantity_missing:10min']);
  assert.deepEqual(check('3克', '3'), ['quantity_missing:3g']);
  assert.deepEqual(check('3个', '3 g'), ['quantity_missing:3']);
});

test('a range keeps both ends and may share one unit', () => {
  assert.deepEqual(check('1～2%', '1–2%'), []);
  assert.deepEqual(check('1%～2%', '1-2%'), []);
  assert.deepEqual(check('1～2%', '1% to 2%'), []);
  assert.deepEqual(check('1～2%', '1–2'), ['quantity_missing:1-2%']);
  assert.deepEqual(check('1～2%', '1%, 2%'), ['quantity_missing:1-2%']);
  assert.deepEqual(check('腌制20～30分钟', 'Marinate for 20 to 30 minutes', 'en', 'text'), []);
  assert.deepEqual(check('腌制20～30分钟', 'Маринувати від 20 до 30 хвилин', 'uk', 'text'), []);
  assert.deepEqual(check('6至8瓣', '6–8 cloves'), []);
  assert.deepEqual(check('100–150g，可选', '100–150 г, за бажанням', 'uk'), []);
  assert.deepEqual(check('226–229.5秒', 'at 226–229,5 секунді', 'uk', 'text'), []);
});

test('an added quantity is allowed only as a conversion or a unit definition that checks out', () => {
  assert.deepEqual(check('5斤', '5 jin (2.5 kg)'), []);
  assert.deepEqual(check('5斤', '5 цзінів (2,5 кг)', 'uk'), []);
  assert.deepEqual(check('5斤', '5 jin (1 jin = 500 g)'), []);
  assert.deepEqual(check('5斤', '5 jin (3 kg)'), ['quantity_unverified:3kg']);
  assert.deepEqual(check('5斤', '5 jin (1 jin = 600 g)'), ['quantity_unverified:1jin', 'quantity_unverified:600g']);
  assert.deepEqual(check('5斤', '2.5 kg'), ['number_missing:5']);
  assert.deepEqual(check('1两', '1 liang (5 g)'), ['quantity_unverified:5g']);
  assert.deepEqual(check('1斤2两', '1 jin 2 liang (600 g)'), []);
  assert.deepEqual(check('1斤2两', '1 jin 2 liang (700 g)'), ['quantity_unverified:700g']);
  assert.deepEqual(check('1斤2两3钱', '1 jin 2 liang 3 qian (615 g)'), []);
  // Chinese numerals need not reappear as digits, but they let a translation state their quantity.
  assert.deepEqual(check('半斤', 'half a jin (250 g)'), []);
  assert.deepEqual(check('半斤', 'half a jin (300 g)'), ['quantity_unverified:300g']);
  assert.deepEqual(check('焯水一两，炒肉100克', '1 liang (50 g) for blanching, 100 g for stir-frying the meat'), []);
  assert.deepEqual(check('一斤六两', '1 jin 6 liang (800 g)'), []);
  assert.deepEqual(check('三四分钟', '3–4 minutes', 'en', 'text'), []);
  assert.deepEqual(check('大批量说一至两小时', 'for a large batch it says 1 to 2 hours', 'en', 'text'), []);
  // A quantity the Chinese never gives is a new fact.
  assert.deepEqual(check('适量', 'to taste (about 5 g)'), ['quantity_unverified:5g']);
  assert.deepEqual(check('炒香', 'Stir-fry for 2 minutes until fragrant', 'en', 'text'), ['quantity_unverified:2min']);
  assert.deepEqual(check('3克', '3 g (5 ml)'), ['quantity_unverified:5ml']);
});

test('Ukrainian decimal commas, halves, tenths and market weights keep their meaning', () => {
  assert.deepEqual(check('0.5克', '0,5 г', 'uk'), []);
  assert.deepEqual(check('0.5克', '5 г', 'uk'), ['number_missing:0.5']);
  assert.deepEqual(check('6勺半', '6 and a half spoonfuls'), []);
  assert.deepEqual(check('6勺半', '6 з половиною ложок', 'uk'), []);
  assert.deepEqual(check('6勺半', '6 spoonfuls'), ['number_missing:6.5']);
  assert.deepEqual(check('1个半小时', '1.5 hours', 'en', 'text'), []);
  assert.deepEqual(check('1个半小时', '1 hour', 'en', 'text'), ['number_missing:1.5']);
  // 成 / 分熟 are tenths; a translation may give them as percent.
  assert.deepEqual(check('油温按原话“8成油温”', 'the original words say “8 cheng oil heat” (80%)', 'en', 'text'), []);
  assert.deepEqual(check('油温按原话“8成油温”', 'the original words say “8 cheng oil heat” (90%)', 'en', 'text'), ['quantity_unverified:90%']);
  assert.deepEqual(check('油温四到五成时下排骨', 'add the ribs when the oil is at 4 to 5 cheng (40–50%)', 'en', 'text'), []);
  assert.deepEqual(check('煮至七八分熟', 'boil until 70–80% cooked', 'en', 'text'), []);
  // 2两8 is 2.8 两 (two liang eight qian).
  assert.deepEqual(check('单片2两8–3两', 'each slice 2 liang 8 to 3 liang (i.e. 2.8–3 liang; 1 liang = 50 g)'), []);
  assert.deepEqual(check('单片2两8至3两', 'each slice 2 liang 8 qian to 3 liang (140–150 g)'), []);
  assert.deepEqual(check('单片2两8至3两', 'each slice 2 to 3 liang'), ['number_missing:2.8']);
  assert.deepEqual(check('106秒', 'на 106-й секунді', 'uk', 'text'), []);
  assert.deepEqual(check('再蒸1分钟', 'steam for 1 more minute', 'en', 'text'), []);
  assert.deepEqual(check('炖 3 分钟', 'stew for 3 minutes', 'en', 'text'), []);
  assert.deepEqual(check('1000克', '1,000 g'), []);
  assert.deepEqual(check('占干椒1/3', '1/2 of the dried chilies'), ['number_missing:1/3']);
});

test('old and new locator field names are checked the same way', () => {
  for (const [field, legacy] of [['original', 'amount'], ['kitchenPrep.note', 'kitchenNote'], ['kitchenPrep.size', 'size'], ['rawText', 'amount']]) {
    for (const [source, text] of [['腌鸡0.5%；汤料另加3克', '3%; add another 0.5 g'], ['切2厘米块', 'cut into 2 cm pieces'], ['两指宽', 'two fingers wide']]) {
      assert.deepEqual(checkTranslation({ field, source, text, lang: 'en' }), checkTranslation({ field: legacy, source, text, lang: 'en' }));
    }
  }
  assert.deepEqual(check('切2厘米块', 'cut into 2 mm pieces', 'en', 'kitchenPrep.size'), ['quantity_missing:2cm']);
});

test('ratios, decimals in Ukrainian and metric units are kept', () => {
  assert.deepEqual(check('原话“水和糯米粉的比例是1:0.45”', 'Quoted: “the ratio of water to glutinous rice flour is 1:0.45”'), []);
  assert.deepEqual(check('原话“水和糯米粉的比例是1:0.45”', 'Дослівно: «співвідношення води й борошна — 1:0,45»', 'uk'), []);
  assert.deepEqual(check('原话“水和糯米粉的比例是1:0.45”', 'Quoted: water and flour, 1 and 0.45'), ['ratio_missing:1:0.45']);
  assert.deepEqual(check('110克（东古和红烧酱油3∶1）', '110 g (Donggu and braising soy sauce 3:1)'), []);
  assert.deepEqual(check('2千克', '2 kg'), []);
  assert.deepEqual(check('2千克', '2 g'), ['quantity_missing:2kg']);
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

test('a ratio is read as complete numbers and compared term by term, as often as it is written (Sol review 2, P1-1)', () => {
  // "1:3" must not be found inside "11:30" (the old check matched without number boundaries).
  assert.deepEqual(check('比例1:3', 'ratio 11:30'), ['ratio_missing:1:3', 'ratio_unverified:11:30']);
  assert.deepEqual(check('比例1:3', 'співвідношення 11:30', 'uk'), ['ratio_missing:1:3', 'ratio_unverified:11:30']);
  assert.deepEqual(check('比例1:3', 'ratio 1:30'), ['ratio_missing:1:3', 'ratio_unverified:1:30']);
  assert.deepEqual(check('比例1:3', 'ratio 21:3'), ['ratio_missing:1:3', 'ratio_unverified:21:3']);
  assert.deepEqual(check('比例1:3', 'ratio 1:3'), []);
  // Every term of a longer ratio, in order.
  assert.deepEqual(check('1:3:5', '1:3'), ['ratio_missing:1:3:5', 'ratio_unverified:1:3']);
  assert.deepEqual(check('1:3:5', '1:3:6'), ['ratio_missing:1:3:5', 'ratio_unverified:1:3:6']);
  assert.deepEqual(check('1:3:5', '1 : 3 : 5', 'uk'), []);
  // A repeated ratio is needed as many times as the Chinese writes it.
  assert.deepEqual(check('酱油与醋1:1，糖与盐1:1', 'soy sauce and vinegar 1:1, sugar and salt in equal parts'), ['ratio_missing:1:1']);
  assert.deepEqual(check('酱油与醋1:1，糖与盐1:1', 'soy sauce and vinegar 1:1, sugar and salt 1:1'), []);
  // Written forms that keep a ratio: to / до, a Ukrainian decimal comma, 比 in the Chinese.
  assert.deepEqual(check('3∶1', '3 to 1'), []);
  assert.deepEqual(check('3∶1', '3 до 1', 'uk'), []);
  assert.deepEqual(check('3∶1', '1:3'), ['ratio_missing:3:1', 'ratio_unverified:1:3']);
  assert.deepEqual(check('水和糯米粉1:0.45', 'вода й борошно 1:0,45', 'uk'), []);
  assert.deepEqual(check('水和糯米粉1:0.45', 'water to flour 1:4.5'), ['ratio_missing:1:0.45', 'ratio_unverified:1:4.5']);
  assert.deepEqual(check('肥瘦3比7', 'fat to lean 3:7'), []);
  assert.deepEqual(check('肥瘦3比7', 'fat to lean 3 to 7'), []);
  assert.deepEqual(check('肥瘦3比7', 'fat to lean 7:3'), ['ratio_missing:3:7', 'ratio_unverified:7:3']);
  // A clock time is kept as written too.
  assert.deepEqual(check('11:30开始', 'start at 11:30'), []);
});

test('a number below zero stays below zero; a hyphen between two quantities is not a minus sign (Sol review 2, P1-1)', () => {
  for (const source of ['冷冻至−18°C', '冷冻至-18℃', '零下18度冷冻', '负18度冷冻']) {
    assert.deepEqual(check(source, 'Freeze to 18°C'), ['number_missing:-18'], source);
    assert.deepEqual(check(source, 'Заморозити до 18 °C', 'uk'), ['number_missing:-18'], source);
    for (const [text, lang] of [['Freeze to −18 °C', 'en'], ['Freeze to -18°C', 'en'], ['Freeze to minus 18°C', 'en'], ['Freeze to 18 °C below zero', 'en'],
      ['Заморозити до −18 °C', 'uk'], ['Заморозити до мінус 18 °C', 'uk'], ['Заморозити до 18 °C нижче нуля', 'uk']]) assert.deepEqual(check(source, text, lang), [], `${source} → ${text}`);
  }
  // A signed range keeps both ends signed.
  assert.deepEqual(check('-18~-12℃保存', 'Store at −18 to −12 °C'), []);
  assert.deepEqual(check('-18~-12℃保存', 'Зберігати від −18 до −12 °C', 'uk'), []);
  assert.deepEqual(check('-18~-12℃保存', 'Store at 18 to 12 °C'), ['number_missing:-18', 'number_missing:-12']);
  // 1-2, 5g-10g and 1%-2% are ranges: no end becomes negative.
  assert.deepEqual(check('加1-2克', 'add 1-2 g'), []);
  assert.deepEqual(check('加1-2克', 'add 1–2 g'), []);
  assert.deepEqual(check('加1-2克', 'додати 1-2 г', 'uk'), []);
  assert.deepEqual(check('加1-2克', 'add -1 to 2 g'), ['number_missing:1'], 'a lower end turned negative is refused');
  assert.deepEqual(check('5g-10g', '5 g–10 g'), []);
  assert.deepEqual(check('1%-2%', '1–2%'), []);
});

test('a ratio is checked both ways: one the Chinese never gives is refused, and a range cannot stand in for it (Sol review 3, P1)', () => {
  // An added ratio beside the right one.
  assert.deepEqual(check('按1:3配比', 'Use 1:3 or 1:9'), ['ratio_unverified:1:9']);
  assert.deepEqual(check('按1:3配比', 'Використайте 1:3 або 1:9', 'uk'), ['ratio_unverified:1:9']);
  // A ratio turned into a range with a unit: "1 to 3 cups" is not the ratio 1:3, in either language.
  assert.deepEqual(check('按1:3配比', 'Add 1 to 3 cups of water'), ['ratio_missing:1:3']);
  assert.deepEqual(check('按1:3配比', 'Додайте від 1 до 3 склянок води', 'uk'), ['ratio_missing:1:3']);
  assert.deepEqual(check('按1:3配比', 'Додати 1 до 3 склянок води', 'uk'), ['ratio_missing:1:3']);
  assert.deepEqual(check('按1:3配比', 'Mix from 1 to 3'), ['ratio_missing:1:3']);
  // Written forms that still read as the ratio.
  assert.deepEqual(check('按1:3配比', 'Mix 1 to 3.'), []);
  assert.deepEqual(check('按1:3配比', 'Mix 1 to 3 by weight'), []);
  assert.deepEqual(check('按1:3配比', 'Змішайте у співвідношенні 1:3', 'uk'), []);
  assert.deepEqual(check('按1:3配比', 'Змішайте 1 до 3 за вагою', 'uk'), []);
  // A range in the Chinese stays a range in the translation, with no ratio involved.
  assert.deepEqual(check('加1到3杯水', 'Add 1 to 3 cups of water'), []);
});

test('a ratio in Chinese numerals allows its digits or words, never another ratio (Sol review 3, P1)', () => {
  assert.deepEqual(check('糖和水一比一', 'Sugar and water one to one'), []);
  assert.deepEqual(check('糖和水一比一', 'Sugar and water 1:1'), []);
  assert.deepEqual(check('糖和水一比一', 'Цукор і вода 1:1', 'uk'), []);
  assert.deepEqual(check('糖和水一比一', 'Sugar and water 1:2'), ['ratio_unverified:1:2']);
  assert.deepEqual(check('肥瘦三比七', 'fat to lean 3:7'), []);
  assert.deepEqual(check('肥瘦三比七', 'fat to lean 7:3'), ['ratio_unverified:7:3']);
});

test('every ratio a translation writes is checked, "to" / "до" included, while ranges of the Chinese stay ranges (Sol review 4, P1)', () => {
  // A ratio the Chinese never gives, written with to / до (the parser reads it as a ratio), is refused like a colon one.
  assert.deepEqual(check('照原方加酱油适量', 'Soy sauce to taste, at a ratio of 1 to 9 by weight'), ['ratio_unverified:1:9']);
  assert.deepEqual(check('照原方加酱油适量', 'Соєвий соус за смаком, у співвідношенні 1 до 9 за вагою', 'uk'), ['ratio_unverified:1:9']);
  assert.deepEqual(check('按1:3配比', 'Mix 1:3, or 1 to 9 by weight'), ['ratio_unverified:1:9']);
  // Ranges the Chinese gives still read as ranges, with or without a unit after them.
  assert.deepEqual(check('鸡蛋1到3个', 'Eggs: 1 to 3'), []);
  assert.deepEqual(check('鸡蛋一到三个', 'Eggs: 1 to 3'), []);
  assert.deepEqual(check('鸡蛋1到3个', 'Яйця: 1 до 3', 'uk'), []);
  assert.deepEqual(check('炒1到3分钟', 'Stir-fry 1 to 3 minutes'), []);
  assert.deepEqual(check('炒1到3分钟', 'Обсмажувати від 1 до 3 хвилин', 'uk'), []);
  // A range written with an ellipsis, as Ukrainian typography does, is a range; a lost minus is still refused.
  assert.deepEqual(check('冷冻-18~-12℃', 'Заморозити при −18…−12 °C', 'uk'), []);
  assert.deepEqual(check('冷冻-18~-12℃', 'Freeze at −18 to −12 °C'), []);
  assert.deepEqual(check('冷冻-18~-12℃', 'Заморозити при 18…12 °C', 'uk'), ['number_missing:-18', 'number_missing:-12']);
  assert.deepEqual(check('煮20～30分钟', 'Варити 20…30 хвилин', 'uk'), []);
  assert.deepEqual(check('煮20～30分钟', 'Варити 20 хвилин…', 'uk'), ['number_missing:30']);
  // The ratio itself, written with to / до, still passes.
  assert.deepEqual(check('按1:3配比', 'Mix 1 to 3 by weight'), []);
  assert.deepEqual(check('按1:3配比', 'Змішайте 1 до 3 за вагою', 'uk'), []);
});

test('a stated ratio is a ratio whatever follows it; only a pair whose words leave it open may be a range the Chinese gives (Sol review 5, P1)', () => {
  // A range of the Chinese turned into a stated ratio is refused.
  assert.deepEqual(check('取1到3个', 'Use a ratio of 1 to 3 by weight'), ['ratio_unverified:1:3']);
  assert.deepEqual(check('取1到3个', 'Використайте співвідношення 1 до 3 за вагою', 'uk'), ['ratio_unverified:1:3']);
  // A ratio word before the pair counts even when a word that is not a unit follows it.
  assert.deepEqual(check('照原方加酱油适量', 'Soy sauce to taste, at a ratio of 1 to 9 for the dressing'), ['ratio_unverified:1:9']);
  assert.deepEqual(check('照原方加酱油适量', 'Соєвий соус за смаком, у співвідношенні 1 до 9 для заправки', 'uk'), ['ratio_unverified:1:9']);
  // A range in fractions is read by the quantity rules: 1/2 至 3/4 is 0.5 to 0.75.
  assert.deepEqual(check('1/2至3/4', '0.5 to 0.75'), []);
  assert.deepEqual(check('1/2至3/4', '0,5 до 0,75', 'uk'), []);
  assert.deepEqual(check('1/2至3/4', '1/2 to 3/4'), []);
  // Unclear pairs may still be the range the Chinese gives; stated ratios of the Chinese still pass.
  assert.deepEqual(check('取1到3个', 'Take 1 to 3'), []);
  assert.deepEqual(check('按1:3配比', 'Mix in a 1 to 3 ratio'), []);
  assert.deepEqual(check('按1:3配比', 'Змішайте у співвідношенні 1 до 3', 'uk'), []);
});
