/**
 * How a saved reference of this list is named (ADR-0013 §4), in the three languages. A leaf of two sentences:
 * the reference column, the full record and the panel must read a saved amount the same way.
 */
import type { Quantity } from '@canteenos/core';
import type { Lang } from '../i18n';
import { displayQuantity } from './quantity-text';

const words={
 reference:['本次参考','This list’s reference','Довідкове значення'],clearReference:['清除本次参考量','Clear this reference','Прибрати це значення'],
} as const;
const pick=(lang:Lang,lines:readonly[string,string,string]):string=>lines[lang==='zh'?0:lang==='en'?1:2];
/** 中文直接接数量，英文和乌文留冒号：照各语言的习惯读。 */
export function referenceText(quantity:Quantity,lang:Lang):string{
  const label=pick(lang,words.reference),amount=displayQuantity(quantity,lang);
  return lang==='zh'?`${label} ${amount}`:`${label}: ${amount}`;
}
export const referenceLabel=(lang:Lang):string=>pick(lang,words.reference);
export const clearReferenceLabel=(lang:Lang):string=>pick(lang,words.clearReference);
