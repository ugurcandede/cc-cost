// Amounts, shares, token counts and multiples as the terminal writes them, in en-US in every language (src/cli/format.ts
// and reports.ts, which the page cannot import: they use node:util). test/dashboard/format.test.ts holds them together.
import { locale, type Lang } from './i18n.ts';

export const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const int = (n: number) => Math.round(n).toLocaleString('en-US');
// a price in $ per million tokens, as the terminal's pricing table prints it
export const rate = (n: number) => String(+n.toFixed(4));
// a share already in percent
export const pct = (n: number) => n.toFixed(1) + '%';
export function tokens(n: number): string {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
}
export const times = (n?: number) => (n === undefined ? '–' : n.toFixed(1) + '×');

const date = (lang: Lang, d: string, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale(lang), { ...opts, timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
// "December 9" / "9 Aralık"
export const dayMonth = (lang: Lang, d: string) => date(lang, d, { day: 'numeric', month: 'long' });
// "Dec 9" / "9 Ara"
export const dayShort = (lang: Lang, d: string) => date(lang, d, { day: 'numeric', month: 'short' });
// "Sun" / "Paz"
export const weekday = (lang: Lang, d: string) => date(lang, d, { weekday: 'short' });
// "December" / "Aralık"
export const monthName = (lang: Lang, d: string) => date(lang, d, { month: 'long' });
// "December 1 – 20, 2026", or one day
export const dateRange = (lang: Lang, from: string, to: string) => {
    const fmt = new Intl.DateTimeFormat(locale(lang), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const day = (d: string) => new Date(d + 'T00:00:00Z');
    return from < to ? fmt.formatRange(day(from), day(to)) : fmt.format(day(from));
};
// "Dec 9", with the year when it is not this year's: "Dec 9, 2025"
export const shortDay = (lang: Lang, d: string, today: string) => date(lang, d, { day: 'numeric', month: 'short', ...(d.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }) });
// "Sep 12 – Dec 20", as shortDay writes each day; one day alone
export const shortRange = (lang: Lang, from: string, to: string, today: string) =>
    from === to ? shortDay(lang, from, today) : `${shortDay(lang, from, today)} – ${shortDay(lang, to, today)}`;
