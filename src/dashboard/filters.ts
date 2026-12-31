// The filter button and its popover (prototype Filters.dc.html): machines, projects and models to keep, the chosen
// ones as chips, and a clear button. The account is chosen in the sidebar and kept as it is here. "Reset view" puts the
// period, the filters, the account, the chart's split and the sessions' order back as they were at first.
import { h } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { modelLabel } from '../core/aggregate.ts';
import type { Filters, ViewData } from '../core/view.ts';
import { fill, type Texts } from './i18n.ts';
import { useEscape } from './parts.ts';

export type Dim = 'machine' | 'project' | 'model';
export const DIMS: Dim[] = ['machine', 'project', 'model'];

const sorted = (values: Iterable<string>) => [...new Set(values)].sort((a, b) => a.localeCompare(b));

// What each filter can pick: every value in the data, whatever the period
export const optionsOf = (data: ViewData): Record<Dim, string[]> => ({
    machine: data.snaps.map((s) => s.machine),
    project: sorted(data.rows.map((r) => r.p)),
    model: sorted(data.rows.map(modelLabel)),
});

export interface FilterProps {
    t: Texts;
    value: Filters;
    options: Record<Dim, string[]>;
    // the change, made to the filters as they are when it is applied (a transition may apply it after the next click)
    onChange(change: (now: Filters) => Filters): void;
    onReset(): void; // the whole view back to its defaults, and forgotten
}

export function FilterButton({ t, value, options, onChange, onReset }: FilterProps) {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    // opened, the keyboard is in its first choice; a click anywhere else closes it; Escape anywhere, the button again
    // or Reset view close it and put the keyboard back on the button
    useLayoutEffect(() => {
        if (!open) return;
        box.current!.querySelector<HTMLElement>('.groups button')?.focus();
        const doc = box.current!.ownerDocument;
        const away = (e: Event) => !box.current!.contains(e.target as Node) && setOpen(false);
        doc.addEventListener('click', away);
        return () => doc.removeEventListener('click', away);
    }, [open]);
    const close = () => {
        setOpen(false);
        box.current!.querySelector<HTMLElement>('.filter-btn')!.focus();
    };
    useEscape(box, open, close);
    const chosen = DIMS.flatMap((dim) => (value[dim] ?? []).map((v) => ({ dim, v })));
    const title = chosen.length ? fill(t.filtersOn, { list: chosen.map((c) => `${t[c.dim]} ${c.v}`).join(', ') }) : t.filterAdd;
    const toggle = (dim: Dim, v: string) => onChange((now) => {
        const list = now[dim] ?? [];
        return { ...now, [dim]: list.includes(v) ? list.filter((x) => x !== v) : [...list, v] };
    });
    const check = h('svg', { viewBox: '0 0 24 24', width: 12, height: 12, fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }));
    return h('div', { class: 'filter', ref: box },
        h('button', { type: 'button', class: `filter-btn${chosen.length ? ' on' : ''}`, 'aria-haspopup': 'menu', 'aria-expanded': String(open), 'aria-label': title, title, onClick: () => (open ? close() : setOpen(true)) },
            h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
                h('path', { d: 'M4 6h16M7 12h10M10 18h4' })),
            chosen.length > 0 && h('span', { class: 'count', 'aria-hidden': 'true' }, chosen.length)),
        open && h('div', { class: 'popover' },
            chosen.length > 0 && h('div', { class: 'chips' },
                chosen.map((c) => {
                    const remove = fill(t.filterRemove, { dim: t[c.dim], value: c.v });
                    return h('span', { class: 'chip' }, h('span', { class: 'dim' }, `${t[c.dim]}:`), ' ', c.v,
                        h('button', { type: 'button', 'aria-label': remove, title: remove, onClick: () => toggle(c.dim, c.v) },
                            h('svg', { viewBox: '0 0 24 24', width: 12, height: 12, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.6, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
                                h('path', { d: 'M6 6l12 12M18 6L6 18' }))));
                }),
                h('button', { type: 'button', class: 'clear', 'aria-label': t.filterClear, title: t.filterClear, onClick: () => onChange((now) => ({ account: now.account })) },
                    h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
                        h('path', { d: 'M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3' })))),
            h('div', { role: 'menu', 'aria-label': t.filters, class: 'groups' },
                DIMS.map((dim) => h('div', { role: 'group', 'aria-label': t[dim] },
                    h('p', null, t[dim]),
                    options[dim].map((v) => {
                        const on = !!value[dim]?.includes(v);
                        return h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(on), onClick: () => toggle(dim, v) },
                            h('span', { class: 'box' }, check), h('span', { class: 'label' }, v));
                    })))),
            h('div', { class: 'popover-foot' }, h('button', { type: 'button', class: 'reset', onClick: () => {
                close();
                onReset();
            } }, t.resetView))));
}
