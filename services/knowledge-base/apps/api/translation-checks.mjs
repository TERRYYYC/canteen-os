// Checks a machine translation keeps what a cook acts on (ADR-0013 §3): numbers, decimals, ratios,
// percentages, units, ranges, negation and uncertainty. Shared by the KB write guard and the local job.
// The checks are lenient about wording and strict about facts: a rejected entry is re-translated, never written.
//
// Quantities are compared as value–unit pairs, not as loose numbers and units: "0.5%; another 3 g" translated as
// "3%; another 0.5 g" keeps every number and every unit but swaps what they belong to, and is rejected. A range is
// one quantity: "20–30 minutes" split into "20 minutes, then 30 minutes" is rejected. A translation may add a
// quantity only when it can be checked: a conversion of a quantity the Chinese gives ("5斤" → "5 jin (2.5 kg)") or
// the definition of a traditional unit ("1 jin = 500 g").
//
// Numbers are complete and signed: "1:3" is not found inside "11:30", and −18 °C (零下18度) stays below zero. A ratio is
// compared term by term, as often as the Chinese writes it.
const HAN = /\p{Script=Han}/u;
const FULL_WIDTH = /[０-９．：∶／％]/g;
const WIDE = { '．': '.', '：': ':', '∶': ':', '／': '/', '％': '%' };
export const toAscii = text => text.replace(FULL_WIDTH, ch => WIDE[ch] ?? String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
// A translation is read as written, except full-width digits; a full-width ％ is Chinese typography, not a percent sign.
const translationAscii = text => text.replace(/[０-９．：∶／]/g, ch => WIDE[ch] ?? String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
const NUMBER = /\d+(?:[.,]\d+)?/g;
// A letter boundary that also works for Cyrillic (\b only knows ASCII word characters).
const B = '(?<![\\p{L}\\p{N}])', E = '(?![\\p{L}])';

/** Arabic numbers as written: "0.5" and Ukrainian "0,5" are the same number. */
export function numbersIn(text, lang) {
  return (toAscii(text).match(NUMBER) ?? []).flatMap(token =>
    token.includes(',') ? (lang === 'uk' ? [token.replace(',', '.')] : token.split(',')) : [token]).map(Number).filter(Number.isFinite);
}

// Lexicalised words that contain a negating character but do not negate (分别 "separately", 不同 "different").
// 没过 is mò guò, "to cover with liquid" (水没过肉), not "not yet".
const ZH_NOT_NEGATION = /分别|区别|特别|告别|个别|识别|类别|级别|性别|差别|辨别|鉴别|是否|能否|可否|与否|不同|不断|不停|不时|不少|不久|不错|不过|不仅|不但|不如|不管|不论|非常|无论|没过|差不多/gu;
const NEGATION = {
  zh: /不|没|沒|无|無|未|别|勿|否|非/u,
  // 不到 / 不超过 read naturally as comparisons: "less than 0.5 g", "at most 2".
  en: /\b(?:not|no|non|none|nothing|never|neither|nor|without|cannot|unknown|unspecified|unstated|unrecorded|unclear|unnamed|unseasoned|missing|absent|less than|fewer than|under|below|short of|at most|up to)\b|n't\b|\bun(?!til|it|ion|ique|ivers|iform)[a-z]{3,}|[a-z]{3,}less\b|-free\b/i,
  // Short words only as whole words ("ні" must not match "ніжки"); longer stems also as prefixes ("невідомо").
  uk: new RegExp(`${B}(?:ні|не|без|нема|немає|менше|менш|щонайбільше|максимум)${E}|${B}(?:не|без|нема|жодн)\\p{L}`, 'iu'),
};
const UNCERTAIN = {
  // 待 alone often means "to be (braised, used)"; only 待核 / 待确认 and the like are uncertain.
  zh: /约|大约|大概|左右|少许|适量|若干|一点|一些|几|待核|待确认|待定|待查|待考|待验|待补|待议|似|疑|可能|或|估|未定|不确定|不详|上下|差不多/u,
  en: /\b(?:about|approx\w*|around|roughly|nearly|almost|some|several|few|little|bit|pinch|splash|dash|handful|taste|needed|pending|tbd|unclear|uncertain|unconfirmed|unsure|maybe|may|might|possibly|probably|likely|seems?|appears?|apparently|looks?|sounds?|resembl\w*|or|estimated?|unspecified|unknown|unstated|undetermined|unverified|stated|specified|measured|quantified|verif\w*|check\w*|confirm\w*|either)\b|~/i,
  uk: new RegExp(`${B}(?:або|чи|десь)${E}|${B}(?:близько|приблизно|майже|трохи|трішк|трошк|кілька|декілька|небагато|щіпк|дрібк|смак|потреб|можливо|мабуть|ймовірно|схоже|здається|нагаду|вигляда|орієнтовно|невизнач|невідом|неясн|уточн|очікує|перевір|підтвердж|вказ|зазнач|вимір)`, 'iu'),
};
// ---- Ratios -----------------------------------------------------------------------------------------------------

// A ratio a:b(:c…) of complete, signed numbers: never part of a longer number or of a fraction (1/2) on either side.
// The Chinese writes : ∶ ： or 比 with Arabic digits (a ratio the translation must keep), or 比 with Chinese numerals
// (一比一, which may be written 1:1 or in words, so it only allows a translation's 1:1). A translation writes a colon
// ratio, or a "to" / "до" pair, which is read by what the text says around it:
//   explicit ratio  a ratio word before or after it ("a ratio of 1 to 9 for the dressing", "1 to 3 by weight",
//                   "у співвідношенні 1 до 3") — always a ratio, whatever follows;
//   range           otherwise, after from / between / від / між, or before a unit ("1 to 3 cups", "−18 to −12 °C");
//   unclear         anything else ("Eggs: 1 to 3") — a ratio unless the Chinese gives that range.
// Both directions count: a ratio of the Chinese that is missing, and a ratio the Chinese never gives, are refused.
const RATIO_NUMBER = { zh: '[-−]?\\d+(?:\\.\\d+)?', en: '[-−]?\\d+(?:\\.\\d+)?', uk: '[-−]?\\d+(?:[.,]\\d+)?' };
const RATIO_SEP = { zh: '\\s*(?::|比)\\s*', en: '\\s*(?::|to(?![\\p{L}]))\\s*', uk: '\\s*(?::|до(?![\\p{L}]))\\s*' };
const RATIO_CHAIN = Object.fromEntries(Object.keys(RATIO_NUMBER).map(lang => [lang,
  new RegExp(`(?<![\\d.,/])${RATIO_NUMBER[lang]}(?:${RATIO_SEP[lang]}${RATIO_NUMBER[lang]})+(?![\\d]|[.,/]\\d)`, 'gu')]));
const ratioTerm = (term, lang) => Number((lang === 'uk' ? term.replace(',', '.') : term).replace('−', '-'));
const RANGE_BEFORE = { en: /(?:\bfrom|\bbetween)\s*$/iu, uk: new RegExp(`${B}(?:від|з|із|між)\\s*$`, 'iu') };
// Words that make a pair a ratio: before it ("ratio of", "proportion:", "у співвідношенні") or right after it.
const RATIO_CUE_BEFORE = { en: /(?:ratios?|proportions?)(?:\s+(?:of|is|was|at|in|about))?\s*:?\s*$/iu, uk: /(?:співвідношенн\p{L}*|пропорці\p{L}*)\s*:?\s*$/iu };
const RATIO_CUE_AFTER = { en: /^\s*(?:ratio|proportion|by\s+(?:weight|volume)\b|in\s+(?:weight|volume)\b)/iu, uk: /^\s*(?:співвідношен|пропорц|за\s+(?:вагою|об)|по\s+(?:вазі|об))/iu };
/** Every ratio a text writes, as its terms: [{ terms: [1, 3], label: '1:3', kind: 'colon' | 'explicit' | 'unclear' }]. */
function ratiosIn(text, lang) {
  const out = [];
  for (const match of text.matchAll(RATIO_CHAIN[lang])) {
    const parts = match[0].split(new RegExp(RATIO_SEP[lang], 'u'));
    let kind = /\p{L}/u.test(match[0]) ? 'unclear' : 'colon';
    if (kind === 'unclear' && lang !== 'zh') {
      const before = text.slice(Math.max(0, match.index - 40), match.index), after = text.slice(match.index + match[0].length);
      if (RATIO_CUE_BEFORE[lang].test(before) || RATIO_CUE_AFTER[lang].test(after)) kind = 'explicit';
      else if (RANGE_BEFORE[lang].test(before) || /^\s*(?:\p{L}|°|℃|%)/u.test(after)) continue; // a range, not a ratio
    }
    out.push({ terms: parts.map(part => ratioTerm(part, lang)), label: parts.map(part => part.replace('−', '-')).join(':'), kind });
  }
  return out;
}
/** 一比一, 三比七: ratios the Chinese writes with Chinese numerals. */
function zhNumeralRatios(text) {
  const out = [];
  for (const match of text.matchAll(/[零〇一二两三四五六七八九十百千万]+(?:比[零〇一二两三四五六七八九十百千万]+)+/gu)) {
    const terms = match[0].split('比').map(zhInteger);
    if (terms.every(Number.isFinite)) out.push({ terms, label: terms.join(':') });
  }
  return out;
}
const sameRatio = (a, b) => a.terms.length === b.terms.length && a.terms.every((t, k) => near(t, b.terms[k]));
/** Ranges the Chinese gives, read by the quantity rules (fractions, signs, halves, Chinese numerals): 1/2至3/4, 一到三个. */
const zhRanges = text => [...quantities(text, 'zh'), ...licensed(text)].filter(q => q.lo !== q.hi).map(q => ({ terms: [q.lo, q.hi] }));
/** Each ratio of the Chinese once for every time it is written; no ratio the Chinese does not give. */
function ratioIssues(source, text, lang) {
  const plain = sourceText(source), required = ratiosIn(plain, 'zh'), allowed = [...required, ...zhNumeralRatios(plain)], ranges = zhRanges(plain);
  const written = ratiosIn(translationAscii(text), lang), used = new Set(), issues = [];
  for (const want of required) {
    const at = written.findIndex((got, i) => !used.has(i) && sameRatio(got, want));
    if (at >= 0) used.add(at); else issues.push(`ratio_missing:${want.label}`);
  }
  written.forEach((got, i) => {
    if (used.has(i) || allowed.some(want => sameRatio(got, want))) return;
    // Only a pair whose words leave it open may be a range the Chinese gives; a stated ratio never is.
    if (got.kind === 'unclear' && ranges.some(range => sameRatio(got, range))) return;
    issues.push(`ratio_unverified:${got.label}`);
  });
  return issues;
}

// ---- Quantities -------------------------------------------------------------------------------------------------

/** Unit → [dimension, size in the dimension's base unit]. 斤, 两 and 钱 are the market weights (500 g, 50 g, 5 g). */
const UNIT = { '%': ['percent', 1], g: ['mass', 1], kg: ['mass', 1000], mg: ['mass', 0.001], jin: ['mass', 500], liang: ['mass', 50],
  qian: ['mass', 5], ml: ['volume', 1], l: ['volume', 1000], s: ['time', 1], min: ['time', 60], h: ['time', 3600], mm: ['length', 1],
  cm: ['length', 10], c: ['temperature', 1] };
const CONVERTIBLE = new Set(['mass', 'volume', 'time', 'length']);
const S = '[\\s\\u00a0\\u202f]*';
// Written forms after a number, longest first. 两 right after an Arabic number is the weight (6两); as a word it is "two".
const ZH_UNITS = [['千克|公斤|kg(?![a-z])', 'kg'], ['毫克|mg(?![a-z])', 'mg'], ['毫升|ml(?![a-z])', 'ml'], ['毫米|mm(?![a-z])', 'mm'],
  ['厘米|公分|cm(?![a-z])', 'cm'], ['克|gr?(?![a-z])', 'g'], ['斤', 'jin'], ['两', 'liang'], ['钱', 'qian'], ['升|l(?![a-z])', 'l'],
  ['分钟|分鐘|min(?![a-z])', 'min'], ['个小时|個小時|小时|小時|钟头|鐘頭|h(?![a-z])', 'h'], ['秒钟|秒鐘|秒|s(?![a-z])', 's'], ['%', '%'],
  ['℃|°c|度', 'c']];
const LATIN_UNITS = [['%|per\\s?cent(?:age)?(?![a-z])', '%'], ['kg|kilo(?:gram(?:me)?)?s?', 'kg'], ['mg|milligram(?:me)?s?', 'mg'],
  ['ml|millilit(?:re|er)s?', 'ml'], ['mm|millimet(?:re|er)s?', 'mm'], ['cm|centimet(?:re|er)s?', 'cm'], ['g|gr|gram(?:me)?s?', 'g'],
  ['jin', 'jin'], ['liang', 'liang'], ['qian', 'qian'], ['l|lit(?:re|er)s?', 'l'], ['min|mins|minutes?', 'min'],
  ['h|hr|hrs|hours?', 'h'], ['s|sec|secs|seconds?', 's'], ['°\\s*c|℃|°|degrees?(?:\\s*(?:c|celsius))?', 'c']];
const UK_UNITS = [['%|відсот\\p{L}*', '%'], ['кг|кілограм\\p{L}*|кіло', 'kg'], ['мг|міліграм\\p{L}*', 'mg'], ['мл|мілілітр\\p{L}*', 'ml'],
  ['мм|міліметр\\p{L}*', 'mm'], ['см|сантиметр\\p{L}*', 'cm'], ['г|гр|грам\\p{L}*', 'g'], ['цзін\\p{L}*|цзинь\\p{L}*', 'jin'],
  ['лян\\p{L}*', 'liang'], ['цян\\p{L}*', 'qian'], ['л|літр\\p{L}*', 'l'], ['хв|хвилин\\p{L}*', 'min'], ['год|годин\\p{L}*', 'h'],
  ['с|сек|секунд\\p{L}*', 's'], ['°\\s*[cс]|℃|°|градус\\p{L}*', 'c'], ...LATIN_UNITS];
const UNITS_OF = { zh: ZH_UNITS, en: LATIN_UNITS, uk: UK_UNITS };
const alternatives = units => `(?:${units.map(([form]) => `(${form})`).join('|')})`;
const UNIT_AT = {
  // "3 分钟" is written with a space as often as "3分钟"; 10多分钟 is "over 10 minutes".
  zh: new RegExp(`^${S}(?:多|来|余)?${S}${alternatives(ZH_UNITS)}`, 'iu'),
  // "6-liang spoon", "the 106th second", "1 more minute".
  en: new RegExp(`^(?:(?:st|nd|rd|th)\\s+)?${S}(?:-${S})?(?:(?:more|extra|additional|further)\\s+)?${alternatives(LATIN_UNITS)}${E}`, 'iu'),
  // "60-секундного", ordinal "на 106-й секунді".
  uk: new RegExp(`^${S}(?:-${S}(?:(?:й|ї|го|му|ій|ого|ому)\\s+)?)?${alternatives(UK_UNITS)}${E}`, 'iu'),
};
const unitOf = (lang, match) => UNITS_OF[lang][match.slice(1).findIndex(group => group !== undefined)][1];
const NUMBER_AT = { zh: /\d+\/\d+|\d+(?:\.\d+)?/gu, en: /\d+\/\d+|\d{1,3}(?:,\d{3})+(?!\d)|\d+(?:\.\d+)?/gu, uk: /\d+\/\d+|\d+(?:[.,]\d+)?/gu };
// 1个半 / 6勺半 / "6 and a half" / "6 з половиною" add a half, before a unit (1个半小时) or after it (1斤半).
const HALF = { zh: /^(?:[个個只块片根条颗粒张份碗杯勺匙把袋盒瓣包罐瓶])?半/u, en: /^(?:\s+and\s+a\s+half(?![\p{L}])|½)/iu, uk: /^(?:\s+з\s+половиною|½)/iu };
const HALF_AFTER_UNIT = { zh: /^半/u, en: /^\s+and\s+a\s+half(?![\p{L}])/iu, uk: /^\s+з\s+половиною/iu };
// Market weights count 两 in tenths: 2两8 (or 2两8钱) is 2.8 两, written "2 liang 8 (qian)" in a translation. A bare
// digit counts only where the quantity ends, so "2 liang 8 slices" stays two numbers.
const QIAN_AFTER_LIANG = {
  zh: /^(\d)(?:钱|(?![\d.])(?=\s*(?:~|-|–|—|至|到|[,，;；。、(（)）]|$)))/u,
  en: /^\s+(\d)(?:\s*qian(?![\p{L}])|(?![\d.,])(?=\s*(?:~|-|–|—|to(?![\p{L}])|[,;.()]|$)))/iu,
  uk: /^\s+(\d)(?:\s*цян\p{L}*|(?![\d.,])(?=\s*(?:~|-|–|—|до(?![\p{L}])|[,;.()]|$)))/iu,
};
// The second end of a range may be signed: "-18~-12℃", "−18 to −12 °C", "零下18到零下12度".
const RANGE = { zh: /^\s*(?:~|-|–|—|至|到)\s*(?=(?:[-−]|零下|负)?\d)/u, en: /^\s*(?:~|～|〜|-|–|—|…|\.{3}|to(?![\p{L}])|through(?![\p{L}]))\s*(?=(?:[-−]|minus\s+)?\d)/iu,
  uk: /^\s*(?:~|～|〜|-|–|—|…|\.{3}|до(?![\p{L}]))\s*(?=(?:[-−]|мінус\s+)?\d)/iu };
// A number is negative when a minus is written against it ("−18", "(-18", "至-18") but not between two quantities
// ("1-2", "5g-10g", "1%-2%"); when 零下 / 负 comes before it; or minus / мінус as a word. "18 °C below zero" too.
const MINUS_CONTEXT = '(?:^|[^0-9A-Za-z.,%°℃\\u0400-\\u04ff])[-−]';
const SIGN_BEFORE = { zh: new RegExp(`(?:${MINUS_CONTEXT}|零下\\s*|负\\s*)$`, 'u'), en: new RegExp(`(?:${MINUS_CONTEXT}|(?<![\\p{L}])minus\\s+)$`, 'iu'),
  uk: new RegExp(`(?:${MINUS_CONTEXT}|(?<![\\p{L}])мінус\\s+)$`, 'iu') };
const SIGN_AT = { zh: /^(?:[-−]|零下\s*|负\s*)(?=\d)/u, en: /^(?:[-−]|minus\s+)(?=\d)/iu, uk: /^(?:[-−]|мінус\s+)(?=\d)/iu };
const BELOW_ZERO = { zh: /^(?!)/u, en: /^\s*below\s+zero(?![\p{L}])/iu, uk: /^\s*нижче\s+нуля(?![\p{L}])/iu };
const BETWEEN = { en: [/between\s*$/iu, /^\s*and\s+(?=\d)/iu], uk: [/між\s*$/iu, /^\s*(?:і|й|та)\s+(?=\d)/iu] };
const DEFINITION = /^\s*(?:=|≈|is|equals|дорівнює)\s*$/iu;
const near = (a, b) => Math.abs(a - b) < 1e-9;
// Only short look-arounds are needed; bounded windows keep long texts with many numbers linear.
const ahead = (text, at) => text.slice(at, at + 64);
const behind = (text, at) => text.slice(Math.max(0, at - 16), at);
const sourceText = raw => toAscii(raw).replace(/[～〜]/g, '~');

function numberValue(text, lang) {
  if (text.includes('/')) { const [a, b] = text.split('/').map(Number); return b ? a / b : NaN; }
  return Number(lang === 'uk' ? text.replace(',', '.') : text.replace(/,/g, ''));
}

/**
 * Quantities written with Arabic numbers, in order: {lo, hi, unit, start, end}. A single value has lo === hi; unit is
 * null when no unit follows (a count, "3 slices"). Numbers of a ratio (a:b) are left to the ratio check.
 */
function quantities(text, lang, countMeasures = false) {
  const numbers = new RegExp(NUMBER_AT[lang].source, 'gu'), out = [];
  const read = start => {
    let at = start, negative = false;
    const prefix = SIGN_AT[lang].exec(ahead(text, at));
    if (prefix) { negative = true; at += prefix[0].length; }
    else negative = SIGN_BEFORE[lang].test(behind(text, at));
    numbers.lastIndex = at;
    const match = numbers.exec(text);
    if (!match || match.index !== at) return null;
    let value = numberValue(match[0], lang), end = at + match[0].length, unit = null;
    // In the kitchen check read 勺 in 6勺半 as the unit before adding the trailing half.
    let half = !(countMeasures && lang === 'zh') && HALF[lang].exec(ahead(text, end));
    if (half) { value += 0.5; end += half[0].length; }
    const measure = countMeasures && MEASURE_AT[lang].exec(ahead(text, end));
    const found = measure || UNIT_AT[lang].exec(ahead(text, end));
    if (found) {
      unit = measure ? MEASURES[lang][found.slice(1).findIndex(group => group !== undefined)][1] : unitOf(lang, found);
      end += found[0].length;
      const qian = unit === 'liang' && !half ? QIAN_AFTER_LIANG[lang].exec(ahead(text, end)) : null;
      if (qian) { value += Number(qian[1]) / 10; end += qian[0].length; }
      else if (!half && (half = HALF_AFTER_UNIT[lang].exec(ahead(text, end)))) { value += 0.5; end += half[0].length; }
    }
    if (unit === 'c' && !negative) { const below = BELOW_ZERO[lang].exec(ahead(text, end)); if (below) { negative = true; end += below[0].length; } }
    if (negative) value = -value;
    // Reasons name a fraction as written ("1/3"), any other value as a number.
    return Number.isFinite(value) ? { value, unit, end, label: match[0].includes('/') && Math.abs(value) === numberValue(match[0], lang) ? `${negative ? '-' : ''}${match[0]}` : String(value) } : null;
  };
  // Numbers of a ratio (a:b, 3比7 in Chinese) are left to the ratio check; "to" between numbers stays a range.
  const ratioSep = lang === 'zh' ? '(?::|比)' : ':';
  const RATIO_BEFORE = new RegExp(`\\d\\s*${ratioSep}\\s*[-−]?$`, 'u'), RATIO_AFTER = new RegExp(`^\\s*${ratioSep}\\s*[-−]?\\d`, 'u');
  const ratio = (at, end) => RATIO_BEFORE.test(behind(text, at)) || RATIO_AFTER.test(ahead(text, end));
  numbers.lastIndex = 0;
  for (let match; (match = numbers.exec(text));) {
    const at = match.index, first = ratio(at, at + match[0].length) ? null : read(at);
    if (!first) { numbers.lastIndex = at + match[0].length; continue; }
    let token = { lo: first.value, hi: first.value, unit: first.unit, start: at, end: first.end, labels: [first.label, first.label] };
    // A range "−18 ~ −12" reads its first end as written; a range with a lower end above its upper end is kept as written.
    // A range is one quantity; one unit may serve both ends ("1～2%", "1%～2%", "20 to 30 minutes").
    const rest = ahead(text, first.end);
    const sep = RANGE[lang].exec(rest) ?? (BETWEEN[lang]?.[0].test(behind(text, at)) ? BETWEEN[lang][1].exec(rest) : null);
    const second = sep ? read(first.end + sep[0].length) : null;
    if (second && !ratio(first.end + sep[0].length, second.end) && (first.unit === null || second.unit === null || first.unit === second.unit)) {
      token = { lo: first.value, hi: second.value, unit: first.unit ?? second.unit, start: at, end: second.end, labels: [first.label, second.label] };
    }
    out.push(token);
    numbers.lastIndex = token.end;
  }
  return out;
}

// Chinese numerals need not reappear as digits (五花肉, 八角, 十三香 are names), but they allow a translation to
// write the quantity they state: 半斤 → "half a jin (250 g)", 三四分钟 → "3–4 minutes", 七八成 → "70–80%".
const ZH_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const ZH_SIZE = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
function zhInteger(run) {
  if (!run) return NaN;
  let total = 0, section = 0, digit = null;
  for (const ch of run) {
    if (ch in ZH_DIGIT) { if (digit !== null) return NaN; digit = ZH_DIGIT[ch]; continue; }
    const size = ZH_SIZE[ch];
    if (!size) return NaN;
    if (size === 10000) { total = (total + section + (digit ?? 0)) * size; section = 0; digit = null; continue; }
    section += (digit ?? (size === 10 ? 1 : NaN)) * size; digit = null;
  }
  return total + section + (digit ?? 0);
}
/** Values a numeral run can state: [lo, hi] pairs. */
function zhCandidates(run) {
  const values = [], whole = zhInteger(run.replace(/[几多]$/u, ''));
  if (Number.isFinite(whole)) values.push([whole, whole]);
  // Neighbouring digits are an estimate: 三四 (3–4), 三五 (3–5), 一两 (1–2), 七八十 (70–80), 一二十 (10–20).
  const estimate = /^([一二两三四五六七八九])([一二两三四五六七八九])([十百千])?$/u.exec(run);
  if (estimate) { const size = ZH_SIZE[estimate[3]] ?? 1; values.push([ZH_DIGIT[estimate[1]] * size, ZH_DIGIT[estimate[2]] * size]); }
  if (/^十[几多]?$/u.test(run)) values.push([10, 19], [10, 20]);
  return values;
}
/** Quantities stated with Chinese numerals, 半 or tenths (成); they only license a translation, never require one. */
function licensed(text) {
  const out = [];
  const unitAfter = at => {
    const window = ahead(text, at), skip = /^(?:多|来|余|几)?/u.exec(window)[0].length, tail = window.slice(skip);
    const found = UNIT_AT.zh.exec(tail);
    if (found) return { unit: unitOf('zh', found), end: at + skip + found[0].length };
    // 七八成 / 七八分熟: tenths, which a translation may give as percent (70–80%).
    return /^(?:成|分(?![钟鐘]))/u.test(tail) ? { unit: '%', end: at + skip + 1, tenths: true } : { unit: null, end: at };
  };
  const push = (lo, hi, after, start) => out.push(after.tenths ? { lo: lo * 10, hi: hi * 10, unit: '%', start, end: after.end }
    : { lo, hi, unit: after.unit, start, end: after.end });
  const runs = [];
  for (const match of text.matchAll(/[零〇一二两三四五六七八九十百千万几多]+|半/gu)) {
    // 一两二钱 is one liang and two qian: a run that states nothing as a whole is read as weights split at 两.
    const parts = match[0].length > 2 && !zhCandidates(match[0]).length ? match[0].split(/(?<=两)/u) : [match[0]];
    let offset = match.index;
    for (const part of parts) { runs.push([part, offset]); offset += part.length; }
  }
  for (const [run, start] of runs) {
    let at = start + run.length;
    let pairs = run === '半' ? [[0.5, 0.5]] : zhCandidates(run);
    // 一两 alone is "one liang"; 一个半 is one and a half.
    if (run.length > 1 && run.endsWith('两')) { const v = zhInteger(run.slice(0, -1)); if (Number.isFinite(v)) out.push({ lo: v, hi: v, unit: 'liang', start, end: at }); }
    const half = run === '半' ? null : /^(?:个|個)?半/u.exec(ahead(text, at));
    if (half) { at += half[0].length; pairs = pairs.map(([lo, hi]) => [lo + 0.5, hi + 0.5]); }
    const after = unitAfter(at);
    // 一斤半: a half after the unit.
    if (after.unit && !after.tenths && /^半/u.test(ahead(text, after.end))) { pairs = pairs.map(([lo, hi]) => [lo + 0.5, hi + 0.5]); after.end += 1; }
    for (const [lo, hi] of pairs) push(lo, hi, after, start);
    // 四到五成, 一至两小时: an explicit range between two numerals.
    const upTo = /^(?:到|至|~|-|–|—)([零〇一二两三四五六七八九十百千万]+)/u.exec(ahead(text, at));
    if (upTo) {
      const last = unitAfter(at + upTo[0].length);
      for (const [lo] of pairs) for (const [hi] of zhCandidates(upTo[1])) push(lo, hi, last, start);
    }
  }
  // 8成油温, 7到8成熟: Arabic tenths.
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)(?:\s*(?:~|-|–|—|至|到)\s*(\d+(?:\.\d+)?))?\s*(?:成|分(?![钟鐘]))/gu)) {
    const lo = Number(match[1]) * 10;
    out.push({ lo, hi: match[2] ? Number(match[2]) * 10 : lo, unit: '%', start: match.index, end: match.index + match[0].length });
  }
  return out;
}
/** 1斤2两 / "1 jin 2 liang" / 1两2钱 is one weight (600 g, 60 g), so a conversion may restate the sum. */
function compounds(list, text) {
  const single = q => q.unit && UNIT[q.unit][0] === 'mass' && q.lo === q.hi;
  const starts = new Map();
  for (const q of list) if (single(q)) starts.set(q.start, [...(starts.get(q.start) ?? []), q]);
  const out = [];
  const extend = (last, grams) => {
    const next = last.end + (/^\s*/.exec(text.slice(last.end, last.end + 8))[0].length);
    for (const q of starts.get(next) ?? []) {
      if (UNIT[q.unit][1] >= UNIT[last.unit][1]) continue;
      out.push({ lo: grams + q.lo * UNIT[q.unit][1], hi: grams + q.lo * UNIT[q.unit][1], unit: 'g' });
      extend(q, grams + q.lo * UNIT[q.unit][1]);
    }
  };
  for (const q of list) if (single(q)) extend(q, q.lo * UNIT[q.unit][1]);
  return out;
}
const sameQuantity = (a, b) => a.unit === b.unit && near(a.lo, b.lo) && near(a.hi, b.hi);
const render = q => { const [lo, hi] = q.labels ?? [String(q.lo), String(q.hi)]; return `${q.lo === q.hi ? lo : `${lo}-${hi}`}${q.unit === 'c' ? '°C' : q.unit ?? ''}`; };
const decimals = value => (String(value).split('.')[1] ?? '').length;
/** t restates q in another unit of the same dimension, rounded no further than t is written. */
function converts(t, q) {
  if (!q.unit || !t.unit || q.unit === t.unit || UNIT[q.unit][0] !== UNIT[t.unit][0] || !CONVERTIBLE.has(UNIT[t.unit][0])) return false;
  const factor = UNIT[q.unit][1] / UNIT[t.unit][1];
  return [[t.lo, q.lo], [t.hi, q.hi]].every(([written, exact]) => Math.abs(written - exact * factor) + 1e-9 < 0.5 * 10 ** -decimals(written));
}
/** "1 jin = 500 g": the definition of a unit, true by itself. */
const defines = (a, b, between) => a.unit && b.unit && a.lo === a.hi && near(a.lo, 1) && b.lo === b.hi && DEFINITION.test(between) &&
  UNIT[a.unit][0] === UNIT[b.unit][0] && CONVERTIBLE.has(UNIT[a.unit][0]) && near(b.lo, UNIT[a.unit][1] / UNIT[b.unit][1]);

