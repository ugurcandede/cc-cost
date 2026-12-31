import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    ArchiveError, INDEX, OVERRIDES, asHeader, asMonth, asWhole, copyOf, decode, encode, headerPath, monthPath, oldHeaderPath, oldMonthPath,
    pricesPath, validMachine,
} from '../../src/core/files.ts';

const NAMES = ["Uğur's Mac #1 %20", 'ü', "a'b", 'a&b #%', 'OFFICE-PC', '10.0.0.12'];

const month = {
    rows: [{ d: '2026-12-08', p: 'api', s: 's1', m: 'opus', t: [1, 2.5, 0] }],
    hourly: [{ d: '2026-12-08', h: 23, m: 'opus', t: [1] }],
    sessions: { s1: { p: 'api', first: 'a', last: 'b' } },
    limits: [{ ts: 'x', type: 'five_hour', status: 'rejected' }],
};
const header = (machine: string) => ({ schema: 4, machine, updated: 'u', timezone: 'Europe/Istanbul', months: ['2026-11', '2026-12'] });

const kind = (k: string, file?: string) => (e: unknown) =>
    e instanceof ArchiveError && e.kind === k && e.file === file;

test('file paths', () => {
    assert.equal(INDEX, 'machines/index.cc-cost');
    assert.equal(OVERRIDES, 'pricing.cc-cost');
    assert.equal(headerPath('a b'), 'machines/a b.cc-cost');
    assert.equal(monthPath('a b', '2026-12'), 'machines/a b/2026-12.cc-cost');
    assert.equal(pricesPath('a b'), 'machines/a b/prices.cc-cost');
    assert.equal(oldHeaderPath('a b'), 'machines/a b.json');
    assert.equal(oldMonthPath('a b', '2026-12'), 'machines/a b/2026-12.json');
});

test('valid machine names', () => {
    for (const n of NAMES) assert.equal(validMachine(n), true, n);
});

test('refused machine names', () => {
    for (const n of [
        'index', 'x.tmp', ' x', 'x ', '.x', 'x.', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b',
        'a\nb', 'a\u0000b', 'a\u007fb', 'CON', 'con', 'nul.txt', 'PRN', 'AUX', 'COM1', 'lpt9.x.y', '',
        'Index', 'INDEX', 'backup', 'Backup', 'BACKUP', 'x.TMP', 'x.Tmp', 'CONIN$', 'conout$.txt', 'Clock$', 'COM¹', 'com².x', 'LPT³', 'lpt¹.txt',
    ]) assert.equal(validMachine(n), false, JSON.stringify(n));
});

// A machine name never makes a file a copy: names that look like a sync service's copies are machines like any other
test('names like a sync service\'s copies are valid machine names', () => {
    for (const n of ['build-conflict-1', 'my-conflict-mac', 'my (1)', "index (b's conflicted copy 2026-12-20)", 'pc.sync-conflict-20261220-101010-ABCDEFG'])
        assert.equal(validMachine(n), true, n);
});

test('copyOf: a .cc-cost file is a copy of the path it declares, when that is not where it is', () => {
    const at = (declared: string, file: string) => copyOf(new Map([[file, encode(declared, { x: 1 })]]), file);
    assert.equal(at(headerPath('a'), "machines/a (b's conflicted copy 2026-12-20).cc-cost"), headerPath('a'));
    assert.equal(at(monthPath('a', '2026-12'), 'machines/a/2026-12 (1).cc-cost'), monthPath('a', '2026-12'));
    assert.equal(at(INDEX, "machines/index (b's conflicted copy 2026-12-20).cc-cost"), INDEX);
    assert.equal(at(headerPath('a'), headerPath('b')), headerPath('a')); // copied by hand
    assert.equal(at(headerPath('build-conflict-1'), headerPath('build-conflict-1')), undefined);
    assert.equal(at(headerPath('my (1)'), headerPath('my (1)')), undefined);
    const damaged = "machines/a (b's conflicted copy 2026-12-20).cc-cost";
    assert.equal(copyOf(new Map([[damaged, 'damaged']]), damaged), undefined);
});

