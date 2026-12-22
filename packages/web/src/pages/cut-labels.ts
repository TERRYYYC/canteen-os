import type { PrepAction, RecipeCut } from '@canteenos/core';
import { word, type Lang } from '../i18n';

export type Words = readonly [string, string, string];
export type Group = { label: Words; choices: readonly (readonly [PrepAction, ...Words])[] };
// Short labels fit a finger-sized control. The title, preview and handoff use the full instruction.
export const common: Group = {
  label: ['常用切法', 'Common cuts', 'Основні способи'],
  choices: [
    ['slice', '片', 'Slices', 'Скибочки'], ['chunks', '块', 'Chunks', 'Шматки'],
    ['segments', '段', 'Sections', 'Відрізки'], ['dice', '丁', 'Cubes', 'Кубики'],
    ['shred', '丝', 'Thin strips', 'Соломка'], ['strips', '条', 'Strips', 'Смужки'],
    ['mince', '末', 'Mince', 'Посікти'], ['whole', '不切', 'Whole', 'Не різати'],
  ],
};
export const groups: Group[] = [
  { label: ['片与圈', 'Slices and rings', 'Скибочки й кільця'], choices: [
    ['thin-slice', '薄片', 'Thin slices', 'Тонкі скибочки'], ['thick-slice', '厚片', 'Thick slices', 'Товсті скибочки'],
    ['diagonal-slice', '斜片', 'Diagonal slices', 'Скибочки навскіс'], ['rings', '圈', 'Rings', 'Кільця'],
    ['half-rings', '半圈', 'Half rings', 'Півкільця'],
  ] },
  { label: ['块、丁与段', 'Chunks, cubes and sections', 'Шматки, кубики й відрізки'], choices: [
    ['large-chunks', '大块', 'Large chunks', 'Великі шматки'], ['small-chunks', '小块', 'Small chunks', 'Невеликі шматки'],
    ['roll-cut', '滚刀块', 'Rolling cut', 'Навскіс з поворотом'], ['small-dice', '小丁', 'Small cubes', 'Дрібні кубики'],
    ['wedges', '瓣', 'Wedges', 'Часточки'], ['diagonal-segments', '斜段', 'Diagonal sections', 'Відрізки навскіс'],
  ] },
  { label: ['丝与碎料', 'Strips and finer cuts', 'Соломка й подрібнення'], choices: [
    ['fine-shred', '细丝', 'Fine matchsticks', 'Тонка соломка'], ['coarse-shred', '粗丝', 'Thick matchsticks', 'Груба соломка'],
    ['grate', '擦丝', 'Grate', 'Натерти'], ['crush', '拍碎', 'Crush', 'Розчавити'],
    ['chop', '剁碎', 'Chop', 'Порубати'], ['paste', '捣泥', 'Pound into paste', 'Розтовкти в пасту'],
  ] },
  { label: ['去皮与带皮', 'Skin off or on', 'Зі шкіркою або без'], choices: [
    ['peel-whole', '去皮不切', 'Peel, leave whole', 'Очистити, не різати'],
    ['peel-slice', '去皮切片', 'Peel and slice', 'Очистити й нарізати скибочками'],
    ['peel-dice', '去皮切丁', 'Peel and dice', 'Очистити й нарізати кубиками'],
    ['peel-shred', '去皮切丝', 'Peel, thin strips', 'Очистити й нарізати соломкою'],
    ['peel-large', '去皮切大块', 'Peel, large chunks', 'Очистити й нарізати великими шматками'],
    ['skin-chunks', '带皮切块', 'Chunks, skin on', 'Шматки зі шкіркою'],
    ['skin-segments', '带皮切段', 'Sections, skin on', 'Відрізки зі шкіркою'],
  ] },
  { label: ['剖开与分拆', 'Opening and separating', 'Розрізання й розділення'], choices: [
    ['split', '切开', 'Cut open', 'Розрізати'], ['split-lengthwise', '纵剖', 'Split lengthwise', 'Розрізати вздовж'],
    ['split-deseed', '切开去籽', 'Cut and deseed', 'Розрізати й видалити насіння'],
    ['florets', '掰小朵', 'Small florets', 'На суцвіття'], ['tear', '手撕', 'Tear', 'Порвати руками'],
    ['wash-whole', '洗净不切', 'Wash, leave whole', 'Помити, не різати'],
  ] },
  { label: ['纹理与花刀', 'Grain and scoring', 'Волокна й надрізи'], choices: [
    ['against-grain', '逆纹切片', 'Slice across grain', 'Скибочки поперек волокон'],
    ['along-grain', '顺纹切丝', 'Shred along grain', 'Соломка вздовж волокон'],
    ['score', '划花刀', 'Score', 'Зробити надрізи'], ['slit', '厚处划开', 'Slit thick parts', 'Надрізати товсті місця'],
    ['butterfly', '片开摊平', 'Butterfly', 'Розгорнути як книжку'],
  ] },
];

