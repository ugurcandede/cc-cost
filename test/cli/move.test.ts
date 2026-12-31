import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { encode, headerPath, INDEX, monthPath, pricesPath, type Index } from '../../src/archive/files.ts';
import { loadOwn, whole } from '../../src/archive/load.ts';
import { loadConfig, saveConfig, type Config } from '../../src/cli/config.ts';
import { createContext, samePlace, type Io, type Settings } from '../../src/cli/context.ts';
import { lockFile } from '../../src/cli/data.ts';
import { moveStore } from '../../src/cli/move.ts';
import { decode } from '../../src/core/files.ts';
import { en } from '../../src/i18n/en.ts';
import { fill } from '../../src/i18n/index.ts';
import type { Runner, RunResult } from '../../src/store/ssh.ts';
import { folderStore } from '../../src/store/folder.ts';
import { call, claudeDir } from '../scan/transcripts.ts';
import { tempDir } from '../tmp.ts';
import { cli, data20, NOW, snapshot, world, type World } from './harness.ts';
import { remoteSide } from './server.ts';

// A machine's data moving with `config set syncDir|remote`: copied, read back, merged with what the new place holds of
// it, refused when the old place cannot be read; the old place keeps its copy.

const posix = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([f, t]) => [f.replace(/\\/g, '/'), t]));
const own = (files: Record<string, string>) => Object.keys(files).filter((f) => f.startsWith('machines/pc')).sort();
const rowsOf = async (dir: string) => whole(loadOwn(await folderStore(dir).read({ own: 'pc' }), 'pc'))!.rows.map((r) => `${r.d} ${r.s} ${r.t[5]}`).sort();
const indexOf = (dir: string) => decode(INDEX, fs.readFileSync(path.join(dir, ...INDEX.split('/')), 'utf8')) as Index;
const refused = 'ssh: connect to host host port 22: Connection refused';
const down = async (): Promise<RunResult> => ({ status: 255, stdout: Buffer.alloc(0), stderr: refused });

// A machine "pc" synced once into `where` (a folder, or a server with `runner`), calls on the given days
async function synced(where: Config, days = ['2026-09-10'], runner?: Runner, data = '') {
    const claude = claudeDir({ 'a.jsonl': days.map((d, i) => call(String(i), { sessionId: `s-${d}`, timestamp: `${d}T10:00:00.000Z` })) });
    const w = world({ claude: [claude], config: { machine: 'pc', machineId: 'id-pc', ...where }, data });
    w.env.CC_COST_DIR = ''; // the config says where the data is
    assert.deepEqual(await cli(w, ['sync', '--offline'], { deps: { runner } }), { code: 0, out: '', err: '' });
    return w;
}
const set = (w: World, key: string, value: string, more: string[] = [], runner?: Runner) => cli(w, ['config', 'set', key, value, ...more, '--offline'], { deps: { runner } });
const conf = (w: World) => loadConfig(w.file).config;

test('folder to folder: this machine\'s files copied and read back, the old folder keeps its copy; forget removes it there only', async () => {
    const a = tempDir(), b = tempDir();
    const w = await synced({ syncDir: a });
    fs.writeFileSync(path.join(a, ...pricesPath('pc').split('/')), 'prices');
    fs.writeFileSync(path.join(a, 'notes.txt'), 'not moved');
    const before = posix(snapshot(a));
    const r = await set(w, 'syncDir', b);
    assert.deepEqual(r, {
        code: 0, err: '', out: [fill(en.move.moved, { machine: 'pc', from: a, to: b, n: 3 }), fill(en.move.keptFolder, { machine: 'pc', from: a }), `syncDir = ${b}`].join('\n'),
    });
    assert.equal(conf(w).syncDir, b);
    assert.deepEqual(posix(snapshot(a)), before, 'the old folder as it was');
    const moved = posix(snapshot(b));
    assert.deepEqual(own(moved), [headerPath('pc'), monthPath('pc', '2026-09'), pricesPath('pc')]);
    for (const f of own(moved)) assert.equal(moved[f], before[f], f);
    assert.deepEqual(indexOf(b), { machines: ['pc'], old: [] });
    assert.ok(!('notes.txt' in moved));
    assert.equal(fs.existsSync(lockFile(createContext([], { env: w.env, platform: 'linux' } as Io), 'rename')), false);

    // this machine's name is refused where it syncs, taken in the folder it left
    assert.deepEqual(await cli(w, ['forget', 'pc', '--yes']), { code: 1, out: '', err: fill(en.forget.own, { machine: 'pc' }) });
    assert.deepEqual(await cli(w, ['forget', 'pc', '--yes', '--sync-dir', a]), { code: 0, out: fill(en.forget.done, { machine: 'pc', n: 3 }), err: '' });
    assert.deepEqual(own(posix(snapshot(a))), []);
    assert.deepEqual(own(posix(snapshot(b))).length, 3);
});

