import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    accountLabel, accountsOf, addMinute, agentOf, applyFilter, applyHourFilter, avgContext, byCost, cacheHitRatio, contextTokens, costOf,
    daysBetween, groupBy, hourFilterable, localClock, matches, minutesOf, modelLabel, priceRows, repriceAs, totals, weekOf,
    type PricedHour, type PricedRow,
} from '../../src/core/aggregate.ts';
import { emptySnapshot } from '../../src/core/months.ts';
import { BUNDLED, type PriceTable } from '../../src/core/pricing.ts';
import { T, T_LEN, UNKNOWN, type LimitEvent, type Row, type Snapshot } from '../../src/core/types.ts';

const pricedRow = (over: Partial<PricedRow>): PricedRow => ({
    d: '2026-09-10', p: 'app', s: 'abcdef12-0000', m: 'claude-opus-5', machine: 'work-pc', account: 'a1', accountName: 'work',
    t: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0], c: [0, 0, 1, 0, 0], cost: 1, ...over,
});

test('filters: dates inclusive, names by substring, sessions by prefix', () => {
    const rows = [
        pricedRow({}),
        pricedRow({ d: '2026-09-12', m: 'claude-fable-5-1', machine: 'macbook' }),
        pricedRow({ s: 'zzzz', p: 'other' }),
    ];
    assert.equal(applyFilter(rows, { since: '2026-09-10', until: '2026-09-10' }).length, 2);
    assert.equal(applyFilter(rows, { model: ['FABLE'] }).length, 1);
    assert.equal(applyFilter(rows, { machine: ['macbook'] }).length, 1);
    assert.equal(applyFilter(rows, { session: ['abcdef'] }).length, 2);
    assert.equal(applyFilter(rows, { project: ['app', 'oth'] }).length, 3);
});

test('fast rows filter and group under their own label', () => {
    const rows = [pricedRow({}), pricedRow({ f: 1 })];
    assert.equal(applyFilter(rows, { model: ['fast'] }).length, 1);
    assert.deepEqual([...groupBy(rows, (r) => (r.f ? r.m + '-fast' : r.m)).keys()], ['claude-opus-5', 'claude-opus-5-fast']);
});

test('groupBy sums counters but keeps the max context', () => {
    const g = groupBy([pricedRow({ t: [0, 0, 0, 0, 0, 2, 0, 0, 0, 500] }), pricedRow({ t: [0, 0, 0, 0, 0, 3, 0, 0, 0, 900] })], () => 'all').get('all')!;
    assert.equal(g.t[5], 5);
    assert.equal(g.t[9], 900);
    assert.equal(g.cost, 2);
});

test('weeks start on Monday', () => {
    assert.equal(weekOf('2026-09-18'), '2026-09-14'); // Friday
    assert.equal(weekOf('2026-09-14'), '2026-09-14'); // Monday
    assert.equal(weekOf('2026-09-20'), '2026-09-14'); // Sunday
});

test('row cost: every token type at its own rate', () => {
    // Opus 5: 1M each of input, 5m write, 1h write, read, output + 100 searches
    const snap = { ...emptySnapshot('pc', 'UTC'), rows: [{ d: '2026-09-10', p: 'a', s: 's', m: 'claude-opus-5', t: [1e6, 1e6, 1e6, 1e6, 1e6, 1, 0, 100, 0, 0] }] };
    const { rows } = priceRows([snap], BUNDLED);
    assert.deepEqual(rows[0]!.c, [5, 16.25, 0.5, 25, 1]);
    assert.equal(rows[0]!.cost, 47.75);
});

test('unknown models are reported, not priced as zero', () => {
    const snap = { ...emptySnapshot('pc', 'UTC'), rows: [{ d: '2026-09-10', p: 'a', s: 's', m: 'claude-opus-9', t: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0] }] };
    const { rows, unknown } = priceRows([snap], BUNDLED);
    assert.equal(rows.length, 0);
    assert.deepEqual([...unknown], ['claude-opus-9']);
});

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const zeros = () => new Array(T_LEN).fill(0);
const counters = (input: number, read: number, output: number) => { const t = zeros(); t[T.input] = input; t[T.read] = read; t[T.output] = output; t[T.calls] = 2; return t; };
const row = (m: string, t: number[], hi?: Record<string, number[]>, over: Partial<Row> = {}): Row =>
    ({ d: '2026-12-10', p: 'a', s: 's', m, t, ...(hi && { hi }), ...over });
