import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    ArchiveError, INDEX, OLD_PRICING, decode, encode, headerPath, monthPath, oldHeaderPath, oldMonthPath, pricesPath, type Index,
} from '../../src/archive/files.ts';
import { loadOwn } from '../../src/archive/load.ts';
import { forgetMachine, renameMachine } from '../../src/archive/manage.ts';
import { indexText, snapshotFiles } from '../../src/archive/merge.ts';
import { emptySnapshot, split } from '../../src/core/months.ts';
import { T_LEN, type Header, type Row, type Snapshot } from '../../src/core/types.ts';
import { syncArchive } from '../../src/archive/sync.ts';
import { memoryStore, type MemoryStore } from './memory.ts';

const row = (d: string, calls: number): Row => {
    const t = new Array(T_LEN).fill(0);
    t[5] = calls;
    return { d, p: 'app', s: 's', m: 'claude-opus-5', t };
};
const snapOf = (machine: string, rows: Row[], more: Partial<Snapshot> = {}): Snapshot => ({
    ...emptySnapshot(machine, 'UTC'), rows, updated: '2026-09-01T00:00:00Z', ...more,
});
const newForm = (machine: string, rows: Row[], id = `id-${machine}`) => snapshotFiles(snapOf(machine, rows, { id }), new Map());
function oldForm(snap: Snapshot): Map<string, string> {
    const { header, months } = split(snap);
    const files = new Map(Object.entries(months).map(([m, data]) => [oldMonthPath(snap.machine, m), JSON.stringify(data)]));
    return files.set(oldHeaderPath(snap.machine), JSON.stringify({ ...header, schema: 3 }));
}
const legacy = (file: string, host: string | undefined, days: Record<string, number>) => new Map([[file, JSON.stringify({
    ...(host !== undefined && { host }), updated: '2026-08-20T00:00:00Z',
    days: Object.fromEntries(Object.entries(days).map(([d, c]) => [d, { 'claude-opus-5': [1, 2, 3, 4, 5, c] }])),
})]]);
const filesOf = (...parts: Map<string, string>[]) => new Map(parts.flatMap((p) => [...p]));
const withIndex = (files: Map<string, string>) => files.set(INDEX, indexText(files));
const index = (files: Map<string, string>) => decode(INDEX, files.get(INDEX)!) as Index;
const calls = (s: Pick<Snapshot, 'rows'>) => s.rows.map((r) => `${r.d}:${r.t[5]}`).sort();
const kind = (k: ArchiveError['kind'], where: { file?: string; machine?: string }) => (e: unknown) =>
    e instanceof ArchiveError && e.kind === k && e.file === where.file && e.machine === where.machine;
const without = (files: Map<string, string>, gone: Iterable<string>) => {
    const left = new Map(files);
    for (const f of gone) left.delete(f);
    return left;
};

// Another machine on each form, which no operation on `pc` may touch
const others = () => filesOf(
    newForm('mac', [row('2026-08-03', 7)]),
    new Map([[pricesPath('mac'), encode(pricesPath('mac'), { models: {} })]]),
    oldForm(snapOf('old', [row('2026-07-01', 5)])),
    legacy('older.json', 'older', { '2026-06-01': 1 }),
    new Map([[OLD_PRICING, '{"models":{}}']]),
);

const forms: [string, () => Map<string, string>][] = [
    ['the new form', () => filesOf(newForm('pc', [row('2026-08-01', 1), row('2026-09-02', 2)]),
        new Map([[pricesPath('pc'), encode(pricesPath('pc'), { models: {} })]]))],
    ['the 2.0 form', () => oldForm(snapOf('pc', [row('2026-08-01', 1), row('2026-09-02', 2)]))],
    ['cc-cost.mjs', () => filesOf(legacy('pc.json', undefined, { '2026-08-01': 1 }), legacy('renamed.json', 'pc', { '2026-08-02': 1 }))],
];
for (const [name, form] of forms) {
    test(`forgetMachine: removes a machine on ${name} and updates the index; others untouched`, async () => {
        const mine = form();
        const store = memoryStore(withIndex(filesOf(mine, others())));
        const removed = await forgetMachine(store, 'pc');
        assert.deepEqual(removed.sort(), [...mine.keys()].sort());
        assert.deepEqual(store.files, withIndex(others()));
        assert.deepEqual(store.log, [INDEX]);
        assert.deepEqual(index(store.files), { machines: ['mac'], old: ['old', 'older'] });
    });
}

