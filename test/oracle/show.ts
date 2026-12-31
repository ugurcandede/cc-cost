import { en } from '../../src/i18n/en.ts';

// The oracle's numbers written the way the page writes them, typed here rather than taken from src/dashboard/format.ts:
// money at 2 places with thousands separators, shares and multiples at 1, tokens in K and M at 1 place.

export const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const int = (n: number) => Math.round(n).toLocaleString('en-US');
export const pct = (share: number) => (share * 100).toFixed(1) + '%';
export const times = (x: number | null) => (x === null ? '–' : x.toFixed(1) + '×');
export const tokens = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));
export const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));
export const plural = (forms: { one: string; other: string }, n: number) => fill(n === 1 ? forms.one : forms.other, { n });
export const hm = (min: number) => fill(en.dash.ov.hm, { h: Math.floor(min / 60), m: min % 60 });
