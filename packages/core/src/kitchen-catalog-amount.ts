import type { I18nString } from "./types.js";

// Only split a single, fully delimited literal next to a recognized food.
// Bare numbers, mixed amounts and unsupported expressions stay in the source.
const digits: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const plural = new Intl.PluralRules("uk");
const units = {
  g: ["g", "г"], kg: ["kg", "кг"], ml: ["ml", "мл"], l: ["L", "л"],
  斤: ["jin", "цзінь"], 个: ["pc", "шт."], 只: ["pc", "шт."], 枚: ["pc", "шт."],
  把: ["handful", "жменя", "жмені", "жмень"],
  瓣: ["clove", "зубчик", "зубчики", "зубчиків"],
  头: ["bulb", "головка", "головки", "головок"],
  根: ["stalk", "стебло", "стебла", "стебел"],
  段: ["section", "відрізок", "відрізки", "відрізків"],
  片: ["slice", "скибочка", "скибочки", "скибочок"],
  块: ["piece", "шматок", "шматки", "шматків"],
  勺: ["spoonful", "ложка", "ложки", "ложок"],
} as const;
const metric = new Map([["克", "g"], ["公斤", "kg"], ["千克", "kg"], ["毫升", "ml"], ["升", "l"]]);
const word = String.raw`(?:\d{1,6}(?:\.\d{1,4})?|[一二三四五六七八九]?十[一二三四五六七八九]?|[半一二两三四五六七八九])`;
const measure = '(' + word + ')\\s*(' + [...metric.keys(), ...Object.keys(units)].join("|") + ')';
const before = new RegExp("^(" + measure + ")\\s*(.+)$", "iu");
const after = new RegExp("^(.+?)\\s*(" + measure + ")$", "iu");

function translateAmount(zh: string, count: string, measure: string, ingredient: string): I18nString {
  const unit = (metric.get(measure) ?? measure.toLowerCase()) as keyof typeof units;
  const label = unit === "根" && !/(?:葱|蒜薹|蒜苔|芹菜)$/u.test(ingredient) ? units.个 : units[unit];
  if (count === "一" && unit === "把") return { zh, en: "a handful", uk: "жменя" };
  const [tens, ones] = count.split("十");
  const n = ones !== undefined
    ? String((digits[tens!] ?? 1) * 10 + (digits[ones] ?? 0))
    : count === "半" ? "½" : String(digits[count] ?? count);
  const value = n === "½" ? 0.5 : Number(n);
  const form = plural.select(value);
  if (unit === "片" && ingredient.endsWith("叶")) {
    const uk = form === "one" ? "листок" : form === "many" ? "листків" : "листки";
    return { zh, en: n + (value === 1 ? " leaf" : " leaves"), uk: n.replace(".", ",") + " " + uk };
  }
  const [en, uk] = label.length === 2
    ? [label[0] === "pc" && value > 1 ? "pcs" : label[0], label[1]]
    : [label[0] + (value === 1 ? "" : "s"), label[form === "one" ? 1 : form === "many" ? 3 : 2]];
  return { zh, en: n + " " + en, uk: n.replace(".", ",") + " " + uk };
}

