import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
    ArchiveError, INDEX, OLD_PRICING, OVERRIDES, decode, encode, headerPath, monthPath, oldHeaderPath, oldMonthPath, type Index,
} from '../../src/archive/files.ts';
import { loadArchive } from '../../src/archive/load.ts';
import { snapshotFiles, type Scanned } from '../../src/archive/merge.ts';
import { syncArchive, type SyncInput } from '../../src/archive/sync.ts';
import { emptySnapshot, split } from '../../src/core/months.ts';
import { T_LEN, type Header, type MonthFile, type Row, type Snapshot } from '../../src/core/types.ts';
import { folderStore } from '../../src/store/folder.ts';
import { loadAll } from '../v2/snapshot.ts';
import { tempDir } from '../tmp.ts';
import { memoryStore } from './memory.ts';

const row = (d: string, calls: number, s = 's'): Row => {
    const t = new Array(T_LEN).fill(0);
    t[5] = calls;
    return { d, p: 'app', s, m: 'claude-opus-5', t };
};
const scanOf = (rows: Row[], more: Partial<Scanned> = {}): Scanned => ({ rows, hourly: [], sessions: {}, limits: [], ...more });
const EMPTY = scanOf([]);
const snapOf = (machine: string, rows: Row[], more: Partial<Snapshot> = {}): Snapshot => ({ ...emptySnapshot(machine, 'UTC'), rows, ...more });
const input = (machine: string, scan: Scanned, more: Partial<SyncInput> = {}): SyncInput => ({
    machine, id: 'id-1', timezone: 'UTC', safeFrom: '2026-09-01', now: new Date('2026-09-15T10:00:00Z'), scan: async () => scan, ...more,
});

// 2.0's forms
function oldForm(snap: Snapshot): Map<string, string> {
    const { header, months } = split(snap);
    const files = new Map(Object.entries(months).map(([m, data]) => [oldMonthPath(snap.machine, m), JSON.stringify(data)]));
    return files.set(oldHeaderPath(snap.machine), JSON.stringify({ ...header, schema: 3 }));
}
const wholeForm = (snap: Snapshot) => new Map([[oldHeaderPath(snap.machine), JSON.stringify({ ...snap, schema: 2 })]]);
const legacy = (host: string, days: Record<string, number>) => new Map([[`${host}.json`, JSON.stringify({
    host, updated: '2026-08-20T00:00:00Z', days: Object.fromEntries(Object.entries(days).map(([d, c]) => [d, { 'claude-opus-5': [1, 2, 3, 4, 5, c] }])),
})]]);
const filesOf = (...parts: Map<string, string>[]) => new Map(parts.flatMap((p) => [...p]));

function folder(files: Map<string, string>): string {
    const dir = tempDir();
    for (const [p, text] of files) {
        fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
        fs.writeFileSync(path.join(dir, p), text);
    }
    return dir;
}
const contents = (dir: string) => folderStore(dir).read('all');

const sorted = <T>(list: T[]) => list.map((v) => JSON.stringify(v)).sort();
const same = (a: Snapshot, b: Pick<Snapshot, 'rows' | 'hourly' | 'sessions' | 'limits'>) => {
    assert.deepEqual(sorted(a.rows), sorted(b.rows));
    assert.deepEqual(sorted(a.hourly), sorted(b.hourly));
    assert.deepEqual(a.sessions, b.sessions);
    assert.deepEqual(sorted(a.limits), sorted(b.limits));
};
const calls = (s: Pick<Snapshot, 'rows'>) => s.rows.map((r) => `${r.d}:${r.t[5]}`).sort();
const index = (files: Map<string, string>) => decode(INDEX, files.get(INDEX)!) as Index;
const kind = (k: ArchiveError['kind'], where: { file?: string; machine?: string }) => (e: unknown) =>
    e instanceof ArchiveError && e.kind === k && e.file === where.file && e.machine === where.machine;

