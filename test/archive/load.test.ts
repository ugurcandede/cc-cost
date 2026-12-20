import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArchiveError, INDEX, encode, headerPath, monthPath, oldHeaderPath, oldMonthPath } from '../../src/archive/files.ts';
import { loadArchive, loadOwn } from '../../src/archive/load.ts';
import { snapshotFiles } from '../../src/archive/merge.ts';
import { syncArchive } from '../../src/archive/sync.ts';
import { emptySnapshot, split } from '../../src/core/months.ts';
import { T_LEN, UNKNOWN, type Row, type Snapshot } from '../../src/core/types.ts';
import { memoryStore } from './memory.ts';

const row = (d: string, calls: number): Row => {
    const t = new Array(T_LEN).fill(0);
    t[5] = calls;
    return { d, p: 'app', s: 's', m: 'claude-opus-5', t };
};
const snapOf = (machine: string, rows: Row[], more: Partial<Snapshot> = {}): Snapshot => ({ ...emptySnapshot(machine, 'UTC'), rows, ...more });
const newForm = (snap: Snapshot) => snapshotFiles(snap, new Map());
// 2.0's form: a schema 3 header beside one .json file per month
function oldForm(snap: Snapshot): Map<string, string> {
    const { header, months } = split(snap);
    const files = new Map(Object.entries(months).map(([m, data]) => [oldMonthPath(snap.machine, m), JSON.stringify(data)]));
    return files.set(oldHeaderPath(snap.machine), JSON.stringify({ ...header, schema: 3 }));
}
// a cc-cost.mjs root file: one model's calls by day
const legacy = (days: Record<string, number>, more: Record<string, unknown> = {}) =>
    JSON.stringify({ ...more, days: Object.fromEntries(Object.entries(days).map(([d, c]) => [d, { 'claude-opus-5': [0, 0, 0, 0, 0, c] }])) });
const filesOf = (...parts: Iterable<[string, string]>[]) => new Map(parts.flatMap((p) => [...p]));
const calls = (s: Snapshot | undefined) => s!.rows.map((r) => `${r.d}:${r.t[5]}`).sort();
const names = (snaps: Snapshot[]) => snaps.map((s) => s.machine);
const kind = (k: string, file: string) => (e: unknown) => e instanceof ArchiveError && e.kind === k && e.file === file;

test('loadArchive: a machine on the new form is filled from its legacy file, and is not old', () => {
    const files = filesOf(
        newForm(snapOf('pc', [row('2026-09-10', 2)])),
        [['pc.json', legacy({ '2026-08-10': 1 }, { host: 'pc' })], ['mac.json', legacy({ '2026-08-10': 1 }, { host: 'mac' })]],
    );
    const a = loadArchive(files);
    assert.deepEqual(names(a.snaps), ['mac', 'pc']);
    assert.deepEqual(calls(a.snaps[1]), ['2026-08-10:1', '2026-09-10:2']);
    assert.deepEqual(a.old, ['mac']);
    assert.deepEqual(a.problems, []);
});

test('loadArchive: a schema 2 file reads whole, a 2.0 schema 3 machine reads its months, a new one its own', () => {
    const files = filesOf(
        [[oldHeaderPath('whole'), JSON.stringify({ ...snapOf('whole', [row('2026-07-01', 3)]), schema: 2 })]],
        oldForm(snapOf('split', [row('2026-08-31', 1), row('2026-09-01', 2)])),
        newForm(snapOf('pc', [row('2026-09-10', 2)])),
    );
    const a = loadArchive(files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]), [
        ['pc', ['2026-09-10:2']], ['split', ['2026-08-31:1', '2026-09-01:2']], ['whole', ['2026-07-01:3']],
    ]);
    assert.deepEqual(a.old, ['split', 'whole']);
    assert.deepEqual(a.problems, []);
});

