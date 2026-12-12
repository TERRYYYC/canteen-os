import {hasKitchenQuantity, type AnyDish, type IngredientSource} from '@canteenos/core';
import type {Lang} from '../i18n';
import {displayQuantity, recordedAmountText} from './quantity-text';

type Component = NonNullable<AnyDish['components']>[number];

/** The list and the linked dish must describe the same fixed amount. */
export function componentAmounts(dish:AnyDish, component:Component, lang:Lang) {
 const raw=recordedAmountText('originalAmount' in component ? component.originalAmount : undefined);
 const sourced='qtySource' in component && component.qtySource;
 const kitchen=hasKitchenQuantity(dish,component) && (sourced || raw)
  ?displayQuantity(component.qty,lang):undefined;
 const originalQty='originalQty' in component ? component.originalQty : undefined;
 const qty=originalQty ?? (!kitchen ? component.qty : undefined);
 const numeric=qty ? displayQuantity(qty,lang) : undefined;
 const same=raw && numeric && raw.replace(/\s/g,'')===numeric.replace(/\s/g,'');
 const original=raw && numeric && !same ? `${raw} (${numeric})` : raw??numeric;
 return {original,kitchen};
}

/** Resolve each occurrence against its ingredient snapshot, not the shared list key. */
export function purchaseAmounts(dishes: Record<string,AnyDish>, id:string, source:IngredientSource, lang:Lang) {
 const dish=Object.hasOwn(dishes,source.dishRef)?dishes[source.dishRef]:undefined;
 const component=dish?.components?.[source.componentIndex];
 if(!dish || !component || component.ingredientRef!==(source.ingredientRef??id))
  return {original:recordedAmountText(source.originalAmount),kitchen:undefined,scaled:undefined};
 const scaled=hasKitchenQuantity(dish,component) && source.scaledQty && source.scaledQty.unit!=='to-taste'
  ?displayQuantity(source.scaledQty,lang):undefined;
 return {...componentAmounts(dish,component,lang),scaled};
}
