import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INDEX, decode, encode, headerPath, monthPath, oldHeaderPath } from '../../src/archive/files.ts';
import { indexText, joinLogins, merge, snapshotFiles, type Meta, type Scanned } from '../../src/archive/merge.ts';
import { emptySnapshot } from '../../src/core/months.ts';
import { LOGINS_KEPT, T_LEN, type HourRow, type LimitEvent, type Row, type Snapshot } from '../../src/core/types.ts';

const row = (d: string, calls: number, p = 'app'): Row => {
    const t = new Array(T_LEN).fill(0);
    t[5] = calls;
    return { d, p, s: 's', m: 'claude-opus-5', t };
};
const hour = (d: string, h: number, calls: number, m = 'claude-opus-5'): HourRow => ({ d, h, m, t: [0, 0, 0, 0, 0, calls] });
const limit = (ts: string, resetsAt?: number): LimitEvent => ({ ts, type: 'five_hour', status: 'rejected', ...(resetsAt && { resetsAt }) });
const scanOf = (rows: Row[], more: Partial<Scanned> = {}): Scanned => ({ rows, hourly: [], sessions: {}, limits: [], ...more });
const NOW = new Date('2026-09-15T10:00:00Z');
const meta: Meta = { machine: 'pc', id: 'id-1', timezone: 'UTC', now: NOW };
const prevOf = (more: Partial<Snapshot>): Snapshot => ({ ...emptySnapshot('pc', 'UTC'), ...more });

test('merge: recent scanned days replace stored ones', () => {
    const prev = prevOf({ rows: [row('2026-09-10', 1)] });
    const next = merge(prev, scanOf([row('2026-09-10', 5)]), '2026-09-01', meta);
    assert.deepEqual(next.rows.map((r) => r.t[5]), [5]);
});

test('merge: a day older than the retention window never overwrites the archive', () => {
    // the scan only still sees a long session reaching into 08-01; the archive has the full day
    const prev = prevOf({ rows: [row('2026-08-01', 40)] });
    const next = merge(prev, scanOf([row('2026-08-01', 3)]), '2026-09-01', meta);
    assert.deepEqual(next.rows.map((r) => r.t[5]), [40]);
});

test('merge: an old day missing from the archive is still filled in', () => {
    const next = merge(emptySnapshot('pc', 'UTC'), scanOf([row('2026-08-01', 3)]), '2026-09-01', meta);
    assert.equal(next.rows.length, 1);
});

test('merge: days the scan no longer sees are kept', () => {
    const prev = prevOf({ rows: [row('2026-07-01', 9)] });
    const next = merge(prev, scanOf([row('2026-09-10', 1)]), '2026-09-01', meta);
    assert.deepEqual(next.rows.map((r) => r.d).sort(), ['2026-07-01', '2026-09-10']);
});

test('merge: the first run takes the whole scan and the header from meta', () => {
    const scan = scanOf([row('2026-08-01', 3), row('2026-09-10', 1)], {
        hourly: [hour('2026-08-01', 4, 3)],
        sessions: { s: { p: 'app', first: '2026-08-01T04:00:00Z', last: '2026-09-10T01:00:00Z' } },
        limits: [limit('2026-09-10T02:00:00Z', 1)],
    });
    const next = merge(undefined, scan, '2026-09-01', { ...meta, unassigned: 'acc', plan: 'max5' });
    assert.deepEqual(next, {
        schema: 4, machine: 'pc', updated: NOW.toISOString(), timezone: 'UTC',
        rows: scan.rows, hourly: scan.hourly, sessions: scan.sessions, limits: scan.limits,
        unassigned: 'acc', plan: 'max5', id: 'id-1',
    });
});

test('merge: an empty scan keeps everything', () => {
    const prev = prevOf({
        rows: [row('2026-09-10', 1)], hourly: [hour('2026-09-10', 1, 1)],
        sessions: { s: { p: 'app', first: '2026-09-10T01:00:00Z', last: '2026-09-10T02:00:00Z' } },
        limits: [limit('2026-09-10T01:30:00Z')],
    });
    const next = merge(prev, scanOf([]), '2026-09-01', meta);
    assert.deepEqual({ ...next, updated: '', id: undefined }, { ...prev, updated: '', id: undefined });
    assert.equal(next.schema, 4);
});