test('loadArchive: a machine in both forms counts once, from the new form, and is not old', () => {
    const files = filesOf(
        oldForm(snapOf('pc', [row('2026-08-01', 7)])),
        newForm(snapOf('pc', [row('2026-08-01', 7), row('2026-09-10', 2)])),
        [['pc.json', legacy({ '2026-07-01': 1 })]],
    );
    const a = loadArchive(files);
    assert.deepEqual(names(a.snaps), ['pc']);
    assert.deepEqual(calls(a.snaps[0]), ['2026-07-01:1', '2026-08-01:7', '2026-09-10:2']);
    assert.deepEqual(a.old, []);
});

test('loadArchive: a root legacy file is named by its host, else by its file name', () => {
    const files = filesOf([
        ['10.0.0.12.json', legacy({ '2026-08-10': 1 }, { host: 'work-pc' })],
        ['mac.json', legacy({ '2026-08-11': 2 })],
    ]);
    const a = loadArchive(files);
    assert.deepEqual(names(a.snaps), ['mac', 'work-pc']);
    assert.deepEqual(a.old, ['mac', 'work-pc']);
});

test('loadArchive: a host that is not a string is ignored, the file name names the machine', () => {
    for (const host of [5, {}, null]) {
        const a = loadArchive(filesOf([['mac.json', legacy({ '2026-08-11': 2 }, { host })]]));
        assert.deepEqual(names(a.snaps), ['mac'], String(host));
        assert.deepEqual(a.problems, []);
    }
});

test('loadArchive: a legacy host that is no valid machine name is left out', () => {
    const a = loadArchive(filesOf([['x.json', legacy({ '2026-08-11': 2 }, { host: 'a/b' })]]));
    assert.deepEqual(a, { snaps: [], old: [], problems: [] });
});

test('loadArchive: of several root files for one machine, the latest updated wins a day; none sorts last, ties by name; days only one has are added', () => {
    const files = filesOf([
        ['a.json', legacy({ '2026-08-01': 1, '2026-08-09': 1 }, { host: 'pc' })],
        ['b.json', legacy({ '2026-08-01': 2 }, { host: 'pc', updated: '2026-08-02T00:00:00Z' })],
        ['c.json', legacy({ '2026-08-01': 3 }, { host: 'pc', updated: '2026-08-03T00:00:00Z' })],
        ['d.json', legacy({ '2026-08-04': 4 }, { host: 'mac' })],
        ['e.json', legacy({ '2026-08-04': 5 }, { host: 'mac' })],
    ]);
    const a = loadArchive(files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]), [['mac', ['2026-08-04:4']], ['pc', ['2026-08-01:3', '2026-08-09:1']]]);
});

test('loadArchive: a damaged month of another machine leaves that machine out, the others load', () => {
    const files = filesOf(newForm(snapOf('pc', [row('2026-09-10', 2)])), newForm(snapOf('mac', [row('2026-09-10', 1)])));
    files.set(monthPath('mac', '2026-09'), '{"rows":[');
    const a = loadArchive(files);
    assert.deepEqual(names(a.snaps), ['pc']);
    assert.deepEqual(a.problems, [{ file: monthPath('mac', '2026-09'), kind: 'damaged' }]);
});

test('loadArchive: a damaged or mis-shaped header leaves the machine out, a new one\'s leaves its older forms in; a copy of another header is no machine', () => {
    const files = filesOf(
        [[headerPath('a'), 'x']],
        [[headerPath('b'), encode(headerPath('c'), {})]],
        [[headerPath('c'), encode(headerPath('c'), { schema: 4, machine: 'other', timezone: 'UTC', months: [] })]],
        oldForm(snapOf('a', [row('2026-08-01', 1)])),
        [[oldHeaderPath('d'), '{']],
        [[oldHeaderPath('e'), JSON.stringify({ ...snapOf('other', []), schema: 2 })]],
        [[oldHeaderPath('f'), JSON.stringify({ ...split(snapOf('other', [])).header, schema: 3 })]],
        [['d.json', legacy({ '2026-08-01': 1 })]],
    );
    const a = loadArchive(files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]), [['a', ['2026-08-01:1']]]);
    assert.deepEqual(a.old, ['d', 'e', 'f']);
    assert.deepEqual(a.problems.sort((x, y) => x.file.localeCompare(y.file)), [
        { file: headerPath('a'), kind: 'damaged' },
        { file: headerPath('c'), kind: 'shape' },
        { file: oldHeaderPath('d'), kind: 'damaged' },
        { file: oldHeaderPath('e'), kind: 'shape' },
        { file: oldHeaderPath('f'), kind: 'shape' },
    ]);
});

