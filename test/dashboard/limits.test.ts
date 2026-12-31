import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import * as cli from '../../src/cli/format.ts';
import { limitName, limits, PERIODS, viewData } from '../../src/core/view.ts';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import { Limits } from '../../src/dashboard/screens/limits.ts';
import { texts as dict } from '../../src/i18n/index.ts';
import { blocksReport, insights, planReport } from '../../src/reports/reports.ts';
import { addMinute, localClock } from '../../src/core/aggregate.ts';
import { close, DATA_H, dom, EMPTY, FILTERS, hour, IST, LOADED_H, mac, macH, NOW, pcH, row, sel, TABLE, tick, tokens } from './fixture.ts';

// The limits and plans screen (prototype Limits.dc.html): each month against the plan as the terminal's plan report,
// today's 5-hour blocks per account, the limit hits, the cost by weekday and hour.

const d = dom();
beforeEach(d.open);
afterEach(d.close);
const { $, $$, text, texts, none, cells, focused, key, fire } = d;
const show = (s = sel('30d', {}, DATA_H), lang: Lang = 'en') => d.show(h(Limits, { t: textsOf(lang), lang, sel: s }));
const report = (s: ReturnType<typeof sel>) => planReport(dict('en'), cli.painter(false), s.rows, s.limits, { timezone: IST, accounts: s.data.accounts });
const blocks = () => $$('.blk');

test('every section of the artboard, in its order: the months, today\'s blocks and the limit hits, the busiest hours', () => {
    show();
    assert.deepEqual($$('.limits > section, .limits > .row > section').map((s) => [s.getAttribute('aria-label'), s.querySelector('h2')!.textContent]), [
        ['Month by month: the API equivalent against each plan', 'Month by month: the API equivalent against each plan'],
        ['Today\'s 5-hour blocks', 'Today\'s 5-hour blocks'], ['Limit hits', 'Limit hits'], ['Busiest hours', 'Busiest hours'],
    ]);
});

// A plan report line as the terminal writes it
const line = (r: ReturnType<typeof report>['report'], row: (string | number)[]) =>
    row.map((v, i) => (typeof v === 'string' ? v : ({ usd: cli.usd, int: cli.int, x: (n: number) => n.toFixed(1) + '×' } as Record<string, (n: number) => string>)[r.cols[i]!.kind]!(v)));

test('the months: the terminal\'s plan report, its columns, lines and total, for one plan, several paid plans and a sponsored seat', () => {
    show(sel('all', {}, DATA_H));
    assert.equal(text('.months .card-head .small'), 'Sponsored seats show in the cost, not in the plan multiple.');
    assert.deepEqual(texts('.months thead th'), ['Month', 'Days', 'API equivalent', 'Per 30 days',
        'Pro ($20)', 'Max 5x ($100)', 'Max 20x ($200)', 'Team Standard ($25)beta', 'Team Premium ($125)beta', 'Limit hits']);
    // the price, and the beta mark, on a line of their own under the plan's name
    assert.deepEqual(texts('.months thead .price'), [' ($20)', ' ($100)', ' ($200)', ' ($25)beta', ' ($125)beta']);
    assert.deepEqual(texts('.months tbody th'), ['November', 'December']);
    assert.deepEqual($$('.months tbody td:last-child').map((c) => c.className), ['muted', 'crit']);
    const choices = [...FILTERS, { account: 'acc-p' }, { account: 'acc-s' }, { account: 'acc-w', machine: ['pc'] }];
    for (const period of PERIODS)
        for (const f of choices) {
            const s = sel(period, f, DATA_H);
            show(s);
            const r = report(s).report;
            const where = `${period} ${JSON.stringify(f)}`;
            if (!r.rows.length) {
                assert.ok(!$('.months table'), where);
                continue;
            }
            assert.deepEqual(texts('.months thead th'), r.cols.map((c) => (c.title === 'Cost' ? 'API equivalent' : c.title.replace(' beta', 'beta'))), where);
            assert.deepEqual(cells('.months tbody tr').map((c) => c.slice(1)), r.rows.map((row) => line(r, row).slice(1)), where);
            assert.deepEqual(cells('.months tfoot tr'), [line(r, r.foot!)], where);
        }
    // a month of another year names its year
    const old = { ...mac, rows: [row('2025-11-03', 'api', 's1', 'claude-opus-5-5', 'acc-w', tokens(2, 10_000)), row('2026-01-02', 'api', 's1', 'claude-opus-5-5', 'acc-w', tokens(1, 10_000))] };
    show(sel('all', {}, viewData([old], TABLE), new Date('2026-01-03T10:00:00Z')));
    assert.deepEqual(texts('.months tbody th'), ['November 2025', 'January']);
});