function quantityIssues(source, text, lang) {
  const plain = sourceText(source), translated = translationAscii(text);
  const required = quantities(plain, 'zh'), written = quantities(translated, lang);
  const issues = [], used = new Set();
  for (const want of required) {
    const at = written.findIndex((got, i) => !used.has(i) && sameQuantity(got, want));
    if (at >= 0) { used.add(at); continue; }
    const ends = want.lo === want.hi ? [[want.lo, want.labels[0]]] : [[want.lo, want.labels[0]], [want.hi, want.labels[1]]];
    const absent = ends.filter(([v]) => !written.some(got => near(got.lo, v) || near(got.hi, v)));
    if (absent.length) absent.forEach(([, label]) => issues.push(`number_missing:${label}`));
    else issues.push(`quantity_missing:${render(want)}`);
  }
  // A missing quantity explains the error; anything added in its place is not reported a second time.
  if (issues.length) return issues;
  // An added quantity with a unit must repeat one the Chinese states, convert one, or define a unit.
  const stated = licensed(plain);
  const allowed = [...required, ...stated, ...compounds(required, plain), ...compounds(stated, plain)];
  const convertible = [...allowed, ...compounds(written, translated)];
  const defined = new Set();
  for (let i = 0; i + 1 < written.length; i++) {
    if (defines(written[i], written[i + 1], translated.slice(written[i].end, written[i + 1].start))) defined.add(i).add(i + 1);
  }
  written.forEach((got, i) => {
    if (used.has(i) || !got.unit || defined.has(i) || allowed.some(q => sameQuantity(got, q)) || convertible.some(q => converts(got, q))) return;
    issues.push(`quantity_unverified:${render(got)}`);
  });
  return issues;
}

