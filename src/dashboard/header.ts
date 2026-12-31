// A screen's one-line header (prototype YonD.dc.html): its title and scope, which truncate and never wrap, the period
// selector and the filter button. The periods are one radio group; "More" opens yesterday, the last 90 days and a range
// of days of the user's own, between the first and the last day recorded. On a screen too narrow for all the buttons
// (COMPACT), "This month" moves into More; on a phone every period is in it, and it names the one chosen.
import { h } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Filters, Named, Period, Selection } from '../core/view.ts';
import { FilterButton, DIMS, type Dim } from './filters.ts';
import { shortRange } from './format.ts';
import { count, fill, locale, type Lang, type Texts } from './i18n.ts';
import { Radios, useMenu } from './parts.ts';

const day = (d: string) => new Date(d + 'T00:00:00Z');
const BUTTONS: Named[] = ['today', '7d', '30d', 'month', 'all'];
const MORE: Named[] = ['yesterday', '90d'];
// The width of the screen's content (main.ts: room, the main column less its padding) under which the period buttons,
// More and the filter button (some 500 px in English and Turkish) do not fit on one line
export const COMPACT = 520;
const MOVED: Named = 'month';

// The days the period covers, the account, how many machines, the filters
export function scopeText(t: Texts, lang: Lang, sel: Selection, account?: string): string {
    const parts: string[] = [];
    if (sel.from) {
        const fmt = new Intl.DateTimeFormat(locale(lang), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
        parts.push(sel.from < sel.until ? fmt.formatRange(day(sel.from), day(sel.until)) : fmt.format(day(sel.from)));
    }
    parts.push(account ?? t.allAccounts.toLocaleLowerCase(locale(lang)));
    parts.push(count(t.scopeMachines, sel.filters.machine?.length || sel.data.snaps.length));
    const values = DIMS.flatMap((dim) => sel.filters[dim] ?? []);
    if (values.length) parts.push(fill(t.scopeFilter, { list: values.join(', ') }));
    return parts.join(', ');
}

export interface HeaderProps {
    t: Texts;
    lang: Lang;
    title: string;
    scope: string;
    period: Period;
    since?: string; // the period's days, which a range starts from
    until: string;
    today: string;
    bounds?: { first: string; last: string }; // the days recorded; no range without them
    compact: boolean; // a screen narrower than COMPACT
    phone: boolean; // one menu for every period
    onPeriod(period: Period): void;
    filters: Filters;
    options: Record<Dim, string[]>;
    onFilters(change: (now: Filters) => Filters): void;
    onReset(): void;
}

// From and To between the first and the last day recorded; Apply is offered once both are there and in order
function RangeForm(p: { t: Texts; from: string; to: string; bounds: { first: string; last: string }; onApply(from: string, to: string): void; onCancel(): void }) {
    const { t, bounds } = p;
    const [from, setFrom] = useState(p.from);
    const [to, setTo] = useState(p.to);
    const box = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => box.current!.querySelector('input')!.focus(), []);
    const bad = !!from && !!to && to < from;
    const input = (label: string, value: string, set: (v: string) => void) => h('label', null, h('span', null, label),
        h('input', { type: 'date', min: bounds.first, max: bounds.last, value, onInput: (e: Event) => set((e.currentTarget as HTMLInputElement).value) }));
    return h('div', { class: 'range-form', role: 'dialog', 'aria-label': t.rangeLabel, ref: box, onKeyDown: (e: KeyboardEvent) => e.key === 'Escape' && p.onCancel() },
        h('div', { class: 'range-fields' }, input(t.from, from, setFrom), input(t.to, to, setTo)),
        bad && h('p', { class: 'range-bad', role: 'alert' }, t.rangeBad),
        h('div', { class: 'range-actions' },
            h('button', { type: 'button', onClick: p.onCancel }, t.cancel),
            h('button', { type: 'button', class: 'primary', disabled: bad || !from || !to,
                // a day typed outside the records is taken back to them
                onClick: () => p.onApply(from < bounds.first ? bounds.first : from, to > bounds.last ? bounds.last : to) }, t.apply)));
}

function More(p: HeaderProps & { items: Named[] }) {
    const { t } = p;
    const menu = useMenu();
    const [ranging, setRanging] = useState(false);
    const range = typeof p.period === 'object';
    const hidden = range || p.items.includes(p.period as Named);
    const label = !hidden ? t.more : range ? shortRange(p.lang, p.since!, p.until, p.today) : t.periods[p.period as Named];
    const pick = (period: Period) => {
        menu.close();
        p.onPeriod(period);
    };
    const clamp = (d: string) => (d < p.bounds!.first ? p.bounds!.first : d > p.bounds!.last ? p.bounds!.last : d);
    return h('div', { class: 'more', ref: menu.box },
        h('button', {
            type: 'button', class: `more-btn${hidden ? ' on' : ''}`, 'aria-haspopup': 'menu', 'aria-expanded': String(menu.open),
            // on a phone it names the period chosen, always among its items: a menu button, not a toggle
            'aria-pressed': p.phone ? undefined : String(hidden),
            onClick: () => {
                setRanging(false);
                menu.toggle();
            },
        }, label, h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'aria-hidden': 'true' }, h('path', { d: 'M6 9l6 6 6-6' }))),
        menu.open && h('div', { role: 'menu', 'aria-label': t.period, class: 'more-menu' },
            p.items.map((k) => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(p.period === k), tabindex: -1, ...menu.item, onClick: () => pick(k) }, t.periods[k])),
            p.bounds && h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(range), tabindex: -1, ...menu.item, onClick: () => {
                menu.close();
                setRanging(true);
            } }, t.range)),
        ranging && p.bounds && h(RangeForm, {
            t, bounds: p.bounds, from: clamp(p.since ?? p.bounds.first), to: clamp(p.until),
            onApply: (from, to) => {
                setRanging(false);
                p.onPeriod({ from, to });
            },
            onCancel: () => {
                setRanging(false);
                menu.box.current!.querySelector<HTMLElement>('.more-btn')!.focus();
            },
        }));
}

export function Header(p: HeaderProps) {
    const { t } = p;
    const buttons = p.compact ? BUTTONS.filter((k) => k !== MOVED) : BUTTONS;
    const more = p.phone ? [...BUTTONS, ...MORE] : p.compact ? [MOVED, ...MORE] : MORE;
    return h('header', { class: 'head' },
        h('div', { class: 'titles' },
            // focusable, for the focus to land on when what it held goes (notices.ts)
            h('h1', { tabindex: -1 }, p.title),
            h('p', { class: 'scope', title: p.scope }, p.scope)),
        h('div', { class: 'controls' },
            !p.phone && h(Radios<Named>, { label: t.period, cls: 'periods', value: buttons.includes(p.period as Named) ? (p.period as Named) : undefined, onPick: p.onPeriod,
                items: buttons.map((k) => ({ key: k, content: t.periods[k] })) }),
            h(More, { ...p, items: more }),
            h(FilterButton, { t, value: p.filters, options: p.options, onChange: p.onFilters, onReset: p.onReset })));
}