const priced = (rows: Row[], table = BUNDLED) => priceRows([{ ...emptySnapshot('pc', 'UTC'), rows }], table).rows[0]!;
const three: PriceTable = { ...BUNDLED, tiers: { 'claude-opus-5': [
    { above: 200000, price: [7, 7, 7, 7, 7] }, { above: 1000000, price: [9, 9, 9, 9, 9] }] } };

test('Haiku 5.5: the upper tier on hi, the lower tier on the rest', () => {
    const r = priced([row('claude-haiku-5-5', counters(2e6, 2e6, 2e6), { '100000': [1e6, 0, 0, 1e6, 2e6] })]);
    near(r.c[0], 0.6); // 1M at 0.10 + 1M at 0.50
    near(r.c[2], 0.06); // 1M at 0.01 + 1M at 0.05
    near(r.c[3], 5); // 2M at 2.50
    near(r.cost, 5.66);
});

test('three tiers: each bucket at its own tier, the rest at the ordinary price', () => {
    const r = priced([row('claude-opus-5', counters(3e6, 0, 0), { '200000': [1e6, 0, 0, 0, 0], '1000000': [1e6, 0, 0, 0, 0] })], three);
    near(r.c[0], 5 + 7 + 9);
});

test('a moved threshold: the highest tier below it, else the ordinary price', () => {
    near(priced([row('claude-opus-5', counters(1e6, 0, 0), { '500000': [1e6, 0, 0, 0, 0] })], three).cost, 7);
    near(priced([row('claude-opus-5', counters(1e6, 0, 0), { '100000': [1e6, 0, 0, 0, 0] })], three).cost, 5);
});

test('fast rows take the <model>-fast tiers', () => {
    const fastTiers: PriceTable = { ...BUNDLED, tiers: { 'claude-opus-5-fast': [{ above: 200000, price: [20, 25, 40, 2, 100] }] } };
    near(priced([row('claude-opus-5', counters(2e6, 0, 0), { '200000': [1e6, 0, 0, 0, 0] }, { f: 1 })], fastTiers).cost, 10 + 20);
});

test('a row without hi, or hi for a model with no tiers, is priced at the ordinary price', () => {
    near(priced([row('claude-haiku-5-5', counters(1e6, 0, 0))]).cost, 0.1);
    near(priced([row('claude-haiku-5-5', counters(1e6, 0, 0), { '100000': [1e6, 0, 0, 0, 0] })], { ...BUNDLED, tiers: {} }).cost, 0.1);
});

test('a damaged row whose buckets exceed t never costs less than zero on the ordinary price', () => {
    near(priced([row('claude-haiku-5-5', counters(1e6, 0, 0), { '100000': [3e6, 0, 0, 0, 0] })]).cost, 1.5);
});

test('hour rows take tiers the same way', () => {
    const snap = { ...emptySnapshot('pc', 'UTC'), hourly: [{ d: '2026-12-10', h: 9, m: 'claude-haiku-5-5', t: counters(2e6, 0, 0), hi: { '100000': [1e6, 0, 0, 0, 0] } }] };
    near(priceRows([snap], BUNDLED).hours[0]!.cost, 0.6);
});

test('costOf: cache writes at their own tier rates, short counter arrays count as zero', () => {
    const t = zeros();
    t[T.write5m] = 2e6;
    t[T.write1h] = 2e6;
    const c = costOf(t, [1, 2, 3, 4, 5], 0.01, [{ hi: [0, 1e6, 1e6], price: [10, 20, 30, 40, 50] }]);
    assert.deepEqual(c, [0, 2 + 20 + 3 + 30, 0, 0, 0]);
    assert.deepEqual(costOf([], [1, 2, 3, 4, 5], 0.01), [0, 0, 0, 0, 0]);
});

