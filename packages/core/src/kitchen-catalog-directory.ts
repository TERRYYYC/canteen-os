import type { I18nString } from "./types.js";

type Label = Required<I18nString>;
export type KitchenOwner = "chef" | "helper" | "ask";

export interface KitchenGroup {
  readonly id: string;
  readonly name: Label;
}

export interface KitchenSubcategory extends KitchenGroup {
  readonly groupId: string;
  readonly defaultOwner: KitchenOwner;
}

// User-facing labels follow docs/design/ingredient-catalog/kitchen-subcategories.md.
// IDs are stable lookup keys for filtering, not keys for purchase aggregation.
const group = <K extends string>(id: K, zh: string, en: string, uk: string) => ({
  id, name: { zh, en, uk },
});
const groups = [
  group("meat", "畜肉", "Meat", "М’ясо"),
  group("poultry", "禽肉与蛋", "Poultry and eggs", "Птиця та яйця"),
  group("seafood", "水产", "Fish and seafood", "Риба й морепродукти"),
  group("vegetables", "蔬菜", "Vegetables", "Овочі"),
  group("fungi", "菌菇与藻类", "Mushrooms and seaweed", "Гриби й водорості"),
  group("aromatics", "葱姜蒜与香草", "Aromatics and herbs", "Ароматичні овочі й трави"),
  group("sauces", "酱料与液体调味", "Sauces and liquid seasonings", "Соуси й рідкі приправи"),
  group("spices", "基础调味与香辛料", "Basic seasonings and spices", "Основні приправи та спеції"),
  group("liquids", "油脂与汤水", "Oils, fats and liquids", "Олії, жири й рідини"),
  group("grains", "米面与粉料", "Grains, noodles and flours", "Крупи, локшина й борошно"),
  group("legumes", "豆类与豆制品", "Pulses and soy products", "Бобові та соєві продукти"),
  group("desserts", "水果、坚果与甜点", "Fruit, nuts and desserts", "Фрукти, горіхи й десерти"),
  group("prepared", "加工食品与半成品", "Prepared foods", "Готові продукти й напівфабрикати"),
] as const;
export type GroupId = typeof groups[number]["id"];