test('loadArchive: a listed month missing is a problem, and the machine loads without it', () => {
    const files = filesOf(
        newForm(snapOf('pc', [row('2026-08-01', 1), row('2026-09-01', 2)])),
        oldForm(snapOf('mac', [row('2026-08-01', 3), row('2026-09-01', 4)])),
    );
    files.delete(monthPath('pc', '2026-08'));
    files.delete(oldMonthPath('mac', '2026-09'));
    const a = loadArchive(files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]), [['mac', ['2026-08-01:3']], ['pc', ['2026-09-01:2']]]);
    assert.deepEqual(a.problems, [
        { file: monthPath('pc', '2026-08'), kind: 'missing' },
        { file: oldMonthPath('mac', '2026-09'), kind: 'missing' },
    ]);
});

test('loadArchive: a root .json that does not parse is a problem of no machine; pricing.json and other files are ignored', () => {
    const files = filesOf([
        ['pc.json', '{"days":'],
        ['pricing.json', '{'],
        ['notes.json', '{"a":1}'],
        ['shape.json', JSON.stringify({ host: 'mac', days: { '2026-08-01': { m: 5 } } })],
        ['nulls.json', JSON.stringify({ days: null })],
        ['pricing.cc-cost', 'x'],
        ['dashboard.html', 'x'],
    ]);
    const a = loadArchive(files);
    assert.deepEqual(a.snaps, []);
    assert.deepEqual(a.old, []);
    assert.deepEqual(a.problems, [{ file: 'pc.json', kind: 'damaged' }, { file: 'shape.json', kind: 'shape' }, { file: 'nulls.json', kind: 'shape' }]);
});

test('loadArchive: machines/index.json and the index are no machines', () => {
    const files = filesOf(newForm(snapOf('pc', [])), [['machines/index.json', '["pc"]'], [INDEX, 'x']]);
    const a = loadArchive(files);
    assert.deepEqual(names(a.snaps), ['pc']);
    assert.deepEqual(a.problems, []);
});

// A copy is known by the path it declares, not by its name (src/core/files.ts's copyOf); doctor names it
const DROPBOX = " (mac's conflicted copy 2026-12-20)";
test('loadArchive: a sync service\'s copies of a header, a month and the index are no data and no problem', () => {
    const pc = newForm(snapOf('pc', [row('2026-09-10', 2)]));
    const files = filesOf(pc, [
        [INDEX, encode(INDEX, { machines: ['pc'], old: [] })],
        [`machines/pc${DROPBOX}.cc-cost`, pc.get(headerPath('pc'))!],
        [`machines/pc/2026-09${DROPBOX}.cc-cost`, pc.get(monthPath('pc', '2026-09'))!],
        [`machines/index${DROPBOX}.cc-cost`, encode(INDEX, { machines: [], old: [] })],
    ]);
    const a = loadArchive(files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]), [['pc', ['2026-09-10:2']]]);
    assert.deepEqual([a.old, a.problems], [[], []]);
});

