import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { INDEX, decode } from '../../src/archive/files.ts';
import { indexText } from '../../src/archive/merge.ts';
import { folderStore } from '../../src/store/folder.ts';
import { tempDir } from '../tmp.ts';

const NAME = "machines/Uğur's Mac #1 %20/2026-12.cc-cost";

// Every file under a folder, as sorted relative POSIX paths
const list = (dir: string) => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .map((f) => f.split(path.sep).join('/')).sort();

test('an empty or missing folder reads as an empty map', async () => {
    const root = tempDir();
    assert.deepEqual(await folderStore(root).read('all'), new Map());
    assert.deepEqual(await folderStore(path.join(root, 'missing')).read('all'), new Map());
    assert.equal(folderStore(root).where, root);
});

test('a name with spaces, #, %, an apostrophe and non-ASCII round-trips', async () => {
    const store = folderStore(tempDir());
    const files = new Map([[NAME, 'ç ü 😀\n'], ['pricing.cc-cost', '{}']]);
    await store.write(files);
    assert.deepEqual(await store.read('all'), files);
});

test('own selection leaves out other machines\' months and the page\'s assets', async () => {
    const store = folderStore(tempDir());
    // 2.0's root files and headers, with copies a sync service made of them
    const legacy = (host: string) => JSON.stringify({ host, days: {} });
    const old = [['pc.json', legacy('pc')], ['pc (2).json', legacy('copy')], ['machines/old.json', '{}'], ['machines/old (1).json', '{}']] as const;
    await store.write(new Map([
        ['dashboard.html', 'page'], ['dashboard/app.js', 'js'], ['machines/me/2026-12.cc-cost', 'mine'],
        ['machines/other.cc-cost', 'header'], ['machines/other/2026-12.cc-cost', 'theirs'],
        ['machines/other/prices.cc-cost', 'prices'], ...old,
    ]));
    const own = await store.read({ own: 'me' });
    assert.deepEqual([...own.keys()].sort(), [
        'dashboard.html', 'machines/me/2026-12.cc-cost', 'machines/old (1).json', 'machines/old.json', 'machines/other.cc-cost',
        'machines/other/prices.cc-cost', 'pc (2).json', 'pc.json',
    ]);
    assert.equal((await store.read('all')).size, 10);
    // so an own read holds the originals beside the copies, and the index it makes (a rename, a move) lists no copy
    assert.deepEqual(decode(INDEX, indexText(own)), { machines: ['other'], old: ['old', 'pc'] });
});

test('backup/ is read only by its own selection', async () => {
    const store = folderStore(tempDir());
    const backup = new Map([['backup/2026-12-20/machines/me.json', 'old'], ['backup/2026-12-20/me.json', 'legacy']]);
    await store.write(new Map([...backup, ['machines/me/2026-12.cc-cost', 'mine'], ['pricing.cc-cost', '{}']]));
    assert.deepEqual([...(await store.read('all')).keys()].sort(), ['machines/me/2026-12.cc-cost', 'pricing.cc-cost']);
    assert.deepEqual([...(await store.read({ own: 'me' })).keys()].sort(), ['machines/me/2026-12.cc-cost', 'pricing.cc-cost']);
    assert.deepEqual(await store.read('backup'), backup);
});

test('staging files and incoming folders are not read', async () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'machines', '.incoming-1', 'me'), { recursive: true });
    fs.writeFileSync(path.join(root, 'machines', '.incoming-1', 'me', '2026-12.cc-cost'), 'staged');
    fs.writeFileSync(path.join(root, 'pricing.cc-cost.tmp'), 'half');
    fs.writeFileSync(path.join(root, 'pricing.cc-cost'), '{}');
    assert.deepEqual(await folderStore(root).read('all'), new Map([['pricing.cc-cost', '{}']]));
});

test('a file whose name is not a store path is not read', { skip: process.platform === 'win32' }, async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'a\\b'), 'x'); // a backslash is a name character on POSIX
    fs.writeFileSync(path.join(root, 'ok'), 'y');
    assert.deepEqual(await folderStore(root).read('all'), new Map([['ok', 'y']]));
});

test('unchanged text leaves the file alone; a write leaves no staging file', async () => {
    const root = tempDir();
    const store = folderStore(root);
    await store.write(new Map([['a/b.cc-cost', 'one'], ['c.cc-cost', 'one']]));
    const old = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(path.join(root, 'a', 'b.cc-cost'), old, old);
    fs.utimesSync(path.join(root, 'c.cc-cost'), old, old);
    await store.write(new Map([['a/b.cc-cost', 'one'], ['c.cc-cost', 'two']]));
    assert.equal(fs.statSync(path.join(root, 'a', 'b.cc-cost')).mtimeMs, old.getTime());
    assert.notEqual(fs.statSync(path.join(root, 'c.cc-cost')).mtimeMs, old.getTime());
    assert.equal(fs.readFileSync(path.join(root, 'c.cc-cost'), 'utf8'), 'two');
    assert.deepEqual(list(root), ['a/b.cc-cost', 'c.cc-cost']);
});

test('files are written in the map\'s order: a failed write leaves those before it written, those after it not', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'blocked'), 'a file, not a folder');
    const store = folderStore(root);
    await assert.rejects(store.write(new Map([['z.cc-cost', 'z'], ['blocked/x.cc-cost', 'x'], ['a.cc-cost', 'a']])));
    assert.deepEqual(list(root), ['blocked', 'z.cc-cost']);
});

test('remove deletes files, ignores missing ones and prunes folders left empty', async () => {
    const root = tempDir();
    const store = folderStore(root);
    await store.write(new Map([['machines/me/2026-11.cc-cost', '1'], ['machines/me/2026-12.cc-cost', '2'],
        ['machines/old/x/2026-01.cc-cost', '3'], ['machines/index.cc-cost', '4']]));
    await store.remove(['machines/me/2026-11.cc-cost', 'machines/old/x/2026-01.cc-cost', 'nope/missing.cc-cost']);
    assert.deepEqual(list(root), ['machines/index.cc-cost', 'machines/me/2026-12.cc-cost']);
    assert.equal(fs.existsSync(path.join(root, 'machines', 'old')), false);
    await store.remove(['machines/index.cc-cost', 'machines/me/2026-12.cc-cost']);
    assert.deepEqual(fs.readdirSync(root), []); // the root itself stays
});

test('a bad path is refused before anything is written or removed', async () => {
    const root = tempDir();
    const store = folderStore(root);
    await assert.rejects(store.write(new Map([['ok.cc-cost', 'x'], ['../escape', 'y']])), /bad path: "\.\.\/escape"/);
    assert.deepEqual(fs.readdirSync(root), []);
    await store.write(new Map([['ok.cc-cost', 'x']]));
    await assert.rejects(store.remove(['ok.cc-cost', '/etc/passwd']), /bad path/);
    assert.deepEqual(list(root), ['ok.cc-cost']);
});
