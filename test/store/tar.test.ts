import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gunzip, gzip, packTar, unpackTar } from '../../src/store/tar.ts';
import { tempDir } from '../tmp.ts';

const NAME = "machines/Uğur's Mac #1 %20/2026-12.cc-cost";
const SPLIT = `machines/${'x'.repeat(120)}/2026-12.cc-cost`; // over 100 bytes, fits ustar's prefix and name
const PAX = Array.from({ length: 6 }, (_, i) => `${i}`.repeat(49)).join('/'); // 299 bytes: past prefix + name
const FILES = new Map([
    [NAME, 'ç ü 😀\n'], ['empty.cc-cost', ''], [SPLIT, 'split'], [PAX, 'pax'],
    ['a'.repeat(100), 'exactly 100 bytes'], ['b'.repeat(101), 'no slash to split at'],
]);

// One raw entry: a header with a correct checksum, then its data padded to whole blocks
function entry(name: string, type: string, body = '', { magic = 'ustar\u000000', prefix = '' } = {}): Buffer {
    const data = Buffer.from(body);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write(type, 156);
    h.write(magic, 257, 'latin1');
    h.write(prefix, 345);
    h.fill(' ', 148, 156);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0', 148);
    return Buffer.concat([h, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}
const END = Buffer.alloc(1024);
// pax records: "<length> key=value\n", the length counting its own digits
const pax = (...records: string[]) => records.map((r) => {
    const n = Buffer.byteLength(r) + 2;
    return `${n + String(n + String(n).length).length} ${r}\n`;
}).join('');

test('files round-trip: odd characters, empty, long and non-ASCII', () => {
    assert.equal(Buffer.byteLength(PAX), 299);
    assert.deepEqual(unpackTar(packTar(FILES)), FILES);
    assert.deepEqual(unpackTar(gunzip(gzip(packTar(FILES)))), FILES);
    assert.deepEqual(unpackTar(packTar(new Map())), new Map());
});

test('the same files give the same bytes, in whole blocks ending in two zero blocks', () => {
    const tar = packTar(FILES, 1_766_000_000);
    assert.ok(tar.equals(packTar(new Map(FILES), 1_766_000_000)));
    assert.equal(tar.length % 512, 0);
    assert.ok(tar.subarray(-1024).equals(END));
});

test('every entry carries the packing time, or the given one', () => {
    // Each entry's header mtime: a pax header and its file, then a plain file
    const mtimes = (tar: Buffer) => [0, 1024, 2048].map((at) => parseInt(tar.toString('latin1', at + 136, at + 147), 8));
    const files = new Map([['b'.repeat(101), 'pax'], ['a', 'plain']]);
    assert.deepEqual(mtimes(packTar(files, 1_766_000_000)), [1_766_000_000, 1_766_000_000, 1_766_000_000]);
    const now = Date.now() / 1000;
    for (const t of mtimes(packTar(files))) assert.ok(Math.abs(t - now) < 5, String(t));
});

test('a truncated or malformed archive throws', () => {
    const tar = packTar(new Map([['a', 'x'.repeat(600)]]));
    for (const cut of [0, 100, 512 + 10, 512 + 600, 1536]) {
        assert.throws(() => unpackTar(tar.subarray(0, cut)), /^Error: tar: truncated archive$/, String(cut));
    }
    const bad = Buffer.from(tar);
    bad[0] ^= 1;
    assert.throws(() => unpackTar(bad), /^Error: tar: bad header$/);
    // Fix the checksum after breaking the size, so the number itself is what fails
    const size = entry('a', '0');
    size.write('0000000000z', 124);
    size.fill(' ', 148, 156);
    size.write(size.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0', 148);
    assert.throws(() => unpackTar(Buffer.concat([size, END])), /^Error: tar: bad header$/);
    for (const body of ['path=a\n', '0 path=a\n', '20 path=a\n', '8 path=a\n']) {
        assert.throws(() => unpackTar(Buffer.concat([entry('p', 'x', body), entry('a', '0'), END])), /^Error: tar: bad pax header$/, body);
    }
});

test('reads ustar prefixes, GNU long names, pax paths, and drops a leading ./', () => {
    const tar = Buffer.concat([
        entry('name', '0', 'prefixed', { prefix: './dir' }),
        entry('gnu', '0', 'GNU prefix area is not a prefix', { magic: 'ustar  \0', prefix: 'junk' }),
        entry('././@LongLink', 'L', `./long/${'l'.repeat(150)}\0`, { magic: 'ustar  \0' }), entry('cut', '0', 'gnu long'),
        entry('PaxHeader', 'x', pax('mtime=1', 'path=./pax/ğ ü')), entry('cut', '0', 'pax long'),
        entry('PaxHeader', 'x', pax('mtime=1')), entry('plain', '\0', 'pax without a path'),
        entry('Global', 'g', pax('path=global')), entry('after-global', '0', 'g is ignored'),
    ]);
    assert.deepEqual(unpackTar(Buffer.concat([tar, END])), new Map([
        ['dir/name', 'prefixed'], ['gnu', 'GNU prefix area is not a prefix'], [`long/${'l'.repeat(150)}`, 'gnu long'],
        ['pax/ğ ü', 'pax long'], ['plain', 'pax without a path'], ['after-global', 'g is ignored'],
    ]));
});

test('folders, links and other types are skipped, and a long name applies only to the next entry', () => {
    const tar = Buffer.concat([
        entry('./', '5'), entry('./dir/', '5'), entry('./dir/file', '0', 'kept'), entry('link', '2'),
        entry('././@LongLink', 'L', 'long-dir/\0'), entry('cut', '5'), entry('after', '0', 'own name'),
        END, entry('after-the-end', '0', 'not read'),
    ]);
    assert.deepEqual(unpackTar(tar), new Map([['dir/file', 'kept'], ['after', 'own name']]));
});

const tar = (...args: string[]) => execFileSync('tar', args, { env: { ...process.env, COPYFILE_DISABLE: '1' } });
const noTar = spawnSync('tar', ['--version']).error ? 'tar is not on PATH' : false;
// Every file under a folder, with its text
const readDir = (dir: string) => new Map(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .map((f) => [f.split(path.sep).join('/'), fs.readFileSync(path.join(dir, f), 'utf8')]));

// Windows' tar.exe reads ustar names in the ANSI code page; the server is never Windows.
const serverTar = process.platform === 'win32' ? 'the server is not Windows' : noTar;
test('reads what the system tar writes, with and without ./', { skip: serverTar }, () => {
    const dir = tempDir();
    const files = new Map([[NAME, 'ç ü 😀\n'], ['empty.cc-cost', ''], [SPLIT, 'split'], ['y'.repeat(150), 'long name']]);
    for (const [p, text] of files) {
        fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
        fs.writeFileSync(path.join(dir, p), text);
    }
    const out = tempDir();
    tar('-czf', path.join(out, 'dot.tgz'), '-C', dir, '.');
    tar('-czf', path.join(out, 'plain.tgz'), '-C', dir, 'machines', 'empty.cc-cost', 'y'.repeat(150));
    assert.deepEqual(unpackTar(gunzip(fs.readFileSync(path.join(out, 'dot.tgz')))), files);
    assert.deepEqual(unpackTar(gunzip(fs.readFileSync(path.join(out, 'plain.tgz')))), files);
});

test('the system tar extracts what packTar writes', { skip: serverTar }, () => {
    const out = tempDir();
    fs.writeFileSync(path.join(out, 'in.tgz'), gzip(packTar(FILES)));
    fs.mkdirSync(path.join(out, 'x'));
    tar('-xzf', path.join(out, 'in.tgz'), '-C', path.join(out, 'x'));
    assert.deepEqual(readDir(path.join(out, 'x')), FILES);
});