test('merge: a partly cleaned day older than safeFrom is kept whole', () => {
    const prev = prevOf({
        rows: [row('2026-08-01', 40), row('2026-08-01', 2, 'other')],
        hourly: [hour('2026-08-01', 9, 40)],
        limits: [limit('2026-08-01T09:00:00Z')],
    });
    const scan = scanOf([row('2026-08-01', 3)], { hourly: [hour('2026-08-01', 9, 3)], limits: [] });
    const next = merge(prev, scan, '2026-09-01', meta);
    assert.deepEqual(next.rows, prev.rows);
    assert.deepEqual(next.hourly, prev.hourly);
    assert.deepEqual(next.limits, prev.limits);
});

test('merge: a replaced day takes its limit events from the scan only, by the local day', () => {
    // 2026-09-09T22:00Z is 09-10 in Istanbul: replaced with the day; 09-09T20:00Z stays 09-09 there
    const prev = prevOf({ limits: [limit('2026-09-09T22:00:00Z', 1), limit('2026-09-09T20:00:00Z', 2)] });
    const next = merge(prev, scanOf([row('2026-09-10', 1)]), '2026-09-01', { ...meta, timezone: 'Europe/Istanbul' });
    assert.deepEqual(next.limits, [limit('2026-09-09T20:00:00Z', 2)]);
});

test('merge: a limit period counts once, at its first time', () => {
    const prev = prevOf({ limits: [limit('2026-08-01T05:00:00Z', 7), limit('2026-08-01T06:00:00Z')] });
    const scan = scanOf([], {
        limits: [limit('2026-08-01T04:00:00Z', 7), limit('2026-08-01T06:00:00Z'), limit('2026-08-02T01:00:00Z', 7)],
    });
    const next = merge(prev, scan, '2026-09-01', meta);
    assert.deepEqual(next.limits, [limit('2026-08-01T04:00:00Z', 7), limit('2026-08-01T06:00:00Z')]);
});

test('merge: sessions widen to both reads', () => {
    const prev = prevOf({
        sessions: {
            a: { p: 'old', first: '2026-08-01T00:00:00Z', last: '2026-08-05T00:00:00Z' },
            b: { p: 'old', first: '2026-08-03T00:00:00Z', last: '2026-08-04T00:00:00Z' },
        },
    });
    const scan = scanOf([], {
        sessions: {
            a: { p: 'new', first: '2026-08-02T00:00:00Z', last: '2026-08-03T00:00:00Z' },
            b: { p: 'new', first: '2026-08-02T00:00:00Z', last: '2026-08-06T00:00:00Z' },
            c: { p: 'new', first: '2026-08-07T00:00:00Z', last: '2026-08-07T00:00:00Z' },
        },
    });
    assert.deepEqual(merge(prev, scan, '2026-09-01', meta).sessions, {
        a: { p: 'new', first: '2026-08-01T00:00:00Z', last: '2026-08-05T00:00:00Z' },
        b: { p: 'new', first: '2026-08-02T00:00:00Z', last: '2026-08-06T00:00:00Z' },
        c: { p: 'new', first: '2026-08-07T00:00:00Z', last: '2026-08-07T00:00:00Z' },
    });
});

test('merge: accounts from before are kept, new ones laid over', () => {
    const prev = prevOf({ accounts: { a: { name: 'Old A' }, b: { name: 'B' } } });
    const next = merge(prev, scanOf([]), '2026-09-01', { ...meta, accounts: { a: { name: 'A', plan: 'pro' }, c: { folder: '.claude' } } });
    assert.deepEqual(next.accounts, { a: { name: 'A', plan: 'pro' }, b: { name: 'B' }, c: { folder: '.claude' } });
    assert.deepEqual(merge(prev, scanOf([]), '2026-09-01', meta).accounts, prev.accounts);
    assert.equal('accounts' in merge(undefined, scanOf([]), '2026-09-01', meta), false);
});

const snap = (): Snapshot => ({
    schema: 4, machine: 'pc', updated: 'u', timezone: 'UTC', id: 'id-1',
    rows: [row('2026-08-02', 1), row('2026-08-01', 2), row('2026-08-01', 2, 'b'), row('2026-09-03', 3)],
    hourly: [hour('2026-08-01', 5, 1), hour('2026-08-01', 5, 1, 'a'), hour('2026-08-01', 3, 2), hour('2026-07-31', 9, 2), hour('2026-08-01', 5, 0, 'a')],
    sessions: {
        z: { p: 'app', first: '2026-08-01T00:00:00Z', last: 'x' },
        a: { p: 'app', first: '2026-08-02T00:00:00Z', last: 'x' },
        m: { p: 'app', first: '2026-09-02T00:00:00Z', last: 'x' },
    },
    limits: [limit('2026-08-03T00:00:00Z'), limit('2026-08-01T00:00:00Z'), limit('2026-08-02T00:00:00Z')],
});
const shuffled = (s: Snapshot): Snapshot => ({
    ...s,
    rows: [...s.rows].reverse(),
    hourly: [...s.hourly].reverse(),
    sessions: Object.fromEntries(Object.entries(s.sessions).reverse()),
    limits: [...s.limits].reverse(),
});