test('copyOf: a 2.0 .json file is a copy only under the exact names sync services give, beside the file it names', () => {
    // with its original in the folder
    const beside = (file: string, original: string) => copyOf(new Map([[file, '{}'], [original, '{}']]), file);
    for (const [file, of] of [
        ["pricing (work-pc's conflicted copy 2026-11-04).json", 'pricing.json'],
        ['machines/pc (Mac’s conflicted copy 2026-10-02).json', 'machines/pc.json'],
        ['machines/pc/2026-12.sync-conflict-20261220-101010-ABCDEFG.json', 'machines/pc/2026-12.json'],
        ['machines/pc/2026-12 (1).json', 'machines/pc/2026-12.json'],
        ['pc (12).json', 'pc.json'],
    ] as const) assert.equal(beside(file, of), of, file);
    // alone: a 2.0 file like any other
    for (const file of ['machines/my (1).json', 'pc (2).json', "pricing (work-pc's conflicted copy 2026-11-04).json"])
        assert.equal(copyOf(new Map([[file, '{}']]), file), undefined, file);
    // other names, beside the file they would name
    for (const [file, original] of [['pc (conflicted copy).json', 'pc.json'], ['pc-conflict-1.json', 'pc.json'], ['pc (work).json', 'pc.json'],
        ['pc(1).json', 'pc.json'], ['pc (1)x.json', 'pc.json'], ['pc.sync-conflict-1.json', 'pc.json'], ['notes (1).txt', 'notes.txt'], ['machines/pc.json', 'machines/pc.json']])
        assert.equal(beside(file!, original!), undefined, file);
});

test('device-like names that are not devices are valid', () => {
    for (const n of ['CONSOLE', 'COM0', 'LPT10', 'xnul', 'nul_x', 'CONIN', 'CLOCK', 'COM⁴', 'index2', 'x.tmpl', 'backups', 'mybackup']) assert.equal(validMachine(n), true, n);
});

test('ArchiveError carries kind, file and machine', () => {
    const e = new ArchiveError('missing', { file: 'f', machine: 'm' });
    assert.ok(e instanceof Error);
    assert.equal(e.kind, 'missing');
    assert.equal(e.file, 'f');
    assert.equal(e.machine, 'm');
    const bare = new ArchiveError('unknown', {});
    assert.equal(bare.file, undefined);
    assert.equal(bare.machine, undefined);
});

test('encode then decode round-trips a header and a month for awkward names', () => {
    for (const n of NAMES) {
        const hf = headerPath(n);
        const mf = monthPath(n, '2026-12');
        const ht = encode(hf, header(n));
        assert.ok(ht.startsWith(`ccCost(${JSON.stringify(`machines/${n}`)},`));
        assert.deepEqual(asHeader(hf, decode(hf, ht), n), header(n));
        assert.deepEqual(asMonth(mf, decode(mf, encode(mf, month))), month);
    }
});

test('the index round-trips awkward names', () => {
    const index = { machines: NAMES, old: ["a'b"] };
    assert.deepEqual(decode(INDEX, encode(INDEX, index)), index);
});

test('a truncated or unreadable file is damaged', () => {
    const f = monthPath('a', '2026-12');
    const text = encode(f, month);
    assert.throws(() => decode(f, text.slice(0, text.length / 2)), kind('damaged', f));
    assert.throws(() => decode(f, 'ccCost("machines/a/2026-12",\n{nope}\n);'), kind('damaged', f));
    assert.throws(() => decode(f, ''), kind('damaged', f));
});

test('a file copied to another path is refused', () => {
    const text = encode(monthPath('a', '2026-12'), month);
    for (const f of [monthPath('b', '2026-12'), monthPath('a', '2026-11'), headerPath('a')]) {
        assert.throws(() => decode(f, text), kind('path', f));
    }
});