test('loadArchive and sync: machines named like a sync service\'s copies are machines like any other', async () => {
    const store = memoryStore();
    for (const machine of ['build-conflict-1', 'my (1)', `pc${DROPBOX}`])
        for (const d of ['2026-09-01', '2026-09-02'])
            await syncArchive(store, { machine, id: `id-${machine}`, timezone: 'UTC', safeFrom: '2026-09-01', now: new Date(`${d}T10:00:00Z`), scan: async () => month([row(d, 1)]) });
    const a = loadArchive(store.files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]).sort(), [
        ['build-conflict-1', ['2026-09-01:1', '2026-09-02:1']], ['my (1)', ['2026-09-01:1', '2026-09-02:1']], [`pc${DROPBOX}`, ['2026-09-01:1', '2026-09-02:1']],
    ]);
    assert.deepEqual(a.problems, []);
});

test('loadArchive and loadOwn: 2.0 copies under the exact names sync services give, beside their originals, are left out', () => {
    const files = filesOf(
        oldForm(snapOf('pc', [row('2026-08-01', 1), row('2026-09-01', 2)])),
        [
            ['machines/pc (1).json', JSON.stringify({ ...split(snapOf('pc', [])).header, schema: 3, months: ['2026-10'] })],
            [`machines/pc/2026-08${DROPBOX}.json`, JSON.stringify(month([row('2026-08-01', 99)]))],
            ['machines/pc/2026-09.sync-conflict-20261220-101010-ABCDEFG.json', JSON.stringify(month([row('2026-09-01', 7)]))],
            ['pc.json', legacy({ '2026-07-01': 5 }, { host: 'pc' })],
            ['pc (2).json', legacy({ '2026-06-01': 9 }, { host: 'pc' })],
        ],
    );
    const a = loadArchive(files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]), [['pc', ['2026-07-01:5', '2026-08-01:1', '2026-09-01:2']]]);
    assert.deepEqual([a.old, a.problems], [['pc'], []]);
    assert.deepEqual(loadOwn(files, 'pc').oldFiles, [oldHeaderPath('pc'), oldMonthPath('pc', '2026-08'), oldMonthPath('pc', '2026-09'), 'pc.json']);
});

test('loadArchive: a 2.0 file under a copy\'s name with no original beside it is a live 2.0 file, read and counted', () => {
    const files = filesOf(
        [[oldHeaderPath('my (1)'), JSON.stringify({ ...snapOf('my (1)', [row('2026-08-01', 3)]), schema: 2 })]],
        oldForm(snapOf('pc', [row('2026-08-01', 1)])),
        [['machines/pc/2026-09 (1).json', JSON.stringify(month([row('2026-09-01', 2)]))], ['mjs (2).json', legacy({ '2026-07-01': 4 }, { host: 'mjs' })]],
    );
    const a = loadArchive(files);
    assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]).sort(), [
        ['mjs', ['2026-07-01:4']], ['my (1)', ['2026-08-01:3']], ['pc', ['2026-08-01:1', '2026-09-01:2']],
    ]);
    assert.deepEqual([a.old, a.problems], [['mjs', 'my (1)', 'pc'], []]);
});

test('loadArchive: two names with one id count once, the latest updated, then the first by name', () => {
    const files = filesOf(
        newForm(snapOf('old-name', [row('2026-08-01', 1)], { id: 'x', updated: '2026-12-01T00:00:00Z' })),
        newForm(snapOf('new-name', [row('2026-08-01', 1)], { id: 'x', updated: '2026-12-02T00:00:00Z' })),
        newForm(snapOf('b', [], { id: 'y', updated: '2026-12-01T00:00:00Z' })),
        newForm(snapOf('a', [], { id: 'y', updated: '2026-12-01T00:00:00Z' })),
        newForm(snapOf('none', [])),
        newForm(snapOf('none2', [])),
    );
    assert.deepEqual(names(loadArchive(files).snaps), ['a', 'new-name', 'none', 'none2']);
});

test('loadOwn: nothing stored', () => {
    assert.deepEqual(loadOwn(new Map(), 'pc'), { snap: undefined, old: undefined, oldFiles: [] });
});

