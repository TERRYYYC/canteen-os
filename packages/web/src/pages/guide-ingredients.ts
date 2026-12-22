import { classifyKitchenIngredient } from '@canteenos/core/kitchen-catalog';

type Label = { zh: string; en: string; uk: string };

export type GuideIngredient = {
  id: string;
  kind: 'vegetable' | 'meat';
  group: Label;
  name: Label;
  aliases?: readonly string[];
};

// IDs select illustrations. Aliases support lookups only, never ingredient binding or purchasing.
type Entry = [id: string, zh: string, ...aliases: string[]];
const sheepLeg = ['羊腿', '羊腿肉', 'lamb leg', 'mutton leg', 'leg of lamb', 'leg of mutton', 'бараняча нога'];
const chickenLeg = ['鸡腿', '鸡腿肉', 'chicken leg', 'chicken legs', 'куряча ніжка', 'курячі ніжки'];

function section(kind: GuideIngredient['kind'], group: Label, entries: Entry[]): GuideIngredient[] {
  return entries.map(([id, zh, ...aliases]) => {
    const { term, name: { en, uk } } = classifyKitchenIngredient(zh);
    if (!term || !en || !uk) throw new Error(`Missing kitchen guide translation for ${id}`);
    // The catalog already flags the regional cut in English and Ukrainian.
    const name = id === 'lamb-foreleg'
      ? { zh: zh + '（图示局部）', en: en + ' (part shown)', uk: uk + ' (показано частину)' }
      : { zh: zh === '羊腩' ? '羊腩（先核部位）' : zh, en, uk };
    return { id, kind, group, name, aliases };
  });
}