test('the plan report\'s notes: one plan with the beta mark on Team, several together, a sponsored seat, an account without a plan', () => {
    show();
    const all = report(sel('30d', {}, DATA_H));
    assert.deepEqual(texts('.plan-notes p'), [
        `Your 2 paid plans, $225/month together: over this range the API equivalent is ${all.json.paid.multiple!.toFixed(1)}× what you pay.`,
        'Sponsored, so not in the multiple: Sponsored.',
        'No plan known, so not in the multiple: (unknown). Set one in cc-cost config, under Claude accounts.',
        'beta ' + dict('en').plan.betaTeam,
        dict('en').plan.note,
    ]);
    assert.deepEqual(texts('.plan-notes p'), all.notes);
    show(sel('30d', { account: 'acc-w' }, DATA_H));
    const work = report(sel('30d', { account: 'acc-w' }, DATA_H));
    assert.equal(text('.plan-notes p'), `Your plan (Team Premiumbeta, $125/month): over this range the API equivalent is ${work.json.accounts[0]!.multiple!.toFixed(1)}× its price.`);
    assert.equal(text('.plan-notes p'), work.notes[0]!.replace(' beta', 'beta'));
    assert.equal($('.plan-notes p .beta')!.getAttribute('title'), textsOf('en').betaTitle);
    show(sel('30d', { account: 'acc-p' }, DATA_H));
    assert.match(text('.plan-notes p')!, /^Your plan \(Max 5x, \$100\/month\)/);
    none('.plan-notes .beta');
    none('.months thead .beta');
    show(sel('30d', { account: 'acc-s' }, DATA_H));
    assert.deepEqual(texts('.plan-notes p').slice(0, 2), [dict('en').plan.noPlan, 'Sponsored, so not in the multiple: Sponsored.']);
});

test('no plan set: the plan report\'s columns all the same, and it says no plan is set', () => {
    const bare = viewData([{ ...macH, accounts: {} }], TABLE);
    const s = sel('30d', {}, bare);
    show(s);
    const r = report(s).report;
    assert.deepEqual(texts('.months thead th'), ['Month', 'Days', 'API equivalent', 'Per 30 days', 'Pro ($20)', 'Max 5x ($100)', 'Max 20x ($200)', 'Limit hits']);
    assert.deepEqual(cells('.months tbody tr').map((c) => c.slice(1)), r.rows.map((row) => line(r, row).slice(1)));
    assert.equal(text('.plan-notes p'), dict('en').plan.noPlan);
});

test('today\'s blocks: a row per account, each block where it falls in the day, the open ones marked, the line at now', () => {
    show();
    assert.deepEqual(texts('.lane-name'), ['Personal', 'Work']);
    assert.deepEqual(texts('.axis span'), ['00', '06', '12', '18', '24']);
    const l = limits(sel('30d', {}, DATA_H));
    const all = l.lanes.flatMap((x) => x.blocks);
    assert.deepEqual(blocks().map((b) => b.textContent), all.map((b) => cli.usd(b.cost) + (b.open ? ', open' : '')));
    assert.deepEqual(blocks().map((b) => b.className), ['blk', 'blk open', 'blk', 'blk open hit']);
    // a window opened yesterday starts at midnight on today's row
    assert.deepEqual(blocks().map((b) => b.getAttribute('style')), [
        'left: 0%; width: calc(20.833333333333336% - 0% - 3px);',
        'left: 50%; width: calc(70.83333333333334% - 50% - 3px);',
        'left: 0%; width: calc(12.5% - 0% - 3px);',
        'left: 37.5%; width: calc(58.333333333333336% - 37.5% - 3px);',
    ]);
    assert.equal(blocks()[3]!.getAttribute('aria-label'), `Work, 09:00–14:00, ${cli.usd(all[3]!.cost)}, 9 calls, 1 limit hit, open`);
    assert.equal(blocks()[2]!.getAttribute('aria-label'), `Work, 22:00–03:00, ${cli.usd(all[2]!.cost)}, 4 calls`);
    assert.deepEqual($$('.now-line').map((x) => x.getAttribute('style')), ['left: 56.25%;', 'left: 56.25%;']);
    // under the blocks: first in its track, so every block and its label paint over it
    assert.ok($$('.track').every((tr) => tr.firstElementChild!.classList.contains('now-line')));
    assert.equal(text('.blocks .readout'), 'The red line is now (13:30). Personal\'s open block closes at 17:00. Work\'s open block closes at 14:00.');
    assert.equal($('.lanes')!.getAttribute('aria-label'), 'Today\'s 5-hour blocks, a row per account');
    // a block of one call
    show(sel('30d', {}, viewData([{ ...macH, hourly: [hour('2026-12-20', 11, 'claude-opus-5-5', 'acc-w', 1)] }], TABLE)));
    assert.match(blocks()[0]!.getAttribute('aria-label')!, /, 1 call, open$/);
});