// The 2.0 data a migration test starts from: rows in two months, hours, a session and a limit event
const rich = (machine: string) => snapOf(machine, [row('2026-07-30', 2), row('2026-08-02', 3)], {
    hourly: [{ d: '2026-08-02', h: 4, m: 'claude-opus-5', t: [0, 0, 0, 0, 0, 3] }],
    sessions: { s: { p: 'app', first: '2026-07-30T01:00:00Z', last: '2026-08-02T05:00:00Z' } },
    limits: [{ ts: '2026-08-02T05:00:00Z', type: 'five_hour', status: 'rejected', resetsAt: 1 }],
    updated: '2026-08-20T00:00:00Z',
});

test('syncArchive: a first run writes the months, the header with schema 4 and id, then the index', async () => {
    const dir = tempDir();
    const out = await syncArchive(folderStore(dir), input('pc', scanOf([row('2026-08-10', 1), row('2026-09-10', 2)])));
    const files = await contents(dir);
    assert.deepEqual(out.written, [monthPath('pc', '2026-08'), monthPath('pc', '2026-09'), headerPath('pc'), INDEX]);
    assert.deepEqual([...files.keys()].sort(), [...out.written].sort());
    assert.deepEqual(out.removed, []);
    const header = decode(headerPath('pc'), files.get(headerPath('pc'))!) as Header;
    assert.equal(header.schema, 4);
    assert.equal(header.id, 'id-1');
    assert.deepEqual(header.months, ['2026-08', '2026-09']);
    assert.deepEqual(index(files), { machines: ['pc'], old: [] });
    assert.deepEqual(calls(out.snap), ['2026-08-10:1', '2026-09-10:2']);
});

test('syncArchive: a second run with the same scan writes only the header', async () => {
    const dir = tempDir();
    const scan = scanOf([row('2026-08-10', 1), row('2026-09-10', 2)]);
    await syncArchive(folderStore(dir), input('pc', scan));
    const seen: (Snapshot | undefined)[] = [];
    const out = await syncArchive(folderStore(dir), input('pc', scan, {
        now: new Date('2026-09-16T10:00:00Z'),
        scan: async (own) => (seen.push(own), scan),
    }));
    assert.deepEqual(out.written, [headerPath('pc')]);
    assert.equal(seen.length, 1);
    assert.deepEqual(calls(seen[0]!), ['2026-08-10:1', '2026-09-10:2']);
    assert.equal(out.snap.updated, '2026-09-16T10:00:00.000Z');
});

// The 2.0 reader is the oracle: with an empty scan, the new form holds what 2.0 read from the same folder
const forms: [string, (s: Snapshot) => Map<string, string>, Snapshot][] = [
    ['schema 3 header with months', oldForm, rich('pc')],
    ['schema 2 whole file', wholeForm, rich('pc')],
    ['cc-cost.mjs root file', (s) => legacy(s.machine, { '2026-07-30': 2, '2026-08-02': 3 }), rich('pc')],
];
for (const [name, form, snap] of forms) {
    test(`syncArchive: migrates a ${name}, as 2.0 read it, and removes it`, async () => {
        const other = filesOf(oldForm(rich('mac')), legacy('old-pc', { '2026-06-01': 1 }));
        const dir = folder(filesOf(form(snap), other, new Map([[OLD_PRICING, '{"models":{}}']])));
        const oracle = loadAll(dir).find((s) => s.machine === 'pc')!;
        assert.ok(oracle.rows.length);

        const out = await syncArchive(folderStore(dir), input('pc', EMPTY));
        same(out.snap, oracle);
        const files = await contents(dir);
        const header = decode(headerPath('pc'), files.get(headerPath('pc'))!) as Header;
        const months = header.months.map((m) => decode(monthPath('pc', m), files.get(monthPath('pc', m))!) as MonthFile);
        same(out.snap, { rows: months.flatMap((m) => m.rows), hourly: months.flatMap((m) => m.hourly), sessions: out.snap.sessions, limits: months.flatMap((m) => m.limits) });

        assert.deepEqual(out.removed.sort(), [...form(snap).keys()].sort());
        for (const f of form(snap).keys()) assert.equal(files.has(f), false, f);
        assert.equal(fs.existsSync(path.join(dir, 'machines', 'pc')), true); // the new months are there
        for (const [f, text] of other) assert.equal(files.get(f), text, f);
        assert.equal(files.get(OLD_PRICING), '{"models":{}}');
        assert.deepEqual(index(files), { machines: ['pc'], old: ['mac', 'old-pc'] });
        // A copy of each old file, by its own path, in backup/ under the run's date; never read as data
        assert.deepEqual(await folderStore(dir).read('backup'), new Map([...form(snap)].map(([f, text]) => [`backup/2026-09-15/${f}`, text])));
        const archive = loadArchive(files);
        assert.deepEqual(archive.snaps.map((x) => x.machine), ['mac', 'old-pc', 'pc']);
        assert.deepEqual(archive.problems, []);
    });
}

