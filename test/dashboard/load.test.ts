import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadArchive } from '../../src/archive/load.ts';
import { loadPrices } from '../../src/archive/prices.ts';
import { CALL } from '../../src/core/container.ts';
import { INDEX, OVERRIDES, encode, headerPath, monthPath, pricesPath } from '../../src/core/files.ts';
import { BUNDLED, storedTable } from '../../src/core/pricing.ts';
import { T, T_LEN, type MonthFile } from '../../src/core/types.ts';
import { failedLoad, loadData, type LoadWindow } from '../../src/dashboard/load.ts';

// A data folder as the page sees it: a fake addScript runs each file's text as a script would, with the file as the
// document's current script, and fails for a file that is not there.

const NOW = new Date('2026-12-20T10:00:00Z');
const FILE_BASE = 'file:///Users/me/Dropbox/cc%20cost%20trial/dashboard.html';
const HTTP_BASE = 'http://127.0.0.1:8000/data/dashboard.html';

type Files = Map<string, string>;

function folder(files: Files, http = false) {
    const base = http ? HTTP_BASE : FILE_BASE;
    const dir = new URL('.', base).pathname;
    const requests: string[] = [];
    let current: string | null = null;
    const win: LoadWindow = { URL, document: { get currentScript() {
        return current === null ? null : { getAttribute: (name: string) => (name === 'src' ? current : null) };
    } } };
    const addScript = async (src: string) => {
        requests.push(src);
        const url = new URL(src);
        const text = files.get(url.pathname.slice(dir.length).split('/').map(decodeURIComponent).join('/'));
        if (text === undefined) throw new Error('404');
        current = src;
        try {
            // a script with a syntax error still loads; the browser reports the error on the window
            new Function(CALL, text)(win.ccCost);
        } catch {
            // as the browser does
        } finally {
            current = null;
        }
    };
    return { requests, win, load: () => loadData({ base, http, now: NOW, win, addScript }) };
}

const put = (files: Files, file: string, value: unknown) => files.set(file, encode(file, value));

const counters = (calls: number) => Array.from({ length: T_LEN }, (_, i) => (i === T.calls ? calls : i === T.output ? calls * 1000 : 0));
const month = (d: string, calls: number, project = 'api'): MonthFile => ({
    rows: [{ d, p: project, s: `s-${d}`, m: 'claude-opus-5-5', ac: 'acc', t: counters(calls) }],
    hourly: [{ d, h: 10, m: 'claude-opus-5-5', ac: 'acc', t: counters(calls) }],
    sessions: { [`s-${d}`]: { p: project, first: `${d}T10:00:00Z`, last: `${d}T11:00:00Z` } },
    limits: [],
});
const header = (machine: string, months: string[], over: object = {}) =>
    ({ schema: 4, machine, updated: '2026-12-19T12:00:00Z', timezone: 'Europe/Istanbul', months, accounts: { acc: { name: 'Work', plan: 'max5x' } }, ...over });

function machine(files: Files, name: string, months: Record<string, number>, over: object = {}) {
    put(files, headerPath(name), header(name, Object.keys(months), over));
    for (const [m, calls] of Object.entries(months)) put(files, monthPath(name, m), month(`${m}-05`, calls, name));
}

// Every character a machine name may hold that an address must escape: space, #, %, ', non-ASCII
const ODD = "Uğur's Mac #1 %20";

function oddFolder(): Files {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['OFFICE-PC', ODD], old: [] });
    machine(files, 'OFFICE-PC', { '2026-11': 10, '2026-12': 20 }, { id: 'id-s' });
    machine(files, ODD, { '2026-12': 30 }, { id: 'id-o' });
    put(files, pricesPath(ODD), { ...BUNDLED, date: '2026-12-19T00:00:00Z', models: { ...BUNDLED.models, 'claude-opus-5-5': [1, 1, 1, 1, 1] } });
    put(files, OVERRIDES, { overrides: { 'claude-opus-5-5': [2, 2, 2, 2, 2] } });
    return files;
}