test('forgetMachine: a machine on both forms loses both', async () => {
    const mine = filesOf(newForm('pc', [row('2026-09-02', 2)]), oldForm(snapOf('pc', [row('2026-08-01', 1)])), legacy('pc.json', 'pc', { '2026-07-01': 1 }));
    const store = memoryStore(withIndex(filesOf(mine, others())));
    assert.deepEqual((await forgetMachine(store, 'pc')).sort(), [...mine.keys()].sort());
    assert.deepEqual(store.files, withIndex(others()));
});

test('forgetMachine with dryRun: the paths it would remove, and nothing removed or written', async () => {
    const mine = filesOf(newForm('pc', [row('2026-09-02', 2)]), oldForm(snapOf('pc', [row('2026-08-01', 1)])));
    const files = withIndex(filesOf(mine, others()));
    const store = memoryStore(new Map(files));
    assert.deepEqual((await forgetMachine(store, 'pc', { dryRun: true })).sort(), [...mine.keys()].sort());
    assert.deepEqual(store.files, files);
    assert.deepEqual(store.log, []);
    assert.deepEqual(await forgetMachine(store, 'nobody', { dryRun: true }), []);
});

test('forgetMachine: an unknown name removes and writes nothing', async () => {
    const files = withIndex(others());
    const store = memoryStore(new Map(files));
    assert.deepEqual(await forgetMachine(store, 'pc'), []);
    assert.deepEqual(store.files, files);
    assert.deepEqual(store.log, []);
});

test('forgetMachine: a stale index is left when nothing matched; an index already right is not rewritten', async () => {
    const stale = others().set(INDEX, 'stale');
    const store = memoryStore(new Map(stale));
    assert.deepEqual(await forgetMachine(store, 'pc'), []);
    assert.equal(store.files.get(INDEX), 'stale');

    // pc's leftover month folder alone: the index does not list it, so removing it leaves the index as it is
    const leftover = withIndex(filesOf(others(), new Map([[monthPath('pc', '2026-08'), 'x']])));
    const store2 = memoryStore(new Map(leftover));
    assert.deepEqual(await forgetMachine(store2, 'pc'), [monthPath('pc', '2026-08')]);
    assert.deepEqual(store2.log, []);
});

test('forgetMachine: root files that are not cc-cost.mjs machines, or another\'s, stay', async () => {
    const roots = filesOf(new Map([['pc.json', 'not json'], ['notes.json', '{"host":"pc","days":{},"schema":1}']]), legacy('x.json', 'x', { '2026-08-01': 1 }),
        legacy('sub/pc.json', 'pc', { '2026-08-01': 1 }), legacy('pc.txt', 'pc', { '2026-08-01': 1 }));
    const store = memoryStore(filesOf(roots, newForm('pc', [row('2026-08-01', 1)])));
    await forgetMachine(store, 'pc');
    assert.deepEqual(store.files, withIndex(new Map(roots)));
});

const FROM = 'pc';
const TO = "Uğur's Mac #1 %20";

test('renameMachine: the files move, carry the new name, and the old ones go; the index lists the new name only', async () => {
    const mine = filesOf(newForm(FROM, [row('2026-08-01', 1), row('2026-09-02', 2)]),
        new Map([[pricesPath(FROM), encode(pricesPath(FROM), { models: { x: [1] } })]]));
    const store = memoryStore(withIndex(filesOf(mine, others())));
    await renameMachine(store, FROM, TO);

    for (const f of mine.keys()) assert.equal(store.files.has(f), false, f);
    assert.deepEqual(index(store.files), { machines: [TO, 'mac'], old: ['old', 'older'] });
    const header = decode(headerPath(TO), store.files.get(headerPath(TO))!) as Header;
    assert.equal(header.machine, TO);
    assert.equal(header.id, `id-${FROM}`);
    assert.equal(header.updated, '2026-09-01T00:00:00Z');
    assert.deepEqual(header.months, ['2026-08', '2026-09']);
    for (const m of header.months) decode(monthPath(TO, m), store.files.get(monthPath(TO, m))!); // the declared path is the new one
    assert.deepEqual(decode(pricesPath(TO), store.files.get(pricesPath(TO))!), { models: { x: [1] } });
    assert.deepEqual(calls(loadOwn(store.files, TO).snap!), ['2026-08-01:1', '2026-09-02:2']);
    assert.deepEqual(store.log, [monthPath(TO, '2026-08'), monthPath(TO, '2026-09'), headerPath(TO), pricesPath(TO), INDEX]);
    for (const [f, text] of others()) assert.equal(store.files.get(f), text, f);
});

