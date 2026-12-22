// Search hints, never an eligibility judgment. Only the recipe's own words and a supported
// course enter these rules. Do not use a source's raw text or a machine-translated sidecar.
import { readFileSync } from 'node:fs';
import { originalWords, sourceText } from './kitchen-locator.mjs';
const vocabulary = JSON.parse(readFileSync(new URL('../../contracts/dish-tags.json', import.meta.url), 'utf8'));
const dimensions = ['cuisine', 'heat', 'category'];
const known = (dimension, value) => typeof value === 'string' && Object.hasOwn(vocabulary[dimension].values, value);

export function validDishTags(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 4 &&
    dimensions.every(key => Object.hasOwn(value, key) && known(key, value[key])) && Object.hasOwn(value, 'methods') &&
    Array.isArray(value.methods) && value.methods.length <= 16 && new Set(value.methods).size === value.methods.length &&
    value.methods.every(method => known('methods', method));
}

const words = localized => (sourceText(localized) ?? '').normalize('NFKC').toLowerCase();
const matches = (text, rules) => Object.entries(rules).filter(([, pattern]) => pattern.test(text)).map(([key]) => key);
const only = keys => keys.length === 1 ? keys[0] : 'unknown';
function explicit(tags, dimension) {
  return Object.entries(vocabulary[dimension].values).filter(([, translations]) =>
    Object.values(translations).some(label => tags.includes(label.toLowerCase()))).map(([key]) => key);
}