test('names with spaces, #, %, \' and non-ASCII load from file://, each segment encoded, no ?t=', async () => {
    const f = folder(oddFolder());
    const loaded = await f.load();
    assert.deepEqual(loaded.problems, []);
    assert.deepEqual(loaded.snaps.map((s) => s.machine), ['OFFICE-PC', ODD]);
    assert.ok(f.requests.includes('file:///Users/me/Dropbox/cc%20cost%20trial/machines/U%C4%9Fur\'s%20Mac%20%231%20%2520/2026-12.cc-cost'));
    for (const src of f.requests) assert.ok(!src.includes('?'), src);
});

test('over HTTP every address carries ?t= with the time of the load', async () => {
    const f = folder(oddFolder(), true);
    const loaded = await f.load();
    assert.deepEqual(loaded.snaps.map((s) => s.machine), ['OFFICE-PC', ODD]);
    assert.equal(f.requests[0], `http://127.0.0.1:8000/data/machines/index.cc-cost?t=${NOW.getTime()}`);
    for (const src of f.requests) assert.ok(src.endsWith(`?t=${NOW.getTime()}`), src);
});

test('the requests go index, each header and price file, each listed month, pricing.cc-cost', async () => {
    const f = folder(oddFolder());
    await f.load();
    const odd = ODD.split('/').map(encodeURIComponent).join('/');
    assert.deepEqual(f.requests.map((src) => decodeURIComponent(src.slice('file:///Users/me/Dropbox/cc%20cost%20trial/'.length))), [
        INDEX, headerPath('OFFICE-PC'), pricesPath('OFFICE-PC'), headerPath(ODD), pricesPath(ODD),
        monthPath('OFFICE-PC', '2026-11'), monthPath('OFFICE-PC', '2026-12'), monthPath(ODD, '2026-12'), OVERRIDES,
    ]);
    assert.ok(odd.includes('%23'));
});

test('the machines and prices equal what the CLI reads from the same folder', async () => {
    const files = oddFolder();
    // a rename stopped half-way: two names with one id count once
    machine(files, 'OFFICE-PC-old', { '2026-10': 5 }, { id: 'id-s', updated: '2026-12-01T00:00:00Z' });
    put(files, INDEX, { machines: ['OFFICE-PC', ODD, 'OFFICE-PC-old'], old: [] });
    const loaded = await folder(files).load();
    const cli = loadArchive(files);
    assert.deepEqual(loaded.snaps, cli.snaps);
    assert.deepEqual(loaded.snaps.map((s) => s.machine), ['OFFICE-PC', ODD]);
    const prices = await loadPrices(files, { machine: 'OFFICE-PC', now: NOW, offline: true });
    assert.deepEqual(loaded.prices, prices.table);
    assert.deepEqual(loaded.prices.models['claude-opus-5-5'], [1, 1, 1, 1, 1]);
    assert.deepEqual(loaded.prices.overrides, { 'claude-opus-5-5': [2, 2, 2, 2, 2] });
    assert.equal(loaded.badOverrides, undefined);
});

