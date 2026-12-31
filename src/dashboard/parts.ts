// Small pieces several screens share: two-digit clock parts, a text with a node in it, a plan's name, the clock icon,
// the "no usage" line, a scrolling table, a radio group and a menu.
import { h, type ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { PLAN_NAMES, isBetaPlan } from '../core/plans.ts';
import { coverage, type Selection } from '../core/view.ts';
import { shortDay } from './format.ts';
import { fill, type Lang, type Texts } from './i18n.ts';
import { moveFocus } from './keys.ts';

// "07" of 7: hours and minutes
export const pad = (n: number) => String(n).padStart(2, '0');

// A text whose one {key} is a node: fill() leaves a placeholder it has no value for as it is
export const withNode = (text: string, key: string, node: ComponentChildren): ComponentChildren[] => {
    const [before, after] = text.split(`{${key}}`);
    return [before, node, after];
};

// Plans as the terminal's plan report names them: its own name, the key of one it does not know, – for none; Team plans beta
export function planLabel(t: Texts, plan?: string): ComponentChildren {
    const name = plan ? (Object.hasOwn(PLAN_NAMES, plan) ? PLAN_NAMES[plan]! : plan) : '–';
    return [name, isBetaPlan(plan) && h('span', { class: 'beta', title: t.betaTitle }, t.beta)];
}

// No usage in the choice, and the days the records cover when there are any
export function noUsage(t: Texts, lang: Lang, sel: Selection): string {
    const c = coverage(sel.data);
    return c ? `${t.ov.noUsage} ${fill(t.ov.covers, { first: shortDay(lang, c.first, sel.today), last: shortDay(lang, c.last, sel.today) })}` : t.ov.noUsage;
}

// A table that scrolls sideways when its columns do not fit: a region of its own in the tab order, named, so the
// keyboard can scroll it too (its cells hold nothing focusable)
export const tableWrap = (label: string, table: ComponentChildren) => h('div', { class: 'table-wrap', tabindex: 0, role: 'region', 'aria-label': label }, table);
// Every table (the owner's ruling, 2026-12-20): its name column and its key figures stay in view at every width, a
// secondary column hides under a table width (style.css: .opt1, .opt2), and only what is left scrolls. KEY marks a key
// column's cells (the layout check reads it); cut() is a name that ends in "…" when it does not fit, whole in its title.
export const KEY = { 'data-key': '' };
export const cut = (text: string, cls?: string) => h('span', { class: cls ? `cut ${cls}` : 'cut', title: text }, text);
// A table's head, each title with its column's kind: the name (nm), a key figure (key), a secondary one (opt1 hides
// under a narrower table than opt2), or one that may scroll ('')
export type Kind = 'nm' | 'key' | 'opt1' | 'opt2' | '';
export const head = (cols: [ComponentChildren, Kind][]) => h('thead', null, h('tr', null, cols.map(([c, k]) =>
    h('th', { scope: 'col', class: k === 'key' || !k ? undefined : k, ...(k === 'nm' || k === 'key' ? KEY : {}) }, c))));

// The clock that marks a rate-limit hit
export const CLOCK = 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z';

// A radio group that is one tab stop (the chosen button, else the first): the arrow keys, Home and End choose and move
// the focus, wrapping at the ends. An item with a label shows only its content, an icon, and is named by the label.
export interface Radio<K> {
    key: K;
    content: ComponentChildren;
    label?: string;
}
export function Radios<K>(p: { label: string; cls: string; items: Radio<K>[]; value: K | undefined; onPick(key: K): void }) {
    const n = p.items.length;
    const on = p.items.findIndex((x) => x.key === p.value);
    return h('div', { role: 'radiogroup', 'aria-label': p.label, class: p.cls }, p.items.map((x, i) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(i === on), tabindex: i === Math.max(on, 0) ? 0 : -1, 'aria-label': x.label, title: x.label,
        onClick: () => p.onPick(x.key),
        onKeyDown: (e: KeyboardEvent) => {
            const to = ({ ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowDown: i + 1, Home: 0, End: n - 1 } as Record<string, number>)[e.key];
            if (to === undefined) return;
            e.preventDefault();
            const j = (to + n) % n;
            p.onPick(p.items[j]!.key);
            ((e.currentTarget as Element).parentElement!.children[j] as HTMLElement).focus();
        },
    }, x.content)));
}

// A menu button and its menu (the language, the periods past the buttons): opened, the chosen item or the first has
// the focus; the arrow keys, Home and End move it; Escape closes the menu and gives the focus back to the button, as
// choosing does; a click elsewhere closes it. Spread `item` on each item and give `box` the element holding both.
// While `on`, Escape anywhere in the page calls `close`: Safari does not focus a button it clicks, so the key may go to
// the body rather than to what is open. `box`: an element of the page, for its document.
export function useEscape(box: { current: HTMLElement | null }, on: boolean, close: () => void) {
    const latest = useRef(close);
    latest.current = close;
    useLayoutEffect(() => {
        if (!on) return;
        const doc = box.current!.ownerDocument;
        const key = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            latest.current();
        };
        doc.addEventListener('keydown', key);
        return () => doc.removeEventListener('keydown', key);
    }, [on]);
}

export function useMenu() {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (!open) return;
        const root = box.current!;
        (root.querySelector<HTMLElement>('[role="menu"] [aria-checked="true"]') ?? root.querySelector<HTMLElement>('[role="menu"] button'))!.focus();
        const doc = root.ownerDocument;
        const away = (e: Event) => !root.contains(e.target as Node) && setOpen(false);
        doc.addEventListener('click', away);
        return () => doc.removeEventListener('click', away);
    }, [open]);
    const close = () => {
        setOpen(false);
        box.current!.querySelector<HTMLElement>('[aria-haspopup]')!.focus();
    };
    useEscape(box, open, close);
    return {
        open, box, close,
        toggle: () => setOpen(!open),
        item: { onKeyDown: (e: KeyboardEvent) => moveFocus(e, '[role="menu"]', 'button') },
    };
}