test('loadOwn: the new form alone', () => {
    const snap = snapOf('pc', [row('2026-09-10', 2)], { id: 'x' });
    assert.deepEqual(loadOwn(filesOf(newForm(snap), newForm(snapOf('mac', []))), 'pc'), { snap, old: undefined, oldFiles: [] });
});

test('loadOwn: an own damaged month throws with the file; another machine\'s does not matter', () => {
    const files = filesOf(newForm(snapOf('pc', [row('2026-09-10', 2)])), newForm(snapOf('mac', [row('2026-09-10', 1)])));
    files.set(monthPath('mac', '2026-09'), '{');
    assert.deepEqual(calls(loadOwn(files, 'pc').snap), ['2026-09-10:2']);
    assert.throws(() => loadOwn(files, 'mac'), kind('damaged', monthPath('mac', '2026-09')));
});

test('loadOwn: an own damaged or mis-shaped header throws', () => {
    assert.throws(() => loadOwn(filesOf([[headerPath('pc'), 'x']]), 'pc'), kind('damaged', headerPath('pc')));
    assert.throws(() => loadOwn(filesOf([[oldHeaderPath('pc'), '{']]), 'pc'), kind('damaged', oldHeaderPath('pc')));
    assert.throws(() => loadOwn(filesOf([[oldHeaderPath('pc'), '{"schema":3}']]), 'pc'), kind('shape', oldHeaderPath('pc')));
});

test('loadOwn: an own listed month missing throws, in either form', () => {
    const fresh = newForm(snapOf('pc', [row('2026-08-01', 1), row('2026-09-01', 2)]));
    fresh.delete(monthPath('pc', '2026-08'));
    assert.throws(() => loadOwn(fresh, 'pc'), kind('missing', monthPath('pc', '2026-08')));
    const old = oldForm(snapOf('pc', [row('2026-08-01', 1), row('2026-09-01', 2)]));
    old.delete(oldMonthPath('pc', '2026-09'));
    assert.throws(() => loadOwn(old, 'pc'), kind('missing', oldMonthPath('pc', '2026-09')));
});

test('loadOwn: the new form counts, and every own 2.0 file is listed and read', () => {
    const snap = snapOf('pc', [row('2026-09-10', 2)], { id: 'x' });
    const files = filesOf(
        newForm(snap),
        oldForm(snapOf('pc', [row('2026-08-01', 1), row('2026-09-01', 3)])),
        [['pc.json', legacy({ '2026-07-01': 4 })], ['other.json', legacy({ '2026-06-01': 5 }, { host: 'pc' })]],
        [['mac.json', legacy({ '2026-07-01': 6 })], [oldHeaderPath('mac'), '{']],
    );
    const own = loadOwn(files, 'pc');
    assert.deepEqual(own.snap, snap);
    assert.deepEqual(calls(own.old), ['2026-06-01:5', '2026-07-01:4', '2026-08-01:1', '2026-09-01:3']);
    assert.deepEqual(own.oldFiles.sort(), [
        oldHeaderPath('pc'), oldMonthPath('pc', '2026-08'), oldMonthPath('pc', '2026-09'), 'other.json', 'pc.json',
    ].sort());
});

test('loadOwn: of two root files, the newer one\'s days plus the days only the older one has', () => {
    const files = filesOf([
        ['pc.json', legacy({ '2026-08-01': 1, '2026-08-02': 2 }, { updated: '2026-08-02T00:00:00Z' })],
        ['pc (conflicted copy).json', legacy({ '2026-08-02': 9, '2026-08-03': 3 }, { host: 'pc', updated: '2026-08-03T00:00:00Z' })],
    ]);
    const own = loadOwn(files, 'pc');
    assert.deepEqual(calls(own.old), ['2026-08-01:1', '2026-08-02:9', '2026-08-03:3']);
    assert.equal(own.snap, own.old);
    assert.equal(own.old!.updated, '2026-08-03T00:00:00Z');
    assert.equal(own.old!.timezone, UNKNOWN);
    assert.equal('id' in own.old!, false);
    assert.deepEqual(own.oldFiles, ['pc (conflicted copy).json', 'pc.json']);
});

