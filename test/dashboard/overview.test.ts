import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h } from 'preact';
import { storedTable } from '../../src/core/pricing.ts';
import { T, T_LEN, UNKNOWN, type HourRow, type LimitEvent, type Row, type Snapshot } from '../../src/core/types.ts';
import { colorOf, models, overview, PERIODS, planFigures, projects, select, viewData, type Filters, type Period } from '../../src/core/view.ts';
import type { AppProps } from '../../src/dashboard/app.ts';
import { usd } from '../../src/dashboard/format.ts';
import { textsOf, type Lang } from '../../src/dashboard/i18n.ts';
import type { Loaded } from '../../src/dashboard/load.ts';
import { NARROW, Overview, WIDE } from '../../src/dashboard/screens/overview.ts';
import { addMinute, daysBetween } from '../../src/core/aggregate.ts';
import { texts as texts_ } from '../../src/i18n/index.ts';
import { periodJson } from '../../src/reports/reports.ts';
import { close, dom, tick } from './fixture.ts';

// The overview with props a test controls. The figures come from core/view.ts (tested in test/core/view.test.ts); here:
// that every section shows them, in the artboard's order, as the terminal writes amounts and plans.

const TABLE = storedTable(undefined);
const IST = 'Europe/Istanbul'; // UTC+3 all year
const NOW = new Date('2026-12-20T10:30:00Z'); // 13:30 in Istanbul, a Sunday

const counters = (calls: number, over: Partial<Record<keyof typeof T, number>> = {}) => {
    const t = new Array(T_LEN).fill(0);
    t[T.calls] = calls;
    for (const [k, v] of Object.entries(over)) t[T[k as keyof typeof T]] = v;
    return t;
};
const tokens = (calls: number, ctx: number, out = 1000) =>
    counters(calls, { input: 100 * calls, write5m: 2000 * calls, read: (ctx - 2100) * calls, output: out * calls, maxContext: ctx, webSearch: calls });
const row = (d: string, p: string, s: string, m: string, ac: string | undefined, t: number[], over: Partial<Row> = {}): Row =>
    ({ d, p, s, m, ...(ac && { ac }), t, ...over });
const hour = (d: string, h: number, m: string, ac: string, calls = 1): HourRow => ({ d, h, m, ac, t: tokens(calls, 60_000) });
const limit = (ts: string, ac: string, over: Partial<LimitEvent> = {}): LimitEvent => ({ ts, type: 'five_hour', status: 'rejected', ac, ...over });

const mac: Snapshot = {
    schema: 4, machine: 'mac', updated: '2026-12-20T09:00:00Z', timezone: IST,
    accounts: { 'acc-p': { name: 'Personal', plan: 'max5x' }, 'acc-w': { name: 'Work', plan: 'teamPremium' }, 'acc-f': { name: 'Gift', plan: 'free' } },
    rows: [
        row('2026-11-28', 'api', 's1', 'claude-opus-5-5', 'acc-w', tokens(10, 150_000)),
        row('2026-11-28', UNKNOWN, UNKNOWN, 'claude-opus-4-8', undefined, counters(3, { input: 1000, output: 1000 })),
        row('2026-12-01', 'api', 's2', 'claude-opus-5-5', 'acc-w', tokens(40, 320_000)),
        row('2026-12-01', 'web', 's3', 'claude-haiku-5-5', 'acc-p', tokens(20, 140_000)),
        row('2026-12-14', 'web', 's3', 'claude-haiku-5-5', 'acc-p', tokens(5, 30_000)),
        row('2026-12-15', 'docs', 's8', 'claude-haiku-5-5', 'acc-f', tokens(5, 30_000)),
        row('2026-12-19', 'api', 's4', 'claude-opus-5-5', 'acc-w', tokens(12, 600_000), { f: 1 }),
        row('2026-12-20', 'api', 's5', 'claude-sonnet-5-5', 'acc-p', tokens(8, 90_000)),
    ],
    hourly: [
        hour('2026-12-19', 23, 'claude-haiku-5-5', 'acc-p'),
        hour('2026-12-20', 11, 'claude-opus-5-5', 'acc-w', 3),
        hour('2026-12-20', 12, 'claude-sonnet-5-5', 'acc-w', 2),
    ],
    sessions: {},
    limits: [
        limit('2026-12-20T09:10:00Z', 'acc-w'), // 12:10 in Istanbul
        limit('2026-11-29T22:30:00Z', 'acc-p', { type: 'seven_day' }),
    ],
};
const pc: Snapshot = {
    schema: 4, machine: 'pc', updated: '2026-12-16T09:00:00Z', timezone: 'UTC',
    accounts: { 'acc-w': { name: 'Work', plan: 'teamPremium' } },
    rows: [
        row('2026-12-10', 'infra', 's6', 'claude-opus-5-5', 'acc-w', tokens(30, 250_000)),
        row('2026-12-20', 'api', 's7', 'claude-fable-5-2', 'acc-w', tokens(6, 210_000)),
    ],
    hourly: [hour('2026-12-20', 10, 'claude-fable-5-2', 'acc-w')],
    sessions: {},
    limits: [],
};
const DATA = viewData([mac, pc], TABLE);
const sel = (period: Period = '30d', filters: Filters = {}, now = NOW, data = DATA) => select(data, period, filters, now, IST);

