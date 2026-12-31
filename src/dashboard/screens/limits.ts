// The limits and plans screen (prototype Limits.dc.html), in the artboard's order: the terminal's plan report (each
// month's cost, its pace over 30 days against every plan, the limit hits, the total, and the report's notes); today's
// 5-hour blocks per account; the limit hits; and the cost by weekday and hour. The figures come from view.limits() for
// the selection. The blocks, the heat map and the limit hits come from hourly data and limit events, which have no
// project: with a project filter they say so.
import { h } from 'preact';
import { localClock } from '../../core/aggregate.ts';
import { isBetaPlan, PLAN_NAMES } from '../../core/plans.ts';
import { hourIndex, limitName, limits, nowIndex, type PlanLine, type Selection } from '../../core/view.ts';
import { LANGS } from '../../i18n/index.ts';
import { useBars } from '../charts/bars.ts';
import { Heatmap } from '../charts/heatmap.ts';
import { dayMonth, monthName, int, times, usd } from '../format.ts';
import { count, fill, type Lang, type Texts } from '../i18n.ts';
import { CLOCK, KEY, pad, planLabel, tableWrap, withNode } from '../parts.ts';

export interface LimitsProps {
    t: Texts;
    lang: Lang;
    sel: Selection;
}

type Figures = ReturnType<typeof limits>;

// "HH:MM" of hours from local midnight
const clockOf = (hours: number) => {
    const m = ((Math.round(hours * 60) % 1440) + 1440) % 1440;
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
};
const note = (sel: Selection, text: string) => sel.partialHours && h('p', { class: 'note' }, text);

function Months({ t, lang, sel, l }: LimitsProps & { l: Figures }) {
    const L = t.lm, P = LANGS[lang]!.plan, C = LANGS[lang]!.col;
    const fig = l.plan;
    const paid = fig.paid.accounts;
    const sponsored = fig.accounts.filter((a) => a.price === 0);
    const unpriced = fig.accounts.filter((a) => a.price === undefined);
    // the month by its name, with its year when it is not this year's
    const name = (m: string) => monthName(lang, m + '-01') + (m.slice(0, 4) === sel.today.slice(0, 4) ? '' : ' ' + m.slice(0, 4));
    // a line of the plan report: days, cost, the cost over 30 days at its pace, the multiple of every plan, the limit hits
    const cells = (x: PlanLine) => [
        h('td', null, int(x.days)), h('td', { class: 'strong', ...KEY }, usd(x.cost)), h('td', null, usd(x.perMonth)),
        x.multiples.map((v) => h('td', null, times(v))),
        h('td', { class: x.hits ? 'crit' : 'muted' }, int(x.hits)),
    ];
    return h('section', { class: 'card months', 'aria-label': L.months },
        h('div', { class: 'card-head' }, h('h2', null, L.months), h('span', { class: 'muted small' }, L.monthsSub)),
        fig.months.length
            ? [
                tableWrap(L.months, h('table', { class: 'tbl' },
                    // the month stays at the left edge and the API equivalent comes before the plans, which may scroll
                    h('thead', null, h('tr', null,
                        h('th', { scope: 'col', ...KEY }, C.month), h('th', { scope: 'col' }, C.days),
                        h('th', { scope: 'col', ...KEY }, t.ov.apiEquivalent), h('th', { scope: 'col' }, C.perMonth),
                        fig.plans.map(([k, price]) => h('th', { scope: 'col' }, PLAN_NAMES[k]!, h('span', { class: 'price' }, ` ($${price})`, isBetaPlan(k) && h('span', { class: 'beta', title: t.betaTitle }, t.beta)))),
                        h('th', { scope: 'col' }, C.limitHits))),
                    h('tbody', null, fig.months.map((m) => h('tr', null, h('th', { scope: 'row', ...KEY }, name(m.month)), cells(m)))),
                    h('tfoot', null, h('tr', null, h('th', { scope: 'row', ...KEY }, C.total), cells(fig.total))))),
                h('div', { class: 'plan-notes' },
                    h('p', null, paid.length === 1
                        ? withNode(fill(P.yours, { price: paid[0]!.price!, multiple: paid[0]!.multiple!.toFixed(1) }), 'plan', planLabel(t, paid[0]!.plan))
                        : paid.length ? fill(P.combined, { n: paid.length, price: fig.paid.price, multiple: fig.paid.multiple!.toFixed(1) }) : P.noPlan),
                    sponsored.length > 0 && h('p', null, fill(P.sponsoredNote, { names: sponsored.map((a) => a.name).join(', ') })),
                    unpriced.length > 0 && paid.length > 0 && h('p', null, fill(P.unpricedNote, { names: unpriced.map((a) => a.name).join(', ') })),
                    fig.onTeam && h('p', null, h('span', { class: 'beta', title: t.betaTitle }, t.beta), ' ', P.betaTeam),
                    h('p', { class: 'muted' }, P.note),
                    note(sel, L.hitsProject)),
            ]
            : h('p', { class: 'muted' }, t.ov.noUsage));
}