// ---- Counted kitchen measures -----------------------------------------------------------------------------------
// Only a numeral immediately attached to a known measure makes a count mandatory. A spoon of unspecified
// capacity must stay unspecified. None of these measures has a conversion to grams or millilitres.
const MEASURES = {
  zh: [['把', 'handful'], ['勺|匙', 'spoon'], ['片(?![一二三四五六七八九十])', 'slice'], ['瓣', 'clove'], ['杯', 'cup'], ['碗', 'bowl'],
    ['[头頭]', 'head'], ['[个個颗只根朵粒块条张](?!半|小时)', 'item']],
  en: [['handfuls?|bunch(?:es)?', 'handful'], ['spoon(?:ful)?s?|spoonsful', 'spoon'], ['slices?|pieces?|leaves|leaf', 'slice'],
    ['cloves?|segments?', 'clove'], ['heads?|bulbs?', 'head'], ['cup(?:ful)?s?', 'cup'], ['bowl(?:ful)?s?', 'bowl']],
  uk: [['жмен\\p{L}*|пуч(?:ок|к\\p{L}*)', 'handful'], ['лож(?:к\\p{L}*|ок)', 'spoon'],
    ['скиб\\p{L}*|шмат\\p{L}*|лист\\p{L}*', 'slice'], ['зуб(?:чик|ц)\\p{L}*|част(?:оч)?к\\p{L}*|часточок', 'clove'],
    ['гол[оі]в(?:к\\p{L}*|ок|ці)', 'head'], ['чаш\\p{L}*|склян\\p{L}*', 'cup'], ['мис(?:к\\p{L}*|ок)', 'bowl']],
};
const MODIFIER = {
  zh: '[小大满滿]?',
  en: '(?:(?:a|of|whole|small|large|big|generous|scant|heaped|heaping|level|full|extra|more|thin|thick|lemon|bay|garlic|ginger)\\s+){0,3}',
  uk: '(?:(?:ціл|маленьк|невелик|велик|добр|повн|неповн|тонк|товст|лимонн|лавров|часников|імбирн)\\p{L}*\\s+){0,3}',
};
const measureForm = lang => MODIFIER[lang] + alternatives(MEASURES[lang]) + (lang === 'zh' ? '' : E);
const MEASURE_AT = Object.fromEntries(['zh', 'en', 'uk'].map(lang => [lang, new RegExp('^\\s*' + measureForm(lang), 'iu')]));
const HAS_MEASURE = new RegExp(measureForm('zh') + '|[克升]|公斤', 'u');
const MEASURE_NOUN = Object.fromEntries(['en', 'uk'].map(lang => [lang,
  new RegExp('(?<!\\p{L})' + MODIFIER[lang] + '(?:' + MEASURES[lang].map(([form]) => form).join('|') + ')' + E, 'giu')]));
