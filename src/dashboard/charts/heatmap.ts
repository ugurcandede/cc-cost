// The weekday × hour heat map (prototype Limits.dc.html): a row per weekday from Monday, a cell per hour, darker as it
// cost more (the artboard's five steps: the cell's share of the costliest, rounded to a quarter; a cell that rounds to
// nothing stays blank). The cells are one tab stop (bars.ts): the arrow keys move along a
// row and between rows, and the cell hovered or focused is named below the map, else the costliest one.
import { h } from 'preact';
import { shiftDay } from '../../core/view.ts';
import { usd, weekday } from '../format.ts';
import { fill, type Lang, type Texts } from '../i18n.ts';
import { pad } from '../parts.ts';
import { useBars } from './bars.ts';

export interface HeatmapProps {
    t: Texts;
    lang: Lang;
    heat: number[][]; // cost by weekday (Monday first) and hour, as view.limits() gives it
    max: number;
}

const MONDAY = '2024-01-01';

export function Heatmap({ t, lang, heat, max }: HeatmapProps) {
    const cells = heat.flat();
    const keys = useBars(cells.length, '.heat-grid', '.cell', 24);
    if (!max) return h('p', { class: 'muted' }, t.ov.noUsage);
    const day = (d: number) => weekday(lang, shiftDay(MONDAY, d));
    const label = (i: number) => `${day(Math.floor(i / 24))} ${pad(i % 24)}:00–${pad((i + 1) % 24)}:00: ${usd(cells[i]!)}`;
    const shown = keys.shown;
    return h('figure', { class: 'heat' },
        h('div', { class: 'heat-scroll' },
            h('div', { class: 'heat-grid', role: 'group', 'aria-label': t.lm.heatLabel, onMouseLeave: keys.onMouseLeave },
                h('span', { 'aria-hidden': 'true' }),
                heat[0]!.map((_, hr) => h('span', { class: 'hour', 'aria-hidden': 'true' }, hr % 3 ? '' : pad(hr))),
                heat.map((row, d) => [
                    h('span', { class: 'day', 'aria-hidden': 'true' }, day(d)),
                    row.map((v, hr) => {
                        const i = d * 24 + hr;
                        return h('span', {
                            class: `cell q${Math.round((v / max) * 4)}${shown === i ? ' on' : ''}`, role: 'img', 'aria-label': label(i), ...keys.bar(i),
                        });
                    }),
                ]))),
        h('p', { class: 'readout', 'aria-live': 'polite' }, shown === undefined ? fill(t.lm.busiest, { cell: label(cells.indexOf(max)) }) : label(shown)));
}