export const ingredients: readonly GuideIngredient[] = [
  ...section('vegetable', { zh: '葱姜蒜与香草', en: 'Aromatics and herbs', uk: 'Ароматичні овочі й трави' }, [
    ['scallion', '小葱', '葱', '香葱', 'green onion', 'spring onion', 'зелена цибуля'],
    ['bunching-onion', '大葱', '京葱', 'Welsh onion', 'цибуля батун', 'цибуля трубчаста'],
    ['scallion-white', '葱白', 'scallion whites', 'green onion whites', 'біла частина цибулі'],
    ['scallion-green', '葱绿', '葱叶', '葱青', 'scallion greens', 'green onion tops', 'перо цибулі'],
    ['onion', '洋葱', '皮芽子', '皮牙子', 'bulb onion', 'цибуля ріпчаста'],
    ['garlic-bulb', '蒜头', '大蒜', '一头蒜', 'head of garlic', 'garlic head', 'голівка часнику'],
    ['garlic-clove', '蒜瓣', '大蒜瓣', '一瓣蒜', 'clove of garlic', 'зубчик часнику'],
    ['garlic-scape', '蒜薹', '蒜苔', '蒜台', 'стрілки часнику'],
    ['green-garlic', '蒜苗', '青蒜', 'young garlic', 'зелений часник'],
    ['ginger', '生姜', 'ginger root', 'корінь імбиру'],
    ['cilantro', '香菜', '芫荽', 'coriander leaves', 'зелень коріандру'],
    ['chili', '小米辣', '小米椒', '辣椒', 'chili pepper', 'hot chilli'],
  ]),
  ...section('vegetable', { zh: '叶菜与花菜', en: 'Greens and florets', uk: 'Зелень і суцвіття' }, [
    ['napa-cabbage', '大白菜', 'Chinese cabbage', 'Chinese leaf', 'капуста пекінська'],
    ['bok-choy', '小白菜', 'pak choi', 'pak choy', 'пак чой'],
    ['cabbage', '卷心菜', '包菜', '圆白菜', '甘蓝', 'white cabbage', 'білокачанна капуста'],
    ['lettuce', '生菜', 'leaf lettuce', 'листовий салат'],
    ['spinach', '菠菜'],
    ['celery', '芹菜', '西芹', 'celery stalks', 'стебла селери'],
    ['broccoli', '西兰花', '西蓝花', '绿花椰菜', 'капуста броколі'],
    ['cauliflower', '花菜', '菜花', '花椰菜', 'капуста цвітна'],
  ]),
  ...section('vegetable', { zh: '根茎', en: 'Roots and tubers', uk: 'Коренеплоди й бульби' }, [
    ['potato', '土豆', '马铃薯', '洋芋', 'potatoes'],
    ['carrot', '胡萝卜', 'carrots', 'морквина'],
    ['white-radish', '白萝卜', 'daikon', 'дайкон'],
    ['lotus-root', '莲藕', '藕', 'кореневище лотоса'],
  ]),
  ...section('vegetable', { zh: '瓜果与豆类', en: 'Fruiting vegetables and beans', uk: 'Плодові овочі й бобові' }, [
    ['cucumber', '黄瓜', '青瓜', 'огірки'],
    ['zucchini', '西葫芦', 'courgette', 'цукіні'],
    ['pumpkin', '南瓜', 'гарбузи'],
    ['tomato', '番茄', '西红柿', 'tomatoes', 'Томат', 'помідори'],
    ['eggplant', '茄子', 'aubergine', 'баклажани'],
    ['bell-pepper', '甜椒', '柿子椒', '彩椒', 'sweet pepper', 'болгарський перець'],
    ['green-beans', '豆角', '四季豆', 'string beans', 'квасоля стручкова'],
    ['bean-sprouts', '豆芽', 'проростки бобових'],
  ]),

  ...section('meat', { zh: '猪肉', en: 'Pork', uk: 'Свинина' }, [
    ['pork-belly', '猪五花肉', '五花肉', '五花', 'грудинка свиняча'],
    ['pork-collar', '猪梅花肉', '梅花肉', 'pork neck', 'свиняча шия', 'ошийок свинячий'],
    ['pork-tenderloin', '猪里脊', '猪小里脊', 'pork fillet', 'вирізка свиняча'],
    ['pork-leg', '猪腿肉', '猪腿', 'pork leg', 'свиняча нога'],
    ['pork-ribs', '猪排骨', '猪肋排', 'свинячі реберця', 'ребра свинячі'],
  ]),
  ...section('meat', { zh: '牛肉', en: 'Beef', uk: 'Яловичина' }, [
    ['beef-brisket', '牛腩', '牛胸腩', 'грудинка яловича'],
    ['beef-shank', '牛腱子', '牛腱', '牛腱肉', 'beef shin', 'гомілка яловича'],
    ['beef-tenderloin', '牛里脊', '牛柳', 'beef fillet', 'вирізка яловича'],
    ['beef-round', '牛后腿肉', '牛后腿', 'beef hind leg', 'задня частина яловичини'],
    ['beef-ribs', '牛排骨', '牛肋排', 'beef short ribs', 'яловичі реберця', 'ребра яловичі'],
  ]),
  ...section('meat', { zh: '羊肉', en: 'Lamb or mutton', uk: 'Баранина' }, [
    ['lamb-ribs', '羊排', '羊排骨', '羊肋排', '整扇羊排', 'lamb ribs', 'mutton ribs', 'rack of lamb',
      'whole rack of lamb or mutton', 'баранячі реберця', 'ребра баранячі', 'каре ягняти', 'ціле каре баранини'],
    ['lamb-breast', '羊腩', 'lamb breast', 'mutton breast', 'lamb belly', 'грудинка бараняча'],
    ['lamb-foreleg', '羊前腿', ...sheepLeg, '羊前腿肉', 'lamb foreleg', 'mutton foreleg', 'передня нога барана'],
    ['lamb-hind-leg', '羊后腿', ...sheepLeg, '羊后腿肉', 'lamb hind leg', 'mutton hind leg', 'задня нога барана'],
    ['lamb-shoulder', '羊肩', '羊肩肉', 'lamb shoulder', 'mutton shoulder', 'лопатка бараняча'],
  ]),
  ...section('meat', { zh: '禽肉', en: 'Poultry', uk: 'Птиця' }, [
    ['chicken-breast', '鸡胸肉', '鸡胸', '鸡脯肉', '鸡肉', 'курка', 'грудка куряча', 'курячі грудки', 'chicken breasts'],
    ['chicken-thigh', '鸡大腿', ...chickenLeg, '鸡肉', 'курка', 'стегно куряче', 'курячі стегна', 'chicken thighs'],
    ['chicken-drumstick', '鸡小腿', ...chickenLeg, '琵琶腿', '鸡肉', 'курка', 'гомілка куряча', 'курячі гомілки', 'chicken drumsticks'],
    ['chicken-wing', '鸡全翅', '鸡翅', '全翅', '鸡肉', 'курка', 'chicken wing', 'курячі крила', 'куряче крило'],
    ['duck-breast', '鸭胸肉', '鸭胸', '鸭肉', 'качка', 'грудка качина'],
  ]),
];