test('merge: the logins of this sync joined with the stored ones; none given keeps those; none at all writes none; last in the header', () => {
    const stored = { '.claude': [{ at: '2026-09-01T00:00:00.000Z', account: 'aX' }] };
    const added = { '.claude': [...stored['.claude'], { at: '2026-09-14T00:00:00.000Z', account: 'aY' }] };
    assert.deepEqual(merge(prevOf({ logins: stored }), scanOf([]), '2026-09-01', { ...meta, logins: added }).logins, added);
    assert.deepEqual(merge(prevOf({ logins: stored }), scanOf([]), '2026-09-01', meta).logins, stored);
    assert.ok(!('logins' in merge(prevOf({}), scanOf([]), '2026-09-01', { ...meta, logins: {} })));
    const files = snapshotFiles(merge(undefined, scanOf([row('2026-09-10', 1)]), '2026-09-01', { ...meta, logins: added }), new Map());
    const header = decode(headerPath('pc'), files.get(headerPath('pc'))!) as object;
    assert.deepEqual(Object.keys(header).slice(-3), ['logins', 'schema', 'months'], 'after every field there was before it');
});

test('merge: whether the folder held pricing.cc-cost comes from meta, last in the snapshot; none given writes none', () => {
    for (const pricing of [true, false]) {
        const next = merge(prevOf({ pricing: !pricing }), scanOf([]), '2026-09-01', { ...meta, pricing });
        assert.equal(next.pricing, pricing);
        assert.equal(Object.keys(next).at(-1), 'pricing');
    }
    assert.ok(!('pricing' in merge(prevOf({ pricing: true }), scanOf([]), '2026-09-01', meta)));
});

test('joinLogins: per folder each login once, by time, the newest 500; either side may lack a folder or be none', () => {
    const l = (h: number, account = 'aX') => ({ at: `2026-09-${String(h).padStart(2, '0')}T00:00:00.000Z`, account });
    assert.deepEqual(joinLogins({ a: [l(3), l(1)], b: [l(2)] }, { a: [l(1), l(2, 'aY')], c: [l(5)] }), { a: [l(1), l(2, 'aY'), l(3)], b: [l(2)], c: [l(5)] });
    assert.deepEqual(joinLogins(undefined, undefined), {});
    const many = Array.from({ length: LOGINS_KEPT }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 6e4).toISOString(), account: 'aX' }));
    const joined = joinLogins({ a: many }, { a: [{ at: '2027-01-01T00:00:00.000Z', account: 'aY' }] }).a!;
    assert.equal(joined.length, LOGINS_KEPT);
    assert.deepEqual([joined[0], joined.at(-1)], [many[1], { at: '2027-01-01T00:00:00.000Z', account: 'aY' }]);
});

test('snapshotFiles: months ascending, then the header, each sorted', () => {
    const files = snapshotFiles(snap(), new Map());
    assert.deepEqual([...files.keys()], [monthPath('pc', '2026-07'), monthPath('pc', '2026-08'), monthPath('pc', '2026-09'), headerPath('pc')]);
    const aug = decode(monthPath('pc', '2026-08'), files.get(monthPath('pc', '2026-08'))!) as Snapshot;
    assert.deepEqual(aug.rows.map((r) => [r.d, r.p]), [['2026-08-01', 'app'], ['2026-08-01', 'b'], ['2026-08-02', 'app']]);
    assert.deepEqual(aug.hourly.map((r) => [r.h, r.m, r.t[5]]), [[3, 'claude-opus-5', 2], [5, 'a', 0], [5, 'a', 1], [5, 'claude-opus-5', 1]]);
    assert.deepEqual(Object.keys(aug.sessions), ['a', 'z']);
    assert.deepEqual(aug.limits.map((l) => l.ts.slice(0, 10)), ['2026-08-01', '2026-08-02', '2026-08-03']);
    assert.deepEqual(decode(headerPath('pc'), files.get(headerPath('pc'))!), {
        machine: 'pc', updated: 'u', timezone: 'UTC', id: 'id-1', schema: 4, months: ['2026-07', '2026-08', '2026-09'],
    });
});