const FIXED_SPOON = {
  en: /\b(?:(?:table|tea)[\s-]*spoon(?:ful)?s?|tbsp|tsp)\b/iu,
  uk: /(?:столов|чайн)\p{L}*\s+лож|(?:ст|ч)\.\s*л\./iu,
};
const METRIC = new Set(['g', 'kg', 'mg', 'ml', 'l']);
const COUNT_UNITS = new Set(MEASURES.zh.map(([, unit]) => unit));

function chineseMeasures(source) {
  // Another/the same bowl is a container. A Chinese numeral in a name such as 五花肉 has no attached measure.
  const plain = sourceText(source).replace(/兩/gu, '两')
    .replace(/([一二两三四五六七八九十]{1,5})[个個]半/gu, (match, n, offset, value) =>
      MEASURE_AT.zh.test(ahead(value, offset + match.length)) ? String(zhInteger(n) + 0.5) : match)
    .replace(/(?:([一二两三四五六七八九十]{1,5})又)?([一二三四五六七八九十]{1,5})分之([一二三四五六七八九十]{1,5})/gu,
      (_, whole, denominator, numerator) => String((whole ? zhInteger(whole) : 0) + zhInteger(numerator) / zhInteger(denominator)));
  return plain.replace(/(?<![第零〇一二两三四五六七八九十百千万])(?:[零〇一二两三四五六七八九十百千万]+|半)/gu, (run, offset) => {
    const tail = ahead(plain, offset + run.length);
    if (!MEASURE_AT.zh.test(tail) && !/^\s*(?:[毫千]?[克升]|公斤|[~–—到至-])/u.test(tail)) return run;
    if (run === '一' && /[另同每]/u.test(plain[offset - 1])) return run;
    if (run === '半') return '0.5';
    const pair = zhCandidates(run)[0];
    return !pair ? run : pair[0] === pair[1] ? String(pair[0]) : pair.join('–');
  });
}