test('the same place, no machine yet, or --sync-dir and CC_COST_DIR naming it either way: only saved', async () => {
    const a = tempDir();
    const w = await synced({ syncDir: a });
    assert.deepEqual(await set(w, 'syncDir', a), { code: 0, out: `syncDir = ${a}`, err: '' });
    const b = tempDir();
    w.env.CC_COST_DIR = a; // the place of this run: before and after
    assert.deepEqual(await set(w, 'syncDir', b), { code: 0, out: `syncDir = ${b}`, err: '' });
    assert.deepEqual(fs.readdirSync(b), []);
    const fresh = world({ config: { syncDir: a }, data: '' });
    fresh.env.CC_COST_DIR = '';
    assert.deepEqual(await set(fresh, 'syncDir', b), { code: 0, out: `syncDir = ${b}`, err: '' });
    assert.deepEqual(fs.readdirSync(b), []);
});

test('the new place already holding this machine: merged by the archive\'s rule, whichever is newer; another machine\'s id refused', async () => {
    const a = tempDir(), b = tempDir();
    // pc synced to b first (days 1 and 2), then to a (days 2 and 3, a's later): both kept
    await synced({ syncDir: b }, ['2026-09-01', '2026-09-02']);
    const file = path.join(b, ...headerPath('pc').split('/'));
    fs.writeFileSync(file, encode(headerPath('pc'), { ...(decode(headerPath('pc'), fs.readFileSync(file, 'utf8')) as object), updated: '2026-09-01T00:00:00.000Z' }));
    const w = await synced({ syncDir: a }, ['2026-09-02', '2026-09-03']);
    assert.equal((await set(w, 'syncDir', b)).code, 0);
    assert.deepEqual(await rowsOf(b), ['2026-09-01 s-2026-09-01 1', '2026-09-02 s-2026-09-02 1', '2026-09-03 s-2026-09-03 1']);
    // back to a, where pc is older now
    assert.equal((await set(w, 'syncDir', a)).code, 0);
    assert.deepEqual(await rowsOf(a), await rowsOf(b));

    const c = tempDir();
    fs.mkdirSync(path.join(c, 'machines'));
    const header = { schema: 4, machine: 'pc', updated: NOW.toISOString(), timezone: 'UTC', id: 'id-other', months: [] };
    fs.writeFileSync(path.join(c, ...headerPath('pc').split('/')), encode(headerPath('pc'), header));
    const was = fs.readFileSync(w.file, 'utf8');
    assert.deepEqual(await set(w, 'syncDir', c), { code: 1, out: '', err: fill(en.archiveError.id, { machine: 'pc' }) });
    assert.equal(fs.readFileSync(w.file, 'utf8'), was);
});

test('an empty old place: saved, nothing moved; only a prices file: that is copied, never over one there', async () => {
    const a = tempDir(), b = tempDir();
    const w = world({ config: { machine: 'pc', machineId: 'id-pc', syncDir: a }, data: '' });
    w.env.CC_COST_DIR = '';
    assert.deepEqual(await set(w, 'syncDir', b), { code: 0, out: [fill(en.move.nothing, { machine: 'pc', from: a }), `syncDir = ${b}`].join('\n'), err: '' });
    fs.mkdirSync(path.join(b, 'machines', 'pc'), { recursive: true });
    fs.writeFileSync(path.join(b, ...pricesPath('pc').split('/')), 'prices');
    const c = tempDir();
    assert.equal((await set(w, 'syncDir', c)).code, 0);
    assert.deepEqual(own(posix(snapshot(c))), [pricesPath('pc')]);
    fs.writeFileSync(path.join(c, ...pricesPath('pc').split('/')), 'newer');
    fs.writeFileSync(path.join(b, ...pricesPath('pc').split('/')), 'older');
    assert.equal((await set(w, 'syncDir', b)).code, 0);
    assert.equal(fs.readFileSync(path.join(b, ...pricesPath('pc').split('/')), 'utf8'), 'older');
});

