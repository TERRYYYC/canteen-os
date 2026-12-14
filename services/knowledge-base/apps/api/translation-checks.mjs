// Checks a machine translation keeps what a cook acts on (ADR-0013 §3): numbers, decimals, ratios,
// percentages, metric units, negation and uncertainty. Shared by the KB write guard and the local job.
// The checks are lenient about wording and strict about facts: a rejected entry is re-translated, never written.
const HAN = /\p{Script=Han}/u;
const FULL_WIDTH = /[０-９．：∶／％]/g;
const WIDE = { '．': '.', '：': ':', '∶': ':', '／': '/', '％': '%' };
export const toAscii = text => text.replace(FULL_WIDTH, ch => WIDE[ch] ?? String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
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
// Metric units only: 斤/两 are traditional and 两 also means "two"; the number check still covers them.
const UNITS = [
  { name: 'g', zh: s => /\d\s*(?:克|g(?![a-z]))/iu.test(s.replace(/千克|公斤|毫克|kg/giu, '')),
    en: new RegExp(`\\d\\s*(?:g|gr|grams?)${E}|${B}grams?${E}`, 'iu'), uk: new RegExp(`\\d\\s*(?:г|гр|грам\\p{L}*)${E}|${B}грам`, 'iu') },
  { name: 'kg', zh: s => /\d\s*(?:千克|公斤|kg(?![a-z]))/iu.test(s),
    en: new RegExp(`kg${E}|${B}kilo`, 'iu'), uk: new RegExp(`кг${E}|${B}кілограм`, 'iu') },
  { name: 'ml', zh: s => /\d\s*(?:毫升|ml(?![a-z]))/iu.test(s),
    en: new RegExp(`ml${E}|${B}millilit`, 'iu'), uk: new RegExp(`мл${E}|${B}мілілітр`, 'iu') },
];
const RATIO = /(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/g;
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Problems with one translation; an empty list means it may be written. */
export function checkTranslation({ field, source, text, lang }) {
  if (typeof text !== 'string' || !text.trim()) return ['empty'];
  const issues = [];
  if (text.length > 20000 || text.length > source.length * 12 + 80) issues.push('too_long');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) issues.push('control_character');
  if (HAN.test(text)) issues.push('untranslated_chinese');
  const pool = numbersIn(text, lang);
  for (const value of numbersIn(source, 'zh')) {
    const at = pool.findIndex(n => Math.abs(n - value) < 1e-9);
    if (at < 0) issues.push(`number_missing:${value}`);
    else pool.splice(at, 1);
  }
  const plain = toAscii(source), translated = toAscii(text);
  if (plain.includes('%') && !/%|percent|відсот/iu.test(text)) issues.push('percent_missing');
  for (const [, a, b] of plain.matchAll(RATIO)) {
    const form = n => lang === 'uk' ? `(?:${escape(n)}|${escape(n.replace('.', ','))})` : escape(n);
    if (!new RegExp(`${form(a)}\\s*(?::|to|до)\\s*${form(b)}`, 'iu').test(translated)) issues.push(`ratio_missing:${a}:${b}`);
  }
  for (const unit of UNITS) if (unit.zh(plain) && !unit[lang].test(text)) issues.push(`unit_missing:${unit.name}`);
  const negating = source.replace(ZH_NOT_NEGATION, '');
  if (NEGATION.zh.test(negating) && !NEGATION[lang].test(text)) issues.push('negation_missing');
  if (UNCERTAIN.zh.test(negating) && !UNCERTAIN[lang].test(text) && !NEGATION[lang].test(text)) issues.push('uncertainty_missing');
  if (field === 'title' && text.includes('\n')) issues.push('title_lines');
  return issues;
}