test('renameMachine: a machine on the 2.0 form, or on both, moves with every row and both forms go', async () => {
    const cases: [Map<string, string>, string[]][] = [
        [oldForm(snapOf(FROM, [row('2026-08-01', 1)], { id: 'id-pc' })), ['2026-08-01:1']],
        [filesOf(newForm(FROM, [row('2026-09-02', 2)]), oldForm(snapOf(FROM, [row('2026-08-01', 1)])), legacy('pc.json', FROM, { '2026-07-01': 3 })),
            ['2026-07-01:3', '2026-08-01:1', '2026-09-02:2']],
    ];
    for (const [mine, rows] of cases) {
        const store = memoryStore(filesOf(mine, others()));
        await renameMachine(store, FROM, TO);
        for (const f of mine.keys()) assert.equal(store.files.has(f), false, f);
        const after = loadOwn(store.files, TO);
        assert.deepEqual(calls(after.snap!), rows);
        assert.equal(after.snap!.id, 'id-pc');
        assert.deepEqual(after.oldFiles, []);
        assert.deepEqual(index(store.files), { machines: [TO, 'mac'], old: ['old', 'older'] });
        for (const [f, text] of others()) assert.equal(store.files.get(f), text, f);
    }
});

test('renameMachine: an unknown machine throws unknown; nothing is written', async () => {
    const store = memoryStore(withIndex(others()));
    await assert.rejects(renameMachine(store, FROM, TO), kind('unknown', { machine: FROM }));
    assert.deepEqual(store.log, []);
});

test('renameMachine: a new name already taken throws exists; nothing is written or removed', async () => {
    const nfd = 'Mü'.normalize('NFD');
    const taken: [string, Map<string, string>][] = [
        [TO, newForm(TO, [row('2026-08-05', 1)])], // another id
        [TO, oldForm(snapOf(TO, [row('2026-08-05', 1)]))], // a 2.0 header without an id
        [TO, oldForm(snapOf(TO, [row('2026-08-05', 1)], { id: 'id-pc' })).set(headerPath(TO), 'damaged')], // a new header whose id cannot be read
        [TO, legacy('x.json', TO, { '2026-08-05': 1 })], // cc-cost.mjs, which has no id
        // the same file on a case- or normalization-insensitive volume: another machine's header or folder, or this one's
        ['mac', newForm('Mac', [row('2026-08-05', 1)])],
        ['box', new Map([[pricesPath('Box'), encode(pricesPath('Box'), {})]])],
        ['Mü'.normalize('NFC'), newForm(nfd, [row('2026-08-05', 1)])],
        ['PC', new Map()],
        [FROM, new Map()],
    ];
    // Neither has an id: a 2.0 header without one is never the same machine
    const noId = oldForm(snapOf(TO, []));
    taken.push([TO, noId]);
    for (const [to, theirs] of taken) {
        const mine = theirs === noId ? oldForm(snapOf(FROM, [row('2026-08-01', 1)])) : newForm(FROM, [row('2026-08-01', 1)]);
        const files = filesOf(mine, theirs);
        const store = memoryStore(new Map(files));
        await assert.rejects(renameMachine(store, FROM, to), kind('exists', { machine: to }), to);
        assert.deepEqual(store.files, files);
        assert.deepEqual(store.log, []);
    }
});

