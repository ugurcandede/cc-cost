// The daily cost chart (prototype DailyChart.dc.html): one bar per day, stacked by model, account, project or machine
// (a radio group above it) in the legend's order, drawn as SVG at the width it is given (at least MIN_WIDTH). The bars
// are one tab stop (bars.ts): the arrow keys, Home and End move between them, and the day hovered or focused shows its
// breakdown. A model's color comes from colorOf, the others' from seriesColor, both counted over all the data so a
// filter never moves them; a fast mode and the rest of the keys are hatched.
import { h } from 'preact';
import type { PricedRow } from '../../core/aggregate.ts';
import { colorOf, OTHER, seriesColor, SPLITS, type Color, type overview, type Split } from '../../core/view.ts';
import { dayShort, usd, weekday } from '../format.ts';
import { fill, type Lang, type Texts } from '../i18n.ts';
import { Radios } from '../parts.ts';
import { useBars } from './bars.ts';

export const HEIGHT = 230; // the bars' area
const AXIS = 44; // the amounts on the left
const TICKS = 26; // the dates below
const GAP = 2; // between a bar's segments
export const MIN_WIDTH = 240;
const EDGE = 70; // half the peak label's width, about

export interface DailyProps {
    t: Texts;
    lang: Lang;
    dark: boolean;
    width: number; // the figure's, measured by the page; nothing is drawn at 0
    daily: ReturnType<typeof overview>['daily'];
    seen: string[]; // Selection.seen
    rows: PricedRow[]; // all the data's (Selection.data.rows), which the other splits' colors are counted over
    peak?: { d: string; ratio: number };
    empty: string; // what it says without usage
    intro?: boolean; // the page's first opening: the bars rise (style.css)
    onSplit(split: Split): void;
}

// The smallest grid step of 1, 2, 2.5 or 5 times a power of ten whose four steps clear the tallest bar by a tenth
export function gridStep(max: number): number {
    const raw = (Math.max(max, 0.01) * 1.1) / 4;
    const p = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].find((k) => k * p >= raw)! * p;
}

// A bar's top segment: its upper corners rounded
const topBar = (x: number, y: number, w: number, hgt: number) => {
    const r = Math.min(4, w / 2, hgt);
    return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
};

// A color in the theme, and its CSS background: the hatch over the color when hatched
const paint = ({ color, hatch }: { color: Color; hatch: boolean }, dark: boolean) => {
    const c = dark ? color.dark : color.light;
    return { color: c, hatch, css: hatch ? `repeating-linear-gradient(45deg, rgba(255,255,255,.6) 0 1.5px, transparent 1.5px 4px), ${c}` : c };
};
// A model's
export const swatch = (model: string, seen: string[], dark: boolean) => paint(colorOf(model, seen), dark);