const regional = {
  sichuan: /四川|川菜|川味|川式|sichuan|szechuan|сичуан/,
  cantonese: /粤菜|粤式|广式|广东|cantonese|кантонськ/,
  jiangsu: /江苏|徐州|淮扬|苏菜|jiangsu|xuzhou|цзянсу/,
  fujian: /福建|莆田|闽菜|闽南|fujian/, xinjiang: /新疆|xinjiang|сіньцзян/,
  guizhou: /贵州|黔菜|黔味|guizhou/, shaanxi: /陕西|陕菜|shaanxi/, shanxi: /山西|晋菜|shanxi/,
  hunan: /湖南|湘菜|湘味|湘式|hunan/, zhejiang: /浙江|浙菜|杭帮|zhejiang/,
  northeastern: /东北菜|东北风味|东北老式|沈阳/, hebei: /河北|冀菜|石家庄/, taiwan: /台湾|台式|taiwan/,
  shandong: /山东|鲁菜|shandong/, anhui: /安徽|徽菜|anhui/, shanghai: /本帮|上海|shanghai/,
  beijing: /京菜|北京|beijing/, henan: /河南|豫菜|henan/, hubei: /湖北|鄂菜|hubei/,
  jiangxi: /江西|赣菜|jiangxi/, yunnan: /云南|滇菜|yunnan/, japanese: /日式|日本|japanese|японськ/,
  korean: /韩式|韩国|korean|корейськ/, thai: /泰式|泰国|thai\b/, ukrainian: /乌克兰|ukrainian|українськ/,
  italian: /意大利|italian|італійськ/, indian: /印度|indian|індійськ/,
};
const techniques = {
  dry_fry: /干煸|dry[- ]fr(?:y|ied)/,
  stir_fry: /小炒|爆炒|炒(?!锅)|stir[- ]fr(?:y|ied)|швидк\p{L}* обсмаж/u,
  steam: /蒸(?!鱼豉油)|\bsteam(?:ed)?\b|на пар[уі]/,
  deep_fry: /油炸|炸至|炸鸡|deep[- ]fr(?:y|ied)|фритюр/,
  pan_fry: /煎|pan[- ]fr(?:y|ied)|на пательні/,
  spiced_braise: /卤(?:制|肉|煮|味|鸡|牛|蛋|猪|鸭)/,
  braise: /红烧|焖|炖|烧肉|烧鱼|brais(?:ed|e)|\bstew(?:ed)?\b|тушку|тушкован/,
  simmer: /慢煮|小火煮|simmer|на слабкому вогні/,
  boil: /水煮|煮熟|煮沸|汆|boil(?:ed)?\b|відвар/,
  roast: /烤|roast(?:ed)?\b|bak(?:e|ed)\b|запік|запечен/,
  mix: /凉拌|拌匀|salad|салат/, pickle: /泡菜|腌渍|pickled/,
  dress: /泼油|浇汁/, fill: /包馅|夹馅|stuffed/, cook_rice: /焖饭/, cook_sauce: /熬酱/,
};
function kind(title, course, methods) {
  if (/饺子馅|肉馅$|半成品|脆皮糊|肉上浆|filling$/.test(title)) return 'prep';
  if (/浇头$|topping$/.test(title)) return 'topping';
  if (/辣椒油$|辣椒面$|蘸料$|酱料$|辣椒酱$|dipping sauce$/.test(title)) return 'sauce';
  if (/三吃|多种做法/.test(title)) return 'collection';
  if (['soup', 'dessert', 'staple'].includes(course)) return course;
  if (/甜品|甜点|蛋糕|布丁|冰淇淋|糯米糍|\b(?:cake|dessert|pudding)\b|десерт|торт|морозиво/.test(title)) return 'dessert';
  if (/汤面|汤饭|炒面|炒饭|拌面|焖饭|米饭|馒头|包子|饺子|\b(?:fried rice|dumplings)\b/.test(title)) return 'staple';
  if (/(?:汤|羹)(?:$|[（( ])/u.test(title) || /\bsoup\b|суп(?:$|[ -])|борщ/.test(title)) return 'soup';
  if (/凉拌|凉菜|冷盘|沙拉|salad|салат/.test(title)) return 'cold';
  if (/煎饼果子|小吃|snack/.test(title)) return 'snack';
  if (/果汁|奶茶|奶昔|smoothie/.test(title)) return 'drink';
  if (methods.some(key => ['stir_fry', 'dry_fry', 'braise', 'pan_fry', 'spiced_braise'].includes(key))) return 'hot';
  return 'unknown';
}

// Treat conflicts conservatively. Peppercorns, sweet peppers and the absence of a chili row
// do not certify a dish as mild. A separate optional garnish is different from a required chili.
function spiciness(lines, explicitHeat) {
  const evidence = new Set(explicitHeat);
  const negative = /不辣|免辣|不(?:加|放)辣(?:椒)?|无辣|not spicy|non[- ]spicy|no chil(?:l)?i\b|негостр\p{L}*|без чилі/gu;
  const choice = /可选|可不(?:放|加)|可省|按需|随意|酌情|optional|за бажанням/;
  const hot = /(?:^辣$|微辣|中辣|重辣|麻辣|香辣|辣子鸡|辣椒|小米辣|朝天椒|剁椒|辣酱|辣油|\bspicy\b|\bchill?(?:i|ies)\b|чилі|гостр(?:а|е|ий|і)(?:$|\s))/;
  for (const part of lines.flatMap(line => line.split(/[，,。；;.!?！？\n]/))) {
    const clause = part.trim().replaceAll('甜辣椒', '');
    if (!clause) continue;
    if (choice.test(clause) && hot.test(clause)) {
      evidence.add('optional');
      continue;
    }
    // Removing only the negated phrase still leaves evidence such as “改加小米辣”.
    const rest = clause.replace(negative, '');
    if (rest !== clause) evidence.add('none');
    if (hot.test(rest)) evidence.add('spicy');
  }
  return only([...evidence]);
}

export function suggestDishTags(recipe, course = null) {
  const title = words(recipe.title);
  const tags = (recipe.tags ?? []).map(value => value.normalize('NFKC').trim().toLowerCase());
  const ingredients = (recipe.ingredients ?? []).map(row =>
    [words(row.name), words(row.preparation), originalWords(row), row.rawText].filter(Boolean).join(' ').toLowerCase());
  const steps = (recipe.steps ?? []).map(step => words(step.text));
  const primary = explicit(tags, 'methods');
  const named = matches(title, techniques);
  const methods = (primary.length ? primary : named.length ? named : matches(steps.join('\n'), techniques)).slice(0, 16);
  const cuisine = explicit(tags, 'cuisine'), category = explicit(tags, 'category'), heat = explicit(tags, 'heat');
  return {
    cuisine: only(cuisine.length ? cuisine : matches(title, regional)),
    heat: spiciness([title, ...tags, ...ingredients, ...steps], heat),
    category: category.length ? only(category) : kind(title, course, methods),
    methods,
  };
}