test('a missing month leaves the month out; a damaged header, month or a copy of another file leave the machine out; each is named', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['ok', 'gap', 'broken', 'copy', 'badmonth', 'shape'], old: [] });
    machine(files, 'ok', { '2026-12': 1 });
    machine(files, 'gap', { '2026-11': 2, '2026-12': 3 });
    files.delete(monthPath('gap', '2026-11'));
    machine(files, 'broken', { '2026-12': 4 });
    files.set(headerPath('broken'), files.get(headerPath('broken'))!.slice(0, -10));
    machine(files, 'copy', { '2026-12': 5 });
    files.set(headerPath('copy'), files.get(headerPath('ok'))!);
    machine(files, 'badmonth', { '2026-11': 6, '2026-12': 7 });
    files.set(monthPath('badmonth', '2026-12'), 'not a script call');
    machine(files, 'shape', { '2026-12': 8 });
    put(files, monthPath('shape', '2026-12'), { rows: 'none' });
    const loaded = await folder(files).load();
    assert.deepEqual(loaded.snaps.map((s) => [s.machine, s.rows.length]), [['gap', 1], ['ok', 1]]);
    const problems = [
        { file: headerPath('broken'), kind: 'damaged' },
        { file: headerPath('copy'), kind: 'path' },
        { file: monthPath('gap', '2026-11'), kind: 'missing' },
        { file: monthPath('badmonth', '2026-12'), kind: 'damaged' },
        { file: monthPath('shape', '2026-12'), kind: 'shape' },
    ];
    assert.deepEqual(loaded.problems, problems);
    // the CLI keeps the same machines and names the same files, but for the copy: it reads the folder, takes a header that
    // declares another path for a copy, and leaves it to doctor (the index a sync writes never lists one); the page, which
    // cannot list the folder, meets it only through an index that names it
    const cli = loadArchive(files);
    assert.deepEqual(cli.snaps, loaded.snaps);
    assert.deepEqual([...cli.problems].sort((a, b) => a.file.localeCompare(b.file)),
        problems.filter((p) => p.file !== headerPath('copy')).sort((a, b) => a.file.localeCompare(b.file)));
});

test('a header whose machine is not its file name is mis-shaped', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['a'] });
    put(files, headerPath('a'), header('b', []));
    const loaded = await folder(files).load();
    assert.deepEqual([loaded.snaps, loaded.problems, loaded.old], [[], [{ file: headerPath('a'), kind: 'shape' }], []]);
});

test('a file that declares another path is ignored even when that file loads too', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['a'] });
    machine(files, 'a', { '2026-11': 1, '2026-12': 2 });
    // November holds a stale copy of December: December keeps its own data
    put(files, monthPath('a', '2026-12'), month('2026-12-05', 2));
    files.set(monthPath('a', '2026-11'), encode(monthPath('a', '2026-12'), month('2026-12-05', 99)));
    const loaded = await folder(files).load();
    assert.deepEqual(loaded.problems, [{ file: monthPath('a', '2026-11'), kind: 'path' }]);
    assert.deepEqual(loaded.snaps, []);
});

test('machines only in the 2.0 form are listed as old; names the CLI refuses are skipped', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['a', 'a', 'index', '../x', 7], old: ['legacy', 'CON'] });
    machine(files, 'a', { '2026-12': 1 });
    const f = folder(files);
    const loaded = await f.load();
    assert.deepEqual(loaded.snaps.map((s) => s.machine), ['a']);
    assert.deepEqual(loaded.old, ['legacy']);
    assert.equal(f.requests.length, 5);
});

test('an index without old lists none', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: [] });
    assert.deepEqual(await folder(files).load(), { snaps: [], prices: storedTable(undefined), old: [], problems: [] });
});

test('an index that did not load fails the whole load; a damaged or mis-shaped one is a problem', async () => {
    assert.deepEqual(await folder(new Map()).load(), { snaps: [], prices: storedTable(undefined), old: [], problems: [], failed: true });
    for (const [text, kind] of [['oops', 'damaged'], [encode(INDEX, { machines: 'a' }), 'shape'], [encode(INDEX, null), 'shape']]) {
        const loaded = await folder(new Map([[INDEX, text!]])).load();
        assert.deepEqual([loaded.failed, loaded.problems], [undefined, [{ file: INDEX, kind }]]);
    }
});

test('price files: absent is fine, a damaged one is named and passed over; the newest stored table wins', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['a', 'b', 'c'] });
    for (const m of ['a', 'b', 'c']) machine(files, m, {});
    files.set(pricesPath('a'), 'damaged');
    put(files, pricesPath('b'), { ...BUNDLED, date: '2026-12-18T00:00:00Z', webSearch: 0.5 });
    const loaded = await folder(files).load();
    assert.deepEqual(loaded.problems, [{ file: pricesPath('a'), kind: 'damaged' }]);
    assert.equal(loaded.prices.webSearch, 0.5);
    assert.equal(loaded.snaps.length, 3);
});