const MEASURE_WORDS = {
  en: { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100 },
  uk: { нуль: 0, один: 1, одна: 1, одну: 1, однієї: 1, одного: 1, два: 2, дві: 2, двох: 2,
    три: 3, трьох: 3, чотири: 4, чотирьох: 4, "п'ять": 5, "п'яти": 5, шість: 6, шести: 6, сім: 7, вісім: 8, "дев'ять": 9,
    десять: 10, одинадцять: 11, дванадцять: 12, тринадцять: 13, чотирнадцять: 14, "п'ятнадцять": 15, шістнадцять: 16,
    сімнадцять: 17, вісімнадцять: 18, "дев'ятнадцять": 19, двадцять: 20, тридцять: 30, сорок: 40, "п'ятдесят": 50,
    шістдесят: 60, сімдесят: 70, вісімдесят: 80, "дев'яносто": 90, сто: 100, двісті: 200, триста: 300, чотириста: 400,
    "п'ятсот": 500, шістсот: 600, сімсот: 700, вісімсот: 800, "дев'ятсот": 900, тисяча: 1000,
    півтори: 1.5, півтора: 1.5, пів: 0.5, половина: 0.5, половину: 0.5 },
};

const TENS_AND_ONES = Object.fromEntries(Object.entries(MEASURE_WORDS).map(([lang, words]) => {
  const digits = Object.keys(words).filter(w => words[w] >= 1 && words[w] <= 9 && Number.isInteger(words[w]));
  const tens = Object.keys(words).filter(w => words[w] >= 20 && words[w] <= 90 && words[w] % 10 === 0);
  return [lang, new RegExp(B + '(' + tens.join('|') + ')[ -](' + digits.join('|') + ')' + E, 'gu')];
}));