test('syncArchive: a conversion stopped before the header, run again, counts each row once and removes the old files', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    store.stopAt = headerPath('pc');
    await assert.rejects(syncArchive(store, input('pc', EMPTY)), /stopped/);
    assert.ok(store.files.has(monthPath('pc', '2026-08')));
    assert.equal(store.files.has(headerPath('pc')), false);

    store.stopAt = undefined;
    const out = await syncArchive(store, input('pc', EMPTY));
    same(out.snap, rich('pc'));
    assert.deepEqual(out.written, [headerPath('pc'), INDEX]); // the months were already right
    for (const f of old.keys()) assert.equal(store.files.has(f), false, f);
});

test('syncArchive: a conversion stopped after the header, run again, counts each row once and removes the old files', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    store.stopAt = INDEX;
    await assert.rejects(syncArchive(store, input('pc', EMPTY)), /stopped/);
    assert.ok(store.files.has(headerPath('pc')));

    store.stopAt = undefined;
    const out = await syncArchive(store, input('pc', EMPTY, { now: new Date('2026-09-16T10:00:00Z') }));
    same(out.snap, rich('pc'));
    assert.deepEqual(out.removed.sort(), [...old.keys()].sort());
    for (const f of old.keys()) assert.equal(store.files.has(f), false, f);
    assert.deepEqual(index(store.files), { machines: ['pc'], old: [] });
});

test('syncArchive: a file read back with other text throws readback and removes nothing', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    const bad = monthPath('pc', '2026-08');
    store.corrupt = (p, text) => (p === bad ? text.slice(0, -1) : text);
    await assert.rejects(syncArchive(store, input('pc', EMPTY)), kind('readback', { file: bad }));
    for (const [f, text] of old) assert.equal(store.files.get(f), text, f);
});

test('syncArchive: a read-back that fails removes nothing', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    store.failRead = 2;
    await assert.rejects(syncArchive(store, input('pc', EMPTY)), /read failed/);
    for (const [f, text] of old) assert.equal(store.files.get(f), text, f);
});

test('syncArchive: a 2.0 save after the conversion: days the new form lacks are added, then the old files go', async () => {
    const converted = snapshotFiles({ ...snapOf('pc', [row('2026-08-01', 1)]), id: 'id-1' }, new Map());
    // 2.0 ran again: its own scan of 08-01, a day it alone saw, and a month left unlisted by an interrupted save
    const old = oldForm(snapOf('pc', [row('2026-08-01', 99), row('2026-08-02', 3)]));
    old.set(oldMonthPath('pc', '2026-06'), JSON.stringify({ rows: [row('2026-06-05', 4)], hourly: [], sessions: {}, limits: [] }));
    const dir = folder(filesOf(converted, old));
    const seen: (Snapshot | undefined)[] = [];
    const out = await syncArchive(folderStore(dir), input('pc', EMPTY, { scan: async (own) => (seen.push(own), EMPTY) }));

    assert.deepEqual(calls(seen[0]!), ['2026-06-05:4', '2026-08-01:1', '2026-08-02:3']);
    assert.deepEqual(calls(out.snap), ['2026-06-05:4', '2026-08-01:1', '2026-08-02:3']);
    assert.equal('accounts' in out.snap, false);
    const files = await contents(dir);
    const month = decode(monthPath('pc', '2026-08'), files.get(monthPath('pc', '2026-08'))!) as MonthFile;
    assert.deepEqual(calls(month), ['2026-08-01:1', '2026-08-02:3']);
    assert.ok(files.has(monthPath('pc', '2026-06')));
    for (const f of old.keys()) assert.equal(files.has(f), false, f);
});