test('asMonth refuses bad shapes', () => {
    const f = monthPath('a', '2026-12');
    const bad: unknown[] = [
        null, 'x', [], { rows: 'x' },
        { ...month, rows: [{ d: '2026-12-08', m: 'opus' }] },
        { ...month, rows: [null] },
        { ...month, rows: [{ d: 1, m: 'opus', t: [] }] },
        { ...month, rows: [{ d: '2026-12-08', m: 2, t: [] }] },
        { ...month, rows: [{ d: '2026-12-08', m: 'opus', t: [1, '2'] }] },
        { ...month, rows: [{ d: '2026-12-08', m: 'opus', t: [Infinity] }] },
        { ...month, hourly: 'x' },
        { ...month, hourly: [{ d: '2026-12-08', m: 'opus', t: [1] }] },
        { ...month, hourly: [{ d: '2026-12-08', h: 24, m: 'opus', t: [1] }] },
        { ...month, hourly: [{ d: '2026-12-08', h: -1, m: 'opus', t: [1] }] },
        { ...month, hourly: [{ d: '2026-12-08', h: 1.5, m: 'opus', t: [1] }] },
        { ...month, hourly: [{ d: '2026-12-08', h: 1, m: 'opus' }] },
        { ...month, sessions: [] },
        { ...month, sessions: null },
        { ...month, sessions: 'x' },
        { ...month, limits: {} },
        { rows: [], hourly: [], sessions: {} },
    ];
    for (const v of bad) assert.throws(() => asMonth(f, v), kind('shape', f), JSON.stringify(v));
    const empty = { rows: [], hourly: [], sessions: {}, limits: [] };
    assert.equal(asMonth(f, empty), empty);
});

test('asHeader checks shape and that a header names its own machine', () => {
    const f = headerPath('a');
    assert.deepEqual(asHeader(f, header('a'), 'a'), header('a'));
    assert.deepEqual(asHeader(f, { ...header('a'), schema: 3 }, 'a'), { ...header('a'), schema: 3 });
    assert.deepEqual(asHeader(f, header('other')), header('other'));
    assert.throws(() => asHeader(f, header('b'), 'a'), kind('shape', f));
    // an empty time is read; a month listed twice is read once
    assert.deepEqual(asHeader(f, { ...header('a'), updated: '', months: ['2026-12', '2026-11', '2026-12'] }),
        { ...header('a'), updated: '', months: ['2026-12', '2026-11'] });
    // 2.0's headers may have no time at all
    const { updated: _, ...untimed } = { ...header('a'), schema: 3 };
    assert.deepEqual(asHeader(f, untimed), untimed);
    // whether the folder held pricing.cc-cost: kept when a boolean, dropped otherwise
    for (const pricing of [true, false]) assert.deepEqual(asHeader(f, { ...header('a'), pricing }), { ...header('a'), pricing });
    for (const pricing of [1, 'yes', null]) assert.deepEqual(asHeader(f, { ...header('a'), pricing }), header('a'));
    for (const v of [
        null, [], { ...header('a'), schema: 2 }, { ...header('a'), schema: 5 }, { ...header('a'), machine: 1 },
        { ...header('a'), timezone: undefined }, { ...header('a'), updated: undefined }, { ...header('a'), updated: 5 }, { ...header('a'), schema: 3, updated: null }, { ...header('a'), months: '2026-12' }, { ...header('a'), months: ['2026-1'] },
        { ...header('a'), months: [202612] }, { ...header('a'), months: ['2026-12-01'] },
        { ...header('a'), months: ['2026-13'] }, { ...header('a'), months: ['0000-00'] }, { ...header('a'), months: ['2026-00'] },
    ]) assert.throws(() => asHeader(f, v), kind('shape', f), JSON.stringify(v));
});

test('asWhole reads a schema 2 file', () => {
    const f = oldHeaderPath('a');
    const whole = { schema: 2, machine: 'a', updated: 'u', timezone: 'UTC', ...month };
    assert.equal(asWhole(f, whole), whole);
    for (const v of [
        null, { ...whole, schema: 3 }, { ...whole, machine: undefined }, { ...whole, timezone: 1 },
        { ...whole, rows: 'x' }, { ...whole, rows: [{ d: '2026-12-08', m: 'opus' }] }, { ...whole, limits: undefined },
    ]) assert.throws(() => asWhole(f, v), kind('shape', f), JSON.stringify(v));
});