test('today\'s blocks to the minute: placed, named and closing at the minute the calls give', () => {
    const um = (...iso: string[]) => {
        const set: [number, string][] = [];
        for (const t of iso) addMinute(set, Date.parse(t));
        return set;
    };
    // 05:52 and 10:55 UTC are 08:52 and 13:55 in Istanbul; now 09:15
    const hourly = [{ ...hour('2026-12-20', 8, 'claude-opus-5-5', 'acc-w', 2), um: um('2026-12-20T05:52:00Z', '2026-12-20T05:58:00Z') },
        { ...hour('2026-12-20', 13, 'claude-opus-5-5', 'acc-w', 1), um: um('2026-12-20T10:55:00Z') }];
    show(sel('30d', {}, viewData([{ ...macH, hourly, limits: [] }], TABLE), new Date('2026-12-20T06:15:00Z')));
    assert.deepEqual(blocks().map((b) => b.getAttribute('aria-label')!.split(', ').slice(0, 2).join(', ')), ['Work, 08:52–13:52', 'Work, 13:55–18:55']);
    assert.deepEqual(blocks().map((b) => b.className), ['blk open', 'blk']);
    const pos = (x: number) => `${(x / 24) * 100}%`;
    assert.equal(blocks()[0]!.getAttribute('style'), `left: ${pos(8 + 52 / 60)}; width: calc(${pos(13 + 52 / 60)} - ${pos(8 + 52 / 60)} - 3px);`);
    assert.equal(text('.blocks .readout'), 'The red line is now (09:15). Work\'s open block closes at 13:52.');
});

test('the blocks are one tab stop: the arrows move between them, the one hovered or focused is named', async () => {
    show();
    assert.deepEqual(blocks().map((b) => b.getAttribute('tabindex')), ['-1', '-1', '-1', '0']);
    blocks()[3]!.focus();
    await tick();
    assert.equal(text('.blocks .readout'), blocks()[3]!.getAttribute('aria-label'));
    assert.ok(await key(blocks()[3]!, 'ArrowLeft'));
    assert.ok(focused(blocks()[2]));
    assert.equal(blocks()[2]!.className, 'blk on');
    await key(blocks()[2]!, 'Home');
    assert.ok(focused(blocks()[0]));
    blocks()[0]!.blur();
    await tick();
    await fire(blocks()[1]!, 'mouseenter');
    assert.equal(text('.blocks .readout'), blocks()[1]!.getAttribute('aria-label'));
    await fire($('.lanes')!, 'mouseleave');
    assert.match(text('.blocks .readout')!, /^The red line is now/);
});

test('no block today; the period does not change today\'s blocks', () => {
    show(sel('30d', {}, viewData([macH], TABLE), new Date('2026-12-22T10:30:00Z')));
    assert.equal(text('.blocks .muted'), 'No 5-hour block today.');
    none('.lanes');
    show(sel('7d', {}, DATA_H));
    assert.equal(blocks().length, 4);
});

test('the limit hits, latest first: the account and the limit, when and where; other kinds by their name', () => {
    show();
    assert.deepEqual($$('.hits li').map((li) => [...li.querySelectorAll('p')].map((p) => p.textContent)), [
        ['Work, 5-hour limit', 'December 20 10:40, mac'],
        ['Sponsored, opus weekly limit', 'December 2 11:00, pc'],
        ['Work, weekly limit', 'December 1 15:05, pc'],
    ]);
    show(sel('7d', {}, DATA_H));
    assert.equal($$('.hits li').length, 1);
    show(sel('30d', { machine: ['pc'] }, DATA_H), 'tr');
    assert.deepEqual($$('.hits li p').map((p) => p.textContent).slice(0, 2), ['Sponsored, opus weekly limiti', '2 Aralık 11:00, pc']);
    assert.equal($$('.hits li p')[2]!.textContent, 'Work, haftalık limit');
    show(sel('30d', {}, viewData([pcH], TABLE), new Date('2027-02-01T10:00:00Z')));
    assert.equal(text('.hits .muted'), 'No limit hit in this period.');
});

