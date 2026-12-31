import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptySnapshot, fromLegacy, isLegacy, join, onePerId, split } from '../../src/core/months.ts';
import { T_LEN, type Row } from '../../src/core/types.ts';

const row = (d: string, calls: number): Row => {
    const t = new Array(T_LEN).fill(0);
    t[5] = calls;
    return { d, p: 'app', s: 's', m: 'claude-opus-5', t };
};

test('legacy snapshots convert, fast rows included', () => {
    const snap = fromLegacy({ host: 'work-pc', days: { '2026-08-10': { 'claude-opus-5': [1, 2, 3, 4, 5, 6], 'claude-opus-5-fast': [0, 0, 0, 0, 1, 1] } } }, 'x');
    assert.equal(snap.schema, 4);
    assert.equal(snap.machine, 'work-pc');
    assert.deepEqual(snap.rows[0]!.t, [1, 2, 3, 4, 5, 6, ...new Array(T_LEN - 6).fill(0)]);
    assert.equal(snap.rows[1]!.m, 'claude-opus-5');
    assert.equal(snap.rows[1]!.f, 1);
});

test('legacy snapshots without host or updated take the given machine and no update time', () => {
    const snap = fromLegacy({ days: {} }, 'pc');
    assert.equal(snap.machine, 'pc');
    assert.equal(snap.updated, '');
});

test('isLegacy only accepts an object with days and no schema', () => {
    assert.equal(isLegacy(null), false);
    assert.equal(isLegacy(1), false);
    assert.equal(isLegacy([]), false);
    assert.equal(isLegacy({ schema: 3 }), false);
    assert.equal(isLegacy({ days: 1 }), false);
    assert.equal(isLegacy({ days: {} }), true);
});

test('months: a snapshot splits into one file per month and joins back whole', () => {
    const snap = {
        ...emptySnapshot('pc', 'UTC'), rows: [row('2026-08-31', 1), row('2026-09-01', 2)],
        sessions: { s: { p: 'app', first: '2026-08-31T23:00:00Z', last: '2026-09-01T01:00:00Z' } },
        limits: [{ ts: '2026-09-01T00:30:00Z', type: 'five_hour', status: 'rejected' }],
        accounts: { a1: { name: 'Personal' } },
    };
    const { header, months } = split(snap);
    assert.equal(header.schema, 4);
    assert.deepEqual(header.months, ['2026-08', '2026-09']);
    assert.equal(header.accounts!.a1!.name, 'Personal');
    assert.equal(months['2026-08']!.rows.length, 1);
    assert.ok('s' in months['2026-08']!.sessions, 'a session goes by its first call');
    assert.equal(months['2026-09']!.limits.length, 1);
    const back = join(header, [months['2026-09']!, months['2026-08']!]);
    assert.equal(back.schema, 4);
    assert.deepEqual(back.rows.map((r) => r.d).sort(), ['2026-08-31', '2026-09-01']);
    assert.deepEqual(back.sessions, snap.sessions);
    assert.equal(back.accounts!.a1!.name, 'Personal');
});

test('months: an empty snapshot splits into no months and joins back empty', () => {
    const snap = emptySnapshot('pc', 'UTC');
    assert.equal(snap.schema, 4);
    const { header, months } = split(snap);
    assert.deepEqual(header.months, []);
    assert.deepEqual(months, {});
    assert.deepEqual(join(header, []), snap);
});

test('months: sessions go by their first call, limits by their time, rows and hours by their day', () => {
    const snap = {
        ...emptySnapshot('pc', 'UTC'), rows: [row('2026-12-01', 1)],
        hourly: [{ d: '2026-12-01', h: 0, m: 'claude-opus-5', t: new Array(T_LEN).fill(0) }],
        sessions: { s: { p: 'app', first: '2026-11-30T23:00:00Z', last: '2026-12-01T01:00:00Z' } },
        limits: [{ ts: '2026-11-30T23:30:00Z', type: 'five_hour', status: 'rejected' }],
    };
    const { months } = split(snap);
    assert.deepEqual(Object.keys(months['2026-11']!.sessions), ['s']);
    assert.equal(months['2026-11']!.limits.length, 1);
    assert.equal(months['2026-11']!.rows.length, 0);
    assert.equal(months['2026-12']!.rows.length, 1);
    assert.equal(months['2026-12']!.hourly.length, 1);
    assert.deepEqual(months['2026-12']!.sessions, {});
});

