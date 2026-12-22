import type { Lang } from '../i18n';

/** Validate whole groups before removing separators. A comma can also come from a decimal keyboard. */
export function prepNumber(raw:string,lang:Lang):number|'ambiguous' {
  const text=raw.trim();
  if(text.length>16)return NaN;
  if(lang!=='uk'&&/^0*[1-9]\d{0,2},\d{3}$/.test(text))return 'ambiguous';
  if(lang!=='uk'&&/^[1-9]\d{0,2}(?:,\d{3}){1,2}(?:\.\d{1,3})?$/.test(text))return Number(text.replaceAll(',',''));
  if(lang==='uk'&&/^[1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3}){1,2}(?:[.,]\d{1,3})?$/.test(text)){
    return Number(text.replace(/[ \u00a0\u202f]/g,'').replace(',','.'));
  }
  return /^(?:\d+(?:[.,]\d{0,3})?|[.,]\d{1,3})$/.test(text)?Number(text.replace(',','.')):NaN;
}
