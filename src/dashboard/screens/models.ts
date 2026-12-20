// The models screen (prototype Models.dc.html), in the artboard's order: the cost by model, where each model's money
// goes, the same tokens on another model, and the prices in use. Everything comes from view.models() for the selection.
// Model names are ids, as the terminal prints them.
import { h, type ComponentChildren } from 'preact';
import { sourceName } from '../../core/pricing.ts';
import { models, type Selection } from '../../core/view.ts';
import { LANGS } from '../../i18n/index.ts';
import { swatch } from '../charts/daily.ts';
import { int, pct, rate, tokens, usd } from '../format.ts';
import { fill, type Lang, type Texts } from '../i18n.ts';
import { cut, head, KEY, tableWrap } from '../parts.ts';

export interface ModelsProps {
    t: Texts;
    lang: Lang;
    dark: boolean;
    sel: Selection;
}

// view.models()'s mix order: input, cache write, cache read, output
const kinds = (t: Texts) => [t.input, t.cacheWrite, t.cacheRead, t.output];

export function Models({ t, lang, dark, sel }: ModelsProps) {
    const M = t.md;
    const m = models(sel);
    const none = () => h('p', { class: 'muted' }, t.ov.noUsage);
    const sw = (model: string) => h('span', { class: 'swatch', 'aria-hidden': 'true', style: { background: swatch(model, sel.seen, dark).css } });
    const card = (cls: string, title: string, ...children: ComponentChildren[]) => h('section', { class: `card ${cls}`, 'aria-label': title }, h('h2', null, title), ...children);
    const top = m.rows[0]?.cost;
    // the same tokens on each model, in the table's order; a fast mode counts as its model
    const rank = (model: string) => m.rows.findIndex((r) => r.model === model || r.model === `${model}-fast`);
    const reprice = [...m.reprice].sort((a, b) => rank(a.model) - rank(b.model));
    const tiers = (model: string) => m.prices.filter((p) => p.model === model);

    return h('div', { class: 'models' },
        card('by-model', M.byModel, m.rows.length
            ? tableWrap(M.byModel, h('table', { class: 'tbl' },
                head([[t.model, 'nm'], [t.cost, 'key'], [t.share, 'key'], [t.calls, 'key'], [t.avgCtx, 'opt1'], [t.cacheRead, 'opt2'], [t.output, 'opt2']]),
                h('tbody', null, m.rows.map((r) => h('tr', null,
                    h('th', { scope: 'row', class: 'nm', ...KEY }, h('span', { class: 'name' }, sw(r.model), cut(r.model)),
                        r.tierTokens > 0 && h('span', { class: 'note' }, fill(M.tier, { tokens: tokens(r.tierTokens) }))),
                    h('td', { class: 'strong', ...KEY }, usd(r.cost)),
                    h('td', { class: 'share', ...KEY }, h('span', { class: 'share-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${(r.cost / top!) * 100}%` } })), pct(r.share)),
                    h('td', KEY, int(r.calls)), h('td', { class: 'opt1' }, tokens(r.avgContext)), h('td', { class: 'opt2' }, tokens(r.read)), h('td', { class: 'opt2' }, tokens(r.output)))))))
            : none()),
        h('div', { class: 'row' },
            card('mix', M.mix, m.rows.length
                ? [
                    h('div', { role: 'list', 'aria-label': M.kinds, class: 'kinds' },
                        kinds(t).map((k, i) => h('span', { role: 'listitem' }, h('span', { class: `swatch k${i}`, 'aria-hidden': 'true' }), k))),
                    m.rows.map((r) => h('div', { class: 'mix-row' },
                        h('p', { class: 'mix-head' }, h('span', null, r.model), h('span', { class: 'muted' }, M.short.map((k, i) => `${k} ${pct(r.mix[i]!)}`).join(', '))),
                        h('div', { class: 'mix-bar', role: 'img', 'aria-label': `${r.model}: ` + kinds(t).map((k, i) => `${k} ${pct(r.mix[i]!)}`).join(', ') },
                            r.mix.map((v, i) => v > 0 && h('span', { class: `k${i}`, style: { width: `${v}%` } }))))),
                ]
                : none()),
            card('reprice', M.reprice,
                h('p', null, M.repriceNote),
                reprice.length > 1
                    ? reprice.map((w) => {
                        // in whole percent; one that rounds to 0 is flat, never -0
                        const change = Math.round(w.change * 100);
                        return h('div', { class: 'reprice-row' },
                            h('span', { class: 'what' }, fill(M.ifAll, { model: w.model })),
                            h('span', { class: 'mono' }, usd(w.cost)),
                            h('span', { class: `change${change > 0 ? ' up' : change < 0 ? ' down' : ''}` },
                                change > 0 ? `+${change}%` : change < 0 ? `−${-change}%` : '0%'));
                    })
                    : h('p', { class: 'muted' }, reprice.length ? M.onlyOne : t.ov.noUsage))),
        card('prices', M.prices,
            h('p', { class: 'source' }, fill(LANGS[lang]!.pricesLive, { source: sourceName(LANGS[lang]!, sel.data.table.source), date: sel.data.table.date.slice(0, 10) })),
            m.prices.length
                ? tableWrap(M.prices, h('table', { class: 'tbl' },
                    // the model whole and input and output first: the cache columns may scroll
                    head([[t.model, 'key'], [M.input, 'key'], [t.output, 'key'], [M.write5m, ''], [M.write1h, ''], [t.cacheRead, '']]),
                    h('tbody', null, m.prices.map((p) => {
                        const all = tiers(p.model);
                        const note = p.above ? fill(M.above, { tokens: tokens(p.above) }) : all.length > 1 && fill(M.upTo, { tokens: tokens(all[1]!.above) });
                        return h('tr', null,
                            h('th', { scope: 'row', ...KEY }, p.model, note && h('span', { class: 'note' }, note)),
                            [0, 4, 1, 2, 3].map((i) => h('td', { class: 'mono', ...(i === 0 || i === 4 ? KEY : {}) }, rate(p.price[i]!))));
                    }))))
                : none(),
            h('p', null, M.own)));
}