test('localClock: the date, hour and minute in the zone, across midnight', () => {
    assert.deepEqual(localClock('Europe/Istanbul')('2026-12-10T22:30:00Z'), { d: '2026-12-11', h: 1, min: 30 });
    assert.deepEqual(localClock('UTC')('2026-12-10T22:30:00Z'), { d: '2026-12-10', h: 22, min: 30 });
});

test('accountLabel: unknown, a name, a folder without its dot, else the id', () => {
    assert.equal(accountLabel(UNKNOWN, { name: 'x' }), UNKNOWN);
    assert.equal(accountLabel('a1', { name: 'work', folder: '.claude' }), 'work');
    assert.equal(accountLabel('a1', { folder: '.claude-home' }), 'claude-home');
    assert.equal(accountLabel('a1', {}), 'a1');
    assert.equal(accountLabel('a1'), 'a1');
});

test('accountsOf: a shared label gets the plan, else the id; the latest machine wins', () => {
    const snap = (machine: string, updated: string, accounts: Snapshot['accounts']): Snapshot =>
        ({ ...emptySnapshot(machine, 'UTC'), updated, ...(accounts && { accounts }) });
    const out = accountsOf([
        snap('desk', '2026-12-10T10:00:00Z', { b9: { name: 'later' } }),
        snap('laptop', '2026-12-09T10:00:00Z', { a1234567890: { folder: '.x', plan: 'max5x' }, b9: { name: 'earlier' }, c1234567890: { folder: '.x' } }),
        snap('old', '2026-12-01T10:00:00Z', undefined),
    ]);
    assert.equal(out.get('a1234567890')!.label, 'x (Max 5x)');
    assert.equal(out.get('c1234567890')!.label, 'x (c123456)');
    assert.equal(out.get('b9')!.label, 'later');
    assert.deepEqual(out.get('b9')!.machines, ['laptop', 'desk']);
    // a plan with no name falls back to the id
    const odd = accountsOf([snap('pc', '', { a1234567890: { folder: 'x', plan: 'gold' }, c1234567890: { folder: 'x' } })]);
    assert.equal(odd.get('a1234567890')!.label, 'x (a123456)');
    const proto = accountsOf([snap('pc', '', { a1234567890: { folder: 'x', plan: 'constructor' }, c1234567890: { folder: 'x' } })]);
    assert.equal(proto.get('a1234567890')!.label, 'x (a123456)');
});

test('accountsOf: a machine whose 2.0 header has no update date counts as the oldest, before or after the others', () => {
    const snap = (machine: string, updated: string | undefined, name: string): Snapshot =>
        ({ ...emptySnapshot(machine, 'UTC'), updated: updated as string, accounts: { a1: { name } } });
    for (const snaps of [[snap('a-pc', undefined, 'undated'), snap('b-pc', '2026-12-01T10:00:00Z', 'dated')], [snap('a-pc', '2026-12-01T10:00:00Z', 'dated'), snap('b-pc', undefined, 'undated')]]) {
        assert.equal(accountsOf(snaps).get('a1')!.label, 'dated');
        assert.equal(accountsOf([...snaps].reverse()).get('a1')!.label, 'dated');
    }
});

test('priceRows: rows without an account take the machine\'s choice, else unknown; hours and limits are owned too', () => {
    const t = counters(1e6, 0, 0);
    const chose: Snapshot = {
        ...emptySnapshot('desk', 'UTC'), unassigned: 'a1', accounts: { a1: { name: 'work' } },
        rows: [row('claude-opus-5', t), row('claude-opus-5', t, undefined, { ac: 'zz' })],
        hourly: [{ d: '2026-12-10', h: 1, m: 'claude-opus-5', t }, { d: '2026-12-10', h: 1, m: 'claude-opus-9', t }],
        limits: [{ ts: '2026-12-10T01:00:00Z', type: 'five_hour', status: 'rejected' }],
    };
    const none: Snapshot = { ...emptySnapshot('pc', 'UTC'), rows: [row('claude-opus-5', t)] };
    const r = priceRows([chose, none], BUNDLED);
    assert.deepEqual(r.rows.map((x) => [x.machine, x.account, x.accountName]),
        [['desk', 'a1', 'work'], ['desk', 'zz', 'zz'], ['pc', UNKNOWN, UNKNOWN]]);
    assert.equal(r.hours.length, 1);
    near(r.hours[0]!.cost, 5);
    assert.equal(r.limits[0]!.accountName, 'work');
    assert.equal(r.unknown.size, 0);
});

