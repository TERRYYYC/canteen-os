import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { kitchenCandidate } from "../dist/prep-assignments.js";
import {
  classifyKitchenIngredient as classify, isKitchenCatalogQuery, kitchenGroups, kitchenSubcategories,
  kitchenSubcategoryById, matchesKitchenIngredient as matches,
} from "../dist/kitchen-catalog.js";

const sub = input => classify(input).subcategory?.name.zh;
const find = (foods, query) => foods.filter(food => matches(classify(food), query));

test("the kitchen directory exposes each proposed group, subcategory, localized label and default exactly once", () => {
  const doc = readFileSync(new URL("../../../docs/design/ingredient-catalog/kitchen-subcategories.md", import.meta.url), "utf8");
  const actual = kitchenGroups.map(group => [
    [group.name.zh, group.name.en, group.name.uk],
    kitchenSubcategories.filter(x => x.groupId === group.id)
      .map(x => [x.name.zh, x.name.en, x.name.uk, x.defaultOwner]),
  ]);
  const proposed = [];
  for (const line of doc.split("## 目录\n")[1].split("## 备菜示例\n")[0].split("\n")) {
    if (/^### \d+\. /u.test(line)) proposed.push([line.replace(/^### \d+\. /u, "").split(" · "), []]);
    if (/^\| /u.test(line) && !line.startsWith("| 子类 ")) {
      const [zh, en, uk, , role] = line.slice(2, -2).split(" | ");
      proposed.at(-1)[1].push([zh, en, uk, ({ "主厨": "chef", "帮厨": "helper", "先确认": "ask" })[role]]);
    }
  }
  assert.equal(kitchenGroups.length, 13);
  assert.equal(kitchenSubcategories.length, 80);
  assert.deepEqual(actual, proposed);
  assert.equal(new Set(kitchenGroups.map(g => g.id)).size, 13);
  for (const sub of kitchenSubcategories) assert.equal(kitchenSubcategoryById(sub.id), sub);
  assert.equal(kitchenSubcategoryById("__proto__"), undefined);
});

test("move explicit original amounts after the food; never calculate meal or purchase quantities", () => {
  const garlic = { zh: "大蒜", en: "Garlic", uk: "Часник" };
  const handful = classify("一把蒜");
  assert.deepEqual(handful.name, garlic);
  assert.deepEqual(handful.amount, { zh: "一把", en: "a handful", uk: "жменя" });
  assert.deepEqual(handful.original, { zh: "一把蒜" });
  for (const [name, literal, en, uk] of [
    ["两瓣大蒜", "两瓣", "2 cloves", "2 зубчики"],
    ["蒜 20 克", "20 克", "20 g", "20 г"],
    ["一头蒜", "一头", "1 bulb", "1 головка"],
    ["蒜末 25g", "25g", "25 g", "25 г"],
  ]) {
    const row = classify(name);
    assert.deepEqual(row.name, garlic);
    assert.deepEqual(row.amount, { zh: literal, en, uk });
    assert.equal(row.defaultOwner, "chef");
    assert.equal(row.original.zh, name);
    assert.equal(row.qty, undefined);
  }
  assert.equal(classify("半个洋葱").amount.zh, "半个");
  assert.equal(classify("葱一把").amount.zh, "一把");
  assert.equal(classify("2 根葱").amount.zh, "2 根");
  for (const name of ["五花肉", "十三香", "三层五花肉", "八角", "一品鲜酱油", "五香粉", "一把蒜两瓣", "一把未知物"]) {
    assert.equal(classify(name).amount, undefined, name);
  }
});

test("standalone English and Ukrainian amounts separate from the noun and can be found in all three languages",()=>{
  for(const [raw,amount] of [
    ["A handful of garlic","a handful"], ["жменя часнику","a handful"],
    ["Two cloves of garlic","2 cloves"], ["2 garlic cloves","2 cloves"], ["Garlic 2 cloves","2 cloves"],
    ["два зубчики часнику","2 cloves"], ["часник 2 зубчики","2 cloves"],
    ["one head of garlic","1 bulb"], ["одна головка часнику","1 bulb"],
    ["20 г часнику","20 g"], ["Часник 20 г","20 g"], ["garlic 20 g","20 g"],
  ]){
    const row=classify(raw);
    assert.equal(row.name.zh,"大蒜",raw);
    assert.equal(row.amount?.en,amount,raw);
    assert.equal(row.defaultOwner,"chef",raw);
    for(const q of ["蒜","garlic","Часник"])assert(matches(row,q),q+" → "+raw);
    assert(Object.values(row.original).includes(raw));
  }
  for(const [input,zh] of [
    ["two stalks of scallions","葱"],["два стебла зеленої цибулі","葱"],
    ["half an onion","洋葱"],["пів цибулини","洋葱"],["2 цибулини","洋葱"],
    ["два шматки імбиру","生姜"],["two slices of ginger","生姜"],
  ]) {
    const result=classify(input);assert.equal(result.name.zh,zh,input);assert(result.amount?.uk,input);
  }
  for(const label of ["garlic or ginger, 2 cloves","2 cloves of garlic powder","2 cloves of garlic 3 g","five spice","a head of cabbage","жменя часнику або імбиру"])assert(!classify(label).amount,label);
});

test("a quantity or parenthesis does not settle an unspecified animal or disputed cut",()=>{
  for(const raw of ["两斤排骨","排骨（肉种待核）","2 kg ribs","羊前腿肉（可能改用羊排）","两斤羊肩肉（部位待核）"]) {
    const item=classify(raw,"bound");
    assert.equal(item.group?.id,"meat",raw);assert(!item.subcategory,raw);
    assert.equal(item.defaultOwner,"ask",raw);
  }
  assert.equal(classify("两斤排骨").amount?.zh,"两斤");
  assert(!classify("1,250 g garlic").amount,"an ambiguous English separator must not reduce the amount by 1000");
  assert.equal(classify("1,25 кг часнику").amount?.en,"1.25 kg");
  assert(matches(classify("两斤排骨"),"排骨"));
  assert(matches(classify("羊前腿肉（可能改用羊排）"),"羊前腿肉"));
  assert(!matches(classify("羊前腿肉（可能改用羊排）"),"羊排"));
  assert(matches(classify("两斤羊肩肉（部位待核）"),"羊肩"));
  assert(!classify("排骨酱").group || classify("排骨酱").group.id!=="meat");
});
test("forms in an alias are suggestions only; distinguish products, aromatic stems and fresh cloves", () => {
  for (const [item, base, hint] of [
    ["蒜末", "大蒜", "切末"], ["蒜泥", "大蒜", "捣泥"], ["生蒜片", "大蒜", "切片"],
    ["葱丝", "葱", "切丝"], ["葱段", "葱", "切段"], ["葱花", "葱", "切碎"],
    ["姜丝", "生姜", "切丝"], ["姜片", "生姜", "切片"],
    ["洋葱丁", "洋葱", "切丁"], ["洋葱丝", "洋葱", "切丝"],
  ]) {
    const row = classify(item);
    assert.equal(row.name.zh, base);
    assert.equal(row.prep.zh, hint);
    assert.ok(row.prep.en && row.prep.uk);
    assert.equal(row.original.zh, item);
  }
  assert.equal(classify("葱白").name.zh, "葱白");
  assert.equal(classify("葱白").prep, undefined);
  assert.equal(sub("蒜粉"), "单味香料粉与碎粒");
  assert.notEqual(sub("成品蒜泥"), sub("蒜"));
  assert.equal(sub("蒜苔"), "蒜薹");
  assert.equal(sub("大蒜叶"), "青蒜与蒜黄");
  assert.equal(classify("蒜苗").defaultOwner, "ask");
  assert.equal(classify("蒜薹").defaultOwner, "helper");
  assert.equal(classify("洋葱").defaultOwner, "helper");
  assert.equal(classify("蒜泥").defaultOwner, "chef");
});

test("default owners never depend on main vs seasoning or alter ingredient identities", () => {
  for (const name of ["大蒜", "蒜", "葱", "生姜", "酱油", "生抽", "老抽", "豆瓣酱", "郫县豆瓣酱", "香油", "鸡粉", "胡椒", "盐"]) {
    const result = classify(name);
    assert.equal(result.defaultOwner, "chef", name);
    for (const field of ["canonicalIngredientId", "ingredientRef", "ingredientId", "quantity", "qtySource", "role"]) {
      assert.ok(!(field in result));
    }
  }
  assert.equal(sub("番茄"), sub("西红柿"));
  assert.notEqual(sub("番茄酱"), sub("番茄"));
  assert.notEqual(sub("洋葱粉"), sub("洋葱"));
  assert.equal(sub("生抽"), sub("老抽"));
  assert.notEqual(classify("生抽").name.en, classify("老抽").name.en);
  assert.notEqual(sub("生抽"), sub("豆瓣酱"));
  assert.equal(sub("羊排"), "羊排");
  assert.equal(sub("羊腩"), "羊腩");
  assert.equal(sub("羊后腿肉"), "羊腿");
  assert.notEqual(classify("羊后腿").name.uk, classify("羊前腿").name.uk);
  assert.equal(sub("羊肩"), "羊肩");
  assert.equal(classify("羊排").defaultOwner, "ask");
});

test("conflicts and uncertain forms stay with the chef until resolved, including a compound or alternative", () => {
  for (const name of ["羊肉", "羊腩或羊排", "羊腩（示例用整扇羊排）", "羊肩/羊前腿", "盐和糖", "蒜（疑似青蒜）", "疑似洋葱丁", "手边剩料", "未知鸡腿酱", "猪肉/豆腐"]) {
    const item = classify(name);
    assert.equal(item.defaultOwner, "ask", name);
    assert.equal(item.subcategory, undefined, name);
    assert.ok(item.question?.zh && item.question.en && item.question.uk, name);
    assert.equal(item.original.zh, name);
    assert.equal(item.name.zh, name);
  }
  assert.equal(classify("羊腩（示例用整扇羊排）").group.name.zh, "畜肉");
  assert.equal(classify("鸡肉").group.name.zh, "禽肉与蛋");
  assert.equal(classify("鸡肉").subcategory, undefined);
  assert.equal(classify("牛肉", "undetermined").defaultOwner, "ask");
  assert.equal(sub("干香菇"), "干菌菇");
  assert.equal(sub("鲜香菇"), "鲜菇");
  assert.match(classify("花菇").question.zh, /鲜.*干|干.*鲜/);
  assert.match(classify("羊肉").question.zh, /部位/);
  assert.equal(classify("油", "undetermined").group.name.zh, "油脂与汤水");
});

test("look up labels and aliases in all languages without swallowing a different species, product or part", () => {
  const lamb = ["羊排", "羊腩", "羊腿", "羊后腿肉", "羊肩", "羊肉", "羊肩/羊前腿"];
  const all = [...lamb, "羊肚菌", "羊油", "猪排骨", "番茄", "西红柿", "番茄酱", "葱花", "洋葱", "红葱头", "葱白", "蒜末", "蒜苗", "蒜粉", "蒜薹"];
  for (const q of ["羊肉", "lamb", "MUTTON", "баранина"]) assert.deepEqual(find(all, q), lamb);
  assert.deepEqual(find(all, "蒜"), ["蒜末"]);
  assert.deepEqual(find(all, "garlic"), ["蒜末"]);
  assert.deepEqual(find(all, "ЧАСНИК"), ["蒜末"]);
  assert.deepEqual(find(all, "葱"), ["葱花", "葱白"]);
  assert.deepEqual(find(all, "oNioN"), ["洋葱"]);
  assert.deepEqual(find(all, "Ріпчаста цибуля"), ["洋葱"]);
  assert.deepEqual(find(all, "tomato"), ["番茄", "西红柿"]);
  assert.equal(find(all, "   ").length, all.length);
  assert.equal(sub({ en: " Garlic " }), "蒜头与蒜瓣");
  assert.equal(sub({ uk: "Ріпчаста цибуля" }), "洋葱");
});

test("preserve input and its authored translations; a known translation cannot rescue an ambiguous source", () => {
  const custom = Object.freeze({ zh: "洋葱", en: "My onion", uk: "Цибуля з нашого городу" });
  assert.deepEqual(classify(custom).name, custom);
  const unknown = Object.freeze({ zh: "疑似蔬菜", en: "Onion" });
  assert.equal(classify(unknown).subcategory, undefined);
  assert.deepEqual(classify(unknown).name, unknown);
  assert.deepEqual(classify(unknown).original, unknown);
  const authored = Object.freeze({ zh: "一把蒜", en: "A handful of garlic" });
  assert.deepEqual(classify(authored).original, authored);
  assert.equal(classify("孜然粉").name.uk, "Мелена зіра");
  assert.equal(classify("料酒").name.en, "Cooking wine");
  assert.equal(classify("白糖").name.en, "White sugar");
});

test("keep qualifiers; an explicit use or shared type can narrow a tag without rewriting the source", () => {
  for (const [zh, subcategory] of [
    ["花椒（另称红花椒）", "胡椒与花椒"],
    ["白芝麻（炒料）", "坚果与籽仁"],
    ["绿花椒（炒料）", "胡椒与花椒"],
    ["红米辣", "调味鲜椒"],
    ["梅花肉", "猪肉"],
    ["白兰地或老黄酒", "酒类"],
    ["煎肉/炸葱用食用油", "植物油与通用食用油"],
  ]) {
    const label = Object.freeze({ zh, en: "Keep label with context" });
    const result = classify(label);
    assert.equal(result.subcategory?.name.zh, subcategory, zh);
    assert.deepEqual(result.original, label);
    assert.equal(result.name.en, label.en);
    if (zh.includes("（") || zh.includes("/")) assert.equal(result.name.zh, zh);
  }
  assert.equal(classify("花椒（也可换八角）").subcategory, undefined);
  assert.equal(classify("白兰地或老黄酒").defaultOwner, "ask");
  const pastes = ["豆瓣酱", "郫县豆瓣酱", "红油豆瓣酱"];
  for (const q of ["豆瓣酱", "doubanjiang"]) {
    assert.deepEqual(find([...pastes, "黄豆酱", "甜面酱", "酱油"], q), pastes);
  }
});

test("an unqualified flour or noodle name cannot decide whether to cook or use as a thickener", () => {
  for (const zh of ["干红薯粉", "豆面"]) {
    const result = classify(zh);
    assert.equal(result.group.name.zh, "米面与粉料");
    assert.equal(result.subcategory, undefined);
    assert.equal(result.defaultOwner, "ask");
    assert.match(result.question.zh, /淀粉/);
  }
  assert.equal(classify("川椒").name.zh, "川椒");
  assert.equal(classify("花椒").name.zh, "花椒");
});

test("do not lose the distinction between leaves and slices or invent amounts in prepared foods", () => {
  assert.equal(classify("一片柠檬叶").amount.en, "1 leaf");
  assert.equal(classify("一片姜").amount.en, "1 slice");
  assert.equal(classify("两根胡萝卜").amount.en, "2 pcs");
  assert.equal(classify("两根葱").amount.en, "2 stalks");
  assert.equal(classify("2个番茄").amount.en, "2 pcs");
  assert.equal(classify("2.5公斤土豆").amount.uk, "2,5 кг");
  assert.equal(classify("洋葱 25 克").amount.en, "25 g");
  assert.equal(classify("土豆泥").prep, undefined);
  assert.equal(classify("胡萝卜泥").prep, undefined);
});

test("partial languages cannot throw during a free text search", () => {
  assert.equal(matches(classify({ zh: "原名待定", uk: undefined }), "test"), false);
  assert.equal(matches(classify({ en: "A food", zh: undefined }), "a foo"), true);
  assert.equal(matches(classify({ zh: "蒜", en: undefined }), "nothing"), false);
});

test("a named cut remains searchable when a qualifier or alternative prevents choosing that cut", () => {
  const note = "羊腩（可能改用羊排）", options = "羊肩/羊前腿";
  const rows = [note, options, "羊腩或羊排", "羊排", "羊肉", "羊油", "羊肚菌"];
  for (const q of ["羊腩", "Lamb or mutton breast (confirm cut)", "Бараняча грудинка (уточнити відруб)"]) {
    assert.deepEqual(find(rows, q), [note, "羊腩或羊排"]);
  }
  assert.deepEqual(find(rows, "羊排"), ["羊腩或羊排", "羊排"], "a comment alone is not a named cut");
  assert.deepEqual(find(rows, "羊肩"), [options]);
  assert.deepEqual(find(rows, "羊前腿"), [options]);
  for (const row of [note, options, "羊腩或羊排"]) {
    assert.equal(classify(row).subcategory, undefined);
    assert.equal(classify(row).defaultOwner, "ask");
  }
});

test("foreleg and hind leg searches include only meat from the named side, including pending alternatives", () => {
  const front = ["羊前腿", "羊前腿肉", "羊肩/羊前腿", "两斤羊前腿肉（示范羊排）"];
  const hind = ["羊后腿", "羊肉后腿肉", "羊后腿肉", "羊肩或羊后腿肉"];
  const rows = [...front, ...hind, "羊肩", "羊腿", "羊腿肉", "羊肉", "羊排（可改羊前腿肉）"];
  for (const q of ["羊前腿", "Foreleg of lamb or mutton", "Передня бараняча нога"]) {
    assert.deepEqual(find(rows, q), front, q);
  }
  for (const q of ["羊后腿", "Hind leg of lamb or mutton", "Задня бараняча нога"]) {
    assert.deepEqual(find(rows, q), hind, q);
  }
  assert.deepEqual(find(rows, "羊前腿肉"), ["羊前腿肉", "两斤羊前腿肉（示范羊排）"]);
  assert.deepEqual(find(rows, "М’ясо задньої баранячої ноги"), ["羊肉后腿肉", "羊后腿肉", "羊肩或羊后腿肉"]);
  for (const q of ["羊腿", "Leg of lamb or mutton", "Бараняча нога"]) {
    assert.deepEqual(find(rows, q), ["羊前腿", "羊前腿肉", "羊后腿", "羊肉后腿肉", "羊后腿肉", "羊腿", "羊腿肉"], q);
  }
  const either = classify("羊前腿肉或羊后腿肉");
  for (const q of ["羊前腿", "羊后腿", "羊腿", "Leg of lamb or mutton"]) assert(matches(either, q), q);
  assert.equal(either.defaultOwner, "ask");
  assert.equal(either.term, undefined);
});

test("rib aliases find named racks and skin-on ribs but do not infer a cut from an example", () => {
  const ribs = ["羊排", "带皮带骨羊排", "整扇羊排", "整扇羊排（部位待核）", "羊肩或带皮带骨羊排"];
  const rows = [...ribs, "羊腩（示范羊排）", "羊腩（示例用整扇羊排）", "排骨", "猪排骨", "羊腿"];
  for (const q of ["羊排", "羊排骨", "lamb ribs", "Баранячі ребра"]) {
    assert.deepEqual(find(rows, q), ribs, q);
  }
  assert.deepEqual(find(rows, "整扇羊排"), ["整扇羊排", "整扇羊排（部位待核）"]);
  assert.deepEqual(find(rows, "带皮带骨羊排"), ["带皮带骨羊排", "羊肩或带皮带骨羊排"]);
  for (const raw of ["整扇羊排（部位待核）", "羊肩或带皮带骨羊排", "羊腩（示范羊排）"]) {
    const item = classify(raw);
    assert.equal(item.name.zh, raw);
    assert.equal(item.defaultOwner, "ask");
    assert.equal(item.subcategory, undefined);
  }
});

test("the animal and the cut come from the named ingredient in any language, never from an example", () => {
  const racks = ["Whole rack of lamb or mutton (check)", "Ціле каре баранини (уточнити відруб)"];
  const lamb = [...racks, "羊腩（示范羊排）", "羊肉（部位待核）"];
  const rows = [...lamb, "两斤排骨（示范羊排）", "排骨（参考羊前腿）", "排骨", "羊肚菌", "羊油"];
  for (const q of ["羊肉", "lamb", "баранина"]) assert.deepEqual(find(rows, q), lamb, q);
  assert.deepEqual(find(rows, "羊排"), racks);
  assert.deepEqual(find(rows, "羊前腿"), []);
  assert.deepEqual(find(rows, "带皮带骨羊排"), []);
});

test("combined cuts stay searchable by animal and each named part without naming the example", () => {
  const rows = ["羊腩和羊肩", "羊肩及羊排", "羊排、羊腿", "羊排和猪肉", "两斤羊肩和羊排", "羊肩和羊腿（示范羊排）", "炒菜用羊肩和猪肉"];
  for (const q of ["羊肉", "mutton", "баранина"]) assert.deepEqual(find(rows, q), rows, q);
  assert.deepEqual(find(rows, "羊排"), ["羊肩及羊排", "羊排、羊腿", "羊排和猪肉", "两斤羊肩和羊排"]);
  assert.deepEqual(find(rows, "羊腿"), ["羊排、羊腿", "羊肩和羊腿（示范羊排）"]);
  assert.deepEqual(find(rows, "羊肩"), ["羊腩和羊肩", "羊肩及羊排", "两斤羊肩和羊排", "羊肩和羊腿（示范羊排）", "炒菜用羊肩和猪肉"]);
  for (const input of rows) assert.equal(classify(input).defaultOwner, "ask", input);
});

test("one literal amount on alternative lamb cuts never resolves their identity or permits an early cut", () => {
  for (const [raw, name, amount] of [
    ["两斤羊前腿肉或羊前腿", "羊前腿肉或羊前腿", "两斤"],
    ["羊前腿肉／羊前腿 20 克", "羊前腿肉／羊前腿", "20 克"],
    ["两斤羊前腿肉或羊前腿（部位待核）（示范羊排）", "羊前腿肉或羊前腿（部位待核）（示范羊排）", "两斤"],
  ]) {
    const item = classify(raw, "bound");
    assert.equal(item.group?.id, "meat", raw);
    assert.equal(item.subcategory?.id, "lamb-leg");
    assert.equal(item.term, undefined);
    assert.equal(item.defaultOwner, "ask");
    assert.equal(item.original.zh, raw);
    assert.equal(item.name.zh, name);
    assert.equal(item.amount?.zh, amount);
    assert(matches(item, "羊前腿"));
    assert(!matches(item, "羊后腿"));
    assert(!matches(item, "羊排"));
    assert(!kitchenCandidate({ originalPreparation: { zh: "切块" } }, { name: { zh: raw } }).eligible);
  }
  for (const raw of ["两斤羊前腿肉或羊前腿 20克", "两斤三斤羊肩或羊前腿", "两斤蒜末或蒜片"]) {
    assert.equal(classify(raw).amount, undefined, raw);
  }
  assert.equal(classify("两斤排骨").name.en, "Ribs (confirm the type of meat)");
});

test("consecutive notes leave the named lamb cut pending and cannot supply a missing species", () => {
  for (const raw of ["羊肩（部位待核）（示范羊排）", "两斤羊肩（部位待核） (示范羊排)", "羊肩(示范羊排)(带骨待核)"]) {
    const item = classify(raw, "bound");
    assert.equal(item.group?.id, "meat", raw);
    assert.equal(item.subcategory, undefined);
    assert.equal(item.term, undefined);
    assert.equal(item.defaultOwner, "ask");
    assert.equal(item.original.zh, raw);
    assert.equal(item.name.zh, raw.replace(/^两斤/u, ""));
    assert.equal(item.amount?.zh, raw.startsWith("两斤") ? "两斤" : undefined);
    assert(matches(item, "lamb"));
    assert(matches(item, "羊肩"));
    assert(!matches(item, "羊排"));
    assert(!kitchenCandidate({ originalPreparation: { zh: "切块" } }, { name: { zh: raw } }).eligible);
  }
  const ribs = classify("排骨（肉种待核）（示范羊排）", "bound");
  assert.equal(ribs.group?.id, "meat");
  assert.equal(ribs.defaultOwner, "ask");
  assert(!matches(ribs, "羊肉"));
  assert(!matches(ribs, "羊排"));
  assert.equal(classify("白芝麻（另用）（炒料）").subcategory, undefined);
});

test("generic sheep names are searchable across languages without specifying a cut", () => {
  const generic = ["羊肉", "Lamb", "MUTTON", "Баранина", "баранятина"];
  for (const q of ["羊肉", "lamb", "Баранина"]) {
    assert.deepEqual(find([...generic, "羊肚菌", "羊油", "Lamb seasoning"], q), generic);
  }
  for (const raw of generic) {
    const item = classify(raw, "bound");
    assert.equal(item.defaultOwner, "ask");
    assert.equal(item.subcategory, undefined);
    assert.equal(item.term, undefined);
    assert(!matches(item, "羊肩"));
    assert(!matches(item, "羊腿"));
  }
});

test("catalog searches recognize full glossary names, aliases and sheep names, not fragments", () => {
  for (const q of ["蒜", " GArLic   bulb ", "М’ясо задньої баранячої ноги", "羊肉后腿肉", "LAMB", "баранина"]) {
    assert(isKitchenCatalogQuery(q), q);
  }
  for (const q of ["", "   ", "garli", "示范羊排", "疑似蒜瓣"]) assert(!isKitchenCatalogQuery(q), q);
});

test("a contradictory translation cannot turn a catalog term into the opposite type or cut", () => {
  for (const raw of [
    { zh: "鸡饭老抽", en: "Light soy sauce" }, { zh: "生抽", uk: "Темний соєвий соус" },
    { zh: "蒜头", uk: "Зубчики часнику" }, { zh: "蒜瓣", en: "Garlic bulb" },
    { zh: "羊前腿肉", en: "Hind leg of lamb or mutton" }, { zh: "羊肚菌", en: "Lamb" },
  ]) {
    const item = classify(raw);
    assert(matches(item, raw.zh), raw.zh);
    assert(!matches(item, raw.en ?? raw.uk), raw.zh);
    assert.deepEqual(item.original, raw);
  }
});

test("a translation cannot give an unidentified source a catalog identity in ordinary search", () => {
  for (const raw of [
    { zh: "疑似蒜瓣", en: "Garlic bulb" }, { zh: "不明蔬菜", en: "Hind leg of lamb or mutton" },
    { en: "Unknown dressing", uk: "Темний соєвий соус" },
  ]) {
    const item = classify(raw);
    assert.equal(item.term, undefined);
    assert(matches(item, raw.zh ?? raw.en));
    assert(!matches(item, raw.uk ?? raw.en));
  }
  assert(matches(classify("豆面"), "豆面"), "an exact source remains searchable while its use is pending");
});

test("light and dark soy sauce searches include their specific products in one direction only", () => {
  const light = ["生抽", "海天金标生抽"], dark = ["老抽", "鸡饭老抽"];
  const rows = [...light, ...dark, "酱油", "红烧酱油", "蒸鱼豉油", "豆瓣酱"];
  for (const q of ["生抽", "Light soy sauce", "Світлий соєвий соус"]) assert.deepEqual(find(rows, q), light, q);
  for (const q of ["老抽", "Dark soy sauce", "Темний соєвий соус"]) assert.deepEqual(find(rows, q), dark, q);
  assert.deepEqual(find(rows, "鸡饭老抽"), ["鸡饭老抽"]);
  assert.deepEqual(find(rows, "海天金标生抽"), ["海天金标生抽"]);
});

test("glossary distinguishes rock sugar and keeps the source of skin aspic and the oil type open", () => {
  for (const [zh, en, uk] of [
    ["冰糖", "Rock sugar", "Цукор у великих кристалах"],
    ["皮冻", "Skin aspic (pidong, confirm the source)", "Холодець зі шкіри (підун, уточнити походження)"],
    ["老油", "Laoyou (oil, confirm the type)", "Олія лаою (уточнити вид)"],
  ]) {
    assert.deepEqual(classify(zh).name, { zh, en, uk });
    assert.equal(classify({ zh, uk: "Ручний переклад" }).name.uk, "Ручний переклад");
  }
});

test("ribs without a stated species and uncertain cuts do not become a specific animal", () => {
  const ribs = classify("排骨");
  assert.equal(ribs.group.id, "meat");
  assert.equal(ribs.subcategory, undefined);
  assert.equal(ribs.defaultOwner, "ask");
  assert.equal(ribs.name.en, "Ribs (confirm the type of meat)");
  assert.equal(ribs.name.uk, "Реберця (уточнити вид м’яса)");
  assert.equal(classify({ zh: "排骨", en: "Kitchen ribs" }).name.en, "Kitchen ribs");
  assert(!matches(ribs, "猪排骨"));
  assert.equal(sub("猪排骨"), "猪排与猪骨");
  assert.deepEqual(find(["羊腩（切法待核）", "羊肉"], "Бараняча грудинка"), ["羊腩（切法待核）"]);
  assert.deepEqual(find(["羊腩（切法待核）", "羊肉"], "lamb breast"), ["羊腩（切法待核）"]);
});
