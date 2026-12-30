// The overview (prototype YonD.dc.html), in the artboard's order: the "right now" strip, the receipt, the pace with
// the daily chart and what stands out, then the top models and projects. Everything comes from view.overview() and
// the other view figures for the same selection, so it changes with the period, the account and the filters.
import { h, type ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { daysBetween, localClock } from '../../core/aggregate.ts';
import { CTX_BOUNDS } from '../../core/types.ts';
import { models, overview, planFigures, projects, shiftDay, type Selection, type Split } from '../../core/view.ts';
import { LANGS } from '../../i18n/index.ts';
import { DailyChart } from '../charts/daily.ts';
import { dateRange, dayMonth, int, monthName, pct, times, tokens, usd } from '../format.ts';
import { count, fill, locale, type Lang, type Texts } from '../i18n.ts';
import { CLOCK, cut, head, KEY, noUsage, pad, planLabel, tableWrap, withNode } from '../parts.ts';

export interface OverviewProps {
    t: Texts;
    lang: Lang;
    dark: boolean;
    width: number; // the daily chart's
    room: number; // the screen's
    sel: Selection;
    split: Split; // the daily chart's
    intro?: boolean; // the page's first opening: the bars rise and the total counts up, once the chart has its width
    onSplit(split: Split): void;
}

// The screen's width for each layout (style.css: the receipt's 340 px and the 32 px gap). From WIDE the pace column,
// its four figures in a row of 136 px or more each, sits beside the receipt. Under it the figures take a row of their
// own above both, and the chart and what stands out sit beside the receipt, down to a chart of 400 px. Under NARROW
// the figures still take the full width above, the receipt the full width under them, and the chart and what stands
// out come below it: nothing is left empty beside the receipt.
export const WIDE = 340 + 32 + 640;
export const NARROW = 340 + 32 + 400;

const ICONS = {
    peak: 'M12 8v5M12 16.5v.5M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z',
    context: 'M4 6h16M4 12h10M4 18h6',
    cache: 'M5 12.5l4.5 4.5L19 7.5',
    hits: CLOCK,
};

// "a, b and c" in the page's language, each part a node
function listOf(lang: Lang, items: ComponentChildren[]): ComponentChildren[] {
    let i = 0;
    return new Intl.ListFormat(locale(lang), { type: 'conjunction' }).formatToParts(items.map(() => 'x')).map((part) => (part.type === 'element' ? items[i++] : part.value));
}

function NowStrip({ t, sel, o }: { t: Texts; sel: Selection; o: ReturnType<typeof overview> }) {
    return h('div', { class: 'now', role: 'status', 'aria-label': t.ov.now },
        h('span', { class: 'now-label' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), t.ov.now),
        h('span', null, h('span', { class: 'muted' }, t.ov.today), ' ', h('strong', null, usd(o.today))),
        o.open.length
            ? o.open.map((b) => {
                const minutes = Math.round(b.left * 60);
                const left = fill(t.ov.hm, { h: Math.floor(minutes / 60), m: minutes % 60 });
                // the name, then the meter with the time left, which a narrow strip puts on a line under it
                return h('span', { class: 'block' },
                    h('span', { class: 'muted' }, fill(t.ov.block, { name: b.name })),
                    h('span', { class: 'left' },
                        h('span', { class: 'meter', 'aria-hidden': 'true' }, h('span', { style: { width: `${((5 - b.left) / 5) * 100}%` } })),
                        h('span', null, withNode(fill(t.ov.blockLeft, { cost: usd(b.cost) }), 'left', h('strong', null, left)))));
            })
            : h('span', { class: 'muted' }, t.ov.noBlock),
        sel.partialHours && h('span', { class: 'muted note' }, t.ov.blockProject));
}

// The total, counted up from 0 over 700 ms (ease-out cubic) once `run` turns true, the first time only. Meanwhile the
// digits shown are written here, from the number, into a span Preact leaves alone and assistive tech skips; the real
// amount stays the element's text for it. At the end, and at rest, the element holds just the amount.
const COUNT = 700;
function Total({ total, run }: { total: number; run: boolean }) {
    const [counting, setCounting] = useState(false);
    const started = useRef(false);
    const digits = useRef<HTMLSpanElement>(null);
    const latest = useRef(total);
    latest.current = total;
    useLayoutEffect(() => {
        if (!run || started.current) return;
        started.current = true;
        setCounting(true);
    }, [run]);
    useLayoutEffect(() => {
        if (!counting) return;
        const win = digits.current!.ownerDocument.defaultView!;
        const show = (p: number) => (digits.current!.textContent = usd(latest.current * (1 - (1 - p) ** 3)));
        const begin = win.performance.now();
        let frame = 0;
        const step = (now: number) => {
            // a frame's time may precede the start
            const p = Math.min(1, Math.max(0, (now - begin) / COUNT));
            if (p === 1) return setCounting(false);
            show(p);
            frame = win.requestAnimationFrame(step);
        };
        show(0);
        frame = win.requestAnimationFrame(step);
        return () => win.cancelAnimationFrame(frame);
    }, [counting]);
    return counting
        ? h('p', { class: 'total' }, h('span', { 'aria-hidden': 'true', ref: digits }), h('span', { class: 'vh' }, usd(total)))
        : h('p', { class: 'total' }, usd(total));
}

function Receipt({ t, lang, sel, o, count }: { t: Texts; lang: Lang; sel: Selection; o: ReturnType<typeof overview>; count: boolean }) {
    const P = LANGS[lang]!.plan;
    const fig = planFigures(sel.rows, sel.limits, { timezone: sel.timezone, plan: sel.data.plan, accounts: sel.data.accounts });
    const paid = fig.paid.accounts;
    const sponsored = fig.accounts.filter((a) => a.price === 0);
    const unpriced = fig.accounts.filter((a) => a.price === undefined);
    const widest = Math.max(0, ...o.items.map((x) => x.cost));
    const rule = h('div', { class: 'rule', 'aria-hidden': 'true' });
    return h('section', { class: 'receipt', 'aria-label': t.ov.receipt },
        h('div', { class: 'paper' },
            h('div', null,
                sel.from && h('p', { class: 'muted' }, dateRange(lang, sel.from, sel.until)),
                h('h2', null, t.ov.apiEquivalent),
                h(Total, { total: o.total, run: count }),
                h('p', { class: 'note' }, t.ov.receiptNote)),
            rule,
            h('div', { class: 'items' },
                h('h2', null, t.ov.where),
                o.items.length
                    ? o.items.map((x) => h('div', { class: 'item' },
                        h('div', { class: 'item-line mono' },
                            h('span', { class: 'label' }, t[x.key === 'read' ? 'cacheRead' : x.key === 'write' ? 'cacheWrite' : x.key]),
                            h('span', { class: 'dots', 'aria-hidden': 'true' }), h('span', null, usd(x.cost)), h('span', { class: 'share' }, pct(x.share))),
                        h('div', { class: 'meter', 'aria-hidden': 'true' }, h('div', { style: { width: `${(x.cost / widest) * 100}%` } }))))
                    : h('p', { class: 'muted' }, t.ov.noUsage),
                // what the cache saved, as 2.0's page said it
                o.saved > 0 && h('p', { class: 'saved' }, fill(t.ov.saved, { cost: usd(o.saved) }))),
            rule,
            h('div', null,
                h('div', { class: 'paid' }, h('span', null, t.ov.paid), h('span', { class: 'mono' }, paid.length ? usd(fig.paid.price) : '–')),
                h('p', { class: 'small' }, paid.length
                    ? withNode(t.ov.paidNote, 'plans', listOf(lang, paid.map((a) => h('span', null, planLabel(t, a.plan), ' $' + a.price))))
                    : P.noPlan),
                sponsored.length > 0 && h('p', { class: 'small' }, fill(P.sponsoredNote, { names: sponsored.map((a) => a.name).join(', ') })),
                unpriced.length > 0 && paid.length > 0 && h('p', { class: 'small' }, fill(P.unpricedNote, { names: unpriced.map((a) => a.name).join(', ') })),
                fig.onTeam && h('p', { class: 'small' }, h('span', { class: 'beta', title: t.betaTitle }, t.beta), ' ', P.betaTeam),
                h('div', { class: 'worth' }, h('span', null, t.ov.worth), h('span', { class: 'multiple' }, times(fig.paid.multiple))),
                fig.paid.multiple !== undefined && h('p', { class: 'small' }, fill(t.ov.worthNote, { x: fig.paid.multiple.toFixed(1) })))),
        h('div', { class: 'zig', 'aria-hidden': 'true' }));
}

function Pace({ t, lang, sel, o }: { t: Texts; lang: Lang; sel: Selection; o: ReturnType<typeof overview> }) {
    const { pace } = o;
    const change = pace.change === undefined ? undefined : Math.round(pace.change * 100);
    const before = sel.previous?.reduce((a, r) => a + r.cost, 0);
    const I = LANGS[lang]!.ins;
    // no usage in the period: no average, no estimate, no cost per call
    const none = !sel.rows.length;
    const stats = [
        {
            label: t.ov.perDay, value: none ? '–' : usd(pace.perDay),
            notes: [pace.perWorkday ? fill(t.ov.perWorkday, { cost: usd(pace.perWorkday) }) : '', pace.active ? fill(I.activeOf, { active: pace.active, calendar: pace.calendar }) : ''],
        },
        ...(pace.projected === undefined ? [] : [{ label: t.ov.projected, value: none ? '–' : usd(pace.projected), notes: [fill(t.ov.projectedNote, { month: monthName(lang, sel.today) })] }]),
        {
            label: sel.since ? count(t.ov.against, daysBetween(sel.since, sel.until)) : t.ov.againstAll,
            value: change === undefined ? '–' : `${change > 0 ? '+' : ''}${change}%`,
            notes: [change === undefined ? t.ov.noCompare : fill(t.ov.before, { cost: usd(before!) })],
        },
        // as the terminal's insights: the calls, and the cost per call
        { label: t.ov.calls, value: int(o.calls), notes: [fill(I.perCall, { cost: o.calls ? usd(o.total / o.calls) : '–' })] },
    ];
    return h('div', { class: 'stats' }, stats.map((s) => h('div', null, h('p', { class: 'muted' }, s.label), h('p', { class: 'stat' }, s.value),
        s.notes.map((n) => n && h('p', { class: 'small' }, n)))));
}

function Highlights({ t, lang, sel, o }: { t: Texts; lang: Lang; sel: Selection; o: ReturnType<typeof overview> }) {
    const hl = o.highlights;
    const clock = localClock(sel.timezone);
    const notes: { icon: string; tone: string; title: string; body: string; action: string; href: string }[] = [];
    if (hl.peak) {
        const s = hl.peak.session;
        notes.push({
            icon: ICONS.peak, tone: 'warn', title: fill(t.ov.peakTitle, { date: dayMonth(lang, hl.peak.d), x: hl.peak.ratio.toFixed(1) }),
            body: s ? fill(t.ov.peakBody, { project: s.project, machine: s.machine, cost: usd(s.cost) }) : '', action: t.ov.sessions, href: '#sessions',
        });
    }
    if (sel.rows.length) {
        notes.push({
            icon: ICONS.context, tone: 'ink', title: fill(t.ov.ctxTitle, { tokens: tokens(hl.avgContext) }),
            body: hl.avgContext > CTX_BOUNDS[1]! ? t.ov.ctxLong : fill(t.ov.ctxBody, { tokens: tokens(hl.maxContext) }), action: t.ov.sessions, href: '#sessions',
        });
        // a cache hit of 80% or more is what long Claude Code sessions usually show; below it, much of the prompt is billed in full
        const high = hl.cacheHit >= 0.8;
        notes.push({
            icon: ICONS.cache, tone: high ? 'good' : 'warn', title: fill(t.ov.cacheTitle, { pct: pct(hl.cacheHit * 100) }),
            body: high ? t.ov.cacheHigh : t.ov.cacheLow, action: t.ov.details, href: '#models',
        });
    }
    if (hl.hits.last) {
        const k = clock(hl.hits.last.ts);
        notes.push({
            icon: ICONS.hits, tone: 'crit', title: count(t.ov.hitsTitle, hl.hits.count),
            body: fill(t.ov.hitsBody, { date: dayMonth(lang, k.d), time: `${pad(k.h)}:${pad(k.min)}`, account: hl.hits.last.accountName, machine: hl.hits.last.machine }),
            action: t.ov.limits, href: '#limits',
        });
    }
    return h('div', { class: 'card highlights' },
        h('h2', null, t.ov.highlights),
        h('div', { tabindex: 0, role: 'region', 'aria-label': t.ov.highlights, class: 'scroll' },
            notes.length
                ? notes.map((n) => h('div', { class: 'hl' },
                    h('span', { class: `icon ${n.tone}`, 'aria-hidden': 'true' },
                        h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' }, h('path', { d: n.icon }))),
                    h('div', { class: 'hl-text' }, h('p', { class: 'hl-title' }, n.title), n.body && h('p', null, n.body)),
                    h('a', { href: n.href }, n.action)))
                : h('p', { class: 'muted' }, t.ov.nothing)));
}

function Tables({ t, sel }: { t: Texts; sel: Selection }) {
    const tables = [
        { title: t.ov.models, col: t.model, href: '#models', rows: models(sel).rows.map((r) => ({ name: r.model, ...r })) },
        { title: t.ov.projects, col: t.project, href: '#projects', rows: projects(sel).rows.map((r) => ({ name: r.project, ...r })) },
    ];
    return h('div', { class: 'tables' }, tables.map((tb) => h('section', { class: 'card', 'aria-label': tb.title },
        h('div', { class: 'card-head' }, h('h2', null, tb.title), h('a', { href: tb.href }, t.ov.all)),
        tb.rows.length
            ? tableWrap(tb.title, h('table', null,
                head([[tb.col, 'nm'], [t.cost, 'key'], [t.share, 'key'], [t.avgCtx, '']]),
                h('tbody', null, tb.rows.slice(0, 4).map((r) => h('tr', null,
                    h('th', { scope: 'row', class: 'nm', ...KEY }, cut(r.name)), h('td', KEY, usd(r.cost)), h('td', KEY, pct(r.share)), h('td', { class: 'muted' }, tokens(r.avgContext)))))))
            : h('p', { class: 'muted' }, t.ov.noUsage))));
}

// One bar per day of the period from its own start, the days before the first record included; for all of it, from the
// first record (what overview() starts at)
function periodDays(sel: Selection, days: ReturnType<typeof overview>['daily']['days']) {
    const { since, from } = sel;
    if (!since || from <= since) return days;
    return [...Array.from({ length: daysBetween(since, from) - 1 }, (_, i) => ({ d: shiftDay(since, i), total: 0, parts: {} })), ...days];
}

export function Overview({ t, lang, dark, width, room, sel, split, intro = false, onSplit }: OverviewProps) {
    const o = overview(sel, split);
    const args = { t, lang, sel, o };
    const chart = h('div', { class: 'card' }, h(DailyChart, {
        t, lang, dark, width, daily: { ...o.daily, days: periodDays(sel, o.daily.days) }, seen: sel.seen, rows: sel.data.rows, peak: o.highlights.peak,
        empty: noUsage(t, lang, sel), intro, onSplit,
    }));
    const layout = room >= WIDE ? 'wide' : room >= NARROW ? 'mid' : 'narrow';
    const rest = [chart, h(Highlights, args)];
    const pace = (more?: ComponentChildren) => h('section', { class: 'pace', 'aria-label': t.ov.pace }, h(Pace, args), more);
    const wide = layout === 'wide';
    return h('div', { class: 'overview' },
        h(NowStrip, args),
        !wide && h('div', { class: `pace-top ${layout}` }, pace()),
        h('div', { class: `ov-row${wide ? '' : ' ' + layout}` }, h(Receipt, { ...args, count: intro && width > 0 }), wide ? pace(rest) : h('div', { class: 'pace-side' }, rest)),
        h(Tables, { t, sel }));
}
