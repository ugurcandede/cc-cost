import assert from 'node:assert/strict';
import { test } from 'node:test';
import { painter } from '../../src/cli/format.ts';
import { addMinute, applyFilter, avgContext, localClock, totals, type MachineLimit, type PricedHour } from '../../src/core/aggregate.ts';
import { storedTable } from '../../src/core/pricing.ts';
import { T, T_LEN, UNKNOWN, type HourRow, type LimitEvent, type Row, type Snapshot } from '../../src/core/types.ts';
import {
    attribution, blocksOf, cacheSaving, insightFigures, colorOf, coverage, firstOfLast, GRAY, hoursLeft, limits, limitsInRange, machines, models, ORDER, OTHER, overview, PALETTE, PERIODS,
    minuteLabel, periodRange, projects, select, seriesColor, sessions, shiftDay, SPLITS, viewData, type Filters, type Period,
} from '../../src/core/view.ts';
import { texts } from '../../src/i18n/index.ts';
import { dimensionJson, periodJson, planReport } from '../../src/reports/reports.ts';

const en = texts('en');
const TABLE = storedTable(undefined);
const IST = 'Europe/Istanbul'; // UTC+3 all year
const NOW = new Date('2026-12-20T10:30:00Z'); // 13:30 in Istanbul

const counters = (calls: number, over: Partial<Record<keyof typeof T, number>> = {}) => {
    const t = new Array(T_LEN).fill(0);
    t[T.calls] = calls;
    for (const [k, v] of Object.entries(over)) t[T[k as keyof typeof T]] = v;
    return t;
};
const tokens = (calls: number, ctx: number, out = 1000) =>
    counters(calls, { input: 100 * calls, write5m: 2000 * calls, read: (ctx - 2100) * calls, output: out * calls, maxContext: ctx,
        [ctx < 50_000 ? 'ctx50k' : ctx < 200_000 ? 'ctx200k' : ctx < 500_000 ? 'ctx500k' : 'ctxOver500k']: calls });
const row = (d: string, p: string, s: string, m: string, ac: string | undefined, t: number[], over: Partial<Row> = {}): Row =>
    ({ d, p, s, m, ...(ac && { ac }), t, ...over });
const hour = (d: string, h: number, m: string, ac: string, calls = 1): HourRow => ({ d, h, m, ac, t: tokens(calls, 60_000) });
const limit = (ts: string, ac: string, over: Partial<LimitEvent> = {}): LimitEvent => ({ ts, type: 'five_hour', status: 'rejected', ac, ...over });

