// The page's texts: the `dash` part of src/i18n. The page follows the language saved in it, else the browser's, never
// the CLI's `lang` setting.
import { LANGS, fill } from '../i18n/index.ts';
import type { Dict } from '../i18n/index.ts';

export { fill };
export type Lang = 'en' | 'tr';
export type Texts = Dict['dash'];

export const LANG_LIST: Lang[] = ['en', 'tr'];
export const textsOf = (lang: Lang): Texts => LANGS[lang]!.dash;
export const langName = (lang: Lang): string => LANGS[lang]!.langName;
export const locale = (lang: Lang) => (lang === 'tr' ? 'tr-TR' : 'en-US');

// A count with its noun: the form for one, or for any other number
export const count = (forms: { one: string; other: string }, n: number) => fill(n === 1 ? forms.one : forms.other, { n });

// The saved choice, else Turkish for a Turkish browser, else English
export const pickLang = (saved: string | null, browser: string): Lang =>
    LANG_LIST.includes(saved as Lang) ? (saved as Lang) : /^tr/i.test(browser) ? 'tr' : 'en';
