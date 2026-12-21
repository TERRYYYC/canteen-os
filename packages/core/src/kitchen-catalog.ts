import type { I18nString } from "./types.js";
import {
  kitchenGroupById, kitchenGroups, kitchenSubcategories, kitchenSubcategoryById,
  type GroupId, type KitchenGroup, type KitchenOwner, type KitchenSubcategory, type SubcategoryId,
} from "./kitchen-catalog-directory.js";
import { splitKitchenAmount } from "./kitchen-catalog-amount.js";
import { kitchenTerms } from "./kitchen-catalog-terms.js";

export {
  kitchenGroupById, kitchenGroups, kitchenSubcategories, kitchenSubcategoryById,
  type KitchenGroup, type KitchenOwner, type KitchenSubcategory,
};

/** Display hints only. No stable ingredient identity, purchase quantity or work order is created here. */
export interface KitchenClassification {
  original: I18nString;
  name: I18nString;
  /** The exact catalog entry, absent on a shared group hint or an ambiguous original. */
  term?: string;
  group?: KitchenGroup;
  subcategory?: KitchenSubcategory;
  defaultOwner: KitchenOwner;
  /** A literal inside a label, never Quantity or a serving multiplier. */
  amount?: I18nString;
  /** The form explicitly named in the label, not an instruction to start cutting. */
  prep?: I18nString;
  question?: Required<I18nString>;
}

type IdentityState = "bound" | "proposed" | "undetermined";

type Label = Required<I18nString>;
const label = (zh: string, en: string, uk: string): Label => ({ zh, en, uk });

const questions = {
  identify: label("请主厨确认食材、规格和处理方法。", "Ask the chef which ingredient and preparation to use.", "Уточніть у шеф-кухаря, який продукт узяти та як його підготувати."),
  ribs: label("请确认是哪种肉的排骨。", "Which animal are the ribs from?", "Уточніть, з якого м’яса реберця."),
  parts: label("用哪个部位？是否带皮带骨？何时切？", "Which cut? Keep the skin and bones? When should it be cut?", "Який відруб? Залишити шкіру й кістки? Коли нарізати?"),
  sheep: label("请确认羊种、部位和皮骨。整片入锅的肉不要提前切。", "Check the species, cut, skin and bones. Do not cut meat meant to be cooked whole.", "Уточніть вид м’яса, відруб, наявність шкіри та кісток. Не нарізайте м’ясо, яке готують цілим шматком."),
  bird: label("整只还是某个部位？是否带骨？", "Whole bird or which part? Bone-in or boneless?", "Ціла тушка чи окрема частина? З кістками чи без?"),
  mushroom: label("用鲜菇还是干菇？需要泡发吗？", "Fresh or dried mushrooms? Should they be soaked?", "Гриби свіжі чи сушені? Чи треба їх замочити?"),
  dry: label("是否要泡发？按干重还是泡发重？", "Soak first? Is the weight before or after soaking?", "Чи треба замочувати? Маса до чи після замочування?"),
  pepper: label("请确认品种、鲜干和用途。", "Which pepper, fresh or dried, and for what use?", "Який перець узяти, свіжий чи сушений, і для чого?"),
  garlic: label("请确认是蒜瓣、蒜苗还是蒜薹，以及如何使用。", "Check whether to use garlic cloves, shoots or scapes, and how.", "Уточніть, що взяти й як використати — зубчики, пагони чи стрілки часнику."),
  paste: label("用鲜蒜现做还是成品蒜泥？", "Use fresh garlic or prepared garlic paste?", "Використати свіжий часник чи готову часникову пасту?"),
  onion: label("用哪一种葱、哪个部位？", "Which type of onion and which part?", "Який вид цибулі та яку частину взяти?"),
  liquid: label("请确认液体的种类和用途。", "Which liquid should be used and for what?", "Яку рідину взяти й для чого?"),
  powder: label("用的是粉、淀粉还是粉条？", "Is this flour, starch or noodles?", "Це борошно, крохмаль чи локшина?"),
  kind: label("请确认具体品种和规格。", "Confirm the exact variety and form.", "Уточніть різновид і форму продукту."),
  choose: label("请主厨选定一种，不要重复备料。", "Ask the chef to choose one alternative.", "Попросіть шеф-кухаря обрати один із варіантів."),
  split: label("请主厨分开确认每种食材的用量。", "Check the amount of each ingredient separately.", "Уточніть кількість кожного продукту окремо."),
};
type Question = keyof typeof questions;

const subQuestions: Partial<Record<SubcategoryId, Question>> = {
  "lamb-ribs": "sheep", "lamb-breast": "sheep", "pork-ribs": "parts", "beef-ribs": "parts",
  "whole-poultry": "bird", "garlic-shoots": "garlic", peppers: "pepper",
  mushrooms: "mushroom", "dried-mushrooms": "dry", "dried-seafood": "dry", "soy-products": "dry",
};