const mac: Snapshot = {
    schema: 4, machine: 'mac', updated: '2026-12-20T09:00:00Z', timezone: IST, id: 'id-mac',
    accounts: { 'acc-p': { name: 'Personal', plan: 'max5x' }, 'acc-w': { name: 'Work', plan: 'teamPremium' } },
    rows: [
        row('2026-11-28', 'api', 's1', 'claude-opus-5-5', 'acc-w', tokens(10, 150_000)),
        row('2026-11-28', UNKNOWN, UNKNOWN, 'claude-opus-4-8', undefined, counters(3, { input: 1000, output: 1000 })),
        row('2026-12-01', 'api', 's2', 'claude-opus-5-5', 'acc-w', tokens(40, 320_000)),
        row('2026-12-01', 'web', 's3', 'claude-haiku-5-5', 'acc-p', tokens(20, 140_000), { hi: { '100000': [0, 0, 0, 2_000_000, 10_000] } }),
        row('2026-12-14', 'web', 's3', 'claude-haiku-5-5', 'acc-p', tokens(5, 30_000)),
        row('2026-12-19', 'api', 's4', 'claude-opus-5-5', 'acc-w', tokens(12, 600_000), { f: 1, a: 'Explore', k: 'debugging', x: 'context7', e: 'high' }),
        row('2026-12-20', 'api', 's5', 'claude-sonnet-5-5', 'acc-p', tokens(8, 90_000)),
        row('2026-12-20', 'api', 's5', 'claude-new-9', 'acc-p', tokens(1, 1000)), // no price: left out
    ],
    hourly: [
        hour('2026-12-19', 23, 'claude-haiku-5-5', 'acc-p'),
        hour('2026-12-20', 11, 'claude-opus-5-5', 'acc-w', 3),
        hour('2026-12-20', 12, 'claude-sonnet-5-5', 'acc-w', 2),
        hour('2026-12-01', 9, 'claude-opus-5-5', 'acc-w', 4),
    ],
    sessions: {
        s1: { p: 'api', first: '2026-11-28T08:00:00Z', last: '2026-11-28T09:30:00Z' },
        s2: { p: 'api', first: '2026-12-01T06:00:00Z', last: '2026-12-01T11:40:00Z' },
        s3: { p: 'web', first: '2026-12-01T07:00:00Z', last: '2026-12-14T10:00:00Z' },
        s4: { p: 'api', first: '2026-12-19T12:00:00Z', last: '2026-12-19T13:00:00Z' },
    },
    limits: [
        limit('2026-12-20T09:10:00Z', 'acc-w'), // 12:10 in Istanbul, inside the 11:00 window
        limit('2026-12-20T09:20:00Z', 'acc-w', { status: 'allowed_warning' }),
        limit('2026-11-29T22:30:00Z', 'acc-p', { type: 'seven_day' }), // 30 November in Istanbul
    ],
};
const pc: Snapshot = {
    schema: 4, machine: 'pc', updated: '2026-12-16T09:00:00Z', timezone: 'UTC', id: 'id-pc',
    accounts: { 'acc-w': { name: 'Work', plan: 'teamPremium' } },
    rows: [
        row('2026-12-10', 'infra', 's6', 'claude-opus-5-5', 'acc-w', tokens(30, 250_000)),
        row('2026-12-20', 'api', 's7', 'claude-fable-5-2', 'acc-w', tokens(6, 210_000)),
    ],
    hourly: [hour('2026-12-20', 10, 'claude-fable-5-2', 'acc-w')],
    sessions: { s6: { p: 'infra', first: '2026-12-10T10:00:00Z', last: '2026-12-10T12:00:00Z' } },
    limits: [],
};
const DATA = viewData([mac, pc], TABLE);
const sel = (period: Period, filters: Filters = {}, now = NOW, tz = IST) => select(DATA, period, filters, now, tz);
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const close = (a: number, b: number, what?: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what ?? ''} ${a} != ${b}`);

// ---------- periods and filters

test('periods: their first and last day in the local zone; the named ones end today, yesterday\'s yesterday', () => {
    assert.deepEqual(PERIODS, ['today', 'yesterday', '7d', '30d', '90d', 'month', 'all']);
    const today = '2026-12-20';
    assert.deepEqual(PERIODS.map((p) => periodRange(p, today)), [
        { from: '2026-12-20', to: today }, { from: '2026-12-19', to: '2026-12-19' }, { from: '2026-12-14', to: today }, { from: '2026-11-21', to: today },
        { from: '2026-09-22', to: today }, { from: '2026-12-01', to: today }, { from: undefined, to: today },
    ]);
    assert.deepEqual(periodRange({ from: '2026-12-01', to: '2026-12-05' }, today), { from: '2026-12-01', to: '2026-12-05' });
    assert.equal(firstOfLast(today, 1), today);
    assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
    for (const p of PERIODS) {
        const s = sel(p);
        assert.equal(s.today, today);
        assert.equal(s.since, periodRange(p, today).from);
        assert.equal(s.until, periodRange(p, today).to);
        assert.ok(s.rows.every((r) => (!s.since || r.d >= s.since) && r.d <= s.until), p);
        assert.ok(s.hours.every((h) => (!s.since || h.d >= s.since) && h.d <= s.until), p);
    }
    assert.deepEqual([...new Set(sel('yesterday').rows.map((r) => r.d))], ['2026-12-19']);
    assert.deepEqual([...new Set(sel('today').rows.map((r) => r.d))], ['2026-12-20']);
    assert.equal(sel('all').rows.length, DATA.rows.length);
    assert.equal(sel('all').from, '2026-11-28', 'all starts at the first day recorded');
    assert.equal(sel('7d').from, '2026-12-14');
    assert.equal(sel('30d').from, '2026-11-28', 'never before the first day the filters keep');
    assert.equal(sel('30d', { machine: ['pc'] }).from, '2026-12-10');
});

test('periods: a month boundary east of UTC counts by the local day', () => {
    const now = new Date('2026-11-30T22:30:00Z'); // 1 December, 01:30 in Istanbul
    const local = sel('month', {}, now);
    assert.equal(local.today, '2026-12-01');
    assert.equal(local.since, '2026-12-01');
    assert.deepEqual([...new Set(local.rows.map((r) => r.d))].sort(), ['2026-12-01', '2026-12-14', '2026-12-10', '2026-12-19', '2026-12-20'].sort());
    const utc = sel('month', {}, now, 'UTC');
    assert.equal(utc.today, '2026-11-30');
    assert.equal(utc.since, '2026-11-01');
    // the limit at 22:30 UTC on 29 November is on the 30th in Istanbul, the 29th in UTC
    assert.equal(sel('today', { account: 'acc-p' }, new Date('2026-11-30T12:00:00Z')).limits.length, 1);
    assert.equal(sel('today', { account: 'acc-p' }, new Date('2026-11-30T12:00:00Z'), 'UTC').limits.length, 0);
});

test('filters: exact machine, project, model and account; hours ignore only the project', () => {
    const all = sel('all');
    const byMachine = sel('all', { machine: ['pc'] });
    assert.ok(byMachine.rows.length && byMachine.rows.every((r) => r.machine === 'pc'));
    assert.ok(byMachine.hours.every((h) => h.machine === 'pc'));
    assert.deepEqual(byMachine.limits, []);
    const byModel = sel('all', { model: ['claude-opus-5-5'] });
    assert.ok(byModel.rows.length && byModel.rows.every((r) => r.m === 'claude-opus-5-5' && !r.f), 'the fast mode is another model');
    assert.ok(byModel.hours.every((h) => h.m === 'claude-opus-5-5'));
    assert.deepEqual(sel('all', { model: ['claude-opus-5-5-fast'] }).rows.map((r) => r.s), ['s4']);
    const byProject = sel('all', { project: ['api', 'infra'] });
    assert.ok(byProject.rows.every((r) => ['api', 'infra'].includes(r.p)));
    assert.equal(byProject.partialHours, true);
    assert.equal(byProject.hours.length, all.hours.length);
    assert.equal(all.partialHours, false);
    const byAccount = sel('all', { account: 'acc-p' });
    assert.ok(byAccount.rows.length && byAccount.rows.every((r) => r.account === 'acc-p'));
    assert.ok(byAccount.hours.every((h) => h.account === 'acc-p'));
    assert.deepEqual(byAccount.limits.map((l) => l.type), ['seven_day']);
    assert.deepEqual(sel('all', { account: UNKNOWN }).rows.map((r) => r.m), ['claude-opus-4-8']);
    // empty lists filter nothing
    assert.equal(sel('all', { machine: [], project: [], model: [] }).rows.length, all.rows.length);
});

test('the previous span: same length, same filters, only when the archive covers it', () => {
    const week = sel('7d');
    assert.deepEqual([...new Set(week.previous!.map((r) => r.d))].sort(), ['2026-12-10']);
    assert.equal(sel('today').previous!.length, 1, 'yesterday');
    assert.equal(sel('30d').previous, undefined, 'the archive starts inside the 30 days before');
    assert.equal(sel('all').previous, undefined);
    assert.deepEqual(sel('7d', { machine: ['mac'] }).previous, []);
});

// ---------- the same figures as the terminal

const CASES: [Period, Filters][] = [
    ['all', {}], ['30d', {}], ['7d', {}], ['month', {}], ['today', {}], ['yesterday', {}], ['90d', {}], ['all', { machine: ['mac'] }], ['all', { project: ['api'] }],
    ['30d', { model: ['claude-haiku-5-5'] }], ['all', { account: 'acc-w' }], [{ from: '2026-11-29', to: '2026-12-10' }, {}],
    [{ from: '2026-11-01', to: '2026-12-01' }, { account: 'acc-w' }],
];
// The CLI's rows for the same choice: its filter (--since, and --until for a period that ends before today), with names
// that match one value each
const cli = (period: Period, f: Filters) => {
    const today = localClock(IST)(NOW.toISOString()).d;
    const { from: since, to } = periodRange(period, today);
    const until = to < today ? to : undefined;
    const name = f.account && DATA.accounts.get(f.account)!.label;
    const filter = { since, until, machine: f.machine, project: f.project, model: f.model, account: name ? [name] : undefined };
    return {
        rows: applyFilter(DATA.rows, filter),
        limits: limitsInRange(DATA.limits, IST, since, until, (l) => (!f.machine || f.machine.includes(l.machine)) && (!name || l.accountName === name)),
    };
};

test('totals, models, projects and sessions equal the terminal reports for the same choice', () => {
    for (const [period, f] of CASES) {
        const what = `${period} ${JSON.stringify(f)}`;
        const s = sel(period, f);
        const { rows } = cli(period, f);
        assert.deepEqual(s.rows, rows, what);
        assert.equal(r4(overview(s).total), periodJson(rows, 'daily').totals.cost, what);
        assert.deepEqual(models(s).rows.map((m) => ({ model: m.model, cost: r4(m.cost), calls: m.calls, avgContext: Math.round(m.avgContext) })),
            dimensionJson(en, rows, 'models').models.map((m) => ({ model: m.model, cost: m.cost, calls: m.calls, avgContext: m.avgContext })), what);
        assert.deepEqual(projects(s).rows.map((p) => ({ project: p.project, cost: r4(p.cost), calls: p.calls, sessions: p.sessions })),
            dimensionJson(en, rows, 'projects').projects.map((p) => ({ project: p.project, cost: p.cost, calls: p.calls, sessions: p.sessions })), what);
        assert.deepEqual(sessions(s).rows.map((x) => ({ session: x.id, project: x.project, machine: x.machine, cost: r4(x.cost), calls: x.calls })),
            dimensionJson(en, rows, 'sessions').sessions.map((x) => ({ session: x.session, project: x.project, machine: x.machine, cost: x.cost, calls: x.calls })), what);
    }
});

test('the plan figures equal the terminal plan report for the same choice', () => {
    for (const [period, f] of CASES) {
        const s = sel(period, f);
        const { rows, limits: lim } = cli(period, f);
        assert.deepEqual(s.limits, lim);
        const json = planReport(en, painter(false), rows, lim, { timezone: IST, accounts: DATA.accounts }).json;
        const p = limits(s).plan;
        assert.deepEqual(p.months.map((m) => ({ month: m.month, days: m.days, cost: r4(m.cost), per30Days: r4(m.perMonth), limitHits: m.hits })), json.months);
        assert.deepEqual({ days: p.total.days, cost: r4(p.total.cost), per30Days: r4(p.total.perMonth), limitHits: p.total.hits }, json.total);
        assert.deepEqual(p.accounts.map((a) => ({ account: a.name, multiple: a.multiple === undefined ? null : r4(a.multiple), limitHits: a.hits })),
            json.accounts.map((a) => ({ account: a.account, multiple: a.multiple, limitHits: a.limitHits })));
        assert.equal(p.paid.multiple === undefined ? null : r4(p.paid.multiple), json.paid.multiple);
    }
});

test('a range: only its days, its figures and its hours; the day it ends, not today, closes it', () => {
    const range = { from: '2026-11-29', to: '2026-12-10' };
    const s = sel(range);
    assert.deepEqual([s.since, s.until, s.from], ['2026-11-29', '2026-12-10', '2026-11-29']);
    assert.deepEqual([...new Set(s.rows.map((r) => r.d))].sort(), ['2026-12-01', '2026-12-10']);
    assert.deepEqual(s.hours.map((x) => x.d), ['2026-12-01']);
    assert.deepEqual(s.limits.map((l) => l.ts), ['2026-11-29T22:30:00Z'], 'the 30th in Istanbul');
    const o = overview(s);
    assert.deepEqual([o.daily.days[0]!.d, o.daily.days.at(-1)!.d, o.daily.days.length], ['2026-11-29', '2026-12-10', 12]);
    assert.equal(o.pace.days, 12);
    close(o.pace.perDay, o.total / 12);
    assert.equal(o.pace.projected, undefined, 'it ends before today: no month-end estimate');
    // against the 12 days before it, 17 to 28 November: the archive starts on the 28th, inside them
    assert.equal(s.previous, undefined);
    // today's spend in the "right now" strip is today's, whatever the period
    assert.equal(o.today, overview(sel('today')).today);
    assert.ok(o.today > 0);
    // the heat map sums the range's hours
    close(limits(s).heat.flat().reduce((a, b) => a + b, 0), s.hours.reduce((a, x) => a + x.cost, 0));
    assert.ok(limits(s).max > 0);
    // a range that starts before the first record: its days from the first record on, as a named period's
    const early = sel({ from: '2026-11-01', to: '2026-12-01' });
    assert.equal(early.from, '2026-11-28');
    assert.deepEqual(overview(early).daily.days.map((x) => x.d), ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);
    // a range with no record in it: its own days, nothing in them
    const none = sel({ from: '2026-11-01', to: '2026-11-10' });
    assert.deepEqual([none.from, none.rows.length, overview(none).daily.days.length, overview(none).total], ['2026-11-01', 0, 10, 0]);
    // the 7 days before a week that ends yesterday
    const week = sel({ from: '2026-12-13', to: '2026-12-19' });
    assert.deepEqual([...new Set(week.previous!.map((r) => r.d))], ['2026-12-10']);
    assert.equal(overview(sel('yesterday')).pace.days, 1);
});

test('a range across a month end and a clock change counts days in the page\'s zone, as the CLI\'s --since and --until in that zone', () => {
    // Berlin leaves summer time on 25 October 2026
    const BER = 'Europe/Berlin';
    const snap: Snapshot = {
        ...pc, timezone: BER,
        rows: ['2026-10-24', '2026-10-25', '2026-10-31', '2026-11-01', '2026-11-02'].map((d, i) => row(d, 'api', `b${i}`, 'claude-opus-5-5', 'acc-w', tokens(i + 1, 50_000))),
        hourly: [hour('2026-10-25', 2, 'claude-opus-5-5', 'acc-w'), hour('2026-11-01', 0, 'claude-opus-5-5', 'acc-w')],
        limits: [
            limit('2026-10-24T22:30:00Z', 'acc-w'), // 25 October, 00:30 summer time
            limit('2026-10-31T23:30:00Z', 'acc-w'), // 1 November, 00:30 winter time
            limit('2026-11-01T23:30:00Z', 'acc-w'), // 2 November
        ],
    };
    const data = viewData([snap], TABLE);
    const range = { from: '2026-10-25', to: '2026-11-01' };
    const s = select(data, range, {}, NOW, BER);
    assert.deepEqual(s.rows, applyFilter(data.rows, { since: range.from, until: range.to }));
    assert.deepEqual(s.limits, limitsInRange(data.limits, BER, range.from, range.to));
    assert.deepEqual(s.limits.map((l) => l.ts), ['2026-10-24T22:30:00Z', '2026-10-31T23:30:00Z']);
    assert.deepEqual(s.hours.map((x) => x.d), ['2026-10-25', '2026-11-01']);
    assert.equal(overview(s).daily.days.length, 8);
    assert.equal(r4(overview(s).total), periodJson(applyFilter(data.rows, { since: range.from, until: range.to }), 'daily').totals.cost);
    // in UTC the same range holds other limit hits
    assert.deepEqual(select(data, range, {}, NOW, 'UTC').limits.map((l) => l.ts), ['2026-10-31T23:30:00Z', '2026-11-01T23:30:00Z']);
});

test('the daily split: every model; the costliest seven accounts, projects or machines and the rest as one; each day adds up', () => {
    const projectsOf = viewData([{ ...pc, rows: Array.from({ length: 15 }, (_, i) => row(shiftDay('2026-12-01', i), `p${i}`, `s${i}`, 'claude-opus-5-5', 'acc-w', tokens(15 - i, 50_000))) }], TABLE);
    const s = select(projectsOf, 'all', {}, NOW, IST);
    const o = overview(s, 'project');
    assert.equal(o.daily.split, 'project');
    assert.deepEqual(o.daily.keys, ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', OTHER]);
    assert.deepEqual(o.daily.names, [...o.daily.keys.slice(0, 7), OTHER]);
    close(o.daily.days.reduce((a, d) => a + (d.parts[OTHER] ?? 0), 0), s.rows.filter((r) => +r.p.slice(1) >= 7).reduce((a, r) => a + r.cost, 0), 'the rest');
    for (const d of o.daily.days) close(Object.values(d.parts).reduce((a, v) => a + v, 0), d.total, d.d);
    // seven or fewer: no "other"
    assert.deepEqual(overview(select(projectsOf, 'all', { project: ['p3', 'p9'] }, NOW, IST), 'project').daily.keys, ['p3', 'p9']);
    // accounts by id, named by their label; machines by name
    const a = overview(sel('all'), 'account');
    assert.deepEqual(a.daily.keys, ['acc-w', 'acc-p', UNKNOWN]);
    assert.deepEqual(a.daily.names, ['Work', 'Personal', UNKNOWN]);
    assert.deepEqual(overview(sel('all'), 'machine').daily.keys, ['mac', 'pc']);
    assert.deepEqual(SPLITS, ['model', 'account', 'project', 'machine']);
});

test('split colors: the palette in order of cost over all the data, gray past it; the rest gray and hatched; a filter moves none', () => {
    const n = PALETTE.length;
    const projectsOf = viewData([{ ...pc, rows: Array.from({ length: n + 2 }, (_, i) => row(shiftDay('2026-12-01', i), `p${i}`, `s${i}`, 'claude-opus-5-5', 'acc-w', tokens(n + 2 - i, 50_000))) }], TABLE);
    const all = projectsOf.rows;
    for (let i = 0; i < n; i++) assert.deepEqual(seriesColor('project', `p${i}`, all), { color: PALETTE[i], hatch: false }, `p${i}`);
    assert.deepEqual(seriesColor('project', `p${n}`, all), { color: GRAY, hatch: false }, 'past the palette: gray, not hatched');
    assert.deepEqual(seriesColor('project', OTHER, all), { color: GRAY, hatch: true });
    assert.deepEqual(seriesColor('project', 'nowhere', all), { color: GRAY, hatch: false });
    // a filter that hides the costliest keys leaves the others' colors
    const narrow = select(projectsOf, 'all', { project: ['p5', `p${n + 1}`] }, NOW, IST);
    assert.deepEqual(overview(narrow, 'project').daily.keys.map((k) => seriesColor('project', k, narrow.data.rows).color), [PALETTE[5], GRAY]);
    assert.deepEqual(seriesColor('account', 'acc-w', DATA.rows).color, PALETTE[0]);
    assert.deepEqual(seriesColor('machine', 'pc', DATA.rows).color, PALETTE[1]);
});

test('coverage: the first and last day recorded on every machine, whatever the choice; none without a record', () => {
    assert.deepEqual(coverage(DATA), { first: '2026-11-28', last: '2026-12-20' });
    assert.equal(coverage(viewData([], TABLE)), undefined);
});

test('what the cache saved: each row\'s cache reads at its input price instead of the cache-read price, a fast mode\'s and a tier\'s at theirs', () => {
    const haiku = TABLE.models['claude-haiku-5-5']!, tier = TABLE.tiers!['claude-haiku-5-5']![0]!.price, fast = TABLE.fast['claude-opus-5-5']!;
    // haiku: 2,758,000 + 139,500 tokens read, 2,000,000 of them at the 100K tier
    const reads = (2_758_000 - 2_000_000 + 139_500) * (haiku[0] - haiku[3]) + 2_000_000 * (tier[0] - tier[3]);
    close(cacheSaving(sel('all', { model: ['claude-haiku-5-5'] }).rows, TABLE), reads / 1e6, 'haiku');
    close(cacheSaving(sel('all', { model: ['claude-opus-5-5-fast'] }).rows, TABLE), (597_900 * 12 * (fast[0] - fast[3])) / 1e6, 'fast');
    // a model without a price is left out
    const priced = sel('all', { model: ['claude-haiku-5-5'] }).rows;
    close(cacheSaving([...priced, { ...priced[0]!, m: 'claude-unknown-1' }], TABLE), reads / 1e6, 'unknown');
    close(overview(sel('all')).saved, cacheSaving(sel('all').rows, TABLE));
    assert.equal(cacheSaving([], TABLE), 0);
});

// ---------- screens

test('overview: the receipt, pace, daily series, today and highlights', () => {
    const s = sel('30d');
    const o = overview(s);
    const t = totals(s.rows);
    assert.equal(o.total, t.cost);
    assert.equal(o.calls, t.t[T.calls]);
    // the receipt's lines are the cost items with money, costliest first, as the terminal's summary lists them
    assert.deepEqual(o.items.map((i) => i.key), ['read', 'output', 'write', 'input']);
    close(o.items.reduce((a, i) => a + i.cost, 0), o.total, 'items');
    close(o.items.reduce((a, i) => a + i.share, 0), 100);
    // what the plans cost: Personal (Max 5x) and Work (Team Premium), over 30 days
    assert.equal(o.paid.price, 225);
    assert.deepEqual(o.paid.accounts.map((a) => [a.name, a.plan]), [['Work', 'teamPremium'], ['Personal', 'max5x']]);
    close(o.paid.multiple!, o.paid.per30 / 225);
    // pace: per calendar day of the span since the first record (28 November), per weekday, and at this pace for December's 31 days
    assert.equal(o.pace.days, 23);
    close(o.pace.perDay, o.total / 23);
    // it ends today: what December has cost up to the 20th, and its 11 days left at the period's pace, whatever its start
    const december = (f: Filters = {}) => sel('all', f).rows.filter((r) => r.d >= '2026-12-01' && r.d <= '2026-12-20').reduce((a, r) => a + r.cost, 0);
    close(o.pace.projected!, december() + o.pace.perDay * 11);
    const all = overview(sel('all'));
    close(all.pace.projected!, december() + all.pace.perDay * 11);
    const month = overview(sel('month'));
    close(month.pace.projected!, december() + month.pace.perDay * 11);
    close(month.pace.projected!, (december() / 20) * 31, 'over this month, the same as its pace for 31 days');
    // the days with usage of the calendar days from the first to the last, as the terminal's insights count them
    assert.deepEqual([o.pace.active, o.pace.calendar], [6, 23]);
    const weekdays = s.rows.filter((r) => ![0, 6].includes(new Date(r.d + 'T00:00:00Z').getUTCDay())).reduce((a, r) => a + r.cost, 0);
    close(o.pace.perWorkday, weekdays / 15);
    assert.equal(o.pace.change, undefined);
    const week = overview(sel('7d'));
    const before = sel('7d').previous!.reduce((a, r) => a + r.cost, 0);
    close(week.pace.change!, (week.total - before) / before);
    // the daily chart: every day of the span, its models, and the bars sum to the receipt
    assert.equal(o.daily.days.length, 23);
    assert.equal(o.daily.days[0]!.d, '2026-11-28');
    assert.equal(o.daily.days.at(-1)!.d, '2026-12-20');
    close(o.daily.days.reduce((a, d) => a + d.total, 0), o.total, 'bars');
    for (const d of o.daily.days) close(Object.values(d.parts).reduce((a, v) => a + v, 0), d.total, d.d);
    assert.deepEqual(o.daily.keys, models(s).rows.map((m) => m.model));
    assert.deepEqual(o.daily.names, o.daily.keys);
    assert.equal(o.daily.split, 'model');
    // today's spend
    close(o.today, s.rows.filter((r) => r.d === '2026-12-20').reduce((a, r) => a + r.cost, 0));
    // highlights
    const days = [...Map.groupBy(s.rows, (r) => r.d)].map(([d, rs]) => [d, rs.reduce((a, r) => a + r.cost, 0)] as const).sort((a, b) => b[1] - a[1]);
    assert.equal(o.highlights.peak!.d, days[0]![0]);
    close(o.highlights.peak!.ratio, days[0]![1] / (o.total / days.length));
    assert.ok(o.highlights.peak!.ratio >= 2);
    assert.equal(o.highlights.peak!.session!.id, 's2');
    assert.equal(o.highlights.peak!.session!.project, 'api');
    close(o.highlights.avgContext, avgContext(t.t));
    assert.equal(o.highlights.maxContext, 600_000);
    assert.ok(o.highlights.cacheHit > 0.9);
    assert.equal(o.highlights.hits.count, 2);
    assert.equal(o.highlights.hits.last!.ts, '2026-12-20T09:10:00Z');
    // a single active day has no peak
    assert.equal(overview(sel('today')).highlights.peak, undefined);
});

test('overview: a day recorded after today (a machine east of this one) still has its bar; the pace counts to today', () => {
    const ahead = viewData([mac, { ...pc, rows: [...pc.rows, row('2026-12-21', 'api', 's9', 'claude-fable-5-2', 'acc-w', tokens(1, 1000))] }], TABLE);
    const o = overview(select(ahead, '7d', {}, NOW, IST));
    assert.deepEqual(o.daily.days.map((d) => d.d).slice(-2), ['2026-12-20', '2026-12-21']);
    close(o.daily.days.reduce((a, d) => a + d.total, 0), o.total);
    assert.equal(o.pace.days, 7);
    const sel7 = select(ahead, '7d', {}, NOW, IST);
    const soFar = sel7.rows.filter((r) => r.d <= '2026-12-20');
    assert.ok(soFar.length < sel7.rows.length);
    close(o.pace.perDay, soFar.reduce((a, r) => a + r.cost, 0) / 7, 'perDay');
    close(o.pace.perWorkday, soFar.filter((r) => ![0, 6].includes(new Date(r.d + 'T00:00:00Z').getUTCDay())).reduce((a, r) => a + r.cost, 0) / 5, 'perWorkday');
    const before = sel7.previous!.reduce((a, r) => a + r.cost, 0);
    close(o.pace.change!, (soFar.reduce((a, r) => a + r.cost, 0) - before) / before, 'change');
});

test('overview: the month-end estimate never falls below what the month has cost, under the filters', () => {
    // an expensive 1 December, a cheap 20th: the pace of today alone for 31 days would undershoot the month so far
    const snap = (rows: Row[]): Snapshot => ({ ...pc, timezone: IST, rows, hourly: [] });
    const rows = [row('2026-12-01', 'api', 's1', 'claude-opus-5-5', 'acc-w', tokens(100, 100_000)), row('2026-12-20', 'api', 's2', 'claude-opus-5-5', 'acc-w', tokens(1, 100_000))];
    const data = viewData([snap(rows)], TABLE);
    const today = overview(select(data, 'today', {}, NOW, IST));
    const [first, twentieth] = data.rows.map((r) => r.cost) as [number, number];
    assert.ok(twentieth * 31 < first + twentieth, 'the old estimate undershot');
    close(today.pace.projected!, first + twentieth + twentieth * 11);
    // a machine east of this one that recorded tomorrow changes neither the month so far nor the pace
    const east = viewData([snap(rows), { ...pc, machine: 'east', rows: [row('2026-12-21', 'api', 's3', 'claude-opus-5-5', 'acc-w', tokens(50, 100_000))], hourly: [] }], TABLE);
    close(overview(select(east, 'today', {}, NOW, IST)).pace.projected!, today.pace.projected!);
    // a filter applies to the month so far as to the pace
    const december = (f: Filters) => sel('all', f).rows.filter((r) => r.d >= '2026-12-01' && r.d <= '2026-12-20').reduce((a, r) => a + r.cost, 0);
    for (const f of [{ account: 'acc-p' }, { machine: ['pc'] }, { model: ['claude-opus-5-5'] }, { project: ['web'] }] as Filters[]) {
        const x = overview(sel('7d', f));
        close(x.pace.projected!, december(f) + x.pace.perDay * 11, JSON.stringify(f));
        assert.ok(x.pace.projected! >= december(f), JSON.stringify(f));
    }
});

test('overview: the open 5-hour window of each account', () => {
    const o = overview(sel('today'));
    // Work: 11:00 (opus, mac) and 10:00 in UTC on pc = 10:00 local hour index of pc's own data; Personal: 23:00 yesterday, closed by 04:00
    assert.deepEqual(o.open.map((b) => [b.name, b.start, b.end, b.hits]), [['Work', '2026-12-20 10:00', '2026-12-20 15:00', 1]]);
    close(o.open[0]!.left, 1.5);
    assert.equal(overview(sel('today', {}, new Date('2026-12-20T13:00:00Z'))).open.length, 0, '16:00: the window closed at 15:00');
    // a filter on the project leaves the hours as they are
    assert.equal(overview(sel('today', { project: ['web'] })).open.length, 1);
    assert.equal(overview(sel('today', { account: 'acc-p' })).open.length, 0);
});

test('models: cost, mix, tiers, the same tokens on other models, and their prices', () => {
    const m = models(sel('all'));
    const haiku = m.rows.find((x) => x.model === 'claude-haiku-5-5')!;
    assert.equal(haiku.tierTokens, 2_010_000);
    assert.equal(m.rows.find((x) => x.model === 'claude-opus-5-5')!.tierTokens, 0);
    for (const x of m.rows) {
        close(x.mix.reduce((a, b) => a + b, 0), 100, x.model);
        close(x.share, (x.cost / m.total) * 100);
    }
    assert.deepEqual(m.rows.map((x) => x.model).slice(0, 2), ['claude-opus-5-5', 'claude-opus-5-5-fast']);
    assert.ok(m.rows.some((x) => x.model === 'claude-opus-5-5-fast'));
    // the same tokens on each model in use, at its ordinary price, cheapest first
    assert.deepEqual(m.reprice.map((r) => r.model), ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-opus-4-8']);
    for (const r of m.reprice) close(r.change, (r.cost - m.total) / m.total);
    // every price a model in use is charged at, tiers included
    assert.deepEqual(m.prices.map((p) => [p.model, p.above]), [
        ['claude-fable-5-2', 0], ['claude-haiku-5-5', 0], ['claude-haiku-5-5', 100000], ['claude-opus-4-8', 0], ['claude-opus-5-5', 0],
        ['claude-opus-5-5-fast', 0], ['claude-sonnet-5-5', 0],
    ]);
    assert.deepEqual(m.prices[2]!.price, TABLE.tiers!['claude-haiku-5-5']![0]!.price);
    assert.deepEqual(m.prices[5]!.price, TABLE.fast['claude-opus-5-5']);
});

test('projects: cost, sessions, top model, last day; a project\'s detail', () => {
    const s = sel('all');
    const p = projects(s, 'api');
    assert.deepEqual(p.rows.map((x) => x.project), ['api', 'infra', 'web', UNKNOWN]);
    const api = p.rows[0]!;
    assert.equal(api.sessions, 5);
    assert.equal(api.model, 'claude-opus-5-5');
    assert.equal(api.last, '2026-12-20');
    assert.equal(p.rows.find((x) => x.project === UNKNOWN)!.sessions, 1, 'legacy rows count as one, as the terminal counts them');
    const d = p.detail!;
    assert.equal(d.project, 'api');
    close(d.cost, api.cost);
    assert.equal(d.daily.length, 23);
    close(d.daily.reduce((a, x) => a + x.cost, 0), api.cost);
    assert.deepEqual(d.models.map((x) => x.model), ['claude-opus-5-5', 'claude-opus-5-5-fast', 'claude-fable-5-2', 'claude-sonnet-5-5']);
    assert.deepEqual(d.top.map((x) => x.id), ['s2', 's4', 's7']);
    assert.equal(d.top[0]!.first, '2026-12-01');
    assert.equal(projects(s, 'nope').detail, undefined);
    assert.equal(projects(s).detail, undefined);
});

test('sessions: start and end from the session notes, sorted by cost, context or recency; context buckets', () => {
    const s = sel('all');
    const byCost = sessions(s);
    assert.ok(!byCost.rows.some((x) => x.id === UNKNOWN));
    const s3 = byCost.rows.find((x) => x.id === 's3')!;
    assert.deepEqual([s3.first, s3.last, s3.account, s3.machine], ['2026-12-01T07:00:00Z', '2026-12-14T10:00:00Z', 'Personal', 'mac']);
    const s5 = byCost.rows.find((x) => x.id === 's5')!;
    assert.deepEqual([s5.first, s5.last], ['2026-12-20', '2026-12-20'], 'without notes, its days');
    assert.deepEqual(sessions(s, 'context').rows.map((x) => x.id).slice(0, 3), ['s4', 's2', 's6']);
    assert.deepEqual(sessions(s, 'recent').rows.map((x) => x.id), ['s7', 's5', 's4', 's3', 's6', 's2', 's1']);
    const costs = byCost.rows.map((x) => x.cost);
    assert.deepEqual(costs, [...costs].sort((a, b) => b - a));
    assert.deepEqual(byCost.buckets.map((b) => b.calls), [5, 10 + 20 + 8, 40 + 30 + 6, 12]);
    close(byCost.buckets.reduce((a, b) => a + b.cost, 0), overview(s).total);
    assert.ok(byCost.above200k > 0);
});

test('attribution: main thread and subagents, skills, MCP servers', () => {
    const a = attribution(sel('all'));
    assert.deepEqual(a.agents.map((x) => x.name), ['main', 'Explore']);
    close(a.subagents, a.agents[1]!.cost);
    assert.deepEqual(a.skills.map((x) => [x.name, x.calls]), [['debugging', 12]]);
    assert.deepEqual(a.mcp.map((x) => x.name), ['context7']);
    close(a.agents.reduce((s, x) => s + x.share, 0), 100);
});

test('machines: last sync, days, accounts, cost in the choice; old forms, problems and unpriced models passed on', () => {
    const problems = [{ file: 'machines/x.cc-cost', kind: 'damaged' }];
    const m = machines(sel('30d'), { old: ['legacy'], problems });
    assert.deepEqual(m.rows.map((r) => [r.machine, r.stale, r.days, r.accounts.map((a) => [a.name, a.calls]), r.calls]), [
        ['mac', false, 5, [['Work', 10 + 40 + 12], ['Personal', 20 + 5 + 8], [UNKNOWN, 3]], 10 + 3 + 40 + 20 + 5 + 12 + 8], ['pc', true, 2, [['Work', 36]], 36],
    ]);
    // each account's cost is its rows' on that machine in the choice, its share that of the machine's cost
    for (const r of m.rows) {
        for (const a of r.accounts) {
            const its = sel('30d').rows.filter((x) => x.machine === r.machine && x.account === a.id);
            close(a.cost, its.reduce((s, x) => s + x.cost, 0), `${r.machine} ${a.name}`);
            close(a.share, (a.cost / r.cost) * 100);
        }
        close(r.accounts.reduce((s, a) => s + a.share, 0), 100);
    }
    // an account the machine recorded but not in the choice: listed at nothing, after the others
    assert.deepEqual(machines(sel('today'), { old: [], problems: [] }).rows[0]!.accounts.map((a) => [a.name, a.cost > 0, a.calls, a.share > 0]),
        [['Personal', true, 8, true], [UNKNOWN, false, 0, false], ['Work', false, 0, false]]);
    // the days follow the period and the filters, as the cost does
    for (const period of PERIODS)
        for (const f of [{}, { project: ['api'] }, { model: ['claude-opus-5-5'] }])
            for (const r of machines(sel(period, f), { old: [], problems: [] }).rows)
                assert.equal(r.days, new Set(sel(period, f).rows.filter((x) => x.machine === r.machine).map((x) => x.d)).size, `${period} ${JSON.stringify(f)} ${r.machine}`);
    assert.equal(m.rows[0]!.age, 90 * 60 * 1000);
    close(m.rows.reduce((a, r) => a + r.cost, 0), overview(sel('30d')).total);
    assert.deepEqual(m.accounts.map((a) => [a.name, a.plan, a.price, a.machines]), [['Personal', 'max5x', 100, ['mac']], ['Work', 'teamPremium', 125, ['mac', 'pc']]]);
    assert.ok(m.accounts.every((a) => a.multiple! > 0));
    assert.deepEqual(m.old, ['legacy']);
    assert.deepEqual(m.problems, problems);
    assert.deepEqual(m.unknown, ['claude-new-9']);
    assert.deepEqual(m.prices, { date: TABLE.date, source: 'bundled' });
    // a choice of machine or account lists only those
    assert.deepEqual(machines(sel('all', { machine: ['pc'] }), { old: [], problems: [] }).rows.map((r) => r.machine), ['pc']);
    const personal = machines(sel('all', { account: 'acc-p' }), { old: [], problems: [] });
    assert.deepEqual(personal.rows.map((r) => r.machine), ['mac']);
    assert.deepEqual(personal.accounts.map((a) => a.name), ['Personal']);
    assert.deepEqual(personal.rows[0]!.accounts.map((a) => [a.name, a.share]), [['Personal', 100]], 'the account filter\'s only');
    // a machine whose last sync does not read is stale
    const old = viewData([{ ...pc, updated: '' }], TABLE);
    assert.deepEqual(machines(select(old, 'all', {}, NOW, IST), { old: [], problems: [] }).rows.map((r) => [r.age, r.stale]), [[undefined, true]]);
});

test('limits: months against the paid plans, today\'s windows, limit hits, weekday by hour', () => {
    const l = limits(sel('all'));
    assert.deepEqual(l.plan.months.map((m) => [m.month, m.days, m.hits]), [['2026-11', 3, 1], ['2026-12', 20, 1]]);
    // today's windows per account, in hours from local midnight; yesterday's 23:00 window reaches into today
    assert.deepEqual(l.lanes.map((x) => [x.name, x.blocks.map((b) => [b.from, b.to, b.open, b.hits])]), [
        ['Personal', [[-1, 4, false, 0]]], ['Work', [[10, 15, true, 1]]],
    ]);
    assert.deepEqual(l.hits.map((h) => [h.type, h.d, h.time, h.account, h.machine]), [['five_hour', '2026-12-20', '12:10', 'Work', 'mac'], ['seven_day', '2026-11-30', '01:30', 'Personal', 'mac']]);
    assert.equal(l.heat.length, 7);
    assert.ok(l.heat.every((d) => d.length === 24));
    close(l.heat[6]![11]!, sel('all').hours.filter((h) => h.d === '2026-12-20' && h.h === 11).reduce((a, h) => a + h.cost, 0), 'Sunday 11:00');
    close(l.heat.flat().reduce((a, b) => a + b, 0), sel('all').hours.reduce((a, h) => a + h.cost, 0));
    assert.equal(l.max, Math.max(...l.heat.flat()));
    // with no paid plan, the months stand alone
    const unpaid = limits(sel('all', { account: UNKNOWN }));
    assert.equal(unpaid.plan.paid.price, 0);
    assert.equal(unpaid.plan.paid.multiple, undefined);
    // the configured plan prices rows without an account, as the terminal's --plan does
    const planned = limits(select(viewData([mac, pc], TABLE, 'pro'), 'all', { account: UNKNOWN }, NOW, IST));
    assert.equal(planned.plan.paid.price, 20);
});

test('viewData: without a configured plan, rows without an account take the plan their machine\'s header names', () => {
    const fallback = (snaps: Snapshot[]) => viewData(snaps, TABLE).plan;
    assert.equal(fallback([mac, pc]), undefined);
    // mac has rows without an account; pc has none, so its plan does not count
    assert.equal(fallback([{ ...mac, plan: 'max5x' }, { ...pc, plan: 'pro', updated: '2026-12-21T00:00:00Z' }]), 'max5x');
    // a machine whose rows without an account belong to a chosen account does not count either
    assert.equal(fallback([{ ...mac, plan: 'max5x', unassigned: 'acc-p' }]), undefined);
    // two machines with such rows: the most recently updated with a plan
    const older = { ...pc, plan: 'pro', updated: '2026-12-01T00:00:00Z', rows: [row('2026-12-10', 'infra', 's6', 'claude-opus-5-5', undefined, tokens(1, 1000))] };
    assert.equal(fallback([{ ...mac, plan: 'max20x' }, older]), 'max20x');
    assert.equal(fallback([{ ...mac, plan: 'max20x', updated: '2026-11-01T00:00:00Z' }, older]), 'pro');
    assert.equal(fallback([mac, older]), 'pro');
    // a machine whose 2.0 header has no update date counts as the oldest, before or after the other
    const undated = { ...older, updated: undefined as unknown as string };
    assert.equal(fallback([{ ...mac, plan: 'max20x' }, undated]), 'max20x');
    assert.equal(fallback([undated, { ...mac, plan: 'max20x' }]), 'max20x');
    // the configured plan wins
    assert.equal(viewData([{ ...mac, plan: 'max5x' }], TABLE, 'pro').plan, 'pro');
    // and it prices those rows the way the CLI's plan does
    const planned = limits(select(viewData([{ ...mac, plan: 'pro' }, pc], TABLE), 'all', { account: UNKNOWN }, NOW, IST));
    assert.equal(planned.plan.paid.price, 20);
});

// ---------- colors

test('colors: 2.0\'s eight keep theirs, the current models follow, others take the next free color by first appearance', () => {
    assert.deepEqual(ORDER, ['claude-opus-5', 'claude-fable-5-1', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5', 'claude-opus-4-8',
        'claude-sonnet-4-6', 'claude-opus-5-fast', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6']);
    assert.deepEqual(PALETTE[0], { light: '#2a78d6', dark: '#3987e5' });
    assert.deepEqual(PALETTE[7], { light: '#e34948', dark: '#e66767' });
    ORDER.forEach((m, i) => assert.equal(colorOf(m, []).color, PALETTE[i]));
    const seen = ['claude-x', 'claude-opus-5-5', 'claude-y-fast', 'claude-y'];
    assert.deepEqual(colorOf('claude-x', seen), { color: PALETTE[ORDER.length], hatch: false });
    assert.deepEqual(colorOf('claude-y', seen), { color: GRAY, hatch: false }, 'no free color left');
    assert.deepEqual(colorOf('claude-w', seen), { color: GRAY, hatch: false }, 'never seen');
    assert.equal(new Set(PALETTE.map((c) => c.light)).size, PALETTE.length);
});

test('colors: a fast mode takes its model\'s color, hatched; 2.0\'s opus-5-fast keeps its own, hatched', () => {
    for (const m of ['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-4-8', 'claude-opus-5-6', 'claude-sonnet-5-6'])
        assert.deepEqual(colorOf(m + '-fast', []), { color: colorOf(m, []).color, hatch: true }, m);
    assert.deepEqual(colorOf('claude-opus-5-fast', []), { color: PALETTE[7], hatch: true });
    assert.notEqual(PALETTE[7], colorOf('claude-opus-5', []).color);
    // an unlisted model's fast mode, seen alone or with it, counts once
    assert.deepEqual(colorOf('claude-x-fast', ['claude-x-fast', 'claude-z']), { color: PALETTE[ORDER.length], hatch: true });
    assert.deepEqual(colorOf('claude-x', ['claude-x-fast', 'claude-z']), { color: PALETTE[ORDER.length], hatch: false });
    assert.deepEqual(colorOf('claude-z', ['claude-x-fast', 'claude-x', 'claude-z']).color, GRAY);
});

test('colors stay when a filter or period hides models', () => {
    const data = viewData([{ ...mac, rows: [...mac.rows, row('2026-12-02', 'api', 's8', 'claude-opus-9', 'acc-w', tokens(1, 1000))] }],
        { ...TABLE, overrides: { 'claude-opus-9': [1, 1, 1, 1, 1], 'claude-opus-8': [1, 1, 1, 1, 1] } });
    const all = select(data, 'all', {}, NOW, IST);
    assert.deepEqual(all.seen.filter((m) => !ORDER.includes(m)), ['claude-opus-9', 'claude-opus-5-5-fast']);
    const narrow = select(data, 'today', { project: ['web'] }, NOW, IST);
    assert.deepEqual(narrow.seen, all.seen);
    assert.equal(colorOf('claude-opus-9', narrow.seen).color, PALETTE[ORDER.length], 'the fast mode of a listed model takes no free color');
    // first appearance is by date, then name
    const later = viewData([{ ...mac, rows: [row('2026-12-03', 'a', 'a', 'claude-opus-9', 'acc-w', tokens(1, 1000)), row('2026-12-02', 'a', 'b', 'claude-opus-8', 'acc-w', tokens(1, 1000))] }],
        { ...TABLE, overrides: { 'claude-opus-9': [1, 1, 1, 1, 1], 'claude-opus-8': [1, 1, 1, 1, 1] } });
    assert.deepEqual(select(later, 'all', {}, NOW, IST).seen, ['claude-opus-8', 'claude-opus-9']);
});

// ---------- empty

test('empty data: every screen has nothing to show, and nothing breaks', () => {
    const empty = viewData([], TABLE);
    for (const p of PERIODS) {
        const s = select(empty, p, {}, NOW, IST);
        assert.equal(s.from, p === 'all' ? '' : s.since);
        const o = overview(s);
        assert.equal(o.total, 0);
        assert.deepEqual(o.items, []);
        assert.equal(o.paid.multiple, undefined);
        assert.equal(o.pace.perDay, p === 'all' ? 0 : 0);
        assert.equal(o.pace.perWorkday, 0);
        assert.equal(o.highlights.peak, undefined);
        assert.equal(o.highlights.hits.last, undefined);
        assert.deepEqual(o.open, []);
        assert.equal(o.daily.days.length, p === 'all' ? 0 : o.pace.days);
        assert.deepEqual(models(s), { total: 0, rows: [], reprice: [], prices: [] });
        assert.deepEqual(projects(s).rows, []);
        assert.deepEqual(sessions(s).rows, []);
        assert.deepEqual(attribution(s), { total: 0, agents: [], subagents: 0, skills: [], mcp: [] });
        assert.deepEqual(machines(s, { old: [], problems: [] }).rows, []);
        const l = limits(s);
        assert.deepEqual([l.plan.months, l.lanes, l.hits, l.max], [[], [], [], 0]);
    }
});

// ---------- 5-hour windows to the minute

// Calls at local wall-clock times ("YYYY-MM-DD HH:MM") in a zone with a fixed offset, as UTC ISO strings
const ist = (local: string) => new Date(Date.parse(local.replace(' ', 'T') + ':00+03:00')).toISOString();
const minutes = (iso: string[]) => {
    const um: [number, string][] = [];
    for (const t of iso) addMinute(um, Date.parse(t));
    return um;
};
// An hour row of calls at these local times (one $ and one call each), as priceRows makes it
const calls = (local: string[], over: Partial<PricedHour> = {}): PricedHour => ({
    d: local[0]!.slice(0, 10), h: +local[0]!.slice(11, 13), m: 'claude-opus-5-5', machine: 'mac', account: 'acc-w', accountName: 'Work',
    t: counters(local.length), cost: local.length, um: minutes(local.map(ist)), ...over,
});
const hitAt = (local: string, over: Partial<MachineLimit> = {}): MachineLimit =>
    ({ ts: ist(local), type: 'five_hour', status: 'rejected', machine: 'mac', account: 'acc-w', accountName: 'Work', ...over });
const spans = (hours: PricedHour[], limits: MachineLimit[] = [], tz = IST, shown?: { hours: PricedHour[]; limits: MachineLimit[] }) =>
    blocksOf(hours, limits, tz, shown).map((b) => [b.name, minuteLabel(localClock(tz), b.start), minuteLabel(localClock(tz), b.end), r4(b.calls), r4(b.cost), b.hits]);

test('windows: the owner\'s case, a window from 08:52 to 13:52 and the next from the first call at or after 13:52, across hour boundaries', () => {
    const hours = [
        calls(['2026-12-20 08:52', '2026-12-20 08:58']),
        calls(['2026-12-20 10:15']),
        calls(['2026-12-20 13:10', '2026-12-20 13:45', '2026-12-20 13:55']), // shared: two minutes in the first window, one in the second
        calls(['2026-12-20 14:20']),
        calls(['2026-12-20 19:00']),
    ];
    assert.deepEqual(spans(hours), [
        ['Work', '2026-12-20 08:52', '2026-12-20 13:52', 5, 5, 0],
        ['Work', '2026-12-20 13:55', '2026-12-20 18:55', 2, 2, 0],
        ['Work', '2026-12-20 19:00', '2026-12-21 00:00', 1, 1, 0],
    ]);
    // a call exactly at the end opens the next window
    assert.deepEqual(spans([calls(['2026-12-20 08:52']), calls(['2026-12-20 13:52'])]).map((b) => b[1]), ['2026-12-20 08:52', '2026-12-20 13:52']);
    // an hour shared by its minutes: the cost as it falls, the calls and tokens whole, adding up to the hour's
    const split = blocksOf([calls(['2026-12-20 08:52'], { t: counters(1) }),
        calls(['2026-12-20 13:10', '2026-12-20 13:45', '2026-12-20 13:55'], { cost: 1, t: counters(1, { input: 1000, output: 1 }) })], [], IST);
    close(split[1]!.cost, 1 / 3);
    close(split[0]!.cost + split[1]!.cost, 2);
    assert.deepEqual(split.map((b) => [b.calls, b.tokens]), [[2, 667], [0, 334]], 'one call of three minutes: to the window with two; 1001 tokens: 667 + 334');
    // two minutes, one each side, one call: the earlier window takes it
    const tie = blocksOf([calls(['2026-12-20 08:52'], { t: counters(0) }), calls(['2026-12-20 13:45', '2026-12-20 13:55'], { t: counters(1) })], [], IST);
    assert.deepEqual(tie.map((b) => b.calls), [1, 0]);
    assert.ok(blocksOf(hours, [], IST).every((b) => Number.isInteger(b.calls) && Number.isInteger(b.tokens)));
});

test('windows: one account\'s minutes on every machine are joined, never added; another account has its own', () => {
    const hours = [
        calls(['2026-12-20 10:40', '2026-12-20 10:50']),
        calls(['2026-12-20 10:15', '2026-12-20 10:40'], { machine: 'pc', m: 'claude-sonnet-5-5' }),
        calls(['2026-12-20 15:20']),
        calls(['2026-12-20 10:50'], { account: 'acc-p', accountName: 'Personal' }),
    ];
    assert.deepEqual(spans(hours), [
        ['Work', '2026-12-20 10:15', '2026-12-20 15:15', 4, 4, 0],
        ['Personal', '2026-12-20 10:50', '2026-12-20 15:50', 1, 1, 0],
        ['Work', '2026-12-20 15:20', '2026-12-20 20:20', 1, 1, 0],
    ]);
});

test('windows: a row without minutes (before 3.0) counts at the top of its local hour', () => {
    const old = (d: string, h: number, over: Partial<PricedHour> = {}): PricedHour =>
        ({ d, h, m: 'claude-opus-5-5', machine: 'old', account: 'acc-w', accountName: 'Work', t: counters(2), cost: 2, ...over });
    assert.deepEqual(spans([old('2026-12-20', 9), calls(['2026-12-20 09:20']), calls(['2026-12-20 14:05'])]), [
        ['Work', '2026-12-20 09:00', '2026-12-20 14:00', 3, 3, 0],
        ['Work', '2026-12-20 14:05', '2026-12-20 19:05', 1, 1, 0],
    ]);
    // only old rows: the hour-floored windows as before
    assert.deepEqual(spans([old('2026-12-20', 9), old('2026-12-20', 13), old('2026-12-20', 14)], [], 'UTC').map((b) => [b[1], b[2], b[3]]), [
        ['2026-12-20 09:00', '2026-12-20 14:00', 4], ['2026-12-20 14:00', '2026-12-20 19:00', 2],
    ]);
});

test('windows: a rejected 5-hour limit\'s reset time fixes its window; one outside every window opens its own', () => {
    const resets = (local: string) => Date.parse(ist(local)) / 1000;
    const hours = [calls(['2026-12-20 08:55']), calls(['2026-12-20 11:00']), calls(['2026-12-20 13:51'])];
    const hit = hitAt('2026-12-20 12:00', { resetsAt: resets('2026-12-20 13:50') });
    assert.deepEqual(spans(hours, [hit]), [
        ['Work', '2026-12-20 08:50', '2026-12-20 13:50', 2, 2, 1],
        ['Work', '2026-12-20 13:51', '2026-12-20 18:51', 1, 1, 0],
    ]);
    // without it, the computed window would have held the 13:51 call
    assert.deepEqual(spans(hours).map((b) => [b[1], b[3]]), [['2026-12-20 08:55', 3]]);
    // only a rejected five_hour limit whose hit lies in the 5 hours before its reset fixes a window; the other rejected ones count as hits
    const ignored = [
        hitAt('2026-12-20 12:00', { resetsAt: resets('2026-12-20 13:50'), status: 'allowed_warning' }),
        hitAt('2026-12-20 12:00', { resetsAt: resets('2026-12-20 13:50'), type: 'seven_day' }),
        hitAt('2026-12-20 12:00', { resetsAt: resets('2026-12-20 19:00') }), // 7 hours before its reset
        hitAt('2026-12-20 12:00', { resetsAt: resets('2026-12-20 13:50'), account: 'acc-p', accountName: 'Personal' }),
    ];
    assert.deepEqual(spans(hours, ignored).map((b) => [b[1], b[2], b[5]]), [['2026-12-20 08:55', '2026-12-20 13:55', 2]]);
    // a hit at 20:10 resetting at 22:00, with no call around it: its window is 17:00 to 22:00, listed for its hit, and the
    // window before it ends where it began
    const late = hitAt('2026-12-20 20:10', { resetsAt: resets('2026-12-20 22:00') });
    assert.deepEqual(spans(hours, [hit, late]), [
        ['Work', '2026-12-20 08:50', '2026-12-20 13:50', 2, 2, 1],
        ['Work', '2026-12-20 13:51', '2026-12-20 17:00', 1, 1, 0],
        ['Work', '2026-12-20 17:00', '2026-12-20 22:00', 0, 0, 1],
    ]);
});

test('windows: a reset inside a window an earlier call opened cuts that window where its own begins', () => {
    const resets = (local: string) => Date.parse(ist(local)) / 1000;
    const hours = [calls(['2026-12-20 08:55']), calls(['2026-12-20 11:00'])];
    const hit = hitAt('2026-12-20 13:00', { resetsAt: resets('2026-12-20 15:00') });
    assert.deepEqual(spans(hours, [hit]), [
        ['Work', '2026-12-20 08:55', '2026-12-20 10:00', 1, 1, 0],
        ['Work', '2026-12-20 10:00', '2026-12-20 15:00', 1, 1, 1],
    ]);
    // a call after the cut and before the reset's start stays in the cut window; one after the reset opens the next
    assert.deepEqual(spans([...hours, calls(['2026-12-20 09:30']), calls(['2026-12-20 15:00'])], [hit]).map((b) => [b[1], b[2], b[3]]), [
        ['2026-12-20 08:55', '2026-12-20 10:00', 2], ['2026-12-20 10:00', '2026-12-20 15:00', 1], ['2026-12-20 15:00', '2026-12-20 20:00', 1],
    ]);
    // retries in one period: one window, each hit counted
    const retry = hitAt('2026-12-20 13:30', { resetsAt: resets('2026-12-20 15:00') });
    assert.deepEqual(spans(hours, [hit, retry]).map((b) => [b[1], b[2], b[5]]), [['2026-12-20 08:55', '2026-12-20 10:00', 0], ['2026-12-20 10:00', '2026-12-20 15:00', 2]]);
    // a reset with no call in its 5 hours still makes its window, after a cut
    const quiet = hitAt('2026-12-20 12:00', { resetsAt: resets('2026-12-20 16:00') });
    assert.deepEqual(spans([calls(['2026-12-20 08:55'])], [quiet]).map((b) => [b[1], b[2], b[3], b[5]]), [
        ['2026-12-20 08:55', '2026-12-20 11:00', 1, 0], ['2026-12-20 11:00', '2026-12-20 16:00', 0, 1],
    ]);
});

test('windows: across the clocks going back (02:30 twice) and forward (02:00 skipped)', () => {
    const BERLIN = 'Europe/Berlin';
    const utc = (iso: string, h: number, over: Partial<PricedHour> = {}): PricedHour =>
        ({ d: iso.slice(0, 10), h, m: 'claude-opus-5-5', machine: 'mac', account: 'acc-w', accountName: 'Work', t: counters(1), cost: 1, um: minutes([iso]), ...over });
    // 25 October: 02:30 CEST is 00:30 UTC, 02:30 CET 01:30 UTC; one local hour row with two UTC hours
    const back = { ...utc('2026-10-25T00:30:00Z', 2), t: counters(2), cost: 2, um: minutes(['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z']) };
    assert.deepEqual(spans([back], [], BERLIN), [['Work', '2026-10-25 02:30', '2026-10-25 06:30', 2, 2, 0]]);
    // 29 March: 01:00 CET is 00:00 UTC; a row from before 3.0 at 01:00 opens a window that closes at 07:00 CEST
    const forward = { ...utc('2026-03-29T00:00:00Z', 1), um: undefined };
    assert.deepEqual(spans([forward, utc('2026-03-29T01:10:00Z', 3)], [], BERLIN), [['Work', '2026-03-29 01:00', '2026-03-29 07:00', 2, 2, 0]]);
});

test('windows: found from every row whatever the filters; the filters choose what they add up and which are listed', () => {
    const opus = calls(['2026-12-20 10:05']), sonnet = calls(['2026-12-20 12:30', '2026-12-20 12:40'], { machine: 'pc', m: 'claude-sonnet-5-5' });
    const hit = hitAt('2026-12-20 12:45');
    // only Sonnet's: the window still opens with the Opus call at 10:05
    assert.deepEqual(spans([opus, sonnet], [hit], IST, { hours: [sonnet], limits: [hit] }), [['Work', '2026-12-20 10:05', '2026-12-20 15:05', 2, 2, 1]]);
    // only Opus's, and no limit: the same window, its figures
    assert.deepEqual(spans([opus, sonnet], [hit], IST, { hours: [opus], limits: [] }), [['Work', '2026-12-20 10:05', '2026-12-20 15:05', 1, 1, 0]]);
    // nothing shown in it: not listed, its hit neither
    assert.deepEqual(spans([opus, sonnet], [hit], IST, { hours: [], limits: [hit] }), []);
});

test('hoursLeft: from the window\'s start up to its end, in hours', () => {
    const b = { account: 'a', name: 'a', start: 600, end: 900, cost: 0, calls: 0, tokens: 0, hits: 0 };
    assert.equal(hoursLeft(b, 600), 5);
    close(hoursLeft(b, 623)!, 277 / 60);
    assert.equal(hoursLeft(b, 899.5), 0.5 / 60);
    assert.equal(hoursLeft(b, 900), undefined);
    assert.equal(hoursLeft(b, 599.9), undefined);
});

// The owner's day on the page: Work on two machines, calls from 08:52; a sonnet call on pc at 12:30; now 09:15
const DAY = (() => {
    const hourRow = (local: string[], m: string): HourRow => ({ d: local[0]!.slice(0, 10), h: +local[0]!.slice(11, 13), m, ac: 'acc-w', t: tokens(local.length, 60_000), um: minutes(local.map(ist)) });
    const snap = (machine: string, hourly: HourRow[]): Snapshot => ({
        schema: 4, machine, updated: '2026-12-20T09:00:00Z', timezone: IST, accounts: { 'acc-w': { name: 'Work', plan: 'max5x' } },
        rows: [row('2026-12-20', 'api', 's1', 'claude-opus-5-5', 'acc-w', tokens(1, 60_000))], hourly, sessions: {}, limits: [],
    });
    return viewData([
        snap('mac', [hourRow(['2026-12-20 08:52', '2026-12-20 08:58'], 'claude-opus-5-5'), hourRow(['2026-12-20 13:55'], 'claude-opus-5-5')]),
        snap('pc', [hourRow(['2026-12-20 12:30'], 'claude-sonnet-5-5')]),
    ], TABLE);
})();
const daySel = (filters: Filters = {}, now = new Date(ist('2026-12-20 09:15'))) => select(DAY, 'today', filters, now, IST);

test('right now: the open window to the minute, 4h 37m left at 09:15 for one from 08:52 to 13:52', () => {
    const o = overview(daySel());
    assert.deepEqual(o.open.map((b) => [b.name, b.start, b.end]), [['Work', '2026-12-20 08:52', '2026-12-20 13:52']]);
    close(o.open[0]!.left, 277 / 60);
    // a model or machine filter neither moves the window nor hides it when it holds the kept calls
    for (const f of [{ model: ['claude-sonnet-5-5'] }, { machine: ['pc'] }]) {
        const x = overview(daySel(f));
        assert.deepEqual(x.open.map((b) => [b.start, b.end]), [['2026-12-20 08:52', '2026-12-20 13:52']], JSON.stringify(f));
        close(x.open[0]!.cost, select(DAY, 'today', f, NOW, IST).hours.filter((h) => h.h === 12).reduce((a, h) => a + h.cost, 0));
    }
    // 13:53: the first window has closed, the next opens at 13:55
    assert.deepEqual(overview(daySel({}, new Date(ist('2026-12-20 13:53')))).open, []);
    assert.deepEqual(overview(daySel({}, new Date(ist('2026-12-20 14:00')))).open.map((b) => [b.start, b.end]), [['2026-12-20 13:55', '2026-12-20 18:55']]);
});

test('limits: today\'s windows placed to the minute on the day', () => {
    const l = limits(daySel());
    assert.deepEqual(l.lanes.map((x) => [x.name, x.blocks.map((b) => [r4(b.from), r4(b.to), b.calls, b.open])]), [
        ['Work', [[r4(8 + 52 / 60), r4(13 + 52 / 60), 3, true], [r4(13 + 55 / 60), r4(18 + 55 / 60), 1, false]]],
    ]);
});

test('limit hits: the same hit on two machines counts once in the windows, the Limits screen, the plan and the insights', () => {
    const hit = { ts: ist('2026-12-20 12:00'), type: 'five_hour', status: 'rejected', resetsAt: Date.parse(ist('2026-12-20 15:00')) / 1000, ac: 'acc-w' };
    const snap = (machine: string, ts: string): Snapshot => ({
        schema: 4, machine, updated: '2026-12-20T09:00:00Z', timezone: IST, accounts: { 'acc-w': { name: 'Work', plan: 'max5x' } },
        rows: [row('2026-12-20', 'api', 's-' + machine, 'claude-opus-5-5', 'acc-w', tokens(1, 60_000))],
        hourly: [{ d: '2026-12-20', h: 11, m: 'claude-opus-5-5', ac: 'acc-w', t: tokens(1, 60_000), um: minutes([ist('2026-12-20 11:00')]) }],
        sessions: {}, limits: [{ ...hit, ts }],
    });
    const s = select(viewData([snap('mac', hit.ts), snap('pc', ist('2026-12-20 12:02'))], TABLE), 'today', {}, NOW, IST);
    assert.deepEqual(blocksOf(s.data.hours, s.data.limits, IST).map((b) => b.hits), [1]);
    const l = limits(s);
    assert.deepEqual(l.hits.map((h) => [h.machine, h.time]), [['mac', '12:00']]);
    assert.deepEqual(l.lanes.flatMap((x) => x.blocks.map((b) => b.hits)), [1]);
    assert.deepEqual([l.plan.total.hits, l.plan.months[0]!.hits, l.plan.accounts[0]!.hits], [1, 1, 1]);
    assert.equal(overview(s).highlights.hits.count, 1);
    assert.equal(insightFigures({ rows: s.rows, hours: s.hours, limits: s.limits, table: TABLE, timezone: IST }).hits.length, 1);
});