const d = dom();
beforeEach(d.open);
afterEach(d.close);
// none(q): an element's absence as a boolean (see fixture.ts)
const { $, $$, text, texts, none } = d;
const show = (s = sel(), lang: Lang = 'en', dark = false) => d.show(h(Overview, { t: textsOf(lang), lang, dark, width: 900, room: 1280, sel: s }));
const sumBars = () => $$('g.day').reduce((a, g) => a + Number(g.dataset.cost), 0);

test('every section of the artboard, in its order', () => {
    show();
    const order = $$('.now, .receipt, .pace, .stats, .daily, .highlights, .tables').map((e) => e.className.split(' ').at(-1));
    assert.deepEqual(order, ['now', 'receipt', 'pace', 'stats', 'daily', 'highlights', 'tables']);
    assert.deepEqual($$('[aria-label]').filter((e) => ['DIV', 'SECTION'].includes(e.tagName)).map((e) => e.getAttribute('aria-label')),
        ['Right now', 'Receipt', 'Pace', 'Split the chart by', 'What stands out', 'Models', 'Models', 'Projects', 'Projects']);
});

test('right now: today\'s spend and each open 5-hour block, with the time left', () => {
    const s = sel();
    const o = overview(s);
    show(s);
    assert.equal(text('.now-label'), 'Right now');
    assert.equal($('.now')!.getAttribute('role'), 'status');
    assert.equal(texts('.now > span')[1], `Today ${usd(o.today)}`);
    // Work's window opened at 10:00 (pc's hour) and closes at 15:00: 1 h 30 min left at 13:30
    assert.equal(text('.block'), `Work, 5-hour block1h 30m left, ${usd(o.open[0]!.cost)} in this block`);
    assert.equal(text('.block strong'), '1h 30m');
    assert.match($('.block .meter span')!.getAttribute('style')!, /width: 70%/);
    show(s, 'tr');
    assert.equal(text('.block'), `Work, 5 saatlik blok1 sa 30 dk kaldı, bu blokta ${usd(o.open[0]!.cost)}`);
    // at 16:00 the window has closed
    show(sel('30d', {}, new Date('2026-12-20T13:00:00Z')));
    assert.equal(text('.now .muted:last-child'), 'No 5-hour block open');
});

test('right now: the time left to the minute, from the minute of the first call', () => {
    const um: [number, string][] = [];
    addMinute(um, Date.parse('2026-12-20T05:52:00Z')); // 08:52 in Istanbul
    const data = viewData([{ ...mac, hourly: [{ ...hour('2026-12-20', 8, 'claude-opus-5-5', 'acc-w'), um }], limits: [] }], TABLE);
    show(sel('30d', {}, new Date('2026-12-20T06:15:00Z'), data)); // 09:15
    assert.equal(text('.block strong'), '4h 37m');
});