test('the busiest hours: the heat map of the period\'s hourly cost', () => {
    const s = sel('30d', {}, DATA_H);
    show(s);
    assert.equal(text('.heat-card .sub'), 'Cost by weekday and hour; the stronger the color, the more it cost.');
    assert.equal($$('.cell').length, 168);
    const l = limits(s);
    assert.equal(text('.heat .readout'), 'Busiest: ' + $$('.cell')[l.heat.flat().indexOf(l.max)]!.getAttribute('aria-label'));
    assert.ok(l.max > 0);
});

test('a project filter: the hour-based parts and the limit hits say it does not apply to them', () => {
    show();
    none('.limits .note');
    show(sel('30d', { project: ['api'] }, DATA_H));
    assert.deepEqual(texts('.limits .note'), [
        'The project filter does not apply to limit hits: they have no project.',
        'The project filter does not apply here: hourly data has no project.',
        'The project filter does not apply to limit hits: they have no project.',
        'The project filter does not apply here: hourly data has no project.',
    ]);
    assert.equal(blocks().length, 4);
});

test('without data: each part says there is nothing', () => {
    show(sel('30d', {}, EMPTY));
    assert.equal(text('.months > p.muted'), 'No usage in this period.');
    none('.plan-notes');
    assert.equal(text('.blocks .muted'), 'No 5-hour block today.');
    assert.equal(text('.hits .muted'), 'No limit hit in this period.');
    assert.equal(text('.heat-card .muted'), 'No usage in this period.');
});

test('in Turkish', () => {
    show(sel('all', {}, DATA_H), 'tr');
    assert.deepEqual(texts('.months thead th'), ['Ay', 'Gün', 'API karşılığı', '30 günde', 'Pro ($20)', 'Max 5x ($100)', 'Max 20x ($200)',
        'Team Standard ($25)beta', 'Team Premium ($125)beta', 'Limit aşımı']);
    assert.deepEqual(texts('.months tbody th'), ['Kasım', 'Aralık']);
    assert.equal(text('.months tfoot th'), 'Toplam');
    assert.equal(text('.months .card-head .small'), 'Sponsorlu koltuklar maliyette görünür, plan katsayısına girmez.');
    assert.equal(text('.blocks h2'), 'Bugünün 5 saatlik blokları');
    assert.equal(text('.blocks .readout'), 'Kırmızı çizgi şu an (13:30). Personal: açık blok 17:00 itibarıyla kapanıyor. Work: açık blok 14:00 itibarıyla kapanıyor.');
    assert.match(blocks()[1]!.textContent!, /, açık$/);
    assert.equal(text('.heat-card h2'), 'En yoğun saatler');
});

test('the page shows it on its route, and a machine that did not load is left out of it', () => {
    d.page({ route: 'limits', loaded: LOADED_H });
    assert.equal($('.screen')!.dataset.screen, 'limits');
    assert.equal(blocks().length, 4);
    d.page({ route: 'limits', loaded: { ...LOADED_H, snaps: [pcH], problems: [{ file: 'machines/mac.cc-cost', kind: 'damaged' }] } });
    assert.equal(text('.notices li'), 'machines/mac.cc-cost is damaged, so it is left out.');
    assert.equal(text('.blocks .muted'), 'No 5-hour block today.');
    assert.equal($$('.hits li').length, 2);
});

test('today\'s blocks are the terminal\'s blocks report\'s windows that touch today, in every period and filter', () => {
    const L = dict('en');
    const clock = (label: string) => label.slice(11);
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f, DATA_H);
            show(s);
            // as `cc-cost blocks` is given them: the hourly rows and limit events kept by the machine, account and model filters
            const r = blocksReport(L, s.blockHours, s.blockLimits, { timezone: IST, now: NOW });
            const i = (title: string) => r.cols.findIndex((c) => c.title === title);
            const several = r.cols[0]!.title === L.col.account;
            const want = r.rows
                .filter((row) => (row[i(L.col.start)] as string) < '2026-12-21' && (row[i(L.col.end)] as string) > '2026-12-20 00:00')
                .map((row) => {
                    const calls = row[i(L.col.calls)] as number, hits = row[i(L.col.limitHits)] as number;
                    return [`${several ? row[0] : (s.blockHours[0]?.accountName)}, ${clock(row[i(L.col.start)] as string)}–${clock(row[i(L.col.end)] as string)}`,
                        cli.usd(row[i(L.col.cost)] as number), `${calls} ${calls === 1 ? 'call' : 'calls'}`,
                        ...(hits ? [`${hits} limit ${hits === 1 ? 'hit' : 'hits'}`] : []), ...(row[i(L.col.state)] ? ['open'] : [])].join(', ');
                });
            assert.deepEqual(blocks().map((b) => b.getAttribute('aria-label')).sort(), want.sort(), `${period} ${JSON.stringify(f)}`);
        }
});

