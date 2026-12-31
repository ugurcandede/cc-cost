import { stripVTControlCharacters, styleText } from 'node:util';
import type { Dict } from '../i18n/index.ts';

type Style = Parameters<typeof styleText>[0];
// Paints text, or leaves it plain: made once per run from `io.color` and passed to whatever paints
export type Painter = (style: Style, text: string) => string;
// styleText would otherwise decide by process.stdout and NO_COLOR itself: that decision is the caller's
export const painter = (color: boolean): Painter =>
    color ? (style, text) => styleText(style, text, { validateStream: false }) : (_style, text) => text;

// Marks what rests on something not verified yet (third-party Team prices, a guessed file location):
// "beta" in yellow wherever it shows, plain in CSV and JSON
export const BETA = 'beta';
export const beta = (paint: Painter) => paint('yellow', BETA);
// A cell's plain text with every "beta" in it painted
export const markBeta = (paint: Painter, text: string) => text.replace(/\bbeta\b/g, () => beta(paint));

// Separators follow en-US in every language: '.' as thousands separator next to '$' reads as decimals.
export const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const int = (n: number) => Math.round(n).toLocaleString('en-US');
// A price in $ per million tokens, as the pricing table prints it: no float noise from the fast mode multipliers
export const rate = (n: number) => String(+n.toFixed(4));
export const pct = (part: number, whole: number) => (whole ? ((part / whole) * 100).toFixed(1) : '0.0') + '%';

// The calendar day ("2026-12-20") and the time ("13:32") of a moment in a time zone
function dayAndTime(d: Date, timeZone: string) {
    const opts = { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', opts).formatToParts(d).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
// A calendar day as the terminal shows it: "20 Dec" ("20 Ara"), with the year when it is not now's; text that is
// not a day (a folder named by hand) as it is
export function shortDay(day: string, now: Date, t: Dict, timeZone = 'UTC'): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day || '–';
    const [y, m, d] = day.split('-').map(Number) as [number, number, number];
    const month = new Intl.DateTimeFormat(t.locale, { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
    return `${d} ${month}` + (String(y) === dayAndTime(now, timeZone).day.slice(0, 4) ? '' : ` ${y}`);
}
// A moment as the terminal shows it, in the time zone: "today 13:32", "yesterday 19:43", else "30 Oct 21:27";
// text that is not a date (a header written by hand) as it is
export function shortDate(iso: string, now: Date, t: Dict, timeZone: string): string {
    if (Number.isNaN(Date.parse(iso))) return iso || '–';
    const at = dayAndTime(new Date(iso), timeZone);
    const today = dayAndTime(now, timeZone).day;
    // the day before by the calendar: a day is not always 24 hours long
    const [y, m, d] = today.split('-').map(Number) as [number, number, number];
    const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
    const day = at.day === today ? t.today : at.day === yesterday ? t.yesterday : shortDay(at.day, now, t, timeZone);
    return `${day} ${at.time}`;
}
// A path under the home folder with ~ for it; on Windows by either slash and in any case
export function tilde(p: string, home: string): string {
    const windows = /^[a-z]:/i.test(home);
    const norm = (s: string) => (windows ? s.replace(/\\/g, '/').toLowerCase() : s).replace(/\/+$/, '');
    const h = norm(home);
    const q = norm(p);
    return q === h || q.startsWith(h + '/') ? '~' + p.slice(h.length) : p;
}

export function tokens(n: number): string {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
}

// Plain-text table. Columns after the first are right-aligned unless `left` says otherwise;
// styling is applied after padding so ANSI codes don't skew the widths.
export function table(paint: Painter, head: string[], body: string[][], opts: { foot?: string[]; left?: number[]; dim?: Set<number> } = {}): string {
    const all = [head, ...body, ...(opts.foot ? [opts.foot] : [])];
    // widths by what shows, so a painted cell (a yellow "beta") lines up like any other
    const shown = (s: string) => stripVTControlCharacters(s).length;
    const width = head.map((_, i) => Math.max(...all.map((r) => shown(r[i] ?? ''))));
    const left = new Set([0, ...(opts.left ?? [])]);
    const pad = (cell: string, i: number) => ' '.repeat(Math.max(0, width[i]! - shown(cell)));
    const line = (r: string[]) => r.map((cell, i) => (left.has(i) ? cell + pad(cell, i) : pad(cell, i) + cell)).join('  ').trimEnd();
    const rule = width.map((w) => '─'.repeat(w)).join('  ');
    const out = [paint('bold', line(head)), paint('dim', rule)];
    body.forEach((r, i) => out.push(opts.dim?.has(i) ? paint('dim', line(r)) : line(r)));
    if (opts.foot) out.push(paint('dim', rule), paint('bold', line(opts.foot)));
    return out.join('\n');
}