function Blocks({ t, sel, l }: LimitsProps & { l: Figures }) {
    const L = t.lm;
    const all = l.lanes.flatMap((lane) => lane.blocks.map((b) => ({ ...b, name: lane.name })));
    const keys = useBars(all.length, '.lanes', '.blk');
    const now = nowIndex(sel.now, sel.timezone) - hourIndex(sel.today, 0);
    const k = localClock(sel.timezone)(sel.now.toISOString());
    const at = (x: number) => `${(Math.min(24, Math.max(0, x)) / 24) * 100}%`;
    const detail = (b: (typeof all)[number]) => [
        `${b.name}, ${clockOf(b.from)}–${clockOf(b.to)}`, usd(b.cost), fill(b.calls === 1 ? t.at.calls.one : t.at.calls.other, { n: int(b.calls) }),
        ...(b.hits ? [count(L.hitCount, b.hits)] : []), ...(b.open ? [L.open] : []),
    ].join(', ');
    const status = [fill(L.now, { time: `${pad(k.h)}:${pad(k.min)}` }), ...all.filter((b) => b.open).map((b) => fill(L.closes, { name: b.name, time: clockOf(b.to) }))].join(' ');
    let i = 0;
    return h('section', { class: 'card blocks', 'aria-label': L.blocks },
        h('h2', null, L.blocks),
        h('p', { class: 'sub' }, L.blocksSub),
        all.length
            ? [
                h('div', { class: 'axis', 'aria-hidden': 'true' }, [0, 6, 12, 18, 24].map((x) => h('span', null, pad(x)))),
                h('div', { class: 'lanes', role: 'group', 'aria-label': L.blocksLabel, onMouseLeave: keys.onMouseLeave },
                    l.lanes.map((lane) => h('div', { class: 'lane' },
                        h('span', { class: 'lane-name', title: lane.name }, lane.name),
                        // the now line first, so the blocks and their labels paint over it
                        h('div', { class: 'track' },
                            h('span', { class: 'now-line', 'aria-hidden': 'true', style: { left: at(now) } }),
                            lane.blocks.map((b) => {
                                const n = i++;
                                return h('span', {
                                    class: `blk${b.open ? ' open' : ''}${b.hits ? ' hit' : ''}${keys.shown === n ? ' on' : ''}`, role: 'img', 'aria-label': detail(all[n]!), title: detail(all[n]!),
                                    style: { left: at(b.from), width: `calc(${at(b.to)} - ${at(b.from)} - 3px)` }, ...keys.bar(n),
                                }, usd(b.cost) + (b.open ? `, ${L.open}` : ''));
                            }))))),
                h('p', { class: 'readout', 'aria-live': 'polite' }, keys.shown === undefined ? status : detail(all[keys.shown]!)),
            ]
            : h('p', { class: 'muted' }, L.noBlocks),
        note(sel, L.hourly));
}

function Hits({ t, lang, sel, l }: LimitsProps & { l: Figures }) {
    const L = t.lm;
    return h('section', { class: 'card hits', 'aria-label': L.hitList },
        h('h2', null, L.hitList),
        l.hits.length
            ? h('ul', null, l.hits.map((x) => h('li', null,
                h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
                    h('path', { d: CLOCK })),
                h('div', null,
                    h('p', { class: 'strong' }, `${x.account}, ${limitName(LANGS[lang]!, x.type)}`),
                    h('p', { class: 'soft' }, `${dayMonth(lang, x.d)} ${x.time}, ${x.machine}`)))))
            : h('p', { class: 'muted' }, L.noHitList),
        note(sel, L.hitsProject));
}

export function Limits({ t, lang, sel }: LimitsProps) {
    const l = limits(sel);
    const args = { t, lang, sel, l };
    return h('div', { class: 'limits' },
        h(Months, args),
        h('div', { class: 'row' }, h(Blocks, args), h(Hits, args)),
        h('section', { class: 'card heat-card', 'aria-label': t.lm.heat },
            h('h2', null, t.lm.heat),
            h('p', { class: 'sub' }, t.lm.heatSub),
            h(Heatmap, { t, lang, heat: l.heat, max: l.max }),
            note(sel, t.lm.hourly)));
}
