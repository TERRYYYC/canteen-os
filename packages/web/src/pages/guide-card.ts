import type { Lang } from '../i18n';
import type { GuideEntry } from './guide-catalog';

const font = '"Helvetica Neue", "PingFang SC", Arial, system-ui, sans-serif';
const language = { zh: '中文', uk: 'Українська', en: 'English' };
const note = {
  cut: ['刀工示意图 · 尺寸以本餐帮厨单为准', 'Приклад нарізання. Розміри дивіться у списку завдань.', 'Cut illustration. Follow the prep list for dimensions.'],
  vegetable: ['AI 示意图 · 品种和外观可能不同', 'Зображення створене ШІ. Різні сорти можуть відрізнятися.', 'AI illustration. Varieties may look different.'],
  meat: ['AI 示意图 · 部位和规格请与主厨核对', 'Зображення створене ШІ. Уточніть відруб у шеф-кухаря.', 'AI illustration. Check the exact cut with the chef.'],
};

function lines(ctx: CanvasRenderingContext2D, text: string, lang: Lang, max: number): string[] {
  const separator = lang === 'zh' ? '' : ' ';
  const result: string[] = [];
  let line = '';
  for (const word of text.split(separator)) {
    const next = line ? line + separator + word : word;
    if (line && ctx.measureText(next).width > max) {
      result.push(line);
      line = word;
    } else line = next;
  }
  return [...result, line];
}

/** The saved PNG has only the public art and glossary labels. A local server link would not work on another device. */
export async function saveGuideCard(card: GuideEntry, image: HTMLImageElement, order: readonly Lang[]) {
  await image.decode();
  if (!image.naturalWidth || !image.isConnected) throw new Error('Image unavailable');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No graphics context');
  const margin = 54, width = 1080, textX = 279;
  ctx.font = 'bold 44px ' + font;
  const sections = order.map(lang => ({
    lang, text: lines(ctx, card.name[lang], lang, width - margin - textX),
  }));
  const body = sections.reduce((sum, section) => sum + section.text.length * 55 + 51, 0);
  const artEnd = 694;
  canvas.width = width;
  canvas.height = artEnd + body + (card.measure ? 85 : 0) + 167;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, canvas.height);
  ctx.fillStyle = '#275C43';
  ctx.fillRect(0, 0, width, 89);
  ctx.font = 'bold 34px ' + font;
  ctx.fillStyle = '#fff';
  ctx.fillText('CanteenOS', margin, 57);
  ctx.textAlign = 'right';
  ctx.font = '28px ' + font;
  ctx.fillText(card.group[order[0]!], width - margin, 56);
  ctx.textAlign = 'left';
  const { cols, rows, col, row } = card.image;
  const w = image.naturalWidth / cols, h = image.naturalHeight / rows;
  const scale = Math.min((width - 2 * margin) / w, 540 / h);
  ctx.drawImage(image, col * w, row * h, w, h, (width - w * scale)/2, (artEnd + 89 - h * scale)/2, w * scale, h * scale);
  let y = artEnd;
  for (const section of sections) {
    ctx.fillStyle = '#DBE5DA';
    ctx.fillRect(margin, y, width - margin * 2, 2);
    ctx.fillStyle = '#397A46';
    ctx.font = 'bold 29px ' + font;
    ctx.fillText(language[section.lang], margin, y + 67);
    ctx.fillStyle = '#15251F';
    ctx.font = 'bold 44px ' + font;
    for (const line of section.text) {
      ctx.fillText(line, textX, y + 68);
      y += 55;
    }
    y += 51;
  }
  if (card.measure) {
    ctx.fillStyle = '#E8F2E9';
    ctx.fillRect(margin, y, width - margin * 2, 72);
    ctx.font = 'bold 33px ' + font;
    ctx.fillStyle = '#275C43';
    ctx.fillText([card.measure.zh, card.measure.uk, card.measure.en, 'mm'].join('   ·   '), margin+24, y+46);
    y += 85;
  }
  ctx.font = '27px ' + font;
  ctx.fillStyle = '#455F53';
  for (const message of note[card.kind]) {
    ctx.fillText(message, margin, y+39);
    y += 40;
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob || !image.isConnected) throw new Error('Could not export card');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = 'CanteenOS-' + card.id + '.png';
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