test('right now: a project filter leaves the 5-hour blocks whole, and says so as the terminal does', () => {
    show(sel('30d', { project: ['web'] }));
    assert.equal($$('.block').length, 1);
    assert.equal(text('.now .note'), 'The project filter does not apply to the 5-hour blocks: hourly data has no project.');
    show(sel('30d', { project: ['web'] }), 'tr');
    assert.equal(text('.now .note'), 'Proje filtresi 5 saatlik bloklara uygulanmaz: saatlik veride proje yok.');
    show(sel('30d', { model: ['claude-haiku-5-5'] }));
    none('.now .note');
});

test('the receipt: the range, the API equivalent as the CLI totals it, the items, what the plans cost and the multiple', () => {
    const s = sel();
    const o = overview(s);
    show(s);
    const r = $('.receipt')!;
    assert.equal(r.querySelector('p')!.textContent, new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
        .formatRange(new Date('2026-11-28T00:00:00Z'), new Date('2026-12-20T00:00:00Z')));
    assert.equal(text('.receipt h2'), 'API equivalent');
    assert.equal(text('.total'), usd(periodJson(s.rows, 'daily').totals.cost));
    assert.ok(!$('.total')!.classList.contains('mono')); // proportional figures, as the artboard
    assert.deepEqual($$('.item-line').map((l) => [...l.children].map((c) => c.textContent)), o.items.map((x) => [
        { read: 'Cache read', write: 'Cache write', output: 'Output', input: 'Uncached input', web: 'Web search' }[x.key], '', usd(x.cost), x.share.toFixed(1) + '%',
    ]));
    assert.ok($$('.item-line').every((l) => l.classList.contains('mono')));
    assert.match($('.items .meter div')!.getAttribute('style')!, /width: 100%/);
    // Work (Team Premium, beta) and Personal (Max 5x); the sponsored seat is named apart, as the terminal's plan report does
    assert.equal(text('.paid'), 'You pay$225.00');
    const notes = texts('.receipt .small');
    assert.equal(notes[0], 'Team Premiumbeta $125 and Max 5x $100 a month');
    assert.equal($('.receipt .beta')!.getAttribute('title'), textsOf('en').betaTitle);
    assert.equal(notes[1], 'Sponsored, so not in the multiple: Gift.');
    // then, in the terminal's order, the rows from before accounts with no plan, and the Team note for a Team plan in the period
    assert.equal(notes[2], 'No plan known, so not in the multiple: (unknown). Set one in cc-cost config, under Claude accounts.');
    assert.equal(notes[3], `beta ${texts_('en').plan.betaTeam}`);
    assert.equal($$('.receipt .small')[3]!.querySelector('.beta')!.textContent, 'beta');
    const fig = planFigures(s.rows, s.limits, { timezone: IST, plan: s.data.plan, accounts: s.data.accounts });
    const x = fig.paid.multiple!.toFixed(1);
    assert.equal(text('.worth'), `Plan multiple${x}×`);
    assert.equal(notes.at(-1), `Over 30 days at this pace, the API equivalent is ${x}× what you pay.`);
    assert.equal($('.zig')!.getAttribute('aria-hidden'), 'true');
    // what the cache saved, under the items
    assert.equal(text('.receipt .saved'), `Without the cache, reading the same input would have cost ${usd(o.saved)} more.`);
    // a range: its own days
    show(sel({ from: '2026-12-01', to: '2026-12-14' }));
    assert.equal(r.ownerDocument.querySelector('.receipt p')!.textContent, new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
        .formatRange(new Date('2026-12-01T00:00:00Z'), new Date('2026-12-14T00:00:00Z')));
});

test('the receipt in Turkish: multiples and amounts as the terminal writes them', () => {
    const s = sel();
    show(s, 'tr');
    assert.equal(text('.receipt h2'), 'API karşılığı');
    assert.equal(text('.paid'), 'Ödediğin$225.00');
    assert.equal(texts('.receipt .small')[0], 'Team Premiumbeta $125 ve Max 5x $100, aylık');
    assert.match(text('.multiple')!, /^\d+\.\d×$/);
    assert.equal(texts('.receipt .small')[3], `beta ${texts_('tr').plan.betaTeam}`);
    assert.deepEqual(texts('.items .label'), overview(s).items.map((x) => ({ read: 'Önbellek okuma', write: 'Önbellek yazma', output: 'Çıktı', input: 'Önbelleksiz girdi', web: 'Web arama' })[x.key]));
});