test('months: the machine id goes into the header and back', () => {
    const { header, months } = split({ ...emptySnapshot('pc', 'UTC'), id: 'm-123', rows: [row('2026-09-01', 1)] });
    assert.equal(header.id, 'm-123');
    assert.equal(join(header, Object.values(months)).id, 'm-123');
});

test('months: whether the folder held pricing.cc-cost goes into the header and back', () => {
    const { header, months } = split({ ...emptySnapshot('pc', 'UTC'), rows: [row('2026-09-01', 1)], pricing: true });
    assert.equal(header.pricing, true);
    assert.equal(join(header, Object.values(months)).pricing, true);
});

test('months: a schema 3 header joins to the same rows as a schema 4 one, a schema 2 snapshot as is', () => {
    const { header, months } = split({ ...emptySnapshot('pc', 'UTC'), rows: [row('2026-08-31', 1), row('2026-09-01', 2)] });
    const parts = Object.values(months);
    assert.deepEqual(join({ ...header, schema: 3 }, parts).rows, join(header, parts).rows);
    const v2 = { ...emptySnapshot('pc', 'UTC'), schema: 2 as const, rows: [row('2026-09-01', 1)] };
    assert.equal(join(v2, []), v2);
});

test('months: a session found in two month files keeps its earliest first, its project, and latest last, in either order', () => {
    const header = split(emptySnapshot('pc', 'UTC')).header;
    const a = { rows: [], hourly: [], limits: [], sessions: { s: { p: 'first', first: '2026-08-31T10:00:00Z', last: '2026-09-01T02:00:00Z' } } };
    const b = { rows: [], hourly: [], limits: [], sessions: { s: { p: 'later', first: '2026-09-01T01:00:00Z', last: '2026-09-02T00:00:00Z' } } };
    const want = { s: { p: 'first', first: '2026-08-31T10:00:00Z', last: '2026-09-02T00:00:00Z' } };
    assert.deepEqual(join(header, [a, b]).sessions, want);
    assert.deepEqual(join(header, [b, a]).sessions, want);
});

test('onePerId: two names with one id count once, the latest updated, then the first by name; sorted by name', () => {
    const snap = (machine: string, updated: string, id?: string) => ({ ...emptySnapshot(machine, 'UTC'), updated, ...(id && { id }) });
    const kept = onePerId([
        snap('b-old', '2026-12-01T00:00:00Z', 'b'), snap('b-new', '2026-12-02T00:00:00Z', 'b'),
        snap('z', '2026-12-01T00:00:00Z', 'c'), snap('a', '2026-12-01T00:00:00Z', 'c'),
        snap('no-id-2', ''), snap('no-id-1', ''),
    ]);
    assert.deepEqual(kept.map((s) => s.machine), ['a', 'b-new', 'no-id-1', 'no-id-2']);
});

test('onePerId: a header without an update date counts as the oldest of its id, named before the other or after it', () => {
    const snap = (machine: string, updated: string | undefined) => ({ ...emptySnapshot(machine, 'UTC'), updated: updated as string, id: 'x' });
    for (const undated of ['a-pc', 'z-pc']) {
        const snaps = [snap(undated, undefined), snap('m-pc', '2026-12-01T00:00:00Z')];
        assert.deepEqual(onePerId(snaps).map((s) => s.machine), ['m-pc'], undated);
        assert.deepEqual(onePerId([...snaps].reverse()).map((s) => s.machine), ['m-pc'], undated);
    }
});