test('renameMachine: a rename stopped after its writes (both names, one id), run again, finishes it', async () => {
    const mine = filesOf(newForm(FROM, [row('2026-08-01', 1), row('2026-09-02', 2)]), oldForm(snapOf(FROM, [row('2026-07-01', 3)])),
        new Map([[pricesPath(FROM), encode(pricesPath(FROM), { models: {} })]]));
    const rows = ['2026-07-01:3', '2026-08-01:1', '2026-09-02:2'];
    for (const stop of ['before the index', 'at the read-back'] as const) {
        const store = memoryStore(withIndex(filesOf(mine, others())));
        if (stop === 'at the read-back') store.failRead = 3;
        else store.stopAt = INDEX;
        await assert.rejects(renameMachine(store, FROM, TO), /stopped|read failed/);
        assert.ok(store.files.has(headerPath(TO)), stop);
        for (const [f, text] of mine) assert.equal(store.files.get(f), text, f);

        store.stopAt = undefined;
        store.failRead = undefined;
        store.log = [];
        await renameMachine(store, FROM, TO);
        assert.equal(store.log.includes(headerPath(TO)) || store.log.includes(pricesPath(TO)), false, 'unchanged files are not written again');
        for (const f of mine.keys()) assert.equal(store.files.has(f), false, f);
        assert.deepEqual(calls(loadOwn(store.files, TO).snap!), rows, stop);
        assert.deepEqual(index(store.files), { machines: [TO, 'mac'], old: ['old', 'older'] });
    }
});

// The store's n-th remove, counted from 1, throws before removing anything
function failRemove(store: MemoryStore, n: number): void {
    const remove = store.remove;
    let count = 0;
    store.remove = async (paths) => {
        if (++count === n) throw new Error('remove failed');
        return remove(paths);
    };
}

test('renameMachine: removes every other file of the old name first, then its header alone', async () => {
    const mine = filesOf(newForm(FROM, [row('2026-08-01', 1)]), oldForm(snapOf(FROM, [row('2026-07-01', 3)])), legacy('pc.json', FROM, { '2026-06-01': 1 }));
    const store = memoryStore(filesOf(mine, others()));
    const removes: string[][] = [];
    const remove = store.remove;
    store.remove = async (paths) => (removes.push(paths), remove(paths));
    await renameMachine(store, FROM, TO);
    assert.equal(removes.length, 2);
    assert.deepEqual(removes[1], [headerPath(FROM)]);
    assert.deepEqual([...removes[0]!].sort(), [...mine.keys()].filter((f) => f !== headerPath(FROM)).sort());
    assert.equal(removes[0]!.at(-1), oldHeaderPath(FROM), 'the 2.0 header last of the first call');
});

test('renameMachine: a removal cut after the months, header left, run again, finishes it', async () => {
    const mine = filesOf(newForm(FROM, [row('2026-08-01', 1), row('2026-09-02', 2)]), oldForm(snapOf(FROM, [row('2026-07-01', 3)])),
        new Map([[pricesPath(FROM), encode(pricesPath(FROM), { models: {} })]]));
    const store = memoryStore(withIndex(filesOf(mine, others())));
    failRemove(store, 2);
    await assert.rejects(renameMachine(store, FROM, TO), /remove failed/);
    assert.deepEqual([...mine.keys()].filter((f) => store.files.has(f)), [headerPath(FROM)]);
    await assert.rejects(syncArchive(store, { machine: FROM, id: 'id-pc', timezone: 'UTC', safeFrom: '2026-09-01', scan: async () => ({ rows: [], hourly: [], sessions: {}, limits: [] }) }),
        (e) => e instanceof ArchiveError && e.kind === 'missing', 'the old name is left unreadable');

    store.log = [];
    await renameMachine(store, FROM, TO);
    for (const f of mine.keys()) assert.equal(store.files.has(f), false, f);
    assert.deepEqual(calls(loadOwn(store.files, TO).snap!), ['2026-07-01:3', '2026-08-01:1', '2026-09-02:2']);
    assert.deepEqual(index(store.files), { machines: [TO, 'mac'], old: ['old', 'older'] });
    assert.deepEqual(store.log, [], 'nothing to write: the index was already right');
    for (const [f, text] of others()) assert.equal(store.files.get(f), text, f);
});

test('renameMachine: a removal cut before the index was right, run again, writes the index', async () => {
    const mine = newForm(FROM, [row('2026-08-01', 1)]);
    const store = memoryStore(withIndex(filesOf(mine, others())));
    failRemove(store, 2);
    await assert.rejects(renameMachine(store, FROM, TO), /remove failed/);
    store.files.set(INDEX, 'stale');
    await renameMachine(store, FROM, TO);
    assert.deepEqual(index(store.files), { machines: [TO, 'mac'], old: ['old', 'older'] });
    assert.equal(store.files.has(headerPath(FROM)), false);
});