test('loadOwn: a 2.0 header keeps what it says about itself; legacy days only fill its gaps', () => {
    const files = filesOf(
        oldForm(snapOf('pc', [row('2026-08-01', 1)], { id: 'x', updated: '2026-09-01T00:00:00Z', timezone: 'Europe/Istanbul', plan: 'max5' })),
        [['pc.json', legacy({ '2026-08-01': 9, '2026-07-01': 2 }, { updated: '2026-12-01T00:00:00Z' })]],
    );
    const old = loadOwn(files, 'pc').old!;
    assert.deepEqual(calls(old), ['2026-07-01:2', '2026-08-01:1']);
    assert.deepEqual([old.schema, old.updated, old.timezone, old.plan, old.id], [3, '2026-09-01T00:00:00Z', 'Europe/Istanbul', 'max5', 'x']);
});

test('loadOwn: an unlisted 2.0 month is read and listed', () => {
    const files = oldForm(snapOf('pc', [row('2026-08-01', 1)]));
    files.set(oldMonthPath('pc', '2026-09'), JSON.stringify({ rows: [row('2026-09-01', 2)], hourly: [], sessions: {}, limits: [] }));
    const own = loadOwn(files, 'pc');
    assert.deepEqual(calls(own.old), ['2026-08-01:1', '2026-09-01:2']);
    assert.deepEqual(own.oldFiles, [oldHeaderPath('pc'), oldMonthPath('pc', '2026-08'), oldMonthPath('pc', '2026-09')]);
});

test('loadOwn: 2.0 months beside a schema 2 file, or with no header at all, fill its gaps without counting twice', () => {
    const month = JSON.stringify({ rows: [row('2026-08-01', 1), row('2026-09-01', 2)], hourly: [], sessions: {}, limits: [] });
    const whole = { ...snapOf('pc', [row('2026-08-01', 1)]), schema: 2, updated: '2026-08-02T00:00:00Z' };
    const own = loadOwn(filesOf([[oldHeaderPath('pc'), JSON.stringify(whole)], [oldMonthPath('pc', '2026-08'), month]]), 'pc');
    assert.deepEqual(calls(own.old), ['2026-08-01:1', '2026-09-01:2']);
    assert.deepEqual([own.old!.schema, own.old!.updated, own.old!.timezone], [2, '2026-08-02T00:00:00Z', 'UTC']);

    const bare = loadOwn(filesOf([[oldMonthPath('pc', '2026-08'), month], ['pc.json', legacy({ '2026-07-01': 3 })]]), 'pc');
    assert.deepEqual(calls(bare.old), ['2026-07-01:3', '2026-08-01:1', '2026-09-01:2']);
    assert.deepEqual(bare.oldFiles, [oldMonthPath('pc', '2026-08'), 'pc.json']);
});

test('loadOwn: an own 2.0 month or root file truncated or mis-shaped throws; another root file does not matter', () => {
    const files = oldForm(snapOf('pc', [row('2026-08-01', 1)]));
    files.set(oldMonthPath('pc', '2026-08'), '{"rows":[');
    assert.throws(() => loadOwn(files, 'pc'), kind('damaged', oldMonthPath('pc', '2026-08')));
    assert.throws(() => loadOwn(filesOf([['pc.json', '{"days":']]), 'pc'), kind('damaged', 'pc.json'));
    assert.throws(() => loadOwn(filesOf([['pc.json', '{"days":[1]}']]), 'pc'), kind('shape', 'pc.json'));
    assert.deepEqual(loadOwn(filesOf([['mac.json', '{"days":']]), 'pc'), { snap: undefined, old: undefined, oldFiles: [] });
});

