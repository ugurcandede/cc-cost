import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { painter, table } from '../../src/cli/format.ts';
import { addMinute, type Account, type MachineLimit, type PricedHour, type PricedRow } from '../../src/core/aggregate.ts';
import type { PriceTable } from '../../src/core/pricing.ts';
import { T, T_LEN, UNKNOWN } from '../../src/core/types.ts';
import { texts } from '../../src/i18n/index.ts';
import {
    blocksReport, byMachineReport, DIMENSIONS, dimensionJson, dimensionReport, insights, limitsInRange, PERIODS, periodJson, periodReport, planReport,
    renderCsv, renderTable, summary, summaryJson, type Report,
} from '../../src/reports/reports.ts';

const en = texts('en');
const tr = texts('tr');
const plain = painter(false);
const color = painter(true);
const YELLOW_BETA = '\x1b[33mbeta\x1b[39m';

const counters = (calls: number, over: Partial<Record<keyof typeof T, number>> = {}) => {
    const t = new Array(T_LEN).fill(0);
    t[T.calls] = calls;
    for (const [k, v] of Object.entries(over)) t[T[k as keyof typeof T]] = v;
    return t;
};
const row = (over: Partial<PricedRow>): PricedRow => ({
    d: '2026-09-10', p: 'app', s: 's1', m: 'claude-opus-5', machine: 'pc', account: UNKNOWN, accountName: UNKNOWN, t: counters(1), c: [0, 0, 1, 0, 0], cost: 1,
    ...over,
});
const hour = (d: string, h: number, cost: number, account = UNKNOWN, t = counters(1)): PricedHour => ({
    d, h, m: 'claude-opus-5', machine: 'pc', account, accountName: account, t, cost,
});
const hit = (ts: string, account = UNKNOWN, over: Partial<MachineLimit> = {}): MachineLimit => ({
    ts, type: 'five_hour', status: 'rejected', machine: 'pc', account, accountName: account, ...over,
});
const noAccounts = new Map<string, Account>();
const account = (id: string, plan?: string, price?: number): Account => ({ id, label: id, plan, price, machines: ['pc'] });
const own = (ac: string, d: string, cost: number) => row({ d, cost, account: ac, accountName: ac });
const lines = (s: string) => stripVTControlCharacters(s).split('\n');

// ---------- tables and CSV