const sub = <K extends string>(
  id: K, groupId: GroupId, defaultOwner: KitchenOwner, zh: string, en: string, uk: string,
) => ({ id, groupId, defaultOwner, name: { zh, en, uk } });
const subcategories = [
  sub("pork", "meat", "helper", "猪肉", "Pork", "Свинина"),
  sub("pork-ribs", "meat", "ask", "猪排与猪骨", "Pork ribs and bones", "Свинячі ребра й кістки"),
  sub("beef", "meat", "helper", "牛肉", "Beef", "Яловичина"),
  sub("beef-ribs", "meat", "ask", "牛排骨与牛骨", "Beef ribs and bones", "Яловичі ребра й кістки"),
  sub("lamb-ribs", "meat", "ask", "羊排", "Lamb or mutton ribs", "Баранячі ребра"),
  sub("lamb-breast", "meat", "ask", "羊腩", "Lamb or mutton breast (confirm cut)", "Бараняча грудинка"),
  sub("lamb-leg", "meat", "helper", "羊腿", "Lamb or mutton legs", "Баранячі ноги"),
  sub("lamb-shoulder", "meat", "helper", "羊肩", "Lamb or mutton shoulder", "Бараняча лопатка"),
  sub("offal", "meat", "ask", "内脏与杂碎", "Offal and trimmings", "Субпродукти й обрізки"),

  sub("whole-poultry", "poultry", "ask", "整禽与半禽", "Whole and half birds", "Цілі тушки та половинки тушок птиці"),
  sub("poultry-breast", "poultry", "helper", "禽胸肉", "Poultry breast", "Грудка птиці"),
  sub("poultry-leg", "poultry", "helper", "禽腿", "Poultry legs", "Ніжки птиці"),
  sub("poultry-wing", "poultry", "helper", "禽翅", "Poultry wings", "Крила птиці"),
  sub("giblets", "poultry", "ask", "禽杂", "Poultry giblets", "Пташині потрухи"),
  sub("eggs", "poultry", "chef", "蛋类", "Eggs", "Яйця"),

  sub("fish", "seafood", "ask", "鱼类", "Fish", "Риба"),
  sub("crustaceans", "seafood", "ask", "虾蟹", "Crustaceans", "Ракоподібні"),
  sub("bivalves", "seafood", "ask", "双壳贝类", "Bivalves", "Двостулкові молюски"),
  sub("squid", "seafood", "ask", "鱿鱼与章鱼", "Squid and octopus", "Кальмари й восьминоги"),
  sub("dried-seafood", "seafood", "ask", "水产干货", "Dried seafood", "Сушені морепродукти"),

  sub("greens", "vegetables", "helper", "叶菜", "Leafy greens", "Листова зелень"),
  sub("stalks", "vegetables", "helper", "茎菜与花菜", "Stalks and flower heads", "Стебла й суцвіття"),
  sub("roots", "vegetables", "helper", "根茎与地下蔬菜", "Roots, rhizomes and tubers", "Коренеплоди, кореневища й бульби"),
  sub("gourds", "vegetables", "helper", "瓜类", "Gourds and cucumbers", "Гарбузові овочі"),
  sub("nightshades", "vegetables", "helper", "茄子与番茄", "Eggplants and tomatoes", "Баклажани й помідори"),
  sub("sweet-peppers", "vegetables", "helper", "甜椒与菜用鲜椒", "Sweet and fresh cooking peppers", "Солодкий і свіжий перець для страв"),
  sub("sprouts", "vegetables", "helper", "鲜豆与芽菜", "Fresh legumes and sprouts", "Свіжі бобові й проростки"),
  sub("onion", "vegetables", "helper", "洋葱", "Onions", "Ріпчаста цибуля"),
  sub("garlic-scapes", "vegetables", "helper", "蒜薹", "Garlic scapes", "Часникові стрілки"),
  sub("garlic-shoots", "vegetables", "ask", "青蒜与蒜黄", "Green and yellow garlic shoots", "Зелені й жовті пагони часнику"),
  sub("chives", "vegetables", "helper", "韭菜", "Garlic chives", "Цибуля запашна"),

  sub("fresh-mushrooms", "fungi", "helper", "鲜菇", "Fresh mushrooms", "Свіжі гриби"),
  sub("dried-mushrooms", "fungi", "ask", "干菌菇", "Dried mushrooms", "Сушені гриби"),
  sub("mushrooms", "fungi", "ask", "菌菇形态待核", "Mushrooms, form unspecified", "Гриби, стан не вказано"),
  sub("seaweed", "fungi", "ask", "藻类", "Seaweed", "Водорості"),

  sub("scallion", "aromatics", "chef", "葱", "Scallions and bunching onions", "Зелена цибуля"),
  sub("shallot", "aromatics", "chef", "红葱头与毛葱", "Shallots and multiplier onions", "Шалот і багатозачаткова цибуля"),
  sub("ginger", "aromatics", "chef", "姜", "Ginger", "Імбир"),
  sub("garlic", "aromatics", "chef", "蒜头与蒜瓣", "Garlic bulbs and cloves", "Головки й зубчики часнику"),
  sub("herbs", "aromatics", "chef", "调味香草与叶片", "Culinary herbs and leaves", "Пряні трави й листя"),
  sub("hot-peppers", "aromatics", "chef", "调味鲜椒", "Fresh hot peppers", "Свіжий гострий перець"),
  sub("peppers", "aromatics", "ask", "辣椒形态待核", "Peppers, form unspecified", "Перець, стан не вказано"),

  sub("soy-sauce", "sauces", "chef", "酱油", "Soy sauce", "Соєвий соус"),
  sub("bean-paste", "sauces", "chef", "豆酱与面酱", "Bean and wheat pastes", "Бобові та пшеничні пасти"),
  sub("fermented-tofu", "sauces", "chef", "腐乳", "Fermented tofu", "Ферментований тофу"),
  sub("chili-paste", "sauces", "chef", "辣椒酱与剁椒", "Chili pastes and chopped chilies", "Пасти чилі та подрібнений перець чилі"),
  sub("vinegar", "sauces", "chef", "醋", "Vinegars", "Оцет"),
  sub("wine", "sauces", "chef", "酒类", "Wine and spirits", "Вино й алкогольні напої"),
  sub("seasoning-sauce", "sauces", "chef", "调味汁", "Liquid seasonings", "Рідкі приправи"),
  sub("sauce-bases", "sauces", "chef", "复合酱与底料", "Sauces and seasoning bases", "Соуси й основи для страв"),

  sub("salt", "spices", "chef", "盐与增鲜料", "Salt and flavour enhancers", "Сіль і підсилювачі смаку"),
  sub("sugar", "spices", "chef", "糖与甜味料", "Sugars and sweeteners", "Цукор і підсолоджувачі"),
  sub("whole-spices", "spices", "chef", "整粒与整块香料", "Whole spices", "Цілі спеції"),
  sub("pepper", "spices", "chef", "胡椒与花椒", "Pepper and Sichuan pepper", "Перець і сичуанський перець"),
  sub("dried-chilies", "spices", "chef", "干辣椒与辣椒碎", "Dried and crushed chilies", "Сушений і подрібнений перець чилі"),
  sub("ground-spices", "spices", "chef", "单味香料粉与碎粒", "Ground or crushed spices", "Мелені або подрібнені спеції"),
  sub("spice-blends", "spices", "chef", "复合调味粉", "Seasoning blends", "Суміші приправ"),

  sub("cooking-oil", "liquids", "chef", "植物油与通用食用油", "Vegetable and cooking oils", "Рослинні та кулінарні олії"),
  sub("animal-fat", "liquids", "chef", "动物油脂", "Animal fats", "Тваринні жири"),
  sub("seasoned-oil", "liquids", "chef", "调味油", "Seasoned and finishing oils", "Ароматизовані й заправні олії"),
  sub("stock", "liquids", "chef", "汤底与原汤", "Stocks and broths", "Бульйони й відвари"),
  sub("water", "liquids", "chef", "水", "Water", "Вода"),

  sub("rice", "grains", "chef", "米与米饭", "Rice and cooked rice", "Рис і варений рис"),
  sub("noodles", "grains", "chef", "面条与米粉条", "Noodles and rice noodles", "Локшина та рисова локшина"),
  sub("flour", "grains", "chef", "谷物粉", "Flours", "Борошно"),
  sub("starch", "grains", "chef", "淀粉与勾芡料", "Starches and thickeners", "Крохмалі й загусники"),
  sub("baking", "grains", "chef", "面点辅料", "Baking ingredients", "Інгредієнти для випічки"),

  sub("dried-beans", "legumes", "ask", "干豆", "Dried pulses", "Сушені бобові"),
  sub("tofu", "legumes", "ask", "豆腐与鲜豆制品", "Tofu and fresh soy products", "Тофу і свіжі соєві продукти"),
  sub("soy-products", "legumes", "ask", "豆皮与加工豆制品", "Tofu skin and processed soy products", "Соєва плівка й оброблені соєві продукти"),

  sub("fruit", "desserts", "ask", "水果与果干", "Fruit and dried fruit", "Фрукти й сухофрукти"),
  sub("sugar-cane", "desserts", "ask", "甘蔗", "Sugar cane", "Цукрова тростина"),
  sub("nuts", "desserts", "chef", "坚果与籽仁", "Nuts and seeds", "Горіхи й насіння"),
  sub("dairy", "desserts", "chef", "乳品", "Dairy products", "Молочні продукти"),
  sub("drinks", "desserts", "chef", "果汁与饮料", "Juices and drinks", "Соки й напої"),
  sub("fillings", "desserts", "chef", "甜点馅料与装饰", "Dessert fillings and toppings", "Начинки й оздоблення десертів"),

  sub("pickles", "prepared", "ask", "腌渍与加工蔬菜", "Preserved vegetables", "Консервовані овочі"),
  sub("processed-meat", "prepared", "ask", "加工肉制品", "Processed meats", "М’ясні вироби"),
  sub("bread", "prepared", "chef", "面包与现成主食", "Bread and ready-made staples", "Хліб і готові основні продукти"),
  sub("prepared-foods", "prepared", "ask", "其他预制食品", "Other prepared foods", "Інші готові продукти"),
] as const;
export type SubcategoryId = typeof subcategories[number]["id"];

export const kitchenGroups: readonly KitchenGroup[] = groups;
export const kitchenSubcategories: readonly KitchenSubcategory[] = subcategories;
const byGroup = new Map(kitchenGroups.map(g => [g.id, g]));
const byId = new Map(kitchenSubcategories.map(s => [s.id, s]));
export const kitchenGroupById = (id: string) => byGroup.get(id);
export const kitchenSubcategoryById = (id: string) => byId.get(id);
