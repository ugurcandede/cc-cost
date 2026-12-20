import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import * as cli from '../../src/cli/format.ts';
import { machines, PERIODS, viewData } from '../../src/core/view.ts';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import type { Loaded } from '../../src/dashboard/load.ts';
import { Machines } from '../../src/dashboard/screens/machines.ts';
import { dimensionReport, periodJson, planReport } from '../../src/reports/reports.ts';
import { texts as dict } from '../../src/i18n/index.ts';
import { DATA_H, dom, EMPTY, FILTERS, IST, LOADED_H, mac, macH, pcH, row, sel, TABLE, tokens } from './fixture.ts';

// The machines screen (prototype Machines.dc.html): the machines with their sync, accounts, days and cost; where the
// data is; the accounts with their plans; the checks the page can make.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts, none } = d;
const FOLDER = '/Users/me/Dropbox/cc-cost/';
const show = (s = sel('30d', {}, DATA_H), status: Loaded = LOADED_H, lang: Lang = 'en', http = false) =>
    d.show(h(Machines, { t: textsOf(lang), lang, sel: s, status, http, folder: FOLDER }));
const checks = () => $$('.check').map((c) => [c.className.replace('check ', ''), ...[...c.querySelectorAll('p')].map((p) => p.textContent)]);

test('every section of the artboard, in its order: the machines, where the data is, accounts and plans, the checks', () => {
    show();
    assert.deepEqual($$('.machines > section, .side-cards > section').map((s) => [s.getAttribute('aria-label'), s.querySelector('h2')!.textContent]), [
        ['Machines', 'Machines'], ['Where the data is', 'Where the data is'], ['Accounts and plans', 'Accounts and plans'], ['Setup check', 'Setup check'],
    ]);
});

// Each row: the machine's name (its accounts are under it), then the cells' texts
const rows = () => $$('.list tbody tr').map((tr) => [tr.querySelector('th > .cut')!.textContent, ...[...tr.children].slice(1).map((c) => c.textContent)]);

test('the machines: accounts and last sync; days as the terminal\'s daily report for the machine, calls, cost and share as its machines report, in every period and filter', () => {
    show();
    assert.deepEqual(texts('.list thead th'), ['Machine', 'Last sync', 'Days', 'Calls', 'Cost', 'Share']);
    assert.deepEqual(rows().map((c) => [c[0], c[1], c[2]]), [['mac', 'today 12:00', '5'], ['pc', '2026-12-16 12:00', '3']]);
    // under each machine its accounts, costliest first, each with its cost there and its share of the machine's
    const split = () => $$('.list tbody tr').map((tr) => [...tr.querySelectorAll('.split')].map((s) => [s.firstChild!.textContent, s.querySelector('.muted')!.textContent]));
    const figures = (s: ReturnType<typeof sel>) => machines(s, LOADED_H).rows.map((r) => r.accounts.map((a) => [a.name, `${cli.usd(a.cost)} · ${a.share.toFixed(1)}%`]));
    assert.deepEqual(split().map((m) => m.map(([name]) => name)), [['Work', 'Personal', '(unknown)'], ['Work', 'Sponsored']]);
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f, DATA_H);
            show(s);
            assert.deepEqual(split(), figures(s), `${period} ${JSON.stringify(f)}`);
            // by hand: the machine's rows of each account in the choice
            for (const r of machines(s, LOADED_H).rows)
                for (const a of r.accounts) assert.equal(a.cost, s.rows.filter((x) => x.machine === r.machine && x.account === a.id).reduce((t, x) => t + x.cost, 0));
        }
    show();
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f, DATA_H);
            show(s);
            const m = machines(s, LOADED_H);
            const report = new Map(dimensionReport(dict('en'), s.rows, 'machines').rows.map(([name, calls, , , , cost, share]) => [name, [cli.int(calls as number), cli.usd(cost as number), (share as number).toFixed(1) + '%']]));
            // `cc-cost daily --machine <name>` with the same filter: one line per day the machine recorded
            const days = (machine: string) => String(periodJson(s.rows.filter((r) => r.machine === machine), 'daily').daily!.length);
            assert.deepEqual(rows().map((c) => [c[0], c[2], c[3], c[4], c[5]]),
                m.rows.map((r) => [r.machine, days(r.machine), ...(report.get(r.machine) ?? ['0', '$0.00', '0.0%'])]), `${period} ${JSON.stringify(f)}`);
        }
});