test('table: numbers by kind, text left, foot and dimmed rows; beta marked in titles and cells', () => {
    const r: Report = {
        cols: [{ title: 'Plan beta', kind: 'text' }, { title: 'Usd', kind: 'usd' }, { title: 'Int', kind: 'int' }, { title: 'Tok', kind: 'tok' },
            { title: 'Pct', kind: 'pct' }, { title: 'X', kind: 'x' }, { title: 'Note', kind: 'text' }],
        rows: [['Team beta', 1234.5, 1234567, 2_500_000, 12.345, 2.5, 'n'], ['Max', 1, 1, 1, 1, 1, '']],
        foot: ['Total', 1235.5, 1234568, 2_500_001, 13.345, 3.5, ''],
        dim: new Set([1]),
    };
    const out = lines(renderTable(plain, r));
    assert.equal(out.length, 6);
    assert.match(out[2]!, /^Team beta +\$1,234\.50 +1,234,567 +2\.5M +12\.3% +2\.5× +n$/);
    assert.match(out[5]!, /^Total +\$1,235\.50/);
    const painted = renderTable(color, r);
    assert.equal(painted.split(YELLOW_BETA).length, 3, 'beta in the title and in the cell');
    assert.match(painted.split('\n')[3]!, /^\x1b\[2m/, 'the second row is dimmed');
    // without a foot: head, rule and the rows only
    assert.equal(lines(renderTable(plain, { cols: r.cols, rows: r.rows })).length, 4);
});

test('tables line up cells that carry color codes, such as a yellow beta', () => {
    const out = table(color, ['Plan', 'Price'], [['Team Premium ' + YELLOW_BETA, '$125'], ['Max 5x', '$100']]).split('\n');
    const shown = out.map((l) => stripVTControlCharacters(l));
    assert.equal(shown[2]!.indexOf('$125'), shown[3]!.indexOf('$100'));
});

test('csv: one row per period and model, raw numbers, quoted text', () => {
    const r = periodReport(en, [row({}), row({ m: 'claude-fable-5-1', cost: 2 })], 'daily', { breakdown: true, flat: true });
    const out = renderCsv(r).split('\n');
    assert.equal(out[0], 'Date,Model,Input,Output,Cache write,Cache read,Calls,Cost');
    assert.equal(out[1], '2026-09-10,claude-fable-5-1,0,0,0,0,1,2');
    assert.equal(renderCsv({ cols: [{ title: 'a', kind: 'text' }], rows: [['x, "y"']] }), 'a\n"x, ""y"""');
    assert.equal(renderCsv({ cols: [{ title: 'a', kind: 'text' }, { title: 'b', kind: 'usd' }], rows: [['line\nbreak', 1 / 3]] }), 'a,b\n"line\nbreak",0.3333');
});

// ---------- periods

const periodRows = [
    row({ d: '2026-08-31', t: counters(1, { input: 10, write5m: 2, write1h: 3, read: 4, output: 5 }), cost: 4 }),
    row({ d: '2026-09-10', cost: 1 }),
    row({ d: '2026-09-10', m: 'claude-fable-5-1', cost: 2 }),
];

test('periods: one row a day, a week (from Monday) or a month, with the total as foot', () => {
    const keys = { daily: ['2026-08-31', '2026-09-10'], weekly: ['2026-08-31', '2026-09-07'], monthly: ['2026-08', '2026-09'] };
    const titles = { daily: en.col.date, weekly: en.col.week, monthly: en.col.month };
    for (const period of PERIODS) {
        const r = periodReport(en, periodRows, period);
        assert.equal(r.cols[0]!.title, titles[period]);
        assert.deepEqual(r.rows.map((x) => x[0]), keys[period], period);
        assert.equal(r.dim!.size, 0);
    }
    const r = periodReport(en, periodRows, 'daily');
    // input, output, cache write (both tiers), cache read, calls, cost
    assert.deepEqual(r.rows[0], ['2026-08-31', 10, 5, 5, 4, 1, 4]);
    assert.deepEqual(r.foot, [en.col.total, 10, 5, 5, 4, 3, 7]);
    assert.equal(periodReport(tr, periodRows, 'daily').cols[0]!.title, tr.col.date);
});

test('periods: a breakdown adds dimmed model rows, costliest first; flat gives one CSV row per period and model', () => {
    for (const period of PERIODS) {
        const r = periodReport(en, periodRows, period, { breakdown: true });
        assert.deepEqual(r.rows.map((x) => x[0]).slice(2), [r.rows[2]![0], '  └ claude-fable-5-1', '  └ claude-opus-5'], period);
        assert.deepEqual([...r.dim!], [1, 3, 4]);
        const flat = periodReport(en, periodRows, period, { breakdown: true, flat: true });
        assert.equal(flat.cols[1]!.title, en.col.model);
        assert.deepEqual(flat.rows.map((x) => x[1]), ['claude-opus-5', 'claude-fable-5-1', 'claude-opus-5']);
        assert.equal(flat.foot, undefined);
    }
    // flat alone changes nothing
    assert.deepEqual(periodReport(en, periodRows, 'daily', { flat: true }).rows.length, 2);
});

test('period json: totals per period, models with a breakdown', () => {
    const j = periodJson(periodRows, 'monthly');
    assert.deepEqual(j.monthly!.map((x) => [x.period, x.cost, 'models' in x]), [['2026-08', 4, false], ['2026-09', 3, false]]);
    assert.deepEqual(j.totals, {
        cost: 7, costBreakdown: { input: 0, cacheWrite: 0, cacheRead: 3, output: 0, webSearch: 0 },
        inputTokens: 10, cacheWrite5mTokens: 2, cacheWrite1hTokens: 3, cacheReadTokens: 4, outputTokens: 5, thinkingTokens: 0, webSearches: 0,
        calls: 3, sessions: 1, avgContext: 6, maxContext: 0,
    });
    const b = periodJson(periodRows, 'weekly', true);
    assert.deepEqual(b.weekly![1]!.models!.map((m) => [m.model, m.cost]), [['claude-fable-5-1', 2], ['claude-opus-5', 1]]);
});

// ---------- dimensions

const dimRows = [
    row({ machine: 'pc', account: 'a', accountName: 'Max', p: 'app', s: 'aaaaaaaa-1', a: 'Explore', k: 'tdd', x: 'github', cost: 5, d: '2026-09-01' }),
    row({ machine: 'laptop', account: 'b', accountName: 'Team', p: 'web', s: 'bbbbbbbb-2', m: 'claude-fable-5-1', cost: 3, d: '2026-09-03' }),
    row({ machine: 'laptop', account: 'b', accountName: 'Team', p: 'web', s: 'bbbbbbbb-2', m: 'claude-fable-5-1', cost: 1, d: '2026-09-05' }),
];

test('dimensions: one row per value, costliest first, cut to the limit', () => {
    const first = {
        models: 'claude-opus-5', machines: 'pc', accounts: 'Max', projects: 'app', agents: 'Explore', skills: 'tdd', mcp: 'github', sessions: 'aaaaaaaa',
    };
    const second = {
        models: 'claude-fable-5-1', machines: 'laptop', accounts: 'Team', projects: 'web', agents: en.dash.main, skills: en.dash.none, mcp: en.dash.none,
        sessions: 'bbbbbbbb',
    };
    for (const dim of DIMENSIONS) {
        const all = dimensionReport(en, dimRows, dim);
        assert.deepEqual(all.rows.map((x) => x[0]), [first[dim], second[dim]], dim);
        assert.deepEqual(dimensionReport(en, dimRows, dim, 1).rows.map((x) => x[0]), [first[dim]], dim);
    }
    const models = dimensionReport(en, dimRows, 'models');
    assert.deepEqual(models.cols.map((c) => c.title), [en.col.model, en.col.calls, en.col.avgContext, en.col.cacheRead, en.col.output, en.col.cost, en.col.share]);
    assert.deepEqual(models.rows[0]!.slice(5), [5, (5 / 9) * 100]);
    assert.deepEqual(models.foot!.slice(5), [9, 100]);
    assert.equal(dimensionReport(tr, dimRows, 'agents').rows[1]![0], tr.dash.main);
});

test('dimensions: nothing priced shares 0%', () => {
    const r = dimensionReport(en, [row({ cost: 0 })], 'models');
    assert.equal(r.rows[0]![6], 0);
});

test('sessions: id, project, machine and span; legacy rows without ids are not listed', () => {
    const r = dimensionReport(en, [...dimRows, row({ s: UNKNOWN, cost: 100 })], 'sessions');
    assert.deepEqual(r.rows[1], ['bbbbbbbb', 'web', 'laptop', '2026-09-03', '2026-09-05', 2, 0, 4]);
    assert.equal(r.rows.length, 2);
    assert.equal(r.foot, undefined);
});

test('accounts: cost per account, by the name shown', () => {
    const r = dimensionReport(en, [row({ account: 'a', accountName: 'Max', cost: 3 }), row({ account: 'b', accountName: 'Team', cost: 1 })], 'accounts');
    assert.deepEqual(r.rows.map((x) => [x[0], x[5]]), [['Max', 3], ['Team', 1]]);
});

// two accounts on pc: Max ($5 + $2) and Team ($1); one on laptop
const splitRows = [
    ...dimRows,
    row({ machine: 'pc', account: 'b', accountName: 'Team', cost: 1, t: counters(4) }),
    row({ machine: 'pc', account: 'a', accountName: 'Max', cost: 2, t: counters(2) }),
];

test('machines: a machine read by several accounts has each account\'s part under it (its share that of the machine), dimmed; none in CSV', () => {
    const r = dimensionReport(en, splitRows, 'machines');
    assert.deepEqual(r.rows.map((x) => [x[0], x[1], x[5], x[6]]), [
        ['pc', 7, 8, (8 / 12) * 100], ['  └ Max', 3, 7, (7 / 8) * 100], ['  └ Team', 4, 1, (1 / 8) * 100], ['laptop', 2, 4, (4 / 12) * 100],
    ]);
    assert.deepEqual([...r.dim!], [1, 2]);
    assert.deepEqual(r.foot!.slice(5), [12, 100]);
    assert.deepEqual(dimensionReport(en, splitRows, 'machines', 1).rows.map((x) => x[0]), ['pc', '  └ Max', '  └ Team'], 'the limit counts machines');
    assert.deepEqual(dimensionReport(en, splitRows, 'machines', undefined, true).rows.map((x) => x[0]), ['pc', 'laptop'], 'flat');
    assert.ok(!renderCsv(dimensionReport(en, splitRows, 'machines', undefined, true)).includes('└'));
    // other dimensions never split
    assert.deepEqual(dimensionReport(en, splitRows, 'accounts').rows.map((x) => x[0]), ['Max', 'Team']);
    // JSON: every machine's accounts, also a single one
    const json = dimensionJson(en, splitRows, 'machines').machines!;
    assert.deepEqual(json.map((m) => [m.machine, m.accounts!.map((a) => [a.account, a.cost, a.calls])]), [
        ['pc', [['Max', 7, 3], ['Team', 1, 4]]], ['laptop', [['Team', 4, 2]]],
    ]);
    assert.equal('accounts' in dimensionJson(en, splitRows, 'models').models![0]!, false);
});

test('accounts --by-machine: a row per machine and account, costliest first, cut to the limit', () => {
    const { report, json } = byMachineReport(en, splitRows);
    assert.deepEqual(report.cols.map((c) => c.title), [en.col.machine, en.col.account, en.col.calls, en.col.avgContext, en.col.cacheRead, en.col.output, en.col.cost, en.col.share]);
    assert.deepEqual(report.rows.map((x) => [x[0], x[1], x[2], x[6], x[7]]), [
        ['pc', 'Max', 3, 7, (7 / 12) * 100], ['laptop', 'Team', 2, 4, (4 / 12) * 100], ['pc', 'Team', 4, 1, (1 / 12) * 100],
    ]);
    assert.deepEqual(report.foot!.slice(0, 3), [en.col.total, '', 9]);
    assert.deepEqual(report.foot!.slice(6), [12, 100]);
    assert.deepEqual(json.accounts.map((a) => [a.machine, a.account, a.cost]), [['pc', 'Max', 7], ['laptop', 'Team', 4], ['pc', 'Team', 1]]);
    assert.equal(json.totals.cost, 12);
    assert.deepEqual(byMachineReport(en, splitRows, 1).json.accounts.map((a) => a.account), ['Max']);
    assert.deepEqual(byMachineReport(en, splitRows, 1).report.rows.length, 1);
});

test('dimension json: keyed by the singular, sessions with project, machine and span', () => {
    assert.deepEqual(dimensionJson(en, dimRows, 'skills').skills!.map((s) => [s.skill, s.cost]), [['tdd', 5], [en.dash.none, 4]]);
    assert.deepEqual(dimensionJson(en, dimRows, 'mcp', 1).mcp!.map((s) => s.mcp), ['github']);
    const s = dimensionJson(en, dimRows, 'sessions').sessions![1]!;
    assert.deepEqual([s.session, s.project, s.machine, s.first, s.last, s.cost], ['bbbbbbbb-2', 'web', 'laptop', '2026-09-03', '2026-09-05', 4]);
    assert.equal('project' in dimensionJson(en, dimRows, 'models').models![0]!, false);
    assert.equal(dimensionJson(en, dimRows, 'agents').totals.cost, 9);
});

// ---------- summary

test('summary: the total, then months, machines, models, projects and cost items; accounts only when there are several', () => {
    const one = lines(summary(en, plain, [row({ cost: 2, c: [0, 0, 2, 0, 0] }), row({ d: '2026-10-01', c: [0.5, 0, 0, 0.5, 0] })]));
    assert.equal(one[0], 'TOTAL $3.00 · 2 API calls · 1 machines');
    assert.ok(!one.some((l) => l.startsWith(en.col.account)));
    assert.ok(one.some((l) => /^2026-10 +\$1\.00$/.test(l)));
    // cost items with a cost, the largest first; a tie keeps the listed order
    const items = one.slice(one.indexOf(one.find((l) => l.startsWith(en.col.item))!) + 2);
    assert.deepEqual(items.map((l) => l.split(/ {2,}/)[0]), [en.item.read, en.item.output, en.item.input]);

    const several = summary(en, color, dimRows);
    assert.ok(several.startsWith('\x1b[1mTOTAL $9.00'));
    assert.ok(lines(several).some((l) => l.startsWith(en.col.account)));
    assert.ok(lines(summary(tr, plain, dimRows))[0]!.startsWith('TOPLAM'));
});

test('summary json: totals and the main breakdowns', () => {
    const j = summaryJson(en, dimRows);
    assert.equal(j.totals.cost, 9);
    assert.deepEqual(j.months.map((m) => m.period), ['2026-09']);
    assert.deepEqual(j.machines.map((m) => m.machine), ['pc', 'laptop']);
    assert.deepEqual(j.accounts.map((m) => m.account), ['Max', 'Team']);
    assert.deepEqual(j.models.map((m) => m.model), ['claude-opus-5', 'claude-fable-5-1']);
    assert.deepEqual(j.projects.map((m) => m.project), ['app', 'web']);
});

// ---------- insights

const prices: PriceTable = {
    date: '2026-12-19', source: 'test', fast: {}, webSearch: 0.01,
    models: { 'claude-opus-5': [5, 6.25, 10, 0.5, 25], 'claude-sonnet-5': [2, 2.5, 4, 0.2, 10] },
};
const insightRows = [
    // a long-context session: 300K tokens a call, a third of its cache reads beyond 200K
    row({
        s: 'sess-big-1', a: 'Explore', k: 'tdd', x: 'github', e: 'high', c: [0, 0, 6, 3, 0], cost: 9,
        t: counters(2, { read: 600_000, output: 1000, thinking: 250, maxContext: 350_000, ctx200k: 1, ctx500k: 1 }),
    }),
    row({
        s: 's2', m: 'claude-sonnet-5', f: 1, c: [0.5, 1.5, 0, 1, 0], cost: 3,
        t: counters(10, { input: 1000, write5m: 3000, write1h: 1000, read: 5000, output: 1000, maxContext: 9000, ctx50k: 10 }),
    }),
    // legacy row: no session id, a model the price table no longer has
    row({ d: '2026-09-12', s: UNKNOWN, m: 'claude-gone-1', c: [0, 0, 0, 1, 0], cost: 1 }),
];
const insightHours = [hour('2026-09-10', 14, 2), hour('2026-09-10', 14, 3), hour('2026-09-10', 9, 1), hour('2026-09-12', 23, 1)];
const insightLimits = [
    hit('2026-09-10T10:00:00Z'), hit('2026-09-10T16:00:00Z'), hit('2026-09-11T20:30:00Z', UNKNOWN, { type: 'seven_day' }),
    hit('2026-09-11T21:00:00Z', UNKNOWN, { status: 'allowed_warning' }),
];

test('insights: where the money goes, as json', () => {
    const { json } = insights(en, plain, { rows: insightRows, hours: insightHours, limits: insightLimits, table: prices, timezone: 'Europe/Istanbul' });
    assert.equal(json.cost, 13);
    assert.equal(json.calls, 13);
    assert.equal(json.activeDays, 2);
    assert.equal(json.calendarDays, 3);
    assert.equal(json.maxContext, 350_000);
    assert.equal(json.cacheHitRatio, 0.9918);
    assert.equal(json.cacheReadShare, 0.4615);
    assert.equal(json.cacheWriteShare, 0.1154);
    assert.equal(json.oneHourWriteShare, 0.25);
    assert.deepEqual(json.contextBuckets, { under50k: 10, from50kTo200k: 1, from200kTo500k: 1, over500k: 0 });
    assert.equal(json.cacheReadAbove200kEstimate, 2);
    assert.deepEqual(json.largestContextSessions.map((s) => [s.session, s.project, s.calls, s.avgContext, s.cacheReadCost]), [
        ['sess-big-1', 'app', 2, 300_000, 6], ['s2', 'app', 10, 1000, 0],
    ]);
    assert.deepEqual(json.agents, [{ agent: 'Explore', cost: 9, calls: 2 }, { agent: 'main', cost: 4, calls: 11 }]);
    assert.deepEqual(json.skills, [{ skill: 'tdd', cost: 9, calls: 2 }]);
    assert.deepEqual(json.mcp, [{ mcp: 'github', cost: 9, calls: 2 }]);
    assert.deepEqual(json.effort, [{ effort: 'high', cost: 9, calls: 2 }]);
    assert.deepEqual(json.models.map((m) => m.model), ['claude-opus-5', 'claude-sonnet-5-fast', 'claude-gone-1']);
    // only the models the table still prices, cheapest first
    assert.deepEqual(json.sameTokensOn.map((m) => m.model), ['claude-sonnet-5', 'claude-opus-5']);
    assert.equal(json.fastModeCost, 3);
    assert.equal(json.thinkingShareOfOutput, 0.125);
    assert.deepEqual(json.busiestWeekday, { weekday: 'Thursday', cost: 12 });
    assert.deepEqual(json.busiestHour, { hour: 14, cost: 5 });
    assert.deepEqual(json.rateLimitHits, { total: 3, byType: { five_hour: 2, seven_day: 1 }, last: '2026-09-11T20:30:00Z' });
});

test('insights: the same, as text', () => {
    const { text } = insights(en, plain, { rows: insightRows, hours: insightHours, limits: insightLimits, table: prices, timezone: 'Europe/Istanbul' });
    for (const expected of [
        /^Overview\n {2}Cost +\$13\.00$/m,
        /API calls +13 {2}\(\$1\.00 per call\)/,
        /2 of 3 calendar days/,
        /^Context size$/m,
        /beyond 200K context cost about \$2\.00/,
        /^Largest-context sessions\nSession/m,
        /^sess-big +app/m,
        /^Skills\nSkill/m, /^MCP servers\n/m, /^Effort\n/m,
        /^The same tokens on claude-sonnet-5: \$/m,
        /Fast mode +\$3\.00 \(23\.1%\)/,
        /12\.5% of output tokens/,
        /Busiest weekday +Thursday \(\$12\.00\)/,
        /Busiest hour +14:00–15:00 \(\$5\.00\)/,
        /limit hits: 3 \(5-hour limit: 2, weekly limit: 1\), last 2026-09-11 23:30/,
    ]) assert.match(text, expected);
    assert.doesNotMatch(text, /claude-gone-1:/);
    assert.match(insights(en, color, { rows: insightRows, hours: insightHours, limits: [], table: prices, timezone: 'UTC' }).text, /^\x1b\[1mOverview\x1b\[22m/);
});

test('insights: without hourly data, limits or attribution, the sections that need them stay out', () => {
    const { text, json } = insights(en, plain, { rows: [row({})], hours: undefined, limits: [], table: prices, timezone: 'UTC' });
    assert.equal(json.busiestHour, undefined);
    assert.deepEqual(json.busiestWeekday, { weekday: 'Thursday', cost: 1 });
    assert.deepEqual(json.rateLimitHits, { total: 0, byType: {}, last: undefined });
    for (const absent of [/^Context size$/m, /^Skills$/m, /^MCP servers$/m, /^Effort$/m, /The same tokens/, /Fast mode/, /Busiest hour/])
        assert.doesNotMatch(text, absent);
    assert.match(text, /^Rate limits\n {2}no hits recorded$/m);
    // a session of rows without ids is not a session
    assert.doesNotMatch(insights(en, plain, { rows: [row({ s: UNKNOWN })], hours: [], limits: [], table: prices, timezone: 'UTC' }).text, /Largest-context/);
});

test('insights: an empty range', () => {
    const { text, json } = insights(en, plain, { rows: [], hours: [], limits: [], table: prices, timezone: 'UTC' });
    assert.equal(json.calendarDays, 0);
    assert.equal(json.busiestWeekday, undefined);
    assert.equal(json.oneHourWriteShare, 0);
    assert.equal(json.thinkingShareOfOutput, 0);
    assert.match(text, /0 of 0 calendar days/);
    assert.match(text, /^ {2}API calls +0 {2}\(– per call\)$/m);
    assert.doesNotMatch(text, /^When$/m);
});

test('insights: weekdays in the language of the texts', () => {
    const { text, json } = insights(tr, plain, { rows: [row({})], hours: undefined, limits: [], table: prices, timezone: 'UTC' });
    assert.equal(json.busiestWeekday!.weekday, 'Perşembe');
    assert.match(text, /Perşembe/);
});

// ---------- plan

test('limits in range: by local date, with an optional filter', () => {
    const limits = [hit('2026-09-10T22:30:00Z', 'a'), hit('2026-09-12T10:00:00Z', 'b'), hit('2026-09-09T10:00:00Z', 'a')];
    const ts = (l: MachineLimit[]) => l.map((x) => x.ts);
    // 22:30 UTC is the 11th in Istanbul
    assert.deepEqual(ts(limitsInRange(limits, 'Europe/Istanbul', '2026-09-11', '2026-09-11')), ['2026-09-10T22:30:00Z']);
    assert.deepEqual(ts(limitsInRange(limits, 'UTC', '2026-09-10')), ['2026-09-10T22:30:00Z', '2026-09-12T10:00:00Z']);
    assert.deepEqual(ts(limitsInRange(limits, 'UTC', undefined, '2026-09-10')), ['2026-09-10T22:30:00Z', '2026-09-09T10:00:00Z']);
    assert.deepEqual(ts(limitsInRange(limits, 'UTC', undefined, undefined, (l) => l.account === 'b')), ['2026-09-12T10:00:00Z']);
    assert.equal(limitsInRange(limits, 'UTC').length, 3);
});

test('plan: months count calendar days inside the recorded range', () => {
    const rows = [row({ d: '2026-08-20', cost: 12 }), row({ d: '2026-09-05', cost: 5 })];
    const p = planReport(en, plain, rows, [hit('2026-09-01T10:00:00Z'), hit('2026-09-02T10:00:00Z', UNKNOWN, { status: 'allowed' })], {
        timezone: 'UTC', plan: 'max5x', accounts: noAccounts,
    });
    assert.deepEqual(p.report.rows.map((r) => [r[0], r[1], r[r.length - 1]]), [['2026-08', 12, 0], ['2026-09', 5, 1]]);
    assert.equal(p.report.foot![1], 17);
    assert.equal(p.json.total.per30Days, 30); // $17 over 17 days
    assert.equal(p.json.multiples.max5x, 0.3);
    assert.equal(p.json.plan, 'max5x');
    // rows from before accounts take the configured plan
    assert.deepEqual(p.json.accounts, [{ account: UNKNOWN, plan: 'max5x', price: 100, days: 17, cost: 17, per30Days: 30, multiple: 0.3, limitHits: 1 }]);
    assert.equal(p.notes[0], 'Your plan (Max 5x, $100/month): over this range the API equivalent is 0.3× its price.');
    assert.equal(p.notes.length, 2);
    assert.equal(p.notes[1], en.plan.note);
});

test('plan: with no plan, there is nothing to set the cost against', () => {
    const p = planReport(en, plain, [row({})], [], { timezone: 'UTC', accounts: noAccounts });
    assert.deepEqual(p.notes, [en.plan.noPlan, en.plan.note]);
    assert.equal(p.json.plan, null);
    assert.deepEqual(p.json.accounts[0]!.plan, null);
    assert.deepEqual(p.json.paid, { price: 0, per30Days: 0, multiple: null });
    assert.deepEqual(p.accountsReport.rows[0]!.slice(1, 3), ['–', '–']);
    assert.equal(p.accountsReport.rows[0]![6], '–');
    assert.equal(p.accountsReport.foot![6], '–');
    assert.ok(!p.report.cols.some((c) => c.title.startsWith('Team')));
    // an account the machines know without a plan has no price either, even with a plan configured
    const known = new Map([['a', account('a')]]);
    assert.equal(planReport(en, plain, [own('a', '2026-09-10', 1)], [], { timezone: 'UTC', plan: 'pro', accounts: known }).json.accounts[0]!.price, null);
});

test('plan: each account against its own plan; the total against the paid plans only', () => {
    const accounts = new Map([['max', account('max', 'max5x')], ['team', account('team', 'teamPremium', 0)]]); // a sponsored seat
    // 30 days each: Max costs $50 against $100, the sponsored Team seat $300
    const rows = [own('max', '2026-09-01', 20), own('max', '2026-09-30', 30), own('team', '2026-09-01', 100), own('team', '2026-09-30', 200)];
    const p = planReport(en, plain, rows, [hit('2026-09-10T10:00:00Z', 'team')], { timezone: 'UTC', plan: 'max20x', accounts });
    assert.deepEqual(p.json.accounts.map((a) => [a.account, a.plan, a.price, a.per30Days, a.multiple, a.limitHits]), [
        ['team', 'teamPremium', 0, 300, null, 1],
        ['max', 'max5x', 100, 50, 0.5, 0],
    ]);
    assert.deepEqual(p.json.paid, { price: 100, per30Days: 50, multiple: 0.5 });
    assert.ok(p.notes.includes(fillSponsored('team')), 'the sponsored seat is named as left out');
    assert.ok(p.report.cols.some((c) => c.title.startsWith('Team')), 'an account on Team brings the Team columns');
    // rows from before accounts fall back to the configured plan
    assert.equal(planReport(en, plain, [row({})], [], { timezone: 'UTC', plan: 'max20x', accounts }).json.accounts[0]!.price, 200);
});
const fillSponsored = (names: string) => en.plan.sponsoredNote.replace('{names}', names);

test('plan: several paid accounts against what they cost together; an unpriced one is named', () => {
    const accounts = new Map([['a', account('a', 'pro')], ['b', account('b', 'max5x')], ['c', account('c', 'enterprise')], ['d', account('d', 'free')]]);
    const rows = [own('a', '2026-09-01', 10), own('a', '2026-09-30', 10), own('b', '2026-09-01', 60), own('b', '2026-09-30', 60),
        own('c', '2026-09-10', 1), own('d', '2026-09-10', 1)];
    const p = planReport(en, plain, rows, [], { timezone: 'UTC', accounts });
    assert.equal(p.notes[0], 'Your 2 paid plans, $120/month together: over this range the API equivalent is 1.2× what you pay.');
    assert.ok(p.notes.includes(en.plan.unpricedNote.replace('{names}', 'c')));
    assert.ok(p.notes.includes(fillSponsored('d')));
    // a plan with no known name shows as it is; a free seat as sponsored
    assert.deepEqual(p.accountsReport.rows.map((r) => [r[0], r[1]]), [['b', 'Max 5x'], ['a', 'Pro'], ['c', 'enterprise'], ['d', en.plan.sponsored]]);
    assert.deepEqual(p.json.paid, { price: 120, per30Days: 140, multiple: 1.1667 });
    // a plan named like an Object method is not a plan
    const odd = new Map([['o', account('o', 'constructor')]]);
    assert.equal(planReport(en, plain, [own('o', '2026-09-10', 1)], [], { timezone: 'UTC', accounts: odd }).accountsReport.rows[0]![1], 'constructor');
});

test('plan: a beta plan shows its mark', () => {
    const accounts = new Map([['t', account('t', 'teamStandard')]]);
    const p = planReport(en, color, [own('t', '2026-09-01', 25), own('t', '2026-09-30', 25)], [], { timezone: 'UTC', accounts });
    assert.equal(stripVTControlCharacters(p.notes[0]!), 'Your plan (Team Standard beta, $25/month): over this range the API equivalent is 2.0× its price.');
    assert.ok(p.notes[0]!.includes(YELLOW_BETA));
    assert.ok(p.notes.includes(`${YELLOW_BETA} ${en.plan.betaTeam}`));
    assert.equal(p.notes[p.notes.length - 1], `\x1b[2m${en.plan.note}\x1b[22m`);
    assert.ok(p.report.cols.some((c) => c.title === 'Team Standard ($25) beta'));
    assert.ok(renderTable(color, p.report).includes('Team Standard ($25) ' + YELLOW_BETA));
    assert.equal(p.accountsReport.rows[0]![1], 'Team Standard beta');
    assert.ok(!p.report.cols.some((c) => c.title.startsWith('Pro') && c.title.includes('beta')));
});

test('plan: an empty range', () => {
    const p = planReport(en, plain, [], [], { timezone: 'UTC', plan: 'pro', accounts: noAccounts });
    assert.deepEqual(p.report.rows, []);
    assert.deepEqual(p.report.foot!.slice(0, 4), [en.col.total, 0, 0, 0]);
    assert.deepEqual(p.json.accounts, []);
    assert.equal(p.notes[0], en.plan.noPlan);
});

// ---------- 5-hour blocks

test('blocks: a window opens at the first active hour and lasts 5 hours', () => {
    const r = blocksReport(en, [hour('2026-09-10', 9, 1), hour('2026-09-10', 13, 2), hour('2026-09-10', 14, 4), hour('2026-09-10', 16, 8)], [hit('2026-09-10T15:30:00Z')], {
        timezone: 'UTC', now: new Date('2026-09-10T17:30:00Z'),
    });
    assert.deepEqual(r.rows.map((x) => [x[0], x[1], x[4], x[5]]), [
        ['2026-09-10 09:00', '2026-09-10 14:00', 3, 0],
        ['2026-09-10 14:00', '2026-09-10 19:00', 12, 1],
    ]);
    assert.equal(r.rows[0]![6], '');
    assert.equal(r.rows[1]![6], 'active, 1h 30m left');
    assert.equal(r.cols[0]!.title, en.col.start);
    assert.deepEqual(r.foot, [en.col.total, '', 4, r.rows[0]![3] as number + (r.rows[1]![3] as number), 15, 1, '']);
    assert.equal(blocksReport(tr, [hour('2026-09-10', 16, 8)], [], { timezone: 'UTC', now: new Date('2026-09-10T17:30:00Z') }).rows[0]![6], 'aktif, 3h 30m kaldı');
});

test('blocks: every account has its own 5-hour windows and its own limit hits', () => {
    const r = blocksReport(en, [hour('2026-09-10', 9, 1, 'max'), hour('2026-09-10', 10, 2, 'team'), hour('2026-09-10', 13, 4, 'max')], [hit('2026-09-10T10:30:00Z', 'team')], {
        timezone: 'UTC', now: new Date('2026-09-11T00:00:00Z'),
    });
    assert.equal(r.cols[0]!.title, 'Account');
    // max's window from 09:00 takes its 13:00 hour; team's opens at 10:00 on its own and gets the hit
    assert.deepEqual(r.rows.map((x) => [x[0], x[1], x[5], x[6]]), [['max', '2026-09-10 09:00', 5, 0], ['team', '2026-09-10 10:00', 2, 1]]);
    assert.deepEqual(r.foot!.slice(0, 3), [en.col.total, '', '']);
    // two accounts opening a window in the same hour: by name
    const same = blocksReport(en, [hour('2026-09-10', 9, 1, 'zed'), hour('2026-09-10', 9, 1, 'amy')], [], { timezone: 'UTC', now: new Date('2026-09-11T00:00:00Z') });
    assert.deepEqual(same.rows.map((x) => x[0]), ['amy', 'zed']);
});

test('blocks: hours sum within a window; limit hits count only rejected ones of the account inside a window', () => {
    const short: number[] = []; // a counter array from an older format, shorter than T_LEN
    short[T.input] = 100;
    const hours = [hour('2026-09-10', 9, 1, UNKNOWN, counters(2, { input: 10, output: 5 })), hour('2026-09-10', 9, 2, UNKNOWN, short)];
    const limits = [
        hit('2026-09-10T10:00:00Z'),
        hit('2026-09-10T11:00:00Z', UNKNOWN, { status: 'allowed_warning' }),
        hit('2026-09-10T11:00:00Z', 'other'),
        hit('2026-09-10T20:00:00Z'), // outside every window
    ];
    const r = blocksReport(en, hours, limits, { timezone: 'UTC', now: new Date('2026-09-11T00:00:00Z') });
    assert.deepEqual(r.rows, [['2026-09-10 09:00', '2026-09-10 14:00', 2, 115, 3, 1, '']]);
});

test('blocks: the last n windows; a window not started yet or long past is not active', () => {
    const hours = [hour('2020-01-01', 1, 1), hour('2020-01-01', 7, 2), hour('2020-01-02', 7, 4)];
    const r = blocksReport(en, hours, [], { timezone: 'UTC', limit: 2 });
    assert.deepEqual(r.rows.map((x) => [x[0], x[6]]), [['2020-01-01 07:00', ''], ['2020-01-02 07:00', '']]);
    assert.equal(r.foot![4], 6);
    const before = blocksReport(en, hours, [], { timezone: 'UTC', now: new Date('2019-12-31T00:00:00Z') });
    assert.ok(before.rows.every((x) => x[6] === ''));
    assert.equal(before.rows.length, 3);
});

test('blocks: windows to the minute, printed with their minutes in the local zone; the time left in whole minutes', () => {
    const at = (iso: string[], cost: number, over: Partial<PricedHour> = {}) => {
        const um: [number, string][] = [];
        for (const t of iso) addMinute(um, Date.parse(t));
        return { ...hour(iso[0]!.slice(0, 10), +iso[0]!.slice(11, 13), cost, UNKNOWN, counters(iso.length)), um, ...over };
    };
    // 05:52 UTC is 08:52 in Istanbul
    const hours = [at(['2026-12-20T05:52:00Z', '2026-12-20T05:58:00Z'], 2), at(['2026-12-20T10:55:00Z'], 1)];
    const r = blocksReport(en, hours, [], { timezone: 'Europe/Istanbul', now: new Date('2026-12-20T06:15:00Z') });
    assert.deepEqual(r.rows.map((x) => [x[0], x[1], x[2], x[4], x[6]]), [
        ['2026-12-20 08:52', '2026-12-20 13:52', 2, 2, 'active, 4h 37m left'],
        ['2026-12-20 13:55', '2026-12-20 18:55', 1, 1, ''],
    ]);
    // 1 h 59 min 50 s left reads 2h 0m, never 1h 60m
    const nearly = blocksReport(en, hours, [], { timezone: 'Europe/Istanbul', now: new Date('2026-12-20T08:52:10Z') });
    assert.equal(nearly.rows[0]![6], 'active, 2h 0m left');
    // the filters choose what the windows add up: the 08:52 window stays where it is with the second machine's calls only
    const other = at(['2026-12-20T07:00:00Z'], 4, { machine: 'mac' });
    const shown = blocksReport(en, [...hours, other], [], { timezone: 'Europe/Istanbul', now: new Date('2026-12-20T06:15:00Z'), shown: { hours: [other], limits: [] } });
    assert.deepEqual(shown.rows.map((x) => [x[0], x[2], x[4]]), [['2026-12-20 08:52', 1, 4]]);
});

test('blocks: no hours, no windows', () => {
    const r = blocksReport(en, [], [hit('2026-09-10T10:00:00Z')], { timezone: 'UTC', now: new Date('2026-09-11T00:00:00Z') });
    assert.deepEqual(r.rows, []);
    assert.deepEqual(r.foot, [en.col.total, '', 0, 0, 0, 0, '']);
});

test('blocks: a shared hour\'s calls and tokens stay whole in the table and the JSON', () => {
    const um: [number, string][] = [];
    for (const t of ['2026-09-10T13:10:00Z', '2026-09-10T13:45:00Z', '2026-09-10T13:55:00Z']) addMinute(um, Date.parse(t));
    const first: [number, string][] = [];
    addMinute(first, Date.parse('2026-09-10T08:52:00Z'));
    const hours = [{ ...hour('2026-09-10', 8, 1), um: first }, { ...hour('2026-09-10', 13, 1, UNKNOWN, counters(1, { input: 1000, output: 1 })), um }];
    const r = blocksReport(en, hours, [], { timezone: 'UTC', now: new Date('2026-09-11T00:00:00Z') });
    assert.deepEqual(r.rows.map((x) => [x[0], x[2], x[3]]), [['2026-09-10 08:52', 2, 667], ['2026-09-10 13:55', 0, 334]]);
    assert.deepEqual(r.foot!.slice(2, 4), [2, 1001]);
});