function translatedMeasures(text, lang) {
  // Normalize only a working copy. The shared numeric parser still handles fractions, decimal commas and ranges.
  const words = MEASURE_WORDS[lang];
  let plain = translationAscii(text).toLowerCase().replace(/[’ʼ]/gu, "'")
    .replace(TENS_AND_ONES[lang], (_, tens, ones) => String(words[tens] + words[ones]))
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine) (hundred|thousand)\b/gu,
      (_, digit, scale) => String(MEASURE_WORDS.en[digit] * (scale === 'hundred' ? 100 : 1000)))
    .replace(/[\p{L}']+/gu, word => Object.hasOwn(words, word) ? String(words[word]) : word)
    .replace(/(?<=\d)\s+(?:and a half\b|з половиною(?!\p{L})|½|1\/2(?!\d))/gu, '½')
    .replace(/(?<!and a )\bhalf\b|(?<!\d)½/gu, '0.5')
    .replace(/(?<=\d)-(?=\p{L})/gu, ' ')
    .replace(/(?<=\d)\s+(?:or|або|чи)\s+(?=\d)/gu, '–');
  if (lang === 'en') plain = plain.replace(/\ba\s+/gu, (article, offset) => {
    const unit = UNIT_AT.en.exec(ahead(plain, offset + article.length));
    if (!unit || !METRIC.has(unitOf('en', unit))) return article;
    return /[\d½]\s*$/u.test(behind(plain, offset)) ? '' : '1 ';
  });
  // Ukrainian has no indefinite article (жменя часнику). Never insert a one between a number and its noun.
  const implied = new Set();
  const normalized = plain.replace(MEASURE_NOUN[lang], (noun, offset) => {
    const before = behind(plain, offset);
    if (/[\d½]\s*$/u.test(before) || /(?:чайн\p{L}*|столов\p{L}*|кілька|декілька|багато|few|several|many)\s*$/u.test(before)) return noun;
    if (lang === 'en' && /s$/u.test(noun)) return noun;
    if (lang === 'uk' && /(?:ів|ок|ь|і|и)$/u.test(noun) && !/(?:листок|пучок|шматок)$/u.test(noun) && !/по\s*$/u.test(before)) return noun;
    implied.add(offset + 2 * implied.size); // each earlier insertion added "1 " to the normalized text
    return '1 ' + noun;
  });
  return { normalized, implied };
}

function measureIssues(source, text, lang, field, numericIssues) {
  if (field === 'title' || !HAS_MEASURE.test(source)) return numericIssues;
  const plain = chineseMeasures(source.trim());
  const countItems = ['name', 'original', 'amount'].includes(field);
  const checked = q => {
    // 两头切掉 means to trim both ends. Only count heads for garlic or a standalone measure.
    if (q.unit === 'head') return /^\s*大?蒜/u.test(ahead(plain, q.end)) ||
      (countItems && q.end === plain.length && /^(?:大?蒜)?\s*$/u.test(plain.slice(0, q.start)));
    return q.unit === 'item' ? countItems : COUNT_UNITS.has(q.unit) || METRIC.has(q.unit);
  };
  const required = quantities(plain, 'zh', true).filter(checked);
  if (!required.length) return numericIssues;
  const { normalized, implied } = translatedMeasures(text, lang);
  // A written-out number may satisfy a digit only when its entire measure is also checked below.
  if (numericIssues.length && (!numericIssues.every(issue => issue.startsWith('number_missing:')) ||
      !quantities(sourceText(source), 'zh', true).every(checked) || quantityIssues(source, normalized, lang).length)) return numericIssues;
  if ((countItems || required.some(q => q.unit === 'spoon')) && FIXED_SPOON[lang].test(text) && !/[茶汤][勺匙]/u.test(source)) return ['spoon_size_inferred'];
  const written = quantities(normalized, lang, true), used = new Set(), firstMention = new Map(), issues = [];
  for (const want of required) {
    // A second estimate can omit the repeated noun (“3 or 4 leaves, also says 2 or 3”).
    const at = written.findIndex((got, i) => {
      if (used.has(i)) return false;
      if (sameQuantity(got, want) || (METRIC.has(want.unit) && METRIC.has(got.unit) && converts(got, want))) return true;
      if (!near(got.lo, want.lo) || !near(got.hi, want.hi)) return false;
      if (want.unit === 'item') return !got.unit || ['slice', 'clove', 'head'].includes(got.unit);
      return !got.unit && want.lo !== want.hi && firstMention.get(want.unit) < i;
    });
    if (at < 0) issues.push('measure_missing:' + render(want));
    else {
      used.add(at);
      if (!firstMention.has(want.unit)) firstMention.set(want.unit, at);
    }
  }
  const [first] = required;
  const standalone = first.start === 0 && first.end === plain.length;
  if (!issues.length && (countItems || standalone)) {
    const extra = written.filter((q, i) => !used.has(i));
    // In a longer amount, a bare noun such as "per bowl" or "final segment" need not be another dose.
    const added = extra.some(q => {
      const inParens = /\(\s*$/u.test(behind(normalized, q.start)) && /^\s*\)/u.test(ahead(normalized, q.end));
      if (!q.unit) return inParens;
      return COUNT_UNITS.has(q.unit) && (field === 'name' || standalone || inParens || !implied.has(q.start));
    });
    if (added) issues.push('measure_added');
    // Run spelled-out weights and volumes through the same conversion and unit-definition checks as digits.
    if (extra.some(q => METRIC.has(q.unit))) issues.push(...quantityIssues(source, normalized, lang));
  }
  return issues;
}

/** Problems with one translation; an empty list means it may be written. */
export function checkTranslation({ field, source, text, lang }) {
  if (typeof text !== 'string' || !text.trim()) return ['empty'];
  const issues = [];
  if (text.length > 20000 || text.length > source.length * 12 + 80) issues.push('too_long');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) issues.push('control_character');
  if (HAN.test(text)) issues.push('untranslated_chinese');
  const numericIssues = quantityIssues(source, text, lang);
  issues.push(...(issues.length ? numericIssues : measureIssues(source, text, lang, field, numericIssues)));
  issues.push(...ratioIssues(source, text, lang));
  const negating = source.replace(ZH_NOT_NEGATION, '');
  if (NEGATION.zh.test(negating) && !NEGATION[lang].test(text)) issues.push('negation_missing');
  if (UNCERTAIN.zh.test(negating) && !UNCERTAIN[lang].test(text) && !NEGATION[lang].test(text)) issues.push('uncertainty_missing');
  if (field === 'title' && text.includes('\n')) issues.push('title_lines');
  return [...new Set(issues)];
}
