import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArchiveError, headerPath, oldHeaderPath, oldMonthPath } from '../../src/archive/files.ts';
import { checkId, chooseMachine, newMachineId } from '../../src/archive/identity.ts';
import { snapshotFiles } from '../../src/archive/merge.ts';
import { syncArchive } from '../../src/archive/sync.ts';
import { emptySnapshot, split } from '../../src/core/months.ts';
import { T_LEN, UNKNOWN, type Row, type Snapshot } from '../../src/core/types.ts';
import { memoryStore } from './memory.ts';

const row = (s: string): Row => ({ d: '2026-10-01', p: 'app', s, m: 'claude-opus-5', t: new Array(T_LEN).fill(0) });
const snapOf = (machine: string, updated: string, sessions: string[]): Snapshot =>
    ({ ...emptySnapshot(machine, 'UTC'), updated, rows: sessions.map(row) });
const newForm = (snap: Snapshot) => snapshotFiles(snap, new Map());
// 2.0's form: a schema 3 header beside one .json file per month
function oldForm(snap: Snapshot): Map<string, string> {
    const { header, months } = split(snap);
    const files = new Map(Object.entries(months).map(([m, data]) => [oldMonthPath(snap.machine, m), JSON.stringify(data)]));
    return files.set(oldHeaderPath(snap.machine), JSON.stringify({ ...header, schema: 3 }));
}
const filesOf = (...parts: Iterable<[string, string]>[]) => new Map(parts.flatMap((p) => [...p]));
const choose = (files: Map<string, string>, sessions: string[], hostname: string) => chooseMachine(memoryStore(files), sessions, hostname);
const kind = (k: string, file: string) => (e: unknown) => e instanceof ArchiveError && e.kind === k && e.file === file;

test('chooseMachine: of two machines holding the sessions, the latest updated (the ghost case)', async () => {
    const files = filesOf(
        newForm(snapOf('MacBook', '2026-12-18T10:00:00Z', ['s1', 's2'])),
        oldForm(snapOf('10.0.0.12', '2026-10-03T10:00:00Z', ['s1'])),
    );
    assert.deepEqual(await choose(files, ['s1'], '10.0.0.12'), { machine: 'MacBook' });
});

test('chooseMachine: a 2.0 machine whose header has no update date counts as the oldest, named before the other or after it', async () => {
    for (const ghost of ['a-old', 'z-old']) {
        const files = filesOf(newForm(snapOf('mac', '2026-12-18T10:00:00Z', ['s1'])), oldForm(snapOf(ghost, undefined as unknown as string, ['s1'])));
        assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'mac' }, ghost);
    }
});

test('chooseMachine: a machine in both forms matches once, by its new form', async () => {
    const files = filesOf(
        oldForm(snapOf('pc', '2026-12-20T10:00:00Z', ['s1'])),
        newForm(snapOf('pc', '2026-12-01T10:00:00Z', ['s2'])),
        newForm(snapOf('mac', '2026-12-10T10:00:00Z', ['s1'])),
    );
    assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'mac' });
});

test('chooseMachine: a cc-cost.mjs file never matches, its sessions are all unknown', async () => {
    const files = filesOf([['mac.json', JSON.stringify({ host: 'mac', days: { '2026-10-01': { 'claude-opus-5': [0, 0, 0, 0, 0, 1] } } })]]);
    assert.deepEqual(await choose(files, ['s1', UNKNOWN], 'my-host'), { machine: 'my-host' });
});

test('chooseMachine: no machine holds the sessions, the hostname sanitized', async () => {
    const files = filesOf(newForm(snapOf('mac', '2026-12-18T10:00:00Z', ['s9'])));
    assert.deepEqual(await choose(files, ['s1'], "Uğur's Mac"), { machine: 'U_ur_s_Mac' });
    assert.deepEqual(await choose(new Map(), [], 'index'), { machine: 'machine' });
});

test('chooseMachine: a tie goes to the first by name', async () => {
    const files = filesOf(
        newForm(snapOf('zed', '2026-12-18T10:00:00Z', ['s1'])),
        newForm(snapOf('alpha', '2026-12-18T10:00:00Z', ['s1'])),
        newForm(snapOf('mid', '2026-12-18T10:00:00Z', ['s1'])),
    );
    assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'alpha' });
});

test('chooseMachine: no match and a machine left out throws its problem instead of guessing', async () => {
    const files = filesOf(newForm(snapOf('mac', '2026-12-18T10:00:00Z', ['s9'])), [[headerPath('pc'), 'x']]);
    await assert.rejects(choose(files, ['s1'], 'host'), kind('damaged', headerPath('pc')));
    files.set(oldHeaderPath('old'), JSON.stringify({ schema: 3 }));
    files.delete(headerPath('pc'));
    await assert.rejects(choose(files, ['s1'], 'host'), kind('shape', oldHeaderPath('old')));
});

test('chooseMachine: a match stands beside a damaged machine', async () => {
    const files = filesOf(newForm(snapOf('mac', '2026-12-18T10:00:00Z', ['s1'])), [[headerPath('pc'), 'x']]);
    assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'mac' });
});