test('a machine not synced for more than 2 days is marked, and named in the checks', () => {
    show();
    const [fresh, stale] = $$('.sync-state');
    assert.equal(fresh!.className, 'sync-state fresh');
    assert.ok(!fresh!.hasAttribute('title'));
    assert.equal(stale!.className, 'sync-state stale');
    assert.equal(stale!.getAttribute('title'), 'not synced for more than 2 days');
    assert.deepEqual(checks()[2], ['warn', 'pc has not synced for 4 days', textsOf('en').mc.staleBody]);
    // a sync time that does not read
    show(sel('30d', {}, viewData([{ ...macH, updated: 'soon' }], TABLE)), { ...LOADED_H, snaps: [] });
    assert.equal(text('.sync-state'), 'unknown');
    assert.equal(checks()[2]![1], 'mac\'s last sync time cannot be read');
    // every machine fresh
    show(sel('30d', {}, viewData([macH], TABLE)));
    assert.deepEqual(checks()[2], ['ok', 'Every machine synced in the last 2 days']);
});

test('a machine still in the cc-cost 2 form: named under the table with how to convert or forget it, and in the checks', () => {
    show();
    none('.old');
    assert.deepEqual(checks()[0], ['ok', 'Every machine is in the cc-cost 3 form']);
    show(sel('30d', {}, DATA_H), { ...LOADED_H, old: ['old-laptop', 'my "old" $pc `x` it\'s'] });
    assert.deepEqual($$('.old').map((n) => n.getAttribute('role')), ['note', 'note']);
    assert.equal(text('.old .strong'), 'old-laptop is not in this view');
    // quoted as the CLI quotes a name for the shell: in single quotes, a single quote as '\''
    assert.deepEqual(texts('.old .mono'), ['cc-cost forget old-laptop', 'cc-cost forget \'my "old" $pc `x` it\'\\\'\'s\'']);
    assert.match(text('.old p + p')!, /^Its files are in the cc-cost 2 form; .* no longer used: cc-cost forget old-laptop$/);
    assert.deepEqual(checks()[0], ['warn', '2 machines in the cc-cost 2 form', 'old-laptop, my "old" $pc `x` it\'s']);
});

test('a damaged file: the machine left out, the file named in the checks', () => {
    const damaged: Loaded = { ...LOADED_H, snaps: [pcH], problems: [{ file: 'machines/mac/2026-12.cc-cost', kind: 'damaged' }] };
    show(sel('30d', {}, viewData([pcH], TABLE)), damaged);
    assert.deepEqual(rows().map((c) => c[0]), ['pc']);
    assert.deepEqual(checks()[1], ['warn', '1 file left out', 'machines/mac/2026-12.cc-cost is damaged, so it is left out.']);
    show();
    assert.deepEqual(checks()[1], ['ok', 'Every file loaded']);
    show(sel('30d', {}, viewData([pcH], TABLE)), { ...damaged, problems: [...damaged.problems, { file: 'machines/x.cc-cost', kind: 'missing' }] });
    assert.equal(checks()[1]![1], '2 files left out');
});