export function DailyChart(p: DailyProps) {
    const { t, lang, width, daily } = p;
    const keys = useBars(daily.days.length, 'svg', 'g.day');
    const hover = keys.shown;
    const { split } = daily;
    const colors = new Map(daily.keys.map((k) => [k, split === 'model' ? swatch(k, p.seen, p.dark) : paint(seriesColor(split, k, p.rows), p.dark)]));
    const names = new Map(daily.keys.map((k, i) => [k, k === OTHER ? t.ov.other : daily.names[i]!]));
    const totals = daily.keys.map((m) => daily.days.reduce((a, d) => a + (d.parts[m] ?? 0), 0));
    const caption = h('figcaption', null,
        h('div', { class: 'chart-head' },
            h('span', { class: 'chart-title' }, t.ov.chart),
            h(Radios<Split>, { label: t.ov.splitBy, cls: 'splits', value: split, onPick: p.onSplit, items: SPLITS.map((k) => ({ key: k, content: t.ov.splits[k] })) })),
        daily.keys.length > 0 && h('span', { role: 'list', 'aria-label': t.ov.legends[split], class: 'legend' },
            daily.keys.map((m, i) => h('span', { role: 'listitem' },
                h('span', { class: 'swatch', 'aria-hidden': 'true', style: { background: colors.get(m)!.css } }),
                h('span', null, names.get(m)), h('span', { class: 'muted' }, usd(totals[i]!))))));
    if (!daily.keys.length) return h('figure', { class: 'daily' }, caption, h('p', { class: 'empty' }, p.empty));
    if (!width) return h('figure', { class: 'daily' }, caption);

    const n = daily.days.length;
    const W = Math.max(width, MIN_WIDTH);
    const step = gridStep(Math.max(...daily.days.map((d) => d.total)));
    const top = step * 4;
    const y = (v: number) => (v / top) * HEIGHT;
    const slot = (W - AXIS) / n;
    const gap = Math.min(4, slot / 4);
    const barW = slot - gap;
    const left = (i: number) => AXIS + i * slot + gap / 2;
    const center = (i: number) => AXIS + (i + 0.5) * slot;
    // every day up to a week; past that one date a week, further apart when the days are narrow
    const every = n <= 7 ? 1 : 7 * Math.ceil(64 / (7 * slot));
    const label = (d: string) => `${dayShort(lang, d)} ${weekday(lang, d)}`;

    const bars = daily.days.map((day, i) => {
        const parts = daily.keys.filter((m) => day.parts[m]);
        let base = HEIGHT;
        const segs = parts.flatMap((m, k) => {
            const v = day.parts[m]!, hgt = y(v), at = base - hgt, c = colors.get(m)!;
            base = at;
            const last = k === parts.length - 1;
            // a lower segment leaves a gap of the paper's color above it
            const d = last ? topBar(left(i), at, barW, hgt) : hgt > GAP ? `M${left(i)},${at + GAP}h${barW}V${at + hgt}h${-barW}Z` : '';
            return d ? [h('path', { d, fill: c.color, 'data-key': m }), c.hatch && h('path', { d, fill: 'url(#daily-hatch)' })] : [];
        });
        return h('g', {
            class: `day${hover === i ? ' on' : ''}`, 'data-cost': day.total, role: 'img', 'aria-label': `${label(day.d)}: ${usd(day.total)}`,
            // the bars' stagger as they rise
            style: { '--i': i }, ...keys.bar(i),
        }, h('rect', { class: 'hit', x: AXIS + i * slot, y: 0, width: slot, height: HEIGHT }), segs);
    });

    const peak = p.peak && daily.days.findIndex((d) => d.d === p.peak!.d);
    // the peak's label centered over its bar, or kept inside the plot near either end
    const peakAt = (i: number) => {
        const x = center(i);
        return x > W - EDGE ? { right: '0px', transform: 'none' } : x < AXIS + EDGE ? { left: `${AXIS}px`, transform: 'none' } : { left: `${x}px` };
    };
    const tip = hover !== undefined && daily.days[hover]!;
    return h('figure', { class: `daily${p.intro ? ' intro' : ''}` }, caption,
        h('div', { class: 'plot', onMouseLeave: keys.onMouseLeave },
            h('svg', { width: W, height: HEIGHT + TICKS, viewBox: `0 0 ${W} ${HEIGHT + TICKS}`, role: 'group', 'aria-label': t.ov.chartLabel },
                h('defs', null, h('pattern', { id: 'daily-hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
                    h('rect', { width: 1.5, height: 4, fill: 'rgba(255,255,255,.6)' }))),
                [0, 1, 2, 3, 4].map((k) => h('g', { class: 'grid', 'aria-hidden': 'true' },
                    h('line', { x1: AXIS, x2: W, y1: HEIGHT - y(k * step), y2: HEIGHT - y(k * step) }),
                    h('text', { x: AXIS - 6, y: HEIGHT - y(k * step) + 4, 'text-anchor': 'end' },
                        '$' + (k * step).toLocaleString('en-US', { maximumFractionDigits: 2 })))),
                bars,
                h('g', { class: 'ticks', 'aria-hidden': 'true' }, daily.days.map((d, i) =>
                    i % every === 0 && h('text', { x: left(i), y: HEIGHT + 18 }, dayShort(lang, d.d))))),
            peak !== undefined && h('span', {
                class: 'peak', 'aria-hidden': 'true',
                style: { ...peakAt(peak), bottom: `${TICKS + y(daily.days[peak]!.total) + 8}px` },
            }, fill(t.ov.peak, { x: p.peak!.ratio.toFixed(1) })),
            tip && h('div', {
                class: 'tip', 'aria-live': 'polite',
                style: { left: `${center(hover!)}px`, transform: hover! > n / 2 ? 'translateX(calc(-100% - 14px))' : 'translateX(14px)' },
            },
                h('p', { class: 'tip-head' }, h('span', null, label(tip.d)), h('span', null, usd(tip.total))),
                daily.keys.filter((m) => tip.parts[m]).map((m) => h('p', null,
                    h('span', { class: 'swatch', style: { background: colors.get(m)!.css } }), h('span', { class: 'name' }, names.get(m)), h('span', null, usd(tip.parts[m]!)))))));
}