const unchanged = async (dir: string, run: () => Promise<unknown>, check: (e: unknown) => boolean) => {
    const before = await contents(dir);
    await assert.rejects(run(), check);
    assert.deepEqual(await contents(dir), before);
};

test('syncArchive: an own 2.0 month truncated throws damaged; nothing is written or removed', async () => {
    const old = oldForm(rich('pc'));
    const bad = oldMonthPath('pc', '2026-08');
    old.set(bad, old.get(bad)!.slice(0, 20));
    const dir = folder(old);
    await unchanged(dir, () => syncArchive(folderStore(dir), input('pc', scanOf([row('2026-09-10', 1)]))), kind('damaged', { file: bad }));
});

test('syncArchive: an own listed month missing throws, on either form; nothing is written or removed', async () => {
    const newForm = snapshotFiles({ ...rich('pc'), id: 'id-1' }, new Map());
    newForm.delete(monthPath('pc', '2026-07'));
    const old = oldForm(rich('pc'));
    old.delete(oldMonthPath('pc', '2026-07'));
    for (const [files, file] of [[newForm, monthPath('pc', '2026-07')], [old, oldMonthPath('pc', '2026-07')]] as const) {
        const dir = folder(files);
        await unchanged(dir, () => syncArchive(folderStore(dir), input('pc', scanOf([row('2026-09-10', 1)]))), kind('missing', { file }));
    }
});

test('syncArchive: a header with another id throws before the scan; nothing is written', async () => {
    const dir = folder(snapshotFiles({ ...snapOf('pc', [row('2026-08-01', 1)]), id: 'other' }, new Map()));
    let scanned = false;
    await unchanged(dir, () => syncArchive(folderStore(dir), input('pc', EMPTY, { scan: async () => ((scanned = true), EMPTY) })), kind('id', { machine: 'pc' }));
    assert.equal(scanned, false);
});

const OVR = { 'claude-opus-5': [1, 2, 3, 4, 5] };
const overrides = (files: Map<string, string>) => decode(OVERRIDES, files.get(OVERRIDES)!);

test('syncArchive: the overrides of pricing.json are written once, at the conversion, to pricing.cc-cost; pricing.json stays', async () => {
    const pricing = JSON.stringify({ models: { x: [1] }, overrides: OVR });
    const dir = folder(filesOf(oldForm(rich('pc')), new Map([[OLD_PRICING, pricing]])));
    const out = await syncArchive(folderStore(dir), input('pc', EMPTY, { configOverrides: { y: [9] } }));
    assert.ok(out.written.includes(OVERRIDES));
    const files = await contents(dir);
    assert.deepEqual(overrides(files), { overrides: OVR });
    assert.equal(files.get(OLD_PRICING), pricing);
    const again = await syncArchive(folderStore(dir), input('pc', EMPTY, { now: new Date('2026-09-16T10:00:00Z') }));
    assert.equal(again.written.includes(OVERRIDES), false);
});

test('syncArchive: without overrides in pricing.json, the config\'s are written', async () => {
    for (const pricing of [undefined, 'not json', 'null', '{"models":{}}', '{"overrides":{}}', '{"overrides":[1]}']) {
        const dir = folder(filesOf(oldForm(rich('pc')), new Map(pricing === undefined ? [] : [[OLD_PRICING, pricing]])));
        await syncArchive(folderStore(dir), input('pc', EMPTY, { configOverrides: OVR }));
        assert.deepEqual(overrides(await contents(dir)), { overrides: OVR }, pricing);
    }
});