const ingredientQuestions = new Map<string, Question>([
  ["梅花肉", "parts"], ["葱", "onion"], ["蒜泥", "paste"], ["川椒", "kind"], ["酱油", "kind"],
  ["牛油", "liquid"], ["香油", "liquid"], ["老油", "liquid"], ["皮冻", "kind"], ["豆面", "powder"], ["粉条", "kind"],
]);

const folded = (s = "") => s.trim().toLowerCase().replace(/[’ʼ]/gu, "'").replace(/\s+/gu, " ");
type Term = { id: SubcategoryId; name: Label };
const foods = new Map<string, Term>();
for (const id of Object.keys(kitchenTerms) as SubcategoryId[]) {
  for (const [zh, en, uk, ...aliases] of kitchenTerms[id]) {
    const item = { id, name: label(zh, en, uk) };
    for (const spelling of [zh, en, uk, ...aliases]) {
      foods.set(folded(spelling), item);
    }
  }
}

// Forms are part of these exact names only. A suffix in an arbitrary product name
// (e.g. a jar of garlic paste) never licenses guessing at its ingredients.
const forms = {
  片: label("切片", "Slice", "Нарізати скибочками"),
  丝: label("切丝", "Cut into strips", "Нарізати соломкою"),
  末: label("切末", "Mince", "Дрібно посікти"),
  泥: label("捣泥", "Crush to a paste", "Розтерти на пасту"),
  丁: label("切丁", "Dice", "Нарізати кубиками"),
  碎: label("切碎", "Chop finely", "Дрібно нарізати"),
  段: label("切段", "Cut into sections", "Нарізати відрізками"),
};
function lookup(value: string): { term: Term; prep?: Label } | undefined {
  const exact = foods.get(folded(value));
  if (exact) return { term: exact };
  // A flower shiitake is a shiitake. This parenthesis identifies it, without a second ingredient.
  if (/^花菇[（(](?:(?:操作段|原片)?称|又称)香菇[）)]$/u.test(value)) return {term: foods.get("花菇")!};
  const foodForm = /^(蒜|生蒜|大蒜|生姜|姜|葱白|小葱|大葱|香葱|葱|洋葱|胡萝卜|土豆|藕|莲藕|黄瓜|辣椒)(片|丝|末|泥|丁|碎|段|花|米|蓉)$/u.exec(value);
  if (!foodForm) return undefined;
  const [, base, suffix] = foodForm;
  if (suffix === "花" && !base!.endsWith("葱")) return undefined;
  if (/^[米泥蓉]$/u.test(suffix!) && !["姜", "蒜", "大蒜", "生姜"].includes(base!)) return undefined;
  const key = suffix === "花" ? "碎" : suffix === "米" || suffix === "蓉" ? "末" : suffix as keyof typeof forms;
  const term = foods.get(base === "生蒜" ? "蒜" : base!);
  return term && { term, prep: forms[key] };
}

type PendingHint = { category?: SubcategoryId; group?: GroupId; reason: Question };
const plainRibs = /^(?:排骨|ribs|реберця)$/iu;
const sheepNames = new Set(["羊", "羊肉", "lamb", "mutton", "баранина", "баранятина"]);

// Only use this stem for pending meat hints and search, never for an exact term or prep instruction.
function meatStem(value: string): string {
  return value.replace(/(?:[（(][^()（）]+[）)]\s*)+$/u, "").trim();
}

function isPendingMeat(hint: PendingHint): boolean {
  return hint.group === "meat" || !!hint.category?.startsWith("lamb-");
}

function listedNames(stem: string) {
  const alternatives = stem.split(/\s*(?:或|\/|／)\s*/u);
  if (alternatives.length > 1) return { parts: alternatives, reason: "choose" as const };
  return { parts: stem.replace(/^(?:蘸料|炒菜)用/u, "").split(/和|、|及/u), reason: "split" as const };
}

function commonTag(parts: string[], reason: Question): PendingHint {
  const tags = parts.map(s => lookup(s.trim())?.term.id);
  if (tags.some(id => !id)) return { reason };
  if (new Set(tags).size === 1) return { category: tags[0], reason };
  const groups = tags.map(id => kitchenSubcategoryById(id!)!.groupId as GroupId);
  if (new Set(groups).size !== 1) return { reason };
  return { group: groups[0], reason: tags.every(id => id!.startsWith("lamb-")) ? "sheep" : reason };
}