test('loadOwn: a root file named for this machine whose host is another is not its own', () => {
    const own = loadOwn(filesOf([['pc.json', legacy({ '2026-08-01': 1 }, { host: 'mac' })]]), 'pc');
    assert.deepEqual(own, { snap: undefined, old: undefined, oldFiles: [] });
});

test('loadOwn: a mis-shaped root file whose host or name is this machine throws', () => {
    assert.throws(() => loadOwn(filesOf([['weird.json', JSON.stringify({ host: 'pc', days: null })]]), 'pc'), kind('shape', 'weird.json'));
    assert.throws(() => loadOwn(filesOf([['pc.json', JSON.stringify({ host: 5, days: null })]]), 'pc'), kind('shape', 'pc.json'));
    assert.deepEqual(loadOwn(filesOf([['pc.json', JSON.stringify({ host: 'mac', days: null })]]), 'pc').oldFiles, []);
});

test('loadOwn: a day the 2.0 header has is taken whole from it; a root file\'s other rows of that day are superseded', () => {
    const files = filesOf(
        oldForm(snapOf('pc', [row('2026-01-05', 1)])),
        [['pc.json', JSON.stringify({ days: { '2026-01-05': { 'claude-opus-5': [0, 0, 0, 0, 0, 9], 'claude-sonnet-5': [0, 0, 0, 0, 0, 2] } } })]],
    );
    assert.deepEqual(loadOwn(files, 'pc').old!.rows, [row('2026-01-05', 1)]);
});

test('loadArchive: an error that is not the archive\'s is not turned into a problem', () => {
    class Bug extends Map<string, string> {
        override get(key: string) {
            if (key === headerPath('pc')) throw new TypeError('bug');
            return super.get(key);
        }
    }
    assert.throws(() => loadArchive(new Bug(newForm(snapOf('pc', [])))), TypeError);
});

const sorted = <T>(list: T[]) => list.map((v) => JSON.stringify(v)).sort();
const bySession = (snap: Snapshot) => snap.rows.map((r) => `${r.d}:${r.s}:${r.t[5]}`).sort();
const sRow = (d: string, calls: number, s: string): Row => ({ ...row(d, calls), s });
const month = (rows: Row[]) => ({ rows, hourly: [], sessions: {}, limits: [] });

test('loadArchive: a machine reads as sync writes it, whatever forms it is on', async () => {
    const cases: [string, Map<string, string>, string[]][] = [
        ['the new form and a 2.0 file with a session it lacks', filesOf(
            newForm(snapOf('pc', [sRow('2026-08-01', 1, 's1')])),
            oldForm(snapOf('pc', [sRow('2026-08-01', 99, 's1'), sRow('2026-08-01', 5, 's2')])),
        ), ['2026-08-01:s1:1', '2026-08-01:s2:5']],
        ['a schema 2 file and a root file', filesOf(
            [[oldHeaderPath('pc'), JSON.stringify({ ...snapOf('pc', [row('2026-08-01', 1)]), schema: 2 })]],
            [['pc.json', legacy({ '2026-07-01': 3, '2026-08-01': 9 })]],
        ), [`2026-07-01:${UNKNOWN}:3`, '2026-08-01:s:1']],
        ['a schema 3 header and a month it does not list', filesOf(
            oldForm(snapOf('pc', [row('2026-08-01', 1)])),
            [[oldMonthPath('pc', '2026-09'), JSON.stringify(month([row('2026-09-01', 2)]))]],
        ), ['2026-08-01:s:1', '2026-09-01:s:2']],
        ['new months written before their header, beside 2.0 files', filesOf(
            oldForm(snapOf('pc', [row('2026-08-01', 1)])),
            [[monthPath('pc', '2026-09'), encode(monthPath('pc', '2026-09'), month([row('2026-09-02', 2)]))]],
        ), ['2026-08-01:s:1', '2026-09-02:s:2']],
    ];
    for (const [name, files, rows] of cases) {
        const read = loadArchive(files).snaps.find((s) => s.machine === 'pc')!;
        assert.deepEqual(bySession(read), rows, name);
        const out = await syncArchive(memoryStore(new Map(files)), {
            machine: 'pc', id: 'id-1', timezone: 'UTC', safeFrom: '2026-09-01', now: new Date('2026-09-15T10:00:00Z'),
            scan: async () => month([]),
        });
        assert.deepEqual(sorted(out.snap.rows), sorted(read.rows), name);
        assert.deepEqual(sorted(out.snap.hourly), sorted(read.hourly), name);
        assert.deepEqual(out.snap.sessions, read.sessions, name);
        assert.deepEqual(sorted(out.snap.limits), sorted(read.limits), name);
    }
});