test('2.0-only data in the old folder: written in the 3.0 form in the new one, the old files left', async () => {
    const claude = claudeDir({ 'a.jsonl': [call('1')] });
    const a = await data20('pc', claude);
    const b = tempDir();
    const w = world({ claude: [claude], config: { machine: 'pc', machineId: 'id-pc', syncDir: a }, data: '' });
    w.env.CC_COST_DIR = '';
    const before = snapshot(a);
    assert.equal((await set(w, 'syncDir', b)).code, 0);
    assert.deepEqual(snapshot(a), before);
    assert.deepEqual(own(posix(snapshot(b))), [headerPath('pc'), monthPath('pc', '2026-09')]);
    assert.deepEqual(await rowsOf(b), await rowsOf(a));
});

test('a 2.0 copy of this machine whose header has no update date counts as the older side of a move, in the old place or the new', async () => {
    const plan = (dir: string) => (decode(headerPath('pc'), fs.readFileSync(path.join(dir, ...headerPath('pc').split('/')), 'utf8')) as { plan?: string }).plan;
    const newForm = async (dir: string) => {
        await synced({ syncDir: dir });
        const file = path.join(dir, ...headerPath('pc').split('/'));
        fs.writeFileSync(file, encode(headerPath('pc'), { ...(decode(headerPath('pc'), fs.readFileSync(file, 'utf8')) as object), plan: 'max5x' }));
    };
    const undated = async (dir: string) => {
        await data20('pc', claudeDir({ 'a.jsonl': [call('1')] }), dir);
        const file = path.join(dir, 'machines', 'pc.json');
        const { updated: _, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...rest, plan: 'pro' }));
    };
    for (const undatedFirst of [false, true]) {
        const a = tempDir(), b = tempDir();
        await (undatedFirst ? undated(a) : newForm(a));
        await (undatedFirst ? newForm(b) : undated(b));
        const w = world({ claude: [claudeDir({})], config: { machine: 'pc', machineId: 'id-pc', syncDir: a }, data: '' });
        w.env.CC_COST_DIR = '';
        assert.equal((await set(w, 'syncDir', b)).code, 0);
        assert.equal(plan(b), 'max5x', String(undatedFirst));
    }
});

test('a write that fails, or another run: the config unchanged', async () => {
    const a = tempDir(), b = tempDir();
    const w = await synced({ syncDir: a });
    fs.writeFileSync(path.join(b, 'machines'), 'a file where the folder goes');
    const was = fs.readFileSync(w.file, 'utf8');
    await assert.rejects(set(w, 'syncDir', b), /ENOTDIR|EEXIST/);
    assert.equal(fs.readFileSync(w.file, 'utf8'), was);
    const c = tempDir();
    const lock = (kind: 'sync' | 'rename') => path.join(w.configDir, `${kind}.lock`);
    fs.writeFileSync(lock('sync'), NOW.toISOString());
    assert.deepEqual(await set(w, 'syncDir', c), { code: 1, out: '', err: en.syncRunning });
    fs.rmSync(lock('sync'));
    fs.writeFileSync(lock('rename'), NOW.toISOString());
    assert.deepEqual(await set(w, 'syncDir', c), { code: 1, out: '', err: en.renameBusy });
    assert.equal(fs.readFileSync(w.file, 'utf8'), was);
    assert.deepEqual(fs.readdirSync(c), []);
});

test('a rename cut off is finished first, in the old place; the data moves under the new name', async () => {
    const a = tempDir(), b = tempDir();
    const w = await synced({ syncDir: a });
    saveConfig(w.file, { ...conf(w), renaming: { from: 'pc', to: 'desk' } });
    assert.equal((await set(w, 'syncDir', b)).code, 0);
    assert.deepEqual([conf(w).machine, 'renaming' in conf(w), conf(w).syncDir], ['desk', false, b]);
    assert.deepEqual(Object.keys(posix(snapshot(b))).filter((f) => f.startsWith('machines/')).sort(), [INDEX, headerPath('desk'), monthPath('desk', '2026-09')].sort());
});