test('chooseMachine: no match and a listed month missing throws, it may hold the sessions', async () => {
    const files = filesOf(newForm(snapOf('mac', '2026-12-18T10:00:00Z', ['s9'])));
    const month = [...files.keys()].find((f) => f !== headerPath('mac'))!;
    files.delete(month);
    await assert.rejects(choose(files, ['s1'], 'host'), kind('missing', month));
});

// a machine's month files that arrived before its header
const headerless = (...forms: Map<string, string>[]) => {
    const files = filesOf(...forms);
    for (const f of [...files.keys()]) if (/^machines\/[^/]+\.(cc-cost|json)$/.test(f)) files.delete(f);
    return files;
};

test('chooseMachine: a new-form month whose header has not arrived names the machine holding the sessions, with no id', async () => {
    const files = filesOf(newForm(snapOf('pc', '2026-12-18T10:00:00Z', ['s9'])), headerless(newForm({ ...snapOf('mac', '2026-12-18T10:00:00Z', ['s1']), id: 'X' })));
    assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'mac' });
});

test('chooseMachine: a 2.0 month whose header has not arrived names the machine holding the sessions', async () => {
    const files = headerless(oldForm(snapOf('mac', '2026-10-03T10:00:00Z', ['s1'])));
    assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'mac' });
});

test('chooseMachine: of several headerless machines holding the sessions, the first by name', async () => {
    const files = headerless(
        newForm(snapOf('zed', '', ['s1'])),
        oldForm(snapOf('alpha', '', ['s1'])),
        newForm(snapOf('mid', '', ['s1'])),
    );
    assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'alpha' });
});

test('chooseMachine: headerless months not holding the sessions, or under no valid machine name, leave the hostname', async () => {
    const files = headerless(newForm(snapOf('mac', '', ['s9'])), oldForm(snapOf('pc', '', ['s9'])));
    files.set('machines/CON/2026-10.json', JSON.stringify({ rows: [row('s1')], hourly: [], sessions: {}, limits: [] }));
    assert.deepEqual(await choose(files, ['s1'], 'host'), { machine: 'host' });
});

test('chooseMachine: a headerless month that cannot be read throws, whose it is cannot be told', async () => {
    const month = 'machines/mac/2026-10';
    await assert.rejects(choose(new Map([[`${month}.cc-cost`, 'x']]), ['s1'], 'host'), kind('damaged', `${month}.cc-cost`));
    await assert.rejects(choose(new Map([[`${month}.json`, '{']]), ['s1'], 'host'), kind('damaged', `${month}.json`));
    await assert.rejects(choose(new Map([[`${month}.json`, '{}']]), ['s1'], 'host'), kind('shape', `${month}.json`));
});

test('chooseMachine: leftover months of a machine with a header in either form are that machine\'s; damaged, they leave it out', async () => {
    const files = filesOf(newForm(snapOf('mac', '', ['s9'])), oldForm(snapOf('pc', '', ['s9'])));
    files.set('machines/mac/2026-09.json', '{');
    files.set('machines/pc/2026-09.cc-cost', 'x');
    // as their syncs refuse them: no match, and the first problem is thrown
    await assert.rejects(choose(files, ['s1'], 'host'), kind('damaged', 'machines/mac/2026-09.json'));
});

test('chooseMachine: a machine found by its sessions is this one: its header\'s id comes with it, and syncs', async () => {
    const files = filesOf(newForm({ ...snapOf('pc', '2026-12-18T10:00:00Z', ['s1']), id: 'X' }), oldForm({ ...snapOf('mac', '2026-12-18T10:00:00Z', ['s2']), id: 'Y' }));
    const store = memoryStore(files);
    const read = store.read;
    const selections: unknown[] = [];
    store.read = (selection) => (selections.push(selection), read(selection));
    const found = await chooseMachine(store, ['s1'], 'new-host');
    assert.deepEqual(found, { machine: 'pc', id: 'X' });
    assert.deepEqual(selections, ['all']);
    assert.deepEqual(await chooseMachine(store, ['s2'], 'new-host'), { machine: 'mac', id: 'Y' }); // a 2.0 header's id too

    const out = await syncArchive(store, {
        machine: found.machine, id: found.id!, timezone: 'UTC', safeFrom: '2026-10-01', now: new Date('2026-12-19T10:00:00Z'),
        scan: async () => ({ rows: [row('s1')], hourly: [], sessions: {}, limits: [] }),
    });
    assert.equal(out.snap.id, 'X');
});

test('newMachineId: a random UUID', () => {
    const id = newMachineId();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(newMachineId(), id);
});

test('checkId: the same id or none stored passes, another id throws', () => {
    const snap = snapOf('mac', '', []);
    checkId(undefined, 'a');
    checkId(snap, 'a');
    checkId({ ...snap, id: 'a' }, 'a');
    assert.throws(() => checkId({ ...snap, id: 'b' }, 'a'), (e) => e instanceof ArchiveError && e.kind === 'id' && e.machine === 'mac');
});
