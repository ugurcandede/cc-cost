// The projects screen (prototype Projects.dc.html): every project of the selection, costliest first, and the panel of
// the one chosen: its cost, its days, its models and its costliest sessions. The costliest project is shown until the
// user picks another or clears it. The list is one tab stop (the arrow keys move inside it); a project is chosen and
// cleared with its button, or cleared from the panel.
import { h } from 'preact';
import { useState } from 'preact/hooks';
import { projects, shiftDay, type Selection } from '../../core/view.ts';
import { useBars } from '../charts/bars.ts';
import { swatch } from '../charts/daily.ts';
import { dateRange, dayShort, int, pct, tokens, usd, weekday } from '../format.ts';
import { count, fill, type Lang, type Texts } from '../i18n.ts';
import { moveFocus } from '../keys.ts';
import { head, KEY, noUsage } from '../parts.ts';

export interface ProjectsProps {
    t: Texts;
    lang: Lang;
    dark: boolean;
    sel: Selection;
}

type Detail = NonNullable<ReturnType<typeof projects>['detail']>;

// The chosen project's cost per day, one bar each, one tab stop (bars.ts); the day hovered or focused is named below
// them. Keyed by project, so the focus of one never carries to another.
function Days({ t, lang, d }: { t: Texts; lang: Lang; d: Detail }) {
    const days = d.daily;
    const keys = useBars(days.length, '.bars', '.bar');
    const max = Math.max(...days.map((x) => x.cost));
    const label = (x: Detail['daily'][number]) => `${dayShort(lang, x.d)} ${weekday(lang, x.d)}: ${usd(x.cost)}`;
    return h('div', { class: 'days' },
        h('h3', null, t.pr.daily),
        h('div', { class: 'bars', role: 'group', 'aria-label': fill(t.pr.dailyLabel, { project: d.project }), onMouseLeave: keys.onMouseLeave },
            days.map((x, i) => h('span', { class: 'bar', role: 'img', 'aria-label': label(x), ...keys.bar(i) },
                h('span', { style: { height: `${(x.cost / max) * 100}%` } })))),
        h('p', { class: 'readout', 'aria-live': 'polite' }, keys.shown === undefined ? dateRange(lang, days[0]!.d, days.at(-1)!.d) : label(days[keys.shown]!)));
}

export function Projects({ t, lang, dark, sel }: ProjectsProps) {
    const P = t.pr;
    const [pick, setPick] = useState<string | null>(); // the user's: a project, null once cleared, none at first
    const [query, setQuery] = useState('');
    const [stop, setStop] = useState<string>(); // the project the tab key reaches: the last one focused, else the one chosen, else the first
    // the project picked while the selection has it, else the costliest; none once cleared
    const all = projects(sel).rows;
    const chosen = pick === null ? undefined : all.some((r) => r.project === pick) ? pick! : all[0]?.project;
    const { rows, detail } = projects(sel, chosen);
    const q = query.trim();
    const shown = rows.filter((r) => r.project.toLowerCase().includes(q.toLowerCase()));
    const tabStop = [stop, chosen].find((n) => shown.some((r) => r.project === n)) ?? shown[0]?.project;
    const last = (d: string) => (d === sel.today ? P.today : d === shiftDay(sel.today, -1) ? P.yesterday : dayShort(lang, d));
    const sw = (model: string) => h('span', { class: 'swatch', 'aria-hidden': 'true', style: { background: swatch(model, sel.seen, dark).css } });
    // cleared from the panel, the focus goes back to the project in the list when it is shown
    const clear = (e: Event) => {
        const buttons = (e.currentTarget as Element).closest('.projects')!.querySelectorAll<HTMLElement>('.list tbody button');
        [...buttons].find((b) => b.dataset.project === chosen)?.focus();
        setPick(null);
    };

    return h('div', { class: 'projects' },
        h('section', { class: 'card list', 'aria-label': t.ov.projects },
            h('div', { class: 'card-head' },
                h('h2', null, count(P.count, rows.length)),
                h('label', { class: 'search' },
                    h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
                        h('circle', { cx: 11, cy: 11, r: 7 }), h('path', { d: 'M20 20l-4-4' })),
                    h('input', { type: 'search', placeholder: P.search, 'aria-label': P.search, value: query, onInput: (e: Event) => setQuery((e.currentTarget as HTMLInputElement).value) }))),
            !rows.length ? h('p', { class: 'muted' }, noUsage(t, lang, sel))
            : !shown.length ? h('p', { class: 'muted' }, fill(P.noMatch, { q }))
            : h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' },
                head([[t.project, 'nm'], [t.calls, 'key'], [t.cost, 'key'], [t.share, 'key'], [P.sessions, 'opt1'], [t.avgCtx, 'opt1'], [P.top, 'opt2'], [P.last, 'opt2']]),
                h('tbody', null, shown.map((r) => {
                    const on = r.project === chosen;
                    return h('tr', { class: on ? 'on' : undefined },
                        h('th', { scope: 'row', class: 'nm', ...KEY }, h('button', {
                            type: 'button', class: 'cut', title: r.project, 'aria-pressed': on, tabindex: r.project === tabStop ? 0 : -1, 'data-project': r.project,
                            onClick: () => setPick(on ? null : r.project),
                            onFocus: () => setStop(r.project),
                            onKeyDown: (e: KeyboardEvent) => moveFocus(e, 'tbody', 'button'),
                        }, r.project)),
                        h('td', KEY, int(r.calls)), h('td', { class: 'strong', ...KEY }, usd(r.cost)), h('td', KEY, pct(r.share)), h('td', { class: 'opt1' }, int(r.sessions)), h('td', { class: 'opt1' }, tokens(r.avgContext)),
                        h('td', { class: 'opt2' }, h('span', { class: 'name' }, sw(r.model), r.model)), h('td', { class: 'muted opt2' }, last(r.last)));
                }))))),
        rows.length > 0 && h('aside', { class: 'card detail', 'aria-label': P.selected },
            detail
                ? [
                    h('div', { class: 'detail-head' },
                        h('div', null,
                            h('p', { class: 'muted' }, P.selected),
                            h('h2', null, detail.project),
                            h('p', { class: 'big' }, usd(detail.cost)),
                            h('p', { class: 'sub' }, fill(P.summary, { share: pct(detail.share), sessions: count(P.sessionCount, detail.sessions), last: last(detail.last) }))),
                        h('button', { type: 'button', class: 'icon-btn', 'aria-label': P.clear, title: P.clear, onClick: clear },
                            h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
                                h('path', { d: 'M6 6l12 12M18 6 6 18' })))),
                    h(Days, { key: detail.project, t, lang, d: detail }),
                    h('div', null,
                        h('h3', null, P.models),
                        detail.models.map((m) => h('p', { class: 'line' }, sw(m.model), h('span', { class: 'grow' }, m.model), h('span', { class: 'mono' }, usd(m.cost))))),
                    h('div', null,
                        h('h3', null, P.costliest),
                        detail.top.length
                            ? detail.top.map((s) => h('p', { class: 'line top' },
                                h('span', { class: 'mono grow', title: s.id }, s.id.slice(0, 8)), h('span', { class: 'muted' }, dayShort(lang, s.first)), h('span', { class: 'mono' }, usd(s.cost))))
                            : h('p', { class: 'muted' }, P.noSessions),
                        h('a', { href: '#sessions' }, P.allSessions)),
                ]
                : h('p', { class: 'muted' }, P.pick)));
}
