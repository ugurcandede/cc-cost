// The sessions screen (prototype Sessions.dc.html): the sessions of the selection, sorted by cost, context or the latest
// (the page keeps the order chosen); then the calls by context size and the cache reads beyond 200K, as the terminal's
// insights report counts them.
import { h } from 'preact';
import { localClock } from '../../core/aggregate.ts';
import { CTX_BOUNDS } from '../../core/types.ts';
import { sessions, type Selection, type SessionSort } from '../../core/view.ts';
import { LANGS } from '../../i18n/index.ts';
import { dayShort, int, pct, tokens, usd } from '../format.ts';
import { count, fill, type Lang, type Texts } from '../i18n.ts';
import { cut, head, KEY, noUsage, pad, tableWrap } from '../parts.ts';

export interface SessionsProps {
    t: Texts;
    lang: Lang;
    sel: Selection;
    sort: SessionSort;
    onSort(sort: SessionSort): void;
}

const SHOWN = 15; // the owner's choice, as the 2.0 page; the artboard showed 12
export const SORTS: SessionSort[] = ['cost', 'context', 'recent'];

export function Sessions({ t, lang, sel, sort, onSort }: SessionsProps) {
    const S = t.ss;
    const s = sessions(sel, sort);
    const clock = localClock(sel.timezone);
    // a session's notes give its times; without them (an older archive) only its days are known
    const start = (iso: string) => {
        if (iso.length === 10) return dayShort(lang, iso);
        const k = clock(iso);
        return `${dayShort(lang, k.d)} ${pad(k.h)}:${pad(k.min)}`;
    };
    const duration = (first: string, last: string) => {
        if (first.length === 10) return '–';
        const m = Math.round((Date.parse(last) - Date.parse(first)) / 6e4);
        return m < 60 ? fill(S.min, { m }) : fill(t.ov.hm, { h: Math.floor(m / 60), m: m % 60 });
    };
    const cost = s.buckets.reduce((a, b) => a + b.cost, 0);
    const widest = Math.max(...s.buckets.map((b) => b.cost));
    const none = () => h('p', { class: 'muted' }, t.ov.noUsage);
    // the terminal's line, around the figure: "Cache reads beyond 200K context cost about", "(rough estimate)."
    const above = LANGS[lang]!.ins.above200k.split('{cost}').map((x) => x.trim());

    return h('div', { class: 'sessions' },
        h('section', { class: 'card list', 'aria-label': t.screens.sessions },
            h('div', { class: 'card-head' },
                h('div', null,
                    h('h2', null, S.titles[sort]),
                    s.rows.length > 0 && h('p', { class: 'sub' }, (s.rows.length > SHOWN ? fill(S.first, { shown: SHOWN, n: s.rows.length }) : count(S.all, s.rows.length)) + ' ' + S.ids)),
                h('div', { role: 'group', 'aria-label': S.sort, class: 'sorts' },
                    SORTS.map((k) => h('button', { type: 'button', 'aria-pressed': sort === k, onClick: () => onSort(k) }, S.sorts[k])))),
            s.rows.length
                ? tableWrap(S.titles[sort], h('table', { class: 'tbl' },
                    // the session, with its project, machine and account under it; the times and the context hide on a
                    // narrow table, the calls and the cost never
                    head([[t.session, 'nm'], [S.start, 'opt2'], [S.last, 'opt2'], [S.duration, 'opt1'], [t.calls, 'key'], [t.avgCtx, 'opt1'], [t.cost, 'key']]),
                    h('tbody', null, s.rows.slice(0, SHOWN).map((r) => h('tr', null,
                        h('th', { scope: 'row', class: 'nm', title: r.id, ...KEY }, h('span', { class: 'mono' }, r.id.slice(0, 8)), cut(`${r.project} · ${r.machine}, ${r.account}`, 'line2')),
                        h('td', { class: 'soft opt2' }, start(r.first)),
                        h('td', { class: 'soft opt2' }, start(r.last)),
                        h('td', { class: 'opt1' }, duration(r.first, r.last)),
                        h('td', KEY, int(r.calls)),
                        h('td', { class: 'opt1' }, tokens(r.avgContext), r.avgContext > CTX_BOUNDS[1]! && h('span', { class: 'badge' }, S.big)),
                        h('td', { class: 'strong', ...KEY }, usd(r.cost)))))))
                : h('p', { class: 'muted' }, noUsage(t, lang, sel))),
        h('div', { class: 'row' },
            h('section', { class: 'card context', 'aria-label': S.ctx },
                h('h2', null, S.ctx),
                h('p', { class: 'sub' }, LANGS[lang]!.ins.contextTip),
                sel.rows.length
                    ? s.buckets.map((b, i) => h('div', { class: 'bucket' },
                        h('p', null, h('span', { class: 'strong' }, LANGS[lang]!.ins.bucket[i]), h('span', { class: 'soft' }, fill(b.calls === 1 ? S.bucket.one : S.bucket.other, { n: int(b.calls), pct: pct((b.cost / cost) * 100) }))),
                        h('div', { class: 'meter', 'aria-hidden': 'true' }, h('div', { class: `k${i}`, style: { width: `${(b.cost / widest) * 100}%` } }))))
                    : none()),
            h('section', { class: 'card compact', 'aria-label': S.compact },
                h('h2', null, S.compact),
                h('p', { class: 'sub' }, above[0]),
                h('p', { class: 'big' }, usd(s.above200k)),
                h('p', { class: 'small' }, above[1]))));
}