test('syncArchive: no overrides anywhere writes no pricing.cc-cost', async () => {
    for (const configOverrides of [undefined, {}]) {
        const dir = folder(oldForm(rich('pc')));
        const out = await syncArchive(folderStore(dir), input('pc', EMPTY, { configOverrides }));
        assert.equal(out.written.includes(OVERRIDES), false);
    }
});

test('syncArchive: a pricing.cc-cost already there is not touched', async () => {
    const text = encode(OVERRIDES, { overrides: { z: [7] } });
    const dir = folder(filesOf(oldForm(rich('pc')), new Map([[OVERRIDES, text], [OLD_PRICING, JSON.stringify({ overrides: OVR })]])));
    const out = await syncArchive(folderStore(dir), input('pc', EMPTY, { configOverrides: OVR }));
    assert.equal(out.written.includes(OVERRIDES), false);
    assert.equal((await contents(dir)).get(OVERRIDES), text);
});

test('syncArchive: pricing.cc-cost is written only at a conversion: not for a new machine, nor again once deleted', async () => {
    const pricing = new Map([[OLD_PRICING, JSON.stringify({ overrides: OVR })]]);
    const converted = snapshotFiles({ ...snapOf('pc', [row('2026-08-01', 1)]), id: 'id-1' }, new Map());
    for (const files of [pricing, filesOf(converted, pricing)]) {
        const dir = folder(files);
        const out = await syncArchive(folderStore(dir), input('pc', EMPTY, { configOverrides: OVR }));
        assert.equal(out.written.includes(OVERRIDES), false);
        assert.equal((await contents(dir)).has(OVERRIDES), false);
    }
});

test('syncArchive: the header says whether pricing.cc-cost is there once this run is done: in the store, written now or carried after', async () => {
    const pricingOf = (files: Map<string, string>) => (decode(headerPath('pc'), files.get(headerPath('pc'))!) as Header).pricing;
    const own = new Map([[OVERRIDES, encode(OVERRIDES, { overrides: OVR })]]);
    const cases: [string, Map<string, string>, Partial<SyncInput>, boolean][] = [
        ['none', new Map(), {}, false],
        ['in the store', own, {}, true],
        ['written at the conversion', oldForm(rich('pc')), { configOverrides: OVR }, true],
        ['carried after the sync', new Map(), { carriesOverrides: true }, true],
    ];
    for (const [name, files, more, expected] of cases) {
        const dir = folder(files);
        const out = await syncArchive(folderStore(dir), input('pc', EMPTY, more));
        assert.equal(out.snap.pricing, expected, name);
        assert.equal(pricingOf(await contents(dir)), expected, name);
    }
});

test('syncArchive: names that need escaping migrate and sync end to end', async () => {
    for (const name of ['Uğur\'s Mac #1 %20', 'ü', 'a\'b', 'a&b #%']) {
        const old = oldForm(rich(name));
        const dir = folder(old);
        const out = await syncArchive(folderStore(dir), input(name, scanOf([row('2026-09-10', 1)])));
        const files = await contents(dir);
        const header = decode(headerPath(name), files.get(headerPath(name))!) as Header;
        assert.equal(header.machine, name);
        assert.deepEqual(header.months, ['2026-07', '2026-08', '2026-09']);
        assert.deepEqual(index(files), { machines: [name], old: [] });
        for (const f of old.keys()) assert.equal(files.has(f), false, f);
        assert.deepEqual(calls(out.snap), ['2026-07-30:2', '2026-08-02:3', '2026-09-10:1']);
        const again = await syncArchive(folderStore(dir), input(name, scanOf([row('2026-09-10', 1)]), { now: new Date('2026-09-16T10:00:00Z') }));
        assert.deepEqual(again.written, [headerPath(name)], name);
    }
});