test('labels: fast models and the main agent', () => {
    assert.equal(modelLabel({ m: 'claude-opus-5', f: 1 }), 'claude-opus-5-fast');
    assert.equal(modelLabel({ m: 'claude-opus-5' }), 'claude-opus-5');
    assert.equal(agentOf(pricedRow({})), 'main');
    assert.equal(agentOf(pricedRow({ a: 'Explore' })), 'Explore');
});

test('matches: an empty or missing list matches everything', () => {
    assert.equal(matches([], 'x'), true);
    assert.equal(matches(undefined, 'x'), true);
    assert.equal(matches(['Y'], 'xy'), true);
    assert.equal(matches(['z'], 'xy'), false);
});

test('applyFilter: every field', () => {
    const a = pricedRow({ account: 'a1', accountName: 'work', a: 'Explore', k: 'review', x: 'github' });
    const b = pricedRow({ d: '2026-09-12', account: 'b2', accountName: 'home' });
    const only = (f: Parameters<typeof applyFilter>[1]) => applyFilter([a, b], f);
    assert.deepEqual(only({}), [a, b]);
    assert.deepEqual(only({ since: '2026-09-11' }), [b]);
    assert.deepEqual(only({ until: '2026-09-11' }), [a]);
    assert.deepEqual(only({ account: ['WORK'] }), [a]);
    assert.deepEqual(only({ agent: ['main'] }), [b]);
    assert.deepEqual(only({ skill: ['rev'] }), [a]);
    assert.deepEqual(only({ mcp: ['git'] }), [a]);
    assert.deepEqual(only({ session: ['zz'] }), []);
    assert.deepEqual(only({ session: [] }), [a, b]);
});

test('applyHourFilter and hourFilterable', () => {
    const h = (over: Partial<PricedHour>): PricedHour =>
        ({ d: '2026-09-10', h: 1, m: 'claude-opus-5', t: [], machine: 'desk', account: 'a1', accountName: 'work', cost: 1, ...over });
    const a = h({}), b = h({ d: '2026-09-12', m: 'claude-opus-5', f: 1, machine: 'laptop', accountName: 'home' });
    assert.deepEqual(applyHourFilter([a, b], {}), [a, b]);
    assert.deepEqual(applyHourFilter([a, b], { since: '2026-09-11' }), [b]);
    assert.deepEqual(applyHourFilter([a, b], { until: '2026-09-11' }), [a]);
    assert.deepEqual(applyHourFilter([a, b], { machine: ['lap'] }), [b]);
    assert.deepEqual(applyHourFilter([a, b], { account: ['work'] }), [a]);
    assert.deepEqual(applyHourFilter([a, b], { model: ['fast'] }), [b]);
    assert.equal(hourFilterable({ machine: ['x'], model: ['y'], since: '2026-09-01' }), true);
    for (const k of ['project', 'session', 'agent', 'skill', 'mcp'] as const) assert.equal(hourFilterable({ [k]: ['x'] }), false);
});

test('totals and byCost', () => {
    const a = pricedRow({ cost: 1 }), b = pricedRow({ cost: 3, s: 'other', d: '2026-09-11', machine: 'laptop' });
    const all = totals([a, b]);
    assert.equal(all.cost, 4);
    assert.deepEqual(all.c, [0, 0, 2, 0, 0]);
    assert.equal(all.sessions.size, 2);
    assert.equal(all.days.size, 2);
    assert.equal(all.machines.size, 2);
    assert.equal(totals([]).cost, 0);
    assert.deepEqual(byCost(groupBy([a, b], (r) => r.machine)).map(([k]) => k), ['laptop', 'work-pc']);
});

test('context: average per call and cache hit ratio, zero without calls or context', () => {
    const t = zeros();
    t[T.input] = 100;
    t[T.write5m] = 100;
    t[T.write1h] = 100;
    t[T.read] = 700;
    t[T.calls] = 4;
    assert.equal(contextTokens(t), 1000);
    assert.equal(avgContext(t), 250);
    assert.equal(cacheHitRatio(t), 0.7);
    assert.equal(avgContext(zeros()), 0);
    assert.equal(cacheHitRatio(zeros()), 0);
});