test('a limit\'s kind: the known ones by name, one Claude Code added later in its own words, in both languages', () => {
    assert.equal(limitName(dict('en'), 'five_hour'), '5-hour limit');
    assert.equal(limitName(dict('tr'), 'seven_day'), 'haftalık limit');
    assert.equal(limitName(dict('en'), 'seven_day_overage_included'), 'seven day overage included limit');
    assert.equal(limitName(dict('tr'), 'seven_day_overage_included'), 'seven day overage included limiti');
    assert.equal(limitName(dict('en'), 'constructor'), 'constructor limit', 'a type named like an Object property');
});

test('the limit hits are the terminal\'s: as many, of the same kinds, the latest first', () => {
    const L = dict('en');
    const kind = (text: string) => text.slice(text.indexOf(', ') + 2);
    // back to the terminal's key: a known name, else the other kind's words with their underscores
    const type = (k: string) => Object.entries(L.limitTypes).find(([, v]) => v === k)?.[0] ?? k.replace(/ limit$/, '').replace(/ /g, '_');
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f, DATA_H);
            show(s);
            const hits = insights(L, cli.painter(false), { rows: s.rows, hours: s.hours, limits: s.limits, table: TABLE, timezone: IST }).json.rateLimitHits;
            const shown = $$('.hits li .strong').map((p) => type(kind(p.textContent!)));
            const where = `${period} ${JSON.stringify(f)}`;
            assert.equal(shown.length, hits.total, where);
            assert.deepEqual(Object.fromEntries([...new Set(shown)].map((k) => [k, shown.filter((x) => x === k).length])), hits.byType, where);
            if (hits.last) {
                const k = localClock(IST)(hits.last);
                assert.equal(text('.hits li .soft'), `${new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(k.d))} ` +
                    `${String(k.h).padStart(2, '0')}:${String(k.min).padStart(2, '0')}, ${s.limits.find((l) => l.ts === hits.last)!.machine}`, where);
            }
        }
});

// The terminal has no weekday × hour figure: each cell is checked against the hourly rows it sums, and the costliest
// hour of the day against the terminal's insights
test('the heat map: each cell the sum of its hourly rows; the costliest hour as the terminal\'s insights name it', () => {
    const L = dict('en');
    for (const period of PERIODS)
        for (const f of FILTERS) {
            const s = sel(period, f, DATA_H);
            show(s);
            const where = `${period} ${JSON.stringify(f)}`;
            if (!s.hours.length) {
                assert.ok(!$('.heat-grid'), where);
                continue;
            }
            const sums = Array.from({ length: 168 }, () => 0);
            for (const x of s.hours) sums[((new Date(x.d + 'T00:00:00Z').getUTCDay() + 6) % 7) * 24 + x.h] += x.cost;
            assert.deepEqual($$('.cell').map((c) => c.getAttribute('aria-label')!.split(': ')[1]), sums.map(cli.usd), where);
            const byHour = Array.from({ length: 24 }, (_, hr) => sums.filter((_, i) => i % 24 === hr).reduce((a, b) => a + b, 0));
            const busiest = insights(L, cli.painter(false), { rows: s.rows, hours: s.hours, limits: s.limits, table: TABLE, timezone: IST }).json.busiestHour!;
            assert.equal(byHour.indexOf(Math.max(...byHour)), busiest.hour, where);
            close(Math.round(Math.max(...byHour) * 1e4) / 1e4, busiest.cost); // the JSON rounds to four places
        }
});

// a table that may scroll sideways and holds nothing focusable is a named region in the tab order, so the keyboard
// scrolls it too
test('the tables that scroll are reachable by keyboard and named', () => {
    show();
    assert.deepEqual($$('.table-wrap').map((w) => [w.getAttribute('tabindex'), w.getAttribute('role'), w.getAttribute('aria-label')]), [['0', 'region', 'Month by month: the API equivalent against each plan']]);
});