test('the receipt without a paid plan: – for what you pay and the multiple, and the terminal\'s note', () => {
    show(sel('30d', { account: 'acc-f' }));
    assert.equal(text('.paid'), 'You pay–');
    assert.equal(text('.multiple'), '–');
    assert.deepEqual(texts('.receipt .small'), [
        'No paid plan to set this against. Give each account its plan in cc-cost config, under Claude accounts.',
        'Sponsored, so not in the multiple: Gift.',
    ]);
    // rows from before accounts, with no plan known: named apart next to the paid ones
    show(sel('all', { machine: ['mac'] }));
    assert.ok(texts('.receipt .small').includes('No plan known, so not in the multiple: (unknown). Set one in cc-cost config, under Claude accounts.'));
    // a plan this version does not know shows as it is written; an own price without a plan as –
    const odd = viewData([{ ...pc, accounts: { 'acc-w': { name: 'Work', plan: 'ultra', price: 300 } } },
        { ...pc, machine: 'pc2', rows: [row('2026-12-20', 'x', 's9', 'claude-opus-5-5', 'acc-o', tokens(1, 1000))], accounts: { 'acc-o': { name: 'Own', price: 40 } } }], TABLE);
    show(sel('30d', {}, NOW, odd));
    assert.equal(texts('.receipt .small')[0], 'ultra $300 and – $40 a month');
});

test('pace: the daily average and its workdays, the month at this pace, against the days before', () => {
    const s30 = sel();
    const o = overview(s30);
    show(s30);
    const stats = () => $$('.stats > div').map((d) => [...d.children].map((c) => c.textContent));
    assert.deepEqual(stats(), [
        // the days with usage, as the terminal's insights count them
        ['Daily average', usd(o.pace.perDay), `${usd(o.pace.perWorkday)} per workday`, '7 of 23 calendar days'],
        // it ends today: December at this pace, though the 30 days start in November
        ['Month-end estimate', usd(o.pace.projected!), 'at this pace, by the end of December'],
        // the archive starts on 28 November, inside the 30 days before
        ['Against the 30 days before', '–', 'nothing recorded to compare with'],
        // the calls, and the cost per call, as the terminal's insights
        ['Calls', '139', `${usd(o.total / 139)} per call`],
    ]);
    assert.equal(o.calls, 139);
    const month = overview(sel('month'));
    show(sel('month'));
    assert.deepEqual(stats()[1], ['Month-end estimate', usd(month.pace.projected!), 'at this pace, by the end of December']);
    const s7 = sel('7d');
    const w = overview(s7);
    show(s7, 'tr');
    const change = Math.round(w.pace.change! * 100);
    assert.deepEqual(stats()[2], ['Önceki 7 güne göre', `${change > 0 ? '+' : ''}${change}%`, `o günlerde ${usd(s7.previous!.reduce((a, r) => a + r.cost, 0))}`]);
    assert.equal(stats()[1]![2], 'bu hızla Aralık sonunda');
    // today is a Sunday: no workday to average over; the day before
    show(sel('today'));
    assert.equal(stats()[0]!.length, 3, 'no empty note');
    assert.equal(stats()[2]![0], 'Against the day before');
    // a range that ends before today: the days before it, as many, and no month-end estimate
    show(sel({ from: '2026-12-13', to: '2026-12-19' }));
    assert.equal(stats()[1]![0], 'Against the 7 days before');
    assert.ok(!stats().some((x) => x[0] === 'Month-end estimate'));
    show(sel('yesterday'));
    assert.ok(!stats().some((x) => x[0] === 'Month-end estimate'));
    // all of it ends today too
    show(sel('all'));
    assert.equal(stats()[1]![0], 'Month-end estimate');
    // nothing at all: no average, no estimate (its figure stays), no cost per call
    show(sel('30d', {}, NOW, viewData([], TABLE)));
    assert.deepEqual(stats()[0], ['Daily average', '–']);
    assert.deepEqual(stats()[1], ['Month-end estimate', '–', 'at this pace, by the end of December']);
    assert.deepEqual(stats().at(-1), ['Calls', '0', '– per call']);
    // all of it: nothing before to compare with
    show(sel('all'));
    assert.deepEqual(stats().at(-2), ['Against the days before', '–', 'nothing recorded to compare with']);
    show(sel('all'), 'tr');
    assert.deepEqual(stats().at(-2), ['Önceki günlere göre', '–', 'karşılaştıracak kayıt yok']);
    assert.deepEqual(stats().at(-1), ['Çağrı', '139', `çağrı başına ${usd(overview(sel('all')).total / 139)}`]);
    assert.equal(stats()[0]!.at(-1), '23 takvim gününden 7 gün');
});