test('pricing.cc-cost: absent means no overrides; one that does not read is bad and not a problem', async () => {
    for (const [text, bad] of [[undefined, undefined], ['damaged', true], [encode(OVERRIDES, { overrides: 3 }), true]] as const) {
        const files: Files = new Map();
        put(files, INDEX, { machines: [] });
        if (text) files.set(OVERRIDES, text);
        const loaded = await folder(files).load();
        assert.deepEqual([loaded.badOverrides, loaded.problems, loaded.prices.overrides], [bad, [], undefined]);
    }
});

test('pricing.cc-cost is not asked for when every listed machine\'s header says the folder had none; the table alone prices', async () => {
    const files = oddFolder();
    for (const m of ['OFFICE-PC', ODD]) machine(files, m, { '2026-12': 1 }, { pricing: false });
    const f = folder(files);
    const loaded = await f.load();
    assert.equal(f.requests.some((src) => src.includes('pricing.cc-cost')), false);
    assert.equal(loaded.prices.overrides, undefined);
    assert.equal(loaded.badOverrides, undefined);
    assert.deepEqual(loaded.prices.models['claude-opus-5-5'], [1, 1, 1, 1, 1]);
});

test('pricing.cc-cost is asked for when any header says it is there, lacks the field, or does not read, and with no machines', async () => {
    const variants: [string, (files: Files) => void][] = [
        ['one says true', (files) => machine(files, ODD, { '2026-12': 1 }, { pricing: true })],
        ['one without the field (written before it)', () => {}],
        ['one missing', (files) => files.delete(headerPath(ODD))],
        ['one damaged', (files) => files.set(headerPath(ODD), 'damaged')],
        ['no machines', (files) => put(files, INDEX, { machines: [] })],
    ];
    for (const [name, change] of variants) {
        const files = oddFolder();
        machine(files, 'OFFICE-PC', { '2026-12': 1 }, { pricing: false });
        change(files);
        const f = folder(files);
        const loaded = await f.load();
        assert.equal(f.requests.at(-1)?.endsWith(OVERRIDES), true, name);
        assert.deepEqual(loaded.prices.overrides, { 'claude-opus-5-5': [2, 2, 2, 2, 2] }, name);
    }
});

test('a call made outside a data script is ignored', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: [] });
    const f = folder(files);
    const loading = f.load();
    f.win.ccCost!('machines/index', { machines: ['x'] });
    assert.deepEqual((await loading).snaps, []);
});

test('a header that lists a month twice reads it once, as the CLI does', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['a'] });
    machine(files, 'a', { '2026-12': 4 });
    put(files, headerPath('a'), header('a', ['2026-12', '2026-12']));
    const f = folder(files);
    const loaded = await f.load();
    assert.deepEqual(loaded.problems, []);
    assert.deepEqual(loaded.snaps.map((s) => s.rows.length), [1]);
    assert.equal(f.requests.filter((src) => src.endsWith('2026-12.cc-cost')).length, 1);
    assert.deepEqual(loaded.snaps, loadArchive(files).snaps);
});

test('a header without a time is mis-shaped, named, and left out', async () => {
    const files: Files = new Map();
    put(files, INDEX, { machines: ['a', 'b'] });
    machine(files, 'a', { '2026-12': 1 });
    machine(files, 'b', { '2026-12': 2 });
    const { updated: _, ...untimed } = header('b', ['2026-12']);
    put(files, headerPath('b'), untimed);
    const loaded = await folder(files).load();
    assert.deepEqual(loaded.problems, [{ file: headerPath('b'), kind: 'shape' }]);
    assert.deepEqual(loaded.snaps.map((s) => s.machine), ['a']);
});

test('failedLoad: nothing to show, bundled prices', () => {
    assert.deepEqual(failedLoad(NOW), { snaps: [], prices: storedTable(undefined), old: [], problems: [], failed: true });
});