test('syncArchive: writes months, then the header, then pricing.cc-cost, then the index, then the backups, before removing', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    const out = await syncArchive(store, input('pc', scanOf([row('2026-09-10', 1)]), { configOverrides: OVR }));
    assert.deepEqual(out.removed.toSorted(), [...old.keys()].sort());
    const backups = out.removed.map((f) => `backup/2026-09-15/${f}`);
    assert.deepEqual(store.log, [
        monthPath('pc', '2026-07'), monthPath('pc', '2026-08'), monthPath('pc', '2026-09'), headerPath('pc'), OVERRIDES, INDEX, ...backups,
    ]);
    assert.deepEqual(out.written, store.log.slice(0, -backups.length));
    assert.deepEqual([...store.files.keys()].sort(), [...store.log].sort());
});

const backupOf = (old: Map<string, string>, folder: string) => new Map([...old].map(([f, text]) => [`backup/${folder}/${f}`, text]));

test('syncArchive: the backup folder is named by the run\'s date in the machine\'s time zone', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    await syncArchive(store, input('pc', EMPTY, { timezone: 'Europe/Istanbul', now: new Date('2026-09-15T22:00:00Z') }));
    assert.deepEqual(await store.read('backup'), backupOf(old, '2026-09-16'));
});

test('syncArchive: a second conversion the same day with other old text backs up to <date>-2, then -3; earlier backups are kept', async () => {
    const store = memoryStore(new Map(oldForm(rich('pc'))));
    const first = new Map(store.files);
    await syncArchive(store, input('pc', EMPTY));
    // 2.0 ran again and saved its files anew, twice in a day, each followed by a 3.0 sync
    const again = (n: number) => oldForm(snapOf('pc', [row('2026-08-02', 3), row('2026-09-01', n)]));
    for (const n of [5, 6]) {
        for (const [f, text] of again(n)) store.files.set(f, text);
        await syncArchive(store, input('pc', EMPTY));
        for (const f of again(n).keys()) assert.equal(store.files.has(f), false, f);
    }
    assert.deepEqual(await store.read('backup'), new Map([
        ...backupOf(first, '2026-09-15'), ...backupOf(again(5), '2026-09-15-2'), ...backupOf(again(6), '2026-09-15-3'),
    ]));
});

test('syncArchive: a backup already there with the same text is left as it is (a conversion stopped before removing)', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(filesOf(old, backupOf(old, '2026-09-15')));
    const out = await syncArchive(store, input('pc', EMPTY));
    assert.equal(store.log.some((p) => p.startsWith('backup/')), false);
    assert.deepEqual(out.removed.sort(), [...old.keys()].sort());
    assert.deepEqual(await store.read('backup'), backupOf(old, '2026-09-15'));
});

test('syncArchive: a backup write that fails throws and removes nothing', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    store.stopAt = `backup/2026-09-15/${oldHeaderPath('pc')}`;
    await assert.rejects(syncArchive(store, input('pc', EMPTY)), /stopped/);
    for (const [f, text] of old) assert.equal(store.files.get(f), text, f);
});

test('syncArchive: a backup read back with other text throws readback and removes nothing', async () => {
    const old = oldForm(rich('pc'));
    const store = memoryStore(new Map(old));
    const bad = `backup/2026-09-15/${oldMonthPath('pc', '2026-08')}`;
    store.corrupt = (p, text) => (p === bad ? text.slice(0, -1) : text);
    await assert.rejects(syncArchive(store, input('pc', EMPTY)), kind('readback', { file: bad }));
    for (const [f, text] of old) assert.equal(store.files.get(f), text, f);
});

test('syncArchive: a backup read that fails removes nothing', async () => {
    for (const failRead of [3, 4]) {
        const old = oldForm(rich('pc'));
        const store = memoryStore(new Map(old));
        store.failRead = failRead;
        await assert.rejects(syncArchive(store, input('pc', EMPTY)), /read failed/);
        for (const [f, text] of old) assert.equal(store.files.get(f), text, f);
    }
});