test('the daily chart sits in the pace column; its bars sum to the receipt in every period and filter', () => {
    const filters: Filters[] = [{}, { machine: ['pc'] }, { project: ['api'] }, { model: ['claude-haiku-5-5'] }, { account: 'acc-w' }];
    for (const period of PERIODS)
        for (const f of filters) {
            const s = sel(period, f);
            const o = overview(s);
            show(s);
            const what = `${period} ${JSON.stringify(f)}`;
            close(sumBars(), o.total, what);
            assert.equal(text('.total'), usd(periodJson(s.rows, 'daily').totals.cost), what);
            // one bar per day from the period's own start (for all of it, the first record) to the last day shown
            const first = s.since ?? o.daily.days[0]?.d;
            assert.equal($$('g.day').length, o.daily.keys.length ? daysBetween(first!, o.daily.days.at(-1)!.d) : 0, what);
            // the tables add up to the same total
            close(models(s).rows.reduce((a, r) => a + r.cost, 0), o.total, what);
        }
    show();
    assert.equal($('.pace .card svg')!.getAttribute('width'), '900');
    // the peak day is labeled
    assert.match(text('.peak')!, /× the average$/);
});

test('the overview for the screen\'s width: the pace column beside the receipt; else the figures in a row above, the receipt beside the chart, or on its own row', () => {
    const at = (room: number) => d.show(h(Overview, { t: textsOf('en'), lang: 'en', dark: false, width: 900, room, sel: sel() }));
    // the same sections, whatever the width
    const order = () => $$('.now, .receipt, .pace, .stats, .daily, .highlights, .tables').map((e) => e.className.split(' ').at(-1));
    at(WIDE);
    assert.equal($('.ov-row')!.className, 'ov-row');
    assert.ok(!!$('.pace .daily') && !!$('.pace .highlights'));
    none('.pace-top');
    // under it: the four figures in a row of their own, the chart and what stands out beside the receipt; under NARROW
    // the same order, the receipt on a row of its own (style.css), so nothing is left empty beside it
    for (const [room, layout] of [[WIDE - 1, 'mid'], [NARROW, 'mid'], [NARROW - 1, 'narrow']] as const) {
        at(room);
        assert.deepEqual($$('.overview > *').map((e) => e.className), ['now', `pace-top ${layout}`, `ov-row ${layout}`, 'tables'], String(room));
        assert.deepEqual($$('.pace-top > .pace > *').map((e) => e.className), ['stats']);
        assert.equal($$('.stats > div').length, 4);
        assert.deepEqual($$('.ov-row > *').map((e) => e.className), ['receipt', 'pace-side']);
        assert.deepEqual($$('.pace-side > *').map((e) => e.className), ['card', 'card highlights']);
        assert.ok(!!$('.pace-side .daily svg'));
        assert.deepEqual(order(), ['now', 'pace', 'stats', 'receipt', 'daily', 'highlights', 'tables']);
    }
});

test('a filter that hides a model leaves every other model\'s color where it was', () => {
    const color = () => Object.fromEntries($$('g.day path[data-key]').map((p) => [p.getAttribute('data-key'), p.getAttribute('fill')]));
    show();
    const all = color();
    show(sel('30d', { model: ['claude-haiku-5-5', 'claude-fable-5-2'] }));
    const some = color();
    assert.deepEqual(Object.keys(some).sort(), ['claude-fable-5-2', 'claude-haiku-5-5']);
    for (const [m, c] of Object.entries(some)) assert.equal(c, all[m], m);
    assert.equal(some['claude-haiku-5-5'], colorOf('claude-haiku-5-5', []).color.light);
    show(sel('30d', { model: ['claude-haiku-5-5'] }), 'en', true);
    assert.equal(color()['claude-haiku-5-5'], colorOf('claude-haiku-5-5', []).color.dark);
});