test('folder to SSH, SSH to SSH and SSH to folder, through the server\'s shell', async () => {
    const server = tempDir();
    const runner = remoteSide(server);
    const a = tempDir();
    const w = await synced({ syncDir: a }, ['2026-09-10'], runner);
    const r = await set(w, 'remote', 'pi@host:data', [], runner);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.split('\n').slice(0, 2), [fill(en.move.moved, { machine: 'pc', from: a, to: 'pi@host:data', n: 2 }), fill(en.move.keptFolder, { machine: 'pc', from: a })]);
    assert.deepEqual(own(posix(snapshot(path.join(server, 'data')))), [headerPath('pc'), monthPath('pc', '2026-09')]);
    // a sync there, then on to another folder of the server
    assert.equal((await cli(w, ['sync', '--offline'], { deps: { runner } })).code, 0);
    const again = await set(w, 'remote', 'pi@host:other', [], runner);
    assert.deepEqual(again.out.split('\n')[1], fill(en.move.keptRemote, { machine: 'pc', from: 'pi@host:data', header: headerPath('pc') }));
    assert.deepEqual(await rowsOf(path.join(server, 'other')), await rowsOf(a));
    // back to the folder still in the config, emptied meanwhile
    fs.rmSync(a, { recursive: true });
    const back = await set(w, 'remote', '', [], runner);
    assert.equal(back.out.split('\n')[0], fill(en.move.moved, { machine: 'pc', from: 'pi@host:other', to: a, n: 2 }));
    assert.deepEqual(own(posix(snapshot(a))), [headerPath('pc'), monthPath('pc', '2026-09')]);
});

test('a file that reads back otherwise on the server: refused, the config unchanged', async () => {
    const server = tempDir();
    const inner = remoteSide(server);
    // every write is followed by another writer's change to the month
    const runner: Runner = async (args, input) => {
        const r = await inner(args, input);
        const month = path.join(server, 'data', ...monthPath('pc', '2026-09').split('/'));
        if (input && fs.existsSync(month)) fs.writeFileSync(month, 'changed');
        return r;
    };
    const w = await synced({ syncDir: tempDir() });
    const was = fs.readFileSync(w.file, 'utf8');
    const r = await set(w, 'remote', 'pi@host:data', [], runner);
    assert.deepEqual([r.code, r.err], [1, fill(en.archiveError.readback, { file: monthPath('pc', '2026-09') })]);
    assert.equal(fs.readFileSync(w.file, 'utf8'), was);
});

test('an old server that cannot be reached: refused, the config unchanged; --no-move saves it and says what stays there', async () => {
    const w = world({ config: { machine: 'pc', machineId: 'id-pc', remote: 'pi@host:data' }, data: '' });
    const was = fs.readFileSync(w.file, 'utf8');
    const reason = fill(en.remoteFailed, { remote: 'pi@host:data', reason: refused }) + '\n  ' + en.sshHint.refused;
    assert.deepEqual(await set(w, 'remote', '', [], down), { code: 1, out: '', err: fill(en.move.unreachable, { reason }) });
    assert.equal(fs.readFileSync(w.file, 'utf8'), was);
    assert.deepEqual(await set(w, 'remote', '', ['--no-move'], down),
        { code: 0, out: [fill(en.move.noMove, { machine: 'pc', from: 'pi@host:data' }), 'remote = '].join('\n'), err: '' });
    assert.equal(conf(w).remote, '');
    // a new server that cannot be reached is said in its own name
    const v = await synced({ syncDir: tempDir() });
    const other = fill(en.remoteFailed, { remote: 'pi@other:data', reason: refused }) + '\n  ' + en.sshHint.refused;
    assert.deepEqual(await set(v, 'remote', 'pi@other:data', [], down), { code: 1, out: '', err: fill(en.move.unreachable, { reason: other }) });
});

// ---------- fix round

test('setup --sync-dir <new folder>: the data moves from the folder saved before, then the first sync runs there', async () => {
    const a = tempDir(), b = tempDir();
    const w = await synced({ syncDir: a }, ['2026-09-10']);
    const r = await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--offline', '--sync-dir', b]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(fill(en.move.moved, { machine: 'pc', from: a, to: b, n: 2 })), r.out);
    assert.equal(conf(w).syncDir, b);
    assert.deepEqual(own(posix(snapshot(a))), [headerPath('pc'), monthPath('pc', '2026-09')], 'the old copy stays');
    assert.deepEqual(await rowsOf(b), await rowsOf(a));
    // a place that cannot be taken: said, nothing saved, exit 1
    const c = tempDir();
    fs.writeFileSync(path.join(w.configDir, 'sync.lock'), NOW.toISOString());
    const was = fs.readFileSync(w.file, 'utf8');
    const refused = await cli(w, ['setup', '--yes', '--no-schedule', '--no-hook', '--offline', '--sync-dir', c]);
    assert.equal(refused.code, 1);
    assert.ok(refused.out.includes(en.syncRunning), refused.out);
    assert.equal(fs.readFileSync(w.file, 'utf8'), was);
});

