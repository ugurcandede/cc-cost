// The machines screen (prototype Machines.dc.html), in the artboard's order: every machine with its accounts (each with
// its cost there), last sync, days and cost, and the machines still in 2.0's form; then where the data is, the accounts
// with their plans, and the setup checks the page can make (old forms, files left out, stale syncs, models without a
// price). Everything else is cc-cost doctor's, on each machine. The figures come from view.machines() for the selection.
import { h } from 'preact';
import { sourceName } from '../../core/pricing.ts';
import { machines, type Selection } from '../../core/view.ts';
import { LANGS } from '../../i18n/index.ts';
import { int, pct, times, usd } from '../format.ts';
import { count, fill, type Lang, type Texts } from '../i18n.ts';
import type { Loaded } from '../load.ts';
import { cut, head, KEY, tableWrap } from '../parts.ts';
import { planLine, syncLines } from '../sidebar.ts';

export interface MachinesProps {
    t: Texts;
    lang: Lang;
    sel: Selection;
    status: Loaded; // the machines in 2.0's form and the files that did not load
    http: boolean;
    folder: string; // the folder the page was opened from, or its address when served
}

const ICONS = { ok: 'M5 12.5l4.5 4.5L19 7.5', warn: 'M12 8v5M12 16.5v.5', info: 'M12 11v6M12 7.5v.5' };

const mono = (text: string) => h('span', { class: 'mono' }, text);
// A machine name as a shell argument: as it is when it holds only letters, digits, dot, dash and underscore (as the
// CLI's own forget hint writes it), else in single quotes with a ' written as '\'' (the rule of store/remote.ts's
// shQuote, which quotes every name)
const arg = (name: string) => (/^[\w.-]+$/.test(name) ? name : `'${name.replace(/'/g, `'\\''`)}'`);

export function Machines({ t, lang, sel, status, http, folder }: MachinesProps) {
    const C = t.mc;
    const m = machines(sel, status);
    const sync = new Map(syncLines(t, sel).map((s) => [s.machine, s.when]));
    const stale = m.rows.filter((r) => r.stale);
    const checks: { tone: 'ok' | 'warn'; title: string; body: string[] }[] = [
        m.old.length ? { tone: 'warn', title: count(C.old, m.old.length), body: [m.old.join(', ')] } : { tone: 'ok', title: C.oldOk, body: [] },
        status.problems.length
            ? { tone: 'warn', title: count(C.files, status.problems.length), body: status.problems.map((p) => fill(t.notice[p.kind], { file: p.file })) }
            : { tone: 'ok', title: C.filesOk, body: [] },
        ...(stale.length
            ? stale.map((r) => ({
                tone: 'warn' as const, body: [C.staleBody],
                title: r.age === undefined ? fill(C.staleUnknown, { machine: r.machine }) : fill(count(C.stale, Math.floor(r.age / 864e5)), { machine: r.machine }),
            }))
            : [{ tone: 'ok' as const, title: C.syncOk, body: [] }]),
        m.unknown.length
            ? { tone: 'warn', title: fill(C.prices, { models: m.unknown.join(', ') }), body: [C.pricesBody] }
            : { tone: 'ok', title: C.pricesOk, body: [fill(LANGS[lang]!.pricesLive, { source: sourceName(LANGS[lang]!, m.prices.source), date: m.prices.date.slice(0, 10) })] },
    ];
    const icon = (d: string) => h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'aria-hidden': 'true' }, h('path', { d }));

    return h('div', { class: 'machines' },
        h('section', { class: 'card list', 'aria-label': t.machines },
            h('h2', null, t.machines),
            m.rows.length
                ? tableWrap(t.machines, h('table', { class: 'tbl' },
                    // the machine with its accounts under it; the last sync and the days hide on a narrow table
                    head([[t.machine, 'nm'], [t.lastSync, 'opt1'], [C.days, 'opt2'], [t.calls, 'key'], [t.cost, 'key'], [t.share, 'key']]),
                    h('tbody', null, m.rows.map((r) => h('tr', null,
                        h('th', { scope: 'row', class: 'nm', ...KEY }, cut(r.machine),
                            // each account's cost on the machine in the choice, and its share of the machine's
                            r.accounts.map((a) => {
                                const figures = `${usd(a.cost)} · ${pct(a.share)}`;
                                return h('span', { class: 'split cut line2', title: `${a.name} ${figures}` }, a.name, ' ', h('span', { class: 'muted' }, figures));
                            })),
                        h('td', { class: 'opt1' }, h('span', { class: `sync-state ${r.stale ? 'stale' : 'fresh'}`, title: r.stale ? t.stale : undefined },
                            h('span', { class: 'dot', 'aria-hidden': 'true' }), sync.get(r.machine))),
                        h('td', { class: 'opt2' }, r.days), h('td', KEY, int(r.calls)), h('td', { class: 'strong', ...KEY }, usd(r.cost)), h('td', KEY, pct(r.share)))))))
                : h('p', { class: 'muted' }, C.none),
            m.old.map((name) => h('div', { role: 'note', class: 'old' },
                h('p', { class: 'strong' }, fill(C.oldTitle, { machine: name })),
                h('p', null, C.oldBody, ' ', mono(`cc-cost forget ${arg(name)}`))))),
        h('aside', { class: 'side-cards' },
            h('section', { class: 'card where', 'aria-label': C.where },
                h('h2', null, C.where),
                h('p', { class: 'soft' }, http ? C.served : C.folder),
                h('p', { class: 'mono path' }, folder),
                h('p', { class: 'soft' }, C.whereNote)),
            h('section', { class: 'card accounts', 'aria-label': C.accounts },
                h('h2', null, C.accounts),
                m.accounts.length
                    ? m.accounts.map((a) => {
                        const line = planLine(t, sel, a.id);
                        return h('div', { class: 'account' },
                            h('p', { class: 'account-head' }, h('span', null, a.name), h('span', null, times(a.multiple))),
                            h('p', { class: 'soft' }, line.plan, line.beta && h('span', { class: 'beta', title: t.betaTitle }, t.beta)),
                            h('p', { class: 'muted' }, fill(count(C.on, a.machines.length), { list: a.machines.join(', ') })));
                    })
                    : h('p', { class: 'muted' }, C.noAccounts),
                h('p', { class: 'muted small' }, C.change, ' ', mono('cc-cost config'))),
            h('section', { class: 'card checks', 'aria-label': C.checks },
                h('h2', null, C.checks),
                checks.map((c) => h('div', { class: `check ${c.tone}` },
                    icon(ICONS[c.tone]),
                    h('div', null, h('p', { class: 'strong' }, c.title), c.body.map((b) => h('p', { class: 'soft' }, b))))),
                h('div', { class: 'check info' }, icon(ICONS.info), h('p', { class: 'soft' }, C.doctor, ' ', mono('cc-cost doctor'))))));
}