test('loadArchive: a new form that fails to load leaves the machine\'s 2.0 files in; its problem is reported', () => {
    const bad: [string, string, string][] = [
        [headerPath('pc'), 'x', 'damaged'],
        [headerPath('pc'), encode(headerPath('pc'), { schema: 4, machine: 'other', timezone: 'UTC', months: [] }), 'shape'],
        [monthPath('pc', '2026-09'), '{', 'damaged'],
    ];
    for (const [file, text, k] of bad) {
        const files = filesOf(newForm(snapOf('pc', [row('2026-09-10', 2)])), oldForm(snapOf('pc', [row('2026-08-01', 1)])), [[file, text]]);
        const a = loadArchive(files);
        assert.deepEqual(a.snaps.map((s) => [s.machine, calls(s)]), [['pc', ['2026-08-01:1']]], file);
        assert.deepEqual(a.problems, [{ file, kind: k }], file);
        assert.deepEqual(a.old, []);
    }
});

test('loadArchive: a damaged older form of a machine leaves it out, as sync refuses it', () => {
    const files = filesOf(newForm(snapOf('pc', [row('2026-09-10', 2)])), [['pc.json', '{"days":']], newForm(snapOf('mac', [row('2026-09-10', 1)])));
    const a = loadArchive(files);
    assert.deepEqual(names(a.snaps), ['mac']);
    assert.deepEqual(a.problems, [{ file: 'pc.json', kind: 'damaged' }]);
    assert.throws(() => loadOwn(files, 'pc'), kind('damaged', 'pc.json'));
});

test('loadOwn: new-form months the header does not list fill it; with no header, the 2.0 header says what the machine is', () => {
    const extra = [[monthPath('pc', '2026-09'), encode(monthPath('pc', '2026-09'), month([row('2026-09-02', 2)]))]] as [string, string][];
    const fresh = loadOwn(filesOf(newForm(snapOf('pc', [row('2026-08-01', 1)], { id: 'x' })), extra), 'pc');
    assert.deepEqual(calls(fresh.snap), ['2026-08-01:1', '2026-09-02:2']);
    assert.equal(fresh.snap!.id, 'x');
    assert.deepEqual([fresh.old, fresh.oldFiles], [undefined, []]);

    const old = loadOwn(filesOf(oldForm(snapOf('pc', [row('2026-08-01', 1)], { id: 'x', timezone: 'Europe/Istanbul', updated: '2026-08-02T00:00:00Z' })), extra), 'pc');
    assert.deepEqual(calls(old.snap), ['2026-08-01:1', '2026-09-02:2']);
    assert.deepEqual([old.snap!.id, old.snap!.timezone, old.snap!.updated], ['x', 'Europe/Istanbul', '2026-08-02T00:00:00Z']);
    assert.deepEqual(calls(old.old), ['2026-08-01:1']);
    assert.deepEqual(old.oldFiles, [oldHeaderPath('pc'), oldMonthPath('pc', '2026-08')]);

    const alone = loadOwn(new Map(extra), 'pc');
    assert.deepEqual(calls(alone.snap), ['2026-09-02:2']);
    assert.deepEqual([alone.snap!.timezone, alone.old, alone.oldFiles], [UNKNOWN, undefined, []]);
});