test('what stands out: the peak day, the context, the cache, the limit hits, each with its link', () => {
    const s = sel();
    const hl = overview(s).highlights;
    show(s);
    const notes = () => $$('.hl').map((n) => [n.querySelector('.hl-title')!.textContent, n.querySelector('.hl-text p + p')?.textContent, n.querySelector('a')!.getAttribute('href')]);
    const ratio = hl.peak!.ratio.toFixed(1);
    assert.deepEqual(notes(), [
        [`December 1, ${ratio}× the average`, `Its costliest session, in api on mac, cost ${usd(hl.peak!.session!.cost)}.`, '#sessions'],
        [`${(hl.avgContext / 1000).toFixed(1)}K tokens per call on average`, 'Every call re-reads the whole context, so at this size each one costs a lot; /compact makes the calls after it smaller.', '#sessions'],
        [`Cache hit ${(hl.cacheHit * 100).toFixed(1)}%`, 'Most of the prompt is read from the cache; the length of the conversation is what costs.', '#models'],
        ['2 rate-limit hits', 'The last on December 20 at 12:10, Work on mac.', '#limits'],
    ]);
    assert.deepEqual($$('.hl .icon').map((i) => i.className), ['icon warn', 'icon ink', 'icon good', 'icon crit']);
    assert.equal($('.highlights .scroll')!.getAttribute('tabindex'), '0');
    show(s, 'tr');
    assert.deepEqual(notes()[0]!.slice(0, 2), [`1 Aralık, ortalamanın ${ratio} katı`,
        `O günün en pahalı oturumu, mac makinesinde api projesinde, ${usd(hl.peak!.session!.cost)} tuttu.`]);
    assert.equal(notes()[3]![0], '2 limit aşımı');
    // one small session: no peak, a short context, a cold cache, one hit
    const cold = viewData([{ ...pc, rows: [row('2026-12-20', 'api', 's7', 'claude-fable-5-2', 'acc-w', counters(2, { input: 50_000, output: 100, maxContext: 30_000 }))],
        limits: [limit('2026-12-20T08:00:00Z', 'acc-w')] }], TABLE);
    show(sel('30d', {}, NOW, cold));
    assert.deepEqual(notes(), [
        ['25.0K tokens per call on average', 'The largest call read 30.0K tokens.', '#sessions'],
        ['Cache hit 0.0%', 'Less of the prompt comes from the cache, so more of it is billed at the full input price.', '#models'],
        ['1 rate-limit hit', 'The last on December 20 at 11:00, Work on pc.', '#limits'],
    ]);
    // a peak whose rows have no session: the day alone
    const legacy = viewData([{ ...pc, rows: [row('2026-12-10', UNKNOWN, UNKNOWN, 'claude-opus-5-5', undefined, tokens(30, 250_000)),
        ...['2026-12-11', '2026-12-12', '2026-12-13'].map((d) => row(d, 'api', 's1', 'claude-haiku-5-5', undefined, tokens(1, 1000)))] }], TABLE);
    show(sel('30d', {}, NOW, legacy));
    assert.match(text('.hl-title')!, /^December 10, /);
    assert.equal($$('.hl')[0]!.querySelectorAll('.hl-text p').length, 1);
});