test('A to B and back to A: the two histories of logins and the accounts\' notes of both sides are kept', async () => {
    const a = tempDir(), b = tempDir();
    const login = (folder: string, at: string, account: string) => ({ [folder]: [{ at, account }] });
    const header = (dir: string) => decode(headerPath('pc'), fs.readFileSync(path.join(dir, ...headerPath('pc').split('/')), 'utf8')) as Record<string, unknown>;
    const edit = (dir: string, more: Record<string, unknown>) =>
        fs.writeFileSync(path.join(dir, ...headerPath('pc').split('/')), encode(headerPath('pc'), { ...header(dir), ...more }));
    await synced({ syncDir: b }, ['2026-09-01']);
    edit(b, { updated: '2026-09-01T00:00:00.000Z', logins: login('.claude-b', '2026-09-01T00:00:00.000Z', 'aB'), accounts: { aB: { name: 'B' }, aX: { name: 'old', plan: 'pro' } } });
    const w = await synced({ syncDir: a }, ['2026-09-10']);
    edit(a, { logins: login('.claude-a', '2026-09-10T00:00:00.000Z', 'aA'), accounts: { aA: { name: 'A' }, aX: { name: 'new' } } });
    assert.equal((await set(w, 'syncDir', b)).code, 0);
    assert.equal((await set(w, 'syncDir', a)).code, 0);
    for (const dir of [a, b]) {
        const h = header(dir);
        assert.deepEqual(h.logins, { ...login('.claude-a', '2026-09-10T00:00:00.000Z', 'aA'), ...login('.claude-b', '2026-09-01T00:00:00.000Z', 'aB') }, dir);
        assert.deepEqual(h.accounts, { aA: { name: 'A' }, aB: { name: 'B' }, aX: { name: 'new', plan: 'pro' } }, dir);
    }
});

test('a move where one side names no accounts keeps the other side\'s, whichever is newer', async () => {
    const header = (dir: string) => decode(headerPath('pc'), fs.readFileSync(path.join(dir, ...headerPath('pc').split('/')), 'utf8')) as Record<string, unknown>;
    const edit = (dir: string, more: Record<string, unknown>) =>
        fs.writeFileSync(path.join(dir, ...headerPath('pc').split('/')), encode(headerPath('pc'), { ...header(dir), ...more }));
    for (const [older, newer] of [[undefined, { aA: { name: 'A' } }], [{ aB: { name: 'B' } }, undefined]]) {
        const a = tempDir(), b = tempDir();
        await synced({ syncDir: b }, ['2026-09-01']);
        edit(b, { updated: '2026-09-01T00:00:00.000Z', accounts: older });
        const w = await synced({ syncDir: a }, ['2026-09-10']);
        edit(a, { accounts: newer });
        assert.equal((await set(w, 'syncDir', b)).code, 0);
        assert.deepEqual(header(b).accounts, older ?? newer);
    }
});

test('forget: this machine\'s name is refused in the configured folder however it is written: through a link, or in another case on macOS', async () => {
    const a = tempDir();
    const w = await synced({ syncDir: a });
    const link = path.join(tempDir(), 'link');
    fs.symlinkSync(a, link, 'junction');
    const own = fill(en.forget.own, { machine: 'pc' });
    assert.deepEqual(await cli(w, ['forget', 'pc', '--yes', '--sync-dir', link]), { code: 1, out: '', err: own });
    // another case: the same folder on macOS and Windows, which fold names (a path that does not exist is compared as written)
    const upper = a.toUpperCase();
    assert.deepEqual(await cli(w, ['forget', 'pc', '--yes', '--sync-dir', upper], { io: { platform: 'darwin' } }), { code: 1, out: '', err: own });
    assert.equal(Object.keys(posix(snapshot(a))).filter((f) => f.startsWith('machines/pc')).length, 2, 'nothing removed');
});

test('samePlace: one server by its address; one folder through links, in any case on macOS and Windows only', () => {
    const a = tempDir();
    const at = (dataDir?: string, remote?: string) => ({ dataDir, remote }) as Settings;
    assert.equal(samePlace(at(undefined, 'pi@host:data'), at(undefined, 'pi@host:data'), 'linux'), true);
    assert.equal(samePlace(at(undefined, 'pi@host:data'), at(a), 'linux'), false);
    const link = path.join(tempDir(), 'link');
    fs.symlinkSync(a, link, 'junction');
    assert.equal(samePlace(at(a), at(link), 'linux'), true);
    assert.equal(samePlace(at(a), at(a.toUpperCase()), 'win32'), true);
    assert.equal(samePlace(at(path.join(a, 'none')), at(path.join(a, 'NONE')), 'darwin'), true);
    assert.equal(samePlace(at(path.join(a, 'none')), at(path.join(a, 'NONE')), 'linux'), false);
});