test('syncArchive: an old file a 2.0 copy changed or added during the conversion throws readback and removes nothing; the next run converts it', async () => {
    const month = (rows: Row[]) => JSON.stringify({ rows, hourly: [], sessions: {}, limits: [] });
    const changes: [string, string][] = [
        [oldMonthPath('pc', '2026-08'), month([row('2026-08-02', 3), row('2026-08-03', 7)])],
        [oldMonthPath('pc', '2026-06'), month([row('2026-06-05', 4)])],
    ];
    for (const [file, text] of changes) {
        const old = oldForm(rich('pc'));
        const store = memoryStore(new Map(old));
        // 2.0 saves while the copies are written
        const write = store.write;
        store.write = async (out) => {
            await write(out);
            if ([...out.keys()].some((f) => f.startsWith('backup/'))) store.files.set(file, text);
        };
        await assert.rejects(syncArchive(store, input('pc', EMPTY)), kind('readback', { file }));
        for (const f of old.keys()) assert.ok(store.files.has(f), f);
        assert.equal(store.files.get(file), text);

        store.write = write;
        const out = await syncArchive(store, input('pc', EMPTY));
        assert.ok(calls(out.snap).includes(file.includes('2026-08') ? '2026-08-03:7' : '2026-06-05:4'), file);
        for (const f of [...old.keys(), file]) assert.equal(store.files.has(f), false, f);
    }
});

test('syncArchive: accounts only the old form names survive the conversion; the new form wins per id', async () => {
    const converted = snapshotFiles({ ...snapOf('pc', [row('2026-08-01', 1)], { accounts: { a2: { name: 'New' } } }), id: 'id-1' }, new Map());
    const old = oldForm(snapOf('pc', [{ ...row('2026-08-02', 3), ac: 'a1' }], { accounts: { a1: { name: 'Work', plan: 'max5' }, a2: { name: 'Old' } } }));
    const dir = folder(filesOf(converted, old));
    await syncArchive(folderStore(dir), input('pc', EMPTY));
    const header = decode(headerPath('pc'), (await contents(dir)).get(headerPath('pc'))!) as Header;
    assert.deepEqual(header.accounts, { a1: { name: 'Work', plan: 'max5' }, a2: { name: 'New' } });
});

// A 2.0 run after the conversion recorded more of a day the new form already holds, outside the window
const s = (d: string, calls: number, session: string) => row(d, calls, session);
const bySession = (snap: Snapshot) => snap.rows.map((r) => `${r.d}:${r.s}:${r.t[5]}`).sort();

test('syncArchive: on a day both forms hold, the sessions the new form lacks are added, each once', async () => {
    const converted = snapshotFiles({ ...snapOf('pc', [s('2026-08-01', 1, 's1')]), id: 'id-1' }, new Map());
    const old = oldForm(snapOf('pc', [s('2026-08-01', 99, 's1'), s('2026-08-01', 5, 's2')], {
        hourly: [{ d: '2026-08-01', h: 3, m: 'claude-opus-5', t: [0, 0, 0, 0, 0, 104] }],
    }));
    const dir = folder(filesOf(converted, old));
    const out = await syncArchive(folderStore(dir), input('pc', EMPTY));
    assert.deepEqual(bySession(out.snap), ['2026-08-01:s1:1', '2026-08-01:s2:5']);
    assert.deepEqual(out.snap.hourly, []); // hours of a shared day stay the new form's
    const files = await contents(dir);
    assert.deepEqual(bySession({ ...out.snap, ...(decode(monthPath('pc', '2026-08'), files.get(monthPath('pc', '2026-08'))!) as MonthFile) }),
        ['2026-08-01:s1:1', '2026-08-01:s2:5']);
    for (const f of old.keys()) assert.equal(files.has(f), false, f);
});