// A qualified or compound name remains intact. At most suggest a shared tag.
// Never discard a parenthetical qualifier to turn a conflict into a known item.
function pendingHint(value: string): PendingHint {
  const note = /^([^（(]+)[（(]([^()（）]+)[）)]$/u.exec(value);
  const stem = note?.[1]?.trim() ?? value;
  const comment = note?.[2] ?? "";
  const meat = note ? stem : meatStem(value);
  if (plainRibs.test(meat)) return { group: "meat", reason: "ribs" };
  if (meat !== value && (meat === "羊肉" || lookup(meat)?.term.id.startsWith("lamb-"))) {
    return { group: "meat", reason: "sheep" };
  }
  if (meat !== stem) {
    const { parts, reason } = listedNames(meat);
    if (parts.length > 1) {
      const hint = commonTag(parts, reason);
      if (isPendingMeat(hint)) return hint;
    }
  }
  if (/^(?:炒料|煮料|调料|调汤用|可选)$/u.test(comment)) {
    const tagged = lookup(stem);
    if (tagged) return { category: tagged.term.id, reason: "kind" };
  }
  if (stem === "花椒" && /称[\p{Script=Han}]{0,4}花椒$/u.test(comment)) return { category: "pepper", reason: "kind" };
  if (!comment && /^[\p{Script=Han}/／]{1,16}用食用油$/u.test(stem)) return { category: "cooking-oil", reason: "liquid" };
  if (/^(?:羊肉|羊腩|羊排|羊腿|羊肩|羊前腿|羊后腿)$/u.test(stem)) return { group: "meat", reason: "sheep" };
  if (/^(?:仔鸡|清远鸡|鸡|鸡块|鸡肉|鸭肉|鸭块|鸭)$/u.test(stem)) return { group: "poultry", reason: "bird" };
  if (/^(?:蒜|大蒜|蒜瓣)$/u.test(stem) && /蒜苗|青蒜|蒜薹/u.test(comment)) return { reason: "garlic" };
  if (/^(?:花菇|香菇|木耳)$/u.test(stem)) return { category: "mushrooms", reason: "mushroom" };
  if (/^(?:干红薯粉|豆面|米粉)$/u.test(stem)) return { group: "grains", reason: "powder" };
  if (/^(?:油|食用油|汤液|汤汁|面汤|.{1,12}用油脂?|.{1,12}用食用油|.{1,12}用汤汁|.{1,12}汤液|用水|初始食用油|.{1,12}用水[/／]液体)$/u.test(stem)) {
    return { group: "liquids", reason: "liquid" };
  }
  if (/^牛后腿肉?或里脊$/u.test(stem)) return { category: "beef", reason: "parts" };
  if (/^肥瘦相间的猪肉$/u.test(stem)) return { category: "pork", reason: "parts" };
  if (/^绿色叶菜$/u.test(stem)) return { category: "greens", reason: "kind" };
  if (/^青红(?:辣)?椒丁?$/u.test(stem)) return { group: "vegetables", reason: "pepper" };
  if (/^沙葱[/／]细叶葱类$/u.test(stem)) return { category: "scallion", reason: "onion" };
  if (/^(?:酱油|生抽|老抽)$/u.test(stem)) return { category: "soy-sauce", reason: "kind" };
  if (/^(?:焯水用酒|酒)$/u.test(stem)) return { category: "wine", reason: "kind" };
  if (/^(?:.{0,8}液体调料|调味汁)$/u.test(stem)) return { group: "sauces", reason: "kind" };
  if (/^(?:十三香|五香粉)$/u.test(stem)) return { category: "spice-blends", reason: "choose" };
  if (stem === "黑白胡椒粉") return { category: "ground-spices", reason: "split" };
  if (stem === "粉面子") return { category: "starch", reason: "kind" };
  if (/^(?:圆粒香料|混合香料|荜拨)$/u.test(stem)) return { group: "spices", reason: "kind" };
  if (/^(?:盐水面团|面团)或.{1,8}面$/u.test(stem)) return { group: "grains", reason: "choose" };
  const { parts, reason } = listedNames(stem);
  if (reason === "choose" && parts.every(p => ["水", "开水", "面汤", "高汤"].includes(p))) {
    return { group: "liquids", reason };
  }
  if (parts.length > 1) return commonTag(parts, reason);
  return { reason: "identify" };
}

function pending(original: I18nString, hint: PendingHint): KitchenClassification {
  const subcategory = hint.category && kitchenSubcategoryById(hint.category);
  const groupId = subcategory?.groupId ?? hint.group;
  const name = hint.reason === "ribs" && plainRibs.test(primaryName(original))
    ? label(original.zh || "排骨", original.en || "Ribs (confirm the type of meat)", original.uk || "Реберця (уточнити вид м’яса)")
    : original;
  return {
    original, name, group: groupId ? kitchenGroupById(groupId) : undefined, subcategory,
    defaultOwner: "ask", question: questions[hint.reason],
  };
}

function asName(input: string | I18nString): I18nString {
  if (typeof input !== "string") return { ...input };
  if (/\p{Script=Han}/u.test(input)) return { zh: input };
  if (/\p{Script=Cyrillic}/u.test(input)) return { uk: input };
  return { en: input };
}

function primaryName(name: I18nString): string {
  return name.zh?.trim() || name.en?.trim() || name.uk?.trim() || "";
}

/** Give the fixed standard label for a bound row; otherwise give the recipe's own label.
 * The optional state prevents promoting uncertain suggestions to actionable defaults. */
export function classifyKitchenIngredient(input: string | I18nString, state?: IdentityState): KitchenClassification {
  const original = asName(input);
  const source = primaryName(original);
  if (!source || source.length > 128) return pending(original, { reason: "identify" });
  if (sheepNames.has(folded(source))) return pending(original, { group: "meat", reason: "sheep" });
  if ((state === "undetermined" && source === "食用油") || (state !== "bound" && source === "豆面")) {
    return pending(original, pendingHint(source));
  }

  const known = lookup(source);
  const split = known ? undefined : splitKitchenAmount(source);
  const termText = split?.ingredient ?? source;
  const found = known ?? (split && lookup(termText));
  if (split && !found) {
    const hint = pendingHint(termText);
    if (isPendingMeat(hint)) {
      return { ...pending(asName(termText), hint), original, amount: split.amount };
    }
  }
  if (!found) return pending(original, pendingHint(source));

  const { term, prep } = found;
  const subcategory = kitchenSubcategoryById(term.id)!;
  const group = kitchenGroupById(subcategory.groupId);
  const defaultOwner = state === "undetermined" ? "ask" : subcategory.defaultOwner;
  const reason = ingredientQuestions.get(termText) ?? ingredientQuestions.get(term.name.zh) ?? subQuestions[term.id]
    ?? (defaultOwner === "ask" ? "identify" : undefined);

  // Keep nonempty authored translations when they describe the same whole label.
  // When a label itself contains amounts or form, its translations belong to the
  // original field; don't duplicate them in the new, separate name field.
  const name = { ...term.name };
  if (!split && !prep) {
    if (original.en?.trim()) name.en = original.en;
    if (original.uk?.trim()) name.uk = original.uk;
  }
  return {
    original, name, group, subcategory, defaultOwner, term: term.name.zh,
    amount: split?.amount, prep, question: reason && questions[reason],
  };
}

const familyTerms = new Map<string, SubcategoryId>([
  ["葱", "scallion"], ["生姜", "ginger"], ["大蒜", "garlic"], ["洋葱", "onion"], ["酱油", "soy-sauce"],
]);

// One-way search only. The glossary resolves every language to these distinct names.
const broaderSearchName = new Map([
  ["羊前腿肉", "羊前腿"], ["羊后腿肉", "羊后腿"],
  ["带皮带骨羊排", "羊排"], ["整扇羊排", "羊排"],
  ["海天金标生抽", "生抽"], ["鸡饭老抽", "老抽"],
]);

function matchesNamedTerm(name: string | undefined, query: Term): boolean {
  return name !== undefined && (name === query.name.zh || broaderSearchName.get(name) === query.name.zh);
}

// Listed alternatives are searchable. A parenthetical example cannot supply the animal or cut.
function namedCuts(name: I18nString): string[] {
  return listedNames(meatStem(primaryName(name))).parts.map(folded);
}

/** Whole terms use catalog matching even when a displayed translation says otherwise. */
export function isKitchenCatalogQuery(query: string): boolean {
  const q = folded(query);
  return foods.has(q) || sheepNames.has(q);
}

export function matchesKitchenIngredient(result: KitchenClassification, query: string): boolean {
  const q = folded(query);
  if (!q) return true;
  const id = result.subcategory?.id;
  if (sheepNames.has(q)) {
    return !!id?.startsWith("lamb-")
      || (result.group?.id === "meat" && namedCuts(result.name).some(cut =>
        sheepNames.has(cut) || foods.get(cut)?.id.startsWith("lamb-")));
  }
  for (const tag of [result.group, result.subcategory]) {
    if (tag && Object.values(tag.name).some(t => folded(t) === q)) return true;
  }
  const term = foods.get(q);
  if (term) {
    if (result.group?.id === "meat" && term.id.startsWith("lamb-")) {
      if (term.name.zh === result.subcategory?.name.zh) return true;
      if (!result.term) return namedCuts(result.name).some(cut => matchesNamedTerm(foods.get(cut)?.name.zh, term));
    }
    if (term.name.zh === "豆瓣酱") return id === "bean-paste" && !!result.name.zh?.endsWith("豆瓣酱");
    const family = familyTerms.get(term.name.zh);
    if (family) return id === family;
    if (result.term) return matchesNamedTerm(result.term, term);
    return folded(primaryName(result.original)) === q;
  }
  return [...Object.values(result.name), ...Object.values(result.original)].some(t => folded(t).includes(q));
}