test('daysBetween counts both ends', () => {
    assert.equal(daysBetween('2026-12-10', '2026-12-10'), 1);
    assert.equal(daysBetween('2026-12-01', '2026-12-31'), 31);
});

test('repriceAs: the same tokens on another model, undefined for an unknown one', () => {
    const r = priced([row('claude-haiku-5-5', counters(1e6, 0, 0), { '100000': [1e6, 0, 0, 0, 0] })]);
    near(repriceAs([r], BUNDLED, 'claude-opus-5')!, 5);
    assert.equal(repriceAs([r], BUNDLED, 'claude-opus-9'), undefined);
});

test('minute sets: 15 hex digits per UTC hour, bit i for minute i, hours ascending; read back as epoch minutes', () => {
    const um: [number, string][] = [];
    const at = (iso: string) => Date.parse(iso);
    for (const iso of ['2026-09-10T10:59:59.900Z', '2026-09-10T10:00:30Z', '2026-09-10T10:07:00Z', '2026-09-10T10:07:45Z', '2026-09-10T09:45:00Z']) addMinute(um, at(iso));
    const h10 = at('2026-09-10T10:00:00Z') / 36e5;
    assert.deepEqual(um.map((p) => p[0]), [h10 - 1, h10]);
    assert.deepEqual(um[1], [h10, '800000000000081']);
    assert.equal(BigInt('0x' + um[1]![1]), (1n << 59n) | (1n << 7n) | 1n);
    assert.equal(BigInt('0x' + um[0]![1]), 1n << 45n);
    assert.ok(um.every((p) => /^[0-9a-f]{15}$/.test(p[1])));
    assert.deepEqual(minutesOf(um), [h10 * 60 - 15, h10 * 60, h10 * 60 + 7, h10 * 60 + 59]);
    assert.deepEqual(minutesOf([]), []);
});

test('limit hits: one period of one account seen by several machines counts once, the earliest copy', () => {
    const hit = (ts: string, over: Partial<LimitEvent> = {}): LimitEvent => ({ ts, type: 'five_hour', status: 'rejected', resetsAt: 1789228800, ac: 'a1', ...over });
    const a = { ...emptySnapshot('mac', 'UTC'), limits: [hit('2026-09-12T08:31:00Z'), hit('2026-09-12T08:40:00Z', { resetsAt: undefined }), hit('2026-09-12T09:00:00Z', { status: 'allowed_warning' })] };
    const b = { ...emptySnapshot('pc', 'UTC'), limits: [
        hit('2026-09-12T08:30:00Z'), // the same period, seen first here
        hit('2026-09-12T08:40:00Z', { resetsAt: undefined }), // no reset time: the same moment is the same hit
        hit('2026-09-12T08:45:00Z', { resetsAt: undefined }), // another moment
        hit('2026-09-12T08:30:00Z', { ac: 'a2' }), // another account
        hit('2026-09-12T08:30:00Z', { type: 'seven_day' }), // another limit
    ] };
    const { limits } = priceRows([a, b], BUNDLED);
    assert.deepEqual(limits.map((l) => [l.machine, l.account, l.type, l.status, l.ts]).sort(), [
        ['mac', 'a1', 'five_hour', 'allowed_warning', '2026-09-12T09:00:00Z'],
        ['mac', 'a1', 'five_hour', 'rejected', '2026-09-12T08:40:00Z'],
        ['pc', 'a1', 'five_hour', 'rejected', '2026-09-12T08:30:00Z'],
        ['pc', 'a1', 'five_hour', 'rejected', '2026-09-12T08:45:00Z'],
        ['pc', 'a1', 'seven_day', 'rejected', '2026-09-12T08:30:00Z'],
        ['pc', 'a2', 'five_hour', 'rejected', '2026-09-12T08:30:00Z'],
    ]);
    // the later copy first, then the earlier: the earlier still wins
    assert.deepEqual(priceRows([b, a], BUNDLED).limits.filter((l) => l.resetsAt && l.type === 'five_hour' && l.account === 'a1' && l.status === 'rejected').map((l) => l.machine), ['pc']);
});