// Only accept complete, single measures. In particular, a head is not a clove, and
// Ukrainian nouns following a count or unit are often in the genitive case.
const counts = new Map<string,string>([
  ["a","一"],["an","一"],["one","一"],["один","一"],["одна","一"],["одне","一"],
  ["two","两"],["два","两"],["дві","两"],["three","三"],["три","三"],["four","四"],["чотири","四"],
  ["five","五"],["п'ять","五"],["six","六"],["шість","六"],["seven","七"],["сім","七"],
  ["eight","八"],["вісім","八"],["nine","九"],["дев'ять","九"],["ten","十"],["десять","十"],
]);
const countWord = "(?:" + [...counts.keys()].join("|") + "|\\d{1,6}(?:[.,]\\d{1,3})?)";
const translatedUnits = [
  ["把","handfuls?","жмен(?:я|і|ь)"], ["瓣","cloves?","зубчик(?:и|ів)?"],
  ["头","(?:heads?|bulbs?)","голов(?:ка|ки|ок)"], ["根","stalks?","стеб(?:ло|ла|ел)"],
  ["片","slices?","скибоч(?:ка|ки|ок)"], ["块","pieces?","шмат(?:ок|ки|ків)"],
  ["勺","spoonfuls?","лож(?:ка|ки|ок)"], ["克","g(?:rams?)?","г(?:рам(?:и|ів)?)?"],
  ["千克","kg|kilograms?","кг|кілограм(?:и|ів)?"], ["毫升","ml","мл"], ["升","l","л"],
] as const;
const translatedMeasure = "(?:" + translatedUnits.flatMap(([,en,uk])=>[en,uk]).join("|") + ")";
const translatedBefore = new RegExp("^("+countWord+")\\s+("+translatedMeasure+")\\s+(?:of )?(.+)$","u");
const translatedAfter = new RegExp("^(.+?)\\s+("+countWord+")\\s+("+translatedMeasure+")$","u");
const garlicCount = new RegExp("^("+countWord+") garlic (cloves?|bulbs?|heads?)$","u");
const onionCount = new RegExp("^("+countWord+") (?:onions?|цибулин(?:а|и|у)?)$","u");
const measuresByWord = translatedUnits.map(([key,en,uk])=>[key,new RegExp("^(?:"+en+"|"+uk+")$","u")] as const);
const countedNames = new Map([
  ["garlic","大蒜"],["часник","大蒜"],["часнику","大蒜"],["ginger","生姜"],["імбиру","生姜"],
  ["scallions","葱"],["scallion","葱"],["green onions","葱"],["зеленої цибулі","葱"],
  ["ріпчастої цибулі","洋葱"],["цибулини","洋葱"],["цибулин","洋葱"],
]);
function translatedAmount(name:string) {
  const text=name.toLowerCase().replace(/[’ʼ]/gu,"'").replace(/\s+/gu," ");
  if(/^(?:half an onion|пів ?цибулини|половина цибулини)$/u.test(text)){
    return {ingredient:"洋葱",amount:{zh:"半个",en:"half",uk:"половина"}};
  }
  const make=(number:string,unit:string,food:string)=>{
    if(/^[1-9]\d{0,2},\d{3}$/.test(number)&&!/\p{Script=Cyrillic}/u.test(text))return;
    const ingredient=countedNames.get(food)??food;
    if((unit==="瓣"||unit==="头")&&ingredient!=="大蒜")return;
    const count=counts.get(number)??number.replace(",",".");
    return {ingredient,amount:translateAmount(count+unit,count,unit,ingredient)};
  };
  const onion=onionCount.exec(text);
  if(onion)return make(onion[1]!,"个","洋葱");
  const garlic=garlicCount.exec(text);
  if(garlic)return make(garlic[1]!,garlic[2]!.startsWith("clove")?"瓣":"头","大蒜");
  const handful=/^жменя (.+)$/u.exec(text);
  if(handful)return make("一","把",handful[1]!);
  const pre=translatedBefore.exec(text),post=pre?null:translatedAfter.exec(text);
  if(!pre&&!post)return;
  const literal=pre?pre[2]!:post![3]!;
  const unit=measuresByWord.find(([,pattern])=>pattern.test(literal))?.[0];
  if(unit)return make(pre?pre[1]!:post![2]!,unit,pre?pre[3]!:post![1]!);
}

export function splitKitchenAmount(name: string): { ingredient: string; amount: I18nString } | undefined {
  if(!/\p{Script=Han}/u.test(name)) {
    const parsed=translatedAmount(name);
    if(parsed)return parsed;
  }
  const pre = before.exec(name);
  if (pre) return { ingredient: pre[4]!, amount: translateAmount(pre[1]!, pre[2]!, pre[3]!, pre[4]!) };
  const post = after.exec(name);
  if (post) return { ingredient: post[1]!, amount: translateAmount(post[2]!, post[3]!, post[4]!, post[1]!) };
  return undefined;
}