test('the top models and projects: four each, with their share and context, and a link to all', () => {
    const s = sel('all');
    show(s);
    const tables = $$('.tables section');
    assert.deepEqual(tables.map((tb) => [tb.querySelector('h2')!.textContent, tb.querySelector('a')!.getAttribute('href'), tb.querySelector('a')!.textContent]),
        [['Models', '#models', 'All'], ['Projects', '#projects', 'All']]);
    assert.deepEqual([...tables[0]!.querySelectorAll('thead th')].map((th) => th.textContent), ['Model', 'Cost', 'Share', 'Avg context']);
    const body = (i: number) => [...tables[i]!.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
    const m = models(s).rows.slice(0, 4);
    assert.deepEqual(body(0), m.map((r) => [r.model, usd(r.cost), r.share.toFixed(1) + '%', (r.avgContext / 1000).toFixed(1) + 'K']));
    assert.deepEqual(body(1).map((r) => r[0]), projects(s).rows.slice(0, 4).map((p) => p.project));
    show(s, 'tr');
    assert.deepEqual([...$$('.tables section')[1]!.querySelectorAll('thead th')].map((th) => th.textContent), ['Proje', 'Maliyet', 'Pay', 'Ort. bağlam']);
    assert.equal(text('.tables a'), 'Tümü');
});

test('without data: zero amounts, and each section says there is nothing', () => {
    const empty = viewData([], TABLE);
    show(sel('30d', {}, NOW, empty));
    assert.equal(text('.total'), '$0.00');
    assert.equal(text('.items p'), 'No usage in this period.');
    assert.equal(text('.daily .empty'), 'No usage in this period.');
    assert.equal(text('.highlights .scroll p'), 'Nothing stands out in this period.');
    assert.deepEqual(texts('.tables section p'), ['No usage in this period.', 'No usage in this period.']);
    assert.equal(text('.now .muted:last-child'), 'No 5-hour block open');
    assert.equal(text('.paid'), 'You pay–');
    // all of it, with nothing: no dates to show
    show(sel('all', {}, NOW, empty), 'tr');
    assert.equal(text('.receipt h2'), 'API karşılığı');
    assert.equal($('.receipt .paper > div')!.firstElementChild!.tagName, 'H2');
    assert.equal(text('.highlights .scroll p'), 'Bu dönemde dikkat çeken bir şey yok.');
});

// ---------- in the page

const LOADED: Loaded = { snaps: [mac, pc], prices: TABLE, old: [], problems: [] };
const page = (over: Partial<AppProps> = {}) => d.page({ loaded: LOADED, ...over });

test('the page shows the overview on its route, drawn at the width it was given, in its theme', async () => {
    page();
    assert.equal($('.screen .overview')!.parentElement!.dataset.screen, 'overview');
    assert.equal($('.daily svg')!.getAttribute('width'), '640');
    assert.equal($('g.day path')!.getAttribute('fill'), colorOf('claude-opus-5-5', []).color.light);
    page({ themePref: 'dark' });
    assert.equal($('g.day path')!.getAttribute('fill'), colorOf('claude-opus-5-5', []).color.dark);
    page({ route: 'models' });
    none('.overview');
    // the period and account chosen in the shell change the overview with it
    page();
    $$('.periods button').find((b) => b.textContent === 'All')!.click();
    await tick();
    assert.equal(text('.total'), usd(overview(sel('all')).total));
});

test('a machine that did not load is named, and the overview shows the others', () => {
    page({ loaded: { ...LOADED, snaps: [pc], problems: [{ file: 'machines/mac.cc-cost', kind: 'damaged' }] } });
    assert.equal(text('.notices li'), 'machines/mac.cc-cost is damaged, so it is left out.');
    const s = select(viewData([pc], TABLE), '30d', {}, NOW, IST);
    assert.equal(text('.total'), usd(overview(s).total));
    close(sumBars(), overview(s).total);
});

test('a failed absence check names the selector and stays small (an element in assert.equal\'s diff once took the machine\'s memory)', () => {
    show();
    assert.throws(() => none('.receipt'), (e: Error) => e.message === '.receipt is shown');
});

test('a fixed period has a bar for each of its days, the days before the first record included; all of it starts at the first record', () => {
    const three = viewData([{ ...pc, rows: ['2026-12-12', '2026-12-15', '2026-12-20'].map((d) => row(d, 'api', 's1', 'claude-opus-5-5', 'acc-w', tokens(2, 50_000))) }], TABLE);
    show(sel('30d', {}, NOW, three));
    const days = () => $$('g.day');
    assert.equal(days().length, 30);
    assert.match(days()[0]!.getAttribute('aria-label')!, /^Nov 21 Sat: \$0\.00$/);
    assert.match(days()[29]!.getAttribute('aria-label')!, /^Dec 20 Sun: /);
    close(sumBars(), overview(sel('30d', {}, NOW, three)).total);
    show(sel('7d', {}, NOW, three));
    assert.equal(days().length, 7);
    show(sel('month', {}, NOW, three));
    assert.equal(days().length, 20);
    show(sel('all', {}, NOW, three));
    assert.equal(days().length, 9);
    assert.match(days()[0]!.getAttribute('aria-label')!, /^Dec 12 /);
});

test('no usage in the period: the chart says which days the records cover', () => {
    show(sel({ from: '2026-11-01', to: '2026-11-10' }));
    assert.equal(text('.daily .empty'), 'No usage in this period. Records cover Nov 28 – Dec 20.');
    show(sel({ from: '2026-11-01', to: '2026-11-10' }), 'tr');
    assert.equal(text('.daily .empty'), 'Bu dönemde kullanım yok. Kayıtlar 28 Kas – 20 Ara arasını kapsıyor.');
});

// a table that may scroll sideways and holds nothing focusable is a named region in the tab order, so the keyboard
// scrolls it too
test('the tables that scroll are reachable by keyboard and named', () => {
    show(sel('all'));
    assert.deepEqual($$('.table-wrap').map((w) => [w.getAttribute('tabindex'), w.getAttribute('role'), w.getAttribute('aria-label')]), [['0', 'region', 'Models'], ['0', 'region', 'Projects']]);
});

test('the first opening: once the chart has its width the bars rise and the total counts up from 0 to the exact amount; assistive tech reads the amount throughout; once only', async () => {
    const win = d.win();
    // the frames and the clock, the test's own
    let clock = 0;
    const frames: ((now: number) => void)[] = [];
    win.requestAnimationFrame = ((fn: (now: number) => void) => frames.push(fn)) as typeof win.requestAnimationFrame;
    const cancelled: number[] = [];
    win.cancelAnimationFrame = ((id: number) => void cancelled.push(id)) as typeof win.cancelAnimationFrame;
    Object.defineProperty(win.performance, 'now', { configurable: true, value: () => clock });
    const s = sel();
    const amount = usd(overview(s).total);
    const draw = (over: { width?: number; intro?: boolean; split?: 'model' | 'project' } = {}) =>
        d.show(h(Overview, { t: textsOf('en'), lang: 'en', dark: false, width: 900, room: 1280, sel: s, intro: true, split: 'model', onSplit: () => {}, ...over }));
    const frame = async (at: number) => {
        clock = at;
        frames.shift()!(at);
        await tick();
    };
    // the first drawing has no width yet: nothing moves
    draw({ width: 0 });
    await tick();
    assert.equal(frames.length, 0);
    assert.equal(text('.receipt .total'), amount);
    // with its width: from 0, the digits hidden from assistive tech, the amount in a span it reads
    draw();
    await tick();
    assert.equal($('.daily')!.className, 'daily intro');
    const digits = () => $('.receipt .total [aria-hidden="true"]');
    assert.equal(digits()!.textContent, '$0.00');
    assert.equal(text('.receipt .total .vh'), amount);
    // a frame stamped before the count began: still from 0, never below
    await frame(-16);
    assert.equal(digits()!.textContent, '$0.00');
    await frame(350);
    const half = overview(s).total * (1 - 0.5 ** 3);
    assert.equal(digits()!.textContent, usd(half));
    assert.equal(text('.receipt .total .vh'), amount);
    // a redraw meanwhile leaves the digits to the count
    draw({ split: 'project' });
    await tick();
    assert.equal(digits()!.textContent, usd(half));
    await frame(700);
    assert.equal(frames.length, 0);
    assert.ok(!digits());
    assert.equal($('.receipt .total')!.innerHTML, amount, 'the amount alone at rest');
    // never again in this overview, nor in one drawn without the first opening
    draw({ width: 640 });
    await tick();
    assert.equal(frames.length, 0);
    d.show(null);
    draw({ intro: false });
    await tick();
    assert.deepEqual([frames.length, $('.daily')!.className, text('.receipt .total')], [0, 'daily', amount]);
    // gone before it ends: its frame is let go
    d.show(null);
    draw();
    await tick();
    const pending = cancelled.length;
    d.show(null);
    assert.equal(cancelled.length, pending + 1);
});