test('renameMachine: a missing month with no rename under way still throws missing; nothing is written', async () => {
    const rows = [row('2026-08-01', 1), row('2026-09-02', 2)];
    const cases: [Map<string, string>, string, Map<string, string>][] = [
        [newForm(FROM, rows), monthPath(FROM, '2026-08'), new Map()], // no `to`
        [newForm(FROM, rows), monthPath(FROM, '2026-08'), newForm(TO, [row('2026-08-05', 1)])], // another id
        [oldForm(snapOf(FROM, rows)), oldMonthPath(FROM, '2026-08'), oldForm(snapOf(TO, []))], // no id on either side
    ];
    for (const [mine, gone, theirs] of cases) {
        mine.delete(gone);
        const files = filesOf(mine, theirs);
        const store = memoryStore(new Map(files));
        await assert.rejects(renameMachine(store, FROM, TO), kind('missing', { file: gone }), gone);
        assert.deepEqual(store.files, files);
        assert.deepEqual(store.log, []);
    }
});

test('renameMachine: a damaged file of the old name, with a rename under way, throws damaged; nothing is removed', async () => {
    const store = memoryStore(withIndex(filesOf(newForm(FROM, [row('2026-08-01', 1)]), others())));
    store.failRead = 3;
    await assert.rejects(renameMachine(store, FROM, TO), /read failed/);
    store.failRead = undefined;
    const bad = monthPath(FROM, '2026-08');
    store.files.set(bad, 'damaged');
    const before = new Map(store.files);
    await assert.rejects(renameMachine(store, FROM, TO), kind('damaged', { file: bad }));
    assert.deepEqual(store.files, before);
});

test('renameMachine: the old name synced again after a stopped rename; run again, its new day is in the new name', async () => {
    const store = memoryStore(withIndex(filesOf(newForm(FROM, [row('2026-08-01', 1)]), others())));
    store.failRead = 3;
    await assert.rejects(renameMachine(store, FROM, TO), /read failed/);
    store.failRead = undefined;
    const day = { rows: [row('2026-09-10', 4)], hourly: [], sessions: {}, limits: [] };
    await syncArchive(store, { machine: FROM, id: 'id-pc', timezone: 'UTC', safeFrom: '2026-09-01', now: new Date('2026-09-15T00:00:00Z'), scan: async () => day });

    await renameMachine(store, FROM, TO);
    assert.deepEqual(calls(loadOwn(store.files, TO).snap!), ['2026-08-01:1', '2026-09-10:4']);
    assert.equal(store.files.has(headerPath(FROM)), false);
    assert.deepEqual(index(store.files), { machines: [TO, 'mac'], old: ['old', 'older'] });
});

test('renameMachine: a change of letter case only (mac to Mac) throws exists; nothing is written', async () => {
    const files = withIndex(newForm('mac', [row('2026-08-01', 1)]));
    const store = memoryStore(new Map(files));
    await assert.rejects(renameMachine(store, 'mac', 'Mac'), kind('exists', { machine: 'Mac' }));
    assert.deepEqual(store.files, files);
    assert.deepEqual(store.log, []);
});

test('renameMachine: a file read back with other text throws readback; the old name stays whole', async () => {
    const mine = newForm(FROM, [row('2026-08-01', 1)]);
    const files = withIndex(filesOf(mine, others()));
    const store = memoryStore(new Map(files));
    const bad = monthPath(TO, '2026-08');
    store.corrupt = (p, text) => (p === bad ? text.slice(0, -1) : text);
    await assert.rejects(renameMachine(store, FROM, TO), kind('readback', { file: bad }));
    for (const [f, text] of mine) assert.equal(store.files.get(f), text, f);
});

test('renameMachine: files under the new name with no header throw exists; nothing is written', async () => {
    for (const theirs of [new Map([[pricesPath('box'), encode(pricesPath('box'), {})]]), new Map([[monthPath('box', '2026-08'), 'stray']])]) {
        const files = filesOf(newForm(FROM, [row('2026-08-01', 1)]), theirs);
        const store = memoryStore(new Map(files));
        await assert.rejects(renameMachine(store, FROM, 'box'), kind('exists', { machine: 'box' }));
        assert.deepEqual(store.files, files);
        assert.deepEqual(store.log, []);
    }
});