test('syncArchive: cc-cost.mjs totals are never added to a day the new form has; its other days are', async () => {
    const converted = snapshotFiles({ ...snapOf('pc', [s('2026-08-01', 1, 's1')]), id: 'id-1' }, new Map());
    const dir = folder(filesOf(converted, legacy('pc', { '2026-08-01': 7, '2026-08-02': 3 })));
    const out = await syncArchive(folderStore(dir), input('pc', EMPTY));
    assert.deepEqual(bySession(out.snap), ['2026-08-01:s1:1', '2026-08-02:(unknown):3']);
    assert.equal((await contents(dir)).has('pc.json'), false);
});

test('syncArchive: limit events of both forms are joined, each once, the earliest kept', async () => {
    const lim = (ts: string, resetsAt: number) => ({ ts, type: 'five_hour', status: 'rejected', resetsAt });
    const converted = snapshotFiles({
        ...snapOf('pc', [s('2026-08-01', 1, 's1')], { limits: [lim('2026-07-10T02:00:00Z', 1), lim('2026-08-01T05:00:00Z', 2)] }), id: 'id-1',
    }, new Map());
    // the old form has rows on 07-10, where only the new form has a limit event; on 08-01 the same event, earlier, and another
    const old = oldForm(snapOf('pc', [s('2026-07-10', 2, 's0'), s('2026-08-01', 1, 's1')], {
        limits: [lim('2026-08-01T04:00:00Z', 2), lim('2026-08-01T06:00:00Z', 3)],
    }));
    const dir = folder(filesOf(converted, old));
    const out = await syncArchive(folderStore(dir), input('pc', EMPTY));
    assert.deepEqual(out.snap.limits, [lim('2026-07-10T02:00:00Z', 1), lim('2026-08-01T04:00:00Z', 2), lim('2026-08-01T06:00:00Z', 3)]);
});

test('syncArchive: a session both forms hold keeps the earliest first, with its project, and the latest last', async () => {
    const converted = snapshotFiles({
        ...snapOf('pc', [s('2026-08-01', 1, 's1'), s('2026-08-03', 1, 's3')], { sessions: {
            s1: { p: 'new', first: '2026-08-01T05:00:00Z', last: '2026-08-01T06:00:00Z' },
            s3: { p: 'new', first: '2026-08-03T01:00:00Z', last: '2026-08-03T02:00:00Z' },
        } }),
        id: 'id-1',
    }, new Map());
    // s1 started earlier in the old form, s3 ended later there
    const old = oldForm(snapOf('pc', [s('2026-08-01', 1, 's1'), s('2026-08-02', 1, 's2'), s('2026-08-03', 1, 's3')], { sessions: {
        s1: { p: 'old', first: '2026-08-01T01:00:00Z', last: '2026-08-01T03:00:00Z' },
        s2: { p: 'app', first: '2026-08-02T01:00:00Z', last: '2026-08-02T02:00:00Z' },
        s3: { p: 'old', first: '2026-08-03T01:30:00Z', last: '2026-08-03T04:00:00Z' },
    } }));
    const out = await syncArchive(folderStore(folder(filesOf(converted, old))), input('pc', EMPTY));
    assert.deepEqual(out.snap.sessions, {
        s1: { p: 'old', first: '2026-08-01T01:00:00Z', last: '2026-08-01T06:00:00Z' },
        s2: { p: 'app', first: '2026-08-02T01:00:00Z', last: '2026-08-02T02:00:00Z' },
        s3: { p: 'new', first: '2026-08-03T01:00:00Z', last: '2026-08-03T04:00:00Z' },
    });
});

test('syncArchive: a name no machine may have throws unknown before any read; nothing is written', async () => {
    const files = oldForm(rich('pc'));
    const store = memoryStore(new Map(files));
    store.failRead = 1;
    let scanned = false;
    await assert.rejects(syncArchive(store, input('index', EMPTY, { scan: async () => ((scanned = true), EMPTY) })), kind('unknown', { machine: 'index' }));
    assert.equal(scanned, false);
    assert.deepEqual(store.files, files);
    assert.deepEqual(store.log, []);
});