const actionWords: Record<PrepAction,readonly [string,string,string]> = {
  whole:['整件保留，不切','Leave whole. Do not cut','Залишити цілим, не нарізати'],
  'wash-whole':['洗净，保持完整','Wash and leave whole','Помити й залишити цілим'],
  'peel-whole':['去皮，保留整颗','Peel and leave whole','Очистити від шкірки й залишити цілим'],
  slice:['切片','Slice','Нарізати скибочками'],
  shred:['切丝','Cut into thin strips','Нарізати соломкою'],
  strips:['切条','Cut into strips','Нарізати смужками'],
  dice:['切丁','Dice','Нарізати кубиками'],
  chunks:['切块','Cut into chunks','Нарізати шматками'],
  'large-chunks':['切大块','Cut into large chunks','Нарізати великими шматками'],
  'peel-large':['去皮，切大块','Peel and cut into large chunks','Очистити від шкірки й нарізати великими шматками'],
  'skin-chunks':['保留外皮，切块','Cut into chunks, skin on','Нарізати шматками, не знімаючи шкірки'],
  segments:['切段','Cut into sections','Нарізати відрізками'],
  'skin-segments':['保留外皮，切段','Cut into sections, skin on','Нарізати відрізками, не знімаючи шкірки'],
  mince:['切末','Mince','Дрібно посікти'],
  split:['切开','Cut open','Розрізати'],
  'split-deseed':['切开，去籽','Cut open and remove the seeds','Розрізати й видалити насіння'],
  slit:['肉厚处划开、展开','Slit the thicker parts of the meat and open them out','Надрізати товстіші частини м’яса й розгорнути їх'],
  'roll-cut':['切滚刀块','Cut on the diagonal, turning after each cut','Нарізати навскіс, повертаючи після кожного зрізу'],
  'peel-slice':['去皮，切片','Peel and slice','Очистити від шкірки й нарізати скибочками'],
  'peel-dice':['去皮，切丁','Peel and dice','Очистити від шкірки й нарізати кубиками'],
  'peel-shred':['去皮，切丝','Peel and cut into thin strips','Очистити від шкірки й нарізати соломкою'],
  florets:['掰成小朵','Separate into small florets','Розділити на невеликі суцвіття'],
  'against-grain':['逆纹切片','Slice across the grain','Нарізати скибочками поперек волокон'],
  'along-grain':['顺纹切丝','Cut into thin strips along the grain','Нарізати соломкою вздовж волокон'],
  'thin-slice':['切薄片','Slice thinly','Нарізати тонкими скибочками'],
  'thick-slice':['切厚片','Cut into thick slices','Нарізати товстими скибочками'],
  'diagonal-slice':['斜切片','Slice diagonally','Нарізати навскіс скибочками'],
  'fine-shred':['切细丝','Cut into fine matchsticks','Нарізати тонкою соломкою'],
  'coarse-shred':['切粗丝','Cut into thick matchsticks','Нарізати грубою соломкою'],
  'small-dice':['切小丁','Cut into small cubes','Нарізати дрібними кубиками'],
  'small-chunks':['切小块','Cut into small chunks','Нарізати невеликими шматками'],
  rings:['切圈','Cut into rings','Нарізати кільцями'],
  'half-rings':['切半圈','Cut into half rings','Нарізати півкільцями'],
  score:['划花刀，不切断','Score the surface without cutting through','Зробити надрізи на поверхні, не прорізаючи наскрізь'],
  crush:['拍碎','Crush with the flat of the knife','Розчавити пласким боком ножа'],
  chop:['剁碎','Chop finely','Дрібно порубати ножем'],
  paste:['捣成泥','Pound into a paste','Розтовкти до стану пасти'],
  grate:['擦丝','Grate','Натерти на тертці'],
  butterfly:['片开摊平，不切断','Butterfly without cutting through','Розрізати не до кінця й розгорнути, як книжку'],
  wedges:['切瓣','Cut into wedges','Нарізати часточками'],
  'diagonal-segments':['斜切段','Cut into diagonal sections','Нарізати навскіс відрізками'],
  'split-lengthwise':['纵向剖开','Split lengthwise','Розрізати вздовж'],
  tear:['手撕','Tear by hand','Порвати руками'],
};
export const actionText=(a:PrepAction,l:Lang)=>word(l,...actionWords[a]);

export function sizeLabel(action:PrepAction,l:Lang) {
  if(['slice','peel-slice','against-grain','thin-slice','thick-slice','diagonal-slice','rings','half-rings'].includes(action))return word(l,'厚','Thickness','Товщина');
  if(['segments','skin-segments','diagonal-segments'].includes(action))return word(l,'长','Length','Довжина');
  if(['strips','shred','peel-shred','along-grain','fine-shred','coarse-shred'].includes(action))return word(l,'宽','Width','Ширина');
  return word(l,'大小','Size','Розмір');
}
export function cutStageText(stage:RecipeCut['stage'],lang:Lang) {
  return stage==='after-cooking' ? word(lang,'熟后再切','After cooking','Після приготування')
    : stage==='chef-only' ? word(lang,'仅主厨','Chef only','Лише шеф-кухар')
    : word(lang,'备菜时','During prep','Під час підготовки');
}
