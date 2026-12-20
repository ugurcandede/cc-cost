// The texts of a language, held by the caller (the command's context) instead of a global.
import { en, type Dict } from './en.ts';
import { tr } from './tr.ts';

export type { Dict };

export const LANGS: Record<string, Dict> = { en, tr };

// English for a language there are no texts for
export const texts = (lang: string): Dict => LANGS[lang] ?? en;

// A text with its {placeholders} filled; a pair of forms by the count `n`: `one` for 1, `other` for any other
export const fill = (text: string | { one: string; other: string }, vars: Record<string, string | number> = {}) =>
    (typeof text === 'string' ? text : vars.n === 1 ? text.one : text.other).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
