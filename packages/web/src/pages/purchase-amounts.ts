import type {AnyDish, IngredientSource} from '@canteenos/core';
import type {Lang} from '../i18n';
import {displayQuantity, recordedAmountText} from './quantity-text';

/** Read only the fixed component that produced this occurrence. A canonical
 * list can contain several ingredients and repeated rows from one dish. */
export function purchaseAmounts(dishes: Record<string,AnyDish>, id:string, source:IngredientSource, lang:Lang) {
 const dish=Object.hasOwn(dishes,source.dishRef)?dishes[source.dishRef]:undefined;
 const row=dish?.components?.[source.componentIndex];
 const component=row?.ingredientRef===(source.ingredientRef??id)?row:undefined;
 const raw=recordedAmountText(source.originalAmount);
 const sourced=component && 'qtySource' in component && component.qtySource;
 // Old KB revisions stored a conversion of the original amount in qty.
 // A sourced canteen quantity remains distinct even if no original is recorded.
 const kitchen=source.qty && (sourced || (raw && dish?.provenance?.source!=='knowledge'))
  ?displayQuantity(source.qty,lang):undefined;
 const originalQty=component && 'originalQty' in component ? component.originalQty : undefined;
 const qty=originalQty ?? (!kitchen ? source.qty : undefined);
 const numeric=qty ? displayQuantity(qty,lang) : undefined;
 const same=raw && numeric && raw.replace(/\s/g,'')===numeric.replace(/\s/g,'');
 const original=raw && numeric && !same ? `${raw} (${numeric})` : raw??numeric;
 const scaled=source.scaledQty && source.scaledQty.unit!=='to-taste'
  ?displayQuantity(source.scaledQty,lang):undefined;
 return {original,kitchen,scaled};
}