test('snapshotFiles: the same snapshot in another order writes nothing', () => {
    const first = snapshotFiles(snap(), new Map());
    assert.deepEqual(snapshotFiles(shuffled(snap()), first), new Map());
});

test('snapshotFiles: one changed day writes only its month and the header', () => {
    const stored = snapshotFiles(snap(), new Map());
    const next = { ...snap(), updated: 'v' };
    next.rows = next.rows.map((r) => (r.d === '2026-09-03' ? row(r.d, 9) : r));
    assert.deepEqual([...snapshotFiles(next, stored).keys()], [monthPath('pc', '2026-09'), headerPath('pc')]);
});

const legacy = (host?: string) => JSON.stringify({ ...(host && { host }), updated: 'u', days: {} });
const index = (files: Record<string, string>) => decode(INDEX, indexText(new Map(Object.entries(files))));

test('indexText: new-form machines and old ones, sorted, each listed once', () => {
    assert.deepEqual(index({
        [headerPath('b')]: '', [monthPath('b', '2026-12')]: '', [headerPath('a')]: '',
        [oldHeaderPath('a')]: '', // both forms: only under machines
        [oldHeaderPath('d')]: '', 'machines/d/2026-11.json': '', 'machines/e/2026-11.json': '',
        'c.json': legacy(), 'f.json': legacy('a'), 'g.json': legacy('d'),
        [INDEX]: '',
    }), { machines: ['a', 'b'], old: ['c', 'd'] });
});

test('indexText: 2.0 index, pricing and files that are no machine are left out', () => {
    assert.deepEqual(index({
        'machines/index.json': '[]', 'pricing.json': legacy(), 'broken.json': '{', 'other.json': '{"schema":2,"days":{}}',
        'notes.txt': legacy(), 'sub/x.json': legacy('s'), 'pricing.cc-cost': '',
    }), { machines: [], old: [] });
});

test('indexText: copies of a header or of the index, and 2.0 copies under a sync service\'s names, are not listed; names like them are', () => {
    const own = (m: string) => encode(headerPath(m), {});
    assert.deepEqual(index({
        [headerPath('pc')]: own('pc'), [headerPath('build-conflict-1')]: own('build-conflict-1'), [headerPath('my (1)')]: own('my (1)'),
        "machines/pc (mac's conflicted copy 2026-12-20).cc-cost": own('pc'), "machines/index (mac's conflicted copy 2026-12-20).cc-cost": encode(INDEX, {}),
        [oldHeaderPath('old')]: '', 'machines/old (1).json': '', 'machines/old.sync-conflict-20261220-101010-ABCDEFG.json': '',
        'root.json': legacy('root'), 'root (3).json': legacy('other'),
        // alone, a 2.0 file under such a name is one
        'machines/lone (1).json': '',
    }), { machines: ['build-conflict-1', 'my (1)', 'pc'], old: ['lone (1)', 'old', 'root'] });
});

test('indexText: only valid machine names are listed', () => {
    assert.deepEqual(index({
        'machines/x.tmp.cc-cost': '', 'machines/INDEX.cc-cost': '', 'machines/CON.json': '', 'h.json': legacy('a/b'),
    }), { machines: [], old: [] });
});

test('snapshotFiles: limits at the same time in another order write nothing', () => {
    const s = { ...snap(), limits: [limit('2026-08-01T00:00:00Z'), { ...limit('2026-08-01T00:00:00Z'), type: 'seven_day' }] };
    const first = snapshotFiles(s, new Map());
    assert.deepEqual(snapshotFiles({ ...s, limits: [...s.limits].reverse() }, first), new Map());
});

test('snapshotFiles: the header lists accounts in key order', () => {
    const s = { ...snap(), accounts: { b: { name: 'B' }, a: { name: 'A' } } };
    const first = snapshotFiles(s, new Map());
    const header = decode(headerPath('pc'), first.get(headerPath('pc'))!) as Snapshot;
    assert.deepEqual(Object.keys(header.accounts!), ['a', 'b']);
    assert.deepEqual(snapshotFiles({ ...s, accounts: { a: { name: 'A' }, b: { name: 'B' } } }, first), new Map());
});

test('indexText: a legacy host that is not a string gives way to the file name', () => {
    assert.deepEqual(index({
        'n.json': JSON.stringify({ host: 5, days: {} }), 'o.json': JSON.stringify({ host: { a: 1 }, days: {} }),
    }), { machines: [], old: ['n', 'o'] });
});