test('accounts and plans: the plan as the account list shows it, beta as cc-cost accounts marks it, the multiple, the machines', () => {
    show();
    // the plan report's multiple, as the terminal writes it
    const multiple = (name: string) => planReport(dict('en'), cli.painter(false), sel('30d', {}, DATA_H).rows, sel('30d', {}, DATA_H).limits,
        { timezone: IST, accounts: DATA_H.accounts }).json.accounts.find((a) => a.account === name)!.multiple!.toFixed(1) + '×';
    assert.deepEqual($$('.account').map((a) => [...a.querySelectorAll('p')].map((p) => p.textContent)), [
        [`Personal${multiple('Personal')}`, 'Max 5x, $100 / mo', 'on 1 machine: mac'],
        ['Sponsored–', 'Sponsored / free', 'on 1 machine: pc'],
        [`Work${multiple('Work')}`, 'Team Premium, $125 / mobeta', 'on 2 machines: mac, pc'],
    ]);
    assert.equal($$('.account .beta').length, 1);
    assert.equal(text('.accounts .small'), 'Names and plans change in the terminal: cc-cost config');
    // a Team seat with a price of its own is not a guess
    const own = { ...macH, accounts: { ...macH.accounts, 'acc-w': { name: 'Work', plan: 'teamPremium', price: 90 } }, updated: '2026-12-20T10:00:00Z' };
    show(sel('30d', {}, viewData([own, pcH], TABLE)));
    assert.equal($$('.account')[2]!.querySelectorAll('p')[1]!.textContent, 'Team Premium, $90 / mo');
    none('.account .beta');
    // the account filter keeps its account only
    show(sel('30d', { account: 'acc-p' }, DATA_H));
    assert.deepEqual($$('.account-head span:first-child').map((s) => s.textContent), ['Personal']);
    assert.deepEqual(rows().map((c) => c[0]), ['mac']);
});

test('the prices check: every model priced, else the models without a price', () => {
    show();
    assert.deepEqual(checks()[3], ['ok', 'Every model has a price', `prices: ${TABLE.source}, fetched ${TABLE.date.slice(0, 10)}`]);
    const odd = { ...mac, rows: [...mac.rows, row('2026-12-20', 'api', 's1', 'claude-mystery-1', 'acc-w', tokens(1, 1000))] };
    show(sel('30d', {}, viewData([odd], TABLE)));
    assert.deepEqual(checks()[3], ['warn', 'No price for claude-mystery-1', textsOf('en').mc.pricesBody]);
    assert.deepEqual(checks().at(-1), ['info', 'The schedule, the hook and conflicted copies are checked on each machine by cc-cost doctor']);
});

test('where the data is: the folder the page was opened from, or the address it was served from', () => {
    show();
    assert.deepEqual(texts('.where p'), ['Shared folder', FOLDER, 'Each machine writes only its own files; this page reads those files directly.']);
    show(sel('30d', {}, DATA_H), LOADED_H, 'en', true);
    assert.equal(text('.where p'), 'Served from');
});

test('without data: no machine, no account; the checks still run', () => {
    show(sel('30d', {}, EMPTY), { ...LOADED_H, snaps: [], old: ['legacy'] });
    assert.equal(text('.list .muted'), 'No machine to show.');
    none('.list table');
    assert.equal(text('.accounts .muted'), 'No account recorded yet.');
    assert.equal(text('.old .strong'), 'legacy is not in this view');
    assert.equal(checks().length, 5);
});

test('in Turkish', () => {
    show(sel('30d', {}, DATA_H), { ...LOADED_H, old: ['eski'] }, 'tr');
    assert.deepEqual(texts('.list thead th'), ['Makine', 'Son senkron', 'Gün', 'Çağrı', 'Maliyet', 'Pay']);
    assert.equal(text('.old .strong'), 'eski bu görünümde yok');
    assert.deepEqual(texts('.side-cards h2'), ['Veriler nerede', 'Hesaplar ve planlar', 'Kurulum kontrolü']);
    assert.equal($$('.account p')[2]!.textContent, '1 makinede: mac');
    assert.equal(checks()[2]![1], 'pc 4 gündür senkronlanmadı');
});

test('the page shows it on its route, with the page\'s folder', () => {
    d.page({ route: 'machines', loaded: LOADED_H, folder: 'file:///C:/Users/me/cc cost/' });
    assert.equal($('.screen')!.dataset.screen, 'machines');
    assert.equal(text('.where .path'), 'file:///C:/Users/me/cc cost/');
    assert.deepEqual(rows().map((c) => c[0]), ['mac', 'pc']);
});

// a table that may scroll sideways and holds nothing focusable is a named region in the tab order, so the keyboard
// scrolls it too
test('the tables that scroll are reachable by keyboard and named', () => {
    show();
    assert.deepEqual($$('.table-wrap').map((w) => [w.getAttribute('tabindex'), w.getAttribute('role'), w.getAttribute('aria-label')]), [['0', 'region', 'Machines']]);
});