test('renameMachine: new-form months the header does not list are carried over, then removed', async () => {
    const unlisted = (machine: string, m: string, r: Row) =>
        new Map([[monthPath(machine, m), encode(monthPath(machine, m), { rows: [r], hourly: [], sessions: {}, limits: [] })]]);
    const cases: [string, Map<string, string>, string[]][] = [
        ['beside a header', filesOf(newForm(FROM, [row('2026-08-01', 1)]), unlisted(FROM, '2026-09', row('2026-09-03', 5))), ['2026-08-01:1', '2026-09-03:5']],
        ['beside a 2.0 header', filesOf(oldForm(snapOf(FROM, [row('2026-08-01', 1)])), unlisted(FROM, '2026-09', row('2026-09-03', 5))), ['2026-08-01:1', '2026-09-03:5']],
        // a day the header has keeps its rows; the unlisted copy adds nothing there
        ['on a listed day', filesOf(newForm(FROM, [row('2026-08-01', 1)]), unlisted(FROM, '2026-07', row('2026-08-01', 9))), ['2026-08-01:1']],
    ];
    for (const [name, mine, rows] of cases) {
        const store = memoryStore(filesOf(mine, others()));
        await renameMachine(store, FROM, TO);
        assert.deepEqual(calls(loadOwn(store.files, TO).snap!), rows, name);
        for (const f of mine.keys()) assert.equal(store.files.has(f), false, f);
        if (rows.length === 2) assert.deepEqual((decode(headerPath(TO), store.files.get(headerPath(TO))!) as Header).months, ['2026-08', '2026-09'], name);
    }
});

test('renameMachine: a damaged or mis-shaped unlisted month throws its error; nothing is written', async () => {
    const bad = monthPath(FROM, '2026-09');
    for (const [k, text] of [['damaged', 'damaged'], ['shape', encode(bad, { rows: 1 })]] as const) {
        const files = filesOf(newForm(FROM, [row('2026-08-01', 1)]), new Map([[bad, text]]));
        const store = memoryStore(new Map(files));
        await assert.rejects(renameMachine(store, FROM, TO), kind(k, { file: bad }));
        assert.deepEqual(store.files, files);
        assert.deepEqual(store.log, []);
    }
});

test('forgetMachine: a name no machine may have throws unknown; nothing is removed', async () => {
    const files = withIndex(others());
    for (const name of ['index', 'INDEX', 'a/b', '']) {
        const store = memoryStore(new Map(files));
        await assert.rejects(forgetMachine(store, name), kind('unknown', { machine: name }), name);
        assert.deepEqual(store.files, files);
    }
});

test('renameMachine: a new name no machine may have throws unknown before any read; nothing is written', async () => {
    const files = withIndex(filesOf(newForm(FROM, [row('2026-08-01', 1)]), others()));
    for (const to of ['index', 'a/b']) {
        const store = memoryStore(new Map(files));
        store.failRead = 1;
        await assert.rejects(renameMachine(store, FROM, to), kind('unknown', { machine: to }), to);
        assert.deepEqual(store.files, files);
        assert.deepEqual(store.log, []);
    }
});

test('renameMachine: the old name synced while it was being renamed throws readback, removes nothing; run again, the new day is in the new name', async () => {
    const store = memoryStore(withIndex(filesOf(newForm(FROM, [row('2026-08-01', 1)]), others())));
    const read = store.read;
    let reads = 0;
    // a sync of the old name lands after the new name was written and read back
    store.read = async (selection) => {
        const got = await read(selection);
        if (++reads === 3) {
            const day = { rows: [row('2026-09-10', 4)], hourly: [], sessions: {}, limits: [] };
            await syncArchive(store, { machine: FROM, id: 'id-pc', timezone: 'UTC', safeFrom: '2026-09-01', now: new Date('2026-09-15T00:00:00Z'), scan: async () => day });
        }
        return got;
    };
    await assert.rejects(renameMachine(store, FROM, TO), kind('readback', { machine: FROM }));
    store.read = read;
    const synced = loadOwn(store.files, FROM);
    assert.deepEqual(calls(synced.snap!), ['2026-08-01:1', '2026-09-10:4']);
    assert.ok(store.files.has(monthPath(FROM, '2026-09')));

    await renameMachine(store, FROM, TO);
    assert.deepEqual(calls(loadOwn(store.files, TO).snap!), ['2026-08-01:1', '2026-09-10:4']);
    for (const f of [headerPath(FROM), monthPath(FROM, '2026-08'), monthPath(FROM, '2026-09')]) assert.equal(store.files.has(f), false, f);
    assert.deepEqual(index(store.files), { machines: [TO, 'mac'], old: ['old', 'older'] });
});
