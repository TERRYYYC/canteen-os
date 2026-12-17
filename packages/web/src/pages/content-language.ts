/**
 * Recipe text in an English or Ukrainian page that is still the recorded Chinese (ADR-0013 §3: fall back and mark).
 * Marking never changes the text, keys or saved data: it sets the language for screen readers and shows a cue.
 */
import { LANG_TAG, type Lang } from '../i18n';

const HAN = /\p{Script=Han}/u;
const NOT_TRANSLATED: Record<Lang, string> = { zh: '', en: 'Not translated yet; shown as recorded', uk: 'Ще не перекладено; показано як записано' };

export const untranslated = (text: string | undefined | null, lang: Lang): boolean => lang !== 'zh' && !!text && HAN.test(text);

/** Plain copied text cannot carry a mark: recorded Chinese copied from an English or Ukrainian page says so in words. */
const COPY_NOTE: Record<Lang, string> = { zh: '', en: ' (not translated)', uk: ' (не перекладено)' };
export const markCopied = (text: string, lang: Lang): string => untranslated(text, lang) ? `${text}${COPY_NOTE[lang]}` : text;

export function markContent<T extends HTMLElement>(node: T, text: string | undefined | null, lang: Lang): T {
  if (!untranslated(text, lang)) return node;
  node.setAttribute('lang', LANG_TAG.zh);
  node.setAttribute('title', NOT_TRANSLATED[lang]);
  node.setAttribute('data-untranslated', '');
  node.setAttribute('class', [node.getAttribute('class'), 'content-untranslated'].filter(Boolean).join(' '));
  return node;
}
